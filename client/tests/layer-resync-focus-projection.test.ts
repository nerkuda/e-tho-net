/**
 * Регресс-гейт ошибки 101f8831 — «Слой запросов повторно проецирует
 * неизменённый ответ фокуса — два лишних полных рендера холста».
 *
 * Подписчик активной окрестности (`activateFocusQuery`, `lib/layer-resync.ts`)
 * получает уведомление реестра на КАЖДОЕ изменение статуса записи. Инвалидация
 * (`invalidateQueries`) уведомляет подписчиков со статусом `stale` и теми же
 * данными, затем `startFetch` — со статусом `loading`; `subscribeQuery` зовёт
 * слушателя ещё и сразу при подписке. Без гарда `applyFocusResponse`
 * безусловно проецирует `state.data` в store: `store.update` уведомляет ВСЕХ
 * подписчиков, холст делает полную пересборку расклада по данным, которых не
 * менялось, а заодно откатывает локальный порядок зоны (оптимистичная запись
 * перестановки), снова и снова запускает инициализацию ручного порядка.
 *
 * Гейт держит три ветки:
 *   1. повторное уведомление с ТЕМ ЖЕ объектом ответа (`stale`/`loading`) не
 *      проецируется: ни уведомления store, ни отката локального `zoneOrder`;
 *   2. новые данные (другой объект) проецируются ровно один раз и обновляют
 *      `zoneOrder`;
 *   3. повторная проекция не заново запускает `ensureManualPositionsInitialized`
 *      (иначе на каждое `stale` уходила бы ещё одна запись `setFocusOrder`).
 *
 * Мутации (каждая обязана краснить этот файл):
 *   A. снять гард в `applyFocusResponse` → красные кейсы 1 и 2 (2 уведомления
 *      store, откат `zoneOrder`, две лишние записи `setFocusOrder`);
 *   B. гард «пропускать всегда» (`if (true) return`) → красные все три кейса:
 *      проекция не выполняется вовсе — падает `activateAndLoad` («первый ответ
 *      спроецирован в store»), новые данные тоже не попадают в store.
 *
 * Тест гоняет РЕАЛЬНЫЕ `lib/layer-resync.ts` и слой запросов на подставном
 * мосте `window.etn`: fetcher `focus:@id` висит на гейте, поэтому `stale` и
 * `loading` наблюдаются отдельно от свежего ответа.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { FocusNeighbor, FocusResponse, Thought } from '@etn/shared';

const NETWORK = '00000000-0000-4000-8000-0000000000aa';
const TYPE_ID = '00000000-0000-4000-8000-000000000010';
const FOCUS = '00000000-0000-4000-8000-0000000001f0';
const CHILD_A = '00000000-0000-4000-8000-0000000001a1';
const CHILD_B = '00000000-0000-4000-8000-0000000001b1';
const CHILD_C = '00000000-0000-4000-8000-0000000001c1';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function thought(id: string, title: string): Thought {
  return {
    id,
    title,
    type_id: TYPE_ID,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    synonyms: [],
    version: 1,
    created_at: '2026-12-12T00:00:00.000Z',
    updated_at: '2026-12-12T00:00:00.000Z',
  };
}

function neighbor(id: string, position: number | null): FocusNeighbor {
  return {
    id,
    title: `Сосед ${id.slice(-2)}`,
    type_id: TYPE_ID,
    icon: null,
    active: true,
    link_id: `link-${id}`,
    link_type_id: null,
    link_active: true,
    link_marked_for_deletion: false,
    has_incoming: false,
    has_outgoing: false,
    manual_position: position,
  };
}

/** Ответ фокуса с детьми в заданном порядке и сортировкой зоны. */
function focusResponse(
  children: string[],
  sort: 'alpha' | 'manual' = 'alpha',
  positions: Array<number | null> = children.map(() => null),
): FocusResponse {
  return {
    focused: thought(FOCUS, 'Фокус'),
    parents: [],
    children: children.map((id, index) => neighbor(id, positions[index] ?? null)),
    siblings: [],
    edges: [],
    sorts: {
      parents: { sort: 'alpha', order: 'asc' },
      children: { sort, order: 'asc' },
      siblings: { sort: 'alpha', order: 'asc' },
    },
  };
}

/** Отложенные ответы fetcher'а `focus:@id` — по одному на перезапрос. */
let gates: Array<Deferred<FocusResponse>> = [];
/** Число вызовов `thoughts.focus` (запросов в сеть). */
let focusCalls = 0;
/** Записи `user_focus_order` — аргументы `setFocusOrder`. */
let orderWrites: Array<{ dir: string; ids: string[] }> = [];

/** Подставной мост `window.etn`: ответ фокуса висит до ручного разрешения. */
function installEtnBridge(): void {
  const api: any = {
    thoughts: {
      focus: () => {
        focusCalls += 1;
        const gate = deferred<FocusResponse>();
        gates.push(gate);
        return gate.promise;
      },
      setFocusOrder: async (
        _networkId: string,
        _focusId: string,
        input: { dir: string; ordered_ids: string[] },
      ) => {
        orderWrites.push({ dir: input.dir, ids: [...input.ordered_ids] });
      },
    },
  };
  (globalThis as any).etn = api;
  (globalThis as any).window = { etn: api };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

type ResyncModule = typeof import('../src/renderer/lib/layer-resync.js');
type RegistryModule = typeof import('../src/renderer/lib/live/query-registry.js');
type QueryKeys = typeof import('../src/renderer/lib/live/query-keys.js').queryKeys;
type StateModule = typeof import('../src/renderer/state.js');

let resync: ResyncModule;
let registry: RegistryModule;
let queryKeys: QueryKeys;
let store: StateModule['store'];

async function prepare(): Promise<void> {
  gates = [];
  focusCalls = 0;
  orderWrites = [];
  installEtnBridge();
  resync = await import('../src/renderer/lib/layer-resync.js');
  registry = await import('../src/renderer/lib/live/query-registry.js');
  ({ queryKeys } = await import('../src/renderer/lib/live/query-keys.js'));
  const state = await import('../src/renderer/state.js');
  store = state.store;
  resync.deactivateFocusQuery();
  resync.resetZoneOrderTrackingForTests();
  registry.resetQueryRegistry();
  store.resetNetwork();
  store.update({
    screen: 'workspace',
    networkId: NETWORK,
    focus: null,
  } as any);
}

/**
 * Поднять активную подписку на `FOCUS` и отдать первый ответ. Возвращает
 * объект ответа, уже лежащий в store (подписчик спроецировал его).
 */
async function activateAndLoad(response: FocusResponse): Promise<FocusResponse> {
  resync.activateFocusQuery(NETWORK, FOCUS);
  await flush();
  assert.equal(gates.length, 1, 'подписка запустила запрос окрестности');
  gates[0]!.resolve(response);
  await flush();
  assert.equal(store.state.focus, response, 'первый ответ спроецирован в store');
  return response;
}

/** Наблюдатель уведомлений store: считает вызовы между двумя точками. */
function countNotifications(): { count: () => number; stop: () => void } {
  let count = 0;
  const unsub = store.subscribe(() => {
    count += 1;
  });
  return { count: () => count, stop: unsub };
}

beforeEach(async () => {
  await prepare();
});

describe('101f8831: подписчик фокуса не проецирует неизменённый ответ', () => {
  it('stale/loading с тем же объектом: ни уведомления store, ни отката локального порядка', async () => {
    const first = await activateAndLoad(focusResponse([CHILD_A, CHILD_B, CHILD_C]));
    // Пользователь переставил зону: local optimistic запись (drag-cloud.ts)
    // обновила порядок до подтверждения сервером.
    store.update({ zoneOrder: { parents: [], children: [CHILD_C, CHILD_A, CHILD_B] } });

    const seen = countNotifications();
    try {
      // Локальная инвалидация (scheduleRefresh после перестановки): stale →
      // loading; оба уведомления несут ТОТ ЖЕ объект данных.
      registry.invalidateQueries(queryKeys.focus(FOCUS), registry.LOCAL_CAUSE);
      await flush();
    } finally {
      seen.stop();
    }

    assert.equal(focusCalls, 2, 'перезапрос окрестности действительно ушёл в сеть');
    assert.deepEqual(
      {
        notifications: seen.count(),
        focus: store.state.focus === first ? 'тот же объект' : 'объект заменён',
        zoneOrder: store.state.zoneOrder.children,
      },
      { notifications: 0, focus: 'тот же объект', zoneOrder: [CHILD_C, CHILD_A, CHILD_B] },
      'повторная проекция неизменённого ответа не должна уведомлять store (лишний полный рендер холста) и откатывать локальный порядок зоны',
    );

    // Новые данные (сервер подтвердил порядок) — проекция ровно один раз.
    const fresh = focusResponse([CHILD_C, CHILD_A, CHILD_B]);
    const freshSeen = countNotifications();
    try {
      gates[1]!.resolve(fresh);
      await flush();
    } finally {
      freshSeen.stop();
    }
    assert.equal(freshSeen.count(), 1, 'новые данные дают одно уведомление store — один рендер');
    assert.equal(store.state.focus, fresh, 'новый объект ответа спроецирован');
    assert.deepEqual(store.state.zoneOrder.children, [CHILD_C, CHILD_A, CHILD_B]);
  });

  it('повторное уведомление не перезапускает инициализацию ручного порядка', async () => {
    // Зона в ручной сортировке, позиции у соседей ещё не проставлены —
    // первый ответ запускает `ensureManualPositionsInitialized`.
    const first = focusResponse([CHILD_A, CHILD_B], 'manual', [null, null]);
    await activateAndLoad(first);
    await flush();
    assert.equal(orderWrites.length, 1, 'инициализация порядка записана один раз');
    assert.deepEqual(orderWrites[0], { dir: 'children', ids: [CHILD_A, CHILD_B] });

    const seen = countNotifications();
    try {
      registry.invalidateQueries(queryKeys.focus(FOCUS), registry.LOCAL_CAUSE);
      await flush();
      // Дать отработать возможной повторной инициализации.
      await flush();
    } finally {
      seen.stop();
    }

    assert.deepEqual(
      { notifications: seen.count(), orderWrites: orderWrites.length },
      { notifications: 0, orderWrites: 1 },
      'stale/loading не уведомляют store и не шлют ещё одну запись user_focus_order',
    );
  });

  it('publishFocusResponse при активной подписке проецирует свежий ответ один раз', async () => {
    await activateAndLoad(focusResponse([CHILD_A]));
    const fresh = focusResponse([CHILD_A, CHILD_B]);

    const seen = countNotifications();
    try {
      // setQueryData уведомляет подписчика синхронно; собственная проверка
      // publishFocusResponse не должна дать ВТОРУЮ проекцию.
      resync.publishFocusResponse(fresh);
      await flush();
    } finally {
      seen.stop();
    }

    assert.equal(seen.count(), 1, 'свежий ответ даёт ровно одно уведомление store');
    assert.equal(store.state.focus, fresh, 'свежий ответ спроецирован');
    assert.deepEqual(store.state.zoneOrder.children, [CHILD_A, CHILD_B]);
  });
});
