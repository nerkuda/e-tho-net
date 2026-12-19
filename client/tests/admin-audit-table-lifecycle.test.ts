/**
 * Журнал аудита — таблица снимается при каждой пересборке (задача 9ccc567b,
 * замечание верификатора круга 2).
 *
 * Контракт: `paint()` собирает таблицу на каждый ввод поиска, а повторный
 * `renderAudit` (смена языка) — заново всю панель. Прежний экземпляр обязан
 * уходить через `TableHandle.destroy()`: иначе в реестре keymap остаётся по
 * объявлению `ui-table-N` на каждую перерисовку, а документные слушатели
 * копятся. Закрытие панели снимает текущую таблицу (`onClose`).
 *
 * Монтируется НАСТОЯЩАЯ админ-панель (`openAdminPanel`) под общим DOM-шимом;
 * сетка Vaadin подменена каркасом (jsdom в проекте нет), утечка видна по
 * `keymapInternals.contextIds()`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl } from './dom-shim.js';

/** Каркас `<vaadin-grid>`: методы, которых ждут фасад и адаптер. */
class FakeGrid extends ShimEl {
  items: unknown[] | undefined;
  activeItem: unknown = null;
  selectedItems: unknown[] | undefined;
  cellPartNameGenerator: unknown = null;
  updateComplete: Promise<unknown> = Promise.resolve();
  $: Record<string, ShimEl> = {};
  shadowRoot: { getElementById: (id: string) => ShimEl | null; querySelectorAll: () => [] };

  constructor() {
    super('vaadin-grid');
    this.shadowRoot = {
      getElementById: (id: string) => this.$[id] ?? null,
      querySelectorAll: () => [],
    };
  }

  _updateGridSectionFocusTarget(): void {}
  clearCache(): void {}
  generateCellPartNames(): void {}
  scrollToIndex(): void {}
  getEventContext(): null {
    return null;
  }
}

function shimDom(): void {
  const doc: any = {
    createElement: (tag: string) =>
      tag === 'vaadin-grid' ? (new FakeGrid() as unknown as ShimEl) : new ShimEl(tag),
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

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function bodyEl(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

interface KeymapApi {
  contextIds(): string[];
  reset(): void;
}

function keymap(): KeymapApi {
  return (globalThis as any).__keymapInternals as KeymapApi;
}

/** Контексты таблиц фасада, объявленные в реестре (утечка — их рост). */
function uiTableContexts(): string[] {
  return keymap()
    .contextIds()
    .filter((id) => id.startsWith('ui-table-'));
}

/** Открывает настоящую админ-панель на пустых данных. */
async function openAdmin(): Promise<void> {
  shimDom();
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
  const keymapModule = await import('../src/renderer/lib/keymap.js');
  (globalThis as any).__keymapInternals = keymapModule.keymapInternals;
  keymapModule.keymapInternals.reset();

  const api: any = {
    admin: {
      listAudit: async () => ({ entries: [], total: 0 }),
      listUsers: async () => [],
      listNetworks: async () => [],
      getServerSettings: async () => null,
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
  await tick(80);
}

function auditTabButton(): ShimEl {
  const button = bodyEl().findAll(
    (node) =>
      String(node.tagName).toLowerCase() === 'button' &&
      (node.textContent ?? '').includes('Аудит'),
  )[0];
  assert.ok(button !== undefined, 'вкладка «Аудит» есть в панели');
  return button!;
}

/**
 * Поле поиска журнала: панель «Пользователи» строится первой и тоже несёт
 * `.admin-search`, поэтому берём последнее построенное поле.
 */
function auditSearchInput(): ShimEl {
  const inputs = bodyEl().findAll(
    (node) =>
      String(node.tagName).toLowerCase() === 'input' &&
      node.className.includes('admin-search'),
  );
  assert.ok(inputs.length >= 1, 'поле поиска построено');
  return inputs[inputs.length - 1]!;
}

/** Открыть «Журнал»: возвращает поле поиска и id контекстов таблиц журнала. */
async function openAudit(): Promise<{ search: ShimEl; auditIds: string[] }> {
  await openAdmin();
  const beforeAudit = uiTableContexts();
  auditTabButton().click();
  await tick(120);
  const afterAudit = uiTableContexts();
  const auditIds = afterAudit.filter((id) => !beforeAudit.includes(id));
  assert.equal(auditIds.length, 1, 'журнал построил ровно одну таблицу');
  return { search: auditSearchInput(), auditIds };
}

describe('журнал аудита: таблица снимается при пересборке (9ccc567b)', () => {
  it('ввод в поиск не копит объявления ui-table-N в реестре keymap', async () => {
    const { search } = await openAudit();
    // После открытия журнала в реестре — таблицы уже показанных панелей плюс
    // одна таблица журнала; на каждом вводе число обязано оставаться тем же.
    const expected = uiTableContexts().length;

    for (let i = 0; i < 3; i += 1) {
      (search as any).value = `запрос-${i}`;
      search.fire('input', {});
      await tick(10);
    }

    // Каждый ввод пересобирает таблицу и снимает прежнюю: идентификатор новой
    // таблицы — следующий `ui-table-N`, поэтому метрика утечки — ЧИСЛО
    // объявлений, а не совпадение id.
    assert.equal(
      uiTableContexts().length,
      expected,
      `на каждый ввод остаётся ровно одна таблица журнала, фактически: ${JSON.stringify(uiTableContexts())}`,
    );
  });

  it('закрытие панели снимает таблицу журнала (onClose)', async () => {
    const { auditIds } = await openAudit();
    assert.deepEqual(
      uiTableContexts().filter((id) => auditIds.includes(id)),
      auditIds,
      'таблица журнала объявлена',
    );
    const { closeDialog } = await import('../src/renderer/lib/dialog.js');
    closeDialog();
    assert.deepEqual(
      uiTableContexts().filter((id) => auditIds.includes(id)),
      [],
      'закрытие панели сняло контекст таблицы журнала',
    );
  });
});
