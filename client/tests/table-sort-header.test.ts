/**
 * Сортируемая шапка таблицы — клавиатурный путь (требование fc1bf2ce, задача
 * fd6aa128).
 *
 * Проверяем контракт колонки адаптера Vaadin Grid:
 *   • сортируемая колонка рендерит в шапку настоящую кнопку (Tab + Enter/Space —
 *     нативные), клик по кнопке просит сортировку тем же путём, что клик по
 *     заголовку раньше;
 *   • направление объявлено `aria-sort` (ascending/descending/none);
 *   • несортируемая колонка остаётся простым текстом — «мёртвой» кнопки нет.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

import { tableGridInternals } from '../src/renderer/lib/ui/table-grid.js';
import type { GridColumnSpec } from '../src/renderer/lib/ui/table-grid.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const { ariaSortOf, buildColumn } = tableGridInternals;

function installShim(): void {
  (globalThis as Record<string, unknown>).HTMLElement = ShimElement;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  };
}

installShim();

function columnSpec(overrides: Partial<GridColumnSpec> = {}): GridColumnSpec {
  return {
    key: 'occurred',
    header: 'Время',
    sortable: true,
    sortDir: null,
    render: () => new ShimElement('span') as unknown as Node,
    ...overrides,
  };
}

/** Первый узел внутри корня шапки (рендер кладёт туда кнопку или текст). */
function buttonOf(root: ShimElement): ShimElement | null {
  return (root.children[0] as unknown as ShimElement) ?? null;
}

describe('сортируемая шапка: кнопка и направление (fc1bf2ce)', () => {
  it('сортируемая колонка рендерит кнопку с ключом сортировки', () => {
    const column = buildColumn(columnSpec(), () => undefined) as any;
    const root = new ShimElement('div');
    column.headerRenderer(root, column, {});

    const button = buttonOf(root);
    assert.ok(button !== null, 'в шапке есть кнопка — Tab и Enter/Space нативные');
    assert.equal(button!.textContent, 'Время');
    assert.equal(button!.dataset['sortKey'], 'occurred');
    assert.ok(
      String(button!.className).includes('ui-btn'),
      'кнопка — член дизайн-системы (lib/ui), а не свой контрол',
    );
  });

  it('клик по кнопке просит сортировку ключом колонки', () => {
    const asked: string[] = [];
    const column = buildColumn(columnSpec(), (key) => asked.push(key)) as any;
    const root = new ShimElement('div');
    column.headerRenderer(root, column, {});

    buttonOf(root)?.click();
    assert.deepEqual(asked, ['occurred']);
  });

  it('направление объявлено: ascending/descending/none', () => {
    assert.equal(ariaSortOf('asc'), 'ascending');
    assert.equal(ariaSortOf('desc'), 'descending');
    assert.equal(ariaSortOf(null), 'none');

    const asc = buildColumn(columnSpec({ sortDir: 'asc' }), () => undefined) as any;
    const ascRoot = new ShimElement('div');
    asc.headerRenderer(ascRoot, asc, {});
    const ascButton = buttonOf(ascRoot)!;
    assert.equal(
      ascButton.getAttribute('aria-sort'),
      'ascending',
      'aria-sort на кнопке, когда ячейка шапки недоступна',
    );
    assert.equal(ascButton.dataset['sortDir'], 'asc');
  });

  it('несортируемая колонка — текст без кнопки', () => {
    const column = buildColumn(columnSpec({ sortable: false }), () => undefined) as any;
    const root = new ShimElement('div');
    column.headerRenderer(root, column, {});

    assert.equal(buttonOf(root), null, 'мёртвой кнопки нет');
    assert.equal(root.textContent, 'Время');
  });
});
