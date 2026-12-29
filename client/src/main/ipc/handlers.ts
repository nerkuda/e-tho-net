/**
 * IPC handler factory (task G7, docs/07-client-electron.md §6).
 *
 * Translates `etn:invoke` calls from the renderer into typed calls on the main
 * process singletons: {@link RestClient}, {@link TabRealtimePool} (Q2) and
 * {@link LocalDb}. The renderer passes positional `args: unknown[]`; each bound
 * handler re-asserts them onto its declared signature via {@link bind} — a
 * single, well-documented unsoundness point at the IPC boundary (untrusted
 * renderer input is ultimately validated by the server, the local handlers only
 * forward it).
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import {
  CLIENT_META_KEY,
  EtnError,
  NOT_CONNECTED_ERROR_TEXT,
  NOT_CONNECTED_NETWORK_ERROR_TEXT,
  type CurrentUser,
  type FocusDir,
  type LinkTypeFilterInput,
  type Network,
  type SystemLoggingStatus,
  type TypeOwnerType,
} from '@etn/shared';

import type { RestClient } from '../net/rest-client.js';
import type { DraftRow, LocalDb, ServerProfileRow } from '../db/local-db.js';
import { getClientLog } from '../log/client-log.js';
import type {
  AppInfo,
  CapturePageResult,
  ClientLanguage,
  ClipboardImageWriteResult,
  ClipboardReadResult,
  ClientLogState,
  DialogLabels,
  ExportPdfResult,
  ImportEtnxResult,
  IpcCallContext,
  OpenResult,
  PickArchiveResult,
  PickFileResult,
  PickImageResult,
  SaveBinaryFileRequest,
  SaveBinaryFileResult,
  SaveFileResult,
  ServerMaintenanceDto,
  TabViewMode,
} from './contract.js';
import { mapSystemLanguage } from '../system-locale.js';
import type { CompatibilityResult } from '../compatibility.js';
import type { ConnectPrefill } from '../connect-prefill.js';
import { openClientUpdatePage } from '../client-update.js';
import { readClipboard } from './clipboard.js';
import { decodePngDataUrl, writeClipboardImage } from './clipboard-write.js';
import {
  binarySaveDialogOptions,
  capturePageToDataUrl,
  decodeBase64Payload,
} from './export-io.js';
import { classifyOpenTarget } from './open-target.js';
import { printHtmlToPdf, type PdfPrintWindow } from '../print-pdf.js';
import { wallpaperCacheDir } from '../wallpaper/wallpaper-cache.js';
import {
  loadWallpaper,
  removeWallpaper,
  uploadWallpaper,
  type WallpaperServiceDeps,
  type WallpaperUploadInput,
} from '../wallpaper/wallpaper-service.js';

/** Shared state owned by the main process, injected into handlers. */
export interface HandlerDeps {
  localDb: LocalDb;
  /**
   * Корень данных клиента (`app.getPath('userData')`): каталог локального кэша
   * фоновой картинки карты (задача 80324150, сценарий 0ec86f0b).
   */
  userDataDir: string;
  /** Active REST client, or `null` when disconnected. */
  getRest: () => RestClient | null;
  /** Realtime pool (one socket per open network, Q2). `null` when disconnected. */
  getRealtimePool: () => import('../realtime/tab-rt-pool.js').TabRealtimePool | null;
  /** Active server profile, or `null` when disconnected. */
  getProfile: () => ServerProfileRow | null;
  /** Connects a profile: builds clients, verifies the key, stores state. */
  connectProfile: (profileId: string) => Promise<CurrentUser>;
  /**
   * Creates a server profile (key encrypted via `safeStorage`), activates it and
   * connects (H2). Implemented in `register.ts`, which owns safeStorage access.
   */
  addProfile: (input: { label: string; baseUrl: string; apiKey: string }) => Promise<CurrentUser>;
  /**
   * Deletes a saved profile (defect e28df893). Disconnects first if the
   * profile is the active one; no-op for unknown ids. Implemented in
   * `register.ts`, which owns the disconnect flow.
   */
  removeProfile: (profileId: string) => Promise<void>;
  /** Drops clients and clears the active network. */
  disconnect: () => void;
  /**
   * Текущий вердикт проверки совместимости (сущность 89aad200, задача
   * 12fd5b0e) или `null`, если проверка ещё не выполнялась/пользователь
   * отключился. Владелец состояния — `CompatibilityGate` в `register.ts`.
   */
  getCompatibility: () => CompatibilityResult | null;
  /**
   * Предзаполнение нового подключения от установщика (ошибка 0f8dd0f3, п.6
   * 860def0d): разобрано из argv в `main/index.ts`, `null` — обычный запуск.
   * Значение неизменно весь запуск; renderer читает его на онбординге.
   */
  getConnectPrefill: () => ConnectPrefill | null;
  /**
   * Текущее состояние обслуживания сервера (задача 479e37ed, требование
   * 9636b1cc, форма IPC `ServerMaintenanceDto`). Владелец — `register.ts`;
   * `active: false` означает штатную работу.
   */
  getServerMaintenance: () => ServerMaintenanceDto;
  /** Returns the currently open network id (realtime `getNetworkId` source). */
  getCurrentNetworkId: () => string | null;
  /**
   * Текущее главное окно (`null` — ещё не создано/уже уничтожено). Нужно
   * обработчику `system.setWindowBackground`: фон окна следует за применённой
   * темой (ревизия задачи 0e4a52cd).
   */
  getWindow: () => import('electron').BrowserWindow | null;
  /** Opens a network: persists L4 state, connects realtime, returns meta. */
  openNetwork: (networkId: string) => Promise<Network>;
  /** Bridge: forwards a realtime event to the renderer window. */
  broadcastRealtimeEvent: (event: unknown) => void;
  /** Bridge: forwards a realtime status change to the renderer window. */
  broadcastRealtimeStatus: (status: string) => void;
}

/** IPC handler signature: positional args in, promise out. */
export type IpcHandler = (args: unknown[], ctx: IpcCallContext) => Promise<unknown> | unknown;

/**
 * Re-assert `unknown[]` IPC arguments onto a typed function. The ONLY place in
 * the client where the renderer argument list is trusted: the renderer is our
 * own code, and every mutation it triggers is re-validated server-side.
 *
 * The wrapper is async so synchronous throws (e.g. "not connected") surface as
 * rejected promises, matching `ipcRenderer.invoke` semantics.
 */
function bind<const A extends unknown[]>(fn: (...args: A) => unknown): IpcHandler {
  return async (args) => fn(...(args as A));
}

/**
 * Как {@link bind}, но обработчик дополнительно получает контекст вызова
 * (сигнал отмены, требование ebed4980) последним аргументом: им пользуются
 * только отменяемые вызовы выборок.
 */
function bindCancellable<const A extends unknown[]>(
  fn: (...args: [...A, IpcCallContext]) => unknown,
): IpcHandler {
  return async (args, ctx) => fn(...(args as unknown as A), ctx);
}

/** Throws a canonical error when a handler runs before `server.connect`. */
function requireRest(deps: HandlerDeps): RestClient {
  const rest = deps.getRest();
  if (!rest) {
    throw new Error(NOT_CONNECTED_ERROR_TEXT);
  }
  return rest;
}

/** Looks up the realtime status for `networkId` in the pool (Q2). */
function poolStatusFor(
  pool: import('../realtime/tab-rt-pool.js').TabRealtimePool,
  networkId: string,
): import('../net/ws-client.js').RealtimeStatus {
  return pool.getStatus(networkId);
}

/** Maps a `TabRow` to its public `TabDto`. */
function rowToTabDto(row: import('../db/local-db.js').TabRow): import('./contract.js').TabDto {
  return {
    tab_id: row.tab_id,
    slot_idx: row.slot_idx,
    network_id: row.network_id,
    focus_id: row.focus_id,
    view_mode: row.view_mode,
    structures_state: row.structures_state,
    chronicle_state: row.chronicle_state,
    activity_state: row.activity_state,
    layer_id: row.layer_id,
    last_active_at: row.last_active_at,
  };
}

/**
 * Build the `method -> handler` map exposed over the `etn:invoke` channel.
 * Method names mirror the `window.etn` domain structure, e.g. `thoughts.get`.
 */
export function createHandlers(deps: HandlerDeps): Map<string, IpcHandler> {
  const handlers = new Map<string, IpcHandler>();

  // --- server ---------------------------------------------------------------
  handlers.set(
    'server.listProfiles',
    bind(() => {
      return deps.localDb.listProfiles().map((p) => ({
        id: p.id,
        label: p.label,
        baseUrl: p.base_url,
        userId: p.user_id,
        isActive: p.is_active === 1,
      }));
    }),
  );
  handlers.set(
    'server.connect',
    bind((profileId: string) => deps.connectProfile(profileId)),
  );
  handlers.set(
    'server.addProfile',
    bind((input: { label: string; baseUrl: string; apiKey: string }) => deps.addProfile(input)),
  );
  handlers.set(
    'server.disconnect',
    bind(() => {
      deps.disconnect();
    }),
  );
  handlers.set(
    'server.removeProfile',
    bind((profileId: string) => deps.removeProfile(profileId)),
  );
  handlers.set(
    'server.getStatus',
    bind(() => {
      if (!deps.getProfile()) return 'disconnected';
      const pool = deps.getRealtimePool();
      const networkId = deps.getCurrentNetworkId();
      if (pool === null || networkId === null) return 'idle';
      // The pool forwards every client's status; we surface the active
      // network's status for legacy callers.
      return poolStatusFor(pool, networkId);
    }),
  );
  // Вердикт проверки совместимости (сущность 89aad200, задача 12fd5b0e):
  // renderer читает его при старте и слушает `compatibility:status`.
  handlers.set(
    'server.getCompatibility',
    bind(() => deps.getCompatibility()),
  );
  // Предзаполнение нового подключения от установщика (ошибка 0f8dd0f3, п.6):
  // «Запустить клиент» передал имя и адрес локального сервера флагами
  // `--connect-name/--connect-url`. Renderer заполняет ими форму.
  handlers.set(
    'server.connectPrefill',
    bind(() => deps.getConnectPrefill()),
  );

  // Per-network status snapshot (defect de34b35b): the renderer pulls it once
  // at boot so switching tabs shows the right indicator immediately.
  handlers.set(
    'realtime.getStatuses',
    bind(() => deps.getRealtimePool()?.statusSnapshot() ?? []),
  );

  // Состояние обслуживания сервера (задача 479e37ed): рендерер забирает его
  // при старте/подключении — не дожидаясь первого кадра или статуса.
  handlers.set(
    'realtime.getMaintenance',
    bind(() => deps.getServerMaintenance()),
  );

  // --- networks -------------------------------------------------------------
  handlers.set(
    'networks.list',
    bind(() => requireRest(deps).listNetworks()),
  );
  handlers.set(
    'networks.open',
    bind((networkId: string) => deps.openNetwork(networkId)),
  );
  handlers.set(
    'networks.create',
    bind((displayName: string, description?: string) =>
      requireRest(deps).createNetwork({ display_name: displayName, description }),
    ),
  );
  handlers.set(
    'networks.update',
    bind((id: string, fields: { display_name?: string; description?: string }) =>
      requireRest(deps).updateNetwork(id, fields),
    ),
  );
  handlers.set(
    'networks.listMembers',
    bind((id: string) => requireRest(deps).listMembers(id)),
  );
  handlers.set(
    'networks.addMember',
    bind((id: string, userId: string) => requireRest(deps).addMember(id, { user_id: userId })),
  );
  handlers.set(
    'networks.removeMember',
    bind((id: string, userId: string) => requireRest(deps).removeMember(id, userId)),
  );
  handlers.set(
    'networks.transferOwnership',
    bind((id: string, userId: string) =>
      requireRest(deps).updateMember(id, userId, { role: 'owner' }),
    ),
  );
  handlers.set(
    'networks.getPreferences',
    bind((id: string) => requireRest(deps).getPreferences(id)),
  );
  handlers.set(
    'networks.setPreference',
    bind((id: string, key: string, value: unknown) =>
      requireRest(deps).setPreference(id, key, value as never),
    ),
  );
  handlers.set(
    'networks.deletePreference',
    bind((id: string, key: string) => requireRest(deps).deletePreference(id, key)),
  );
  handlers.set(
    'networks.statistics',
    bind((id: string) => requireRest(deps).networkStatistics(id)),
  );
  handlers.set(
    'networks.timelapseHistory',
    bind((id: string, layerId?: string) => requireRest(deps).timelapseHistory(id, layerId)),
  );
  handlers.set(
    'networks.timelapseDiary',
    bind((id: string, layerId?: string) => requireRest(deps).timelapseDiary(id, layerId)),
  );

  // --- tabs (Q2, 07-client-electron.md §3.6) --------------------------------
  handlers.set(
    'tabs.list',
    bind(() => {
      const profile = deps.getProfile();
      if (!profile) return [];
      return deps.localDb.listTabs(profile.id).map(rowToTabDto);
    }),
  );
  handlers.set(
    'tabs.open',
    bind((networkId: string) => {
      const profile = deps.getProfile();
      if (!profile) throw new Error(NOT_CONNECTED_ERROR_TEXT);
      // Bugfix Q-bug3: always create a new tab. Duplicates of the same
      // network are explicitly allowed (per the original Q decision); if the
      // user picks an already-open network from the picker we still want a
      // fresh tab with its own snapshot.
      const tabs = deps.localDb.listTabs(profile.id);
      const slotIdx = tabs.length;
      const tabId = randomUUID();
      deps.localDb.upsertTab(profile.id, {
        tab_id: tabId,
        slot_idx: slotIdx,
        network_id: networkId,
      });
      deps.getRealtimePool()?.acquire(networkId);
      const created = deps.localDb.getTab(profile.id, tabId);
      if (created === null) {
        throw new Error(`Tab not found immediately after upsert: ${tabId}`); // i18n: technical — диагностика программиста (вкладка только что записана в локальную БД)
      }
      return rowToTabDto(created);
    }),
  );
  handlers.set(
    'tabs.activate',
    bind((tabId: string) => {
      const profile = deps.getProfile();
      if (!profile) return null;
      const row = deps.localDb.getTab(profile.id, tabId);
      if (row === null) return null;
      deps.localDb.touchTab(profile.id, tabId);
      return rowToTabDto(row);
    }),
  );
  handlers.set(
    'tabs.close',
    bind((tabId: string) => {
      const profile = deps.getProfile();
      if (!profile) return;
      const row = deps.localDb.getTab(profile.id, tabId);
      if (row === null) return;
      deps.localDb.deleteTab(profile.id, tabId);
      // Only release the pool ref when no other tab references the same network.
      const stillOpen = deps.localDb
        .listTabs(profile.id)
        .some((t) => t.network_id === row.network_id);
      if (!stillOpen) deps.getRealtimePool()?.release(row.network_id);
      // Re-pack slot indices so subsequent `reorderTabs` works on a dense list.
      const remaining = deps.localDb.listTabs(profile.id).map((t, idx) => ({ id: t.tab_id, idx }));
      deps.localDb.reorderTabs(
        profile.id,
        remaining.map((r) => r.id),
      );
    }),
  );
  handlers.set(
    'tabs.reorder',
    bind((orderedIds: string[]) => {
      const profile = deps.getProfile();
      if (!profile) return;
      deps.localDb.reorderTabs(profile.id, orderedIds);
    }),
  );
  handlers.set(
    'tabs.updateState',
    bind(
      (
        tabId: string,
        partial: {
          slot_idx?: number;
          focus_id?: string | null;
          // Режим вида — общий тип снимка вкладки: локальный перечень без
          // «Публикаций» расходился с `TabViewMode` (класс ошибки 29894765).
          view_mode?: TabViewMode | null;
          structures_state?: string | null;
          chronicle_state?: string | null;
          activity_state?: string | null;
        },
      ) => {
        const profile = deps.getProfile();
        if (!profile) return;
        deps.localDb.updateTabState(profile.id, tabId, partial);
      },
    ),
  );

  // --- thoughts -------------------------------------------------------------
  handlers.set(
    'thoughts.get',
    bind((networkId: string, id: string, atLayerId?: string) =>
      requireRest(deps).getThought(networkId, id, atLayerId),
    ),
  );
  handlers.set(
    'thoughts.focus',
    bind((networkId: string, id: string) => requireRest(deps).focusThought(networkId, id)),
  );
  handlers.set(
    'thoughts.create',
    bind((networkId: string, input: Parameters<RestClient['createThought']>[1]) =>
      requireRest(deps).createThought(networkId, input),
    ),
  );
  handlers.set(
    'thoughts.update',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateThought']>[2],
        expectedVersion: number,
      ) => requireRest(deps).updateThought(networkId, id, input, expectedVersion),
    ),
  );
  handlers.set(
    'thoughts.remove',
    bind((networkId: string, id: string, expectedVersion: number) =>
      requireRest(deps).deleteThought(networkId, id, expectedVersion),
    ),
  );
  handlers.set(
    'thoughts.neighbors',
    bind(
      (
        networkId: string,
        id: string,
        dir: FocusDir,
        limit?: number,
        offset?: number,
        linkFilter?: LinkTypeFilterInput,
      ) => requireRest(deps).getNeighbors(networkId, id, { dir, limit, offset, linkFilter }),
    ),
  );
  handlers.set(
    'thoughts.neighborsPage',
    bind(
      (
        networkId: string,
        id: string,
        dir: FocusDir,
        limit: number,
        offset: number,
        sort?: import('@etn/shared').SortKind,
        order?: import('@etn/shared').SortOrder,
        linkFilter?: LinkTypeFilterInput,
        showInactive?: boolean,
        showTrash?: boolean,
      ) =>
        requireRest(deps).getNeighborsPage(networkId, id, {
          dir,
          limit,
          offset,
          sort,
          order,
          linkFilter,
          show_inactive: showInactive,
          show_trash: showTrash,
        }),
    ),
  );
  handlers.set(
    'thoughts.batch',
    bind((networkId: string, input: Parameters<RestClient['batchThoughts']>[1]) => {
      // Idempotency: a fresh Client-Request-Id per user action; the server
      // caches the response for retries of the same logical call — the bulk
      // filter commands (L22) can be large, an HTTP retry must not re-run them.
      return requireRest(deps).batchThoughts(networkId, input, {
        clientRequestId: randomUUID(),
      });
    }),
  );
  handlers.set(
    'thoughts.copyBatch',
    bind((networkId: string, input: Parameters<RestClient['copyThoughtsBatch']>[1]) =>
      // Idempotency key per paste (workplan L26): two successive pastes of
      // the same clipboard must both land even when the request bodies match.
      requireRest(deps).copyThoughtsBatch(networkId, input, {
        clientRequestId: randomUUID(),
      }),
    ),
  );
  handlers.set(
    'thoughts.resolve',
    bind((networkId: string, ids: string[]) => requireRest(deps).resolveThoughts(networkId, ids)),
  );
  handlers.set(
    'thoughts.search',
    bind((networkId: string, request: Parameters<RestClient['searchThoughts']>[1]) =>
      requireRest(deps).searchThoughts(networkId, request),
    ),
  );
  handlers.set(
    'thoughts.mentions',
    bind((networkId: string, id: string) => requireRest(deps).listMentions(networkId, id)),
  );
  handlers.set(
    'thoughts.backlinks',
    bind((networkId: string, id: string) => requireRest(deps).listBacklinks(networkId, id)),
  );
  handlers.set(
    'thoughts.mentionsScan',
    bind((networkId: string, request: Parameters<RestClient['mentionsScan']>[1]) =>
      requireRest(deps).mentionsScan(networkId, request),
    ),
  );
  handlers.set(
    'thoughts.usage',
    bind((networkId: string, id: string) => requireRest(deps).getThoughtUsage(networkId, id)),
  );
  handlers.set(
    'thoughts.deletionCheck',
    bind((networkId: string, ids: string[]) =>
      requireRest(deps).checkThoughtDeletion(networkId, ids),
    ),
  );
  handlers.set(
    'thoughts.usageClear',
    bind((networkId: string, id: string) => requireRest(deps).clearThoughtUsage(networkId, id)),
  );
  handlers.set(
    'thoughts.findDuplicates',
    bind(
      (
        networkId: string,
        title: string,
        synonyms?: string[],
        typeIds?: string[],
        mode?: 'dedupe' | 'search',
      ) => requireRest(deps).findDuplicates(networkId, title, synonyms ?? [], typeIds ?? [], mode),
    ),
  );
  // Задача eb1a3f43: кросс-сетевая проверка дублей — для диалога выбора мысли
  // при включённом переключателе «по всем сетям» (требование 79755f76).
  handlers.set(
    'thoughts.findDuplicatesAcrossNetworks',
    bind(
      (
        networkId: string,
        networkIds: string[],
        title: string,
        synonyms?: string[],
        typeIds?: string[],
        mode?: 'dedupe' | 'search',
      ) =>
        requireRest(deps).findDuplicatesAcrossNetworks(
          networkId,
          networkIds,
          title,
          synonyms ?? [],
          typeIds ?? [],
          mode,
        ),
    ),
  );
  handlers.set(
    'thoughts.searchAcrossNetworks',
    bind(
      (
        networkId: string,
        networkIds: string[],
        request: Parameters<RestClient['searchThoughtsAcrossNetworks']>[2],
      ) => requireRest(deps).searchThoughtsAcrossNetworks(networkId, networkIds, request),
    ),
  );
  handlers.set(
    'thoughts.queryStructureAcrossNetworks',
    bind(
      (
        networkId: string,
        networkIds: string[],
        request: Parameters<RestClient['queryStructureThoughtsAcrossNetworks']>[2],
      ) => requireRest(deps).queryStructureThoughtsAcrossNetworks(networkId, networkIds, request),
    ),
  );
  handlers.set(
    'thoughts.setFocusPreferences',
    bind(
      (
        networkId: string,
        focusId: string,
        input: Parameters<RestClient['setFocusPreferences']>[2],
      ) => requireRest(deps).setFocusPreferences(networkId, focusId, input),
    ),
  );
  handlers.set(
    'thoughts.setFocusOrder',
    bind((networkId: string, focusId: string, input: Parameters<RestClient['setFocusOrder']>[2]) =>
      requireRest(deps).setFocusOrder(networkId, focusId, input),
    ),
  );

  // --- structures & saved filters (L15) --------------------------------------
  handlers.set(
    'structures.query',
    bindCancellable(
      (
        networkId: string,
        request: Parameters<RestClient['queryStructureThoughts']>[1],
        ctx: IpcCallContext,
      ) => requireRest(deps).queryStructureThoughts(networkId, request, { signal: ctx.signal }),
    ),
  );
  handlers.set(
    'structures.queryIds',
    bindCancellable(
      (
        networkId: string,
        request: Parameters<RestClient['queryStructureThoughtIds']>[1],
        ctx: IpcCallContext,
      ) => requireRest(deps).queryStructureThoughtIds(networkId, request, { signal: ctx.signal }),
    ),
  );
  handlers.set(
    'structures.hierarchy',
    bind((networkId: string, thoughtId: string, query: Parameters<RestClient['getHierarchy']>[2]) =>
      requireRest(deps).getHierarchy(networkId, thoughtId, query),
    ),
  );
  handlers.set(
    'structures.edges',
    bind(
      (
        networkId: string,
        ids: string[],
        showInactive: boolean,
        linkFilter: Parameters<RestClient['postStructureEdges']>[3],
      ) => requireRest(deps).postStructureEdges(networkId, ids, showInactive, linkFilter),
    ),
  );
  handlers.set(
    'savedFilters.list',
    bind((networkId: string) => requireRest(deps).listSavedFilters(networkId)),
  );
  handlers.set(
    'savedFilters.create',
    bind((networkId: string, input: Parameters<RestClient['createSavedFilter']>[1]) => {
      // Idempotency: a fresh Client-Request-Id per user action; the server
      // caches the response for retries of the same logical call.
      return requireRest(deps).createSavedFilter(networkId, input, {
        clientRequestId: randomUUID(),
      });
    }),
  );
  handlers.set(
    'savedFilters.update',
    bind(
      (
        networkId: string,
        filterId: string,
        input: Parameters<RestClient['updateSavedFilter']>[2],
      ) =>
        requireRest(deps).updateSavedFilter(networkId, filterId, input, {
          clientRequestId: randomUUID(),
        }),
    ),
  );
  handlers.set(
    'savedFilters.remove',
    bind((networkId: string, filterId: string) =>
      requireRest(deps).deleteSavedFilter(networkId, filterId, {
        clientRequestId: randomUUID(),
      }),
    ),
  );

  // --- chronicle view & its saved filters (L20) -----------------------------
  handlers.set(
    'chronicle.query',
    bind((networkId: string, request: Parameters<RestClient['queryChronicle']>[1]) =>
      requireRest(deps).queryChronicle(networkId, request),
    ),
  );
  handlers.set(
    'chronicle.dayLinks',
    bind((networkId: string, query: Parameters<RestClient['listDayLinks']>[1]) =>
      requireRest(deps).listDayLinks(networkId, query),
    ),
  );
  handlers.set(
    'chronicle.calendarMarkers',
    bind((networkId: string, query: Parameters<RestClient['listCalendarMarkers']>[1]) =>
      requireRest(deps).listCalendarMarkers(networkId, query),
    ),
  );
  handlers.set(
    'chronicleFilters.list',
    bind((networkId: string) => requireRest(deps).listChronicleFilters(networkId)),
  );
  handlers.set(
    'chronicleFilters.create',
    bind((networkId: string, input: Parameters<RestClient['createChronicleFilter']>[1]) =>
      requireRest(deps).createChronicleFilter(networkId, input, {
        clientRequestId: randomUUID(),
      }),
    ),
  );
  handlers.set(
    'chronicleFilters.update',
    bind(
      (
        networkId: string,
        filterId: string,
        input: Parameters<RestClient['updateChronicleFilter']>[2],
      ) =>
        requireRest(deps).updateChronicleFilter(networkId, filterId, input, {
          clientRequestId: randomUUID(),
        }),
    ),
  );
  handlers.set(
    'chronicleFilters.remove',
    bind((networkId: string, filterId: string) =>
      requireRest(deps).deleteChronicleFilter(networkId, filterId, {
        clientRequestId: randomUUID(),
      }),
    ),
  );

  // --- «События»: личные сохранённые отборы (0.13.3, задача c0c7b834) ------
  handlers.set(
    'activityFilters.list',
    bind((networkId: string) => requireRest(deps).listActivityFilters(networkId)),
  );
  handlers.set(
    'activityFilters.create',
    bind((networkId: string, input: Parameters<RestClient['createActivityFilter']>[1]) =>
      requireRest(deps).createActivityFilter(networkId, input, {
        clientRequestId: randomUUID(),
      }),
    ),
  );
  handlers.set(
    'activityFilters.update',
    bind(
      (
        networkId: string,
        filterId: string,
        input: Parameters<RestClient['updateActivityFilter']>[2],
      ) =>
        requireRest(deps).updateActivityFilter(networkId, filterId, input, {
          clientRequestId: randomUUID(),
        }),
    ),
  );
  handlers.set(
    'activityFilters.remove',
    bind((networkId: string, filterId: string) =>
      requireRest(deps).deleteActivityFilter(networkId, filterId, {
        clientRequestId: randomUUID(),
      }),
    ),
  );

  // --- «Таймлапс»: личные именованные отборы мыслей (0.18.1, 9a50e758) -----
  handlers.set(
    'timelapseFilters.list',
    bind((networkId: string) => requireRest(deps).listTimelapseFilters(networkId)),
  );
  handlers.set(
    'timelapseFilters.create',
    bind((networkId: string, input: Parameters<RestClient['createTimelapseFilter']>[1]) =>
      requireRest(deps).createTimelapseFilter(networkId, input, {
        clientRequestId: randomUUID(),
      }),
    ),
  );
  handlers.set(
    'timelapseFilters.update',
    bind(
      (
        networkId: string,
        filterId: string,
        input: Parameters<RestClient['updateTimelapseFilter']>[2],
      ) =>
        requireRest(deps).updateTimelapseFilter(networkId, filterId, input, {
          clientRequestId: randomUUID(),
        }),
    ),
  );
  handlers.set(
    'timelapseFilters.remove',
    bind((networkId: string, filterId: string) =>
      requireRest(deps).deleteTimelapseFilter(networkId, filterId, {
        clientRequestId: randomUUID(),
      }),
    ),
  );

  // --- pinned thoughts (L18) ------------------------------------------------
  handlers.set(
    'pins.list',
    bind((networkId: string) => requireRest(deps).listPinnedThoughts(networkId)),
  );
  handlers.set(
    'pins.set',
    bind((networkId: string, orderedIds: string[]) =>
      requireRest(deps).setPinnedThoughts(networkId, orderedIds, {
        clientRequestId: randomUUID(),
      }),
    ),
  );

  // --- links ----------------------------------------------------------------
  handlers.set(
    'links.get',
    bind((networkId: string, id: string, atLayerId?: string) =>
      requireRest(deps).getLink(networkId, id, atLayerId),
    ),
  );
  // `links.create` / `links.remove` сняты 0.8.1 (требование 3ea5c6af,
  // ошибка 6dcd6db7): создание/удаление рёбер — пакетные операции
  // `thoughts.batch` (lib/link-ops.ts) и запись свойств-связей.
  handlers.set(
    'links.update',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateLink']>[2],
        expectedVersion: number,
      ) => requireRest(deps).updateLink(networkId, id, input, expectedVersion),
    ),
  );
  handlers.set(
    'links.listByThought',
    bind(
      (
        networkId: string,
        thoughtId: string,
        showInactive?: boolean,
        showTrash?: boolean,
      ) =>
        requireRest(deps).listLinksByThought(networkId, thoughtId, showInactive, showTrash),
    ),
  );
  handlers.set(
    'links.deletionCheck',
    bind((networkId: string, ids: string[]) => requireRest(deps).checkLinkDeletion(networkId, ids)),
  );

  // --- trash (S13, 03-server-api.md §14b) -----------------------------------
  handlers.set(
    'trash.list',
    bind((networkId: string) => requireRest(deps).listTrash(networkId)),
  );
  handlers.set(
    'trash.purge',
    bind((networkId: string, ids?: string[]) => requireRest(deps).purgeTrash(networkId, ids)),
  );

  // --- activity log (задачи f2eca5a4, 6bcccd2b; docs/03-server-api.md §13d) -
  handlers.set(
    'activity.list',
    bind((networkId: string, filters?: Parameters<RestClient['listActivity']>[1]) =>
      requireRest(deps).listActivity(networkId, filters),
    ),
  );
  handlers.set(
    'activity.rollup',
    bind((networkId: string, untilMs: number) =>
      requireRest(deps).rollupActivity(networkId, untilMs, { clientRequestId: randomUUID() }),
    ),
  );
  handlers.set(
    'activity.truncate',
    bind((networkId: string, untilMs: number) =>
      requireRest(deps).truncateActivity(networkId, untilMs, { clientRequestId: randomUUID() }),
    ),
  );

  // --- publications & shelves (0.11.1, задача a3cfc018; маршруты c59ce742) -
  handlers.set(
    'publications.list',
    bind((networkId: string, query?: Parameters<RestClient['listPublications']>[1]) =>
      requireRest(deps).listPublications(networkId, query),
    ),
  );
  handlers.set(
    'publications.create',
    bind((networkId: string, input: Parameters<RestClient['createPublication']>[1]) =>
      requireRest(deps).createPublication(networkId, input),
    ),
  );
  handlers.set(
    'publications.get',
    bind((networkId: string, id: string) => requireRest(deps).getPublication(networkId, id)),
  );
  handlers.set(
    'publications.deletionCheck',
    bind((networkId: string, id: string) =>
      requireRest(deps).checkPublicationDeletion(networkId, id),
    ),
  );
  handlers.set(
    'publications.update',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updatePublication']>[2],
        expectedVersion?: number,
      ) =>
        requireRest(deps).updatePublication(
          networkId,
          id,
          input,
          expectedVersion === undefined ? undefined : { expectedVersion },
        ),
    ),
  );
  handlers.set(
    'publications.trash',
    bind((networkId: string, id: string) => requireRest(deps).trashPublication(networkId, id)),
  );
  handlers.set(
    'publications.restore',
    bind((networkId: string, id: string) => requireRest(deps).restorePublication(networkId, id)),
  );
  handlers.set(
    'publications.purge',
    bind((networkId: string, id: string) => requireRest(deps).purgePublication(networkId, id)),
  );
  handlers.set(
    'publications.rebuild',
    bind((networkId: string, id: string) => requireRest(deps).rebuildPublication(networkId, id)),
  );
  handlers.set(
    'publications.setOrder',
    bind((networkId: string, id: string, items: Parameters<RestClient['setPublicationOrder']>[2]) =>
      requireRest(deps).setPublicationOrder(networkId, id, items),
    ),
  );
  handlers.set(
    'publications.addExclusion',
    bind((networkId: string, id: string, thoughtId: string) =>
      requireRest(deps).addPublicationExclusion(networkId, id, thoughtId),
    ),
  );
  handlers.set(
    'publications.removeExclusion',
    bind((networkId: string, id: string, thoughtId: string) =>
      requireRest(deps).removePublicationExclusion(networkId, id, thoughtId),
    ),
  );
  handlers.set(
    'publications.assembly',
    bind(
      (
        networkId: string,
        id: string,
        query?: Parameters<RestClient['getPublicationAssembly']>[2],
      ) => requireRest(deps).getPublicationAssembly(networkId, id, query),
    ),
  );
  handlers.set(
    'publications.candidates',
    bind(
      (
        networkId: string,
        id: string,
        query?: Parameters<RestClient['listPublicationCandidates']>[2],
      ) => requireRest(deps).listPublicationCandidates(networkId, id, query),
    ),
  );
  handlers.set(
    'publications.acceptCandidate',
    bind((networkId: string, id: string, thoughtId: string) =>
      requireRest(deps).acceptPublicationCandidate(networkId, id, thoughtId),
    ),
  );
  handlers.set(
    'publications.usage',
    bind(
      (
        networkId: string,
        thoughtId: string,
        query?: Parameters<RestClient['listPublicationUsage']>[2],
      ) => requireRest(deps).listPublicationUsage(networkId, thoughtId, query),
    ),
  );
  handlers.set(
    'publications.export',
    bind((networkId: string, id: string, request: Parameters<RestClient['exportPublication']>[2]) =>
      requireRest(deps).exportPublication(networkId, id, request),
    ),
  );
  /**
   * Экспорт публикации в PDF (0.11.2, задача 178f4921): печатный HTML с сервера
   * → скрытое окно Electron → `printToPDF` → диалог сохранения. Сервер PDF не
   * формирует; формат «pdf» перехватывает клиент (ADR клиентской печати).
   */
  handlers.set(
    'publications.exportPdf',
    bind(async (networkId: string, id: string, labels: DialogLabels): Promise<ExportPdfResult> => {
      // Серверный отказ (`EtnError` с code/details) пробрасывается целым:
      // текст собирает рендерер по словарю (ошибка e0c0ef0c).
      const { html, slug } = await requireRest(deps).getPublicationPrintHtml(networkId, id);

      let pdf: Buffer;
      try {
        const { BrowserWindow } = await import('electron');
        pdf = await printHtmlToPdf(html, {
          createWindow: (): PdfPrintWindow => {
            // Скрытое окно: не показывается и не перехватывает фокус.
            const win = new BrowserWindow({
              show: false,
              webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false },
            });
            return {
              loadURL: (url) => win.loadURL(url),
              webContents: {
                printToPDF: (options) => win.webContents.printToPDF(options),
                executeJavaScript: (code, userGesture) =>
                  win.webContents.executeJavaScript(code, userGesture),
              },
              destroy: () => win.destroy(),
            };
          },
          writeTempHtml: (content): string => {
            const filePath = path.join(os.tmpdir(), `etn-pub-print-${randomUUID()}.html`);
            writeFileSync(filePath, content, 'utf8');
            return filePath;
          },
          removeFile: (filePath): void => {
            try {
              unlinkSync(filePath);
            } catch {
              // уже удалён — не ошибка
            }
          },
        });
      } catch (err) {
        logLocalFailure('publications.exportPdf: print failed', err);
        return { status: 'error', code: 'print_failed' };
      }

      const { dialog, BrowserWindow } = await import('electron');
      const defaultName = `${slug !== '' ? slug : 'publication'}.pdf`;
      const win = BrowserWindow.getFocusedWindow();
      const opts = {
        title: labels.title,
        defaultPath: defaultName,
        ...(labels.filterName === undefined
          ? {}
          : { filters: [{ name: labels.filterName, extensions: ['pdf'] }] }),
      };
      const save = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts);
      if (save.canceled || save.filePath === undefined || save.filePath === '') {
        return { status: 'cancelled' };
      }
      try {
        writeFileSync(save.filePath, pdf);
      } catch (err) {
        logLocalFailure('publications.exportPdf: write failed', err);
        return { status: 'error', code: 'write_failed' };
      }
      return { status: 'saved', saved_path: save.filePath };
    }),
  );
  handlers.set(
    'publications.listShelves',
    bind((networkId: string) => requireRest(deps).listShelves(networkId)),
  );
  handlers.set(
    'publications.createShelf',
    bind((networkId: string, input: Parameters<RestClient['createShelf']>[1]) =>
      requireRest(deps).createShelf(networkId, input),
    ),
  );
  handlers.set(
    'publications.updateShelf',
    bind((networkId: string, id: string, input: Parameters<RestClient['updateShelf']>[2]) =>
      requireRest(deps).updateShelf(networkId, id, input),
    ),
  );
  handlers.set(
    'publications.trashShelf',
    bind((networkId: string, id: string) => requireRest(deps).trashShelf(networkId, id)),
  );
  handlers.set(
    'publications.restoreShelf',
    bind((networkId: string, id: string) => requireRest(deps).restoreShelf(networkId, id)),
  );
  handlers.set(
    'publications.purgeShelf',
    bind((networkId: string, id: string) => requireRest(deps).purgeShelf(networkId, id)),
  );
  handlers.set(
    'publications.shelfDeletionCheck',
    bind((networkId: string, id: string) => requireRest(deps).checkShelfDeletion(networkId, id)),
  );
  handlers.set(
    'publications.addShelfItem',
    bind((networkId: string, shelfId: string, publicationId: string, position?: number) =>
      requireRest(deps).addShelfItem(networkId, shelfId, publicationId, position),
    ),
  );
  handlers.set(
    'publications.removeShelfItem',
    bind((networkId: string, shelfId: string, publicationId: string) =>
      requireRest(deps).removeShelfItem(networkId, shelfId, publicationId),
    ),
  );

  // --- layers (S11, 13-layers.md §10.3; 03-server-api.md §5a) --------------
  handlers.set(
    'layers.list',
    bind((networkId: string) => requireRest(deps).listLayers(networkId)),
  );
  handlers.set(
    'layers.create',
    bind(
      (
        networkId: string,
        input: {
          title: string;
          parent_id?: string;
          comment?: string | null;
          git_branch?: string | null;
          colors?: import('@etn/shared').LayerColors | null;
        },
      ) => requireRest(deps).createLayer(networkId, input),
    ),
  );
  handlers.set(
    'layers.update',
    bind(
      (
        networkId: string,
        layerId: string,
        changes: {
          title?: string;
          comment?: string | null;
          colors?: import('@etn/shared').LayerColors | null;
        },
        expectedVersion?: number,
      ) =>
        requireRest(deps).updateLayer(networkId, layerId, changes, {
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        }),
    ),
  );
  handlers.set(
    'layers.remove',
    bind((networkId: string, layerId: string, cascade?: number) =>
      requireRest(deps).deleteLayer(networkId, layerId, cascade),
    ),
  );
  handlers.set(
    'layers.select',
    bind((networkId: string, layerId: string) => requireRest(deps).selectLayer(networkId, layerId)),
  );
  handlers.set(
    'layers.merge',
    bind((networkId: string, layerId: string, tables?: Record<string, string[]>) =>
      requireRest(deps).mergeLayer(networkId, layerId, tables),
    ),
  );
  handlers.set(
    'layers.mergeThought',
    bind((networkId: string, layerId: string, thoughtId: string, mode: 'overwrite' | 'combine') =>
      requireRest(deps).mergeLayerThought(networkId, layerId, thoughtId, mode),
    ),
  );
  handlers.set(
    'layers.discardThought',
    bind((networkId: string, layerId: string, thoughtId: string) =>
      requireRest(deps).discardLayerThought(networkId, layerId, thoughtId),
    ),
  );
  handlers.set(
    'layers.diff',
    bind((networkId: string, layerId: string) =>
      requireRest(deps).getLayerDiff(networkId, layerId),
    ),
  );
  handlers.set(
    'layers.diffPage',
    bind(
      (networkId: string, layerId: string, options?: { limit?: number; cursor?: string | null }) =>
        requireRest(deps).getLayerDiffPage(networkId, layerId, options ?? {}),
    ),
  );
  handlers.set(
    'layers.thoughtDiff',
    bind((networkId: string, layerId: string, thoughtId: string) =>
      requireRest(deps).getLayerThoughtDiff(networkId, layerId, thoughtId),
    ),
  );
  handlers.set(
    'layers.conflicts',
    bind((networkId: string, layerId: string) =>
      requireRest(deps).getLayerPendingConflicts(networkId, layerId),
    ),
  );

  // --- types ----------------------------------------------------------------
  handlers.set(
    'types.listThoughtTypes',
    bind((networkId: string) => requireRest(deps).listThoughtTypes(networkId)),
  );
  handlers.set(
    'types.getThoughtTypeCounts',
    bind((networkId: string) => requireRest(deps).getThoughtTypeCounts(networkId)),
  );
  handlers.set(
    'types.getThoughtType',
    bind((networkId: string, id: string) => requireRest(deps).getThoughtType(networkId, id)),
  );
  handlers.set(
    'types.createThoughtType',
    bind((networkId: string, input: Parameters<RestClient['createThoughtType']>[1]) =>
      requireRest(deps).createThoughtType(networkId, input),
    ),
  );
  handlers.set(
    'types.updateThoughtType',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateThoughtType']>[2],
        expectedVersion: number,
      ) => requireRest(deps).updateThoughtType(networkId, id, input, expectedVersion),
    ),
  );
  handlers.set(
    'types.removeThoughtType',
    bind((networkId: string, id: string, expectedVersion: number, force?: boolean) =>
      requireRest(deps).deleteThoughtType(
        networkId,
        id,
        expectedVersion,
        force ? { force } : undefined,
      ),
    ),
  );
  handlers.set(
    'types.listLinkTypes',
    bind((networkId: string) => requireRest(deps).listLinkTypes(networkId)),
  );
  handlers.set(
    'types.getLinkTypeCounts',
    bind((networkId: string) => requireRest(deps).getLinkTypeCounts(networkId)),
  );
  handlers.set(
    'types.getLinkType',
    bind((networkId: string, id: string) => requireRest(deps).getLinkType(networkId, id)),
  );
  handlers.set(
    'types.updateLinkType',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateLinkType']>[2],
        expectedVersion: number,
      ) => requireRest(deps).updateLinkType(networkId, id, input, expectedVersion),
    ),
  );
  handlers.set(
    'types.listTypeProperties',
    bind((networkId: string, ownerType: TypeOwnerType, typeId: string) =>
      requireRest(deps).listTypeProperties(networkId, ownerType, typeId),
    ),
  );
  handlers.set(
    'types.createTypeProperty',
    bind(
      (
        networkId: string,
        ownerType: TypeOwnerType,
        typeId: string,
        input: Parameters<RestClient['createTypeProperty']>[3],
      ) => requireRest(deps).createTypeProperty(networkId, ownerType, typeId, input),
    ),
  );
  handlers.set(
    'types.updateTypeProperty',
    bind(
      (
        networkId: string,
        ownerType: TypeOwnerType,
        typeId: string,
        propertyId: string,
        input: Parameters<RestClient['updateTypeProperty']>[4],
      ) => requireRest(deps).updateTypeProperty(networkId, ownerType, typeId, propertyId, input),
    ),
  );
  handlers.set(
    'types.removeTypeProperty',
    bind((networkId: string, ownerType: TypeOwnerType, typeId: string, propertyId: string) =>
      requireRest(deps).deleteTypeProperty(networkId, ownerType, typeId, propertyId),
    ),
  );
  handlers.set(
    'types.reorderTypeProperties',
    bind((networkId: string, ownerType: TypeOwnerType, typeId: string, orderedIds: string[]) =>
      requireRest(deps).reorderTypeProperties(networkId, ownerType, typeId, orderedIds),
    ),
  );
  handlers.set(
    'types.setPropertyDefaultOverride',
    bind(
      (
        networkId: string,
        ownerType: TypeOwnerType,
        typeId: string,
        propertyId: string,
        value: string | number | boolean | null,
      ) =>
        requireRest(deps).setTypePropertyDefaultOverride(
          networkId,
          ownerType,
          typeId,
          propertyId,
          value,
        ),
    ),
  );
  handlers.set(
    'types.setPropertyDescriptionOverride',
    bind(
      (
        networkId: string,
        ownerType: TypeOwnerType,
        typeId: string,
        propertyId: string,
        description: string | null,
      ) =>
        requireRest(deps).setTypePropertyDescriptionOverride(
          networkId,
          ownerType,
          typeId,
          propertyId,
          description,
        ),
    ),
  );

  // --- thought-type views (отборы типов мыслей, 0.7.3, task c1fa71d4) ----
  handlers.set(
    'thoughtTypeViews.list',
    bind((networkId: string, thoughtTypeId: string, opts?: { includeEffective?: boolean }) =>
      requireRest(deps).listThoughtTypeViews(networkId, thoughtTypeId, opts),
    ),
  );
  handlers.set(
    'thoughtTypeViews.create',
    bind((networkId: string, thoughtTypeId: string, input: unknown) =>
      requireRest(deps).createThoughtTypeView(
        networkId,
        thoughtTypeId,
        input as Parameters<RestClient['createThoughtTypeView']>[2],
      ),
    ),
  );
  handlers.set(
    'thoughtTypeViews.update',
    bind(
      (
        networkId: string,
        thoughtTypeId: string,
        viewId: string,
        input: unknown,
        expectedVersion: number,
      ) =>
        requireRest(deps).updateThoughtTypeView(
          networkId,
          thoughtTypeId,
          viewId,
          input as Parameters<RestClient['updateThoughtTypeView']>[3],
          expectedVersion,
        ),
    ),
  );
  handlers.set(
    'thoughtTypeViews.remove',
    bind((networkId: string, thoughtTypeId: string, viewId: string, expectedVersion: number) =>
      requireRest(deps).deleteThoughtTypeView(networkId, thoughtTypeId, viewId, expectedVersion),
    ),
  );
  handlers.set(
    'thoughtTypeViews.run',
    // Отменяемый прогон (ошибка 6d78ccab): `AbortSignal` контекста вызова
    // доезжает до fetch, поэтому устаревший прогон отпускает соединение, а
    // его ответ не публикуется в нижней зоне.
    bindCancellable(
      (
        networkId: string,
        thoughtId: string,
        viewName: string,
        opts:
          | {
              sort?: import('@etn/shared').StructureSort;
              order?: import('@etn/shared').SortOrder;
              limit?: number;
              offset?: number;
            }
          | undefined,
        ctx: IpcCallContext,
      ) =>
        requireRest(deps).runThoughtTypeView(networkId, thoughtId, viewName, {
          ...(opts ?? {}),
          requestOptions: { signal: ctx.signal },
        }),
    ),
  );
  handlers.set(
    'thoughtTypeViews.moveToThought',
    bind((networkId: string, thoughtTypeId: string, viewId: string, targetThoughtId: string) =>
      requireRest(deps).moveThoughtTypeViewToThought(
        networkId,
        thoughtTypeId,
        viewId,
        targetThoughtId,
      ),
    ),
  );

  // --- thought-custom views (внетиповые отборы мысли, 0.14.1, 5e55b7bb) ---
  handlers.set(
    'thoughtCustomViews.list',
    bind((networkId: string, thoughtId: string, opts?: { includeEffective?: boolean }) =>
      requireRest(deps).listThoughtCustomViews(networkId, thoughtId, opts),
    ),
  );
  handlers.set(
    'thoughtCustomViews.create',
    bind((networkId: string, thoughtId: string, input: unknown) =>
      requireRest(deps).createThoughtCustomView(
        networkId,
        thoughtId,
        input as Parameters<RestClient['createThoughtCustomView']>[2],
      ),
    ),
  );
  handlers.set(
    'thoughtCustomViews.update',
    bind(
      (
        networkId: string,
        thoughtId: string,
        viewId: string,
        input: unknown,
        expectedVersion: number,
      ) =>
        requireRest(deps).updateThoughtCustomView(
          networkId,
          thoughtId,
          viewId,
          input as Parameters<RestClient['updateThoughtCustomView']>[3],
          expectedVersion,
        ),
    ),
  );
  handlers.set(
    'thoughtCustomViews.remove',
    bind((networkId: string, thoughtId: string, viewId: string, expectedVersion: number) =>
      requireRest(deps).deleteThoughtCustomView(networkId, thoughtId, viewId, expectedVersion),
    ),
  );
  handlers.set(
    'thoughtCustomViews.moveToType',
    bind((networkId: string, thoughtId: string, viewId: string) =>
      requireRest(deps).moveThoughtCustomViewToType(networkId, thoughtId, viewId),
    ),
  );

  // --- properties -----------------------------------------------------------
  handlers.set(
    'properties.get',
    bind((networkId: string, ownerType: 'thought' | 'link', ownerId: string) => {
      const rest = requireRest(deps);
      return ownerType === 'thought'
        ? rest.listThoughtProperties(networkId, ownerId)
        : rest.listLinkProperties(networkId, ownerId);
    }),
  );
  handlers.set(
    'properties.set',
    bind(
      (
        networkId: string,
        ownerType: 'thought' | 'link',
        ownerId: string,
        key: string,
        value: unknown,
        side?: 'source' | 'target' | null,
        editDate?: string | null,
      ) => {
        const rest = requireRest(deps);
        return ownerType === 'thought'
          ? rest.setThoughtProperty(networkId, ownerId, key, value as never, side, undefined, editDate)
          : rest.setLinkProperty(networkId, ownerId, key, value as never, side, undefined, editDate);
      },
    ),
  );
  handlers.set(
    'properties.remove',
    bind(
      (
        networkId: string,
        ownerType: 'thought' | 'link',
        ownerId: string,
        key: string,
        side?: 'source' | 'target' | null,
        editDate?: string | null,
      ) => {
        const rest = requireRest(deps);
        return ownerType === 'thought'
          ? rest.deleteThoughtProperty(networkId, ownerId, key, side, undefined, editDate)
          : rest.deleteLinkProperty(networkId, ownerId, key, side, undefined, editDate);
      },
    ),
  );
  // Полный набор пер-мысленного порядка внетиповых свойств (0.14.1,
  // контракт 27ed2b39): запись одной транзакцией, сервер эмитит
  // `thought.properties.reordered`.
  handlers.set(
    'properties.reorder',
    bind(
      (
        networkId: string,
        thoughtId: string,
        items: import('@etn/shared').ThoughtPropertyOrderInput[],
      ) => requireRest(deps).reorderThoughtProperties(networkId, thoughtId, items),
    ),
  );
  // Кросс-сетевой резолв значений `cross_network_ref` (задача 7849008a,
  // REST `POST …/properties/{key}/cross-resolve`). Пока реализован для
  // `thought` (спека операции 737ed900) — клиентский UX и link-вариант
  // добавляются отдельной задачей.
  handlers.set(
    'properties.crossResolve',
    bind((networkId: string, ownerId: string, key: string) =>
      requireRest(deps).crossResolveThoughtProperty(networkId, ownerId, key),
    ),
  );

  // --- property registry (0.6.5) --------------------------------------------
  handlers.set(
    'propertyRegistry.list',
    bind((networkId: string) => requireRest(deps).listNetworkProperties(networkId)),
  );
  handlers.set(
    'propertyRegistry.get',
    bind((networkId: string, id: string) => requireRest(deps).getNetworkProperty(networkId, id)),
  );
  handlers.set(
    'propertyRegistry.create',
    bind((networkId: string, input: Parameters<RestClient['createNetworkProperty']>[1]) =>
      requireRest(deps).createNetworkProperty(networkId, input),
    ),
  );
  handlers.set(
    'propertyRegistry.update',
    bind(
      (networkId: string, id: string, input: Parameters<RestClient['updateNetworkProperty']>[2]) =>
        requireRest(deps).updateNetworkProperty(networkId, id, input),
    ),
  );
  handlers.set(
    'propertyRegistry.remove',
    bind((networkId: string, id: string) => requireRest(deps).deleteNetworkProperty(networkId, id)),
  );
  handlers.set(
    'propertyRegistry.usage',
    bind((networkId: string, id: string) =>
      requireRest(deps).getNetworkPropertyUsage(networkId, id),
    ),
  );

  // --- comments -------------------------------------------------------------
  handlers.set(
    'comments.list',
    bind((networkId: string, ownerType: 'thought' | 'link', ownerId: string) => {
      const rest = requireRest(deps);
      return ownerType === 'thought'
        ? rest.listThoughtComments(networkId, ownerId)
        : rest.listLinkComments(networkId, ownerId);
    }),
  );
  handlers.set(
    'comments.create',
    bind(
      (
        networkId: string,
        ownerType: 'thought' | 'link',
        ownerId: string,
        input: Parameters<RestClient['createThoughtComment']>[2],
      ) => {
        const rest = requireRest(deps);
        return ownerType === 'thought'
          ? rest.createThoughtComment(networkId, ownerId, input)
          : rest.createLinkComment(networkId, ownerId, input);
      },
    ),
  );
  handlers.set(
    'comments.update',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateComment']>[2],
        expectedVersion: number,
      ) => requireRest(deps).updateComment(networkId, id, input, expectedVersion),
    ),
  );
  handlers.set(
    'comments.remove',
    bind(
      (
        networkId: string,
        id: string,
        expectedVersion: number,
        editDate?: string | null,
      ) => requireRest(deps).deleteComment(networkId, id, expectedVersion, editDate),
    ),
  );
  handlers.set(
    'comments.createMulti',
    bind(
      (
        networkId: string,
        targets: Parameters<RestClient['createCommentWithTargets']>[1]['targets'],
        input: Parameters<RestClient['createCommentWithTargets']>[1],
      ) =>
        requireRest(deps).createCommentWithTargets(
          networkId,
          { ...input, targets },
          { clientRequestId: randomUUID() },
        ),
    ),
  );
  handlers.set(
    'comments.get',
    bind((networkId: string, id: string) => requireRest(deps).getComment(networkId, id)),
  );
  handlers.set(
    'comments.addTarget',
    bind(
      (
        networkId: string,
        id: string,
        ownerType: 'thought' | 'link',
        ownerId: string,
        expectedVersion?: number,
      ) =>
        requireRest(deps).addCommentTarget(networkId, id, ownerType, ownerId, expectedVersion, {
          clientRequestId: randomUUID(),
        }),
    ),
  );
  handlers.set(
    'comments.removeTarget',
    bind(
      (
        networkId: string,
        id: string,
        ownerType: 'thought' | 'link',
        ownerId: string,
        expectedVersion?: number,
      ) =>
        requireRest(deps).removeCommentTarget(networkId, id, ownerType, ownerId, expectedVersion, {
          clientRequestId: randomUUID(),
        }),
    ),
  );

  // --- tasks (0.16.1, операции e6d65f51/de4cee18) --------------------------
  handlers.set(
    'tasks.list',
    bind((networkId: string, query: Parameters<RestClient['listTasks']>[1]) =>
      requireRest(deps).listTasks(networkId, query),
    ),
  );
  handlers.set(
    'tasks.patch',
    bind((networkId: string, input: Parameters<RestClient['patchTasks']>[1]) =>
      requireRest(deps).patchTasks(networkId, input, { clientRequestId: randomUUID() }),
    ),
  );

  // --- reminders (0.16.1, операции ae19b1bf/500d1b3d) -----------------------
  handlers.set(
    'reminders.list',
    bind((networkId: string, query: Parameters<RestClient['listReminders']>[1]) =>
      requireRest(deps).listReminders(networkId, query),
    ),
  );
  handlers.set(
    'reminders.create',
    bind((networkId: string, input: Parameters<RestClient['createReminder']>[1]) =>
      requireRest(deps).createReminder(networkId, input, { clientRequestId: randomUUID() }),
    ),
  );
  handlers.set(
    'reminders.update',
    bind((networkId: string, id: string, input: Parameters<RestClient['updateReminder']>[2]) =>
      requireRest(deps).updateReminder(networkId, id, input, { clientRequestId: randomUUID() }),
    ),
  );
  handlers.set(
    'reminders.snooze',
    bind((networkId: string, id: string, until: string, occurrenceAt?: string) =>
      requireRest(deps).snoozeReminder(
        networkId,
        id,
        until,
        { clientRequestId: randomUUID() },
        occurrenceAt,
      ),
    ),
  );
  handlers.set(
    'reminders.dismiss',
    bind((networkId: string, id: string, occurrenceAt?: string) =>
      requireRest(deps).dismissReminder(
        networkId,
        id,
        { clientRequestId: randomUUID() },
        occurrenceAt,
      ),
    ),
  );
  handlers.set(
    'reminders.remove',
    bind((networkId: string, id: string) =>
      requireRest(deps).removeReminder(networkId, id, { clientRequestId: randomUUID() }),
    ),
  );

  // --- attachments ----------------------------------------------------------
  handlers.set(
    'attachments.list',
    bind((networkId: string, ownerType: 'thought' | 'link' | 'publication', ownerId: string) => {
      const rest = requireRest(deps);
      if (ownerType === 'thought') return rest.listThoughtAttachments(networkId, ownerId);
      if (ownerType === 'link') return rest.listLinkAttachments(networkId, ownerId);
      return rest.listPublicationAttachments(networkId, ownerId);
    }),
  );
  handlers.set(
    'attachments.get',
    bind((networkId: string, id: string) => requireRest(deps).getAttachment(networkId, id)),
  );
  handlers.set(
    'attachments.add',
    bind(
      (
        networkId: string,
        ownerType: 'thought' | 'link' | 'publication',
        ownerId: string,
        input: Parameters<RestClient['createThoughtAttachment']>[2],
      ) => {
        const rest = requireRest(deps);
        if (ownerType === 'thought') return rest.createThoughtAttachment(networkId, ownerId, input);
        if (ownerType === 'link') return rest.createLinkAttachment(networkId, ownerId, input);
        return rest.createPublicationAttachment(networkId, ownerId, input);
      },
    ),
  );
  handlers.set(
    'attachments.uploadFile',
    bind(
      (
        networkId: string,
        ownerType: 'thought' | 'link' | 'publication',
        ownerId: string,
        input: Parameters<RestClient['uploadThoughtAttachmentFile']>[2],
      ) => {
        const rest = requireRest(deps);
        if (ownerType === 'thought')
          return rest.uploadThoughtAttachmentFile(networkId, ownerId, input);
        if (ownerType === 'link') return rest.uploadLinkAttachmentFile(networkId, ownerId, input);
        return rest.uploadPublicationAttachmentFile(networkId, ownerId, input);
      },
    ),
  );
  handlers.set(
    'attachments.getUsage',
    bind((networkId: string, id: string) => requireRest(deps).getAttachmentUsage(networkId, id)),
  );
  handlers.set(
    'attachments.update',
    bind((networkId: string, id: string, input: Parameters<RestClient['updateAttachment']>[2]) =>
      requireRest(deps).updateAttachment(networkId, id, input),
    ),
  );
  handlers.set(
    'attachments.getContent',
    bind((networkId: string, id: string) => requireRest(deps).getAttachmentContent(networkId, id)),
  );
  handlers.set(
    'attachments.updateContent',
    bind(
      (
        networkId: string,
        id: string,
        input: Parameters<RestClient['updateAttachmentContent']>[2],
      ) => requireRest(deps).updateAttachmentContent(networkId, id, input),
    ),
  );
  handlers.set(
    'attachments.copy',
    bind(
      (
        networkId: string,
        attachmentId: string,
        input: Parameters<RestClient['copyAttachment']>[2],
      ) => requireRest(deps).copyAttachment(networkId, attachmentId, input),
    ),
  );
  handlers.set(
    'attachments.addOwners',
    bind((networkId: string, id: string, input: Parameters<RestClient['addAttachmentOwners']>[2]) =>
      requireRest(deps).addAttachmentOwners(networkId, id, input),
    ),
  );
  handlers.set(
    'attachments.removeOwner',
    bind(
      (networkId: string, id: string, input: Parameters<RestClient['removeAttachmentOwner']>[2]) =>
        requireRest(deps).removeAttachmentOwner(networkId, id, input),
    ),
  );
  handlers.set(
    'attachments.search',
    bind((networkId: string, query: Parameters<RestClient['searchAttachments']>[1]) =>
      requireRest(deps).searchAttachments(networkId, query),
    ),
  );

  // --- admin -----------------------------------------------------------------
  handlers.set(
    'admin.listUsers',
    bind(() => requireRest(deps).adminListUsers()),
  );
  handlers.set(
    'admin.createUser',
    bind(async (input: { username: string; displayName?: string; isAdmin?: boolean }) => {
      const { user, key } = await requireRest(deps).adminCreateUser({
        username: input.username,
        display_name: input.displayName ?? null,
        is_admin: input.isAdmin ?? false,
      });
      return { user, apiKey: key.key };
    }),
  );
  handlers.set(
    'admin.getUser',
    bind((id: string) => requireRest(deps).adminGetUser(id)),
  );
  handlers.set(
    'admin.updateUser',
    bind(
      (
        id: string,
        fields: { display_name?: string | null; is_admin?: boolean; disabled?: boolean },
        expectedVersion: number,
      ) => requireRest(deps).adminUpdateUser(id, fields, expectedVersion),
    ),
  );
  handlers.set(
    'admin.removeUser',
    bind((id: string, expectedVersion: number) =>
      requireRest(deps).adminDeleteUser(id, expectedVersion),
    ),
  );
  handlers.set(
    'admin.createUserKey',
    bind(async (id: string, label?: string, maxWritesPerMinute?: number | null) => {
      const key = await requireRest(deps).adminCreateUserKey(id, {
        label: label ?? null,
        max_writes_per_minute: maxWritesPerMinute ?? null,
      });
      return { id: key.id, apiKey: key.key };
    }),
  );
  handlers.set(
    'admin.removeUserKey',
    bind((id: string, keyId: string) => requireRest(deps).adminDeleteUserKey(id, keyId)),
  );
  handlers.set(
    'admin.listNetworks',
    bind(() => requireRest(deps).adminListNetworks()),
  );
  handlers.set(
    'admin.removeNetwork',
    bind((id: string) => requireRest(deps).adminDeleteNetwork(id)),
  );
  handlers.set(
    'admin.listAudit',
    bind((filters?: Record<string, unknown>) => requireRest(deps).adminListAudit(filters ?? {})),
  );
  // Язык сервера (ADR daab6ac4, задача f99f0542): нижняя ступень наследования
  // интерфейса; меняет администратор.
  handlers.set(
    'admin.getServerLanguage',
    bind(() => requireRest(deps).getServerLanguage()),
  );
  handlers.set(
    'admin.setServerLanguage',
    bind((language: string) => requireRest(deps).setServerLanguage(language)),
  );

  // --- me ---------------------------------------------------------------------
  handlers.set(
    'me.get',
    bind(() => requireRest(deps).getMe()),
  );
  handlers.set(
    'me.update',
    bind((displayName: string | null) => requireRest(deps).updateMe(displayName)),
  );
  handlers.set(
    'me.listKeys',
    bind(() => requireRest(deps).listMyKeys()),
  );
  handlers.set(
    'me.createKey',
    bind(async (label?: string, maxWritesPerMinute?: number | null) => {
      const key = await requireRest(deps).createMyKey({
        label: label ?? null,
        max_writes_per_minute: maxWritesPerMinute ?? null,
      });
      return { id: key.id, apiKey: key.key };
    }),
  );
  handlers.set(
    'me.removeKey',
    bind((id: string) => requireRest(deps).deleteMyKey(id)),
  );
  handlers.set(
    'me.getSettings',
    bind(() => requireRest(deps).getMySettings()),
  );
  /**
   * `GET /users/me/wallpaper` (+ байты): фоновая картинка карты (0.16.1,
   * задача 80324150; операция 31ef478a). Главный процесс — единственный
   * владелец сети и файлов: рендерер получает готовый `data:`-URL.
   *
   * Офлайн-старт: активного подключения нет, но профиль остался в локальной БД
   * (`getActiveProfile`), поэтому кэш находится по нему и карта показывает
   * последнюю известную картинку (сценарий 0ec86f0b). Без профиля и без
   * подключения картинки нет.
   */
  /**
   * Ключ `client_meta` последней сети, для которой читали/писали картинку:
   * офлайн-старт ещё не знает активной сети (сессия не восстановлена), но
   * картинка кэша её сети должна быть видна (сценарий 0ec86f0b, задача
   * 5db41abf).
   */
  const wallpaperNetworkKey = (profileId: string): string => `wallpaper_network:${profileId}`;

  /**
   * Сеть картинки: активная сеть рендерера, а если её ещё нет — последняя сеть
   * этого профиля из `client_meta`. `null` — профиля/сети нет вовсе.
   */
  const wallpaperNetworkId = (requested: unknown): string | null => {
    if (typeof requested === 'string' && requested !== '') return requested;
    const profile = deps.getProfile() ?? deps.localDb.getActiveProfile();
    if (profile === null) return null;
    const remembered = deps.localDb.getMeta(wallpaperNetworkKey(profile.id));
    return remembered !== null && remembered !== '' ? remembered : null;
  };

  const wallpaperServiceDeps = (networkId: string): WallpaperServiceDeps | null => {
    const profile = deps.getProfile() ?? deps.localDb.getActiveProfile();
    if (profile === null) return null;
    // Активная сеть профиля запоминается: офлайн-старт возьмёт её кэш.
    deps.localDb.setMeta(wallpaperNetworkKey(profile.id), networkId);
    return {
      remote: deps.getRest(),
      networkId,
      cacheDir: wallpaperCacheDir(deps.userDataDir, profile.id, profile.user_id, networkId),
    };
  };
  handlers.set(
    'me.getWallpaper',
    bind(async (requestedNetworkId?: unknown) => {
      const networkId = wallpaperNetworkId(requestedNetworkId);
      const wpDeps = networkId === null ? null : wallpaperServiceDeps(networkId);
      if (wpDeps === null) return { status: 'none' as const };
      return loadWallpaper(wpDeps);
    }),
  );
  handlers.set(
    'me.uploadWallpaper',
    bind(async (input: WallpaperUploadInput & { networkId?: unknown }) => {
      const networkId =
        typeof input.networkId === 'string' && input.networkId !== '' ? input.networkId : null;
      const wpDeps = networkId === null ? null : wallpaperServiceDeps(networkId);
      if (wpDeps === null) throw new Error(NOT_CONNECTED_NETWORK_ERROR_TEXT);
      return uploadWallpaper(wpDeps, input);
    }),
  );
  handlers.set(
    'me.removeWallpaper',
    bind(async (requestedNetworkId?: unknown) => {
      const networkId =
        typeof requestedNetworkId === 'string' && requestedNetworkId !== ''
          ? requestedNetworkId
          : null;
      const wpDeps = networkId === null ? null : wallpaperServiceDeps(networkId);
      // Без профиля/сети (подсистема картинки недоступна) удаление не
      // подтверждается: отказ как у me.uploadWallpaper, а не {status:'none'}
      // (ошибка 1ad01102).
      if (wpDeps === null) throw new Error(NOT_CONNECTED_NETWORK_ERROR_TEXT);
      await removeWallpaper(wpDeps);
      return { status: 'none' as const };
    }),
  );
  handlers.set(
    'me.setSetting',
    bind((key: string, value: unknown) => requireRest(deps).setMySetting(key, value)),
  );
  // «Язык приложения» из профиля пользователя (ADR daab6ac4 §3, задача faba9ff4):
  // хранимое значение и эффективный язык по каждой сети резолвит сервер.
  handlers.set(
    'me.getLanguageSettings',
    bind(() => requireRest(deps).getMyLanguageSettings()),
  );

  // --- object locks (task 4f141756, docs/03-server-api.md §13c) --------------
  handlers.set(
    'locks.acquire',
    bind((networkId: string, entityType: string, entityId: string) =>
      requireRest(deps).acquireLock(networkId, entityType, entityId),
    ),
  );
  handlers.set(
    'locks.release',
    bind((networkId: string, lockId: string) => requireRest(deps).releaseLock(networkId, lockId)),
  );
  handlers.set(
    'locks.list',
    bind((networkId: string, filters?: { userId?: string; clientId?: string }) =>
      requireRest(deps).listLocks(networkId, filters),
    ),
  );
  handlers.set(
    'locks.clear',
    bind((networkId: string, userId: string) => requireRest(deps).clearLocks(networkId, userId)),
  );

  // --- meta (L5 client_meta: installation-scoped state, e.g. the UI theme) ---
  handlers.set(
    'meta.get',
    bind((key: string) => deps.localDb.getMeta(key)),
  );
  handlers.set(
    'meta.set',
    bind((key: string, value: string) => {
      deps.localDb.setMeta(key, value);
    }),
  );

  // --- ui / history / system ---------------------------------------------------
  handlers.set(
    'ui.getState',
    bind((networkId: string, key: string, tabId?: string | null) => {
      const profile = deps.getProfile();
      if (!profile) return null;
      return deps.localDb.getUiState(profile.id, networkId, key, tabId ?? null);
    }),
  );
  handlers.set(
    'ui.setState',
    bind((networkId: string, key: string, value: string, tabId?: string | null) => {
      const profile = deps.getProfile();
      if (!profile) return;
      deps.localDb.setUiState(profile.id, networkId, key, value, tabId ?? null);
    }),
  );
  handlers.set(
    'ui.draftSave',
    bind(
      (input: {
        networkId: string;
        entityType: string;
        entityId: string;
        field: string;
        value: string;
        baseVersion: number | null;
      }) => {
        const profile = deps.getProfile();
        if (!profile) throw new Error(NOT_CONNECTED_ERROR_TEXT);
        const id = randomUUID();
        deps.localDb.upsertDraft({
          id,
          profile_id: profile.id,
          network_id: input.networkId,
          entity_type: input.entityType,
          entity_id: input.entityId,
          field: input.field,
          value: input.value,
          base_version: input.baseVersion ?? null,
          status: 'pending',
        });
        // Upsert keeps the row's original id on conflict — return the real id
        // so the caller can delete the draft after a successful save.
        return (
          deps.localDb.getDraftId(
            profile.id,
            input.networkId,
            input.entityType,
            input.entityId,
            input.field,
          ) ?? id
        );
      },
    ),
  );
  handlers.set(
    'ui.draftList',
    bind((networkId: string, filter?: 'pending' | 'conflict' | 'all') => {
      const profile = deps.getProfile();
      if (!profile) return [] as DraftRow[];
      // Default is the auto-retry queue; `all` is needed after a successful
      // save — a conflict draft of the same field is superseded too
      // (ошибка 5726744b).
      const rows =
        filter === 'all'
          ? deps.localDb.listDrafts(profile.id, networkId)
          : deps.localDb.listDrafts(profile.id, networkId, filter ?? 'pending');
      return rows.map((row) => ({
        id: row.id,
        networkId: row.network_id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        field: row.field,
        value: row.value,
        baseVersion: row.base_version,
        status: row.status,
        createdAt: row.created_at,
      }));
    }),
  );
  handlers.set(
    'ui.draftDelete',
    bind((id: string) => {
      deps.localDb.deleteDraft(id);
    }),
  );
  handlers.set(
    'ui.draftSetStatus',
    bind((id: string, status: 'pending' | 'conflict' | 'sent' | 'failed') => {
      deps.localDb.updateDraftStatus(id, status);
    }),
  );
  handlers.set(
    'history.list',
    bind((profileId: string, networkId: string, tabId?: string | null, limit?: number) =>
      deps.localDb
        .listVisitHistory(profileId, networkId, tabId ?? null, limit)
        .map((thoughtId) => ({ thoughtId, visitedAt: '' })),
    ),
  );
  handlers.set(
    'history.push',
    bind((profileId: string, networkId: string, tabId: string | null, thoughtId: string) => {
      deps.localDb.pushVisitHistory(profileId, networkId, tabId, thoughtId);
    }),
  );
  handlers.set(
    'history.rotate',
    bind((oldId: string | null, newId: string, tabId?: string | null) => {
      const profile = deps.getProfile();
      const networkId = deps.getCurrentNetworkId();
      if (!profile || !networkId) {
        throw new Error(NOT_CONNECTED_NETWORK_ERROR_TEXT);
      }
      deps.localDb.rotateVisitHistory(profile.id, networkId, tabId ?? null, oldId, newId);
    }),
  );
  handlers.set(
    'history.remove',
    bind((thoughtId: string, tabId?: string | null) => {
      const profile = deps.getProfile();
      const networkId = deps.getCurrentNetworkId();
      if (!profile || !networkId) {
        throw new Error(NOT_CONNECTED_NETWORK_ERROR_TEXT);
      }
      if (tabId === null || tabId === undefined) {
        // Q4: `null` means «across every tab of the network» — a deleted thought
        // shouldn't linger in any tab's history. Iterate tabs to honour per-tab
        // history isolation.
        for (const tab of deps.localDb.listTabs(profile.id)) {
          if (tab.network_id !== networkId) continue;
          deps.localDb.removeVisitHistory(profile.id, networkId, tab.tab_id, thoughtId);
        }
        // Plus legacy rows (tab_id IS NULL).
        deps.localDb.removeVisitHistory(profile.id, networkId, null, thoughtId);
      } else {
        deps.localDb.removeVisitHistory(profile.id, networkId, tabId, thoughtId);
      }
    }),
  );
  handlers.set(
    'history.clear',
    bind((tabId?: string | null) => {
      const profile = deps.getProfile();
      const networkId = deps.getCurrentNetworkId();
      if (!profile || !networkId) {
        throw new Error(NOT_CONNECTED_NETWORK_ERROR_TEXT);
      }
      deps.localDb.clearVisitHistory(profile.id, networkId, tabId ?? null);
    }),
  );
  handlers.set(
    'system.appInfo',
    bind(() => appInfo()),
  );
  // Фон окна под применённую тему (ревизия задачи 0e4a52cd): renderer присылает
  // `#rrggbb`, вычисленный из `--bg`; цвет проверяем здесь, окно — текущее.
  handlers.set(
    'system.setWindowBackground',
    bind((color: string) => {
      if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
        throw new EtnError('VALIDATION_ERROR', 'color must be a CSS hex colour "#rrggbb".', {
          field: 'color',
        });
      }
      const win = deps.getWindow();
      if (win !== null && !win.isDestroyed()) win.setBackgroundColor(color);
    }),
  );
  handlers.set(
    'system.preferredLanguage',
    bind(() => preferredLanguage()),
  );
  handlers.set(
    'system.health',
    bind(() => requireRest(deps).getHealth()),
  );
  handlers.set(
    'system.version',
    bind(() => requireRest(deps).getVersion()),
  );
  // Обновление сервера (задача ca26c59d, эндпоинты — 0a27a63b). Только
  // администратор — это проверяет сервер; renderer ограничивает вход в диалог
  // ролью из `/me`, но полагаться на UI-гейт нельзя.
  handlers.set(
    'system.getServerUpdate',
    bind(() => requireRest(deps).getServerUpdate()),
  );
  handlers.set(
    'system.checkServerUpdate',
    bind(() => requireRest(deps).checkServerUpdate()),
  );
  handlers.set(
    'system.applyServerUpdate',
    bind((targetVersion: string) => requireRest(deps).systemUpdateApply(targetVersion)),
  );
  handlers.set(
    'system.getServerUpdateProgress',
    bind(() => requireRest(deps).getServerUpdateProgress()),
  );
  handlers.set(
    'system.export',
    bind((networkId: string, request: Parameters<RestClient['exportThoughts']>[1]) =>
      requireRest(deps).exportThoughts(networkId, request),
    ),
  );
  handlers.set(
    'system.getJob',
    bind((jobId: string) => requireRest(deps).getJob(jobId)),
  );
  handlers.set(
    'system.pickImage',
    bind((options?: { maxBytes?: number }, labels?: DialogLabels) =>
      pickImageFile(options, labels),
    ),
  );
  handlers.set(
    'system.pickFile',
    bind((labels?: DialogLabels) => pickAnyFile(labels)),
  );
  handlers.set(
    'system.readClipboard',
    bind(() => readSystemClipboard()),
  );
  handlers.set(
    'system.capturePage',
    bind(() => captureWindowPage(deps)),
  );
  handlers.set(
    'system.writeClipboardImage',
    bind((pngDataUrl: string) => writeSystemClipboardImage(pngDataUrl)),
  );
  handlers.set(
    'system.saveBinaryFile',
    bind((request: SaveBinaryFileRequest) => saveBinaryFile(request)),
  );
  handlers.set(
    'system.openPath',
    bind((filePath: string) => openPathShell(filePath)),
  );
  handlers.set(
    'system.openAttachment',
    bind((filePath: string) => openAttachmentFile(deps, filePath)),
  );
  handlers.set(
    'system.openExternal',
    bind((url: string) => openExternalShell(url)),
  );
  handlers.set(
    'system.openClientUpdatePage',
    bind((url: string) => openClientUpdatePageShell(url)),
  );

  // --- file journals: client + server (task f051bf95, 07-client-electron.md §7) ---
  handlers.set(
    'system.getClientLogState',
    bind((): ClientLogState => requireClientLog().getState()),
  );
  handlers.set(
    'system.setClientLogging',
    bind((enabled: boolean): ClientLogState => {
      const log = requireClientLog();
      log.setEnabled(enabled, 'ui');
      // Persist — the next launch restores the flag when no CLI switch overrides.
      deps.localDb.setMeta(CLIENT_META_KEY.LOG_ENABLED, String(enabled));
      return log.getState();
    }),
  );
  handlers.set(
    'system.openClientLog',
    bind(async (): Promise<OpenResult> => {
      const file = requireClientLog().ensureCurrentFile();
      return openPathShell(file);
    }),
  );
  handlers.set(
    'system.deleteClientLogs',
    bind(() => requireClientLog().deleteAll('ui')),
  );
  handlers.set(
    'system.getServerLogging',
    bind((): Promise<SystemLoggingStatus> => requireRest(deps).getServerLogging()),
  );
  handlers.set(
    'system.setServerLogging',
    bind((enabled: boolean): Promise<SystemLoggingStatus> =>
      requireRest(deps).setServerLogging(enabled),
    ),
  );
  handlers.set(
    'system.downloadServerLog',
    bind(
      async (
        filename?: string,
        savePath?: string,
        labels?: DialogLabels,
      ): Promise<SaveFileResult> => {
        const rest = requireRest(deps);
        // Without an explicit name take the newest server journal file.
        let name = filename !== undefined && filename !== '' ? filename : null;
        if (name === null) {
          const status = await rest.getServerLogging();
          name = newestServerLogName(status);
          if (name === null) {
            return { status: 'error', code: 'server_log_missing' };
          }
        }
        const { body } = await rest.downloadServerLogFile(name);
        // With a path already picked (the dialog chose one up-front) — write
        // directly, skipping the picker (the system.downloadExport pattern).
        if (savePath !== undefined && savePath !== '') {
          try {
            writeFileSync(savePath, body);
          } catch (err) {
            logLocalFailure('system.downloadServerLog: write failed', err);
            return { status: 'error', code: 'write_failed' };
          }
          return { status: 'saved', saved_path: savePath };
        }
        const { dialog, BrowserWindow } = await import('electron');
        const win = BrowserWindow.getFocusedWindow();
        const opts = {
          ...(labels?.title === undefined ? {} : { title: labels.title }),
          defaultPath: name,
        };
        const save = win
          ? await dialog.showSaveDialog(win, opts)
          : await dialog.showSaveDialog(opts);
        if (save.canceled || save.filePath === undefined || save.filePath === '') {
          return { status: 'cancelled' };
        }
        try {
          writeFileSync(save.filePath, body);
        } catch (err) {
          logLocalFailure('system.downloadServerLog: write failed', err);
          return { status: 'error', code: 'write_failed' };
        }
        return { status: 'saved', saved_path: save.filePath };
      },
    ),
  );
  handlers.set(
    'system.openServerLog',
    bind(() => openServerLogFile(deps)),
  );
  handlers.set(
    'system.deleteServerLogs',
    bind(() => requireRest(deps).deleteAllServerLogs()),
  );
  handlers.set(
    'system.downloadExport',
    bind(
      async (
        jobId: string,
        suggestedFilename: string,
        targetPath?: string,
        labels?: DialogLabels,
      ): Promise<SaveFileResult> => {
        const rest = requireRest(deps);
        const { contentType, body } = await rest.downloadJob(jobId);
        const filename = resolveExportFilename(suggestedFilename, contentType);
        // When the caller already has a path (the export dialog picked one),
        // skip the picker entirely and write directly.
        if (targetPath !== undefined && targetPath !== '') {
          try {
            writeFileSync(targetPath, body);
          } catch (err) {
            logLocalFailure('system.downloadExport: write failed', err);
            return { status: 'error', code: 'write_failed' };
          }
          return { status: 'saved', saved_path: targetPath };
        }
        const { dialog, BrowserWindow } = await import('electron');
        const win = BrowserWindow.getFocusedWindow();
        const opts = {
          ...(labels?.title === undefined ? {} : { title: labels.title }),
          defaultPath: filename,
        };
        const save = win
          ? await dialog.showSaveDialog(win, opts)
          : await dialog.showSaveDialog(opts);
        if (save.canceled || save.filePath === undefined || save.filePath === '') {
          return { status: 'cancelled' };
        }
        try {
          writeFileSync(save.filePath, body);
        } catch (err) {
          logLocalFailure('system.downloadExport: write failed', err);
          return { status: 'error', code: 'write_failed' };
        }
        return { status: 'saved', saved_path: save.filePath };
      },
    ),
  );
  handlers.set(
    'system.pickSavePath',
    bind(
      async (
        suggestedFilename: string,
        defaultExt: string,
        labels: DialogLabels,
      ): Promise<{ filePath: string | null; cancelled: boolean }> => {
        const { BrowserWindow, dialog } = await import('electron');
        const win = BrowserWindow.getFocusedWindow();
        const filename = suggestedFilename.endsWith(`.${defaultExt}`)
          ? suggestedFilename
          : `${suggestedFilename}.${defaultExt}`;
        const opts = {
          title: labels.title,
          defaultPath: filename,
        };
        const result =
          win !== null ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
        if (result.canceled || result.filePath === undefined || result.filePath === '') {
          return { filePath: null, cancelled: true };
        }
        return { filePath: result.filePath, cancelled: false };
      },
    ),
  );
  handlers.set(
    'system.pickArchiveFile',
    bind(async (labels: DialogLabels): Promise<PickArchiveResult> => {
      const picked = await pickEtnxArchive(labels);
      if (picked.kind === 'cancel') return { status: 'cancel' };
      if (picked.kind === 'error') {
        return picked.code === 'archive_too_large'
          ? { status: 'error', code: 'archive_too_large', max_bytes: picked.max_bytes }
          : { status: 'error', code: 'archive_unreadable' };
      }
      return { status: 'ok', filePath: picked.filePath };
    }),
  );
  handlers.set(
    'system.importEtnx',
    bind(
      async (
        networkId: string,
        parentThoughtId: string,
        filePath: string,
        slices?: {
          include_types?: boolean;
          include_attachments?: boolean;
          include_chronology?: boolean;
        },
      ): Promise<ImportEtnxResult> => {
        const rest = requireRest(deps);
        let buf: Buffer;
        try {
          buf = readFileSync(filePath);
        } catch (err) {
          logLocalFailure('system.importEtnx: read failed', err);
          return { status: 'error', code: 'archive_unreadable' };
        }
        if (buf.length > PICK_ETNX_MAX_BYTES) {
          return {
            status: 'error',
            code: 'archive_too_large',
            max_bytes: PICK_ETNX_MAX_BYTES,
          };
        }
        const filename = filePath.split(/[\\/]/).pop() ?? 'archive.etnx';
        // Серверный `EtnError` (в т.ч. `VALIDATION_ERROR` с `details.reason`)
        // пробрасывается целым: рендерер восстанавливает `EtnError` из конверта
        // и локализует `errText`.
        const { summary, layer } = await rest.importEtnx(
          networkId,
          parentThoughtId,
          buf.toString('base64'),
          slices,
        );
        return { status: 'ok', filename, summary, layer };
      },
    ),
  );

  return handlers;
}

/** Maximum picked `.etnx` archive size — mirrors `ETNX_MAX_BYTES` on the server. */
const PICK_ETNX_MAX_BYTES = 50 * 1024 * 1024;

type PickedArchive =
  | { kind: 'cancel' }
  | { kind: 'error'; code: 'archive_too_large'; max_bytes: number }
  | { kind: 'error'; code: 'archive_unreadable' }
  | { kind: 'ok'; filePath: string };

/**
 * Open the OS file picker for a `.etnx` archive and read it back as base64
 * (the REST contract requires base64 inside the JSON envelope). Filters the
 * dialog by `.etnx` / `.zip` extension so the user is nudged towards the
 * right format.
 *
 * Заголовок и подпись фильтра приходят от рендерера (`DialogLabels`); отказ
 * чтения/размера — кодом, текст собирает рендерер (ошибка e0c0ef0c).
 */
async function pickEtnxArchive(labels: DialogLabels): Promise<PickedArchive> {
  const { BrowserWindow, dialog } = await import('electron');
  const win = BrowserWindow.getFocusedWindow();
  const opts = {
    title: labels.title,
    properties: ['openFile'] as Array<'openFile'>,
    ...(labels.filterName === undefined
      ? {}
      : { filters: [{ name: labels.filterName, extensions: ['etnx', 'zip'] }] }),
  };
  const result =
    win !== null ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) {
    return { kind: 'cancel' };
  }
  const filePath = result.filePaths[0];
  if (filePath === undefined) return { kind: 'cancel' };
  let buf: Buffer;
  try {
    buf = readFileSync(filePath);
  } catch (err) {
    logLocalFailure('system.pickArchiveFile: read failed', err);
    return { kind: 'error', code: 'archive_unreadable' };
  }
  if (buf.length > PICK_ETNX_MAX_BYTES) {
    return { kind: 'error', code: 'archive_too_large', max_bytes: PICK_ETNX_MAX_BYTES };
  }
  return { kind: 'ok', filePath };
}

/** Maximum picked image size — mirrors the server's attachment upload limit. */
const PICK_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Имя файла для диалога сохранения экспорта: расширение по Content-Type
 * дописывается, только если у предложенного имени своего расширения ещё нет.
 * Имя джобы публикации уже `<slug>.zip`, а Content-Type zip даёт `.etnx`
 * (расширение графового экспорта) — склейка давала `<slug>.zip.etnx`
 * (задача 3335ed37, ошибка 03705143).
 */
export function resolveExportFilename(suggestedFilename: string, contentType: string): string {
  const name = suggestedFilename.trim();
  if (name !== '' && /\.[A-Za-z0-9]{1,8}$/.test(name)) return name;
  const ext = extensionForContentType(contentType);
  return `${name === '' ? 'export' : name}.${ext}`;
}

/** Pick a save-dialog extension from the server's Content-Type. */
function extensionForContentType(contentType: string): string {
  if (contentType.includes('zip')) return 'etnx';
  if (contentType.includes('html')) return 'html';
  if (contentType.includes('markdown')) return 'md';
  if (contentType.includes('pdf')) return 'pdf';
  return 'bin';
}

/** Maps a file extension to its MIME type (for `data:` URLs). */
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
};

/**
 * Reads the OS clipboard for the icon dialog (задача 78eaf07a): text and/or an
 * image (`data:` PNG URL). Electron is imported lazily so this module stays
 * loadable in the Node test runner; a missing runtime (Node) or an OS failure
 * resolves the empty result via {@link readClipboard}.
 */
async function readSystemClipboard(): Promise<ClipboardReadResult> {
  const { clipboard } = (await import('electron')) as unknown as {
    clipboard?: import('./clipboard.js').ClipboardReader;
  };
  if (clipboard === undefined) return { text: null, imagePngDataUrl: null };
  return readClipboard(clipboard);
}

/**
 * Снимок страницы главного окна для «Скриншота» таймлапса (задача de752e56,
 * требование a67559cb): `webContents.capturePage()` — всё, что на экране, в
 * разрешении экрана. Нет окна — код `capture_failed`.
 */
async function captureWindowPage(deps: HandlerDeps): Promise<CapturePageResult> {
  const win = deps.getWindow();
  if (win === null || win === undefined) return { status: 'error', code: 'capture_failed' };
  return capturePageToDataUrl(win.webContents);
}

/**
 * Запись изображения в системный буфер обмена (задача de752e56, требование
 * 81e1bff8, ADR 648922f3): новый канал записи поверх `clipboard.writeImage`
 * (`clipboard-write.ts`). Electron импортируется лениво — модуль остаётся
 * загружаемым в Node-тестах.
 */
async function writeSystemClipboardImage(pngDataUrl: string): Promise<ClipboardImageWriteResult> {
  if (decodePngDataUrl(pngDataUrl) === null) return { status: 'error', code: 'invalid_image' };
  const electron = (await import('electron')) as unknown as {
    clipboard?: import('./clipboard-write.js').ClipboardWriter;
    nativeImage?: {
      createFromBuffer(buffer: Buffer): import('./clipboard-write.js').NativeImageLike;
    };
  };
  if (electron.clipboard === undefined || electron.nativeImage === undefined) {
    return { status: 'error', code: 'clipboard_unavailable' };
  }
  const nativeImage = electron.nativeImage;
  return writeClipboardImage(electron.clipboard, {
    createFromBuffer: (buffer) => nativeImage.createFromBuffer(Buffer.from(buffer)),
  }, pngDataUrl);
}

/**
 * Сохранение бинарного файла экспорта через диалог ОС `showSaveDialog`
 * (задача de752e56, требование 81e1bff8): новый контракт `system.saveBinaryFile`,
 * сам диалог переиспользован. Подписи — из `DialogLabels`, отказы — кодами.
 */
async function saveBinaryFile(request: SaveBinaryFileRequest): Promise<SaveBinaryFileResult> {
  const bytes = decodeBase64Payload(request.dataBase64);
  if (bytes === null) return { status: 'error', code: 'invalid_data' };
  const opts = binarySaveDialogOptions(request);
  const { dialog, BrowserWindow } = await import('electron');
  const win = BrowserWindow.getFocusedWindow();
  const save =
    win !== null && win !== undefined
      ? await dialog.showSaveDialog(win, opts)
      : await dialog.showSaveDialog(opts);
  if (save.canceled || save.filePath === undefined || save.filePath === '') {
    return { status: 'cancelled' };
  }
  try {
    writeFileSync(save.filePath, bytes);
  } catch (err) {
    logLocalFailure('system.saveBinaryFile: write failed', err);
    return { status: 'error', code: 'write_failed' };
  }
  return { status: 'saved', saved_path: save.filePath };
}

/**
 * Opens the OS file picker for an image and returns the ORIGINAL file as a
 * `data:` URL with its name/mime/size (08-ui-spec.md §6.8, workplan L16). The
 * icon-sized preview is the renderer's job.
 *
 * `maxBytes` — потолок размера ИСХОДНОГО файла; по умолчанию — лимит вложения
 * (10 МиБ). Фоновая картинка карты передаёт свой, больший потолок: фото-исходник
 * даунскейлится клиентом перед отправкой (задача 80324150), поэтому файл-
 * источник может быть крупным. Отказ — КОД причины (`image_too_large` +
 * потолок, `image_unreadable`): текст подбирает рендерер по языку интерфейса,
 * главный процесс пользовательских строк не порождает (вердикт 80324150).
 */
async function pickImageFile(
  options?: { maxBytes?: number },
  labels?: DialogLabels,
): Promise<PickImageResult> {
  // electron is imported lazily so this module stays loadable in the Node test
  // runner (which resolves `electron` to a stub without the named exports).
  const { BrowserWindow, dialog } = await import('electron');
  const win = BrowserWindow.getFocusedWindow();
  const opts = {
    ...(labels?.title === undefined ? {} : { title: labels.title }),
    properties: ['openFile'] as Array<'openFile'>,
    ...(labels?.filterName === undefined
      ? {}
      : { filters: [{ name: labels.filterName, extensions: Object.keys(IMAGE_MIME) }] }),
  };
  const result =
    win !== null ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) return { status: 'cancel' };
  const filePath = result.filePaths[0];
  if (filePath === undefined) return { status: 'cancel' };
  try {
    const size = statSync(filePath).size;
    const maxBytes = options?.maxBytes ?? PICK_IMAGE_MAX_BYTES;
    if (size > maxBytes) {
      // Код + потолок: текст выбирает рендерер по языку интерфейса (80324150).
      return { status: 'error', code: 'image_too_large', max_bytes: maxBytes };
    }
    const buf = readFileSync(filePath);
    const ext = filePath.toLowerCase().split('.').pop() ?? '';
    const mime = IMAGE_MIME[ext] ?? 'application/octet-stream';
    const name = filePath.split(/[\\/]/).pop() ?? 'file';
    return {
      status: 'ok',
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      name,
      mime,
      size,
    };
  } catch {
    return { status: 'error', code: 'image_unreadable' };
  }
}

/**
 * Opens the OS file picker for a file of any type and returns its absolute
 * path (08-ui-spec.md §6.5). No bytes are read here — the caller only fills
 * its path field; the file reaches the server when «Добавить» is pressed.
 */
async function pickAnyFile(labels?: DialogLabels): Promise<PickFileResult> {
  const { BrowserWindow, dialog } = await import('electron');
  const win = BrowserWindow.getFocusedWindow();
  const opts = {
    ...(labels?.title === undefined ? {} : { title: labels.title }),
    properties: ['openFile'] as Array<'openFile'>,
  };
  const result =
    win !== null ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) return { status: 'cancel' };
  const filePath = result.filePaths[0];
  if (filePath === undefined) return { status: 'cancel' };
  return { status: 'ok', path: filePath, name: filePath.split(/[\\/]/).pop() ?? 'file' };
}

// Re-export for the registration module's convenience.
export type { HandlerDeps as IpcHandlerDeps };

/** Записать сырую причину локального сбоя в журнал клиента (не в UI-текст). */
function logLocalFailure(where: string, err: unknown): void {
  getClientLog()?.warn('ipc', where, {
    error: err instanceof Error ? err.message : String(err),
  });
}

/** Opens a local file with the OS default application; отказ — кодом. */
async function openPathShell(filePath: string): Promise<OpenResult> {
  const { shell } = await import('electron');
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    return { status: 'error', code: 'empty_path' };
  }
  const err = await shell.openPath(filePath);
  if (err !== '') {
    logLocalFailure('system.openPath failed', err);
    return { status: 'error', code: 'open_failed' };
  }
  return { status: 'ok' };
}

/**
 * Возвращает клиентский журнал; не инициализирован — кодовый отказ
 * `client-log-unavailable` (текст собирает рендерер, сообщение — диагностика).
 */
function requireClientLog(): import('../log/client-log.js').ClientLog {
  const log = getClientLog();
  if (log === null) {
    throw new EtnError('INTERNAL', 'client log is not initialised', {
      kind: 'client-log-unavailable',
    });
  }
  return log;
}

/**
 * Newest server journal file name (`files` come oldest-first, so the last one
 * is the current daily file), or `null` when the server has written none yet.
 */
function newestServerLogName(status: SystemLoggingStatus): string | null {
  const last = status.files[status.files.length - 1];
  return last === undefined ? null : last.name;
}

/**
 * Opens the current server journal file in the OS default application
 * (task f051bf95 §4). Same-machine setup — the file lives under the server's
 * `logDir` on this machine too — opens directly; a remote server's file is
 * downloaded into a temp file and the copy opened. Returns an `OpenResult`:
 * `{ status: 'ok' }` or `{ status: 'error', code }` — the renderer builds the
 * localized text (mirrors {@link openPathShell}).
 */
async function openServerLogFile(deps: HandlerDeps): Promise<OpenResult> {
  const rest = requireRest(deps);
  const status = await rest.getServerLogging();
  const name = newestServerLogName(status);
  if (name === null) {
    return { status: 'error', code: 'server_log_missing' };
  }
  const localPath = path.join(status.logDir, name);
  if (existsSync(localPath)) {
    return openPathShell(localPath);
  }
  // Remote server: fetch today's copy and open the temp file instead.
  const { body } = await rest.downloadServerLogFile(name);
  const tmpPath = path.join(os.tmpdir(), `etn-${name}`);
  try {
    writeFileSync(tmpPath, body);
  } catch (err) {
    logLocalFailure('system.openServerLog: write failed', err);
    return { status: 'error', code: 'write_failed' };
  }
  return openPathShell(tmpPath);
}

/**
 * Client build/runtime info for the «О программе» dialog: the client version
 * plus the Electron/Chromium/Node runtime versions. Purely local — never
 * touches the server (unlike `system.version`).
 */
async function appInfo(): Promise<AppInfo> {
  // electron is imported lazily so this module stays loadable in the Node test
  // runner (which resolves `electron` to a stub without the named exports).
  const { app } = await import('electron');
  return {
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    // Платформа окна для платформенного вида сочетаний в renderer (ревизия
    // редактора сочетаний 2026-11-28): macOS получает Meta, остальные — Ctrl.
    platform: process.platform,
  };
}

/**
 * Язык системного окружения для первого запуска (задача e6374cd1): первое
 * предпочтение ОС, сведённое к коду каталога (`src/main/system-locale.ts`).
 * Пустой список/сбой Electron — исходный `ru`: стартовое отображение не может
 * блокировать запуск.
 */
async function preferredLanguage(): Promise<ClientLanguage> {
  const { app } = await import('electron');
  try {
    return mapSystemLanguage(app.getPreferredSystemLanguages()[0]);
  } catch {
    return 'ru';
  }
}

/**
 * Opens an attachment file in the OS default application. When the path does
 * not exist on this machine (the attachment was stored by a **remote**
 * server, so its `file_path` only resolves there), the stored copy is
 * downloaded into `<temp>/etn-attachments/` under its original name and that
 * copy is opened — editing it does not touch the server file. Returns an
 * `OpenResult`: `{ status: 'ok' }` or `{ status: 'error', code }` — the
 * renderer builds the localized text (mirrors {@link openPathShell}).
 */
async function openAttachmentFile(deps: HandlerDeps, filePath: string): Promise<OpenResult> {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    return { status: 'error', code: 'empty_path' };
  }
  let localPath = filePath;
  try {
    if (!statSync(filePath).isFile()) throw new Error('not a file'); // i18n: technical — внутренний признак «это не файл» для перехода к серверной копии
  } catch {
    // Missing on this machine — fetch the stored copy from the active server.
    const rest = deps.getRest();
    const networkId = deps.getCurrentNetworkId();
    if (rest === null || networkId === null) {
      return { status: 'error', code: 'attachment_not_found' };
    }
    // Серверный `EtnError` пробрасывается целым — рендерер локализует `errText`.
    const { body } = await rest.getAttachmentRaw(networkId, filePath);
    try {
      const { app } = await import('electron');
      const dir = path.join(app.getPath('temp'), 'etn-attachments');
      mkdirSync(dir, { recursive: true });
      localPath = path.join(dir, path.basename(filePath) || 'attachment.bin');
      writeFileSync(localPath, body);
    } catch (err) {
      logLocalFailure('system.openAttachment: write temp failed', err);
      return { status: 'error', code: 'write_failed' };
    }
  }
  return openPathShell(localPath);
}

/**
 * Opens an external target with the OS default application: local paths and
 * `file://` URLs via `shell.openPath`, http/https and any other registered
 * protocol (e.g. `obsidian://`) via `shell.openExternal`. Returns an
 * `OpenResult`: `{ status: 'ok' }` or `{ status: 'error', code, scheme? }` —
 * the renderer builds the localized «cannot open» feedback from the code
 * instead of failing silently (mirrors {@link openPathShell}).
 */
async function openExternalShell(target: string): Promise<OpenResult> {
  const { shell } = await import('electron');
  if (typeof target !== 'string') return { status: 'error', code: 'invalid_target' };
  const classified = classifyOpenTarget(target);
  if (classified.kind === 'refused') {
    return {
      status: 'error',
      code: classified.code,
      ...(classified.scheme === undefined ? {} : { scheme: classified.scheme }),
    };
  }
  if (classified.kind === 'path') return openPathShell(classified.path);
  try {
    await shell.openExternal(classified.url);
    return { status: 'ok' };
  } catch (err) {
    logLocalFailure('system.openExternal failed', err);
    return { status: 'error', code: 'open_failed' };
  }
}

/**
 * Открывает страницу релиза клиента в системном браузере (задача 61cec451,
 * требование d654473a): только абсолютный http(s)-адрес, без скачивания файла
 * и запуска установщика. Возвращает `OpenResult` (код отказа — без текста).
 */
async function openClientUpdatePageShell(url: string): Promise<OpenResult> {
  const { shell } = await import('electron');
  const result = await openClientUpdatePage(url, {
    openExternal: (target) => shell.openExternal(target),
  });
  return result.ok ? { status: 'ok' } : { status: 'error', code: result.code };
}

/**
 * IPC channels whose successful call mutates branchable network data
 * (13-layers.md §3): the write may have created a layer shadow row. The
 * invoke dispatcher flags these to the renderer as `realtime:selfmut`
 * (08-ui-spec.md §2.2). B1 техпроекта 269016e2 снял эхо-подавление сервера
 * (событие доставляется и автору), но приходит асинхронно — флаг ускоряет
 * обновление метки переопределений слоя на холсте сразу после ответа REST.
 *
 * Excluded on purpose: local-only channels (tabs/ui/meta/pins/savedFilters),
 * user-scoped preferences and orders (non-branchable tables), the type
 * catalogues (they produce no thought/link shadow rows) and every read.
 */
const SELF_MUTATING_IPC_METHODS: ReadonlySet<string> = new Set([
  'thoughts.create',
  'thoughts.update',
  'thoughts.remove',
  'thoughts.batch',
  'thoughts.copyBatch',
  'thoughts.usageClear',
  'links.update',
  'properties.set',
  'properties.remove',
  'comments.create',
  'comments.update',
  'comments.remove',
  'comments.createMulti',
  'comments.addTarget',
  'comments.removeTarget',
  'tasks.patch',
  'reminders.snooze',
  'reminders.dismiss',
  'reminders.remove',
  'attachments.add',
  'attachments.update',
  'attachments.uploadFile',
  'attachments.updateContent',
  'attachments.copy',
  'attachments.addOwners',
  'attachments.removeOwner',
  'trash.purge',
  'system.importEtnx',
]);

/**
 * The mutated network id for a `selfmut` flag, or `null` when the method is
 * not a network mutation. Every mutating channel takes the network id as its
 * first positional argument.
 */
export function selfMutationNetwork(method: string, args: unknown[]): string | null {
  if (!SELF_MUTATING_IPC_METHODS.has(method)) return null;
  const networkId = args[0];
  return typeof networkId === 'string' && networkId.length > 0 ? networkId : null;
}

/** Canonical UUID shape (used to recognise a network id among IPC args). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Typed rejection of a mutating call while its network is unreachable
 * (defect de34b35b). Same message/shape the REST client uses, so the renderer
 * shows one consistent text regardless of where the gate fired.
 */
export function connectionLostIpcError(networkId: string): EtnError {
  return new EtnError(
    'INTERNAL',
    'Нет соединения с сервером. Действие не выполнено — повторите после восстановления.', // i18n: technical — диагностическое сообщение EtnError; рендерер локализует отказ по details.kind === 'connection-lost'
    { kind: 'connection-lost', networkId },
  );
}

/**
 * Centralised mutation gate (defect de34b35b): returns the network id when the
 * call is a network mutation AND that network is known to the pool but not
 * `connected`. Reads, `server.*`, `ui.*` and networks not held by the pool are
 * never blocked.
 */
export function blockedMutationNetwork(
  method: string,
  args: unknown[],
  hasNetwork: (networkId: string) => boolean,
  statusOf: (networkId: string) => import('../net/ws-client.js').RealtimeStatus,
): string | null {
  const networkId = selfMutationNetwork(method, args);
  if (networkId === null) return null;
  if (!hasNetwork(networkId)) return null;
  return statusOf(networkId) === 'connected' ? null : networkId;
}

/**
 * Network whose liveness should be probed when an IPC call hangs for 3 s
 * (defect de34b35b): the first positional UUID, otherwise the currently open
 * network. `null` when the call has no network at all.
 */
export function actionProbeNetwork(
  method: string,
  args: unknown[],
  currentNetworkId: string | null,
): string | null {
  // `me.*` is intentionally NOT excluded (verify remark 1): a hung `PATCH /me`
  // must probe the open network too — otherwise the user waits ~91 s.
  if (method.startsWith('server.') || method.startsWith('admin.')) {
    return null;
  }
  const first = args[0];
  if (typeof first === 'string' && UUID_RE.test(first)) return first;
  return currentNetworkId;
}
