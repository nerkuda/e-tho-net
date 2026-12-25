/**
 * Typed access to the preload bridge. `window.etn` is declared in
 * `src/env.d.ts`; this module re-exports it under a short name for the
 * renderer — the renderer never touches the network directly.
 *
 * IMPORTANT: the export is a **live Proxy** that reads `window.etn` on every
 * property access, not a snapshot taken at module-import time. In Vite dev
 * (ESM, lazy module evaluation) a static `export const etn = window.etn` can
 * capture `undefined` if this module is evaluated a tick before the
 * `contextBridge` exposes the API; the Proxy sidesteps that race entirely.
 *
 * The public surface is the renderer-facing {@link EtnApi}. The raw bridge is
 * {@link EtnBridgeApi} — it differs in the cancellable `structures.query` /
 * `queryIds` (ошибка b7cbd0e0): `AbortSignal` is a host object and does NOT
 * survive `contextBridge` argument serialization (it arrives in preload as an
 * empty `{}`). So the `abort` listener lives HERE, in the renderer context
 * where the signal is real, and only a primitive `requestId` crosses the
 * bridge; `cancelRequest(requestId)` is a fire-and-forget message to main.
 * This module is where the two shapes are adapted, so every call site keeps
 * the stable `structures.query(networkId, request, { signal })` signature.
 *
 * The `typeof window` guard keeps the module importable from Node unit tests.
 */

import { EtnError } from '@etn/shared';

import { signalOwnerActivityChanged } from './live/index.js';
import { currentTimelapseEditDate, withTimelapseEditDate } from './edit-date-context.js';

import {
  isIpcErrorEnvelope,
  type IpcErrorEnvelope,
} from '../../main/ipc/contract.js';
import type { EtnApi, EtnBridgeApi } from '../../main/ipc/contract.js';

/**
 * Восстановить ошибку из {@link IpcErrorEnvelope} в КОНТЕКСТЕ RENDERER
 * (ошибка f14962ca). `contextBridge` теряет кастомные свойства ошибок, поэтому
 * `EtnError` c `code`/`details` собирается здесь: только в этом контексте
 * `instanceof EtnError` и `err.details` снова работают для UI-веток (диалог
 * подтверждения смены родителя, `LOCKED`, `VERSION_CONFLICT`).
 */
function reviveIpcError(error: IpcErrorEnvelope['error']): Error {
  if (error.code !== undefined) {
    return new EtnError(error.code, error.message, error.details, error.request_id);
  }
  const revived = new Error(error.message);
  if (error.name !== '') revived.name = error.name;
  return revived;
}

/** Конверт ошибки превратить в брошенную ошибку; обычный результат — как есть. */
function unwrapIpcResult<T>(value: T): T {
  if (isIpcErrorEnvelope(value)) throw reviveIpcError(value.error);
  return value;
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Обернуть метод неймспейса моста так, чтобы результат был очищен от конверта
 * ошибок: main отдаёт отказ плоским объектом ({@link IpcErrorEnvelope}), а
 * renderer бросает восстановленный `EtnError`.
 */
function reviveNamespaceResult(
  target: object,
  method: (...args: unknown[]) => unknown,
): (...args: unknown[]) => unknown {
  return (...args: unknown[]): unknown => {
    const result = method.apply(target, args);
    return isThenable(result) ? result.then(unwrapIpcResult) : result;
  };
}

/**
 * Построить фасад неймспейса моста — ОТДЕЛЬНЫЙ plain-объект, а НЕ Proxy
 * поверх contextBridge-объекта (ошибка f14962ca).
 *
 * `contextBridge` отдаёт неймспейсы как объекты с read-only non-configurable
 * data-свойствами. Proxy поверх такого объекта, чей `get` возвращает новую
 * обёртку функции, нарушает инвариант Proxy (для read-only non-configurable
 * data-свойства trap обязан вернуть ИСХОДНОЕ значение) — renderer падает с
 * `TypeError: 'get' on proxy: property 'onDeepLink' is a read-only and
 * non-configurable data property…` ещё до монтирования UI. Юнит-шимы на
 * plain-объектах этот инвариант не воспроизводят и дефект не ловят.
 *
 * Поэтому фасад собирается явно: собственные ключи моста копируются в новый
 * объект, функции оборачиваются восстановлением `EtnError`, остальные значения
 * прокидываются как есть. Новый объект не несёт чужих инвариантов, поэтому
 * подмена функций безопасна.
 */
function withIpcErrorRevival<T extends object>(target: T): T {
  const facade: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(target)) {
    const value = (target as Record<PropertyKey, unknown>)[key];
    facade[key] =
      typeof value === 'function'
        ? reviveNamespaceResult(target, value as (...args: unknown[]) => unknown)
        : value;
  }
  return facade as T;
}

/**
 * Resolves the current `window.etn` lazily. `lib/etn.ts` is imported by the
 * renderer modules as well as Node unit tests; the renderer always has
 * `window` defined (preload runs first), but the test harness may not.
 * Looking up `window` on every property access keeps the Proxy correct in
 * both worlds without imposing a load-order constraint on the test
 * bootstrap.
 */
function readWindow(): { etn?: EtnBridgeApi } | null {
  if (typeof window === 'undefined') {
    return (globalThis as { etn?: EtnBridgeApi }).etn !== undefined
      ? (globalThis as unknown as { etn?: EtnBridgeApi })
      : null;
  }
  return window as unknown as { etn?: EtnBridgeApi };
}

/**
 * Renderer-side adapter for the cancellable bridge calls (требование
 * ebed4980, ошибка b7cbd0e0). Registers the `abort` listener on the REAL
 * signal here and hands the bridge a primitive `requestId`; on abort it calls
 * `cancel(requestId)`. Without a signal the call stays uncancellable and no
 * `requestId` is sent. After the promise settles the listener is removed, so a
 * late abort does not fire a stale cancellation.
 */
function callCancellable<T>(
  call: (requestId: string | undefined) => Promise<T>,
  cancel: (requestId: string) => void,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return call(undefined);
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  const requestId = crypto.randomUUID();
  const onAbort = (): void => cancel(requestId);
  signal.addEventListener('abort', onAbort, { once: true });
  return call(requestId).finally(() => signal.removeEventListener('abort', onAbort));
}

/**
 * Builds the renderer-facing `structures` facade from the raw bridge: the
 * cancellable methods get the signal→requestId adapter, the rest pass through
 * unchanged.
 */
function structuresFacade(bridge: EtnBridgeApi): EtnApi['structures'] {
  return {
    query: (networkId, request, options) =>
      callCancellable(
        (requestId) => bridge.structures.query(networkId, request, requestId),
        (requestId) => bridge.cancelRequest(requestId),
        options?.signal,
      ),
    queryIds: (networkId, request, options) =>
      callCancellable(
        (requestId) => bridge.structures.queryIds(networkId, request, requestId),
        (requestId) => bridge.cancelRequest(requestId),
        options?.signal,
      ),
    hierarchy: (networkId, thoughtId, query) =>
      bridge.structures.hierarchy(networkId, thoughtId, query),
    edges: (networkId, ids, showInactive, linkFilter) =>
      bridge.structures.edges(networkId, ids, showInactive, linkFilter),
  };
}

/**
 * Строит renderer-фасад внетиповых/типовых отборов: `run` получает сигнал
 * отмены (ошибка 6d78ccab) — тот же адаптер, что у «Структур»
 * ({@link callCancellable}), остальные методы идут через восстановление
 * `EtnError`.
 */
/**
 * Сообщить слою, что активность владельца сдвинута локальной записью
 * (ошибка 90d40f50). Адресат — редактор, открытый на этом владельце: он
 * перечитает поля авторства для вкладки «Метаданные» через
 * `refreshEditorOwnerMeta`. Чужие владельцы отсекаются проверкой контекста.
 */
function emitOwnerActivity(ownerType: unknown, ownerId: unknown): void {
  if (
    (ownerType === 'thought' || ownerType === 'link') &&
    typeof ownerId === 'string' &&
    ownerId !== ''
  ) {
    signalOwnerActivityChanged(ownerType, ownerId);
  }
}

/**
 * Разослать сигнал активности по владельцам комментария: полный список целей
 * ответа (`targets`) плюс первичный владелец; `extra` — адрес из аргументов
 * вызова (`create`, `addTarget`, `removeTarget`, входные `targets`). Повторы
 * схлопываются; ошибочный/отсутствующий результат просто не даёт сигналов.
 */
function emitCommentActivity(
  comment: unknown,
  extra: ReadonlyArray<{ ownerType: unknown; ownerId: unknown }> = [],
): void {
  const seen = new Set<string>();
  const emit = (ownerType: unknown, ownerId: unknown): void => {
    if (
      (ownerType !== 'thought' && ownerType !== 'link') ||
      typeof ownerId !== 'string' ||
      ownerId === ''
    ) {
      return;
    }
    const key = `${ownerType}|${ownerId}`;
    if (seen.has(key)) return;
    seen.add(key);
    signalOwnerActivityChanged(ownerType, ownerId);
  };
  if (typeof comment === 'object' && comment !== null) {
    const value = comment as { owner_type?: unknown; owner_id?: unknown; targets?: unknown };
    if (Array.isArray(value.targets)) {
      for (const target of value.targets) {
        if (typeof target === 'object' && target !== null) {
          const item = target as { owner_type?: unknown; owner_id?: unknown };
          emit(item.owner_type, item.owner_id);
        }
      }
    }
    emit(value.owner_type, value.owner_id);
  }
  for (const item of extra) emit(item.ownerType, item.ownerId);
}

/**
 * Фасад комментариев: восстановление `EtnError` + локальный сигнал активности
 * владельца после успешной записи (ошибка 90d40f50). `remove` возвращает
 * `void` без целей — явный эмит у вызывающего (экран «Дневник»/хроно-вкладка).
 */
function commentsFacade(bridge: EtnBridgeApi): EtnApi['comments'] {
  if (typeof bridge.comments === 'function') {
    // Юнит-заглушки моста — callable Proxy: динамические свойства (resolve и
    // прочие) не перечисляются Reflect.ownKeys, поэтому spread их теряет.
    return bridge.comments as unknown as EtnApi['comments'];
  }
  const base = withIpcErrorRevival(bridge.comments);
  return {
    ...base,
    create: (networkId, ownerType, ownerId, input) =>
      base
        .create(networkId, ownerType, ownerId, withTimelapseEditDate(input))
        .then((comment) => {
          emitCommentActivity(comment, [{ ownerType, ownerId }]);
          return comment;
        }),
    createMulti: (networkId, targets, input) =>
      base.createMulti(networkId, targets, withTimelapseEditDate(input)).then((comment) => {
        emitCommentActivity(
          comment,
          targets.map((target) => ({ ownerType: target.owner_type, ownerId: target.owner_id })),
        );
        return comment;
      }),
    update: (networkId, id, input, expectedVersion) =>
      base.update(networkId, id, withTimelapseEditDate(input), expectedVersion).then((comment) => {
        emitCommentActivity(comment);
        return comment;
      }),
    remove: (networkId, id, expectedVersion) => {
      const editDate = currentTimelapseEditDate();
      return editDate === null
        ? base.remove(networkId, id, expectedVersion)
        : base.remove(networkId, id, expectedVersion, editDate);
    },
    addTarget: (networkId, id, ownerType, ownerId, expectedVersion) =>
      base.addTarget(networkId, id, ownerType, ownerId, expectedVersion).then((comment) => {
        emitCommentActivity(comment, [{ ownerType, ownerId }]);
        return comment;
      }),
    removeTarget: (networkId, id, ownerType, ownerId, expectedVersion) =>
      base.removeTarget(networkId, id, ownerType, ownerId, expectedVersion).then((comment) => {
        // Удалённый владелец мог не попасть в targets ответа — берём из аргументов.
        emitCommentActivity(comment, [{ ownerType, ownerId }]);
        return comment;
      }),
  };
}

/** Фасад задач: `patch` несёт ревизии комментариев — сигнал по их целям. */
function tasksFacade(bridge: EtnBridgeApi): EtnApi['tasks'] {
  if (typeof bridge.tasks === 'function') {
    return bridge.tasks as unknown as EtnApi['tasks'];
  }
  const base = withIpcErrorRevival(bridge.tasks);
  return {
    ...base,
    patch: (networkId, input) =>
      base.patch(networkId, input).then((result) => {
        for (const revision of result.revisions ?? []) emitCommentActivity(revision);
        return result;
      }),
  };
}

/** Фасад свойств: `set`/`remove` меняют активность владельца из аргументов. */
function propertiesFacade(bridge: EtnBridgeApi): EtnApi['properties'] {
  if (typeof bridge.properties === 'function') {
    return bridge.properties as unknown as EtnApi['properties'];
  }
  const base = withIpcErrorRevival(bridge.properties);
  return {
    ...base,
    set: (networkId, ownerType, ownerId, key, value, side) => {
      const editDate = currentTimelapseEditDate();
      const call =
        editDate === null
          ? base.set(networkId, ownerType, ownerId, key, value, side)
          : base.set(networkId, ownerType, ownerId, key, value, side, editDate);
      return call.then(() => {
        emitOwnerActivity(ownerType, ownerId);
      });
    },
    remove: (networkId, ownerType, ownerId, key, side) => {
      const editDate = currentTimelapseEditDate();
      const call =
        editDate === null
          ? base.remove(networkId, ownerType, ownerId, key, side)
          : base.remove(networkId, ownerType, ownerId, key, side, editDate);
      return call.then(() => {
        emitOwnerActivity(ownerType, ownerId);
      });
    },
  };
}

/**
 * Фасад мыслей: дата правки истории из таймлапса (ADR 5f1e4ad0) подмешивается
 * в тело create/update/batch, пока активен вид «Таймлапс»; на других видах
 * вход уходит как есть.
 */
function thoughtsFacade(bridge: EtnBridgeApi): EtnApi['thoughts'] {
  if (typeof bridge.thoughts === 'function') {
    return bridge.thoughts as unknown as EtnApi['thoughts'];
  }
  const base = withIpcErrorRevival(bridge.thoughts);
  return {
    ...base,
    create: (networkId, input) => base.create(networkId, withTimelapseEditDate(input)),
    update: (networkId, id, input, expectedVersion) =>
      base.update(networkId, id, withTimelapseEditDate(input), expectedVersion),
    batch: (networkId, input) => base.batch(networkId, withTimelapseEditDate(input)),
  };
}

/** Фасад связей: та же дата правки истории в теле PATCH. */
function linksFacade(bridge: EtnBridgeApi): EtnApi['links'] {
  if (typeof bridge.links === 'function') {
    return bridge.links as unknown as EtnApi['links'];
  }
  const base = withIpcErrorRevival(bridge.links);
  return {
    ...base,
    update: (networkId, id, input, expectedVersion) =>
      base.update(networkId, id, withTimelapseEditDate(input), expectedVersion),
  };
}

function thoughtTypeViewsFacade(bridge: EtnBridgeApi): EtnApi['thoughtTypeViews'] {
  if (typeof bridge.thoughtTypeViews === 'function') {
    return bridge.thoughtTypeViews as unknown as EtnApi['thoughtTypeViews'];
  }
  const base = withIpcErrorRevival(bridge.thoughtTypeViews);
  return {
    ...base,
    run: (networkId, thoughtId, viewName, opts, options) =>
      callCancellable(
        (requestId) => bridge.thoughtTypeViews.run(networkId, thoughtId, viewName, opts, requestId),
        (requestId) => bridge.cancelRequest(requestId),
        options?.signal,
      ).then(unwrapIpcResult),
  };
}

export const etn: EtnApi = new Proxy(
  // The target is never actually read — every access forwards to `window.etn`.
  {} as EtnApi,
  {
    get(_target, prop: string) {
      const w = readWindow();
      const api = w?.etn;
      if (!api) {
        throw new Error(
          `window.etn is not available yet (accessed .${prop} too early). ` +
            'Ensure the preload script has loaded.',
        );
      }
      if (prop === 'structures') return withIpcErrorRevival(structuresFacade(api));
      if (prop === 'thoughts') return thoughtsFacade(api);
      if (prop === 'links') return linksFacade(api);
      if (prop === 'thoughtTypeViews') return thoughtTypeViewsFacade(api);
      if (prop === 'comments') return commentsFacade(api);
      if (prop === 'tasks') return tasksFacade(api);
      if (prop === 'properties') return propertiesFacade(api);
      const value = (api as unknown as Record<string, unknown>)[prop];
      // Неймспейсы оборачиваем, чтобы их методы восстанавливали `EtnError`
      // из конверта ошибки (f14962ca); скаляры/промисы без обёртки отдаём как есть.
      if (typeof value === 'function') return value;
      return typeof value === 'object' && value !== null
        ? withIpcErrorRevival(value as object)
        : value;
    },
  },
) as EtnApi;
