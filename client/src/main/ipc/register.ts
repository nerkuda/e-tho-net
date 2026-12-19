/**
 * IPC registration (task G7): the `etn:invoke` channel and realtime bridges.
 *
 * Owns the main-process connection state (active `RestClient`,
 * `TabRealtimePool`, profile and current user) and binds it into the handler
 * map from `handlers.ts`. All state lives here — `handlers.ts` stays pure.
 *
 * С фазой Q один `RealtimeClient` заменён пулом (`TabRealtimePool`) — по сокету
 * на каждую открытую сеть. Владение — сетью: `etn.networks.open` и
 * `etn.tabs.open` делят одну ссылку (повторный acquire её не копит), а
 * `etn.tabs.close` последнего таба сети опускает счётчик до нуля.
 */

import { randomUUID } from 'node:crypto';
import { ipcMain, type BrowserWindow } from 'electron';
import {
  EtnError,
  NOT_CONNECTED_ERROR_TEXT,
  UI_STATE_KEY,
  type CurrentUser,
  type VersionResponse,
} from '@etn/shared';

import type { LocalDb, ServerProfileRow } from '../db/local-db.js';
import type { ConnectPrefill } from '../connect-prefill.js';
import { getClientLog, truncateForLog } from '../log/client-log.js';
import { decryptApiKey, encryptApiKey } from '../safe-storage.js';
import { RestClient } from '../net/rest-client.js';
import type { RealtimeStatus } from '../net/ws-client.js';
import { RealtimeState } from '../realtime/applier.js';
import { TabRealtimePool } from '../realtime/tab-rt-pool.js';
import {
  actionProbeNetwork,
  blockedMutationNetwork,
  connectionLostIpcError,
  createHandlers,
  selfMutationNetwork,
} from './handlers.js';
import {
  addProfileAndConnect,
  connectProfileWithCompatibility,
} from './connect-active-profile.js';
import { ConnectionLifecycle } from './connection-lifecycle.js';
import { ServerMaintenanceState, serverUpdatingError } from '../server-maintenance.js';
import { MAINTENANCE_RETRY_AFTER_FALLBACK_S } from '../net/ws-client.js';
import {
  CompatibilityGate,
  isReconnectTransition,
  type CompatibilityResult,
} from '../compatibility.js';
import { toIpcErrorEnvelope } from './contract.js';
import type { IpcCallContext, IpcInvokePayload } from './contract.js';

/** IPC calls slower than this are journaled as WARN instead of INFO (f051bf95 §3). */
const IPC_SLOW_MS = 500;

/**
 * A user action that has not settled within this window triggers an on-demand
 * liveness probe of its network (defect de34b35b): a live connection returns
 * to `connected` on the first frame, a dead one is force-reconnected instead
 * of hanging for the REST retry cycle.
 */
const ACTION_PROBE_DELAY_MS = 3_000;

/** Options for {@link registerIpc}. */
export interface RegisterIpcOptions {
  localDb: LocalDb;
  /** Stable installation Client-Id (G4). */
  clientId: string;
  /**
   * Версия этого клиента — `app.getVersion()` в `main/index.ts`. Уходит
   * заголовком `Client-Version` в каждом REST-запросе (требование 339b507f,
   * задача c3f33e6a); renderer значение не задаёт.
   */
  clientVersion: string;
  /**
   * Предзаполнение нового подключения от установщика (ошибка 0f8dd0f3, п.6
   * 860def0d) — разобрано из argv в `main/index.ts`. `null` — обычный запуск.
   */
  connectPrefill: ConnectPrefill | null;
  /** Resolves the current main window (for realtime broadcast). */
  getWindow: () => BrowserWindow | null;
  /**
   * Корень данных клиента (`app.getPath('userData')`). Нужен локальному кэшу
   * фоновой картинки карты: он живёт рядом с локальной БД и переживает
   * перезапуск (задача 80324150, сценарий офлайн-старта 0ec86f0b).
   */
  userDataDir: string;
}

/** Handle returned by {@link registerIpc} (see its docs). */
export interface IpcHandle {
  /** Orderly teardown of the IPC channel and the active connection. */
  shutdown(): void;
  /** Force-reconnect every pooled realtime socket (resume/online, 7f4cef31). */
  forceReconnectRealtime(): void;
  /** Active `RestClient`, or `null` when disconnected. */
  getRest(): RestClient | null;
  /** Network the renderer currently works in, or `null`. */
  getCurrentNetworkId(): string | null;
}

/**
 * Wire the single `etn:invoke` channel plus realtime event/status forwarding.
 * Returns a handle with `shutdown()` for orderly teardown,
 * `forceReconnectRealtime()` for system resume / network-online events
 * (defect 7f4cef31), and accessors for the active connection — used by the
 * `etnimg` protocol fallback that downloads server-stored attachment files.
 */
export function registerIpc(opts: RegisterIpcOptions): IpcHandle {
  // Connection state and the `openNetwork` epoch live in an Electron-free
  // module so the «late answer after disconnect» race is unit-testable
  // (defect 50fe8807; precedent — `connect-active-profile.ts`).
  const conn = new ConnectionLifecycle<RestClient, TabRealtimePool, ServerProfileRow, CurrentUser>({
    setUiState: (profileId, networkId, key, value) =>
      opts.localDb.setUiState(profileId, networkId, key, value),
  });
  /** G8 applier state: in-memory thought/link cache. */
  const rtState = new RealtimeState();
  /**
   * Отменяемые вызовы `etn:invoke` (требование ebed4980): `requestId` →
   * контроллер вызова. Запись живёт на время вызова, `etn:cancel` её гасит.
   */
  const inflight = new Map<string, AbortController>();

  const broadcast = (channel: string, payload: unknown): void => {
    const win = opts.getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  /**
   * Единое состояние обслуживания сервера (задача 479e37ed, требование
   * 9636b1cc). Один владелец на активное подключение: кадр `maintenance` и
   * отказ `503 SERVER_UPDATING` входят в него, выводят — сокет, проживший
   * стабильное окно (`maintenance-stable`, `RealtimeClient.maintenanceStableMs`),
   * либо успешный `GET /me` ВМЕСТЕ со сменой версии процесса (публичный
   * `GET /version` показывает другую версию или не меньше `target_version`).
   * Один `/me` выходом не является: в обслуживании он отвечает 200 как обычное
   * чтение. Открытие сокета само по себе тоже НЕ выход: сервер в обслуживании
   * намеренно принимает сокет и сразу закрывает его кодом 1012. REST-клиент по
   * состоянию блокирует изменяющие запросы, рендерер показывает «сервер
   * обновляется»; канал показа — `realtime:maintenance`.
   */
  const serverMaintenance = new ServerMaintenanceState();
  serverMaintenance.subscribe((info) => {
    broadcast(
      'realtime:maintenance',
      info === null
        ? { active: false }
        : {
            active: true,
            retry_after: info.retry_after,
            target_version: info.target_version,
          },
    );
  });

  /**
   * Проверка совместимости (задача 12fd5b0e, требование 4d3be6ca): main
   * получает `/version` ДО первой авторизованной операции, повторяет проверку
   * на переподключении и по `426` в середине сессии разрывает соединение и
   * публикует блокирующий вердикт. Renderer получает его каналом
   * `compatibility:status` и запросом `server.getCompatibility`.
   */
  const compatibility = new CompatibilityGate({
    clientVersion: opts.clientVersion,
    publish: (result: CompatibilityResult | null) => broadcast('compatibility:status', result),
    // Разрыв «в середине сессии»: пул и REST-клиент гасятся сразу. Вердикт при
    // этом НЕ сбрасывается — reset делает только явное отключение пользователем.
    teardown: () => conn.disconnect(),
    log: (level, message, data) => getClientLog()?.[level]('compat', message, data),
  });
  /**
   * Последний известный realtime-статус каждой сети: по переходу в `connected`
   * после обрыва повторяется проверка совместимости (610169a5, 4d3be6ca).
   */
  const lastRealtimeStatus = new Map<string, RealtimeStatus>();
  /** Текущий REST-клиент для повторной проверки (`/version` — публичный). */
  const fetchVersion = (): Promise<VersionResponse> => {
    const rest = conn.getRest();
    if (rest === null) {
      return Promise.reject(new Error(NOT_CONNECTED_ERROR_TEXT));
    }
    return rest.getVersion();
  };

  const keyResolver = (p: ServerProfileRow): (() => Promise<string>) => {
    return async () => decryptApiKey(p.api_key_encrypted ?? Buffer.alloc(0));
  };

  const connectProfile = async (profileId: string): Promise<CurrentUser> => {
    const p = opts.localDb.getProfile(profileId);
    if (!p) {
      throw new EtnError('NOT_FOUND', 'Unknown server profile', { profileId });
    }

    const restClient = new RestClient({
      baseUrl: p.base_url,
      getApiKey: keyResolver(p),
      getClientId: () => opts.clientId,
      clientVersion: opts.clientVersion,
      // Pool-wide health for network-less mutating routes (`me.*`,
      // `networks.create`, …), verify remark 1 (de34b35b): the server counts
      // as down when the pool knows at least one network and NONE is
      // `connected`. An empty pool (startup / no open tabs) never blocks.
      isServerDown: () => {
        const p2 = conn.getPool();
        if (p2 === null) return false;
        const ids = p2.activeNetworkIds();
        return ids.length > 0 && ids.every((id) => p2.getStatus(id) !== 'connected');
      },
      // 426 в середине сессии (DoD задачи 12fd5b0e): сервер отклонил
      // изменяющий запрос клиента вне диапазона — немедленно разрываем
      // соединение и публикуем блокирующий `client-outdated`.
      onClientVersionUnsupported: (details) => compatibility.onVersionRejected(details),
      // Обслуживание (задача 479e37ed): изменяющие запросы не уходят, пока
      // состояние активно; `503 SERVER_UPDATING` переводит в него.
      serverMaintenance,
      // Действующий выход из обслуживания — `/me` + смена версии процесса
      // (вердикт повторной приёмки 479e37ed). Сокет всё ещё offline/
      // server-maintenance и ждёт `retry_after` (наблюдали 300 с), хотя REST
      // уже работает: принудительно переподключаем пул, затем повторяем
      // проверку совместимости (требование 4d3be6ca).
      onServerMaintenanceEnded: () => {
        forceReconnectRealtime();
        void compatibility.recheck(fetchVersion);
      },
    });
    // Новый профиль — чистый лист: обслуживание предыдущего сервера к нему не
    // относится (состояние живёт в памяти процесса, а не в профиле).
    serverMaintenance.leave();
    // key check before anything else; only a successful check persists the
    // profile as active (defect «клиент не запоминает сервер»: previously
    // only `addProfile` called `setActiveProfile`, so re-selecting an
    // already-saved profile via `server.connect` left the DB flag on
    // whichever profile was added last, and the next launch reconnected to
    // the wrong server).
    //
    // Сначала — проверка совместимости (задача 12fd5b0e, требование
    // 4d3be6ca): `/version` уходит ДО `GET /me` и любых данных. Блокирующий
    // вердикт не пропускает ни одного запроса данных; при нём допускается
    // ровно один диагностический `GET /me` — только чтобы подтвердить роль
    // для кнопки «Обновить сервер» (K3, 8623b9ff). Недоступный `/version`
    // (check-failed) отказывает с исходной ошибкой (сценарий d2c80aa4).
    // Порядок запросов зафиксирован в `connectProfileWithCompatibility` и
    // проверяется тестом по массиву фактических вызовов.
    const me = await connectProfileWithCompatibility(
      opts.localDb,
      profileId,
      restClient,
      compatibility,
    );

    const rtPool = new TabRealtimePool({
      profile: p,
      getClientId: () => opts.clientId,
      getApiKey: keyResolver(p),
      localDb: opts.localDb,
      rtState,
      getCurrentUserId: () => conn.getCurrentUser()?.id ?? p.user_id ?? null,
      removeFromFocusHistoryEverywhere: (thoughtId: string) => {
        // The unified visit history (11 §2.3.1, 0.5.5). Pool only carries one
        // active network at a time per applier invocation; we sweep every
        // known network via the saved tabs (Q2/Q3).
        for (const saved of opts.localDb.listProfiles()) {
          for (const tab of opts.localDb.listTabs(saved.id)) {
            opts.localDb.removeVisitHistory(saved.id, tab.network_id, tab.tab_id, thoughtId);
          }
        }
      },
      getCurrentFocusId: (nid: string) => {
        const currentProfile = conn.getProfile();
        if (currentProfile === null) return null;
        // Walk active tabs to find the focus for the requested network — this
        // is a per-network query, used by the applier when echoing back.
        for (const tab of opts.localDb.listTabs(currentProfile.id)) {
          if (tab.network_id !== nid) continue;
          const focusId = opts.localDb.getUiState(currentProfile.id, nid, UI_STATE_KEY.CURRENT_FOCUS_THOUGHT_ID, tab.tab_id);
          if (focusId !== null) return focusId;
        }
        // Legacy fallback: tab-less rows (migration 001–004).
        return opts.localDb.getUiState(currentProfile.id, nid, UI_STATE_KEY.CURRENT_FOCUS_THOUGHT_ID, null);
      },
      broadcast,
      // Read-epoch boundary for the REST in-flight GET dedup (ошибка da7bbb53):
      // an applied DATA event makes every GET started before it non-shareable —
      // its snapshot may predate the change. The renderer's follow-up reads are
      // issued after this hook (broadcast comes second), so they fetch fresh.
      onDataChange: () => {
        restClient.invalidateInFlightReads();
      },
      // Link-down tracking per network (defect de34b35b): while the socket is
      // not `connected`, mutating REST calls for that network are rejected
      // before they leave main, and in-flight requests are aborted without
      // retries. `idle` (no tab) and `connecting` (first attempt) are not
      // outages.
      onStatus: (networkId, status, detail) => {
        if (status === 'connected') {
          restClient.setLinkDown(networkId, false);
          // Открытие сокета НЕ завершает обслуживание (блокер приёмки
          // 479e37ed): сервер в обслуживании намеренно принимает сокет и сразу
          // закрывает его кодом 1012 — выход даёт только сокет, проживший
          // стабильное окно (`onMaintenanceStable`), или `/me` со сменой
          // версии процесса.
        } else if (status === 'suspect') {
          // Probe in flight: new mutations are blocked, but the hung request
          // that triggered the check must keep running — if the pong arrives
          // the action continues (de34b35b).
          restClient.setLinkDown(networkId, true, false);
        } else if (status === 'reconnecting' || status === 'offline') {
          // The probe failed / the link is down: cancel in-flight requests so
          // the user does not wait for the 30 s × 3 REST retry cycle.
          restClient.setLinkDown(networkId, true);
        }
        // `server-maintenance` без кадра (сервер закрыл сокет 1012 раньше, чем
        // клиент прочитал `maintenance`): сам признак уже означает штатное
        // обслуживание, а не аварию — блокируем запись и говорим «обновление».
        // Срок — тот же запасной, что у сокета; пришедший кадр уточнит его.
        // База версии эпизода — последняя наблюдённая `/version`: её смена
        // после `/me` и будет доказательством, что процесс обновился.
        if (detail === 'server-maintenance' && !serverMaintenance.isActive()) {
          serverMaintenance.enter(
            { retry_after: MAINTENANCE_RETRY_AFTER_FALLBACK_S, target_version: null },
            'realtime',
            compatibility.getResult()?.serverVersion ?? null,
          );
        }
        // Переподключение (в т.ч. после обслуживания 1012) — проверка
        // совместимости повторяется (требование 4d3be6ca). Первый коннект
        // уже проверен до `GET /me`; блокирующий вердикт здесь разрывает
        // соединение немедленно (внутри gate).
        const previous = lastRealtimeStatus.get(networkId) ?? null;
        lastRealtimeStatus.set(networkId, status);
        if (isReconnectTransition(previous, status)) {
          void compatibility.recheck(fetchVersion);
        }
      },
      // Кадр `maintenance` (операция 9636b1cc): сервер уходит на обновление.
      // Входим в состояние до close 1012 — запись блокируется сразу. База
      // версии — последняя наблюдённая `/version` (старый процесс): выход из
      // обслуживания потом докажет только её смена.
      onMaintenance: (_networkId, frame) => {
        serverMaintenance.enter(
          { retry_after: frame.retry_after, target_version: frame.target_version },
          'realtime',
          compatibility.getResult()?.serverVersion ?? null,
        );
      },
      // Сокет прожил стабильное окно после 1012 — обновление завершено. Это
      // второй (и последний) выход из состояния помимо `/me` со сменой версии;
      // здесь он безусловный: сокет уже жив, проверять версию незачем. Выход
      // сопровождается проверкой совместимости, как при переподключении.
      onMaintenanceStable: () => {
        if (serverMaintenance.leave()) void compatibility.recheck(fetchVersion);
      },
    });

    // Only a successful key-check reaches this point (`connectAndActivate`
    // above throws on failure). `activate` bumps the `openNetwork` epoch and
    // tears down the previous pool: an open request already in flight against
    // the OLD server must not publish into this profile (defect 50fe8807).
    conn.activate({ rest: restClient, pool: rtPool, profile: p, currentUser: me });
    // Новое соединение — новый отсчёт статусов: переход из `offline` прошлого
    // профиля не должен выглядеть как переподключение этого.
    lastRealtimeStatus.clear();

    // Q2: re-acquire realtime sockets for every previously open tab so non-
    // active tabs still receive events (dirty-marker «*» requirement).
    const restoredNetworks = new Set<string>();
    for (const tab of opts.localDb.listTabs(p.id)) {
      if (restoredNetworks.has(tab.network_id)) continue;
      restoredNetworks.add(tab.network_id);
      rtPool.acquire(tab.network_id);
    }
    return me;
  };

  /** H2: save a new profile (key encrypted via safeStorage) and connect it. */
  const addProfile = async (input: {
    label: string;
    baseUrl: string;
    apiKey: string;
  }): Promise<CurrentUser> => {
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(baseUrl)) {
      // Код причины + `details.code`: текст собирает рендерер по словарю
      // (ошибка e0c0ef0c); сообщение — английская диагностика для журнала.
      throw new EtnError('VALIDATION_ERROR', 'server address must start with http:// or https://', {
        field: 'base_url',
        code: 'server_address_invalid',
      });
    }
    if (input.apiKey.trim() === '') {
      throw new EtnError('VALIDATION_ERROR', 'API-key must not be empty', {
        field: 'api_key',
        code: 'api_key_empty',
      });
    }
    const id = randomUUID();
    const encrypted = encryptApiKey(input.apiKey);
    // Сохранение — всегда, активация — только после успешной проверки версии
    // и `GET /me` (задача 12fd5b0e): `connectProfile` → `connectAndActivate`
    // выставит активный профиль. При блокирующем отказе профиль остаётся
    // сохранённым, но активным остаётся прежний — «запомнить сервер, к
    // которому не подключились» нельзя (замечание верификатора 5).
    return addProfileAndConnect(
      opts.localDb,
      {
        id,
        label: input.label.trim() || baseUrl,
        base_url: baseUrl,
        api_key_encrypted: encrypted,
      },
      connectProfile,
    );
  };

  const disconnect = (): void => {
    // Явное отключение пользователем: вердикта больше нет (баннер hidden,
    // блокировки сняты). Разрыв по 426 сюда НЕ идёт — там вердикт сохраняется.
    compatibility.reset();
    lastRealtimeStatus.clear();
    // Состояние обслуживания — принадлежность подключения: без него
    // «сервер обновляется» осталось бы висеть на экране подключения.
    serverMaintenance.leave();
    conn.disconnect();
  };

  /**
   * Deletes a saved server profile (defect e28df893). If the profile is the
   * currently active one, disconnects first so the realtime pool and REST
   * client stop using a soon-to-be-deleted row; otherwise the next request
   * would race against the DB sweep.
   */
  const removeProfile = async (profileId: string): Promise<void> => {
    if (conn.getProfile()?.id === profileId) {
      compatibility.reset();
      lastRealtimeStatus.clear();
      conn.disconnect();
    }
    opts.localDb.deleteProfile(profileId);
  };

  /**
   * Force-reconnect every pooled realtime socket (defect 7f4cef31). Called on
   * system resume (powerMonitor, index.ts) and on the renderer `online` event
   * (forwarded here as `etn:realtime:online` from the preload bridge): a socket
   * that lived through a sleep or a network switch is often half-open, so we
   * proactively re-establish instead of waiting for the idle watchdog. This is
   * a resume of the SAME connection — the `openNetwork` epoch must not move
   * (defect 50fe8807).
   */
  const forceReconnectRealtime = (): void => {
    conn.forceReconnectRealtime();
  };

  const handlers = createHandlers({
    localDb: opts.localDb,
    userDataDir: opts.userDataDir,
    getRest: () => conn.getRest(),
    getRealtimePool: () => conn.getPool(),
    getProfile: () => conn.getProfile(),
    connectProfile,
    addProfile,
    removeProfile,
    disconnect,
    getCompatibility: () => compatibility.getResult(),
    // Предзаполнение подключения от установщика (ошибка 0f8dd0f3): значение
    // неизменно весь запуск, обработчик `server.connectPrefill` читает его.
    getConnectPrefill: () => opts.connectPrefill,
    getServerMaintenance: () => {
      const info = serverMaintenance.get();
      return info === null
        ? { active: false as const }
        : {
            active: true as const,
            retry_after: info.retry_after,
            target_version: info.target_version,
          };
    },
    getCurrentNetworkId: () => conn.getCurrentNetworkId(),
    getWindow: () => opts.getWindow(),
    openNetwork: (networkId) => conn.openNetwork(networkId),
    broadcastRealtimeEvent: (event) => broadcast('realtime:event', event),
    broadcastRealtimeStatus: (status) => broadcast('realtime:status', status),
  });

  ipcMain.handle('etn:invoke', async (_event, payload: IpcInvokePayload) => {
    const handler = handlers.get(payload.method);
    if (!handler) {
      getClientLog()?.error('ipc', 'unknown method', { method: payload.method });
      throw new Error(`Unknown IPC method: ${payload.method}`); // i18n: technical — контрактная ошибка программиста (неизвестный метод IPC)
    }
    const args = payload.args ?? [];
    // Centralised mutation gate (defect de34b35b): while the call's network is
    // not `connected`, mutating channels are rejected HERE, before the handler
    // reaches REST. Reads, `server.*` and `ui.*` are never blocked.
    const pool = conn.getPool();
    const blockedNetwork =
      pool === null
        ? null
        : blockedMutationNetwork(
            payload.method,
            args,
            (networkId) => pool?.has(networkId) ?? false,
            (networkId) => pool?.getStatus(networkId) ?? 'idle',
          );
    if (blockedNetwork !== null) {
      // Обслуживание сервера важнее «обрыва связи» (задача 479e37ed): сокет
      // закрыт именно потому, что сервер обновляется. Отдаём канонический
      // `SERVER_UPDATING` с `retry_after`, иначе UI сказал бы пользователю
      // «нет соединения» и не показал причину со сроком.
      const maintenance = serverMaintenance.get();
      if (maintenance !== null) {
        getClientLog()?.warn('ipc', 'mutation blocked: server maintenance', {
          method: payload.method,
          networkId: blockedNetwork,
          retry_after: maintenance.retry_after,
        });
        return toIpcErrorEnvelope(
          serverUpdatingError({
            retry_after: maintenance.retry_after,
            target_version: maintenance.target_version,
          }),
        );
      }
      getClientLog()?.warn('ipc', 'mutation blocked: network link down', {
        method: payload.method,
        networkId: blockedNetwork,
      });
      return toIpcErrorEnvelope(connectionLostIpcError(blockedNetwork));
    }
    // Journal instrumentation (task f051bf95 §3): method + duration per call,
    // slow calls (>IPC_SLOW_MS) as WARN, failures as ERROR (always written).
    const startedAt = Date.now();
    // Отмена устаревших вызовов (требование ebed4980): renderer присылает
    // `requestId`, при отмене — `etn:cancel { requestId }`. Контроллер живёт
    // ровно на время вызова; abort доезжает до fetch через `signal` RestClient.
    const requestId =
      typeof payload.requestId === 'string' && payload.requestId !== '' ? payload.requestId : null;
    const controller = new AbortController();
    if (requestId !== null) inflight.set(requestId, controller);
    const callCtx: IpcCallContext = { signal: controller.signal };
    // Liveness probe on a hung action (defect de34b35b): 3 s without a result
    // asks the pool to check the connection instead of letting the user wait
    // for the REST timeout. Cleared as soon as the call settles.
    const probeNetwork = actionProbeNetwork(payload.method, args, conn.getCurrentNetworkId());
    let probeTimer: NodeJS.Timeout | null = null;
    if (probeNetwork !== null && pool !== null) {
      probeTimer = setTimeout(() => {
        probeTimer = null;
        pool?.probeLiveness(probeNetwork);
      }, ACTION_PROBE_DELAY_MS);
      probeTimer.unref?.();
    }
    let result: unknown;
    try {
      result = await handler(args, callCtx);
    } catch (err) {
      getClientLog()?.error('ipc', 'ipc call failed', {
        method: payload.method,
        duration_ms: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      });
      // Ошибка возвращается КОНВЕРТОМ, а не `throw` (ошибка f14962ca):
      // `ipcMain.handle` + `contextBridge` сохраняют у ошибки только
      // `name`/`message`/`stack`, теряя `code` и `details`. UI-ветки, которым
      // нужны эти поля (диалог подтверждения смены родителя, `LOCKED`,
      // `VERSION_CONFLICT`), восстанавливают `EtnError` в renderer из конверта.
      return toIpcErrorEnvelope(err);
    } finally {
      if (probeTimer !== null) clearTimeout(probeTimer);
      if (requestId !== null) inflight.delete(requestId);
    }
    const durationMs = Date.now() - startedAt;
    if (durationMs > IPC_SLOW_MS) {
      getClientLog()?.warn('ipc', 'slow ipc call', {
        method: payload.method,
        duration_ms: durationMs,
      });
    } else {
      getClientLog()?.info('ipc', 'ipc call', {
        method: payload.method,
        duration_ms: durationMs,
      });
    }
    // Own network mutation (08-ui-spec.md §2.2): B1 техпроекта 269016e2 —
    // сервер теперь шлёт событие и автору (broadcast-to-all), но событие о
    // правке слоя/переопределений приходит асинхронно; флаг ускоряет
    // обновление метки переопределений на холсте сразу после ответа REST.
    const mutatedNetwork = selfMutationNetwork(payload.method, payload.args ?? []);
    if (mutatedNetwork !== null) {
      broadcast('realtime:selfmut', { networkId: mutatedNetwork });
    }
    return result;
  });

  // Отмена устаревшего вызова выборки (требование ebed4980): renderer шлёт
  // `requestId` отменяемого вызова; сигнал гасит fetch в main.
  const onCancel = (_event: unknown, requestId: unknown): void => {
    if (typeof requestId !== 'string') return;
    inflight.get(requestId)?.abort(new Error('IPC call cancelled by renderer')); // i18n: technical — причина отмены fetch во внутреннем AbortController
  };
  ipcMain.on('etn:cancel', onCancel);

  // One-way channel from the renderer's `window.online` DOM event (defect
  // 7f4cef31): main owns the sockets, so network-restored notifications must
  // cross the bridge even though they carry no request/response payload.
  const onRendererOnline = (): void => forceReconnectRealtime();
  ipcMain.on('etn:realtime:online', onRendererOnline);

  // Milestone-event bridge from the renderer into the client file journal
  // (task f051bf95 §3): fire-and-forget `{name, data?}` messages written as
  // one INFO line (flag-gated, `data` truncated — no invoke contract).
  const onRendererLogEvent = (_event: unknown, payload: unknown): void => {
    const log = getClientLog();
    if (log === null || payload === null || typeof payload !== 'object') return;
    const { name, data } = payload as { name?: unknown; data?: unknown };
    const eventName = typeof name === 'string' && name.trim() !== '' ? name : 'event';
    log.info('renderer', eventName, { data: truncateForLog(data) });
  };
  ipcMain.on('etn:log-event', onRendererLogEvent);

  return {
    shutdown() {
      ipcMain.removeListener('etn:cancel', onCancel);
      ipcMain.removeListener('etn:realtime:online', onRendererOnline);
      ipcMain.removeListener('etn:log-event', onRendererLogEvent);
      disconnect();
    },
    /** Force-reconnect every pooled realtime socket (resume/online, 7f4cef31). */
    forceReconnectRealtime,
    getRest: () => conn.getRest(),
    getCurrentNetworkId: () => conn.getCurrentNetworkId(),
  };
}
