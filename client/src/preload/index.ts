/**
 * Preload script (docs/07-client-electron.md §2.1, §6) — task G7.
 *
 * Exposes the full `window.etn` surface to the renderer via `contextBridge`.
 * Every data call crosses the single `etn:invoke` IPC channel implemented in
 * `src/main/ipc/register.ts`; realtime events and status arrive through the
 * `realtime:event` / `realtime:status` broadcasts from the main process.
 *
 * Security: the API-key, network clients and local DB live only in the main
 * process; the renderer never receives the raw key.
 */

import { contextBridge, ipcRenderer } from 'electron';

import type {
  CompatibilityResult,
  DeepLinkPayload,
  DialogLabels,
  EtnBridgeApi,
  IpcInvokePayload,
  SaveBinaryFileRequest,
} from '../main/ipc/contract.js';
import { cleanIpcError } from './ipc-error.js';

/** Invoke a main-process handler over the single IPC channel. */
function invoke<T>(method: string, ...args: unknown[]): Promise<T> {
  return dispatch<T>({ method, args });
}

/** Send one payload over `etn:invoke`, cleaning the Electron error wrapper. */
function dispatch<T>(payload: IpcInvokePayload): Promise<T> {
  return ipcRenderer.invoke('etn:invoke', payload).catch((err: unknown) => {
    // Drop Electron's `Error invoking remote method …: EtnError: …` wrapper —
    // the UI shows the server's message verbatim.
    throw cleanIpcError(err);
  }) as Promise<T>;
}

/**
 * Вызов с необязательным `requestId` отмены (требование ebed4980, ошибка
 * b7cbd0e0). Сам `AbortSignal` за мост НЕ идёт: он не переживает
 * `contextBridge`-сериализацию (приезжает пустым объектом), поэтому
 * слушатель `abort` живёт в renderer-фасаде (`renderer/lib/etn.ts`), а сюда
 * попадает уже примитив. `requestId` кладётся в payload — main по нему
 * регистрирует `AbortController`, который гасит сообщение `etn:cancel`.
 */
function invokeCancellable<T>(
  method: string,
  args: unknown[],
  requestId: string | undefined,
): Promise<T> {
  return dispatch<T>(requestId === undefined ? { method, args } : { method, args, requestId });
}

/** Build the typed `window.etn` object from the `EtnBridgeApi` contract. */
function buildApi(): EtnBridgeApi {
  return {
    server: {
      listProfiles: () => invoke('server.listProfiles'),
      addProfile: (input) => invoke('server.addProfile', input),
      connect: (profileId) => invoke('server.connect', profileId),
      removeProfile: (profileId) => invoke('server.removeProfile', profileId),
      disconnect: () => invoke('server.disconnect'),
      getStatus: () => invoke('server.getStatus'),
      // Вердикт проверки совместимости (сущность 89aad200, задача 12fd5b0e):
      // чтение при старте + подписка на изменения (подключение,
      // переподключение, 426 в середине сессии, отключение → null).
      getCompatibility: () => invoke('server.getCompatibility'),
      // Предзаполнение подключения от установщика (ошибка 0f8dd0f3, п.6
      // 860def0d): «Запустить клиент» передал имя и адрес сервера флагами.
      connectPrefill: () => invoke('server.connectPrefill'),
      onCompatibilityChange(cb) {
        const listener = (_event: unknown, payload: unknown): void => {
          cb(payload as CompatibilityResult | null);
        };
        ipcRenderer.on('compatibility:status', listener);
        return () => ipcRenderer.removeListener('compatibility:status', listener);
      },
    },
    networks: {
      list: () => invoke('networks.list'),
      open: (networkId) => invoke('networks.open', networkId),
      create: (displayName, description) => invoke('networks.create', displayName, description),
      update: (id, fields) => invoke('networks.update', id, fields),
      listMembers: (id) => invoke('networks.listMembers', id),
      addMember: (id, userId) => invoke('networks.addMember', id, userId),
      removeMember: (id, userId) => invoke('networks.removeMember', id, userId),
      transferOwnership: (id, userId) => invoke('networks.transferOwnership', id, userId),
      getPreferences: (id) => invoke('networks.getPreferences', id),
      setPreference: (id, key, value) => invoke('networks.setPreference', id, key, value),
      deletePreference: (id, key) => invoke('networks.deletePreference', id, key),
      statistics: (id) => invoke('networks.statistics', id),
      timelapseHistory: (id, layerId) => invoke('networks.timelapseHistory', id, layerId),
      timelapseDiary: (id, layerId) => invoke('networks.timelapseDiary', id, layerId),
    },
    thoughts: {
      get: (networkId, id, atLayerId) => invoke('thoughts.get', networkId, id, atLayerId),
      focus: (networkId, id) => invoke('thoughts.focus', networkId, id),
      create: (networkId, input) => invoke('thoughts.create', networkId, input),
      update: (networkId, id, input, expectedVersion) =>
        invoke('thoughts.update', networkId, id, input, expectedVersion),
      remove: (networkId, id, expectedVersion) =>
        invoke('thoughts.remove', networkId, id, expectedVersion),
      neighbors: (networkId, id, dir, limit, offset, linkFilter) =>
        invoke('thoughts.neighbors', networkId, id, dir, limit, offset, linkFilter),
      neighborsPage: (
        networkId,
        id,
        dir,
        limit,
        offset,
        sort,
        order,
        linkFilter,
        showInactive,
        showTrash,
      ) =>
        invoke(
          'thoughts.neighborsPage',
          networkId,
          id,
          dir,
          limit,
          offset,
          sort,
          order,
          linkFilter,
          showInactive,
          showTrash,
        ),
      batch: (networkId, input) => invoke('thoughts.batch', networkId, input),
      copyBatch: (networkId, input) => invoke('thoughts.copyBatch', networkId, input),
      resolve: (networkId, ids) => invoke('thoughts.resolve', networkId, ids),
      search: (networkId, request) => invoke('thoughts.search', networkId, request),
      mentions: (networkId, id) => invoke('thoughts.mentions', networkId, id),
      backlinks: (networkId, id) => invoke('thoughts.backlinks', networkId, id),
      mentionsScan: (networkId, request) => invoke('thoughts.mentionsScan', networkId, request),
      usage: (networkId, id) => invoke('thoughts.usage', networkId, id),
      deletionCheck: (networkId, ids) => invoke('thoughts.deletionCheck', networkId, ids),
      usageClear: (networkId, id) => invoke('thoughts.usageClear', networkId, id),
      findDuplicates: (networkId, title, synonyms, typeIds, mode) =>
        invoke('thoughts.findDuplicates', networkId, title, synonyms, typeIds, mode),
      // Задача eb1a3f43: кросс-сетевой охват диалога выбора мысли.
      findDuplicatesAcrossNetworks: (networkId, networkIds, title, synonyms, typeIds, mode) =>
        invoke(
          'thoughts.findDuplicatesAcrossNetworks',
          networkId,
          networkIds,
          title,
          synonyms,
          typeIds,
          mode,
        ),
      searchAcrossNetworks: (networkId, networkIds, request) =>
        invoke('thoughts.searchAcrossNetworks', networkId, networkIds, request),
      queryStructureAcrossNetworks: (networkId, networkIds, request) =>
        invoke('thoughts.queryStructureAcrossNetworks', networkId, networkIds, request),
      setFocusPreferences: (networkId, focusId, input) =>
        invoke('thoughts.setFocusPreferences', networkId, focusId, input),
      setFocusOrder: (networkId, focusId, input) =>
        invoke('thoughts.setFocusOrder', networkId, focusId, input),
    },
    structures: {
      query: (networkId, request, requestId) =>
        invokeCancellable('structures.query', [networkId, request], requestId),
      queryIds: (networkId, request, requestId) =>
        invokeCancellable('structures.queryIds', [networkId, request], requestId),
      hierarchy: (networkId, thoughtId, query) =>
        invoke('structures.hierarchy', networkId, thoughtId, query),
      edges: (networkId, ids, showInactive, linkFilter) =>
        invoke('structures.edges', networkId, ids, showInactive, linkFilter),
    },
    /**
     * Отмена вызова по `requestId` (требование ebed4980): fire-and-forget
     * сообщение main'у. За мост уходит только примитив — сигнал остаётся в
     * renderer-контексте (ошибка b7cbd0e0).
     */
    cancelRequest: (requestId) => ipcRenderer.send('etn:cancel', requestId),
    savedFilters: {
      list: (networkId) => invoke('savedFilters.list', networkId),
      create: (networkId, input) => invoke('savedFilters.create', networkId, input),
      update: (networkId, filterId, input) =>
        invoke('savedFilters.update', networkId, filterId, input),
      remove: (networkId, filterId) => invoke('savedFilters.remove', networkId, filterId),
    },
    chronicle: {
      query: (networkId, request) => invoke('chronicle.query', networkId, request),
      dayLinks: (networkId, query) => invoke('chronicle.dayLinks', networkId, query),
      calendarMarkers: (networkId, query) => invoke('chronicle.calendarMarkers', networkId, query),
    },
    chronicleFilters: {
      list: (networkId) => invoke('chronicleFilters.list', networkId),
      create: (networkId, input) => invoke('chronicleFilters.create', networkId, input),
      update: (networkId, filterId, input) =>
        invoke('chronicleFilters.update', networkId, filterId, input),
      remove: (networkId, filterId) => invoke('chronicleFilters.remove', networkId, filterId),
    },
    activityFilters: {
      list: (networkId) => invoke('activityFilters.list', networkId),
      create: (networkId, input) => invoke('activityFilters.create', networkId, input),
      update: (networkId, filterId, input) =>
        invoke('activityFilters.update', networkId, filterId, input),
      remove: (networkId, filterId) => invoke('activityFilters.remove', networkId, filterId),
    },
    timelapseFilters: {
      list: (networkId) => invoke('timelapseFilters.list', networkId),
      create: (networkId, input) => invoke('timelapseFilters.create', networkId, input),
      update: (networkId, filterId, input) =>
        invoke('timelapseFilters.update', networkId, filterId, input),
      remove: (networkId, filterId) => invoke('timelapseFilters.remove', networkId, filterId),
    },
    pins: {
      list: (networkId) => invoke('pins.list', networkId),
      set: (networkId, orderedIds) => invoke('pins.set', networkId, orderedIds),
    },
    links: {
      get: (networkId, id, atLayerId) => invoke('links.get', networkId, id, atLayerId),
      update: (networkId, id, input, expectedVersion) =>
        invoke('links.update', networkId, id, input, expectedVersion),
      listByThought: (networkId, thoughtId, showInactive, showTrash) =>
        invoke('links.listByThought', networkId, thoughtId, showInactive, showTrash),
      deletionCheck: (networkId, ids) => invoke('links.deletionCheck', networkId, ids),
    },
    trash: {
      list: (networkId) => invoke('trash.list', networkId),
      purge: (networkId, ids) => invoke('trash.purge', networkId, ids),
    },
    activity: {
      list: (networkId, filters) => invoke('activity.list', networkId, filters),
      rollup: (networkId, untilMs) => invoke('activity.rollup', networkId, untilMs),
      truncate: (networkId, untilMs) => invoke('activity.truncate', networkId, untilMs),
    },
    publications: {
      list: (networkId, query) => invoke('publications.list', networkId, query),
      create: (networkId, input) => invoke('publications.create', networkId, input),
      get: (networkId, id) => invoke('publications.get', networkId, id),
      update: (networkId, id, input, expectedVersion) =>
        invoke('publications.update', networkId, id, input, expectedVersion),
      trash: (networkId, id) => invoke('publications.trash', networkId, id),
      restore: (networkId, id) => invoke('publications.restore', networkId, id),
      purge: (networkId, id) => invoke('publications.purge', networkId, id),
      deletionCheck: (networkId, id) => invoke('publications.deletionCheck', networkId, id),
      rebuild: (networkId, id) => invoke('publications.rebuild', networkId, id),
      setOrder: (networkId, id, items) => invoke('publications.setOrder', networkId, id, items),
      addExclusion: (networkId, id, thoughtId) =>
        invoke('publications.addExclusion', networkId, id, thoughtId),
      removeExclusion: (networkId, id, thoughtId) =>
        invoke('publications.removeExclusion', networkId, id, thoughtId),
      assembly: (networkId, id, query) => invoke('publications.assembly', networkId, id, query),
      candidates: (networkId, id, query) => invoke('publications.candidates', networkId, id, query),
      acceptCandidate: (networkId, id, thoughtId) =>
        invoke('publications.acceptCandidate', networkId, id, thoughtId),
      usage: (networkId, thoughtId, query) =>
        invoke('publications.usage', networkId, thoughtId, query),
      export: (networkId, id, request) => invoke('publications.export', networkId, id, request),
      exportPdf: (networkId, id, labels) =>
        invoke('publications.exportPdf', networkId, id, labels),
      listShelves: (networkId) => invoke('publications.listShelves', networkId),
      createShelf: (networkId, input) => invoke('publications.createShelf', networkId, input),
      updateShelf: (networkId, id, input) =>
        invoke('publications.updateShelf', networkId, id, input),
      trashShelf: (networkId, id) => invoke('publications.trashShelf', networkId, id),
      restoreShelf: (networkId, id) => invoke('publications.restoreShelf', networkId, id),
      purgeShelf: (networkId, id) => invoke('publications.purgeShelf', networkId, id),
      shelfDeletionCheck: (networkId, id) =>
        invoke('publications.shelfDeletionCheck', networkId, id),
      addShelfItem: (networkId, shelfId, publicationId, position) =>
        invoke('publications.addShelfItem', networkId, shelfId, publicationId, position),
      removeShelfItem: (networkId, shelfId, publicationId) =>
        invoke('publications.removeShelfItem', networkId, shelfId, publicationId),
    },
    types: {
      listThoughtTypes: (networkId) => invoke('types.listThoughtTypes', networkId),
      getThoughtTypeCounts: (networkId) => invoke('types.getThoughtTypeCounts', networkId),
      getThoughtType: (networkId, id) => invoke('types.getThoughtType', networkId, id),
      createThoughtType: (networkId, input) => invoke('types.createThoughtType', networkId, input),
      updateThoughtType: (networkId, id, input, expectedVersion) =>
        invoke('types.updateThoughtType', networkId, id, input, expectedVersion),
      removeThoughtType: (networkId, id, expectedVersion, force) =>
        invoke('types.removeThoughtType', networkId, id, expectedVersion, force),
      listLinkTypes: (networkId) => invoke('types.listLinkTypes', networkId),
      getLinkTypeCounts: (networkId) => invoke('types.getLinkTypeCounts', networkId),
      getLinkType: (networkId, id) => invoke('types.getLinkType', networkId, id),
      updateLinkType: (networkId, id, input, expectedVersion) =>
        invoke('types.updateLinkType', networkId, id, input, expectedVersion),
      listTypeProperties: (networkId, ownerType, typeId) =>
        invoke('types.listTypeProperties', networkId, ownerType, typeId),
      createTypeProperty: (networkId, ownerType, typeId, input) =>
        invoke('types.createTypeProperty', networkId, ownerType, typeId, input),
      updateTypeProperty: (networkId, ownerType, typeId, propertyId, input) =>
        invoke('types.updateTypeProperty', networkId, ownerType, typeId, propertyId, input),
      removeTypeProperty: (networkId, ownerType, typeId, propertyId) =>
        invoke('types.removeTypeProperty', networkId, ownerType, typeId, propertyId),
      reorderTypeProperties: (networkId, ownerType, typeId, orderedIds) =>
        invoke('types.reorderTypeProperties', networkId, ownerType, typeId, orderedIds),
      setPropertyDefaultOverride: (networkId, ownerType, typeId, propertyId, value) =>
        invoke('types.setPropertyDefaultOverride', networkId, ownerType, typeId, propertyId, value),
      setPropertyDescriptionOverride: (networkId, ownerType, typeId, propertyId, description) =>
        invoke(
          'types.setPropertyDescriptionOverride',
          networkId,
          ownerType,
          typeId,
          propertyId,
          description,
        ),
    },
    thoughtTypeViews: {
      list: (networkId, thoughtTypeId, opts) =>
        invoke('thoughtTypeViews.list', networkId, thoughtTypeId, opts),
      create: (networkId, thoughtTypeId, input) =>
        invoke('thoughtTypeViews.create', networkId, thoughtTypeId, input),
      update: (networkId, thoughtTypeId, viewId, input, expectedVersion) =>
        invoke('thoughtTypeViews.update', networkId, thoughtTypeId, viewId, input, expectedVersion),
      remove: (networkId, thoughtTypeId, viewId, expectedVersion) =>
        invoke('thoughtTypeViews.remove', networkId, thoughtTypeId, viewId, expectedVersion),
      run: (networkId, thoughtId, viewName, opts, requestId) =>
        invokeCancellable(
          'thoughtTypeViews.run',
          [networkId, thoughtId, viewName, opts],
          requestId,
        ),
      moveToThought: (networkId, thoughtTypeId, viewId, targetThoughtId) =>
        invoke('thoughtTypeViews.moveToThought', networkId, thoughtTypeId, viewId, targetThoughtId),
    },
    thoughtCustomViews: {
      list: (networkId, thoughtId, opts) =>
        invoke('thoughtCustomViews.list', networkId, thoughtId, opts),
      create: (networkId, thoughtId, input) =>
        invoke('thoughtCustomViews.create', networkId, thoughtId, input),
      update: (networkId, thoughtId, viewId, input, expectedVersion) =>
        invoke('thoughtCustomViews.update', networkId, thoughtId, viewId, input, expectedVersion),
      remove: (networkId, thoughtId, viewId, expectedVersion) =>
        invoke('thoughtCustomViews.remove', networkId, thoughtId, viewId, expectedVersion),
      moveToType: (networkId, thoughtId, viewId) =>
        invoke('thoughtCustomViews.moveToType', networkId, thoughtId, viewId),
    },
    properties: {
      get: (networkId, ownerType, ownerId) =>
        invoke('properties.get', networkId, ownerType, ownerId),
      // `side` — адрес стороны свойства-связи (0.14.1, требование 87039bc8).
      // Без его проброса main получал 5 аргументов, REST уходил без стороны,
      // и запись/удаление адресовали сторону по живым рёбрам/привязке —
      // у симметричного имени это чужая сторона (ошибка 45248206).
      set: (networkId, ownerType, ownerId, key, value, side, editDate) =>
        invoke('properties.set', networkId, ownerType, ownerId, key, value, side, editDate),
      remove: (networkId, ownerType, ownerId, key, side, editDate) =>
        invoke('properties.remove', networkId, ownerType, ownerId, key, side, editDate),
      // Полный набор пер-мысленного порядка внетиповых свойств (0.14.1,
      // контракт 27ed2b39): адресуется только мысль-владелец.
      reorder: (networkId, thoughtId, items) =>
        invoke('properties.reorder', networkId, thoughtId, items),
      // Кросс-сетевой резолв (задача 7849008a): см. EtnApi.properties.crossResolve.
      crossResolve: (networkId, ownerId, key) =>
        invoke('properties.crossResolve', networkId, ownerId, key),
    },
    propertyRegistry: {
      list: (networkId) => invoke('propertyRegistry.list', networkId),
      get: (networkId, id) => invoke('propertyRegistry.get', networkId, id),
      create: (networkId, input) => invoke('propertyRegistry.create', networkId, input),
      update: (networkId, id, input) => invoke('propertyRegistry.update', networkId, id, input),
      remove: (networkId, id) => invoke('propertyRegistry.remove', networkId, id),
      usage: (networkId, id) => invoke('propertyRegistry.usage', networkId, id),
    },
    comments: {
      list: (networkId, ownerType, ownerId) =>
        invoke('comments.list', networkId, ownerType, ownerId),
      create: (networkId, ownerType, ownerId, input) =>
        invoke('comments.create', networkId, ownerType, ownerId, input),
      createMulti: (networkId, targets, input) =>
        invoke('comments.createMulti', networkId, targets, input),
      get: (networkId, id) => invoke('comments.get', networkId, id),
      update: (networkId, id, input, expectedVersion) =>
        invoke('comments.update', networkId, id, input, expectedVersion),
      remove: (networkId, id, expectedVersion, editDate) =>
        invoke('comments.remove', networkId, id, expectedVersion, editDate),
      addTarget: (networkId, id, ownerType, ownerId, expectedVersion) =>
        invoke('comments.addTarget', networkId, id, ownerType, ownerId, expectedVersion),
      removeTarget: (networkId, id, ownerType, ownerId, expectedVersion) =>
        invoke('comments.removeTarget', networkId, id, ownerType, ownerId, expectedVersion),
    },
    tasks: {
      list: (networkId, query) => invoke('tasks.list', networkId, query),
      patch: (networkId, input) => invoke('tasks.patch', networkId, input),
    },
    reminders: {
      list: (networkId, query) => invoke('reminders.list', networkId, query),
      create: (networkId, input) => invoke('reminders.create', networkId, input),
      update: (networkId, id, input) => invoke('reminders.update', networkId, id, input),
      snooze: (networkId, id, until, occurrenceAt) =>
        invoke('reminders.snooze', networkId, id, until, occurrenceAt),
      dismiss: (networkId, id, occurrenceAt) =>
        invoke('reminders.dismiss', networkId, id, occurrenceAt),
      remove: (networkId, id) => invoke('reminders.remove', networkId, id),
    },
    attachments: {
      list: (networkId, ownerType, ownerId) =>
        invoke('attachments.list', networkId, ownerType, ownerId),
      get: (networkId, id) => invoke('attachments.get', networkId, id),
      add: (networkId, ownerType, ownerId, input) =>
        invoke('attachments.add', networkId, ownerType, ownerId, input),
      uploadFile: (networkId, ownerType, ownerId, input) =>
        invoke('attachments.uploadFile', networkId, ownerType, ownerId, input),
      update: (networkId, id, input) => invoke('attachments.update', networkId, id, input),
      getContent: (networkId, id) => invoke('attachments.getContent', networkId, id),
      updateContent: (networkId, id, input) =>
        invoke('attachments.updateContent', networkId, id, input),
      copy: (networkId, attachmentId, input) =>
        invoke('attachments.copy', networkId, attachmentId, input),
      addOwners: (networkId, id, input) => invoke('attachments.addOwners', networkId, id, input),
      removeOwner: (networkId, id, input) =>
        invoke('attachments.removeOwner', networkId, id, input),
      search: (networkId, query) => invoke('attachments.search', networkId, query),
      getUsage: (networkId, id) => invoke('attachments.getUsage', networkId, id),
    },
    admin: {
      listUsers: () => invoke('admin.listUsers'),
      createUser: (input) => invoke('admin.createUser', input),
      getUser: (id) => invoke('admin.getUser', id),
      updateUser: (id, fields, expectedVersion) =>
        invoke('admin.updateUser', id, fields, expectedVersion),
      removeUser: (id, expectedVersion) => invoke('admin.removeUser', id, expectedVersion),
      createUserKey: (id, label, maxWritesPerMinute) =>
        invoke('admin.createUserKey', id, label, maxWritesPerMinute),
      removeUserKey: (id, keyId) => invoke('admin.removeUserKey', id, keyId),
      listNetworks: () => invoke('admin.listNetworks'),
      removeNetwork: (id) => invoke('admin.removeNetwork', id),
      listAudit: (filters) => invoke('admin.listAudit', filters),
      getServerLanguage: () => invoke('admin.getServerLanguage'),
      setServerLanguage: (language) => invoke('admin.setServerLanguage', language),
    },
    me: {
      get: () => invoke('me.get'),
      update: (displayName) => invoke('me.update', displayName),
      listKeys: () => invoke('me.listKeys'),
      createKey: (label, maxWritesPerMinute) => invoke('me.createKey', label, maxWritesPerMinute),
      removeKey: (id) => invoke('me.removeKey', id),
      getSettings: () => invoke('me.getSettings'),
      setSetting: (key, value) => invoke('me.setSetting', key, value),
      getLanguageSettings: () => invoke('me.getLanguageSettings'),
      getWallpaper: (networkId) => invoke('me.getWallpaper', networkId),
      uploadWallpaper: (input) => invoke('me.uploadWallpaper', input),
      removeWallpaper: (networkId) => invoke('me.removeWallpaper', networkId),
    },
    locks: {
      acquire: (networkId, entityType, entityId) =>
        invoke('locks.acquire', networkId, entityType, entityId),
      release: (networkId, lockId) => invoke('locks.release', networkId, lockId),
      list: (networkId, filters) => invoke('locks.list', networkId, filters),
      clear: (networkId, userId) => invoke('locks.clear', networkId, userId),
    },
    realtime: {
      onEvent(cb) {
        const listener = (_event: unknown, payload: unknown): void => cb(payload);
        ipcRenderer.on('realtime:event', listener);
        return () => ipcRenderer.removeListener('realtime:event', listener);
      },
      onStatusChange(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as { networkId: string; status: string; detail?: string });
        ipcRenderer.on('realtime:status', listener);
        return () => ipcRenderer.removeListener('realtime:status', listener);
      },
      getStatuses: () => invoke('realtime.getStatuses'),
      getMaintenance: () => invoke('realtime.getMaintenance'),
      onMaintenance(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as { active: boolean; retry_after?: number; target_version?: string | null });
        ipcRenderer.on('realtime:maintenance', listener);
        return () => ipcRenderer.removeListener('realtime:maintenance', listener);
      },
      onStale(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as { networkId: string; lastSeq: number });
        ipcRenderer.on('realtime:stale', listener);
        return () => ipcRenderer.removeListener('realtime:stale', listener);
      },
      onNetworkLost(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as { networkId: string; reason: 'unauthorized' | 'not-found' });
        ipcRenderer.on('realtime:networkLost', listener);
        return () => ipcRenderer.removeListener('realtime:networkLost', listener);
      },
      /** Layer control frames (S11): the server switched this session's layer
       * (`layer.switched`, §12) or deleted the layer it was sitting on
       * (`layer.deleted`, §2.4) — both force a full resync. */
      onLayerControl(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(
            payload as {
              kind: 'switched' | 'deleted';
              networkId: string;
              layer: { id: string; title: string };
            },
          );
        ipcRenderer.on('realtime:layer', listener);
        return () => ipcRenderer.removeListener('realtime:layer', listener);
      },
      /** Кадры языка сокета (ADR daab6ac4 §3): `ready` при подключении и
       * `settings.language` при смене языка сети/сервера. */
      onLanguage(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(
            payload as {
              networkId: string;
              language: string;
              source: 'user' | 'network' | 'server';
            },
          );
        ipcRenderer.on('realtime:language', listener);
        return () => ipcRenderer.removeListener('realtime:language', listener);
      },
      /** Own-mutation flag (S11, 08-ui-spec.md §2.2): the write may have
       * created a layer shadow row — the renderer refreshes the override
       * marking right away (B1: the realtime event also arrives, but later). */
      onSelfMutated(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as { networkId: string });
        ipcRenderer.on('realtime:selfmut', listener);
        return () => ipcRenderer.removeListener('realtime:selfmut', listener);
      },
      /**
       * Renderer `window.online` → main force-reconnects the realtime pool
       * (defect 7f4cef31). One-way, fire-and-forget.
       */
      notifyOnline() {
        ipcRenderer.send('etn:realtime:online');
      },
    },
    ui: {
      getState: (networkId, key) => invoke('ui.getState', networkId, key),
      setState: (networkId, key, value) => invoke('ui.setState', networkId, key, value),
      draftSave: (input) => invoke('ui.draftSave', input),
      draftList: (networkId, filter) => invoke('ui.draftList', networkId, filter),
      draftDelete: (id) => invoke('ui.draftDelete', id),
      draftSetStatus: (id, status) => invoke('ui.draftSetStatus', id, status),
    },
    deepLink: {
      /**
       * Subscribe to `etn://open?net=<id>&thought=<id>` (или `…&publication=<id>`)
       * deep links dispatched by the main process (task R11; публикации — 0.11.1,
       * задача 3275fd8d). The callback receives the parsed payload.
       */
      onDeepLink(cb) {
        const listener = (_event: unknown, payload: unknown): void =>
          cb(payload as DeepLinkPayload);
        ipcRenderer.on('etn:deep-link', listener);
        return () => ipcRenderer.removeListener('etn:deep-link', listener);
      },
      /**
       * Готовность слушателя (ошибка d8b81425): main сливает буфер холодных
       * deep-link'ов только после этого сигнала.
       */
      signalReady() {
        ipcRenderer.send('etn:deep-link-ready');
      },
    },
    meta: {
      get: (key) => invoke('meta.get', key),
      set: (key, value) => invoke('meta.set', key, value),
    },
    history: {
      list: (profileId, networkId, tabId, limit) =>
        invoke('history.list', profileId, networkId, tabId, limit),
      push: (profileId, networkId, tabId, thoughtId) =>
        invoke('history.push', profileId, networkId, tabId, thoughtId),
      rotate: (oldId, newId, tabId) => invoke('history.rotate', oldId, newId, tabId),
      remove: (thoughtId, tabId) => invoke('history.remove', thoughtId, tabId),
      clear: (tabId) => invoke('history.clear', tabId),
    },
    tabs: {
      list: () => invoke('tabs.list'),
      open: (networkId) => invoke('tabs.open', networkId),
      activate: (tabId) => invoke('tabs.activate', tabId),
      close: (tabId) => invoke('tabs.close', tabId),
      reorder: (orderedIds) => invoke('tabs.reorder', orderedIds),
      updateState: (tabId, partial) => invoke('tabs.updateState', tabId, partial),
    },
    layers: {
      list: (networkId) => invoke('layers.list', networkId),
      create: (networkId, input) => invoke('layers.create', networkId, input),
      update: (networkId, layerId, changes, expectedVersion) =>
        invoke('layers.update', networkId, layerId, changes, expectedVersion),
      remove: (networkId, layerId, cascade) => invoke('layers.remove', networkId, layerId, cascade),
      select: (networkId, layerId) => invoke('layers.select', networkId, layerId),
      merge: (networkId, layerId, tables) => invoke('layers.merge', networkId, layerId, tables),
      mergeThought: (networkId, layerId, thoughtId, mode) =>
        invoke('layers.mergeThought', networkId, layerId, thoughtId, mode),
      discardThought: (networkId, layerId, thoughtId) =>
        invoke('layers.discardThought', networkId, layerId, thoughtId),
      diff: (networkId, layerId) => invoke('layers.diff', networkId, layerId),
      diffPage: (networkId, layerId, options) =>
        invoke('layers.diffPage', networkId, layerId, options),
      thoughtDiff: (networkId, layerId, thoughtId) =>
        invoke('layers.thoughtDiff', networkId, layerId, thoughtId),
      conflicts: (networkId, layerId) => invoke('layers.conflicts', networkId, layerId),
    },
    system: {
      appInfo: () => invoke('system.appInfo'),
      // Фон окна под применённую тему (ревизия задачи 0e4a52cd): renderer
      // вычисляет `--bg` темы и просит main перекрасить фон без перезапуска.
      setWindowBackground: (color: string) => invoke('system.setWindowBackground', color),
      // Язык системного окружения для первого запуска (задача e6374cd1).
      preferredLanguage: () => invoke('system.preferredLanguage'),
      readClipboard: () => invoke('system.readClipboard'),
      // Экспорт таймлапса (задача de752e56): снимок страницы, запись
      // изображения в буфер и сохранение файла через диалог ОС.
      capturePage: () => invoke('system.capturePage'),
      writeClipboardImage: (pngDataUrl: string) =>
        invoke('system.writeClipboardImage', pngDataUrl),
      saveBinaryFile: (request: SaveBinaryFileRequest) =>
        invoke('system.saveBinaryFile', request),
      health: () => invoke('system.health'),
      version: () => invoke('system.version'),
      // Обновление сервера (задача ca26c59d): снимок кеша, проверка канала,
      // запуск задания и чтение прогресса. Права проверяет сервер.
      getServerUpdate: () => invoke('system.getServerUpdate'),
      checkServerUpdate: () => invoke('system.checkServerUpdate'),
      applyServerUpdate: (targetVersion: string) =>
        invoke('system.applyServerUpdate', targetVersion),
      getServerUpdateProgress: () => invoke('system.getServerUpdateProgress'),
      export: (networkId, request) => invoke('system.export', networkId, request),
      getJob: (jobId) => invoke('system.getJob', jobId),
      downloadExport: (
        jobId: string,
        suggestedFilename: string,
        targetPath?: string,
        labels?: DialogLabels,
      ) => invoke('system.downloadExport', jobId, suggestedFilename, targetPath, labels),
      pickSavePath: (
        suggestedFilename: string,
        defaultExt: string,
        labels: DialogLabels,
      ) => invoke('system.pickSavePath', suggestedFilename, defaultExt, labels),
      importEtnx: (
        networkId: string,
        parentThoughtId: string,
        filePath: string,
        slices?: {
          include_types?: boolean;
          include_attachments?: boolean;
          include_chronology?: boolean;
        },
      ) => invoke('system.importEtnx', networkId, parentThoughtId, filePath, slices),
      pickArchiveFile: (labels) => invoke('system.pickArchiveFile', labels),
      pickImage: (options, labels) => invoke('system.pickImage', options, labels),
      pickFile: (labels) => invoke('system.pickFile', labels),
      openPath: (filePath: string) => invoke('system.openPath', filePath),
      openAttachmentFile: (filePath: string) => invoke('system.openAttachment', filePath),
      openExternal: (url: string) => invoke('system.openExternal', url),
      openClientUpdatePage: (url: string) => invoke('system.openClientUpdatePage', url),
      // --- file journals (task f051bf95) ---
      getClientLogState: () => invoke('system.getClientLogState'),
      setClientLogging: (enabled: boolean) => invoke('system.setClientLogging', enabled),
      openClientLog: () => invoke('system.openClientLog'),
      deleteClientLogs: () => invoke('system.deleteClientLogs'),
      getServerLogging: () => invoke('system.getServerLogging'),
      setServerLogging: (enabled: boolean) => invoke('system.setServerLogging', enabled),
      downloadServerLog: (
        filename?: string,
        savePath?: string,
        labels?: DialogLabels,
      ) => invoke('system.downloadServerLog', filename, savePath, labels),
      openServerLog: () => invoke('system.openServerLog'),
      deleteServerLogs: () => invoke('system.deleteServerLogs'),
    },
    /**
     * Milestone-event bridge into the client file journal (task f051bf95):
     * fire-and-forget, no invoke contract — main writes it as one INFO line
     * (only while the journal flag is on, `data` truncated to ~200 chars).
     */
    logEvent(name: string, data?: unknown): void {
      ipcRenderer.send('etn:log-event', { name, data });
    },
  };
}

contextBridge.exposeInMainWorld('etn', buildApi());
