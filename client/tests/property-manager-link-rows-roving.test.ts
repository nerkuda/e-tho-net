/**
 * Редактор свойства-связи — roving таблиц «Типы источников»/«Типы назначений»
 * (требование 6136196f, задача 9ccc567b, круг 2).
 *
 * Контракт: каждая таблица привязок — ОДНА остановка Tab; остановка — ячейка
 * имени текущей строки (как таблица привязок редактора типа). Флажок
 * «Обязательное», редактор дефолта и ✕ удаления выведены из Tab-обхода
 * фасадом; ↑/↓ ведут каретку и DOM-фокус; Enter входит в первый фокусируемый
 * контрол строки.
 *
 * Монтируется НАСТОЯЩИЙ редактор свойства (`openPropertyManagerEditor`), как в
 * `property-manager-usage-roving.test.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl } from './dom-shim.js';

const NETWORK_ID = 'n1';
const PROPERTY_ID = 'prop-1';
const LINK_TYPE_ID = 'lt-1';
const TYPE_SOURCE_1 = 'tt-source-1';
const TYPE_SOURCE_2 = 'tt-source-2';
const TYPE_TARGET_1 = 'tt-target-1';
const TYPE_TARGET_2 = 'tt-target-2';

/** Слушатели документа: по ним видно, снята ли навигация при закрытии диалога. */
const documentListeners = new Map<string, Set<unknown>>();

function documentClickListeners(): number {
  return documentListeners.get('click')?.size ?? 0;
}

function shimDom(): void {
  documentListeners.clear();
  const doc: any = {
    createElement: (tag: string) => new ShimEl(tag),
    createElementNS: (_ns: string, tag: string) => new ShimEl(tag),
    body: new ShimEl('body'),
    documentElement: new ShimEl('html'),
    head: new ShimEl('head'),
    addEventListener: (type: string, handler: unknown) => {
      const set = documentListeners.get(type) ?? new Set();
      set.add(handler);
      documentListeners.set(type, set);
    },
    removeEventListener: (type: string, handler: unknown) => {
      documentListeners.get(type)?.delete(handler);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
  };
  (globalThis as any).HTMLElement = ShimEl;
  (globalThis as any).document = doc;
  const win: any = ((globalThis as any).window ??= {});
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node' };
  }
}

function propertyRow(): Record<string, unknown> {
  return {
    id: PROPERTY_ID,
    name: 'категория софта',
    value_type: 'link',
    config: { direction: 'out', link_type_id: LINK_TYPE_ID },
    description: null,
    created_at: '2026-09-20T00:00:00.000Z',
    updated_at: '2026-09-20T00:00:00.000Z',
    converted: 0,
    dropped: 0,
  };
}

/** Привязка свойства к типу мысли: по одной строке на тип своей стороны.
 *  `defaultValue` — собственный дефолт привязки (непустой включает
 *  асинхронный резолв подписей целей — перерисовку поля значения). */
function bindingDef(typeId: string, defaultValue: unknown = null): Record<string, unknown> {
  const source = typeId === TYPE_SOURCE_1 || typeId === TYPE_SOURCE_2;
  return {
    id: `bind-${typeId}`,
    property_id: PROPERTY_ID,
    inherited: false,
    mirrored: false,
    required: false,
    default_value: defaultValue,
    overridden_here: defaultValue !== null,
    side: source ? 'source' : 'target',
  };
}

function makeApi(defaultValue: unknown = null): any {
  return {
    propertyRegistry: {
      list: async () => [propertyRow()],
      get: async () => propertyRow(),
      create: async () => propertyRow(),
      update: async () => propertyRow(),
      remove: async () => undefined,
      usage: async () => ({
        bindings: [],
        values_in_type_count: 0,
        values_outside_type_count: 0,
      }),
    },
    types: {
      listTypeProperties: async (_networkId: string, _owner: string, typeId: string) => [
        bindingDef(typeId, defaultValue),
      ],
      getLinkTypeCounts: async () => ({}),
    },
    locks: {
      acquire: async () => ({
        id: 'lock-1',
        entity_type: 'property',
        entity_id: PROPERTY_ID,
        user_id: 'me',
        client_id: 'c',
        acquired_at_ms: 0,
      }),
      release: async () => undefined,
    },
    admin: { listUsers: async () => [] },
    object: { search: async () => [] },
    users: { list: async () => [] },
    thoughtTypeViews: { list: async () => [] },
    // Резолв подписей целей дефолта: асинхронная перерисовка поля значения.
    thoughts: { resolve: async () => [] },
  };
}

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function bodyEl(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

interface TypeTable {
  wrap: ShimEl;
  rows: ShimEl[];
}

/** Монтирует редактор свойства-связи и возвращает две таблицы привязок.
 *  `defaultValue` — непустой дефолт привязки (включает асинхронную
 *  перерисовку поля значения после резолва подписи цели). */
async function mountLinkEditor(
  options: { defaultValue?: unknown } = {},
): Promise<{ source: TypeTable; target: TypeTable }> {
  shimDom();
  // Диалоги прошлых тестов живут в стеке модуля: повторное открытие того же
  // свойства поднимает старый диалог (dedupeKey) и нового тела не строит.
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 10; i += 1) closeDialog();
  const api = makeApi(options.defaultValue ?? null);
  (globalThis as any).etn = api;
  (globalThis as any).window.etn = api;

  const { store } = await import('../src/renderer/state.js');
  (store.state as any).networkId = NETWORK_ID;
  (store.state as any).me = null;
  (store.state as any).linkTypes = [
    { id: 'lt-root', is_root: true, parent_id: null, name_forward: 'связь', name_reverse: 'связь' },
    {
      id: LINK_TYPE_ID,
      is_root: false,
      parent_id: 'lt-root',
      name_forward: 'категория софта',
      name_reverse: 'софт',
    },
  ];
  (store.state as any).thoughtTypes = [
    { id: TYPE_SOURCE_1, name: 'Источник 1', is_root: false, parent_id: 'lt-root' },
    { id: TYPE_SOURCE_2, name: 'Источник 2', is_root: false, parent_id: 'lt-root' },
    { id: TYPE_TARGET_1, name: 'Назначение 1', is_root: false, parent_id: 'lt-root' },
    { id: TYPE_TARGET_2, name: 'Назначение 2', is_root: false, parent_id: 'lt-root' },
  ];

  const { openPropertyManagerEditor } = await import(
    '../src/renderer/screens/property-manager.js'
  );
  openPropertyManagerEditor(propertyRow() as any, () => undefined, undefined, {});
  await tick(120);

  // Таблицы привязок — те, у которых в шапке колонка «Обязательное»; их две:
  // «Типы источников» и «Типы назначений».
  const tables = bodyEl()
    .findAll((node) => node.className.includes('admin-table-wrap'))
    .filter((wrap) => {
      const head = wrap.findAll((node) => node.tagName === 'thead')[0];
      return head !== undefined && head.textContent.includes('Обязательное');
    });
  assert.equal(tables.length, 2, 'две таблицы привязок свойства-связи');
  const rowsOf = (wrap: ShimEl): ShimEl[] => {
    const table = wrap.querySelector('.table-list');
    assert.ok(table !== null, 'таблица построена');
    return table!.querySelectorAll('tr').slice(1);
  };
  return {
    source: { wrap: tables[0]!, rows: rowsOf(tables[0]!) },
    target: { wrap: tables[1]!, rows: rowsOf(tables[1]!) },
  };
}

function active(): ShimEl | null {
  return ((globalThis as any).document.activeElement ?? null) as ShimEl | null;
}

async function press(target: ShimEl, key: string): Promise<boolean> {
  const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
  return dispatchKeyEvent({
    key,
    code: key,
    target,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent);
}

describe('редактор свойства-связи: roving таблиц привязок (6136196f)', () => {
  it('каждая таблица — одна остановка Tab на ячейке имени; внутренние контролы вне Tab', async () => {
    const { source, target } = await mountLinkEditor();
    for (const table of [source, target]) {
      assert.equal(table.rows.length, 2, 'по две строки привязок на сторону');
      assert.equal(table.wrap.tabIndex, -1, 'контейнер таблицы вне Tab-обхода');
      const cells = table.rows.map((row) => row.children[0] as ShimEl);
      const stops = cells.filter((cell) => cell.tabIndex === 0);
      assert.equal(stops.length, 1, 'ровно одна ячейка имени — остановка Tab');
      assert.ok(stops[0] === cells[0], 'без каретки остановка — первая строка');
      for (const row of table.rows) {
        for (const control of row.findAll(
          (node) =>
            node.tagName === 'INPUT' || node.tagName === 'BUTTON' || node.tagName === 'SELECT',
        )) {
          assert.equal(control.tabIndex, -1, 'внутренний контрол строки выведен из Tab');
        }
      }
    }
  });

  it('↓/↑ двигают каретку и DOM-фокус, класс current следует за строкой', async () => {
    const { source } = await mountLinkEditor();
    const cells = source.rows.map((row) => row.children[0] as ShimEl);

    cells[0]!.focus();
    source.wrap.emit('focusin', { target: cells[0] });
    assert.equal(await press(cells[0]!, 'ArrowDown'), true, 'ArrowDown обработан списком');
    assert.ok(active() === cells[1], 'DOM-фокус перешёл на ячейку второй строки');
    assert.equal(cells[1]!.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
    assert.equal(cells[0]!.tabIndex, -1, 'прежняя ячейка выведена из Tab-обхода');
    assert.equal(source.rows[1]!.classList.contains('current'), true, 'каретка видна на строке');
    assert.equal(source.rows[0]!.classList.contains('current'), false, 'прошлая подсветка снята');

    assert.equal(await press(cells[1]!, 'ArrowUp'), true, 'ArrowUp обработан');
    assert.ok(active() === cells[0], 'фокус вернулся на первую строку');
  });

  it('Enter на строке входит в первый фокусируемый контрол строки', async () => {
    const { target } = await mountLinkEditor();
    const cell = target.rows[0]!.children[0] as ShimEl;

    cell.focus();
    target.wrap.emit('focusin', { target: cell });
    assert.equal(await press(cell, 'Enter'), true, 'Enter на строке обработан списком');
    const focused = active();
    assert.ok(focused !== null, 'фокус есть');
    assert.equal(focused!.tagName.toLowerCase(), 'input', 'фокус в первом контроле строки (флажок)');
    assert.equal(target.rows[0]!.contains(focused!), true, 'контрол принадлежит строке');
  });

  it('закрытие редактора снимает навигацию обеих таблиц (destroy)', async () => {
    const { closeDialog } = await import('../src/renderer/lib/dialog.js');
    // Диалоги прошлых тестов живут в стеке модуля — сначала закрываем их.
    for (let i = 0; i < 10; i += 1) closeDialog();

    await mountLinkEditor();
    const before = documentClickListeners();
    assert.ok(before >= 2, 'обе навигации подписали документ на клик');

    closeDialog();

    assert.equal(documentClickListeners(), 0, 'destroy обеих таблиц снял документные слушатели');
  });

  /**
   * Блокер верификации круга 2: непустой дефолт привязки включает асинхронный
   * резолв подписи цели. `buildLinkValueEditor.render()` заменяет поле целиком,
   * новые контролы приходят с `tabIndex` по умолчанию `0` — без
   * `LIST_CONTENT_CHANGED_EVENT` строка превращалась в 4+ остановки Tab
   * (таблица — 5 вместо одной). Событие переприменяет стопы фасадом.
   */
  it('непустой дефолт: асинхронная перерисовка значения не возвращает контролы в Tab', async () => {
    const { source, target } = await mountLinkEditor({ defaultValue: ['tt-unknown-target'] });
    // Перерисовка после резолва подписи идёт микрозадачей — ждём её.
    await tick(120);
    for (const table of [source, target]) {
      const cells = table.rows.map((row) => row.children[0] as ShimEl);
      const stops = cells.filter((cell) => cell.tabIndex === 0);
      assert.equal(stops.length, 1, 'ровно одна ячейка имени — остановка Tab');
      assert.ok(stops[0] === cells[0], 'каретка стоит на первой строке');
      for (const row of table.rows) {
        const controls = row.findAll((node) => {
          const tag = String(node.tagName).toLowerCase();
          return tag === 'input' || tag === 'button' || tag === 'select';
        });
        assert.ok(controls.length > 0, 'в строке есть контролы значения-связи');
        for (const control of controls) {
          assert.equal(
            control.tabIndex,
            -1,
            `контрол ${control.tagName} строки остался вне Tab после перерисовки`,
          );
        }
      }
    }
  });
});
