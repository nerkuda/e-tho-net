/**
 * Менеджер свойств — roving-каретка таблицы использования (стандарт 6136196f,
 * задача 9ccc567b).
 *
 * Контракт: контейнер привязок — ОДНА остановка Tab; остановка — ячейка имени
 * строки (как у списка свойств типа), кнопка-ссылка типа выведена из
 * Tab-обхода фасадом; ↑/↓ ведёт общее ядро; Enter на строке открывает редактор
 * типа (существующий `onActivate`).
 *
 * Монтируется НАСТОЯЩИЙ редактор свойства (`openPropertyManagerEditor`), как в
 * `property-manager-usage-registry-error.test.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl } from './dom-shim.js';

const NETWORK_ID = 'n1';
const PROPERTY_ID = 'prop-1';
const LINK_TYPE_ID = 'lt-1';
const LINK_TYPE_ID_2 = 'lt-2';
const TYPE_SOURCE = 'tt-source';
const TYPE_TARGET = 'tt-target';

/** Сколько раз редактор прочитал реестр свойств. */
let listCalls = 0;
/** После взведения — реестр «обрывается» (проверка Enter-активации). */
let listFails = false;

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

function usageRow(linkTypeId: string, name: string): Record<string, unknown> {
  return {
    owner_type: 'link_type',
    owner_id: linkTypeId,
    owner_name: name,
    values_in_type_count: 1,
  };
}

function makeApi(): any {
  return {
    propertyRegistry: {
      list: async () => {
        listCalls += 1;
        if (listFails) throw new Error('сеть недоступна');
        return [propertyRow()];
      },
      get: async () => propertyRow(),
      create: async () => propertyRow(),
      update: async () => propertyRow(),
      remove: async () => undefined,
      usage: async () => ({
        bindings: [
          usageRow(LINK_TYPE_ID, 'категория софта'),
          usageRow(LINK_TYPE_ID_2, 'зависит от'),
        ],
        values_in_type_count: 2,
        values_outside_type_count: 0,
      }),
    },
    types: {
      listTypeProperties: async () => [],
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
  };
}

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function bodyEl(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

function textOf(node: ShimEl): string {
  return node.textContent;
}

/** Монтирует редактор свойства и раскрывает «Метаданные» (таблица использования). */
async function mountUsagePanel(): Promise<{ tableWrap: ShimEl; rows: ShimEl[] }> {
  shimDom();
  listCalls = 0;
  listFails = false;
  const api = makeApi();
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
    {
      id: LINK_TYPE_ID_2,
      is_root: false,
      parent_id: 'lt-root',
      name_forward: 'зависит от',
      name_reverse: 'от него зависит',
    },
  ];
  (store.state as any).thoughtTypes = [
    { id: TYPE_SOURCE, name: 'категория софта', is_root: false, parent_id: 'lt-root' },
    { id: TYPE_TARGET, name: 'софт', is_root: false, parent_id: 'lt-root' },
  ];

  const { openPropertyManagerEditor } = await import(
    '../src/renderer/screens/property-manager.js'
  );
  openPropertyManagerEditor(propertyRow() as any, () => undefined, undefined, {});
  await tick(80);
  assert.ok(listCalls > 0, 'редактор прочитал реестр свойств');

  const body = bodyEl();
  const metaHeader = body
    .findAll((n) => n.className.includes('collapsible-summary'))
    .find((n) => textOf(n).includes('Метаданные'));
  assert.ok(metaHeader !== undefined, 'группа «Метаданные» есть в редакторе');
  metaHeader!.click();
  await tick(30);

  // «Метаданные» содержат несколько таблиц: таблица использования — та, где
  // строка типа кликабельна кнопкой-ссылкой (`.link-btn`).
  const tableWrap = body
    .findAll((n) => n.className.includes('admin-table-wrap'))
    .find((n) => n.findAll((node) => node.classList.contains('link-btn')).length > 0);
  assert.ok(tableWrap !== undefined, 'таблица использования построена');
  // Шим понимает классы/теги, но не потомковые селекторы: строки — все `tr`
  // таблицы без первой (шапки).
  const table = tableWrap!.querySelector('.table-list')!;
  const rows = table.querySelectorAll('tr').slice(1);
  return { tableWrap: tableWrap!, rows };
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

describe('менеджер свойств: roving-каретка таблицы использования (6136196f)', () => {
  it('одна остановка Tab на ячейке имени; ↓/↑ двигают каретку и фокус', async () => {
    const { tableWrap, rows } = await mountUsagePanel();
    assert.equal(rows.length, 2, 'две строки привязок');
    const cells = rows.map((row) => row.children[0] as ShimEl);
    assert.equal(tableWrap.tabIndex, -1, 'контейнер таблицы вне Tab-обхода');
    const stops = cells.filter((cell) => cell.tabIndex === 0);
    assert.equal(stops.length, 1, 'ровно одна ячейка имени — остановка Tab');
    assert.ok(stops[0] === cells[0], 'без каретки остановка — первая строка');
    for (const row of rows) {
      for (const button of row.findAll((node) => node.tagName === 'button')) {
        assert.equal(button.tabIndex, -1, 'кнопка-ссылка типа выведена из Tab-обхода');
      }
    }

    cells[0]!.focus();
    tableWrap.emit('focusin', { target: cells[0] });
    assert.equal(await press(cells[0]!, 'ArrowDown'), true, 'ArrowDown обработан списком');
    assert.ok(active() === cells[1], 'DOM-фокус перешёл на ячейку второй строки');
    assert.equal(cells[1]!.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
    assert.equal(cells[0]!.tabIndex, -1, 'прежняя ячейка выведена из Tab-обхода');
    assert.equal(rows[1]!.classList.contains('current'), true, 'каретка и фокус согласованы');

    assert.equal(await press(cells[1]!, 'ArrowUp'), true, 'ArrowUp обработан');
    assert.ok(active() === cells[0], 'фокус вернулся на первую строку');

    // Enter на строке — существующий `onActivate` (редактор типа): реестр
    // «обрывается», чтобы путь был виден по диалогу ошибки и не открывал
    // второй редактор.
    listFails = true;
    assert.equal(await press(cells[0]!, 'Enter'), true, 'Enter на строке обработан списком');
    await tick(60);
    const dialogs = bodyEl().children.filter(
      (child) => child.classList.contains('dialog-backdrop'),
    );
    assert.ok(dialogs.length >= 1, 'открылся диалог (отказ реестра показан видимой ошибкой)');
    const text = textOf(dialogs[dialogs.length - 1]!);
    assert.ok(text.includes('сеть недоступна'), 'Enter повёл тем же путём, что клик по типу');
  });

  it('закрытие редактора снимает навигацию привязок (destroy, замечание круга 2)', async () => {
    const { closeDialog } = await import('../src/renderer/lib/dialog.js');
    // Диалог предыдущего теста живёт в стеке модуля — сначала закрываем его.
    for (let i = 0; i < 10; i += 1) closeDialog();

    await mountUsagePanel();
    const before = documentClickListeners();
    assert.ok(before >= 1, 'навигация привязок подписала документ на клик');

    closeDialog();

    assert.equal(
      documentClickListeners(),
      0,
      'destroy панели снял документный клик-слушатель навигации (замечание круга 2)',
    );
  });
});
