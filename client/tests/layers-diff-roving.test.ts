/**
 * Список отличий слоя — roving-каретка (стандарт 6136196f, задача 9ccc567b).
 *
 * Контракт: `.diff-list` и его строки — ОДНА остановка Tab; остановка — строка
 * кликабельной мысли (без каретки первая), остальные строки и контролы — вне
 * Tab-обхода; ↑/↓ и Home/End ведёт общий фасад списка; Enter/Space по-прежнему
 * открывают постраничный дифф существующим контекстом `layers-diff-row`.
 *
 * Диалог монтируется НАСТОЯЩИЙ (`openDiffDialog`) под общим DOM-шимом, как в
 * `layers-diff-dialog.test.ts`: источник данных — только `layers.diffPage`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

function installShim(): void {
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    activeElementTracking: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).window = {
    document: doc,
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

installShim();

/** Ответ страницы: три изменённые мысли; связей нет — все строки кликабельны. */
function page(): Record<string, unknown> {
  return {
    counts: {
      'links.added': 0,
      'links.removed': 0,
      'links.type_changed': 0,
      'links.reorder_collapsed': 0,
      'links.reparented': 0,
      'overridden.thought_ids': 3,
      'overridden.link_ids': 0,
    },
    links: {},
    overridden: { thought_ids: ['t1', 't2', 't3'], link_ids: [] },
    limit: 100,
    truncated: false,
    reason: null,
    next_cursor: null,
  };
}

const etnMock = {
  layers: {
    diffPage: async () => page(),
    thoughtDiff: async (_networkId: string, _layerId: string, thoughtId: string) => ({
      layer: { id: 'l1', title: 'Правки' },
      target_layer: { id: 'base', title: 'Основа' },
      thought_id: thoughtId,
      title: `Мысль ${thoughtId}`,
      kind: 'changed' as const,
      fields: [],
    }),
  },
  thoughts: {
    resolve: async (_networkId: string, ids: string[]) =>
      ids.map((id) => ({ id, title: `Мысль ${id}` })),
  },
};

(globalThis as any).window.etn = etnMock;

const { store } = await import('../src/renderer/state.js');
const { closeDialog } = await import('../src/renderer/lib/dialog.js');
const { openDiffDialog } = await import('../src/renderer/screens/layers.js');
const keymap = await import('../src/renderer/lib/keymap.js');

store.update({
  layers: [
    { id: 'base', title: 'Основа', parent_id: null, is_base: true, depth: 0 } as any,
    { id: 'l1', title: 'Правки', parent_id: 'base', is_base: false, depth: 1 } as any,
  ],
});

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function active(): ShimElement | null {
  return ((globalThis as any).document.activeElement ?? null) as ShimElement | null;
}

function press(target: ShimElement, key: string): boolean {
  return keymap.dispatchKeyEvent({
    key,
    // Реальное событие пробела несёт `code: 'Space'` — по нему сочетание и
    // сопоставляется в реестре (`lib/ui/list.ts`, запись `list.activate.space`).
    code: key === ' ' ? 'Space' : key,
    target,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent);
}

function closeAllDialogs(): void {
  while (body().querySelector('.dialog-backdrop') !== null) closeDialog();
}

describe('список отличий слоя: roving-каретка (6136196f, задача 9ccc567b)', () => {
  it('одна остановка Tab на кликабельной строке; стрелки и Enter работают', async () => {
    await openDiffDialog('net', 'l1');
    try {
      const listHost = body().querySelector('.diff-list');
      assert.ok(listHost !== null, 'список отличий смонтирован');
      await flush();
      await flush();

      // Все три строки — кликабельные мысли.
      const rows = listHost!.querySelectorAll('.diff-row-thought');
      assert.equal(rows.length, 3, 'три строки изменённых мыслей');
      assert.equal(listHost!.tabIndex, -1, 'корень списка вне Tab-обхода');
      const stops = rows.filter((row) => row.tabIndex === 0);
      assert.equal(stops.length, 1, 'ровно одна строка — остановка Tab');
      assert.equal(stops[0], rows[0], 'без каретки остановка — первая строка');
      for (const row of rows.slice(1)) {
        assert.equal(row.tabIndex, -1, 'остальные строки вне Tab-обхода');
      }

      // Вход Tab: каретка усыновляет строку, ↓ идёт по списку.
      rows[0]!.focus();
      listHost!.emit('focusin', { target: rows[0] });
      assert.equal(press(rows[0]!, 'ArrowDown'), true, 'ArrowDown обработан списком');
      assert.equal(active(), rows[1], 'DOM-фокус перешёл на вторую строку');
      assert.equal(rows[1]!.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
      assert.equal(rows[0]!.tabIndex, -1, 'прежняя строка выведена из Tab-обхода');
      assert.equal(rows[1]!.classList.contains('is-current'), true, 'каретка и фокус согласованы');

      // Enter на строке проваливается из фасада в существующий контекст
      // `layers-diff-row` и открывает постраничный дифф.
      assert.equal(press(rows[1]!, 'Enter'), true, 'Enter на строке обработан');
      await flush();
      const dialogs = body().querySelectorAll('.dialog-backdrop');
      assert.equal(dialogs.length, 2, 'открылся диалог постраничного диффа');
    } finally {
      closeAllDialogs();
    }
  });

  it('пробел на строке открывает дифф так же, как Enter (запись list.activate.space)', async () => {
    await openDiffDialog('net', 'l1');
    try {
      const listHost = body().querySelector('.diff-list');
      await flush();
      await flush();
      const rows = listHost!.querySelectorAll('.diff-row-thought');
      rows[0]!.focus();
      listHost!.emit('focusin', { target: rows[0] });
      assert.equal(press(rows[0]!, ' '), true, 'пробел на строке обработан');
      await flush();
      assert.equal(
        body().querySelectorAll('.dialog-backdrop').length,
        2,
        'пробел открыл постраничный дифф',
      );
    } finally {
      closeAllDialogs();
    }
  });
});
