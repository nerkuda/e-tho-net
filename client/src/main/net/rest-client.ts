/**
 * REST client for the ETN server (docs/03-server-api.md, 07-client-electron.md §4.1,
 * workplan G5).
 *
 * Thin, fully-typed wrapper over the global `fetch` (stable on Node 20+ / Electron
 * main process). Responsibilities:
 *
 *  - attaches `Authorization: Bearer <apiKey>`, `Client-Id: <clientId>` and
 *    `Client-Version: <semver>` to every request (the API-key is resolved lazily
 *    from `safeStorage` via `getApiKey()`, so it never sits in a long-lived
 *    field; the version is fixed in main for the process lifetime) — see
 *    {@link RestClient.clientHeaders};
 *  - attaches `Client-Request-Id` on mutating requests when the caller provides a
 *    `clientRequestId` (idempotency, 01-architecture.md §6);
 *  - attaches `If-Match: <version>` for optimistic concurrency (03-server-api.md §1);
 *  - retries 5xx responses and network errors with exponential backoff, up to 3
 *    attempts total (never on 4xx);
 *  - enforces a 30 s response timeout via `AbortSignal`;
 *  - throws an {@link EtnError} carrying the server's `code`/`details`/`request_id`
 *    for every non-2xx response shaped as `{ error: EtnErrorBody }`.
 *
 * The class holds **no** network state (no cookie jar) and is safe to share across
 * IPC handlers. All methods return the parsed `data` of the success envelope
 * (`{ data, meta }`); a method that needs `meta` (page counters, `effective`,
 * `view`, `directions`, `next_cursor`) reads it from the envelope of ITS OWN
 * response via the internal `requestEnvelope` — never from a field shared
 * between concurrent calls.
 */
import { createHash, randomUUID } from 'node:crypto';

import {
  EtnError,
  type ActivityListResult,
  type ActivityRollupResult,
  type ActivityRow,
  type ActivityTruncateResult,
  type AdminUserWithKey,
  type ApiList,
  type ApiSuccess,
  type AuditListResult,
  type AuditLogEntry,
  type DuplicateHit,
  type DuplicateSearchMode,
  type EtnErrorBody,
  type EtnErrorCode,
  type ExportJobStartResult,
  type FilterAst,
  type FocusOrderResult,
  type LocksClearResult,
  type NetworkPropertyDeleteResult,
  type NetworkPropertyUpdateResult,
  type NetworkPropertyUsage,
  type NetworkPropertyWithCounters,
  type Publication,
  type PublicationActiveFilter,
  type PublicationAssembly,
  type PublicationCandidatesResult,
  type PublicationCreateInput,
  type PublicationExportRequest,
  type PublicationListResult,
  type PublicationOrderItem,
  type PublicationPrint,
  type PublicationSort,
  type PublicationUpdateInput,
  type PublicationUsageResult,
  type RunThoughtTypeViewResult,
  type Shelf,
  type ShelfInput,
  type SystemLoggingStatus,
  type SystemUpdateProgress,
  type SystemUpdateStatus,
  type ThoughtTypeViewsResult,
  type TimelapseDiaryLabel,
  type TimelapseHistory,
  type TypeOwnerType,
  type UpdateJob,
  type ClientVersionErrorDetails,
  type ServerUpdatingErrorDetails,
} from '@etn/shared';

import { getClientLog } from '../log/client-log.js';
import type { ConnectFailureDetails, ConnectFailureReason } from '../ipc/contract.js';
import {
  DEFAULT_SERVER_MAINTENANCE_RETRY_AFTER_SECONDS,
  isMaintenanceEndedByVersion,
  serverUpdatingError,
  type ServerMaintenanceHandle,
} from '../server-maintenance.js';

/** Maximum total attempts (initial + retries) for a transient failure. */
const MAX_ATTEMPTS = 3;

/** Base delay for exponential backoff, in milliseconds. */
const RETRY_BASE_DELAY_MS = 500;

/** Hard cap on a single backoff sleep, in milliseconds. */
const RETRY_MAX_DELAY_MS = 5_000;

/** Response timeout applied to every request, in milliseconds (03-server-api.md §4.1). */
const RESPONSE_TIMEOUT_MS = 30_000;

/**
 * Тайм-аут ответа `POST /system/update/apply` (задача ca26c59d): сервер
 * отвечает синхронно — только после скачивания установщика и проверки
 * SHA-256, до 10 минут по конфигурации runner'а. Общий тайм-аут 30 с дал бы
 * ложный обрыв на живом обновлении. 11 минут — запас над серверным пределом;
 * обрыв по нему диалог всё равно трактует как «обновление идёт» и читает
 * прогресс (`GET /system/update/progress`), а не как отказ.
 */
export const UPDATE_APPLY_TIMEOUT_MS = 11 * 60 * 1000;

/**
 * Предел числа снимков истории таймлапса в условном кэше ETag/304 (0.18.1,
 * задача 17938f0d): удержание прошлых открытий вида ограничено, чтобы кэш
 * не рос вместе с числом слоёв и сетей.
 */
const TIMELAPSE_HISTORY_CACHE_LIMIT = 4;

/** Запись условного кэша снимка истории таймлапса: ETag ответа и сам снимок. */
interface TimelapseHistoryCacheEntry {
  etag: string;
  snapshot: TimelapseHistory;
}

/**
 * Предел числа наборов дневниковых подписей таймлапса в условном кэше
 * ETag/304 (0.18.1, волна 19, задача bf964f1d) — тот же принцип, что у снимка
 * истории: кэш не растёт вместе с числом слоёв и сетей.
 */
const TIMELAPSE_DIARY_CACHE_LIMIT = 4;

/** Запись условного кэша подписей: ETag ответа и список подписей. */
interface TimelapseDiaryCacheEntry {
  etag: string;
  labels: TimelapseDiaryLabel[];
}

/**
 * Отпечаток API-ключа для ключа условного кэша: сам ключ не живёт в памяти
 * клиента (он резолвится лениво и не хранится в долгоживущем поле), а смена
 * ключа должна отделять записи кэша друг от друга.
 */
function apiKeyFingerprint(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Network id embedded in an API path (`/networks/<uuid>/...`). Link-down
 * tracking is per network (defect de34b35b): one network can be unreachable
 * while another still answers.
 */
const NETWORK_PATH_RE =
  /\/networks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;

/** Extracts the network id from an API path, or `null` for network-less routes. */
export function networkIdFromApiPath(path: string): string | null {
  return NETWORK_PATH_RE.exec(path)?.[1]?.toLowerCase() ?? null;
}

/** Abort reason used when a network is marked as unreachable (de34b35b). */
interface ConnectionLostReason {
  kind: 'connection-lost';
  networkId: string;
}

/** Error thrown instead of sending/retrying while the network is unreachable. */
function connectionLostError(networkId: string | null, message: string): EtnError {
  return new EtnError(
    'INTERNAL',
    message,
    networkId === null ? { kind: 'connection-lost' } : { kind: 'connection-lost', networkId },
  );
}

/** `true` when `reason` is OUR link-down abort for `networkId`. */
function isConnectionLostReason(reason: unknown, networkId: string): boolean {
  if (typeof reason !== 'object' || reason === null) return false;
  const r = reason as Partial<ConnectionLostReason>;
  return r.kind === 'connection-lost' && r.networkId === networkId;
}

/**
 * Префикс курсора-заглушки для сервера старше этапа 4 (нет `count`/`cursor` в
 * строгом контракте запроса, ошибка da2c68a7). Такой сервер листает список
 * только через `offset`, поэтому деградация кодирует продолжение в тот же
 * непрозрачный `next_cursor` (`offset:<N>`): экран «Структуры» и сбор id для
 * команд листаются как прежде, не зная о разнице, а транспорт на входе
 * разворачивает токен обратно в `offset`.
 */
const LEGACY_CURSOR_PREFIX = 'offset:';

/** `offset`, закодированный в курсоре-заглушке, либо `undefined`. */
function legacyCursorOffset(cursor: unknown): number | undefined {
  if (typeof cursor !== 'string' || !cursor.startsWith(LEGACY_CURSOR_PREFIX)) return undefined;
  const parsed = Number.parseInt(cursor.slice(LEGACY_CURSOR_PREFIX.length), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Курсор-заглушка продолжения offset-листания: есть ли ещё страница и с какого
 * `offset` читать. `total` может быть `null` (COUNT не считался) — тогда
 * признаком «есть ещё» служит полная страница.
 */
function legacyNextCursor(
  startOffset: number,
  pageLength: number,
  limit: number,
  total: number | null,
): string | null {
  const fullPage = limit > 0 && pageLength >= limit;
  const more = fullPage && (total === null || startOffset + pageLength < total);
  return more ? `${LEGACY_CURSOR_PREFIX}${startOffset + pageLength}` : null;
}

/**
 * Отверг ли сервер запрос выборки из-за неизвестных ему полей `count`/`cursor`
 * (сервер старше этапа 4 тех.проекта e29c0f00): REST-контракт запроса —
 * строгий, лишнее поле роняет весь отбор с `VALIDATION_ERROR`. Это признак
 * старого сервера, а не ошибки отбора, — транспорт повторяет запрос без этих
 * полей (ошибка da2c68a7).
 */
function isUnknownStructureFieldError(err: unknown): boolean {
  if (!(err instanceof EtnError) || err.code !== 'VALIDATION_ERROR') return false;
  const fields = (err.details as { fields?: unknown } | undefined)?.fields;
  return Array.isArray(fields) && fields.some((f) => f === 'count' || f === 'cursor');
}

/**
 * Стабильная сериализация тела запроса для ключа дедупа идемпотентного POST:
 * ключи объекта сортируются, поэтому два одинаковых payload'а с разным порядком
 * свойств делят один in-flight слот (`JSON.stringify` сохранил бы порядок
 * вставки и промахнулся). Сортируется верхний уровень — тело дедуплицируемого
 * маршрута (`views/.../run`) плоское (sort/order/limit/offset).
 */
function stableBodyKey(body: unknown): string {
  if (body === undefined || body === null) return '';
  if (typeof body !== 'object') return String(body);
  const record = body as Record<string, unknown>;
  const sorted = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort()
    .map((k) => [k, record[k]] as const);
  return JSON.stringify(sorted);
}

/** Constructor options for {@link RestClient}. */
export interface RestClientOptions {
  /** Server base URL, e.g. `http://localhost:3000`. Trailing slash is stripped. */
  baseUrl: string;
  /** Resolves the plaintext API-key just-in-time (decryption in main process). */
  getApiKey: () => Promise<string>;
  /** Returns the installation Client-Id (sync; already materialised in `client_meta`). */
  getClientId: () => string;
  /**
   * Версия этого клиента (`app.getVersion()` главного процесса; в разработке —
   * `client/package.json`). Уходит заголовком `Client-Version` в КАЖДОМ запросе
   * (требование 339b507f): сервер отклоняет изменяющие запросы desktop-клиента
   * вне `client_compatibility` кодом `426 CLIENT_VERSION_UNSUPPORTED`
   * (задача c3f33e6a, ADR 6ded6a87). Значение задаёт main; renderer подменить
   * его не может.
   */
  clientVersion: string;
  /**
   * Optional override of the global `fetch` — primarily for unit tests. Defaults to
   * the ambient `fetch` (Node 20+ / Electron main).
   */
  fetchImpl?: typeof fetch;
  /** Optional override of a random jitter function (for deterministic tests). */
  random?: () => number;
  /**
   * Returns `true` when the server is considered unreachable for requests that
   * carry no `/networks/<uuid>/` context (`me.*`, `networks.create`, …)
   * (defect de34b35b, verify remark 1). The pool-wide rule lives in
   * `register.ts`: at least one known network and none `connected`.
   */
  isServerDown?: () => boolean;
  /**
   * Вызывается при отказе `426 CLIENT_VERSION_UNSUPPORTED` (задача 12fd5b0e,
   * требование 271e3327): сервер отклонил изменяющий запрос desktop-клиента
   * вне своего диапазона. Main по этому сигналу немедленно рвёт соединение и
   * публикует блокирующее состояние — без ожидания перезапуска. `details` —
   * тело отказа сервера; `null`, если ответ пришёл в неканонической форме.
   *
   * Колбэк синхронный и не должен бросать: он вызывается из разбора ответа.
   */
  onClientVersionUnsupported?: (details: ClientVersionErrorDetails | null) => void;
  /**
   * Состояние обслуживания сервера (задача 479e37ed, требование 9636b1cc):
   * пока оно активно, изменяющий запрос НЕ отправляется — клиент отвечает
   * `SERVER_UPDATING` с `retry_after` из состояния (повтор раньше `Retry-After`
   * запрещён). Ответ `503 SERVER_UPDATING` от сервера переводит состояние в
   * активное; успешный `GET /me` выводит из него ТОЛЬКО вместе со сменой
   * версии процесса (публичный `GET /version`), потому что в обслуживании
   * `/me` — обычное чтение и отвечает 200. Владелец состояния —
   * `register.ts`; без него гейт выключен (юнит-тесты без обслуживания).
   */
  serverMaintenance?: ServerMaintenanceHandle;
  /**
   * Вызывается ПОСЛЕ действующего выхода из состояния обслуживания (успешный
   * `GET /me` + смена версии процесса, правило
   * {@link isMaintenanceEndedByVersion}). Владелец соединения по этому сигналу
   * принудительно переподключает realtime (сокет всё ещё offline и ждёт
   * `retry_after`) и повторяет проверку совместимости, как на переподключении
   * (требование 4d3be6ca). Не вызывается, если состояние и не было активным.
   */
  onServerMaintenanceEnded?: () => void;
  /**
   * Прикладной таймаут одного HTTP-запроса, мс. По умолчанию
   * {@link RESPONSE_TIMEOUT_MS} (30 с); переопределение — для тестов
   * (молчащий сервер не должен держать сьют полминуты).
   */
  responseTimeoutMs?: number;
}

/** Extra per-call options accepted by mutating endpoints. */
export interface RequestOptions {
  /** Sent as `Client-Request-Id` (idempotency, 01-architecture.md §6). */
  clientRequestId?: string;
  /** Entity version; sent as `If-Match` for optimistic concurrency (§1). */
  expectedVersion?: number;
  /**
   * Условный GET: `If-None-Match`. Сервер отвечает 304 без тела, если ETag
   * не изменился (контракт 31f2bcdc). Ответ 304 не ошибка — вызывающий читает
   * `ResponseEnvelope.notModified` и использует уже загруженные данные.
   */
  ifNoneMatch?: string;
  /** Optional abort signal; combined with the internal response timeout. */
  signal?: AbortSignal;
  /**
   * Автоматические повторы при 5xx и сетевых сбоях. По умолчанию включены
   * (до `MAX_ATTEMPTS` попыток, только для 5xx/сети). `false` — ровно одна
   * попытка: для НЕидемпотентного вызова, где повтор создаёт второй эффект —
   * например `POST /system/update/apply` создаёт второе задание и второе
   * скачивание установщика (задача 0a27a63b). Ответ 5xx при этом штатно
   * разбирается в `EtnError` с кодом сервера, а не превращается в `INTERNAL`
   * «превышен лимит повторов».
   */
  retry?: boolean;
  /**
   * Тайм-аут ответа этого вызова, мс. Не задан — общий
   * {@link RESPONSE_TIMEOUT_MS} (30 с). Нужен вызовам, где сервер отвечает
   * долго по контракту: `POST /system/update/apply` ждёт скачивания установщика
   * и проверки SHA-256 (до 10 минут, {@link UPDATE_APPLY_TIMEOUT_MS}).
   */
  timeoutMs?: number;
}

/** Query string value — primitives are stringified, arrays repeated. */
type QueryValue = string | number | boolean | undefined | null;
type QueryRecord = Record<string, QueryValue | QueryValue[]>;

/**
 * Parsed success envelope of ONE request: its own `data` paired with the `meta`
 * of the SAME response. Internal — callers see `data` (or a named composed
 * shape). Meta must never travel through a shared mutable field on the client:
 * several requests resolve with interleaved continuations, so a late reader
 * would pick up a foreign response's meta.
 */
interface ResponseEnvelope<T> {
  data: T;
  meta: ApiSuccess<unknown>['meta'] | undefined;
  /** ETag ответа (`ETag`), если сервер его прислал; иначе `undefined`. */
  etag?: string | null;
  /** `true` — ответ 304 на условный GET (`If-None-Match`), тела нет. */
  notModified?: boolean;
}

/**
 * One in-flight READ of a dedup lane (plain GET or read-only idempotent POST):
 * the read epoch it was started in and the shared promise. A read joins it only
 * within the same epoch — see {@link RestClient.invalidateInFlightReads}
 * (ошибка da7bbb53).
 */
interface InflightRead {
  epoch: number;
  promise: Promise<ResponseEnvelope<unknown>>;
}

/**
 * Strongly-typed ETN REST client. Construct one per active server profile and reuse
 * it for the lifetime of the connection (see `NetContext`, task G7).
 *
 * Example:
 * ```ts
 * const client = new RestClient({
 *   baseUrl: 'http://localhost:3000',
 *   getApiKey: () => decryptApiKey(profile.api_key_encrypted),
 *   getClientId: () => clientId,
 * });
 * const me = await client.getMe();
 * ```
 */
export class RestClient {
  private readonly baseUrl: string;
  private readonly getApiKey: () => Promise<string>;
  private readonly getClientId: () => string;
  private readonly clientVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly random: () => number;
  private readonly isServerDown: () => boolean;
  private readonly onClientVersionUnsupported: (details: ClientVersionErrorDetails | null) => void;
  private readonly serverMaintenance: ServerMaintenanceHandle | undefined;
  private readonly onServerMaintenanceEnded: () => void;
  private readonly responseTimeoutMs: number;

  /**
   * Последняя наблюдённая версия процесса сервера — её показал публичный
   * `GET /version` (проверка совместимости при подключении и на
   * переподключениях). Нужна как база эпизода обслуживания: версия, которую
   * клиент наблюдал до обновления, — «версия на входе» (задача 479e37ed).
   * Смена этой версии доказывает, что поднялся новый процесс; сам `/me`
   * такого доказательства не даёт.
   */
  private lastKnownServerVersion: string | null = null;

  /**
   * In-flight plain GETs by final URL (see {@link requestEnvelope}): identical
   * GETs of the SAME read epoch share one fetch. Cleared in a `finally` —
   * completed responses are never cached, so sequential identical GETs fetch
   * again and realtime freshness is preserved.
   */
  private readonly inflightGets = new Map<string, InflightRead>();

  /**
   * Read epoch (ошибка da7bbb53). Every data-change boundary the client knows
   * about advances it: its own mutations ({@link performRequest}) and realtime
   * data events ({@link invalidateInFlightReads}, called by the main-process
   * realtime layer). A GET started in an older epoch is never reused by a read
   * issued after the boundary: its response may have been computed against
   * pre-change data. The requests themselves are NOT aborted — their callers
   * still get an answer; the epoch only stops that answer from posing as fresh.
   */
  private readEpoch = 0;

  /**
   * In-flight idempotent POSTs by method+URL+body (see {@link requestEnvelope}):
   * identical posts of the SAME read epoch share one fetch. Only routes that opt
   * in via `idempotentPost` land here — non-idempotent POSTs must never be
   * collapsed, and this map is deliberately separate from {@link inflightGets}
   * (a GET and a POST never share a slot). Cleared in a `finally` — responses
   * are never cached, so sequential posts fetch again and a retry AFTER a
   * failure is a fresh request (the attempt loop inside one call still runs
   * normally for every joiner). Reads through this lane follow the read epoch
   * too: a view run computed before a data change is not handed to a run
   * issued after it (тот же класс, что и GET, ошибка da7bbb53).
   */
  private readonly inflightIdempotentPosts = new Map<string, InflightRead>();

  /**
   * Условный кэш снимков истории таймлапса (0.18.1, задача 17938f0d): ключ —
   * (отпечаток API-ключа, сеть, слой), значение — ETag ответа и снимок.
   * Повторное открытие вида шлёт `If-None-Match`; совпавший ETag даёт 304 без
   * тела, и клиент отдаёт уже загруженный снимок вместо повторной передачи
   * тяжёлой выдачи (контракт 31f2bcdc). Записи ограничены по числу; сервер
   * сам включает слой и поколение данных в ETag, поэтому устаревший тег даёт
   * 200 с новым снимком, а не ложный 304.
   */
  private readonly timelapseHistoryCache = new Map<string, TimelapseHistoryCacheEntry>();

  /**
   * Условный кэш дневниковых подписей таймлапса (0.18.1, волна 19, задача
   * bf964f1d): ETag ответа `GET /networks/{id}/timelapse-diary` и список
   * подписей. Ключ — отпечаток API-ключа, сеть и слой (как у истории).
   */
  private readonly timelapseDiaryCache = new Map<string, TimelapseDiaryCacheEntry>();

  /**
   * Сервер не знает полей `count`/`cursor` запроса выборки (старше этапа 4,
   * ошибка da2c68a7) — устанавливается при первом `VALIDATION_ERROR` на эти
   * поля и дальше запросы уходят без них, с offset-листанием. Флаг — свойство
   * соединения (сервер-профиль), потому живёт на клиенте.
   */
  private legacyStructureQuery = false;

  /**
   * Networks currently marked unreachable by the realtime layer (de34b35b).
   * While a network is down, mutating requests for it are not sent and
   * in-flight requests are aborted without the usual 3 retries.
   */
  private readonly downNetworks = new Set<string>();

  /**
   * In-flight abort controllers per network id: `abortInflight(networkId)`
   * cancels exactly the requests of the network whose link dropped.
   */
  private readonly activeControllers = new Map<string, Set<AbortController>>();

  public constructor(opts: RestClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.getApiKey = opts.getApiKey;
    this.getClientId = opts.getClientId;
    this.clientVersion = opts.clientVersion;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.random = opts.random ?? Math.random;
    this.isServerDown = opts.isServerDown ?? (() => false);
    this.onClientVersionUnsupported = opts.onClientVersionUnsupported ?? (() => undefined);
    this.serverMaintenance = opts.serverMaintenance;
    this.onServerMaintenanceEnded = opts.onServerMaintenanceEnded ?? (() => undefined);
    this.responseTimeoutMs = opts.responseTimeoutMs ?? RESPONSE_TIMEOUT_MS;
  }

  /**
   * Текущее состояние обслуживания сервера, если оно активно (задача 479e37ed).
   * `null` — сервер работает штатно. Владелец — `register.ts`; здесь только
   * чтение для гейта и показа.
   */
  public getServerMaintenance(): ServerUpdatingErrorDetails | null {
    const info = this.serverMaintenance?.get() ?? null;
    return info === null
      ? null
      : { retry_after: info.retry_after, target_version: info.target_version };
  }

  /**
   * Marks `networkId` as unreachable (`down: true`) or reachable again
   * (de34b35b). Going down aborts every in-flight request of that network
   * unless `abortInflight` is `false`; those aborts are recognised as
   * connection-loss and never retried.
   *
   * `suspect` marks the network down with `abortInflight: false`: new
   * mutations are already blocked, but a hung user action must survive the 3 s
   * probe window and continue if the pong proves the connection alive.
   */
  public setLinkDown(networkId: string, down: boolean, abortInflight = true): void {
    if (down) {
      this.downNetworks.add(networkId);
      if (abortInflight) this.abortInflight(networkId);
      return;
    }
    this.downNetworks.delete(networkId);
  }

  /** Aborts every in-flight request of `networkId` (de34b35b). */
  public abortInflight(networkId: string): void {
    const controllers = this.activeControllers.get(networkId);
    if (controllers === undefined) return;
    const reason: ConnectionLostReason = { kind: 'connection-lost', networkId };
    for (const controller of controllers) {
      try {
        controller.abort(reason);
      } catch {
        // Already aborted / settled — nothing to do.
      }
    }
    this.activeControllers.delete(networkId);
  }

  /**
   * Marks a data-change boundary for in-flight read dedup (ошибка da7bbb53):
   * advances the read epoch so no read issued from now on joins a GET started
   * before the change. Called by the main-process realtime layer for every
   * applied DATA event (`isDataChangingEvent` in `realtime/applier.ts`); own
   * mutations do it automatically in {@link performRequest}.
   *
   * Deliberately does not abort those in-flight requests: their callers still
   * receive the answer they asked for — the epoch only prevents that answer
   * from being reused as a fresh read after the boundary.
   */
  public invalidateInFlightReads(): void {
    this.readEpoch += 1;
  }

  /** Registers an attempt's controller under its network. */
  private trackController(networkId: string, controller: AbortController): void {
    const set = this.activeControllers.get(networkId) ?? new Set<AbortController>();
    set.add(controller);
    this.activeControllers.set(networkId, set);
  }

  /** Drops a settled attempt's controller. */
  private untrackController(networkId: string, controller: AbortController): void {
    const set = this.activeControllers.get(networkId);
    if (set === undefined) return;
    set.delete(controller);
    if (set.size === 0) this.activeControllers.delete(networkId);
  }

  // -------------------------------------------------------------------------
  // Core request engine
  // -------------------------------------------------------------------------

  /**
   * Performs an HTTP request with auth, retry and error normalisation, plus
   * in-flight dedup of identical parallel GETs. Returns the parsed `data` of
   * the success envelope. Throws {@link EtnError} on any non-2xx response or
   * unrecoverable network failure.
   *
   * Dedup (GET only, no per-call options): two identical GETs issued while
   * the first still flies share one fetch and its result — e.g. on opening a
   * thought the editor fires `GET …/thought-types/{id}/properties` twice
   * concurrently (the group's count badge and the properties table both ask
   * for the same definitions). GETs carrying `requestOptions` (signal /
   * Client-Request-Id / If-Match) bypass the dedup — those carry per-caller
   * state that must not leak between callers. The dedup shares the whole
   * RESPONSE ENVELOPE (`data` + `meta`), so every joiner reads the meta of the
   * single underlying call — never a foreign response's meta.
   *
   * Generic `T` is the `data` payload type. List endpoints use
   * `T = SomeDto[]`; callers that need `meta` use {@link requestEnvelope}.
   *
   * @param method HTTP verb.
   * @param path Path under `/api/v1` (without the prefix), e.g. `/me`.
   * @param opts Body, query, request options.
   */
  private async request<T>(
    method: string,
    path: string,
    opts: {
      query?: QueryRecord;
      body?: unknown;
      requestOptions?: RequestOptions;
    } = {},
  ): Promise<T> {
    return (await this.requestEnvelope<T>(method, path, opts)).data;
  }

  /**
   * The request engine behind {@link request}: auth, retry, dedup and error
   * normalisation, returning the response's OWN `data` together with its OWN
   * `meta`. Endpoints that read `meta` (`total`, `directions`, `effective`,
   * `view`, `next_cursor`, …) MUST come through here: the meta travels with the
   * response it belongs to, so a concurrently resolving request cannot
   * overwrite it (ошибка 90811979: the focus strip read `meta.effective` of a
   * foreign response and lost the focused type's views, leaving the lower zone
   * empty until a manual mode toggle).
   *
   * In-flight dedup has two opt-in lanes, both sharing the whole response
   * envelope: plain GETs by final URL, and — for a single read-only,
   * idempotent route — POSTs by method+URL+body when the caller sets
   * `idempotentPost`. A POST carrying `requestOptions` bypasses its lane, same
   * as a GET (per-caller state must not leak); non-idempotent POSTs never opt
   * in, so they are never collapsed.
   *
   * Both read lanes are epoch-scoped (ошибка da7bbb53): joiners share a fetch
   * only inside the read epoch it was started in, so a slow response computed
   * before a data change is never handed to a read issued after that change.
   */
  private async requestEnvelope<T>(
    method: string,
    path: string,
    opts: {
      query?: QueryRecord;
      body?: unknown;
      requestOptions?: RequestOptions;
      /**
       * Opt-in in-flight dedup for an idempotent POST: identical parallel
       * calls (method+URL+body) share one fetch. Only read-only routes may set
       * it — never a mutating POST.
       */
      idempotentPost?: boolean;
    } = {},
  ): Promise<ResponseEnvelope<T>> {
    if (method === 'GET' && opts.requestOptions === undefined) {
      const url = this.buildUrl(path, opts.query);
      const epoch = this.readEpoch;
      const inflight = this.inflightGets.get(url);
      // Join only a fetch of the CURRENT epoch (ошибка da7bbb53): a GET that
      // started before a data-change boundary may carry a snapshot computed
      // before that change, so a read issued after the boundary must not take
      // its answer. Within one epoch identical parallel GETs still collapse.
      if (inflight !== undefined && inflight.epoch === epoch) {
        return inflight.promise as Promise<ResponseEnvelope<T>>;
      }
      const entry: InflightRead = {
        epoch,
        promise: this.performRequest<T>(method, path, opts),
      };
      entry.promise = entry.promise.finally(() => {
        // Identity check: an older-epoch entry may already be superseded by a
        // newer fetch of the same URL — its own settle must not drop that one.
        if (this.inflightGets.get(url) === entry) this.inflightGets.delete(url);
      });
      this.inflightGets.set(url, entry);
      return entry.promise as Promise<ResponseEnvelope<T>>;
    }
    if (method === 'POST' && opts.idempotentPost === true && opts.requestOptions === undefined) {
      const url = this.buildUrl(path, opts.query);
      const key = `POST ${url}\n${stableBodyKey(opts.body)}`;
      const epoch = this.readEpoch;
      const inflight = this.inflightIdempotentPosts.get(key);
      // Same epoch gate as the GET lane (ошибка da7bbb53): a read-only POST is
      // still a READ, and a run computed before a data change must not be
      // handed to a run issued after it.
      if (inflight !== undefined && inflight.epoch === epoch) {
        return inflight.promise as Promise<ResponseEnvelope<T>>;
      }
      const entry: InflightRead = {
        epoch,
        promise: this.performRequest<T>(method, path, opts),
      };
      entry.promise = entry.promise.finally(() => {
        if (this.inflightIdempotentPosts.get(key) === entry)
          this.inflightIdempotentPosts.delete(key);
      });
      this.inflightIdempotentPosts.set(key, entry);
      return entry.promise as Promise<ResponseEnvelope<T>>;
    }
    return this.performRequest<T>(method, path, opts);
  }

  /**
   * The request engine behind {@link requestEnvelope}: auth, retry, error
   * normalisation. Returns the parsed envelope of the success response.
   */
  private async performRequest<T>(
    method: string,
    path: string,
    opts: {
      query?: QueryRecord;
      body?: unknown;
      requestOptions?: RequestOptions;
      /**
       * Read-only route opt-in of the idempotent POST dedup lane (passed
       * through from {@link requestEnvelope}). Such a POST does NOT change
       * data and hence must not advance the read epoch.
       */
      idempotentPost?: boolean;
    } = {},
  ): Promise<ResponseEnvelope<T>> {
    const url = this.buildUrl(path, opts.query);
    const ro = opts.requestOptions ?? {};
    const networkId = networkIdFromApiPath(path);
    const mutating = method !== 'GET' && method !== 'HEAD';
    // Data-change boundary (ошибка da7bbb53). A write invalidates every GET
    // already in flight: its response may predate the write. Idempotent POSTs
    // are read-only routes that explicitly opted into the dedup lane, so they
    // are not writes and keep the epoch stable.
    const dataChanging = mutating && opts.idempotentPost !== true;
    if (dataChanging) this.invalidateInFlightReads();
    // Автоповтор выключается на один вызов (`RequestOptions.retry: false`):
    // неидемпотентная операция (например apply обновления сервера) при повторе
    // создаёт второй эффект. При выключенном повторе 5xx НЕ перехватывается
    // ветвью ретрая, а штатно разбирается в `parseResponse` — клиент получает
    // код сервера (`UPDATE_INSTALLER_FAILED`), а не `INTERNAL` «превышен лимит
    // повторов».
    const retrying = ro.retry !== false;
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Maintenance gate (задача 479e37ed, требование 9636b1cc): пока сервер
      // обновляется, изменяющий запрос не уходит вовсе — ни первой попыткой,
      // ни повтором. Ответ — тот же канонический `SERVER_UPDATING` с
      // `retry_after`, что вернул бы сервер, поэтому UI показывает причину
      // обслуживания, а не «сервер недоступен». Чтения проходят: их серверный
      // гейт не блокирует.
      if (dataChanging) {
        const maintenance = this.getServerMaintenance();
        if (maintenance !== null) {
          getClientLog()?.info('rest', 'request blocked: server maintenance', {
            method,
            path,
            retry_after: maintenance.retry_after,
          });
          throw serverUpdatingError(maintenance);
        }
      }
      // Link gate (de34b35b): a mutating request for an unreachable network is
      // never sent — not even as a retry after the link dropped mid-flight.
      // Requests without a network context (`me.*`, `networks.create`, …) are
      // gated by the pool-wide health callback: at least one known network and
      // none `connected` (verify remark 1).
      const linkDown = networkId !== null ? this.downNetworks.has(networkId) : this.isServerDown();
      if (mutating && linkDown) {
        throw connectionLostError(
          networkId,
          'Нет соединения с сервером. Действие не выполнено — повторите после восстановления.', // i18n: technical — диагностика EtnError, пользовательский текст по details.kind connection-lost
        );
      }
      // Compose headers per attempt: the API-key is resolved lazily so a key
      // rotation mid-session is picked up without rebuilding the client.
      const headers: Record<string, string> = {
        Authorization: `Bearer ${await this.getApiKey()}`,
        ...this.clientHeaders(),
        Accept: 'application/json',
      };
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (ro.clientRequestId !== undefined) {
        headers['Client-Request-Id'] = ro.clientRequestId;
      }
      if (ro.expectedVersion !== undefined) {
        headers['If-Match'] = String(ro.expectedVersion);
      }
      if (ro.ifNoneMatch !== undefined) {
        headers['If-None-Match'] = ro.ifNoneMatch;
      }

      // Compose the abort signal: internal response timeout, merged with any
      // caller-supplied signal. AbortController that triggers on whichever fires.
      const controller = new AbortController();
      if (networkId !== null) this.trackController(networkId, controller);
      const timeout = setTimeout(
        () => controller.abort(new Error('ETN response timeout')), // i18n: technical — причина отмены fetch во внутреннем AbortController (тайм-аут)
        // Долгий по контракту вызов (apply обновления сервера) задаёт свой
        // тайм-аут; остальные живут общим 30 с.
        ro.timeoutMs ?? this.responseTimeoutMs,
      );
      if (ro.signal !== undefined) {
        // Forward caller-initiated aborts.
        if (ro.signal.aborted) controller.abort(ro.signal.reason);
        else
          ro.signal.addEventListener('abort', () => controller.abort(ro.signal!.reason), {
            once: true,
          });
      }

      // Journal instrumentation (task f051bf95 §3): every attempt is written
      // as INFO (flag-gated), retry scheduling and final failures — always.
      const attemptStarted = Date.now();
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        clearTimeout(timeout);
        if (networkId !== null) this.untrackController(networkId, controller);
        getClientLog()?.info('rest', 'request attempt failed', {
          method,
          path,
          attempt,
          duration_ms: Date.now() - attemptStarted,
          error: errTextShort(err),
        });
        // Caller abort keeps its original error (and is never retried).
        if (ro.signal?.aborted) throw err;
        // Link-down abort (de34b35b): the network (or the whole server for a
        // network-less route) is unreachable — do NOT run the 3 × 30 s retry
        // cycle, surface a typed connection-lost error.
        const linkDown =
          networkId !== null
            ? this.downNetworks.has(networkId) ||
              isConnectionLostReason(controller.signal.reason, networkId)
            : this.isServerDown();
        if (linkDown) {
          getClientLog()?.warn('rest', 'request aborted: network link down', {
            method,
            path,
            networkId: networkId ?? '',
            attempt,
          });
          throw connectionLostError(
            networkId,
            'Нет соединения с сервером. Действие не выполнено — повторите после восстановления.', // i18n: technical — диагностика EtnError, пользовательский текст по details.kind connection-lost
          );
        }
        // Network-level failure (DNS, connection refused, timeout abort, etc.).
        // Retryable unless the caller aborted the request themselves or the
        // call opted out of automatic repeats (`retry: false`): a repeat of a
        // non-idempotent call could duplicate its effect.
        lastError = err instanceof Error ? err : new Error(String(err));
        if (retrying && attempt < MAX_ATTEMPTS) {
          await this.backoff(method, path, attempt, classifyRetryReason(lastError));
          continue;
        }
        const message = `Сетевая ошибка: ${lastError.message}`; // i18n: technical — диагностика EtnError, пользовательский текст по details.kind reason
        const reason = classifyConnectFailure(lastError);
        getClientLog()?.error('rest', 'request failed', {
          method,
          path,
          attempts: attempt,
          reason: classifyRetryReason(lastError),
          error: message,
        });
        // Причина отказа едет в `details` структурно (ошибка 390e9746):
        // диалог подключения показывает её по-человечески и с адресом сервера,
        // не разбирая технический текст исключения.
        throw new EtnError('INTERNAL', message, {
          kind: 'connect-failed',
          reason,
        } satisfies ConnectFailureDetails);
      }
      clearTimeout(timeout);
      if (networkId !== null) this.untrackController(networkId, controller);

      // Retry transient server errors (5xx) once more — unless this call opted
      // out of automatic repeats. A 5xx with `retry: false` falls through to
      // `parseResponse`, so the caller sees the server's own error code.
      //
      // Обслуживание сервера (задача 479e37ed) распознаётся по КОНВЕРТУ с
      // кодом `SERVER_UPDATING`, а не по заголовку `Retry-After` (замечание
      // приёмки): у обслуживания собственный срок повтора, и повтор внутри
      // вызова шёл бы раньше него. Голый `503` — например, от прокси или
      // балансировщика — остаётся обычной транзиентной ошибкой и повторяется
      // (3 попытки), даже если несёт `Retry-After`: заголовок прокси ставит по
      // своим правилам, признак обслуживания — только код в конверте.
      //
      // Тело 503 читается ЗДЕСЬ (и передаётся в `parseResponse`), потому что
      // признак живёт в теле, а не в статусе/заголовках.
      let bodyText: string | undefined;
      let maintenanceRejection = false;
      if (res.status === 503) {
        try {
          bodyText = await readResponseBody(() => res.text(), ro.signal);
          maintenanceRejection = isServerUpdatingBody(bodyText);
        } catch {
          // Тело не прочиталось (обрыв уже начатого ответа): обслуживанием это
          // быть не может — решает обычная ветка повтора/разбора.
          bodyText = undefined;
        }
      }
      if (
        retrying &&
        res.status >= 500 &&
        res.status < 600 &&
        !maintenanceRejection &&
        attempt < MAX_ATTEMPTS
      ) {
        lastError = new Error(`HTTP ${res.status}`); // i18n: technical — диагностика повторной попытки запроса (журнал/последняя ошибка)
        await this.backoff(method, path, attempt, `http_${res.status}`);
        continue;
      }

      getClientLog()?.info('rest', 'request completed', {
        method,
        path,
        attempt,
        duration_ms: Date.now() - attemptStarted,
        status: res.status,
      });
      const envelope = await this.parseResponse<T>(res, ro.signal, bodyText);
      // Completion boundary (ошибка da7bbb53): a GET started while this write
      // was in flight could have been computed by the server BEFORE its commit
      // and delivered after it, so it must not be reused by later reads either.
      if (dataChanging) this.invalidateInFlightReads();
      // Конец обслуживания (задача 479e37ed): успешный `GET /me` сам по себе
      // НЕ доказательство — в обслуживании это обычное чтение с ответом 200.
      // Выход решает смена версии процесса, её показывает публичный `/version`.
      if (method === 'GET' && path === '/me') await this.confirmServerMaintenanceEnded();
      return envelope;
    }

    // Loop exited without returning — exhausted retries.
    const message = lastError
      ? `Превышен лимит повторов: ${lastError.message}` // i18n: technical — диагностика EtnError, пользовательский текст по details.kind/reason
      : 'Неизвестная ошибка запроса'; // i18n: technical — диагностика EtnError, пользовательский текст по details.kind/reason
    getClientLog()?.error('rest', 'request failed', {
      method,
      path,
      attempts: MAX_ATTEMPTS,
      ...(lastError === undefined ? {} : { error: lastError.message }),
    });
    const details: ConnectFailureDetails | undefined =
      lastError === undefined
        ? undefined
        : { kind: 'connect-failed', reason: classifyConnectFailure(lastError) };
    throw new EtnError('INTERNAL', message, details);
  }

  /**
   * Parses a fetch `Response` into its typed success envelope (`data` + the
   * `meta` of THIS response) and converts error envelopes into {@link EtnError}.
   *
   * Тело читается через {@link readResponseBody}: обрыв уже начатого ответа
   * (заголовки получены, сокет закрыт) нормализуется в `EtnError` с причиной
   * (ошибка 69790006), а не уходит сырым `TypeError: terminated`.
   *
   * `bodyText` — уже прочитанное тело (вызывающий прочитал его, чтобы отличить
   * `503 SERVER_UPDATING` от голого 503): второй раз поток не читается.
   */
  private async parseResponse<T>(
    res: Response,
    callerSignal?: AbortSignal,
    bodyText?: string,
  ): Promise<ResponseEnvelope<T>> {
    const text = bodyText ?? (await readResponseBody(() => res.text(), callerSignal));
    const empty = text.length === 0;
    // Заголовки есть у настоящего Response; минимальные макеты в тестах могут
    // их не нести — отсутствие ETag тогда просто `null`.
    const etag = res.headers?.get('etag') ?? null;
    let payload: unknown = undefined;
    if (!empty) {
      try {
        payload = JSON.parse(text);
      } catch {
        // Non-JSON body — fall through to generic error below.
        payload = undefined;
      }
    }

    if (res.status === 204) {
      // 204 No Content (e.g. DELETE) — no body to return.
      return { data: undefined as T, meta: undefined, etag };
    }

    if (res.status === 304) {
      // 304 Not Modified (условный GET по `If-None-Match`): тела нет, это не
      // ошибка. Вызывающий сам решает, какими уже загруженными данными
      // ответить (см. `timelapseHistory`).
      return { data: undefined as T, meta: undefined, etag, notModified: true };
    }

    if (!res.ok) {
      const body = payload as Partial<{ error: EtnErrorBody }> | undefined;
      const err = body?.error;
      if (err) {
        this.notifyVersionRejection(err.code, err.details);
        this.notifyServerUpdating(err.code, err.details);
        throw new EtnError(err.code, err.message, err.details, err.request_id);
      }
      // Server returned an error in a non-canonical shape. Пустое тело ошибки
      // (голый 503 прокси/балансировщика) — всё равно ОТКАЗ: успехом пустой
      // ответ на 4xx/5xx не бывает, иначе вызывающий получил бы `undefined`
      // как данные.
      const code = mapHttpStatus(res.status);
      this.notifyVersionRejection(code, undefined);
      // `status` едет в `details`: по нему `errText` отличает потолок размера
      // (413) от прочих отказов, не разбирая текст ответа (ошибка df6ce440).
      throw new EtnError(code, `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`, {
        status: res.status,
      });
    }

    if (empty) {
      // 2xx без тела — данные отсутствуют (декремент счётчика, DELETE 200…).
      return { data: undefined as T, meta: undefined, etag };
    }

    // Success envelope: either `{ data, meta }` (single) or `{ data: [...], meta }`
    // (list). Both expose `data`; `meta` stays bound to this response.
    const env = payload as ApiSuccess<T> | ApiList<unknown> | undefined;
    if (env && typeof env === 'object' && 'data' in env) {
      return { data: (env as ApiSuccess<T>).data, meta: (env as ApiSuccess<T>).meta, etag };
    }

    // Unexpected success shape (e.g. plain primitive) — return as-is.
    return { data: payload as T, meta: undefined, etag };
  }

  /**
   * Сообщает main о `426 CLIENT_VERSION_UNSUPPORTED` (задача 12fd5b0e): сервер
   * отклонил изменяющий запрос клиента вне диапазона. Признак — канонический
   * код в конверте ошибки либо HTTP 426 в неканоническом ответе; второго
   * диапазона клиент не изобретает.
   */
  private notifyVersionRejection(code: string, details: unknown): void {
    if (code !== 'CLIENT_VERSION_UNSUPPORTED') return;
    this.onClientVersionUnsupported(versionDetailsOrNull(details));
  }

  /**
   * Сообщает владельцу состояния об отказе `503 SERVER_UPDATING` (задача
   * 479e37ed): сервер ушёл в обслуживание до запуска установщика. Дальнейшие
   * изменяющие запросы блокируются до смены версии процесса (успешный
   * `/me` + другой `/version`) или стабильного окна сокета
   * (`maintenance-stable`) — ровно поэтому мало «просто показать ошибку»:
   * следующий клик пользователя не должен снова уходить на сервер раньше
   * `Retry-After`. Версия на входе — последняя наблюдённая `/version`: её
   * смена и будет доказательством, что обновлённый процесс поднялся.
   */
  private notifyServerUpdating(code: string, details: unknown): void {
    if (code !== 'SERVER_UPDATING' || this.serverMaintenance === undefined) return;
    this.serverMaintenance.enter(
      serverUpdatingDetailsOrNull(details),
      'rest',
      this.lastKnownServerVersion,
    );
  }

  /**
   * Конец обслуживания по успешному `GET /me` (задача 479e37ed, вердикт
   * повторной приёмки). `/me` — чтение: сервер в обслуживании отвечает на него
   * 200, поэтому успех сам по себе НЕ выход (раньше он гасил состояние, и
   * причина обслуживания подменялась «нет соединения» до `retry_after`).
   * Выход доказывает только смена версии процесса:
   *
   *  1. состояние не активно — выходить не из чего, запросов нет;
   *  2. ОДИН публичный `GET /version` (`requestRaw`: одна попытка, гейт
   *     обслуживания его не трогает, сервер отвечает 200);
   *  3. решение — общее правило {@link isMaintenanceEndedByVersion}
   *     (`target_version` из состояния либо смена версии от базы эпизода);
   *  4. действующий выход — `leave()` и сигнал владельцу соединения
   *     (принудительный реконнект realtime + проверка совместимости).
   *
   * Ошибка/пустой ответ `/version` оставляет состояние активным: без
   * доказательства изменяющая запись не уходит, а следующий `/me`, стабильный
   * сокет или `retry_after` дадут новую попытку.
   */
  private async confirmServerMaintenanceEnded(): Promise<void> {
    const handle = this.serverMaintenance;
    if (handle === undefined) return;
    const info = handle.get();
    if (info === null) return;
    const observed = await this.observeServerVersion();
    if (!isMaintenanceEndedByVersion(info, observed)) {
      getClientLog()?.info('rest', 'server maintenance exit deferred: server version unchanged', {
        observed: observed ?? '',
        entry: info.entry_version ?? '',
        target: info.target_version ?? '',
      });
      return;
    }
    if (handle.leave() !== true) return;
    getClientLog()?.info('rest', 'server maintenance ended: server version changed', {
      observed: observed ?? '',
      entry: info.entry_version ?? '',
      target: info.target_version ?? '',
    });
    try {
      this.onServerMaintenanceEnded();
    } catch {
      // Колбэк владельца не должен ломать ответ успешного `/me`.
    }
  }

  /**
   * Один публичный `GET /version` для проверки выхода из обслуживания.
   * Ошибка (таймаут, 5xx, обрыв) — `null`: доказательства нет, состояние
   * остаётся активным.
   */
  private async observeServerVersion(): Promise<string | null> {
    try {
      const response = await this.getVersion();
      return typeof response?.version === 'string' ? response.version : null;
    } catch (err) {
      getClientLog()?.info('rest', 'server maintenance version check failed', {
        error: errTextShort(err),
      });
      return null;
    }
  }

  /**
   * Заголовки версии клиента — единственный источник пары `Client-Id` +
   * `Client-Version` для ВСЕХ запросов этого класса (требование 339b507f):
   * обычных, вложений, raw-скачивания, печати и публичных `/health`/`/version`.
   *
   * Каждое место, где строится объект заголовков, обязано подмешать их через
   * спред; пропуск в одном месте — `426 CLIENT_VERSION_UNSUPPORTED` на
   * изменяющем запросе. Дубль литерала заголовка мимо этого метода краснит
   * сторож `client/tests/guard-rest-client-version-header.test.ts`.
   */
  private clientHeaders(): Record<string, string> {
    return { 'Client-Id': this.getClientId(), 'Client-Version': this.clientVersion };
  }

  /** Builds the final URL with query string. Array values are repeated. */
  private buildUrl(path: string, query?: QueryRecord): string {
    const url = `${this.baseUrl}/api/v1${path.startsWith('/') ? path : `/${path}`}`;
    if (!query) return url;
    const params = new URLSearchParams();
    for (const [key, raw] of Object.entries(query)) {
      if (raw === undefined || raw === null) continue;
      if (Array.isArray(raw)) {
        for (const v of raw) {
          if (v !== undefined && v !== null) params.append(key, String(v));
        }
      } else {
        params.append(key, String(raw));
      }
    }
    const qs = params.toString();
    return qs.length > 0 ? `${url}?${qs}` : url;
  }

  /**
   * Exponential backoff with full jitter (0 .. base*2^(attempt-1)), capped.
   * Journals the pause (INFO, flag-gated) so a trace explains every gap
   * between attempts (task f051bf95 §3).
   */
  private async backoff(
    method: string,
    path: string,
    attempt: number,
    reason: string,
  ): Promise<void> {
    const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
    const delay = Math.floor(this.random() * ceiling);
    getClientLog()?.info('rest', 'retry scheduled', {
      method,
      path,
      attempt,
      reason,
      backoff_ms: delay,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  }

  // -------------------------------------------------------------------------
  // §3 Authentication & current user
  // -------------------------------------------------------------------------

  /** `GET /me` — verify the key, fetch the current user. */
  public async getMe(): Promise<import('@etn/shared').CurrentUser> {
    return this.request('GET', '/me');
  }

  /** `PATCH /me` — edit own profile (display_name only on the MVP). */
  public async updateMe(
    displayName: string | null,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').CurrentUser> {
    return this.request('PATCH', '/me', {
      body: { display_name: displayName },
      requestOptions: opts,
    });
  }

  /** `GET /me/keys` — list own API-keys (prefix only). */
  public async listMyKeys(): Promise<import('@etn/shared').ApiKey[]> {
    return this.request('GET', '/me/keys');
  }

  /** `POST /me/keys` — create a key; the full secret is returned exactly once. */
  public async createMyKey(
    input: import('@etn/shared').CreateApiKeyInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ApiKeyWithSecret> {
    return this.request('POST', '/me/keys', { body: input, requestOptions: opts });
  }

  /** `DELETE /me/keys/{id}` — revoke an own key. */
  public async deleteMyKey(id: string, opts?: RequestOptions): Promise<void> {
    await this.request('DELETE', `/me/keys/${encodeURIComponent(id)}`, { requestOptions: opts });
  }

  /**
   * `GET /users/me/settings` — all server-level (L3s) settings of the current
   * user as a «key → JSON value» map (ADR 3a829d25, task f57524ab; spec
   * operation e7e07b24).
   */
  public async getMySettings(): Promise<import('@etn/shared').UserSettingsMap> {
    return this.request('GET', '/users/me/settings');
  }

  /**
   * `PUT /users/me/settings/{key}` — set one server-level user setting. The
   * server validates the value shape (e.g. `comment_hotkeys` must be a string
   * map).
   */
  public async setMySetting(key: string, value: unknown, opts?: RequestOptions): Promise<void> {
    await this.request('PUT', `/users/me/settings/${encodeURIComponent(key)}`, {
      body: { value },
      requestOptions: opts,
    });
  }

  // -------------------------------------------------------------------------
  // Фоновая картинка карты (0.16.1, задача 80324150; операция 31ef478a)
  // -------------------------------------------------------------------------

  /**
   * `GET /users/me/wallpaper?network_id=<uuid>` — метаданные фоновой картинки
   * пользователя В ЗАДАННОЙ СЕТИ (сущность user_files, ADR a5888535; ревизия
   * 2026-11-13, задача 5db41abf). `404` — в этой сети картинки нет (штатное
   * состояние «без картинки», не ошибка клиента).
   */
  public async getWallpaper(networkId: string): Promise<import('@etn/shared').WallpaperInfo> {
    return this.request('GET', `/users/me/wallpaper?network_id=${encodeURIComponent(networkId)}`);
  }

  /**
   * `GET /users/me/wallpaper/raw` — байты картинки. Тело бинарное, поэтому
   * запрос идёт мимо JSON-обёртки (как `getAttachmentRaw`). `etag` —
   * серверный `content_hash` в кавычках (для локального кэша); заголовок
   * может отсутствовать — тогда хеш считает вызывающий.
   */
  public async getWallpaperRaw(networkId: string): Promise<{
    contentType: string;
    body: Buffer;
    etag: string | null;
  }> {
    const url =
      `${this.baseUrl}/api/v1/users/me/wallpaper/raw` +
      `?network_id=${encodeURIComponent(networkId)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await this.getApiKey()}`,
      ...this.clientHeaders(),
      Accept: '*/*',
    };
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new EtnError(
        mapHttpStatus(res.status),
        `wallpaper download failed: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      );
    }
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    return {
      contentType,
      body: Buffer.from(await readResponseBody(() => res.arrayBuffer())),
      etag: res.headers.get('etag'),
    };
  }

  /**
   * `PUT /users/me/wallpaper` — загрузка/перезапись картинки (JSON-ветка
   * контракта: `{data_base64, mime_type, meta}`). Клиент готовит байты сам
   * (даунскейл, метаданные светлоты — задача 80324150), сервер их валидирует.
   */
  public async uploadWallpaper(
    networkId: string,
    input: {
      data_base64: string;
      mime_type: string;
      meta: import('@etn/shared').WallpaperMeta;
    },
  ): Promise<import('@etn/shared').WallpaperInfo> {
    return this.request('PUT', `/users/me/wallpaper?network_id=${encodeURIComponent(networkId)}`, {
      body: input,
    });
  }

  /**
   * `DELETE /users/me/wallpaper?network_id=<uuid>` — отказ от картинки в этой
   * сети (идемпотентен, 204); картинки других сетей не трогает.
   */
  public async deleteWallpaper(networkId: string): Promise<void> {
    await this.request('DELETE', `/users/me/wallpaper?network_id=${encodeURIComponent(networkId)}`);
  }

  /**
   * `GET /users/me/language-settings` — «язык приложения» пользователя
   * (`null` — наследование) и эффективный язык по каждой доступной сети
   * (ADR daab6ac4 §3, задача f99f0542). Резолвинг выполняет сервер; клиент
   * цепочку наследования не собирает.
   */
  public async getMyLanguageSettings(): Promise<import('@etn/shared').UserLanguageSettings> {
    return this.request('GET', '/users/me/language-settings');
  }

  // -------------------------------------------------------------------------
  // §4 Admin: users
  // -------------------------------------------------------------------------

  /** `GET /admin/users`. */
  public async adminListUsers(): Promise<import('@etn/shared').User[]> {
    return this.request('GET', '/admin/users');
  }

  /**
   * `GET /admin/settings/language` — язык сервера по умолчанию, нижняя ступень
   * наследования языка интерфейса (ADR daab6ac4 §1–2, задача f99f0542).
   */
  public async getServerLanguage(): Promise<import('@etn/shared').ServerLanguageSettings> {
    return this.request('GET', '/admin/settings/language');
  }

  /** `PUT /admin/settings/language` — сменить язык сервера (админ). */
  public async setServerLanguage(
    language: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ServerLanguageSettings> {
    return this.request('PUT', '/admin/settings/language', {
      body: { language },
      requestOptions: opts,
    });
  }

  /** `POST /admin/users` — create a user (admin); a key is generated for hand-off. */
  public async adminCreateUser(
    input: import('@etn/shared').CreateUserInput,
    opts?: RequestOptions,
  ): Promise<AdminUserWithKey> {
    return this.request('POST', '/admin/users', { body: input, requestOptions: opts });
  }

  /** `GET /admin/users/{id}`. */
  public async adminGetUser(id: string): Promise<import('@etn/shared').User> {
    return this.request('GET', `/admin/users/${encodeURIComponent(id)}`);
  }

  /** `PATCH /admin/users/{id}`. */
  public async adminUpdateUser(
    id: string,
    input: import('@etn/shared').UpdateUserInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').User> {
    return this.request('PATCH', `/admin/users/${encodeURIComponent(id)}`, {
      body: input,
      requestOptions: { ...opts, expectedVersion },
    });
  }

  /** `DELETE /admin/users/{id}` — protected for the first user (422). */
  public async adminDeleteUser(
    id: string,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request('DELETE', `/admin/users/${encodeURIComponent(id)}`, {
      requestOptions: { ...opts, expectedVersion },
    });
  }

  /** `POST /admin/users/{id}/keys` — generate a transferable key for a user. */
  public async adminCreateUserKey(
    id: string,
    input: import('@etn/shared').CreateApiKeyInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ApiKeyWithSecret> {
    return this.request('POST', `/admin/users/${encodeURIComponent(id)}/keys`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `DELETE /admin/users/{id}/keys/{keyId}`. */
  public async adminDeleteUserKey(id: string, keyId: string, opts?: RequestOptions): Promise<void> {
    await this.request(
      'DELETE',
      `/admin/users/${encodeURIComponent(id)}/keys/${encodeURIComponent(keyId)}`,
      { requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // §4.2 Admin: networks & audit
  // -------------------------------------------------------------------------

  /** `GET /admin/networks` — all networks (admin). */
  public async adminListNetworks(): Promise<import('@etn/shared').Network[]> {
    return this.request('GET', '/admin/networks');
  }

  /** `DELETE /admin/networks/{id}` — force-delete a network. */
  public async adminDeleteNetwork(id: string, opts?: RequestOptions): Promise<void> {
    await this.request('DELETE', `/admin/networks/${encodeURIComponent(id)}`, {
      requestOptions: opts,
    });
  }

  /**
   * `GET /admin/audit` — query the audit log (admin).
   *
   * REST отдаёт список `{ data, meta: { total, offset, limit } }`; метод
   * собирает его в `{ entries, total }` — форма IPC/рендерера (ошибка
   * 0111ca49: раньше `request()` возвращал только `data`-массив, а админ-панель
   * ждала `{ entries, total }`). `total` — размер окна до пагинации; при
   * отсутствии `meta.total` берётся размер страницы.
   */
  public async adminListAudit(query?: import('@etn/shared').AuditQuery): Promise<AuditListResult> {
    const q: QueryRecord = {};
    if (query) {
      if (query.actor !== undefined) q['actor'] = query.actor;
      if (query.network !== undefined) q['network'] = query.network;
      if (query.category !== undefined) q['category'] = query.category;
      if (query.from !== undefined) q['from'] = query.from;
      if (query.to !== undefined) q['to'] = query.to;
      if (query.limit !== undefined) q['limit'] = query.limit;
      if (query.offset !== undefined) q['offset'] = query.offset;
    }
    const { data: entries, meta: envelope } = await this.requestEnvelope<AuditLogEntry[]>(
      'GET',
      '/admin/audit',
      { query: Object.keys(q).length ? q : undefined },
    );
    const meta = envelope as { total?: number } | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : entries.length;
    return { entries, total };
  }

  // -------------------------------------------------------------------------
  // §5 Networks
  // -------------------------------------------------------------------------

  /** `GET /networks` — networks the user can see. */
  public async listNetworks(): Promise<import('@etn/shared').NetworkListItem[]> {
    return this.request('GET', '/networks');
  }

  /** `POST /networks` — create a network; caller becomes owner, HOME created. */
  public async createNetwork(
    input: import('@etn/shared').CreateNetworkInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Network> {
    return this.request('POST', '/networks', { body: input, requestOptions: opts });
  }

  /** `GET /networks/{id}`. */
  public async getNetwork(id: string): Promise<import('@etn/shared').Network> {
    return this.request('GET', `/networks/${encodeURIComponent(id)}`);
  }

  /** `PATCH /networks/{id}` — owner-only metadata change. */
  public async updateNetwork(
    id: string,
    input: import('@etn/shared').UpdateNetworkInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Network> {
    return this.request('PATCH', `/networks/${encodeURIComponent(id)}`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `GET /networks/{id}/members`. */
  public async listMembers(id: string): Promise<import('@etn/shared').NetworkMember[]> {
    return this.request('GET', `/networks/${encodeURIComponent(id)}/members`);
  }

  /** `POST /networks/{id}/members` — add a member. */
  public async addMember(
    id: string,
    input: import('@etn/shared').AddMemberInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').NetworkMember> {
    return this.request('POST', `/networks/${encodeURIComponent(id)}/members`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{id}/members/{uid}` — role change / ownership transfer. */
  public async updateMember(
    id: string,
    userId: string,
    input: import('@etn/shared').UpdateMemberInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').NetworkMember> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { body: input, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{id}/members/{uid}` — remove a member. */
  public async removeMember(id: string, userId: string, opts?: RequestOptions): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { requestOptions: opts },
    );
  }

  /** `GET /networks/{id}/preferences` — all user preference keys for the network. */
  public async getPreferences(id: string): Promise<import('@etn/shared').UserPreferenceEntry[]> {
    return this.request('GET', `/networks/${encodeURIComponent(id)}/preferences`);
  }

  /** `PUT /networks/{id}/preferences/{key}`. */
  public async setPreference(
    id: string,
    key: string,
    value: unknown,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').UserPreferenceEntry> {
    return this.request(
      'PUT',
      `/networks/${encodeURIComponent(id)}/preferences/${encodeURIComponent(key)}`,
      {
        body: { value },
        requestOptions: opts,
      },
    );
  }

  /** `DELETE /networks/{id}/preferences/{key}` — удалить ключ предпочтения (идемпотентно). */
  public async deletePreference(id: string, key: string, opts?: RequestOptions): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(id)}/preferences/${encodeURIComponent(key)}`,
      { requestOptions: opts },
    );
  }

  /**
   * `GET /networks/{id}/statistics` — сводка по мыслесети (задача c69b078d,
   * 0.9.1): числа суммируются по всем слоям сети.
   */
  public async networkStatistics(id: string): Promise<import('@etn/shared').NetworkStats> {
    return this.request('GET', `/networks/${encodeURIComponent(id)}/statistics`);
  }

  /**
   * `GET /networks/{id}/timelapse-history` — снимок метаданных истории
   * таймлапса (0.18.1, задача 3ebe4827; контракт 31f2bcdc, ADR b1a6fe13).
   * Ответ — компактные кортежи мыслей, связей и дневниковых записей; сжатие
   * gzip/br `fetch` декодирует прозрачно.
   *
   * ETag/304 (0.18.1, задача 17938f0d). Снимок запоминается вместе с ETag
   * ответа в ключе (отпечаток API-ключа, сеть, слой). Повторное открытие вида
   * шлёт `If-None-Match`; совпавший ETag даёт 304 без тела — возвращается уже
   * загруженный снимок (11 МБ по сети не передаются повторно). 304 без записи
   * кэша (запись вытеснена) повторяет запрос без условия. Смена слоя, ключа
   * или поколения данных меняет ETag на сервере — приходит 200 с новым
   * снимком, ложный 304 исключён. `layerId` — слой сессии, в котором открыт
   * вид (ключ кэша; сам запрос слой берёт из сессии API-ключа на сервере).
   */
  public async timelapseHistory(id: string, layerId?: string): Promise<TimelapseHistory> {
    const apiKey = await this.getApiKey();
    const cacheKey = `${apiKeyFingerprint(apiKey)}\n${id}\n${layerId ?? ''}`;
    const cached = this.timelapseHistoryCache.get(cacheKey);
    const path = `/networks/${encodeURIComponent(id)}/timelapse-history`;
    // requestOptions передаётся всегда: in-flight GET-дедуп ключуется только
    // URL, а записи кэша различаются слоем и ключом — склеивать такие чтения
    // нельзя (иначе снимок одного слоя попал бы под ключ другого).
    const envelope = await this.requestEnvelope<TimelapseHistory>(
      'GET',
      path,
      { requestOptions: cached === undefined ? {} : { ifNoneMatch: cached.etag } },
    );
    if (envelope.notModified === true) {
      if (cached !== undefined) {
        const etag = envelope.etag ?? cached.etag;
        if (etag !== cached.etag) {
          this.timelapseHistoryCache.set(cacheKey, { etag, snapshot: cached.snapshot });
        }
        return cached.snapshot;
      }
      // 304 без снимка в кэше (запись вытеснена между запросами) — условный
      // запрос без тела бесполезен: получаем снимок обычным запросом.
      const unconditional = await this.requestEnvelope<TimelapseHistory>(
        'GET',
        path,
        { requestOptions: {} },
      );
      this.rememberTimelapseHistory(cacheKey, unconditional);
      return unconditional.data;
    }
    this.rememberTimelapseHistory(cacheKey, envelope);
    return envelope.data;
  }

  /** Запомнить снимок истории таймлапса и его ETag (только с ETag). */
  private rememberTimelapseHistory(
    cacheKey: string,
    envelope: ResponseEnvelope<TimelapseHistory>,
  ): void {
    const etag = envelope.etag ?? null;
    if (envelope.data === undefined || etag === null) {
      this.timelapseHistoryCache.delete(cacheKey);
      return;
    }
    this.timelapseHistoryCache.delete(cacheKey);
    while (this.timelapseHistoryCache.size >= TIMELAPSE_HISTORY_CACHE_LIMIT) {
      const oldest = this.timelapseHistoryCache.keys().next().value;
      if (oldest === undefined) break;
      this.timelapseHistoryCache.delete(oldest);
    }
    this.timelapseHistoryCache.set(cacheKey, { etag, snapshot: envelope.data });
  }

  /**
   * `GET /networks/{id}/timelapse-diary` — подписи дневниковых записей
   * таймлапса (0.18.1, волна 19, задача bf964f1d; требование b7227b2b,
   * контракт `rest:timelapse-diary.get`). Ответ — массив `TimelapseDiaryLabel`
   * (`id`, `displayTitle`, `title`, `valid_from`, `valid_to`, `use_time`).
   *
   * ETag/304 — тот же принцип, что у `timelapseHistory`: набор подписей
   * запоминается вместе с ETag в ключе (отпечаток API-ключа, сеть, слой);
   * повторное открытие вида при включённой опции шлёт `If-None-Match`, 304 без
   * тела возвращает уже загруженный набор; 304 без записи кэша повторяет
   * запрос без условия. Смена слоя, ключа или поколение данных сети меняют
   * ETag на сервере — ложный 304 исключён. `layerId` — слой сессии, в котором
   * открыт вид (ключ кэша; сам запрос слой берёт из сессии API-ключа).
   */
  public async timelapseDiary(id: string, layerId?: string): Promise<TimelapseDiaryLabel[]> {
    const apiKey = await this.getApiKey();
    const cacheKey = `${apiKeyFingerprint(apiKey)}\n${id}\n${layerId ?? ''}`;
    const cached = this.timelapseDiaryCache.get(cacheKey);
    const path = `/networks/${encodeURIComponent(id)}/timelapse-diary`;
    // requestOptions передаётся всегда: in-flight GET-дедуп ключуется только
    // URL, а записи кэша различаются слоем и ключом (как у истории).
    const envelope = await this.requestEnvelope<TimelapseDiaryLabel[]>(
      'GET',
      path,
      { requestOptions: cached === undefined ? {} : { ifNoneMatch: cached.etag } },
    );
    if (envelope.notModified === true) {
      if (cached !== undefined) {
        const etag = envelope.etag ?? cached.etag;
        if (etag !== cached.etag) {
          this.timelapseDiaryCache.set(cacheKey, { etag, labels: cached.labels });
        }
        return cached.labels;
      }
      // 304 без набора в кэше (запись вытеснена) — получаем набор обычным запросом.
      const unconditional = await this.requestEnvelope<TimelapseDiaryLabel[]>(
        'GET',
        path,
        { requestOptions: {} },
      );
      this.rememberTimelapseDiary(cacheKey, unconditional);
      return unconditional.data;
    }
    this.rememberTimelapseDiary(cacheKey, envelope);
    return envelope.data;
  }

  /** Запомнить набор дневниковых подписей и его ETag (только с ETag). */
  private rememberTimelapseDiary(
    cacheKey: string,
    envelope: ResponseEnvelope<TimelapseDiaryLabel[]>,
  ): void {
    const etag = envelope.etag ?? null;
    if (envelope.data === undefined || etag === null) {
      this.timelapseDiaryCache.delete(cacheKey);
      return;
    }
    this.timelapseDiaryCache.delete(cacheKey);
    while (this.timelapseDiaryCache.size >= TIMELAPSE_DIARY_CACHE_LIMIT) {
      const oldest = this.timelapseDiaryCache.keys().next().value;
      if (oldest === undefined) break;
      this.timelapseDiaryCache.delete(oldest);
    }
    this.timelapseDiaryCache.set(cacheKey, { etag, labels: envelope.data });
  }

  // -------------------------------------------------------------------------
  // §6 Thoughts
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/thoughts/{id}` — `?at_layer_id=<id>` открывает мысль в конкретном слое. */
  public async getThought(
    networkId: string,
    id: string,
    atLayerId?: string,
  ): Promise<import('@etn/shared').Thought> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(id)}`,
      atLayerId !== undefined ? { query: { at_layer_id: atLayerId } } : undefined,
    );
  }

  /** `POST /networks/{nid}/thoughts/{id}/focus` — record view + fetch neighbours. */
  public async focusThought(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').FocusResponse> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(id)}/focus`,
    );
  }

  /** `POST /networks/{nid}/thoughts` — create a thought (optionally with a link). */
  public async createThought(
    networkId: string,
    input: import('@etn/shared').ThoughtCreateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Thought> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/thoughts`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/thoughts/{id}` — `If-Match` is required. */
  public async updateThought(
    networkId: string,
    id: string,
    input: import('@etn/shared').ThoughtUpdateInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Thought> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(id)}`,
      { body: input, requestOptions: { ...opts, expectedVersion } },
    );
  }

  /** `DELETE /networks/{nid}/thoughts/{id}` — `If-Match` is required; HOME → 422. */
  public async deleteThought(
    networkId: string,
    id: string,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(id)}`,
      { requestOptions: { ...opts, expectedVersion } },
    );
  }

  /**
   * `GET /networks/{nid}/thoughts/{id}/neighbors`.
   *
   * `linkFilter` (ошибка e5cee08e) уходит теми же query-параметрами, что
   * разбирает сервер (`parseLinkTypeFilterQuery`): повторяемый `link_type_id`
   * + `include_structural`. Позволяет превью соседей на холсте подчиняться
   * тому же фильтру типов связей, что и сама карта.
   */
  public async getNeighbors(
    networkId: string,
    id: string,
    query?: {
      dir?: import('@etn/shared').FocusDir;
      sort?: import('@etn/shared').SortKind;
      order?: import('@etn/shared').SortOrder;
      limit?: number;
      offset?: number;
      type_id?: string[];
      linkFilter?: import('@etn/shared').LinkTypeFilterInput;
    },
  ): Promise<import('@etn/shared').FocusNeighbor[]> {
    return (await this.getNeighborsEnvelope(networkId, id, query)).data;
  }

  /**
   * `GET …/neighbors` with the response's own `meta` (page counters). Shared by
   * {@link getNeighbors} (data only) and {@link getNeighborsPage} (data + meta).
   */
  private async getNeighborsEnvelope(
    networkId: string,
    id: string,
    query?: {
      dir?: import('@etn/shared').FocusDir;
      sort?: import('@etn/shared').SortKind;
      order?: import('@etn/shared').SortOrder;
      limit?: number;
      offset?: number;
      type_id?: string[];
      linkFilter?: import('@etn/shared').LinkTypeFilterInput;
      show_inactive?: boolean;
      show_trash?: boolean;
    },
  ): Promise<ResponseEnvelope<import('@etn/shared').FocusNeighbor[]>> {
    const q: QueryRecord = {};
    if (query) {
      if (query.dir !== undefined) q['dir'] = query.dir;
      if (query.sort !== undefined) q['sort'] = query.sort;
      if (query.order !== undefined) q['order'] = query.order;
      if (query.limit !== undefined) q['limit'] = query.limit;
      if (query.offset !== undefined) q['offset'] = query.offset;
      if (query.type_id !== undefined) q['type_id'] = query.type_id;
      if (query.show_inactive !== undefined) q['show_inactive'] = query.show_inactive;
      if (query.show_trash !== undefined) q['show_trash'] = query.show_trash;
      if (query.linkFilter !== undefined) {
        if (query.linkFilter.type_ids !== undefined) q['link_type_id'] = query.linkFilter.type_ids;
        if (query.linkFilter.include_structural !== undefined) {
          q['include_structural'] = query.linkFilter.include_structural ? 'true' : 'false';
        }
      }
    }
    return this.requestEnvelope<import('@etn/shared').FocusNeighbor[]>(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(id)}/neighbors`,
      { query: Object.keys(q).length ? q : undefined },
    );
  }

  /**
   * `GET /networks/{nid}/thoughts/{id}/neighbors` с метаданными пагинации
   * (`meta.total`) — источник порционной подгрузки секторов карты мыслей
   * (задача c8fa74ba). Отличие от {@link getNeighbors} только в возврате:
   * тот отдаёт массив и теряет `meta`, здесь `total`/`limit`/`offset` берутся
   * из конверта ЭТОГО ответа (не из общего поля клиента).
   */
  public async getNeighborsPage(
    networkId: string,
    id: string,
    query?: {
      dir?: import('@etn/shared').FocusDir;
      sort?: import('@etn/shared').SortKind;
      order?: import('@etn/shared').SortOrder;
      limit?: number;
      offset?: number;
      type_id?: string[];
      linkFilter?: import('@etn/shared').LinkTypeFilterInput;
      /** `show_inactive` — панель «Граф» сама скрывает неактивных из отрисовки. */
      show_inactive?: boolean;
      /** `show_trash` — панель «Граф» сама скрывает корзину по настройке. */
      show_trash?: boolean;
    },
  ): Promise<import('@etn/shared').NeighborPage> {
    const { data: items, meta } = await this.getNeighborsEnvelope(networkId, id, query);
    const page = meta as { total?: number; limit?: number; offset?: number } | undefined;
    return {
      items,
      total: page?.total ?? items.length,
      limit: page?.limit ?? items.length,
      offset: page?.offset ?? 0,
    };
  }

  /** `POST /networks/{nid}/thoughts/batch`. */
  public async batchThoughts(
    networkId: string,
    input: import('@etn/shared').ThoughtBatchInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ThoughtBatchResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/thoughts/batch`, {
      body: input,
      requestOptions: opts,
    });
  }

  /**
   * `POST /networks/{nid}/thoughts/copy-batch` — paste a clipboard snapshot
   * under `parent_thought_id` (workplan L26). The whole batch runs in one
   * server transaction; the response carries the id-map the client may want
   * to remap references to. A fresh `Client-Request-Id` is generated per
   * call so the server's idempotency layer does not collapse retries of
   * different pastes.
   */
  public async copyThoughtsBatch(
    networkId: string,
    input: import('@etn/shared').ThoughtCopyInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ThoughtCopyResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/thoughts/copy-batch`, {
      body: input,
      requestOptions: { ...opts, clientRequestId: opts?.clientRequestId ?? randomUUID() },
    });
  }

  /** `POST /networks/{nid}/thoughts/resolve` — lightweight metadata for ≤100 ids. */
  public async resolveThoughts(
    networkId: string,
    ids: string[],
  ): Promise<import('@etn/shared').ThoughtRef[]> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/thoughts/resolve`, {
      body: { ids },
    });
  }

  /** `PUT /networks/{nid}/thoughts/{fid}/focus-preferences`. */
  public async setFocusPreferences(
    networkId: string,
    focusId: string,
    input: import('@etn/shared').FocusPreferencesInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').UserFocusPreferences> {
    return this.request(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(focusId)}/focus-preferences`,
      { body: input, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/thoughts/{fid}/focus-order`. */
  public async setFocusOrder(
    networkId: string,
    focusId: string,
    input: import('@etn/shared').FocusOrderInput,
    opts?: RequestOptions,
  ): Promise<FocusOrderResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(focusId)}/focus-order`,
      { body: input, requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // §7 Links
  // -------------------------------------------------------------------------
  // `POST /links` и `DELETE /links/{id}` сняты 0.8.1 (требование 3ea5c6af,
  // ошибка 6dcd6db7): создание/удаление рёбер — пакетные операции
  // `POST /thoughts/batch` и запись свойств-связей.

  /** `GET /networks/{nid}/links/{id}` — `?at_layer_id=<id>` открывает связь в конкретном слое. */
  public async getLink(
    networkId: string,
    id: string,
    atLayerId?: string,
  ): Promise<import('@etn/shared').Link> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(id)}`,
      atLayerId !== undefined ? { query: { at_layer_id: atLayerId } } : undefined,
    );
  }

  /** `PATCH /networks/{nid}/links/{id}` — `If-Match` required. */
  public async updateLink(
    networkId: string,
    id: string,
    input: import('@etn/shared').LinkUpdateInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Link> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(id)}`,
      { body: input, requestOptions: { ...opts, expectedVersion } },
    );
  }

  /** `GET /networks/{nid}/thoughts/{id}/links?group=type` — grouped editor view. */
  public async listLinksByThought(
    networkId: string,
    thoughtId: string,
    showInactive?: boolean,
    showTrash?: boolean,
  ): Promise<import('@etn/shared').ThoughtLinksGrouped> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/links`,
      {
        query: {
          group: 'type',
          ...(showInactive === undefined ? {} : { show_inactive: showInactive }),
          ...(showTrash === undefined ? {} : { show_trash: showTrash }),
        },
      },
    );
  }

  // -------------------------------------------------------------------------
  // §8 Types (thought / link) + property definitions
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/thought-types`. */
  public async listThoughtTypes(networkId: string): Promise<import('@etn/shared').ThoughtType[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/thought-types`);
  }

  /** `GET /networks/{nid}/thought-types/counts` — own record count per type
   *  id (task «Улучшить диалог редактирования типов мыслей и связей»); the
   *  type-manager list sums a group type's total over its subtree itself. */
  public async getThoughtTypeCounts(networkId: string): Promise<Record<string, number>> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/thought-types/counts`);
  }

  /** `GET /networks/{nid}/thought-types/{id}` — один тип мысли (задача 59119797). */
  public async getThoughtType(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').ThoughtType> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(id)}`,
    );
  }

  /** `POST /networks/{nid}/thought-types`. */
  public async createThoughtType(
    networkId: string,
    input: import('@etn/shared').ThoughtTypeInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ThoughtType> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/thought-types`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/thought-types/{id}` — `If-Match` required. */
  public async updateThoughtType(
    networkId: string,
    id: string,
    input: import('@etn/shared').ThoughtTypeUpdateInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ThoughtType> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(id)}`,
      { body: input, requestOptions: { ...opts, expectedVersion } },
    );
  }

  /** `DELETE /networks/{nid}/thought-types/{id}` — `If-Match` required, `?force=1`. */
  public async deleteThoughtType(
    networkId: string,
    id: string,
    expectedVersion: number,
    opts?: { force?: boolean } & RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(id)}`,
      { query: opts?.force ? { force: '1' } : undefined, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/link-types`. */
  public async listLinkTypes(networkId: string): Promise<import('@etn/shared').LinkType[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/link-types`);
  }

  /** `GET /networks/{nid}/link-types/counts` — the link-type analogue of
   *  {@link getThoughtTypeCounts}. */
  public async getLinkTypeCounts(networkId: string): Promise<Record<string, number>> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/link-types/counts`);
  }

  /** `GET /networks/{nid}/link-types/{id}` — один тип связи (задача 59119797). */
  public async getLinkType(networkId: string, id: string): Promise<import('@etn/shared').LinkType> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/link-types/${encodeURIComponent(id)}`,
    );
  }

  /** `PATCH /networks/{nid}/link-types/{id}` — `If-Match` required. */
  public async updateLinkType(
    networkId: string,
    id: string,
    input: import('@etn/shared').LinkTypeUpdateInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LinkType> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/link-types/${encodeURIComponent(id)}`,
      { body: input, requestOptions: { ...opts, expectedVersion } },
    );
  }

  /** URL path of a type-kind collection (`thought-types` / `link-types`). */
  private static typeCollectionPath(networkId: string, ownerType: TypeOwnerType): string {
    const kind = ownerType === 'thought_type' ? 'thought-types' : 'link-types';
    return `/networks/${encodeURIComponent(networkId)}/${kind}`;
  }

  /** `GET /networks/{nid}/{kind}-types/{id}/properties` — effective (L21)
   *  definitions: the type's own plus inherited from ancestors. */
  public async listTypeProperties(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
  ): Promise<import('@etn/shared').EffectiveTypeProperty[]> {
    return this.request(
      'GET',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties`,
    );
  }

  /** `POST /networks/{nid}/{kind}-types/{id}/properties` — create a definition. */
  public async createTypeProperty(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    input: import('@etn/shared').AttachPropertyInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').PropertyDefinition> {
    return this.request(
      'POST',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties`,
      { body: input, requestOptions: opts },
    );
  }

  /** `PATCH …/types/{id}/properties/{propId}` — update a definition. */
  public async updateTypeProperty(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    propertyId: string,
    input: import('@etn/shared').PropertyDefinitionUpdateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').PropertyDefinition> {
    return this.request(
      'PATCH',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties/${encodeURIComponent(propertyId)}`,
      { body: input, requestOptions: opts },
    );
  }

  /** `DELETE …/types/{id}/properties/{propId}` — delete a definition (+values). */
  public async deleteTypeProperty(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    propertyId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties/${encodeURIComponent(propertyId)}`,
      { requestOptions: opts },
    );
  }

  /** `PUT …/types/{id}/properties/reorder` — assign positions by id order. */
  public async reorderTypeProperties(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    orderedIds: string[],
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').PropertyDefinition[]> {
    return this.request(
      'PUT',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties/reorder`,
      { body: { ordered_ids: orderedIds }, requestOptions: opts },
    );
  }

  /** `PUT …/types/{id}/properties/{propId}/default` — L21: set (`value`) or
   *  clear (`null`) a type's default-value override of an inherited property. */
  public async setTypePropertyDefaultOverride(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    propertyId: string,
    value: string | number | boolean | string[] | null,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'PUT',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties/${encodeURIComponent(propertyId)}/default`,
      { body: { value }, requestOptions: opts },
    );
  }

  /** `PUT …/types/{id}/properties/{propId}/description` — set (`description`)
   *  or clear (`null`) a type's description override of an inherited property. */
  public async setTypePropertyDescriptionOverride(
    networkId: string,
    ownerType: TypeOwnerType,
    typeId: string,
    propertyId: string,
    description: string | null,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'PUT',
      `${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(typeId)}/properties/${encodeURIComponent(propertyId)}/description`,
      { body: { description }, requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // §8b Thought-type views (отборы типов мыслей, 0.7.3, task c1fa71d4)
  // -------------------------------------------------------------------------

  /**
   * `GET /networks/{nid}/thought-types/{id}/views` — own views of a single
   * thought type. `includeEffective: true` (default) folds the inherited
   * chain (`meta.effective`) on top of the type's own rows — this is what
   * the focus strip renders (spec `9984aa98`).
   */
  public async listThoughtTypeViews(
    networkId: string,
    thoughtTypeId: string,
    opts?: { includeEffective?: boolean },
  ): Promise<ThoughtTypeViewsResult> {
    const includeEffective = opts?.includeEffective !== false;
    // The list envelope carries BOTH parts this method returns: `data` (the
    // type's own views) and `meta.effective` (the inherited chain). They must
    // travel together — read through `requestEnvelope`, never through a field
    // shared with other in-flight requests (ошибка 90811979: a clobbered
    // `meta.effective` emptied the effective set and the focus strip silently
    // fell back to «Потомки»). Returning `this.request(...)` directly here used
    // to hand the *array* back typed as `{ data, meta }`, so every caller's
    // `resp.data`/`resp.meta` read `undefined` at runtime (баг 3, 5467fb19).
    const { data, meta } = await this.requestEnvelope<import('@etn/shared').ThoughtTypeView[]>(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(thoughtTypeId)}/views`,
      { query: includeEffective ? { include_effective: 'true' } : undefined },
    );
    const effective = meta as
      { effective?: import('@etn/shared').EffectiveThoughtTypeView[] } | undefined;
    return { data, meta: { effective: effective?.effective ?? [] } };
  }

  /** `POST /networks/{nid}/thought-types/{id}/views` — create a view. The
   *  dialog (stage 8) lives in the renderer; this method only wraps the
   *  HTTP call. The optimistic version flow applies to `update`/`remove`. */
  public async createThoughtTypeView(
    networkId: string,
    thoughtTypeId: string,
    input: import('@etn/shared').ThoughtTypeViewInput,
  ): Promise<import('@etn/shared').ThoughtTypeView> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(thoughtTypeId)}/views`,
      { body: input },
    );
  }

  /** `PATCH /networks/{nid}/thought-types/{id}/views/{viewId}` — partial
   *  update with `If-Match: <expectedVersion>`. */
  public async updateThoughtTypeView(
    networkId: string,
    thoughtTypeId: string,
    viewId: string,
    input: import('@etn/shared').ThoughtTypeViewUpdateInput,
    expectedVersion: number,
  ): Promise<import('@etn/shared').ThoughtTypeView> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(thoughtTypeId)}/views/${encodeURIComponent(viewId)}`,
      { body: input, requestOptions: { expectedVersion } },
    );
  }

  /** `DELETE /networks/{nid}/thought-types/{id}/views/{viewId}` — optimistic
   *  concurrency required. */
  public async deleteThoughtTypeView(
    networkId: string,
    thoughtTypeId: string,
    viewId: string,
    expectedVersion: number,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(thoughtTypeId)}/views/${encodeURIComponent(viewId)}`,
      { requestOptions: { expectedVersion } },
    );
  }

  /** `POST /networks/{nid}/thoughts/{thoughtId}/views/{view}/run` — run a
   *  view relative to the context thought. The server substitutes
   *  `$thought.*` tokens from the focused thought; on unresolved tokens
   *  the response carries `meta.unresolved` (spec `9984aa98`,
   *  requirement `b7fdab20`).
   *
   *  Idempotent route → in-flight dedup (задача 07edaa4d): running a view is
   *  read-only, so N identical parallel calls (same network/thought/view and
   *  same sort/order/limit/offset body) share one HTTP request and its
   *  envelope. Sequential calls are NOT served from cache and a retry after a
   *  failed call is a fresh request — the dedup slot lives only while the
   *  request is in flight (ошибка 37b713de: a leaked listener multiplied one
   *  click into 62 such POSTs and queued the server). */
  public async runThoughtTypeView(
    networkId: string,
    thoughtId: string,
    viewName: string,
    opts?: {
      /** Единый набор сортировок отбора (`STRUCTURE_SORTS`, см.
       *  `renderer/lib/filter-builder.ts`) — тип выровнен с серверным
       *  `parseSort`, прежний `'updated'` был устаревшим значением. */
      sort?: import('@etn/shared').StructureSort;
      order?: import('@etn/shared').SortOrder;
      limit?: number;
      offset?: number;
      /**
       * Per-call options (Client-Request-Id / signal / If-Match). A POST
       * carrying them bypasses the idempotent in-flight lane — the per-caller
       * state must not leak between callers — exactly like a GET. They are
       * transport options, NOT part of the run body: they are stripped before
       * the request goes out. Added so callers can cancel a run and so the
       * dedup bypass is reachable (задача 73fd3a65).
       */
      requestOptions?: RequestOptions;
    },
  ): Promise<RunThoughtTypeViewResult> {
    // Same envelope pitfall as `listThoughtTypeViews` above (баг 3, 5467fb19):
    // `request()` hands back `env.data` alone, so `meta` (with
    // `unresolved`/`view`/`directions` — everything `runActiveViewIfNeeded`
    // in `focus-filter-strip.ts` reads) must come from the SAME response's
    // envelope, not from a field shared with the other in-flight requests.
    // `requestOptions` is split off the run body — the server rejects unknown
    // body fields (`VALIDATION_ERROR`), and it changes the dedup decision.
    const { requestOptions, ...body } = opts ?? {};
    const { data, meta: envelope } = await this.requestEnvelope<import('@etn/shared').ThoughtRef[]>(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views/${encodeURIComponent(viewName)}/run`,
      { body, idempotentPost: true, requestOptions },
    );
    const meta = envelope as
      | {
          total?: number;
          limit?: number;
          offset?: number;
          directions?: Record<string, { has_incoming: boolean; has_outgoing: boolean }>;
          /** Владелец прогона: `scope`/`defined_on` (0.14.1), `type_id` — только типовой. */
          view?: import('@etn/shared').RunThoughtTypeViewMeta['view'];
          sort?: string;
          order?: string;
          unresolved?: Array<{ token: string; reason: string; message: string }>;
        }
      | undefined;
    return {
      data,
      meta: {
        total: meta?.total ?? data.length,
        limit: meta?.limit ?? data.length,
        offset: meta?.offset ?? 0,
        directions: meta?.directions ?? {},
        view: meta?.view ?? { id: '', name: viewName, scope: 'type', defined_on: '' },
        ...(meta?.sort !== undefined ? { sort: meta.sort } : {}),
        ...(meta?.order !== undefined ? { order: meta.order } : {}),
        ...(meta?.unresolved !== undefined ? { unresolved: meta.unresolved } : {}),
      },
    };
  }

  // -------------------------------------------------------------------------
  // §8c Thought-custom views (внетиповые отборы мысли, 0.14.1, операция
  // 5e55b7bb; перенос владельца — операция 85414fbd)
  // -------------------------------------------------------------------------

  /**
   * `GET /networks/{nid}/thoughts/{id}/views` — собственные внетиповые отборы
   * мысли (`data`). `includeEffective: true` (по умолчанию) добавляет полный
   * эффективный набор мысли (`meta.effective`: типовые по цепочке + внетиповые,
   * со `scope`/`defined_on` и перекрытием) — ЕДИНСТВЕННЫЙ источник полосы
   * отборов (требование 045f539a). Обе части берутся из ОДНОГО конверта
   * (`requestEnvelope`), как у `listThoughtTypeViews` (ошибка 90811979).
   */
  public async listThoughtCustomViews(
    networkId: string,
    thoughtId: string,
    opts?: { includeEffective?: boolean },
  ): Promise<import('@etn/shared').ThoughtViewsResult> {
    const includeEffective = opts?.includeEffective !== false;
    const { data, meta } = await this.requestEnvelope<import('@etn/shared').ThoughtCustomView[]>(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views`,
      { query: includeEffective ? { include_effective: 'true' } : undefined },
    );
    const effective = meta as
      { effective?: import('@etn/shared').EffectiveThoughtView[] } | undefined;
    return { data, meta: { effective: effective?.effective ?? [] } };
  }

  /** `POST /networks/{nid}/thoughts/{id}/views` — create a custom view. */
  public async createThoughtCustomView(
    networkId: string,
    thoughtId: string,
    input: import('@etn/shared').ThoughtCustomViewInput,
  ): Promise<import('@etn/shared').ThoughtCustomView> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views`,
      { body: input },
    );
  }

  /** `PATCH /networks/{nid}/thoughts/{id}/views/{viewId}` — partial update
   *  with `If-Match: <expectedVersion>`. */
  public async updateThoughtCustomView(
    networkId: string,
    thoughtId: string,
    viewId: string,
    input: import('@etn/shared').ThoughtCustomViewUpdateInput,
    expectedVersion: number,
  ): Promise<import('@etn/shared').ThoughtCustomView> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views/${encodeURIComponent(viewId)}`,
      { body: input, requestOptions: { expectedVersion } },
    );
  }

  /** `DELETE /networks/{nid}/thoughts/{id}/views/{viewId}` — optimistic
   *  concurrency required. */
  public async deleteThoughtCustomView(
    networkId: string,
    thoughtId: string,
    viewId: string,
    expectedVersion: number,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views/${encodeURIComponent(viewId)}`,
      { requestOptions: { expectedVersion } },
    );
  }

  /**
   * `POST /networks/{nid}/thoughts/{id}/views/{viewId}/move-to-type` —
   * перенос владельца «вне типа → тип» (0.14.1, операция 85414fbd). Ответ —
   * карточка у нового владельца-типа (id сохраняется, `version` — заново).
   */
  public async moveThoughtCustomViewToType(
    networkId: string,
    thoughtId: string,
    viewId: string,
  ): Promise<import('@etn/shared').CustomViewMoveToTypeResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/views/${encodeURIComponent(viewId)}/move-to-type`,
    );
  }

  /**
   * `POST /networks/{nid}/thought-types/{id}/views/{viewId}/move-to-thought` —
   * перенос владельца «тип → вне» (0.14.1, операция 85414fbd). `typeId` —
   * `defined_on` отбора (для унаследованного — тип-владелец, не тип фокуса).
   * Ответ — внетиповая карточка у мысли-получателя.
   */
  public async moveThoughtTypeViewToThought(
    networkId: string,
    typeId: string,
    viewId: string,
    targetThoughtId: string,
  ): Promise<import('@etn/shared').TypeViewMoveToThoughtResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thought-types/${encodeURIComponent(typeId)}/views/${encodeURIComponent(viewId)}/move-to-thought`,
      { body: { target_thought_id: targetThoughtId } },
    );
  }

  // -------------------------------------------------------------------------
  // §8a Property registry (0.6.5)
  // -------------------------------------------------------------------------

  /**
   * `GET /networks/{nid}/properties` — registry list (one row per network
   * property; counter columns `types_count` / `values_count` ride along,
   * plus `types_source_count` / `types_target_count` for link-properties
   * — 0.8.1, требование d7177d1d). Used by the structures filter panel to
   * populate the property picker without walking every type (task
   * 171a438e) and by the property-manager dialog (task d4e23670, fd4d4927)
   * as the main list source.
   */
  public async listNetworkProperties(networkId: string): Promise<NetworkPropertyWithCounters[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/properties`);
  }

  /** `GET /networks/{nid}/properties/{id}` — one property + counters. */
  public async getNetworkProperty(
    networkId: string,
    id: string,
  ): Promise<NetworkPropertyWithCounters> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/properties/${encodeURIComponent(id)}`,
    );
  }

  /** `POST /networks/{nid}/properties` — create. */
  public async createNetworkProperty(
    networkId: string,
    input: import('@etn/shared').NetworkPropertyInput,
  ): Promise<import('@etn/shared').NetworkProperty> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/properties`, {
      body: input,
    });
  }

  /**
   * `PATCH /networks/{nid}/properties/{id}` — patch. The server returns the
   * NEW property FLATTENED with the conversion footprint —
   * `{ ...property, converted, dropped }` (not a `{ property, … }` envelope);
   * the counters let the manager show how many stored values were
   * rewritten/dropped after a value-type conversion. The registry does not
   * currently participate in optimistic locking — single client owns the row
   * for the duration of the staged editor.
   */
  public async updateNetworkProperty(
    networkId: string,
    id: string,
    input: import('@etn/shared').NetworkPropertyUpdateInput,
  ): Promise<NetworkPropertyUpdateResult> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/properties/${encodeURIComponent(id)}`,
      { body: input },
    );
  }

  /**
   * `DELETE /networks/{nid}/properties/{id}` — refused with 409 when bound.
   * For link-properties the server returns the number of edges that lose
   * `type_id` and become structural («Родители»/«Потомки») so the confirm
   * dialog can quote it directly (0.8.1, требование 09f692ff); for scalar
   * properties the field is `null`.
   */
  public async deleteNetworkProperty(
    networkId: string,
    id: string,
  ): Promise<NetworkPropertyDeleteResult> {
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/properties/${encodeURIComponent(id)}`,
    );
  }

  /** `GET /networks/{nid}/properties/{id}/usage` — bindings + value counts. */
  public async getNetworkPropertyUsage(
    networkId: string,
    id: string,
  ): Promise<NetworkPropertyUsage> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/properties/${encodeURIComponent(id)}/usage`,
    );
  }

  // -------------------------------------------------------------------------
  // §9 Properties (values)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/thoughts/{id}/properties`. */
  public async listThoughtProperties(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').PropertyValue[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/properties`,
    );
  }

  /**
   * `PUT /networks/{nid}/thoughts/{id}/properties/order` — полный набор
   * пер-мысленного порядка внетиповых свойств (0.14.1, контракт 27ed2b39).
   */
  public async reorderThoughtProperties(
    networkId: string,
    thoughtId: string,
    items: import('@etn/shared').ThoughtPropertyOrderInput[],
  ): Promise<import('@etn/shared').ThoughtPropertiesReorderedItem[]> {
    const res = (await this.request(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/properties/order`,
      { body: { items } },
    )) as { items?: import('@etn/shared').ThoughtPropertiesReorderedItem[] };
    return res.items ?? [];
  }

  /** `PUT /networks/{nid}/thoughts/{id}/properties/{key}`. */
  public async setThoughtProperty(
    networkId: string,
    thoughtId: string,
    key: string,
    value: import('@etn/shared').PropertyValueValue,
    side?: 'source' | 'target' | null,
    opts?: RequestOptions,
    editDate?: string | null,
  ): Promise<import('@etn/shared').PropertyValue> {
    return this.request(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/properties/${encodeURIComponent(key)}`,
      {
        body: {
          value,
          ...(side == null ? {} : { side }),
          ...(editDate == null || editDate === '' ? {} : { edit_date: editDate }),
        },
        requestOptions: opts,
      },
    );
  }

  /** `DELETE /networks/{nid}/thoughts/{id}/properties/{key}`. */
  public async deleteThoughtProperty(
    networkId: string,
    thoughtId: string,
    key: string,
    side?: 'source' | 'target' | null,
    opts?: RequestOptions,
    editDate?: string | null,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/properties/${encodeURIComponent(key)}`,
      {
        query: {
          ...(side == null ? {} : { side }),
          ...(editDate == null || editDate === '' ? {} : { edit_date: editDate }),
        },
        requestOptions: opts,
      },
    );
  }

  /**
   * `POST /networks/{nid}/thoughts/{id}/properties/{key}/cross-resolve`
   * (задача 7849008a): явный резолв значений `cross_network_ref`.
   * Возвращает свежие снапшоты имён целей и пометки нерезолвленности.
   */
  public async crossResolveThoughtProperty(
    networkId: string,
    thoughtId: string,
    key: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').PropertyCrossResolveResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/properties/${encodeURIComponent(key)}/cross-resolve`,
      { requestOptions: opts },
    ) as Promise<import('@etn/shared').PropertyCrossResolveResult>;
  }

  /** `GET /networks/{nid}/links/{id}/properties`. */
  public async listLinkProperties(
    networkId: string,
    linkId: string,
  ): Promise<import('@etn/shared').PropertyValue[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/properties`,
    );
  }

  /** `PUT /networks/{nid}/links/{id}/properties/{key}`. */
  public async setLinkProperty(
    networkId: string,
    linkId: string,
    key: string,
    value: import('@etn/shared').PropertyValueValue,
    side?: 'source' | 'target' | null,
    opts?: RequestOptions,
    editDate?: string | null,
  ): Promise<import('@etn/shared').PropertyValue> {
    return this.request(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/properties/${encodeURIComponent(key)}`,
      {
        body: {
          value,
          ...(side == null ? {} : { side }),
          ...(editDate == null || editDate === '' ? {} : { edit_date: editDate }),
        },
        requestOptions: opts,
      },
    );
  }

  /** `DELETE /networks/{nid}/links/{id}/properties/{key}`. */
  public async deleteLinkProperty(
    networkId: string,
    linkId: string,
    key: string,
    side?: 'source' | 'target' | null,
    opts?: RequestOptions,
    editDate?: string | null,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/properties/${encodeURIComponent(key)}`,
      {
        query: {
          ...(side == null ? {} : { side }),
          ...(editDate == null || editDate === '' ? {} : { edit_date: editDate }),
        },
        requestOptions: opts,
      },
    );
  }

  // -------------------------------------------------------------------------
  // §10 Comments
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/thoughts/{id}/comments`. */
  public async listThoughtComments(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').Comment[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/comments`,
    );
  }

  /** `POST /networks/{nid}/thoughts/{id}/comments`. */
  public async createThoughtComment(
    networkId: string,
    thoughtId: string,
    input: import('@etn/shared').CommentInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/comments`,
      { body: input, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/links/{id}/comments`. */
  public async listLinkComments(
    networkId: string,
    linkId: string,
  ): Promise<import('@etn/shared').Comment[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/comments`,
    );
  }

  /** `POST /networks/{nid}/links/{id}/comments`. */
  public async createLinkComment(
    networkId: string,
    linkId: string,
    input: import('@etn/shared').CommentInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/comments`,
      { body: input, requestOptions: opts },
    );
  }

  /** `PATCH /networks/{nid}/comments/{id}` — `If-Match` required. */
  public async updateComment(
    networkId: string,
    id: string,
    input: import('@etn/shared').CommentUpdateInput,
    expectedVersion: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/comments/${encodeURIComponent(id)}`,
      {
        body: input,
        requestOptions: { ...opts, expectedVersion },
      },
    );
  }

  /** `DELETE /networks/{nid}/comments/{id}` — `If-Match` required. */
  public async deleteComment(
    networkId: string,
    id: string,
    expectedVersion: number,
    editDate?: string | null,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/comments/${encodeURIComponent(id)}`,
      {
        query: editDate == null || editDate === '' ? undefined : { edit_date: editDate },
        requestOptions: { ...opts, expectedVersion },
      },
    );
  }

  /** `GET /networks/{nid}/comments/{id}` — one comment with all its targets (L20). */
  public async getComment(networkId: string, id: string): Promise<import('@etn/shared').Comment> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/comments/${encodeURIComponent(id)}`,
    );
  }

  /** `POST /networks/{nid}/comments` — create attached to 1..N targets (L20). */
  public async createCommentWithTargets(
    networkId: string,
    input: import('@etn/shared').CommentInputWithTargets,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/comments`, {
      body: input,
      requestOptions: opts,
    });
  }

  /**
   * `GET /networks/{nid}/tasks` — выборка задач из проекции (0.16.1, операция
   * e6d65f51). Сквозные секции `overdue`/`undated` не зависят от периода;
   * `overdue` требует `today` (локальные сутки клиента).
   */
  public async listTasks(
    networkId: string,
    query: import('../ipc/contract.js').TaskListQuery = {},
  ): Promise<import('@etn/shared').TaskListPage> {
    const q: QueryRecord = {};
    if (query.scope !== undefined) q['scope'] = query.scope;
    if (query.from !== undefined) q['from'] = query.from;
    if (query.to !== undefined) q['to'] = query.to;
    if (query.thought_id !== undefined) q['thought_id'] = query.thought_id;
    if (query.comment_id !== undefined) q['comment_id'] = query.comment_id;
    if (query.today !== undefined) q['today'] = query.today;
    if (query.cursor !== undefined) q['cursor'] = query.cursor;
    if (query.limit !== undefined) q['limit'] = query.limit;
    if (query.count !== undefined) q['count'] = query.count ? 'true' : 'false';
    if (query.include_nested !== undefined)
      q['include_nested'] = query.include_nested ? 'true' : 'false';
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/tasks`, {
      query: Object.keys(q).length > 0 ? q : undefined,
    });
  }

  /**
   * `PATCH /networks/{nid}/tasks` — правка строк задач (0.16.1, операции
   * e6d65f51/de4cee18): `action: 'move'` двигает все date-ссылки строки
   * серверным механизмом (`shiftTaskLineDates`), `expected_revision`
   * обязателен. Массовая команда адресуется фильтром проекции (требование
   * e6af8b9e).
   */
  public async patchTasks(
    networkId: string,
    input: import('../ipc/contract.js').TaskPatchInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').TaskPatchResult> {
    return this.request('PATCH', `/networks/${encodeURIComponent(networkId)}/tasks`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `GET /networks/{nid}/reminders` — строки владельца с раскрытием повторов. */
  public async listReminders(
    networkId: string,
    query: import('../ipc/contract.js').ReminderListQuery = {},
  ): Promise<import('@etn/shared').ReminderListResult> {
    const q: QueryRecord = {};
    if (query.from !== undefined) q['from'] = query.from;
    if (query.to !== undefined) q['to'] = query.to;
    if (query.horizon_days !== undefined) q['horizon_days'] = query.horizon_days;
    if (query.subject_type !== undefined) q['subject_type'] = query.subject_type;
    if (query.subject_id !== undefined) q['subject_id'] = query.subject_id;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/reminders`, {
      query: Object.keys(q).length > 0 ? q : undefined,
    });
  }

  /** `POST /networks/{nid}/reminders` — создать напоминание владельца. */
  public async createReminder(
    networkId: string,
    input: import('../ipc/contract.js').ReminderCreateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Reminder> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/reminders`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/reminders/{id}` — изменить расписание серии. */
  public async updateReminder(
    networkId: string,
    id: string,
    input: import('../ipc/contract.js').ReminderUpdateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Reminder> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/reminders/${encodeURIComponent(id)}`,
      { body: input, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/reminders/{id}/snooze` — отложить текущее вхождение. */
  public async snoozeReminder(
    networkId: string,
    id: string,
    until: string,
    opts?: RequestOptions,
    occurrenceAt?: string,
  ): Promise<import('@etn/shared').ReminderOccurrenceChange> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/reminders/${encodeURIComponent(id)}/snooze`,
      {
        body: occurrenceAt === undefined ? { until } : { until, occurrence_at: occurrenceAt },
        requestOptions: opts,
      },
    );
  }

  /** `POST /networks/{nid}/reminders/{id}/dismiss` — убрать текущее вхождение. */
  public async dismissReminder(
    networkId: string,
    id: string,
    opts?: RequestOptions,
    occurrenceAt?: string,
  ): Promise<import('@etn/shared').ReminderOccurrenceChange> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/reminders/${encodeURIComponent(id)}/dismiss`,
      {
        body: occurrenceAt === undefined ? {} : { occurrence_at: occurrenceAt },
        requestOptions: opts,
      },
    );
  }

  /** `DELETE /networks/{nid}/reminders/{id}` — удалить напоминание владельца. */
  public async removeReminder(
    networkId: string,
    id: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ReminderDeleteResult> {
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/reminders/${encodeURIComponent(id)}`,
      { requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/comments/{id}/targets` - attach one more owner (L20). */
  public async addCommentTarget(
    networkId: string,
    id: string,
    ownerType: 'thought' | 'link',
    ownerId: string,
    expectedVersion?: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/comments/${encodeURIComponent(id)}/targets`,
      {
        body: { owner_type: ownerType, owner_id: ownerId },
        requestOptions: { ...opts, expectedVersion },
      },
    );
  }

  /** `DELETE /networks/{nid}/comments/{id}/targets/{ownerType}/{ownerId}` (L20). */
  public async removeCommentTarget(
    networkId: string,
    id: string,
    ownerType: 'thought' | 'link',
    ownerId: string,
    expectedVersion?: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Comment> {
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/comments/${encodeURIComponent(id)}/targets/${ownerType}/${encodeURIComponent(ownerId)}`,
      { requestOptions: { ...opts, expectedVersion } },
    );
  }

  // -------------------------------------------------------------------------
  // §11 Attachments
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/thoughts/{id}/attachments`. */
  public async listThoughtAttachments(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').Attachment[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/attachments`,
    );
  }

  /** `POST /networks/{nid}/thoughts/{id}/attachments`. */
  public async createThoughtAttachment(
    networkId: string,
    thoughtId: string,
    input: import('@etn/shared').AttachmentInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/attachments`,
      { body: input, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/links/{id}/attachments`. */
  public async listLinkAttachments(
    networkId: string,
    linkId: string,
  ): Promise<import('@etn/shared').Attachment[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/attachments`,
    );
  }

  /** `POST /networks/{nid}/thoughts/{id}/attachments/file`. */
  public async uploadThoughtAttachmentFile(
    networkId: string,
    thoughtId: string,
    input: import('@etn/shared').AttachmentFileInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/attachments/file`,
      { body: input, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/links/{id}/attachments/file`. */
  public async uploadLinkAttachmentFile(
    networkId: string,
    linkId: string,
    input: import('@etn/shared').AttachmentFileInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/attachments/file`,
      { body: input, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/links/{id}/attachments`. */
  public async createLinkAttachment(
    networkId: string,
    linkId: string,
    input: import('@etn/shared').AttachmentInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/links/${encodeURIComponent(linkId)}/attachments`,
      { body: input, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/publications/{id}/attachments` (0.11.1, задача 46cf4bcb). */
  public async listPublicationAttachments(
    networkId: string,
    publicationId: string,
  ): Promise<import('@etn/shared').Attachment[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(publicationId)}/attachments`,
    );
  }

  /** `POST /networks/{nid}/publications/{id}/attachments`. */
  public async createPublicationAttachment(
    networkId: string,
    publicationId: string,
    input: import('@etn/shared').AttachmentInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(publicationId)}/attachments`,
      { body: input, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/publications/{id}/attachments/file`. */
  public async uploadPublicationAttachmentFile(
    networkId: string,
    publicationId: string,
    input: import('@etn/shared').AttachmentFileInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(publicationId)}/attachments/file`,
      { body: input, requestOptions: opts },
    );
  }

  /**
   * `GET /networks/{nid}/attachments/{id}/usage` — владельцы общего физического
   * носителя вложения (мысли, публикации, связи) для «облачков» в диалоге
   * выбора обложки (0.11.1, задача 46cf4bcb).
   */
  public async getAttachmentUsage(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').AttachmentUsage> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}/usage`,
    );
  }

  /** `GET /networks/{nid}/attachments/{id}` — одно вложение с владельцем (задача 59119797). */
  public async getAttachment(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}`,
    );
  }

  /** `PATCH /networks/{nid}/attachments/{id}`. */
  public async updateAttachment(
    networkId: string,
    id: string,
    input: import('@etn/shared').AttachmentUpdateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Attachment> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}`,
      {
        body: input,
        requestOptions: opts,
      },
    );
  }

  /**
   * `POST /networks/{nid}/attachments/{id}/owners` — добавить одного или
   * нескольких владельцев существующему вложению (0.12.1, задача 6ba247cc).
   * Идемпотентно: уже владеющие попадают в `skipped`.
   */
  public async addAttachmentOwners(
    networkId: string,
    id: string,
    input: import('@etn/shared').AttachmentOwnerAddInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').AttachmentOwnerChangeResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}/owners`,
      { body: input, requestOptions: opts },
    );
  }

  /**
   * `DELETE /networks/{nid}/attachments/{id}/owners` — снять ОДНО владение
   * (0.12.1, задача 4924d61e). Защиты 409 (иконка/обложка, тексты) приходят
   * как ошибка; повтор с `confirm: true` снимает предупреждение о текстах.
   */
  public async removeAttachmentOwner(
    networkId: string,
    id: string,
    input: import('@etn/shared').AttachmentOwnerRemoveInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').AttachmentOwnerRemoveResult> {
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}/owners`,
      { body: input, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/attachments/{id}/content` — text content (L7). */
  public async getAttachmentContent(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').AttachmentContent> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}/content`,
    );
  }

  /** `PUT /networks/{nid}/attachments/{id}/content` — overwrite a text file (L7). */
  public async updateAttachmentContent(
    networkId: string,
    id: string,
    input: import('@etn/shared').AttachmentContentUpdateInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').AttachmentContentUpdateResult> {
    return this.request(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(id)}/content`,
      { body: input, requestOptions: opts },
    );
  }

  /**
   * `GET /networks/{nid}/attachments/raw?path=…` — raw bytes of a server-stored
   * attachment file. Bypasses the JSON envelope path used by {@link request}
   * (the body is binary), like {@link downloadJob}. Used when the client's own
   * filesystem has no copy of the attachment path (remote-server setups).
   */
  public async getAttachmentRaw(
    networkId: string,
    filePath: string,
  ): Promise<{ contentType: string; body: Buffer }> {
    const url =
      `${this.baseUrl}/api/v1/networks/${encodeURIComponent(networkId)}` +
      `/attachments/raw?path=${encodeURIComponent(filePath)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await this.getApiKey()}`,
      ...this.clientHeaders(),
      Accept: '*/*',
    };
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new EtnError(
        mapHttpStatus(res.status),
        `attachment download failed: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      );
    }
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    return { contentType, body: Buffer.from(await readResponseBody(() => res.arrayBuffer())) };
  }

  /**
   * `POST /networks/{nid}/attachments/{id}/copy` — copy the attachment to one
   * or more target owners (workplan L25). Each target receives a new row with
   * the same visible fields; targets that already own the same attachment
   * (`same kind + same url/file_path`) are skipped silently and reported via
   * `skipped`.
   */
  public async copyAttachment(
    networkId: string,
    attachmentId: string,
    input: import('@etn/shared').AttachmentCopyInput,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').AttachmentCopyResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/attachments/${encodeURIComponent(attachmentId)}/copy`,
      { body: input, requestOptions: opts },
    );
  }

  /**
   * `GET /networks/{nid}/attachments?q=…&exclude_owner_*=…&kind=…&limit=&offset=`
   * — network-wide attachment search (workplan L25). Used by the editor's
   * "Найти существующее" tab to suggest rows the user can reuse instead of
   * uploading a fresh copy.
   */
  public async searchAttachments(
    networkId: string,
    query: import('@etn/shared').AttachmentSearchQuery,
  ): Promise<import('@etn/shared').Attachment[]> {
    const q: QueryRecord = { q: query.q };
    if (query.kind !== undefined) q['kind'] = query.kind;
    if (query.exclude_owner_type !== undefined) q['exclude_owner_type'] = query.exclude_owner_type;
    if (query.exclude_owner_id !== undefined) q['exclude_owner_id'] = query.exclude_owner_id;
    if (query.limit !== undefined) q['limit'] = query.limit;
    if (query.offset !== undefined) q['offset'] = query.offset;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/attachments`, {
      query: q,
    });
  }

  // -------------------------------------------------------------------------
  // §12–13 Search & mentions
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/search`. */
  public async searchThoughts(
    networkId: string,
    request: import('@etn/shared').SearchRequest,
  ): Promise<import('@etn/shared').SearchResponse> {
    const q: QueryRecord = { q: request.q };
    // Мыслевые настройки отбора — AST-телем в query-параметре `ast`
    // (задача d5e8ddc1, требование b91336e7): сервер валидирует профилем
    // `thoughts` и исполняет единым движком. Корпусные параметры — рядом.
    if (request.ast !== undefined) q['ast'] = JSON.stringify(request.ast);
    if (request.in !== undefined) q['in'] = request.in;
    if (request.from_thought_id !== undefined) q['from_thought_id'] = request.from_thought_id;
    if (request.scope !== undefined) q['scope'] = request.scope;
    if (request.type_id !== undefined) q['type_id'] = request.type_id;
    if (request.link_type_id !== undefined) q['link_type_id'] = request.link_type_id;
    if (request.show_inactive !== undefined) q['show_inactive'] = request.show_inactive;
    if (request.trashed !== undefined) q['trashed'] = request.trashed;
    // Задача 59119797 «Фильтры Автор/Редактор»: query-параметры
    // `author_id`/`editor_id`. Пустая строка трактуется как «не применять»
    // (сервер сам проверяет `!== ''`).
    if (request.author_id !== undefined && request.author_id !== '') {
      q['author_id'] = request.author_id;
    }
    if (request.editor_id !== undefined && request.editor_id !== '') {
      q['editor_id'] = request.editor_id;
    }
    // Мысль-фокус карты — контекст токенов `$thought*` в `ast` (задача
    // 4b1cc3d4): сервер разрешает условие «По родителю в фокусе» по этой мысли.
    if (request.focus_thought_id !== undefined && request.focus_thought_id !== '') {
      q['focus_thought_id'] = request.focus_thought_id;
    }
    if (request.limit !== undefined) q['limit'] = request.limit;
    if (request.offset !== undefined) q['offset'] = request.offset;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/search`, { query: q });
  }

  /**
   * `GET /networks/{nid}/thoughts/{id}/mentions` — union
   * `MentionHit | RecordHit` (0.15.4, требование 012b2dc6).
   */
  public async listMentions(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').BacklinkHit[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/mentions`,
    );
  }

  /**
   * `GET /networks/{nid}/thoughts/{id}/backlinks` — explicit ID-based wiki
   * references in `body_md` (task R3, docs/03-server-api.md §13a). Returns
   * the same `BacklinkHit[]` union as `listMentions` (0.15.4).
   */
  public async listBacklinks(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').BacklinkHit[]> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/backlinks`,
    );
  }

  /** `POST /networks/{nid}/mentions/scan` — thought mentions in text (§21, L24). */
  public async mentionsScan(
    networkId: string,
    request: import('@etn/shared').MentionsScanRequest,
  ): Promise<import('@etn/shared').MentionsScanResponse> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/mentions/scan`, {
      body: request,
    });
  }

  /** `GET /networks/{nid}/thoughts/{id}/usage` — reverse link-property lookup (L7). */
  public async getThoughtUsage(
    networkId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').ThoughtUsage> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/usage`,
    );
  }

  // -------------------------------------------------------------------------
  // §6.5a/§9.2/§14b — deletion check, usage clear, trash (S13)
  // -------------------------------------------------------------------------

  /** `POST /networks/{nid}/thoughts/deletion-check-batch` (03-server-api.md §6.5a). */
  public async checkThoughtDeletion(
    networkId: string,
    ids: string[],
  ): Promise<Record<string, import('@etn/shared').ThoughtDeletionCheckResult>> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/deletion-check-batch`,
      { body: { ids } },
    );
  }

  /** `POST /networks/{nid}/links/deletion-check-batch` (03-server-api.md §6.5a). */
  public async checkLinkDeletion(
    networkId: string,
    ids: string[],
  ): Promise<Record<string, import('@etn/shared').LinkDeletionCheckResult>> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/links/deletion-check-batch`,
      { body: { ids } },
    );
  }

  /** `POST /networks/{nid}/thoughts/{id}/usage/clear` (03-server-api.md §9.2). */
  public async clearThoughtUsage(
    networkId: string,
    thoughtId: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').UsageClearResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/usage/clear`,
      { requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/trash` (03-server-api.md §14b). */
  public async listTrash(networkId: string): Promise<import('@etn/shared').TrashListResult> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/trash`);
  }

  /** `POST /networks/{nid}/trash/purge` (03-server-api.md §14b). */
  /**
   * `POST /networks/{nid}/trash/purge` — physically delete unblocked marked
   * rows; `ids` narrows the sweep to the listed rows (ошибка 8b4b7a7e:
   * per-item «Удалить совсем» of a link — `DELETE /links/{id}` снят 0.8.1).
   */
  public async purgeTrash(
    networkId: string,
    ids?: string[],
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').TrashPurgeResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/trash/purge`, {
      body: ids === undefined ? {} : { ids },
      requestOptions: opts,
    });
  }

  // -------------------------------------------------------------------------
  // Change layers (S11, docs/03-server-api.md §5a)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/layers` — layer list with hierarchy metadata. */
  public async listLayers(networkId: string): Promise<import('@etn/shared').Layer[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/layers`);
  }

  /** `POST /networks/{nid}/layers` — create a layer under a parent. */
  public async createLayer(
    networkId: string,
    input: {
      title: string;
      parent_id?: string;
      comment?: string | null;
      git_branch?: string | null;
      colors?: import('@etn/shared').LayerColors | null;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Layer> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/layers`, {
      body: input,
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/layers/{id}` — rename / edit the comment /
   *  replace the colour indication (full object or null, 0.6.4 §2.2a). */
  public async updateLayer(
    networkId: string,
    layerId: string,
    changes: {
      title?: string;
      comment?: string | null;
      colors?: import('@etn/shared').LayerColors | null;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').Layer> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}`,
      { body: changes, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{nid}/layers/{id}?cascade=N` — subtree delete (§2.4). */
  public async deleteLayer(
    networkId: string,
    layerId: string,
    cascade?: number,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LayerDeleteResult> {
    const query = cascade !== undefined ? { cascade: String(cascade) } : undefined;
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}`,
      { query, requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/layers/{id}/select` — switch the session layer. */
  public async selectLayer(
    networkId: string,
    layerId: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LayerEcho> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/select`,
      { requestOptions: opts },
    );
  }

  /** `POST /networks/{nid}/layers/{id}/merge` — merge into the parent (S8). */
  public async mergeLayer(
    networkId: string,
    layerId: string,
    tables?: Record<string, string[]>,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LayerMergeReport> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/merge`,
      { body: tables === undefined ? {} : { tables }, requestOptions: opts },
    );
  }

  /**
   * `POST /networks/{nid}/layers/{id}/merge { thought_id, mode }` — слияние
   * ОДНОЙ мысли из слоя в основу (задача f5c363a3). `overwrite` — версия слоя
   * побеждает; `combine` — постоянный комментарий объединяется с основой.
   */
  public async mergeLayerThought(
    networkId: string,
    layerId: string,
    thoughtId: string,
    mode: 'overwrite' | 'combine',
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LayerMergeReport> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/merge`,
      { body: { thought_id: thoughtId, mode }, requestOptions: opts },
    );
  }

  /**
   * `POST /networks/{nid}/layers/{id}/discard { thought_id }` — «Отказаться от
   * изменений»: строки мысли физически удаляются из слоя (задача f5c363a3).
   */
  public async discardLayerThought(
    networkId: string,
    layerId: string,
    thoughtId: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LayerDiscardReport> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/discard`,
      { body: { thought_id: thoughtId }, requestOptions: opts },
    );
  }

  /** `GET /networks/{nid}/layers/{id}/diff` — structural diff (S11). */
  public async getLayerDiff(
    networkId: string,
    layerId: string,
  ): Promise<import('@etn/shared').LayerDiffResult> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/diff`,
    );
  }

  /**
   * `GET /networks/{nid}/layers/{id}/diff?sections=&limit=&cursor=` — ONE page
   * of the structural diff (задача ddb67ddc). Passing any of `limit`/`cursor`
   * (or `sections`) switches the route to paged mode; the dialog walks the
   * pages by `next_cursor` instead of pulling the whole (heavy) report.
   */
  public async getLayerDiffPage(
    networkId: string,
    layerId: string,
    options: { limit?: number; cursor?: string | null } = {},
  ): Promise<import('@etn/shared').LayerDiffPage> {
    const query: QueryRecord = {};
    if (options.limit !== undefined) query['limit'] = options.limit;
    if (options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
      query['cursor'] = options.cursor;
    }
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/diff`,
      { query },
    );
  }

  /**
   * `GET /networks/{nid}/layers/{id}/diff/thought/{thoughtId}` — display-ready
   * field pairs of ONE thought in both contexts (задача 52c776f1), fed to the
   * client-side line diff in a separate dialog.
   */
  public async getLayerThoughtDiff(
    networkId: string,
    layerId: string,
    thoughtId: string,
  ): Promise<import('@etn/shared').LayerThoughtDiff> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/diff/thought/${encodeURIComponent(thoughtId)}`,
    );
  }

  /**
   * `GET /networks/{nid}/layers/{id}/conflicts` — read-only предпросмотр
   * настоящих конфликтов слияния (задача aef43f72, 13-layers.md §8.5): питает
   * индикатор `sb-conflict` статус-бара. Слой-основа — 422, неизвестный
   * слой — 404; побочных записей и событий нет.
   */
  public async getLayerPendingConflicts(
    networkId: string,
    layerId: string,
  ): Promise<import('@etn/shared').LayerPendingConflictsReport> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/layers/${encodeURIComponent(layerId)}/conflicts`,
    );
  }

  /**
   * `GET /networks/{nid}/thoughts/duplicates` — live duplicate lookup powering
   * the add-thought dialog (H14, docs/03-server-api.md §6.3, 08-ui-spec.md §4.4)
   * and the link-property pickers (`type_ids` filter).
   */
  public async findDuplicates(
    networkId: string,
    title: string,
    synonyms: string[] = [],
    typeIds: string[] = [],
    mode?: DuplicateSearchMode,
  ): Promise<DuplicateHit[]> {
    const q: QueryRecord = { title };
    if (synonyms.length > 0) q['synonyms'] = synonyms;
    if (typeIds.length > 0) q['type_ids'] = typeIds;
    if (mode !== undefined) q['mode'] = mode;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/thoughts/duplicates`, {
      query: q,
    });
  }

  /**
   * `GET /networks/{nid}/thoughts/duplicates?network_ids=…` — кросс-сетевая
   * проверка дублей (задача eb1a3f43, требование c98d5d19). `networkIds`
   * содержит одну или несколько сетей; `:networkId` из URL — одна из них
   * (роут при отсутствии добавляет её в список веера автоматически).
   * Возвращает `{ hits, networks }` с проставленным `network_id` на каждом
   * кандидате и справочником сетей (`id` + `display_name`).
   */
  public async findDuplicatesAcrossNetworks(
    networkId: string,
    networkIds: string[],
    title: string,
    synonyms: string[] = [],
    typeIds: string[] = [],
    mode?: DuplicateSearchMode,
  ): Promise<import('@etn/shared').CrossNetworkDuplicateResponse> {
    const q: QueryRecord = { title };
    if (networkIds.length > 0) q['network_ids'] = networkIds;
    if (synonyms.length > 0) q['synonyms'] = synonyms;
    if (typeIds.length > 0) q['type_ids'] = typeIds;
    if (mode !== undefined) q['mode'] = mode;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/thoughts/duplicates`, {
      query: q,
    });
  }

  /**
   * `GET /networks/{nid}/search?network_ids=…` — кросс-сетевой поиск
   * (задача eb1a3f43, требование c98d5d19). Один вызов веером по сетям с
   * простановкой `network_id` на каждом хите и справочником сетей в
   * `networks`.
   */
  public async searchThoughtsAcrossNetworks(
    networkId: string,
    networkIds: string[],
    request: import('@etn/shared').SearchRequest,
  ): Promise<import('@etn/shared').SearchResponse> {
    const q: QueryRecord = { q: request.q };
    if (networkIds.length > 0) q['network_ids'] = networkIds;
    // Мыслевые настройки отбора — AST-телем (см. `searchThoughts`); веерный
    // режим обязан передавать `ast`, иначе настройки терялись бы (задача d5e8ddc1).
    if (request.ast !== undefined) q['ast'] = JSON.stringify(request.ast);
    if (request.in !== undefined) q['in'] = request.in;
    if (request.from_thought_id !== undefined) q['from_thought_id'] = request.from_thought_id;
    if (request.scope !== undefined) q['scope'] = request.scope;
    if (request.type_id !== undefined) q['type_id'] = request.type_id;
    if (request.link_type_id !== undefined) q['link_type_id'] = request.link_type_id;
    if (request.show_inactive !== undefined) q['show_inactive'] = request.show_inactive;
    if (request.trashed !== undefined) q['trashed'] = request.trashed;
    if (request.author_id !== undefined && request.author_id !== '') {
      q['author_id'] = request.author_id;
    }
    if (request.editor_id !== undefined && request.editor_id !== '') {
      q['editor_id'] = request.editor_id;
    }
    // Мысль-фокус карты — контекст токенов `$thought*` в `ast` (задача
    // 4b1cc3d4): сервер разрешает условие «По родителю в фокусе» по этой мысли.
    if (request.focus_thought_id !== undefined && request.focus_thought_id !== '') {
      q['focus_thought_id'] = request.focus_thought_id;
    }
    if (request.limit !== undefined) q['limit'] = request.limit;
    if (request.offset !== undefined) q['offset'] = request.offset;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/search`, { query: q });
  }

  /**
   * Выполняет `POST /networks/{nid}/thoughts/query` с деградацией на сервер
   * старше этапа 4 (ошибка da2c68a7): если сервер отверг `count`/`cursor` как
   * неизвестные поля строгого контракта, клиент запоминает это
   * ({@link legacyStructureQuery}) и повторяет запрос один раз без них. Дальше
   * все вызовы этого соединения уходят в совместимом режиме. `buildBody`
   * собирает тело для нужного режима (в legacy — без `count`/`cursor`, с
   * offset-продолжением).
   */
  private async postStructureQuery<T>(
    networkId: string,
    buildBody: (legacy: boolean) => Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<ResponseEnvelope<T>> {
    const send = (legacy: boolean): Promise<ResponseEnvelope<T>> =>
      this.requestEnvelope<T>('POST', `/networks/${encodeURIComponent(networkId)}/thoughts/query`, {
        body: buildBody(legacy),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      });
    if (this.legacyStructureQuery) return send(true);
    try {
      return await send(false);
    } catch (err) {
      // Не признак ошибки отбора: сервер просто не знает новых полей. Повтор
      // без них возвращает экран к работе; отменённый запрос сюда не попадёт
      // (AbortError не VALIDATION_ERROR).
      if (!isUnknownStructureFieldError(err)) throw err;
      this.legacyStructureQuery = true;
      return send(true);
    }
  }

  /**
   * `POST /networks/{nid}/thoughts/query` с `network_ids` в теле —
   * кросс-сетевая структурная выборка (задача eb1a3f43, требование
   * c98d5d19). `networkIds` — массив дополнительных сетей веера;
   * `:networkId` интерпретируется роутом как одна из сетей. Возвращает
   * обычный `StructureQueryResponse` с дополнительным `networks` —
   * справочником сетей (`id` + `display_name`).
   */
  public async queryStructureThoughtsAcrossNetworks(
    networkId: string,
    networkIds: string[],
    request: import('@etn/shared').StructureQueryRequest,
  ): Promise<import('@etn/shared').CrossNetworkStructureQueryResponse> {
    const { data: items, meta: envelope } = await this.postStructureQuery<
      import('@etn/shared').ThoughtRef[]
    >(networkId, (legacy) => {
      const body: Record<string, unknown> = { ...request, network_ids: networkIds };
      if (legacy) delete body['count'];
      else body['count'] = request.count ?? true;
      return body;
    });
    const meta = envelope as
      | {
          total?: number | null;
          directions?: import('@etn/shared').StructureDirectionFlags;
          networks?: import('@etn/shared').NetworksCatalog;
        }
      | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : items.length;
    return {
      items,
      total,
      directions: meta?.directions ?? {},
      networks: meta?.networks ?? [],
    };
  }

  // -------------------------------------------------------------------------
  // §6.10/§6.11/§18 Structures view (L15)
  // -------------------------------------------------------------------------

  /**
   * `POST /networks/{nid}/thoughts/query` — filter thoughts for the structures
   * view. Returns the page items, the unrestricted `total`, the direction flags
   * of the page and the keyset cursor of the next page from the list envelope
   * meta (read from the same response's envelope).
   *
   * COUNT запрашивается явно (`count: true` по умолчанию): экрану «Структуры»
   * нужен счётчик «показано N из M» (требование 5adebf61 — сервер считает
   * COUNT только по флагу). `request.count` остаётся за вызывающим.
   * `options.signal` отменяет устаревший запрос (требование ebed4980).
   *
   * На сервере старше этапа 4 (нет `count`/`cursor`) запрос повторяется без этих
   * полей, а продолжение кодируется offset-курсором (ошибка da2c68a7) — экран
   * получает рабочий отбор и листание без изменений на своей стороне.
   */
  public async queryStructureThoughts(
    networkId: string,
    request: import('@etn/shared').StructureQueryRequest,
    options?: { signal?: AbortSignal },
  ): Promise<import('@etn/shared').StructureQueryResponse> {
    // Offset продолжения: у нового сервера его всегда задаёт курсор (0), у
    // старого — сам offset или развёрнутый из курсора-заглушки.
    const startOffset = legacyCursorOffset(request.cursor) ?? request.offset ?? 0;
    const { data: items, meta: envelope } = await this.postStructureQuery<
      import('@etn/shared').ThoughtRef[]
    >(
      networkId,
      (legacy) => {
        const body: Record<string, unknown> = { ...request };
        if (legacy) {
          // Старый сервер курсора не знает — продолжение задаёт offset, сам
          // курсор-заглушку из тела убираем.
          body['offset'] = startOffset;
          delete body['cursor'];
        } else {
          body['count'] = request.count ?? true;
        }
        return body;
      },
      options,
    );
    const meta = envelope as
      | {
          total?: number | null;
          directions?: import('@etn/shared').StructureDirectionFlags;
          next_cursor?: string | null;
          unresolved?: Array<{ path: string; token: string; reason: string; message: string }>;
        }
      | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : items.length;
    const limit = request.limit ?? items.length;
    return {
      items,
      total,
      directions: meta?.directions ?? {},
      next_cursor: this.legacyStructureQuery
        ? legacyNextCursor(
            startOffset,
            items.length,
            limit,
            typeof meta?.total === 'number' ? meta.total : null,
          )
        : (meta?.next_cursor ?? null),
      // Неразрешимые токены AST (требование b7fdab20): редактор отбора
      // подсвечивает их адреса — поле едет из того же конверта `meta`.
      ...(Array.isArray(meta?.unresolved) && meta.unresolved.length > 0
        ? { unresolved: meta.unresolved }
        : {}),
    };
  }

  /**
   * `POST /networks/{nid}/thoughts/query` with `ids_only: true` — bare ids of
   * the whole filter result for the bulk structures commands (L22,
   * 03-server-api.md §6.10). The limit ceiling is higher than the paged tree.
   *
   * `count` запрашивается явно по умолчанию: bulk-командам нужен полный объём
   * (`ids.length < total`) для добора следующих страниц. `options.signal`
   * отменяет устаревший запрос (требование ebed4980). На старом сервере — та же
   * деградация, что у {@link queryStructureThoughts} (ошибка da2c68a7).
   */
  public async queryStructureThoughtIds(
    networkId: string,
    request: import('@etn/shared').StructureQueryRequest,
    options?: { signal?: AbortSignal },
  ): Promise<import('@etn/shared').StructureIdsQueryResult> {
    const startOffset = legacyCursorOffset(request.cursor) ?? request.offset ?? 0;
    const { data: body } = await this.postStructureQuery<
      import('@etn/shared').StructureIdsQueryResponse
    >(
      networkId,
      (legacy) => {
        const out: Record<string, unknown> = { ...request, ids_only: true };
        if (legacy) {
          out['offset'] = startOffset;
          delete out['cursor'];
        } else {
          out['count'] = request.count ?? true;
        }
        return out;
      },
      options,
    );
    const total = typeof body.total === 'number' ? body.total : body.ids.length;
    const limit = request.limit ?? body.ids.length;
    return {
      ids: body.ids,
      total,
      next_cursor: this.legacyStructureQuery
        ? legacyNextCursor(
            startOffset,
            body.ids.length,
            limit,
            typeof body.total === 'number' ? body.total : null,
          )
        : (body.next_cursor ?? null),
    };
  }

  /**
   * `GET /networks/{nid}/thoughts/{id}/hierarchy` — one-level parents/children
   * for the structures tree. `excludeIds` implements the per-branch dedup
   * (03-server-api.md §6.11), sent comma-separated. `linkFilter` — фильтр
   * обхода по типам связей (ошибка db504c1a): та же форма, что у поля
   * `link_filter` тела `POST /thoughts/query`, но JSON-строкой в query.
   */
  public async getHierarchy(
    networkId: string,
    thoughtId: string,
    query: {
      dir: 'parents' | 'children';
      showInactive?: boolean;
      excludeIds?: string[];
      offset?: number;
      linkFilter?: import('@etn/shared').LinkTypeFilterInput;
    },
  ): Promise<import('@etn/shared').HierarchyResponse> {
    const q: QueryRecord = { dir: query.dir };
    if (query.showInactive !== undefined) q['show_inactive'] = query.showInactive;
    if (query.excludeIds !== undefined && query.excludeIds.length > 0) {
      q['exclude_ids'] = query.excludeIds.join(',');
    }
    if (query.offset !== undefined && query.offset > 0) q['offset'] = query.offset;
    if (query.linkFilter !== undefined) q['link_filter'] = JSON.stringify(query.linkFilter);
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/hierarchy`,
      { query: q },
    );
  }

  /**
   * `POST /networks/{nid}/thoughts/edges` — every active link between the
   * given visible thoughts (03-server-api.md §6.12), for drawing the
   * structures tree links from ellipse to ellipse.
   *
   * `linkFilter` (ошибка a617b4c6) — тот же фильтр типов связей, что уходят
   * фокусу и страницам секторов: снимок рёбер обязан уважать активный фильтр,
   * иначе на карту попадают рёбра отфильтрованных типов.
   */
  public async postStructureEdges(
    networkId: string,
    ids: string[],
    showInactive: boolean,
    linkFilter?: import('@etn/shared').LinkTypeFilterInput,
  ): Promise<import('@etn/shared').FocusEdge[]> {
    const data = await this.request<{ edges: import('@etn/shared').FocusEdge[] }>(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/thoughts/edges`,
      {
        body: {
          ids,
          show_inactive: showInactive,
          ...(linkFilter !== undefined ? { link_filter: linkFilter } : {}),
        },
      },
    );
    return data.edges;
  }

  /** `GET /networks/{nid}/saved-filters?view=structures` — the user's own saved filters. */
  public async listSavedFilters(networkId: string): Promise<import('@etn/shared').SavedFilter[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      query: { view: 'structures' },
    });
  }

  /** `POST /networks/{nid}/saved-filters` — create (idempotent). */
  public async createSavedFilter(
    networkId: string,
    input: { name: string; definition: import('@etn/shared').SavedFilterCriteria },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').SavedFilter> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      body: { view: 'structures', ...input },
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/saved-filters/{fid}` — rename / redefine (idempotent). */
  public async updateSavedFilter(
    networkId: string,
    filterId: string,
    input: {
      name?: string;
      definition?: import('@etn/shared').SavedFilterCriteria;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').SavedFilter> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { body: { view: 'structures', ...input }, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{nid}/saved-filters/{fid}` — delete (idempotent). */
  public async deleteSavedFilter(
    networkId: string,
    filterId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // §20 Chronicle view (L20)
  // -------------------------------------------------------------------------

  /** `POST /networks/{nid}/chronicle/query` — two-phase chronological query. */
  public async queryChronicle(
    networkId: string,
    request: import('@etn/shared').ChronicleQueryRequest,
  ): Promise<import('@etn/shared').ChronicleQueryResponse> {
    const { data: rows, meta: envelope } = await this.requestEnvelope<
      import('@etn/shared').ChronicleRow[]
    >('POST', `/networks/${encodeURIComponent(networkId)}/chronicle/query`, { body: request });
    const meta = envelope as
      { total?: number; warnings?: import('@etn/shared').FilterDiagnostic[] } | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : rows.length;
    return {
      rows,
      total,
      // Диагностика ядра отбора едет из того же конверта `meta` (требование
      // 44d61c8a): редактор «Дневника» подсвечивает адресованные строки —
      // единый путь со «Структурами».
      ...(Array.isArray(meta?.warnings) && meta.warnings.length > 0
        ? { warnings: meta.warnings }
        : {}),
    };
  }

  /** `GET /networks/{nid}/chronicle/day-links` — «связи дня» («Дневник», 0.16.1). */
  public async listDayLinks(
    networkId: string,
    query: import('../ipc/contract.js').DayLinksQuery,
  ): Promise<import('@etn/shared').DayLinksResult> {
    const q: QueryRecord = { from: query.from };
    if (query.to !== undefined) q['to'] = query.to;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/chronicle/day-links`, {
      query: q,
    });
  }

  /** `GET /networks/{nid}/chronicle/calendar-markers` — маркеры дней месяца («Дневник», 0.16.1). */
  public async listCalendarMarkers(
    networkId: string,
    query: import('../ipc/contract.js').CalendarMarkersQuery,
  ): Promise<import('@etn/shared').CalendarMarkersResult> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/chronicle/calendar-markers`,
      {
        query: { from: query.from, to: query.to, today: query.today },
      },
    );
  }

  /** `GET /networks/{nid}/saved-filters?view=chronicle` — the user's chronicle filters. */
  public async listChronicleFilters(
    networkId: string,
  ): Promise<import('@etn/shared').ChronicleSavedFilter[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      query: { view: 'chronicle' },
    });
  }

  /** `POST /networks/{nid}/saved-filters` — create a chronicle filter (idempotent). */
  public async createChronicleFilter(
    networkId: string,
    input: { name: string; definition: import('@etn/shared').ChronicleFilterDefinition },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ChronicleSavedFilter> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      body: { view: 'chronicle', ...input },
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/saved-filters/{fid}` — rename/redefine (idempotent). */
  public async updateChronicleFilter(
    networkId: string,
    filterId: string,
    input: {
      name?: string;
      definition?: import('@etn/shared').ChronicleFilterDefinition;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ChronicleSavedFilter> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { body: { view: 'chronicle', ...input }, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{nid}/saved-filters/{fid}` — delete (idempotent). */
  public async deleteChronicleFilter(
    networkId: string,
    filterId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // «События»: личные сохранённые отборы (0.13.3, задача c0c7b834)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/saved-filters?view=events` — the user's events filters. */
  public async listActivityFilters(
    networkId: string,
  ): Promise<import('@etn/shared').ActivitySavedFilter[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      query: { view: 'events' },
    });
  }

  /** `POST /networks/{nid}/saved-filters` — create an events filter (idempotent). */
  public async createActivityFilter(
    networkId: string,
    input: { name: string; definition: import('@etn/shared').FilterAst },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ActivitySavedFilter> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      body: { view: 'events', ...input },
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/saved-filters/{fid}` — rename/redefine (idempotent). */
  public async updateActivityFilter(
    networkId: string,
    filterId: string,
    input: {
      name?: string;
      definition?: import('@etn/shared').FilterAst;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ActivitySavedFilter> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { body: { view: 'events', ...input }, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{nid}/saved-filters/{fid}` — delete (idempotent). */
  public async deleteActivityFilter(
    networkId: string,
    filterId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // «Таймлапс»: личные именованные отборы мыслей (0.18.1, задача 9a50e758)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/saved-filters?view=timelapse` — the user's timelapse filters. */
  public async listTimelapseFilters(
    networkId: string,
  ): Promise<import('@etn/shared').TimelapseSavedFilter[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      query: { view: 'timelapse' },
    });
  }

  /** `POST /networks/{nid}/saved-filters` — create a timelapse filter (idempotent). */
  public async createTimelapseFilter(
    networkId: string,
    input: { name: string; definition: import('@etn/shared').FilterAst },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').TimelapseSavedFilter> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/saved-filters`, {
      body: { view: 'timelapse', ...input },
      requestOptions: opts,
    });
  }

  /** `PATCH /networks/{nid}/saved-filters/{fid}` — rename/redefine (idempotent). */
  public async updateTimelapseFilter(
    networkId: string,
    filterId: string,
    input: {
      name?: string;
      definition?: import('@etn/shared').FilterAst;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').TimelapseSavedFilter> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { body: { view: 'timelapse', ...input }, requestOptions: opts },
    );
  }

  /** `DELETE /networks/{nid}/saved-filters/{fid}` — delete (idempotent). */
  public async deleteTimelapseFilter(
    networkId: string,
    filterId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/saved-filters/${encodeURIComponent(filterId)}`,
      { requestOptions: opts },
    );
  }

  // -------------------------------------------------------------------------
  // §19 Pinned thoughts (L18)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/pins` — the user's pinned thoughts in position order. */
  public async listPinnedThoughts(
    networkId: string,
  ): Promise<import('@etn/shared').PinnedThoughtEntry[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/pins`);
  }

  /** `PUT /networks/{nid}/pins` — replace the pinned list (idempotent, ≤20). */
  public async setPinnedThoughts(
    networkId: string,
    orderedIds: string[],
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').PinnedThoughtEntry[]> {
    return this.request('PUT', `/networks/${encodeURIComponent(networkId)}/pins`, {
      body: { ordered_ids: orderedIds },
      requestOptions: opts,
    });
  }

  // -------------------------------------------------------------------------
  // §14 Export & jobs
  // -------------------------------------------------------------------------

  /** `POST /networks/{nid}/export` — async job (202). */
  public async exportThoughts(
    networkId: string,
    input: import('@etn/shared').ExportRequest,
    opts?: RequestOptions,
  ): Promise<ExportJobStartResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/export`, {
      body: input,
      requestOptions: opts,
    });
  }

  /**
   * `POST /networks/{nid}/import/commit` — apply a `.etnx` archive (phase P).
   * Возвращает итог импорта вместе с эхом слоя `meta.layer` (контракт D:
   * onSend-хук сервера добавляет его в мутирующие ответы `/api/v1/networks…`;
   * задача 423a4288 — диалог прогресса показывает фактический целевой слой).
   */
  public async importEtnx(
    networkId: string,
    parentThoughtId: string,
    archiveB64: string,
    slices?: {
      include_types?: boolean;
      include_attachments?: boolean;
      include_chronology?: boolean;
    },
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').ImportCommitResult> {
    const body: Record<string, unknown> = {
      archive_b64: archiveB64,
      parent_thought_id: parentThoughtId,
    };
    if (slices !== undefined) body['etnx'] = slices;
    const { data, meta } = await this.requestEnvelope<import('@etn/shared').ImportSummary>(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/import/commit`,
      {
        body,
        requestOptions: opts,
      },
    );
    return { summary: data, layer: meta?.layer ?? null };
  }

  /** `GET /jobs/{jobId}` — poll an export job. */
  public async getJob(jobId: string): Promise<import('@etn/shared').ExportJob> {
    return this.request('GET', `/jobs/${encodeURIComponent(jobId)}`);
  }

  /**
   * `GET /jobs/{jobId}/download` — fetch the rendered export bytes. Bypasses
   * the JSON envelope path used by {@link request}: the server returns binary
   * (`application/zip` or `text/markdown`/`text/html`) and we hand the raw
   * Buffer to the caller. Going through main process is more reliable than
   * `<a download>` in Electron for binary content — the bytes round-trip
   * without the renderer's URL navigation quirks.
   */
  public async downloadJob(jobId: string): Promise<{
    contentType: string;
    body: Buffer;
  }> {
    const url = `${this.baseUrl}/api/v1/jobs/${encodeURIComponent(jobId)}/download`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await this.getApiKey()}`,
      ...this.clientHeaders(),
      Accept: '*/*',
    };
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = mapHttpStatus(res.status);
      this.notifyVersionRejection(code, undefined);
      throw new EtnError(
        code,
        `download failed: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
        { status: res.status },
      );
    }
    const arrayBuffer = await readResponseBody(() => res.arrayBuffer());
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    return { contentType, body: Buffer.from(arrayBuffer) };
  }

  // -------------------------------------------------------------------------
  // §16 System endpoints
  // -------------------------------------------------------------------------

  /** `GET /api/v1/health` (03-server-api.md §16) — public, без авторизации. */
  public async getHealth(): Promise<import('@etn/shared').HealthResponse> {
    return this.requestRaw('GET', '/health');
  }

  /** `GET /api/v1/version` (03-server-api.md §16) — public, без авторизации;
   *  используется для проверки совместимости и в диалоге «О программе».
   *
   *  Запоминает версию процесса (`lastKnownServerVersion`): это база эпизода
   *  обслуживания — версия, которую клиент наблюдал до обновления. Смена этой
   *  версии после `/me` доказывает, что поднялся новый процесс (задача
   *  479e37ed, вердикт повторной приёмки). */
  public async getVersion(): Promise<import('@etn/shared').VersionResponse> {
    const response = await this.requestRaw<import('@etn/shared').VersionResponse>(
      'GET',
      '/version',
    );
    const version = response?.version;
    this.lastKnownServerVersion =
      typeof version === 'string' && version.trim() !== '' ? version : null;
    return response;
  }

  // §16a Server file journal (task f051bf95, 03-server-api.md §16):
  // admin-only management endpoints of the server diagnostic journal.

  /**
   * `GET /system/update` — кеш проверки канала, режим развёртывания и
   * инструкция (задача 0a27a63b, операция GET). Администратор; читается
   * диалогом обновления при открытии (задача ca26c59d).
   */
  public async getServerUpdate(): Promise<SystemUpdateStatus> {
    return this.request('GET', '/system/update');
  }

  /**
   * `POST /system/update/check` — принудительная проверка канала (операция
   * POST /check). Ответ — тот же снимок кеша, что у {@link getServerUpdate}.
   *
   * `429 RATE_LIMITED` означает «проверка уже идёт» и НЕ является ошибкой:
   * диалог обновления показывает её как состояние проверки, а не как сбой
   * (задача ca26c59d).
   */
  public async checkServerUpdate(): Promise<SystemUpdateStatus> {
    return this.request('POST', '/system/update/check');
  }

  /**
   * `GET /system/update/progress` — последнее задание обновления (операция
   * progress): `{ job: UpdateJob | null }`. Единственный источник фактического
   * прогресса после обрыва/тайм-аута apply.
   */
  public async getServerUpdateProgress(): Promise<SystemUpdateProgress> {
    return this.request('GET', '/system/update/progress');
  }

  /**
   * `POST /system/update/apply` — создать задание обновления сервера (задача
   * 0a27a63b, операция 8a2972c2). Администратор; `201` — задание создано и
   * установщик запущен.
   *
   * Единственный вызов клиента с `retry: false` (`RequestOptions.retry`):
   * операция неидемпотентна, а сервер отвечает синхронно — только после
   * скачивания установщика и проверки SHA-256 (до 10 минут), при клиентском
   * тайм-ауте 30 с. Любой повтор создал бы второе задание и второе скачивание.
   * Поэтому же вызову поднят тайм-аут ответа ({@link UPDATE_APPLY_TIMEOUT_MS}):
   * иначе живое обновление обрывалось бы на 30-й секунде.
   *
   * **Трактовка сбоя (обязанность диалога `ca26c59d`).** Обрыв соединения,
   * тайм-аут, `409` (задание уже идёт) и `503` (сервер в обслуживании) значат
   * «обновление идёт», а не «обновить не удалось»: фактическое состояние
   * читается из `GET /system/update/progress`. `502 UPDATE_INSTALLER_FAILED`
   * означает отказ до запуска установщика (`details.retryable: false`,
   * `details.stage`, `details.job`) — сервер продолжает работать на текущей
   * версии, повторять вызов нельзя.
   */
  public async systemUpdateApply(targetVersion: string, opts?: RequestOptions): Promise<UpdateJob> {
    return this.request('POST', '/system/update/apply', {
      body: { target_version: targetVersion },
      requestOptions: {
        ...opts,
        // `retry: false` перекрывает значение из opts осознанно: автоповтор
        // этого вызова запрещён на уровне клиента, а не на уровне вызывающего.
        // Тайм-аут ответа — под серверный предел скачивания и проверки хеша.
        retry: false,
        timeoutMs: opts?.timeoutMs ?? UPDATE_APPLY_TIMEOUT_MS,
      },
    });
  }

  /** `GET /system/logging` — server journal flag + retention + file list. */
  public async getServerLogging(): Promise<SystemLoggingStatus> {
    return this.request('GET', '/system/logging');
  }

  /** `PUT /system/logging` — toggle the server in-memory journal flag. */
  public async setServerLogging(enabled: boolean): Promise<SystemLoggingStatus> {
    return this.request('PUT', '/system/logging', { body: { enabled } });
  }

  /**
   * `GET /system/logs/:filename` — download one server journal file as text
   * (served as `text/plain` attachment, so this bypasses the JSON envelope
   * path like {@link downloadJob}). Returns the raw bytes; the caller decides
   * where to write them.
   */
  public async downloadServerLogFile(filename: string): Promise<{
    contentType: string;
    body: Buffer;
  }> {
    const url = `${this.baseUrl}/api/v1/system/logs/${encodeURIComponent(filename)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await this.getApiKey()}`,
      ...this.clientHeaders(),
      Accept: '*/*',
    };
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new EtnError(
        mapHttpStatus(res.status),
        `log download failed: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      );
    }
    const contentType = res.headers.get('content-type') ?? 'text/plain; charset=utf-8';
    return { contentType, body: Buffer.from(await readResponseBody(() => res.arrayBuffer())) };
  }

  /**
   * `DELETE /system/logs/:filename` — remove one server journal file (the
   * current day is truncated server-side).
   */
  public async deleteServerLogFile(filename: string): Promise<void> {
    await this.request('DELETE', `/system/logs/${encodeURIComponent(filename)}`);
  }

  // -------------------------------------------------------------------------
  // §13c Object locks (task 4f141756 — авто-захват в клиенте)
  //
  // Серверная основа (миграция 034, REST `/locks`, события `edit.*`) уже
  // готова (коммит d0f41af, задача 2031df5e); эти методы — клиентский мост.
  // На 409 LOCKED сервер присылает канонический envelope, который
  // {@link parseResponse} раскрывает в EtnError с details.holder —
  // пользовательский код резолвит имя holder'а через `lib/users.ts`.
  // -------------------------------------------------------------------------

  /** `POST /networks/{nid}/locks` — acquire (идемпотентно для своего). */
  public async acquireLock(
    networkId: string,
    entityType: string,
    entityId: string,
    opts?: RequestOptions,
  ): Promise<import('@etn/shared').LockRow> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/locks`, {
      body: { entity_type: entityType, entity_id: entityId },
      requestOptions: opts,
    });
  }

  /** `DELETE /networks/{nid}/locks/:lockId` — release (только владелец). */
  public async releaseLock(
    networkId: string,
    lockId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/locks/${encodeURIComponent(lockId)}`,
      { requestOptions: opts },
    );
  }

  /**
   * `GET /networks/{nid}/locks` — список активных захватов, опционально
   * фильтрованных по `userId`/`clientId`. Используется для подтягивания
   * чужого состояния на cold-start (после переподключения WS) и для диалога
   * «Участники мыслесети» (показать, у кого сколько блокировок).
   */
  public async listLocks(
    networkId: string,
    filters?: { userId?: string; clientId?: string },
  ): Promise<import('@etn/shared').LockRow[]> {
    const query: QueryRecord = {};
    if (filters?.userId !== undefined) query['user_id'] = filters.userId;
    if (filters?.clientId !== undefined) query['client_id'] = filters.clientId;
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/locks`, {
      query: Object.keys(query).length ? query : undefined,
    });
  }

  /** `POST /networks/{nid}/locks/clear` — ручной сброс всех захватов пользователя. */
  public async clearLocks(
    networkId: string,
    userId: string,
    opts?: RequestOptions,
  ): Promise<LocksClearResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/locks/clear`, {
      body: { user_id: userId },
      requestOptions: opts,
    });
  }

  /** `DELETE /system/logs` — remove every server journal file (current truncated). */
  public async deleteAllServerLogs(): Promise<void> {
    await this.request('DELETE', '/system/logs');
  }

  // ---------------------------------------------------------------------------
  // §13d Activity log (задачи f2eca5a4, 6bcccd2b)
  //
  // Клиентский мост к `GET /activity`, `POST /activity/rollup`,
  // `POST /activity/truncate` (03-server-api.md §13d). Серверная часть и MCP
  // `etn.activity.list`/`etn.activity.rollup`/`etn.activity.truncate` уже
  // готовы; клиент потребляет REST и не дублирует логику. Рендеринг ленты —
  // `client/src/renderer/screens/activity/`.
  // ---------------------------------------------------------------------------

  /**
   * `GET /networks/{nid}/activity` — лента с фильтрами и пагинацией.
   * `ast` — тело отбора профиля «события» (XOR с плоскими фильтрами,
   * требование db5e1063): уходит JSON-строкой query-параметра, как ждёт
   * серверный `parseRestAstQueryParam`.
   */
  public async listActivity(
    networkId: string,
    filters?: {
      ast?: FilterAst;
      from_ms?: number;
      to_ms?: number;
      user_id?: string;
      entity_type?: string;
      entity_id?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<ActivityListResult> {
    const query: QueryRecord = {};
    if (filters?.ast !== undefined) query['ast'] = JSON.stringify(filters.ast);
    if (filters?.from_ms !== undefined) query['from_ms'] = filters.from_ms;
    if (filters?.to_ms !== undefined) query['to_ms'] = filters.to_ms;
    if (filters?.user_id !== undefined) query['user_id'] = filters.user_id;
    if (filters?.entity_type !== undefined) query['entity_type'] = filters.entity_type;
    if (filters?.entity_id !== undefined) query['entity_id'] = filters.entity_id;
    if (filters?.limit !== undefined) query['limit'] = filters.limit;
    if (filters?.offset !== undefined) query['offset'] = filters.offset;
    const { data: rows, meta: envelope } = await this.requestEnvelope<ActivityRow[]>(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/activity`,
      { query: Object.keys(query).length ? query : undefined },
    );
    // The envelope's `meta.total` carries the unfiltered count; fall back to
    // the page size if the server omitted it (same defensive pattern as
    // `queryChronicle`).
    const meta = envelope as { total?: number } | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : rows.length;
    return { rows, total };
  }

  /** `POST /networks/{nid}/activity/rollup` — свёртка журнала до `untilMs`. */
  public async rollupActivity(
    networkId: string,
    untilMs: number,
    opts?: RequestOptions,
  ): Promise<ActivityRollupResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/activity/rollup`, {
      body: { until_ms: untilMs },
      requestOptions: opts,
    });
  }

  /** `POST /networks/{nid}/activity/truncate` — обрезка журнала до `untilMs`. */
  public async truncateActivity(
    networkId: string,
    untilMs: number,
    opts?: RequestOptions,
  ): Promise<ActivityTruncateResult> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/activity/truncate`, {
      body: { until_ms: untilMs },
      requestOptions: opts,
    });
  }

  // -------------------------------------------------------------------------
  // Публикации и полки (0.11.1, задача a3cfc018; REST-маршруты c59ce742)
  // -------------------------------------------------------------------------

  /** `GET /networks/{nid}/publications` — список с фильтрами и пагинацией. */
  public async listPublications(
    networkId: string,
    query: {
      q?: string;
      shelf?: string;
      active?: PublicationActiveFilter;
      sort?: PublicationSort;
      include_trashed?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PublicationListResult> {
    const params: QueryRecord = {};
    if (query.q !== undefined) params['q'] = query.q;
    if (query.shelf !== undefined) params['shelf'] = query.shelf;
    if (query.active !== undefined) params['active'] = query.active;
    if (query.sort !== undefined) params['sort'] = query.sort;
    if (query.include_trashed !== undefined) params['include_trashed'] = query.include_trashed;
    if (query.limit !== undefined) params['limit'] = query.limit;
    if (query.offset !== undefined) params['offset'] = query.offset;
    const { data: rows, meta: envelope } = await this.requestEnvelope<Publication[]>(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications`,
      { query: Object.keys(params).length ? params : undefined },
    );
    const meta = envelope as { total?: number } | undefined;
    const total = typeof meta?.total === 'number' ? meta.total : rows.length;
    return { items: rows, total };
  }

  /** `POST /networks/{nid}/publications` — создать публикацию. */
  public async createPublication(
    networkId: string,
    input: PublicationCreateInput,
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/publications`, {
      body: input,
      requestOptions: opts ?? { clientRequestId: randomUUID() },
    });
  }

  /** `GET /networks/{nid}/publications/{id}` — карточка публикации. */
  public async getPublication(networkId: string, id: string): Promise<Publication> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}`,
    );
  }

  /** `PATCH /networks/{nid}/publications/{id}` — правка настроек (last-write-wins). */
  public async updatePublication(
    networkId: string,
    id: string,
    input: PublicationUpdateInput,
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}`,
      { body: input, requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /** `POST …/publications/{id}/trash` — пометить на удаление. */
  public async trashPublication(
    networkId: string,
    id: string,
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.postPublicationLifecycle(networkId, id, 'trash', opts);
  }

  /** `POST …/publications/{id}/restore` — вернуть из корзины. */
  public async restorePublication(
    networkId: string,
    id: string,
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.postPublicationLifecycle(networkId, id, 'restore', opts);
  }

  private async postPublicationLifecycle(
    networkId: string,
    id: string,
    action: 'trash' | 'restore',
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/${action}`,
      { requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /** `DELETE /networks/{nid}/publications/{id}` — физическое удаление (основа). */
  public async purgePublication(
    networkId: string,
    id: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}`,
      { requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /**
   * `GET /networks/{nid}/publications/{id}/deletion-check` — блокировки
   * физического удаления (аналог deletion-check мысли). Диалог удаления решает
   * по нему, доступна ли кнопка «Удалить совсем» (задача 00160da1).
   */
  public async checkPublicationDeletion(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').PublicationDeletionCheckResult> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/deletion-check`,
    );
  }

  /** `POST …/publications/{id}/rebuild` — пересобрать (обновляет дату сборки). */
  public async rebuildPublication(
    networkId: string,
    id: string,
    opts?: RequestOptions,
  ): Promise<Publication> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/rebuild`,
      { requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /**
   * `PUT …/publications/{id}/order` — батч локального порядка узлов.
   * Сервер отвечает `{ items }` с сохранённым порядком: он ложится в слой
   * данных точечно (задача d13fd645), без перечитывания `assembly`.
   */
  public async setPublicationOrder(
    networkId: string,
    id: string,
    items: readonly PublicationOrderItem[],
    opts?: RequestOptions,
  ): Promise<PublicationOrderItem[]> {
    const response = await this.request<{ items: PublicationOrderItem[] }>(
      'PUT',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/order`,
      {
        body: {
          items: items.map((item) => ({ node_key: item.node_key, position: item.position })),
        },
        requestOptions: opts ?? { clientRequestId: randomUUID() },
      },
    );
    return response.items;
  }

  /** `POST …/publications/{id}/exclusions` — исключить мысль из публикации. */
  public async addPublicationExclusion(
    networkId: string,
    id: string,
    thoughtId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/exclusions`,
      {
        body: { thought_id: thoughtId },
        requestOptions: opts ?? { clientRequestId: randomUUID() },
      },
    );
  }

  /** `DELETE …/publications/{id}/exclusions?thought_id=` — вернуть мысль. */
  public async removePublicationExclusion(
    networkId: string,
    id: string,
    thoughtId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/exclusions`,
      {
        query: { thought_id: thoughtId },
        requestOptions: opts ?? { clientRequestId: randomUUID() },
      },
    );
  }

  /** `GET …/publications/{id}/assembly` — собранный документ. */
  public async getPublicationAssembly(
    networkId: string,
    id: string,
    query: { page?: number; include_excluded?: boolean } = {},
  ): Promise<PublicationAssembly> {
    const params: QueryRecord = {};
    if (query.page !== undefined) params['page'] = query.page;
    if (query.include_excluded !== undefined) params['include_excluded'] = query.include_excluded;
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/assembly`,
      { query: Object.keys(params).length ? params : undefined },
    );
  }

  /** `GET …/publications/{id}/candidates` — новые кандидаты (для бейджа «+N»). */
  public async listPublicationCandidates(
    networkId: string,
    id: string,
    query: { limit?: number; offset?: number; include_excluded?: boolean } = {},
  ): Promise<PublicationCandidatesResult> {
    const params: QueryRecord = {};
    if (query.limit !== undefined) params['limit'] = query.limit;
    if (query.offset !== undefined) params['offset'] = query.offset;
    if (query.include_excluded !== undefined) params['include_excluded'] = query.include_excluded;
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/candidates`,
      { query: Object.keys(params).length ? params : undefined },
    );
  }

  /**
   * `POST …/publications/{id}/candidates/accept` — «расставить» кандидата
   * (задача e754527d): гасит его индивидуально и фиксирует позицию в конец.
   * Сервер отвечает `{ items }` с порядком; клиент перечитывает assembly.
   */
  public async acceptPublicationCandidate(
    networkId: string,
    id: string,
    thoughtId: string,
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/candidates/accept`,
      {
        body: { thought_id: thoughtId },
        requestOptions: opts ?? { clientRequestId: randomUUID() },
      },
    );
  }

  /** `GET /networks/{nid}/thoughts/{id}/publications` — использование мысли. */
  public async listPublicationUsage(
    networkId: string,
    thoughtId: string,
    query: { limit?: number; offset?: number; publication_limit?: number } = {},
  ): Promise<PublicationUsageResult> {
    const params: QueryRecord = {};
    if (query.limit !== undefined) params['limit'] = query.limit;
    if (query.offset !== undefined) params['offset'] = query.offset;
    if (query.publication_limit !== undefined)
      params['publication_limit'] = query.publication_limit;
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/thoughts/${encodeURIComponent(thoughtId)}/publications`,
      { query: Object.keys(params).length ? params : undefined },
    );
  }

  /** `POST …/publications/{id}/export` — экспорт документа (асинхронная джоба). */
  public async exportPublication(
    networkId: string,
    id: string,
    request: PublicationExportRequest,
    opts?: RequestOptions,
  ): Promise<ExportJobStartResult> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/publications/${encodeURIComponent(id)}/export`,
      { body: request, requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /**
   * `GET /networks/{nid}/publications/{id}/print` — самодостаточный печатный
   * HTML публикации (0.11.2, задача 178f4921): картинки встроены как data-URI,
   * водяной знак. Тело — не JSON, поэтому идём мимо `request` (как
   * {@link downloadJob}). Заголовок `x-publication-slug` несёт имя файла;
   * основной процесс печатает HTML в PDF скрытым окном (`webContents.printToPDF`).
   */
  public async getPublicationPrintHtml(networkId: string, id: string): Promise<PublicationPrint> {
    const url =
      `${this.baseUrl}/api/v1/networks/${encodeURIComponent(networkId)}` +
      `/publications/${encodeURIComponent(id)}/print`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await this.getApiKey()}`,
      ...this.clientHeaders(),
      Accept: 'text/html',
    };
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new EtnError(
        mapHttpStatus(res.status),
        `publication print failed: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      );
    }
    return {
      html: await readResponseBody(() => res.text()),
      slug: res.headers.get('x-publication-slug') ?? '',
    };
  }

  /** `GET /networks/{nid}/shelves` — полки библиотеки с составом. */
  public async listShelves(networkId: string): Promise<Shelf[]> {
    return this.request('GET', `/networks/${encodeURIComponent(networkId)}/shelves`);
  }

  /** `POST /networks/{nid}/shelves` — создать полку. */
  public async createShelf(
    networkId: string,
    input: ShelfInput,
    opts?: RequestOptions,
  ): Promise<Shelf> {
    return this.request('POST', `/networks/${encodeURIComponent(networkId)}/shelves`, {
      body: input,
      requestOptions: opts ?? { clientRequestId: randomUUID() },
    });
  }

  /** `PATCH /networks/{nid}/shelves/{id}` — переименовать/сменить порядок. */
  public async updateShelf(
    networkId: string,
    id: string,
    input: ShelfInput,
    opts?: RequestOptions,
  ): Promise<Shelf> {
    return this.request(
      'PATCH',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(id)}`,
      { body: input, requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /** `POST …/shelves/{id}/trash` — полка в корзину. */
  public async trashShelf(networkId: string, id: string, opts?: RequestOptions): Promise<Shelf> {
    return this.postShelfLifecycle(networkId, id, 'trash', opts);
  }

  /** `POST …/shelves/{id}/restore` — полка из корзины. */
  public async restoreShelf(networkId: string, id: string, opts?: RequestOptions): Promise<Shelf> {
    return this.postShelfLifecycle(networkId, id, 'restore', opts);
  }

  private async postShelfLifecycle(
    networkId: string,
    id: string,
    action: 'trash' | 'restore',
    opts?: RequestOptions,
  ): Promise<Shelf> {
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(id)}/${action}`,
      { requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /** `DELETE /networks/{nid}/shelves/{id}` — физическое удаление (основа). */
  public async purgeShelf(networkId: string, id: string, opts?: RequestOptions): Promise<void> {
    await this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(id)}`,
      { requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /**
   * `GET /networks/{nid}/shelves/{id}/deletion-check` — блокировки физического
   * удаления полки (только контекст слоя). Диалог удаления решает по нему,
   * доступна ли кнопка «Удалить совсем» (задача 00160da1).
   */
  public async checkShelfDeletion(
    networkId: string,
    id: string,
  ): Promise<import('@etn/shared').ShelfDeletionCheckResult> {
    return this.request(
      'GET',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(id)}/deletion-check`,
    );
  }

  /** `POST …/shelves/{id}/items` — положить публикацию на полку. */
  public async addShelfItem(
    networkId: string,
    shelfId: string,
    publicationId: string,
    position?: number,
    opts?: RequestOptions,
  ): Promise<Shelf> {
    const body: { publication_id: string; position?: number } = {
      publication_id: publicationId,
    };
    if (position !== undefined) body.position = position;
    return this.request(
      'POST',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(shelfId)}/items`,
      { body, requestOptions: opts ?? { clientRequestId: randomUUID() } },
    );
  }

  /** `DELETE …/shelves/{id}/items?publication_id=` — убрать публикацию с полки. */
  public async removeShelfItem(
    networkId: string,
    shelfId: string,
    publicationId: string,
    opts?: RequestOptions,
  ): Promise<Shelf> {
    return this.request(
      'DELETE',
      `/networks/${encodeURIComponent(networkId)}/shelves/${encodeURIComponent(shelfId)}/items`,
      {
        query: { publication_id: publicationId },
        requestOptions: opts ?? { clientRequestId: randomUUID() },
      },
    );
  }

  /**
   * Variant of {@link request} without the auth header — health/version are
   * public (§16). The path still goes under `/api/v1` like every other
   * endpoint (the server serves no root-level routes).
   *
   * Таймаут и нормализация отказа — как у {@link performRequest} (задача
   * 12fd5b0e): `/version` стоит на критическом пути подключения, и молчащий
   * сервер не должен держать экран подключения до таймаута undici (~5 мин).
   * Одна попытка (проверка версии не ждёт 3 × 30 с), причина отказа едет в
   * `details { kind: 'connect-failed', reason }` (ошибка 390e9746), чтобы
   * основной процесс отличил timeout/refused от «несовместимой версии».
   */
  private async requestRaw<T>(method: string, path: string): Promise<T> {
    const url = `${this.baseUrl}/api/v1${path.startsWith('/') ? path : `/${path}`}`;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error('ETN response timeout')), // i18n: technical — причина отмены fetch во внутреннем AbortController (тайм-аут)
      this.responseTimeoutMs,
    );
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: { Accept: 'application/json', ...this.clientHeaders() },
        signal: controller.signal,
      });
      return (await this.parseResponse<T>(res)).data;
    } catch (err) {
      // Ошибка конверта/статуса уже типизирована `parseResponse`; всё прочее —
      // транспортный отказ (включая собственный таймаут и обрыв тела).
      if (err instanceof EtnError) throw err;
      throw transportFailure(err);
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * Maps an unexpected HTTP status to the closest canonical {@link EtnErrorCode}.
 * Used only when the server response is not shaped as `{ error: EtnErrorBody }`.
 */
function mapHttpStatus(status: number): EtnErrorCode {
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'DUPLICATE';
  if (status === 422) return 'VALIDATION_ERROR';
  // Тело/файл больше потолка прокси или сервера. Это клиентский по смыслу
  // отказ, а не «сервер недоступен» (ошибка df6ce440); `errText` отличает его
  // по `details.status`.
  if (status === 413) return 'VALIDATION_ERROR';
  // Изменяющий запрос desktop-клиента отклонён по версии (задача c3f33e6a).
  if (status === 426) return 'CLIENT_VERSION_UNSUPPORTED';
  if (status === 429) return 'RATE_LIMITED';
  return 'INTERNAL';
}

/** Compact one-line error rendering for journal fields. */
function errTextShort(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `details` отказа 426 → типизированный вид; всё, что не похоже на
 * {@link ClientVersionErrorDetails} (или отсутствует), — `null`: main построит
 * `client-outdated` без версий сервера, честно оставив поля пустыми.
 */
function versionDetailsOrNull(details: unknown): ClientVersionErrorDetails | null {
  if (typeof details !== 'object' || details === null) return null;
  const d = details as Record<string, unknown>;
  if (typeof d['reason'] !== 'string') return null;
  return details as ClientVersionErrorDetails;
}

/**
 * `details` отказа `503 SERVER_UPDATING` → типизированный вид. Недостающая или
 * битая пауза заменяется умолчанием серверной стороны: клиенту нужен срок
 * повтора для показа и паузы, а не точность чужого поля.
 */
function serverUpdatingDetailsOrNull(
  details: unknown,
): Pick<ServerUpdatingErrorDetails, 'retry_after' | 'target_version'> {
  if (typeof details !== 'object' || details === null) {
    return {
      retry_after: DEFAULT_SERVER_MAINTENANCE_RETRY_AFTER_SECONDS,
      target_version: null,
    };
  }
  const d = details as Record<string, unknown>;
  const retry = d['retry_after'];
  const target = d['target_version'];
  return {
    retry_after:
      typeof retry === 'number' && Number.isFinite(retry) && retry > 0
        ? Math.ceil(retry)
        : DEFAULT_SERVER_MAINTENANCE_RETRY_AFTER_SECONDS,
    target_version: typeof target === 'string' && target.trim() !== '' ? target : null,
  };
}

/**
 * `true` — тело ответа `503` является каноническим конвертом обслуживания
 * (`{ error: { code: 'SERVER_UPDATING', … } }`, задача 479e37ed). Признак
 * обслуживания — КОД в конверте, а не заголовок `Retry-After`: голый 503
 * прокси с этим заголовком остаётся транзиентной ошибкой и повторяется.
 */
function isServerUpdatingBody(text: string): boolean {
  try {
    const payload = JSON.parse(text) as { error?: { code?: unknown } } | null;
    return payload?.error?.code === 'SERVER_UPDATING';
  } catch {
    // Не JSON (HTML прокси, пустое тело) — обслуживанием не является.
    return false;
  }
}

/** Retry reason classification for the journal (timeout / network / 5xx). */
function classifyRetryReason(err: Error): string {
  return /timeout/i.test(err.message) ? 'timeout' : 'network';
}

/**
 * Коды ОС/undici, по которым причина сетевого отказа РАЗЛИЧИМА (ошибка
 * 390e9746). Значение — причина для UI; всё остальное честно уходит в `other`.
 *
 * `ECONNRESET` — однозначный сброс соединения другой стороной. `UND_ERR_SOCKET`
 * здесь НАМЕРЕННО нет: undici бросает этот код не только при сбросе
 * соединения (`bad response`, `bad upgrade`, закрытие клиента), поэтому
 * причину решает текст ошибки ({@link SOCKET_RESET_MESSAGE}), а не один код
 * (ошибки 2edf8494, 390e9746).
 */
const CONNECT_FAILURE_CODES: Readonly<Record<string, ConnectFailureReason>> = {
  ECONNREFUSED: 'refused',
  ETIMEDOUT: 'timeout',
  UND_ERR_CONNECT_TIMEOUT: 'timeout',
  UND_ERR_HEADERS_TIMEOUT: 'timeout',
  UND_ERR_BODY_TIMEOUT: 'timeout',
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  ENETUNREACH: 'unreachable',
  EHOSTUNREACH: 'unreachable',
  ECONNRESET: 'reset',
  // Тело уже начатого ответа оборвано раньше объявленного Content-Length или
  // chunked-потока (ошибка 69790006): другая сторона закрыла соединение,
  // недослав тело. Для пользователя это тот же сброс соединения, а не «other».
  UND_ERR_RES_CONTENT_LENGTH_MISMATCH: 'reset',
  HPE_INVALID_EOF_STATE: 'reset',
};

/**
 * Признак сброса установленного соединения в сообщении `UND_ERR_SOCKET`:
 * undici пишет «other side closed» (сокет закрыт/разрушен другой стороной),
 * Node — «socket hang up», ОС может отдать ECONNRESET. Остальные сокетные
 * сбои этим кодом (`bad response`, `bad upgrade`) честно остаются `other`.
 */
const SOCKET_RESET_MESSAGE = /other side closed|socket hang up|ECONNRESET/i;

/** Код ошибки из структуры (`code`), если это строка. */
function errorCodeOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : null;
}

/**
 * Причина сетевого отказа по цепочке `cause` (undici заворачивает системную
 * ошибку в `TypeError: fetch failed`). Наш собственный таймаут приходит
 * причиной отмены (`ETN response timeout`) без кода — ловим по тексту.
 */
export function classifyConnectFailure(err: unknown): ConnectFailureReason {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    const code = errorCodeOf(current);
    // `Object.hasOwn` — только собственные ключи карты: `code` приходит из
    // чужих ошибок, и унаследованный ключ (`toString` и т.п.) не должен
    // превращаться в «причину» (тот же класс, что 2edf8494 в UI).
    const reason =
      code === null || !Object.hasOwn(CONNECT_FAILURE_CODES, code)
        ? undefined
        : CONNECT_FAILURE_CODES[code];
    if (reason !== undefined) return reason;
    // UND_ERR_SOCKET — «сокет закрыт другой стороной»: для установленного
    // соединения это сброс/обрыв, а не недоступность сети. Код не только про
    // reset, поэтому решает текст причины (ошибки 2edf8494, 390e9746).
    if (code === 'UND_ERR_SOCKET' && SOCKET_RESET_MESSAGE.test(errTextShort(current))) {
      return 'reset';
    }
    current = (current as { cause?: unknown }).cause;
  }
  const message = errTextShort(err);
  return /timeout|timed out/i.test(message) ? 'timeout' : 'other';
}

/**
 * Русские формулировки причин отказа для ТЕКСТА ошибки транспорта. Диалог
 * подключения берёт текст из `details` и своего словаря ru (`connect.reason.*`,
 * ошибка 390e9746); здесь — сообщение для журнала и путей, показывающих
 * `EtnError.message` напрямую. Технические огрызки (`terminated`,
 * `other side closed`) сюда попадать не должны (ошибка 69790006).
 */
const CONNECT_FAILURE_REASON_TEXT: Readonly<Record<ConnectFailureReason, string>> = {
  refused: 'соединение отклонено — сервер не запущен или порт закрыт', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
  timeout: 'сервер не ответил за отведённое время', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
  dns: 'адрес не найден — проверьте имя хоста', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
  unreachable: 'сервер недоступен по сети — проверьте подключение', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
  reset: 'соединение сброшено сервером', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
  other: 'не удалось определить причину отказа', // i18n: technical — диагностика EtnError, диалог берёт текст из словаря по details.reason
};

/**
 * Транспортный отказ без конверта сервера: обрыв уже начатого ответа (ошибка
 * 69790006: заголовки получены, чтение тела упало — `TypeError: terminated`,
 * cause `UND_ERR_SOCKET` «other side closed», `UND_ERR_RES_CONTENT_LENGTH_MISMATCH`
 * и т.п.) либо отказ публичного запроса `requestRaw` до получения ответа
 * (таймаут, отказ соединения — задача 12fd5b0e). Раньше такие ошибки уходили
 * наружу сырыми, и GUI показывал «Не удалось подключиться к серверу <адрес>:
 * terminated/fetch failed».
 *
 * Нормализация — той же схемой, что у отказа подключения (390e9746):
 * {@link classifyConnectFailure} проходит cause-цепочку, причина едет в
 * `details { kind: 'connect-failed', reason }`, текст — человеческий.
 * `kind` остаётся `connect-failed`: для потребителей это транспортный отказ с
 * причиной, и все пути подключения рендерят её из `details`, не разбирая
 * текст исключения; новый `kind` потребовал бы синхронных правок всех
 * потребителей без выигрыша в смысле.
 */
function transportFailure(err: unknown): EtnError {
  const reason = classifyConnectFailure(err);
  return new EtnError('INTERNAL', `Сетевая ошибка: ${CONNECT_FAILURE_REASON_TEXT[reason]}`, { // i18n: technical — диагностика EtnError, пользовательский текст по details.reason
    kind: 'connect-failed',
    reason,
  } satisfies ConnectFailureDetails);
}

/**
 * Читает тело ответа, нормализуя транспортный обрыв (ошибка 69790006).
 * Отмена ВЫЗЫВАЮЩИМ сохраняет исходную ошибку — как и на этапе установки
 * соединения, где `ro.signal?.aborted` пробрасывает её без обёртки.
 */
async function readResponseBody<T>(read: () => Promise<T>, callerSignal?: AbortSignal): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (callerSignal?.aborted === true) throw callerSignal.reason ?? err;
    throw transportFailure(err);
  }
}
