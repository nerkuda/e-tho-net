/**
 * Гейт ошибки 9f2bbf95 «Быстрая перестановка в зоне может быть перезаписана
 * асинхронной инициализацией ручного порядка».
 *
 * Симптом: зона только что переведена в ручную сортировку прямым REST (у
 * соседей `manual_position === null`). Клиент, получив окрестность фокуса,
 * асинхронно проставляет `user_focus_order` по СВОЕМУ снимку
 * (`ensureManualPositionsInitialized`, `lib/layer-resync.ts`). Пользователь тем
 * же временем жмёт `Ctrl+Shift+↑/↓` (или тащит облачко) — обе записи полные
 * (`setFocusOrder` — замена, 02-data-model.md §3.10.4), и запоздавшая
 * инициализация откатывает только что выполненную перестановку.
 *
 * Гейт пиннит согласование записей порядка зоны в `lib/layer-resync.ts`:
 *   1. запись инициализации и явная запись одной зоны не идут параллельно —
 *      явная встаёт в очередь ЗА инициализацией, а не обгоняет её;
 *   2. зона, которую пользователь переставил явно, инициализацией больше не
 *      трогается (позиции уже проставлены явной записью);
 *   3. сбой инициализации не блокирует очередь — следующая явная запись уходит;
 *   4. согласование по зоне, а не по фокусу: `parents` и `children` независимы.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

interface WriteCall {
  dir: 'parents' | 'children';
  ids: string[];
  resolve: () => void;
  reject: (error: unknown) => void;
}

let writes: WriteCall[];

/** Запись порядка по индексу (strict-индексация: отсутствие — ошибка теста). */
function writeAt(index: number): WriteCall {
  const call = writes[index];
  assert.ok(call !== undefined, `нет записи порядка #${index}`);
  return call;
}

/**
 * Подставной мост: `thoughts.setFocusOrder` складывает вызов и висит до
 * ручного разрешения — так воспроизводится «медленная инициализация».
 */
function installFakeApi(): void {
  writes = [];
  const api: any = {
    thoughts: {
      setFocusOrder: (_networkId: string, _focusId: string, input: any) =>
        new Promise<void>((resolve, reject) => {
          writes.push({ dir: input.dir, ids: [...input.ordered_ids], resolve, reject });
        }),
    },
  };
  (globalThis as any).etn = api;
}

/** Окрестность фокуса — минимум, который разбирает инициализация. */
function makeFocusResponse(sort: 'manual' | 'alpha'): any {
  const ref = (id: string): any => ({
    id,
    title: id,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    link_id: `link-${id}`,
    link_type_id: null,
    link_active: true,
    has_incoming: false,
    has_outgoing: false,
    manual_position: null,
  });
  return {
    focused: ref('focus'),
    parents: [],
    children: [ref('a'), ref('b'), ref('c')],
    siblings: [],
    edges: [],
    sorts: {
      parents: { sort, order: 'asc' },
      children: { sort, order: 'asc' },
      siblings: { sort: 'alpha', order: 'asc' },
    },
  };
}

/** Прокрутить микротаски (без ожидания сети/таймеров). */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

type ResyncModule = typeof import('../src/renderer/lib/layer-resync.js');

let resync: ResyncModule;

beforeEach(async () => {
  installFakeApi();
  resync = await import('../src/renderer/lib/layer-resync.js');
  resync.resetZoneOrderTrackingForTests();
});

const NET = '00000000-0000-4000-8000-0000000000aa';
const FOCUS = '00000000-0000-4000-8000-0000000000f1';

describe('порядок зоны 9f2bbf95: явная перестановка не гоняется с инициализацией', () => {
  it('явная перестановка ждёт очередь зоны и уходит ПОСЛЕ инициализации', async () => {
    const init = resync.ensureManualPositionsInitialized(NET, FOCUS, makeFocusResponse('manual'), {
      parents: [],
      children: ['a', 'b', 'c'],
    });
    await flushMicrotasks();
    assert.equal(writes.length, 1, 'инициализация начала запись порядка');
    assert.deepEqual(writeAt(0).ids, ['a', 'b', 'c']);

    const explicit = resync.setZoneOrderExplicit(NET, FOCUS, 'children', ['c', 'b', 'a']);
    await flushMicrotasks();
    assert.equal(writes.length, 1, 'явная запись ждёт очередь зоны, а не пишет параллельно');

    writeAt(0).resolve();
    await flushMicrotasks();
    assert.equal(writes.length, 2, 'после инициализации ушла явная запись');
    assert.deepEqual(writeAt(1).ids, ['c', 'b', 'a'], 'порядок пользователя — последняя запись');

    writeAt(1).resolve();
    await Promise.all([init, explicit]);
  });

  it('явная перестановка ДО инициализации отменяет инициализацию зоны', async () => {
    const explicit = resync.setZoneOrderExplicit(NET, FOCUS, 'children', ['c', 'b', 'a']);
    await flushMicrotasks();
    writeAt(0).resolve();
    await explicit;

    const init = resync.ensureManualPositionsInitialized(NET, FOCUS, makeFocusResponse('manual'), {
      parents: [],
      children: ['a', 'b', 'c'],
    });
    await init;

    assert.equal(writes.length, 1, 'инициализация не пишет поверх явного порядка');
  });

  it('сбой инициализации не заклинивает очередь зоны', async () => {
    const init = resync.ensureManualPositionsInitialized(NET, FOCUS, makeFocusResponse('manual'), {
      parents: [],
      children: ['a', 'b', 'c'],
    });
    await flushMicrotasks();
    writeAt(0).reject(new Error('network down'));
    await init;

    const explicit = resync.setZoneOrderExplicit(NET, FOCUS, 'children', ['b', 'a', 'c']);
    await flushMicrotasks();
    assert.equal(writes.length, 2, 'явная запись ушла после сбоя инициализации');
    assert.deepEqual(writeAt(1).ids, ['b', 'a', 'c']);
    writeAt(1).resolve();
    await explicit;
  });

  it('согласование по зоне: явная перестановка children не отменяет инициализацию parents', async () => {
    const explicit = resync.setZoneOrderExplicit(NET, FOCUS, 'children', ['c', 'b', 'a']);
    await flushMicrotasks();
    writeAt(0).resolve();
    await explicit;

    const response = makeFocusResponse('manual');
    response.parents = [
      { ...response.children[0], id: 'p1' },
      { ...response.children[1], id: 'p2' },
    ];
    const init = resync.ensureManualPositionsInitialized(NET, FOCUS, response, {
      parents: ['p1', 'p2'],
      children: ['a', 'b', 'c'],
    });
    await flushMicrotasks();

    assert.equal(writes.length, 2, 'зона parents инициализируется независимо от children');
    assert.equal(writeAt(1).dir, 'parents');
    assert.deepEqual(writeAt(1).ids, ['p1', 'p2']);
    writeAt(1).resolve();
    await init;
  });
});
