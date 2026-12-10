/**
 * Фасад таблицы — гашение вендорских Tab-стопов Vaadin Grid (решение заказчика
 * 10.12.2026, задача 9ccc567b; требование 6136196f, ревизия 2).
 *
 * Контракт: таблица фасада — строго ОДНА остановка Tab (обёртка `.ui-table`);
 * внутри shadow DOM сетки `tabindex=0` не остаётся ни у одного узла. Вендор
 * держит стопы на `#table`, `#focusexit`, ячейке пустого состояния и на
 * фокусной цели секции (`_updateGridSectionFocusTarget` переносит его при
 * виртуализации) — адаптер гасит их и перекрывает вендорский расчёт.
 *
 * Настоящий Grid в Node не исполняется: сетка подменяется DOM-шимом с теневой
 * структурой (`$`-карта, `shadowRoot.getElementById`, фокусные цели секций).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import type { GridTableAdapter } from '../src/renderer/lib/ui/table-grid.js';

/** Поддельная `<vaadin-grid>`: карта узлов шаблона и фокусные цели секций. */
class FakeGrid extends ShimElement {
  items: unknown[] | undefined;
  activeItem: unknown = null;
  selectedItems: unknown[] | undefined;
  cellPartNameGenerator: unknown = null;
  updateComplete: Promise<unknown> = Promise.resolve();
  $: Record<string, ShimElement>;
  _headerFocusable: ShimElement | undefined;
  _itemsFocusable: ShimElement | undefined;
  _footerFocusable: ShimElement | undefined;
  shadowRoot: { getElementById: (id: string) => ShimElement | null; querySelectorAll: () => [] };

  constructor() {
    super('vaadin-grid');
    const table = new ShimElement('table');
    table.tabIndex = 0;
    const focusexit = new ShimElement('div');
    focusexit.tabIndex = 0;
    const emptystatecell = new ShimElement('td');
    emptystatecell.tabIndex = 0;
    const items = new ShimElement('tbody');
    this.$ = { table, focusexit, emptystatecell, items };
    this.shadowRoot = {
      getElementById: (id: string) => this.$[id] ?? null,
      querySelectorAll: () => [],
    };
  }

  /** Вендорский расчёт Tab-стопа секции: адаптер обязан его перекрыть. */
  _updateGridSectionFocusTarget(target?: ShimElement | null): void {
    if (target !== undefined && target !== null) target.tabIndex = 0;
  }

  clearCache(): void {}
  generateCellPartNames(): void {}
  scrollToIndex(): void {}
  getEventContext(): null {
    return null;
  }
}

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) =>
      tag === 'vaadin-grid' ? (new FakeGrid() as unknown as ShimElement) : new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

interface Harness {
  adapter: GridTableAdapter;
  grid: FakeGrid;
}

async function loadAdapter(): Promise<Harness> {
  shimDom();
  (globalThis as any).window = {
    etn: { ui: { setState: async () => undefined, getState: async () => null } },
  };
  const { vaadinGridAdapter } = await import('../src/renderer/lib/ui/table-grid.js');
  const adapter = vaadinGridAdapter();
  const grid = adapter.element as unknown as FakeGrid;
  adapter.setItems([]);
  return { adapter, grid };
}

describe('таблица: гашение вендорских Tab-стопов (9ccc567b)', () => {
  it('узлы шаблона сетки вне Tab: #table, #focusexit, ячейка пустого состояния', async () => {
    const { grid } = await loadAdapter();
    assert.equal(grid.$['table']!.tabIndex, -1, 'таблица вендора не ловит Tab');
    assert.equal(grid.$['focusexit']!.tabIndex, -1, 'выход фокуса вендора не ловит Tab');
    assert.equal(grid.$['emptystatecell']!.tabIndex, -1, 'ячейка пустого состояния не ловит Tab');
  });

  it('вендорский расчёт стопа секции перекрыт: цель остаётся вне Tab', async () => {
    const { grid } = await loadAdapter();
    const target = new ShimElement('td');
    target.tabIndex = 0;
    // Вендор зовёт этот метод при каждой пересборке виртуальных строк.
    grid._updateGridSectionFocusTarget(target as unknown as ShimElement);
    assert.equal(target.tabIndex, -1, 'перекрытие не даёт секции стать Tab-стопом');
  });

  it('переприменение при скролле: новая фокусная цель виртуализации гасится', async () => {
    const { adapter, grid } = await loadAdapter();
    const row = { id: 'r1' };
    adapter.setItems([row]);
    const focusable = new ShimElement('td');
    focusable.tabIndex = 0;
    grid._itemsFocusable = focusable;

    adapter.scrollToRow(row);

    assert.equal(focusable.tabIndex, -1, 'Tab-стоп новой цели секции погашен при скролле');
    assert.equal(grid.$['table']!.tabIndex, -1, 'статические узлы остаются вне Tab');
  });
});
