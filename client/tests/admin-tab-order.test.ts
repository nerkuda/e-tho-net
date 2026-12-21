/**
 * Админ-панель: таблицы вкладок — одна остановка Tab (задача 9ccc567b, круг
 * 3А; требование 6136196f, ревизия 3).
 *
 * Контракт. Внутри строк таблиц админки нет light-DOM остановок Tab: ссылки
 * ячейки «Действия» создаются с `tabIndex = -1` — вкладка «Пользователи»
 * («Ключ», «Включить/Отключить», «Удалить») и вкладка «Сети» («Удалить сеть»).
 * Таблицу держит единственный стоп фасада — обёртка `.ui-table`: Tab входит в
 * неё один раз, следующим Tab путь уходит из таблицы. Клавиатурный путь к тем
 * же операциям строки — меню строки (`rowMenu`: Shift+F10/клавиша
 * `ContextMenu`, требование 07ab244c) и тулбар над списком по текущей строке
 * (правила 2 и 5 требования 11ddd910).
 *
 * Монтируется НАСТОЯЩАЯ панель (`openAdminPanel`) под общим DOM-шимом; сетка
 * Vaadin подменена каркасом, который, как вендор, отрисовывает светлый DOM
 * ячеек (`vaadin-grid-cell-content` с контентом `render`-колонок): jsdom в
 * проекте нет, без этой отрисовки кнопок строк в DOM не было бы вовсе.
 *
 * Красная фаза (до правки admin.ts): ссылки ячейки «Действия» — обычные
 * `tabIndex = 0`, таблица вкладки «Пользователи» даёт 4 остановки вместо
 * одной, тест «таблица — одна остановка Tab» падает.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl, type ShimInsertable } from './dom-shim.js';

/** Сетка-каркас: как вендор, отдаёт светлый DOM контента ячеек шапки и строк. */
class RenderingGrid extends ShimEl {
  private itemList: unknown[] = [];
  updateComplete: Promise<unknown> = Promise.resolve();
  activeItem: unknown = null;
  selectedItems: unknown[] = [];
  cellPartNameGenerator: unknown = null;
  $: Record<string, ShimEl> = {};
  shadowRoot: { getElementById: (id: string) => ShimEl | null; querySelectorAll: () => [] };

  constructor() {
    super('vaadin-grid');
    this.shadowRoot = {
      getElementById: (id: string) => this.$[id] ?? null,
      querySelectorAll: () => [],
    };
  }

  get items(): readonly unknown[] {
    return this.itemList;
  }

  set items(next: readonly unknown[] | undefined) {
    this.itemList = next !== undefined ? [...next] : [];
    this.renderCells();
  }

  _updateGridSectionFocusTarget(): void {}
  clearCache(): void {}
  generateCellPartNames(): void {}
  scrollToIndex(): void {}
  getEventContext(): null {
    return null;
  }

  /** Разбор смены колонок: вендор после неё перерисовывает и строки. */
  override replaceChildren(...nodes: ShimInsertable[]): void {
    super.replaceChildren(...nodes);
    this.renderCells();
  }

  /**
   * Светлый DOM сетки: контент шапки (`headerRenderer`) и ячеек строк
   * (`renderer`) — контейнеры `vaadin-grid-cell-content`, как у Vaadin.
   * Колонки-элементы остаются на месте, прежний контент снимается.
   */
  private renderCells(): void {
    for (const child of [...this.children]) {
      if (child.tagName === 'vaadin-grid-cell-content') child.remove();
    }
    const columns = [...this.children].filter((node) => node.tagName === 'vaadin-grid-column');
    if (columns.length === 0) return;
    const doc: any = (globalThis as any).document;
    for (const column of columns) {
      const header = doc.createElement('vaadin-grid-cell-content') as ShimEl;
      header.setAttribute('slot', 'header');
      (column as any).headerRenderer?.(header, column, {});
      this.append(header);
      this.itemList.forEach((item, index) => {
        const cell = doc.createElement('vaadin-grid-cell-content') as ShimEl;
        cell.setAttribute('slot', `cell-${index}`);
        (column as any).renderer?.(cell, column, { item, index });
        this.append(cell);
      });
    }
  }
}

function shimDom(): void {
  const doc: any = {
    createElement: (tag: string) =>
      tag === 'vaadin-grid' ? (new RenderingGrid() as unknown as ShimEl) : new ShimEl(tag),
    createElementNS: (_ns: string, tag: string) => new ShimEl(tag),
    body: new ShimEl('body'),
    documentElement: new ShimEl('html'),
    head: new ShimEl('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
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
  win.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  win.cancelAnimationFrame = (id: any) => clearTimeout(id);
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node', language: 'ru' };
  }
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function bodyEl(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

/** Минимальное событие клавиатуры (форма — как в `lib-ui-table.test.ts`). */
function keyEvent(key: string, mods: Record<string, boolean> = {}): any {
  return {
    key,
    code: key === ' ' ? 'Space' : key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    ...mods,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  };
}

/** Нажатие клавиши на обёртке таблицы: фокус кладёт контекст, событие — диспетчеру. */
async function press(wrapper: ShimEl, event: any): Promise<void> {
  const keymap = await import('../src/renderer/lib/keymap.js');
  wrapper.focus();
  keymap.dispatchKeyEvent(event as KeyboardEvent);
}

interface AdminApi {
  admin: Record<string, (...args: any[]) => Promise<unknown>>;
  ui: Record<string, (...args: any[]) => Promise<unknown>>;
}

const USERS = [
  {
    id: 'u-1',
    username: 'ivan',
    display_name: 'Иван',
    is_admin: false,
    disabled: false,
    created_at: '2026-01-02T03:04:05.000Z',
  },
  {
    id: 'u-2',
    username: 'petr',
    display_name: 'Пётр',
    is_admin: true,
    disabled: false,
    created_at: '2026-02-03T04:05:06.000Z',
  },
];

const NETWORKS = [
  { id: 'n-1', display_name: 'Сеть Первая', owner_id: 'u-1', created_at: '2026-03-01T00:00:00.000Z' },
  { id: 'n-2', display_name: 'Сеть Вторая', owner_id: 'u-2', created_at: '2026-03-02T00:00:00.000Z' },
];

/** Вызовы шины, которые доказывают, что тулбар работает по ТЕКУЩЕЙ строке. */
interface BridgeCalls {
  updateUser: Array<{ id: string; patch: Record<string, unknown> }>;
  removeNetwork: string[];
}

/** Открывает настоящую админ-панель; вкладка «Пользователи» строится первой. */
async function openAdmin(): Promise<BridgeCalls> {
  shimDom();
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
  const keymapModule = await import('../src/renderer/lib/keymap.js');
  (globalThis as any).__keymapInternals = keymapModule.keymapInternals;
  keymapModule.keymapInternals.reset();

  const calls: BridgeCalls = { updateUser: [], removeNetwork: [] };
  const api: AdminApi = {
    admin: {
      listUsers: async () => USERS,
      listNetworks: async () => NETWORKS,
      listAudit: async () => ({ entries: [], total: 0 }),
      listMemberships: async () => [],
      getServerLanguage: async () => ({ language: 'ru' }),
      getServerSettings: async () => null,
      updateUser: async (id: string, patch: Record<string, unknown>) => {
        calls.updateUser.push({ id, patch });
        return {};
      },
      removeNetwork: async (id: string) => {
        calls.removeNetwork.push(id);
        return {};
      },
      createUserKey: async () => ({ apiKey: 'test-key' }),
    },
    ui: { getState: async () => null, setState: async () => undefined },
  };
  (globalThis as any).etn = api;
  (globalThis as any).window.etn = api;

  const { store } = await import('../src/renderer/state.js');
  (store.state as any).networkId = 'n1';
  (store.state as any).me = { id: 'u-1', is_admin: true };

  const { openAdminPanel } = await import('../src/renderer/admin/admin.js');
  openAdminPanel();
  await tick(100);
  return calls;
}

/** Кнопка вкладки диалога по подписи (`lib/ui/tabs.ts` — `.ui-tablist`). */
function tabButton(label: string): ShimEl {
  const found = bodyEl()
    .findAll(
      (node) =>
        String(node.tagName).toLowerCase() === 'button' &&
        (node.textContent ?? '').trim() === label &&
        node.closest('.ui-tablist') !== null,
    );
  assert.ok(found.length >= 1, `вкладка «${label}» есть в панели`);
  return found[0]!;
}

/** Открывает вкладку «Сети» (первая вкладка «Пользователи» уже построена). */
async function openNetworksTab(): Promise<void> {
  tabButton('Сети').click();
  await tick(150);
}

/** Обёртка таблицы фасада по её aria-label (users/networks различаются). */
async function tableByLabel(ariaLabel: string): Promise<ShimEl> {
  const tableModule = await import('../src/renderer/lib/ui/table.js');
  const found = bodyEl().findAll(
    (node) =>
      node.classList.contains(tableModule.TABLE_CLASS) &&
      node.getAttribute('aria-label') === ariaLabel,
  );
  assert.equal(found.length, 1, `таблица «${ariaLabel}» собрана ровно одна`);
  return found[0]!;
}

const NATIVE_FOCUSABLE = new Set(['button', 'input', 'select', 'textarea', 'a']);

/**
 * Остановки Tab документа в порядке обхода. Шим не отражает свойство
 * `tabIndex` в атрибут (в браузере `wrapper.tabIndex = 0` даёт
 * `tabindex="0"`), поэтому обёртка таблицы фасада учитывается по классу:
 * это объявленный стоп `lib/ui/table.ts`.
 */
async function tabStops(): Promise<ShimEl[]> {
  const tableModule = await import('../src/renderer/lib/ui/table.js');
  return bodyEl().findAll((node) => {
    if (node.disabled === true) return false;
    if (node.tabIndex < 0) return false;
    const tag = String(node.tagName).toLowerCase();
    if (NATIVE_FOCUSABLE.has(tag)) return true;
    if (node.hasAttribute('tabindex')) return true;
    return node.classList.contains(tableModule.TABLE_CLASS);
  });
}

/** Внутренние контролы таблицы: кнопки строк (кнопки сортировки шапки — свои). */
function rowControlsOf(table: ShimEl): ShimEl[] {
  return table
    .findAll((node) => String(node.tagName).toLowerCase() === 'button')
    .filter((node) => !node.classList.contains('ui-table-sort'));
}

/** Меню строки, показанное последним (корень `.menu`, не ряды и подписи). */
function menus(): ShimEl[] {
  return bodyEl().findAll((node) => node.className === 'menu');
}

/** Меню строки, показанное последним. */
function lastMenu(): ShimEl {
  const found = menus();
  assert.ok(found.length >= 1, 'меню строки показано');
  return found[found.length - 1]!;
}

/** Подписи пунктов последнего меню. */
function menuLabels(menu: ShimEl): string[] {
  return menu.findAll('menu-item-label').map((node) => (node.textContent ?? '').trim());
}

/** Тулбар над списком по подписи его кнопки (вкладки различаются набором). */
function toolbarWith(label: string): ShimEl {
  const toolbars = bodyEl().findAll('admin-toolbar');
  const found = toolbars.filter((toolbar) =>
    toolbar
      .findAll((node) => String(node.tagName).toLowerCase() === 'button')
      .some((node) => (node.textContent ?? '').includes(label)),
  );
  assert.equal(found.length, 1, `тулбар с кнопкой «${label}» найден`);
  return found[0]!;
}

function toolbarButton(toolbar: ShimEl, label: string): ShimEl {
  const found = toolbar
    .findAll((node) => String(node.tagName).toLowerCase() === 'button')
    .filter((node) => (node.textContent ?? '').includes(label));
  assert.ok(found.length >= 1, `кнопка «${label}» есть в тулбаре`);
  return found[0]!;
}

describe('админ-панель: таблицы вкладок — одна остановка Tab (9ccc567b, круг 3А)', () => {
  it('«Пользователи»: ссылки ячейки «Действия» вне Tab, таблица — одна остановка', async () => {
    await openAdmin();
    const table = await tableByLabel('Участники (пользователи)');
    const controls = rowControlsOf(table);
    assert.equal(controls.length, USERS.length * 3, 'по три действия на строку списка');
    for (const control of controls) {
      assert.equal(
        control.tabIndex,
        -1,
        `ссылка ячейки «Действия» вне Tab-обхода: ${(control.textContent ?? '').trim()}`,
      );
    }

    const stops = await tabStops();
    const inside = stops.filter((node) => table.contains(node));
    assert.ok(
      inside.length === [table].length && inside.every((node, i) => node === [table][i]),
      'таблица «Пользователи» — ровно одна остановка Tab (обёртка .ui-table)',
    );
    const at = stops.indexOf(table);
    assert.ok(at >= 0, 'обёртка таблицы входит в Tab-обход документа');
    const next = stops[at + 1];
    assert.ok(
      next === undefined || !table.contains(next),
      'следующий Tab уходит из таблицы (внутри строк остановок нет)',
    );
  });

  it('«Сети»: «Удалить сеть» вне Tab, таблица — одна остановка', async () => {
    await openAdmin();
    await openNetworksTab();
    const table = await tableByLabel('Сети');
    const controls = rowControlsOf(table);
    assert.equal(controls.length, NETWORKS.length, 'по одной ссылке удаления на строку');
    for (const control of controls) {
      assert.equal(control.tabIndex, -1, '«Удалить сеть» вне Tab-обхода');
    }

    const stops = await tabStops();
    const inside = stops.filter((node) => table.contains(node));
    assert.ok(
      inside.length === [table].length && inside.every((node, i) => node === [table][i]),
      'таблица «Сети» — ровно одна остановка Tab',
    );
    const at = stops.indexOf(table);
    assert.ok(at >= 0, 'обёртка таблицы входит в Tab-обход документа');
    const next = stops[at + 1];
    assert.ok(
      next === undefined || !table.contains(next),
      'следующий Tab уходит из таблицы (внутри строк остановок нет)',
    );
  });

  it('«Пользователи»: Shift+F10 открывает меню строки, тулбар действует на текущую', async () => {
    const calls = await openAdmin();
    const table = await tableByLabel('Участники (пользователи)');
    const toolbar = toolbarWith('Ключ');

    // Нюанс фасада: `currentKey = spec.current ?? null` — до выбора строки
    // меню не открывается; ↓ из пустого состояния ставит первую строку.
    await press(table, keyEvent('ArrowDown'));
    await press(table, keyEvent('ArrowDown'));
    assert.equal(menus().length, 0, 'меню до Shift+F10 не открыто');

    await press(table, keyEvent('F10', { shiftKey: true }));
    assert.deepEqual(
      menuLabels(lastMenu()),
      ['Ключ', 'Отключить', 'Удалить'],
      'Shift+F10 открыл меню текущей строки (та же rowMenu, что у ячейки)',
    );

    // Тулбар над списком — тот же набор операций по текущей строке (вторая
    // строка после двух ↓ — Пётр).
    const toggle = toolbarButton(toolbar, 'Отключить');
    assert.equal(toggle.disabled, false, 'с текущей строкой кнопки тулбара активны');
    toggle.click();
    await tick(20);
    assert.deepEqual(calls.updateUser.map((call) => call.id), ['u-2'], 'тулбар действует на текущую строку');
  });

  it('«Сети»: Shift+F10 и тулбар удаления работают по текущей строке', async () => {
    await openAdmin();
    await openNetworksTab();
    const table = await tableByLabel('Сети');
    const toolbar = toolbarWith('Удалить сеть');

    await press(table, keyEvent('ArrowDown'));
    await press(table, keyEvent('ArrowDown'));
    await press(table, keyEvent('F10', { shiftKey: true }));
    assert.deepEqual(menuLabels(lastMenu()), ['Удалить сеть'], 'меню строки сети доступно с клавиатуры');

    const remove = toolbarButton(toolbar, 'Удалить сеть');
    assert.equal(remove.disabled, false, 'с текущей строкой тулбар активен');
    remove.click();
    await tick(20);
    // Подтверждение — по текущей строке: в тексте диалога имя второй сети.
    const texts = bodyEl().findAll('dialog-text').map((node) => node.textContent ?? '');
    assert.ok(
      texts.some((text) => text.includes('Сеть Вторая')),
      `подтверждение адресовано текущей строке, тексты: ${JSON.stringify(texts)}`,
    );
  });
});
