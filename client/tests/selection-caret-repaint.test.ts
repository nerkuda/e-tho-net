/**
 * Гейт контракта каретки для панели выделенных (замечание приёмки 02a99e32):
 * владелец контейнера каретки обязан позвать `applyCaretFrame()` после СВОЕЙ
 * отрисовки (`lib/ui/current-element.ts`, контракт `applyCaretFrame`). Панель
 * выделения пересобирает строки точечно (`replaceWith` в `render()` и
 * `applyResolvedRows()`), и без repaint признак `.ui-caret-frame` оставался на
 * снятом узле: рамка текущей строки терялась, пока соседняя панель (задачи) не
 * сделает свой глобальный repaint.
 *
 * Гейт поведенческий: монтируется РЕАЛЬНАЯ панель на подставном мосте
 * `window.etn` (образец окружения — `guard-selection-resolve-loop.test.ts`).
 * Соседних панелей в юните НЕТ — значит, уцелевшая рамка может прийти только от
 * собственного вызова панели. Проверяется:
 *   1. каретка на строке рисует рамку;
 *   2. внешняя инвалидация (`invalidateSelectionThought`) пересобирает строку —
 *      узел новый, а рамка снова на нём (без чужого repaint);
 *   3. точечное применение разрешённого имени (`applyResolvedRows` по ответу
 *      resolve) тоже возвращает рамку на пересобранную строку.
 *
 * Мутации, обязанные краснить этот файл:
 *   • убрать `applyCaretFrame()` в конце `render()` — п. 2;
 *   • убрать `applyCaretFrame()` в конце `applyResolvedRows()` — п. 3.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { ThoughtRef } from '@etn/shared';

import { dispatchKeyEvent } from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NET = '00000000-0000-4000-8000-00000000000a';
const X = '00000000-0000-4000-8000-0000000000a01';
const TYPE_ID = '00000000-0000-4000-8000-000000000010';

/** Минимальный DOM-шим — тот же набор, что у `guard-selection-resolve-loop.test.ts`. */
function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: new ShimElement('html'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
    getSelection: () => null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = (handler: (...args: any[]) => void, ms?: number, ...rest: any[]) => {
    if ((ms ?? 0) > 1000) return 0;
    return (globalThis as any).setTimeout(handler, ms, ...rest);
  };
  win.clearTimeout = (id: any) => (globalThis as any).clearTimeout(id);
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1600;
  win.innerHeight = 900;
  win.requestAnimationFrame = (cb: (t: number) => void) =>
    (globalThis as any).setTimeout(() => cb(Date.now()), 0);
  win.cancelAnimationFrame = (id: any) => (globalThis as any).clearTimeout(id);
  (globalThis as any).requestAnimationFrame = win.requestAnimationFrame;
  (globalThis as any).cancelAnimationFrame = win.cancelAnimationFrame;
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  (globalThis as any).getComputedStyle = win.getComputedStyle;
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

function thoughtRef(id: string, title: string): ThoughtRef {
  return {
    id,
    title,
    type_id: TYPE_ID,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

/** Имя, которое вернёт `thoughts.resolve` на следующий запрос (тест меняет его). */
let resolvedTitle = 'Персоны';
/** Отказ `thoughts.resolve` (сеть/сервер недоступны) — ответа не будет. */
let resolveFails = false;

/** Мост `window.etn`: resolve отвечает сразу, остальное — пустые заглушки. */
function stubEtn(): void {
  const win = (globalThis as any).window as Record<string, unknown>;
  win.etn = {
    thoughts: {
      resolve: async (_networkId: string, ids: string[]) => {
        if (resolveFails) throw new Error('offline');
        return ids.map((id) => thoughtRef(id, resolvedTitle));
      },
      get: async (id: string) => ({ id }),
      neighbors: async () => [],
    },
    comments: { list: async () => [] },
    attachments: { list: async () => [] },
    links: { listByThought: async () => [] },
  };
}

type SelectionModule = typeof import('../src/renderer/selection/selection.js');
type StoreModule = typeof import('../src/renderer/state.js').store;

let selection: SelectionModule;
let store: StoreModule;
let host: ShimElement;
let teardown: () => void;
let caret: typeof import('../src/renderer/lib/ui/current-element.js');

beforeEach(async () => {
  resolvedTitle = 'Персоны';
  resolveFails = false;
  shimDom();
  stubEtn();
  const state = await import('../src/renderer/state.js');
  store = state.store;
  store.resetNetwork();
  store.update({ screen: 'workspace', networkId: NET } as any);
  caret = await import('../src/renderer/lib/ui/current-element.js');
  caret.currentElementInternals.reset();
  selection = await import('../src/renderer/selection/selection.js');
  host = new ShimElement('div');
  teardown = selection.mountSelection(host as unknown as HTMLElement);
});

afterEach(() => {
  teardown();
  store.update({ selection: [] });
});

/** Дать отработать континуациям промисов и микрозадаче scheduleRender. */
async function flush(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

/** Строка панели по id выделенной мысли (внешний узел контейнера каретки). */
function rowOf(id: string): HTMLElement | null {
  return host.querySelector(`[data-selection-id="${id}"]`) as unknown as HTMLElement | null;
}

function hasFrame(row: HTMLElement | null): boolean {
  return row !== null && row.classList.contains(caret.CARET_FRAME_CLASS);
}

describe('панель выделенных: рамка каретки переживает свою перерисовку (02a99e32)', () => {
  it('отказ resolve: строку пересобрал сам render() — рамка на новом узле', async () => {
    store.update({ selection: [X] });
    await flush();
    const before = rowOf(X);
    assert.ok(before !== null, 'строка выделения отрисована');

    caret.setCurrent('workspace.selection', X);
    assert.equal(hasFrame(before), true, 'каретка рисует рамку на строке');

    // Ответа resolve не будет (сервер недоступен) — единственный repaint после
    // пересборки строки это вызов самой панели в конце `render()`.
    resolveFails = true;
    selection.invalidateSelectionThought(X);
    await flush();

    const after = rowOf(X);
    assert.ok(after !== null, 'строка осталась в панели');
    assert.notEqual(after, before, 'render() пересобрал строку новым узлом');
    assert.equal(hasFrame(after), true, 'рамка каретки вернулась на новый узел');
    assert.equal(hasFrame(before), false, 'на снятом узле рамки нет');
  });

  it('ответ resolve (applyResolvedRows) тоже возвращает рамку на пересобранную строку', async () => {
    store.update({ selection: [X] });
    await flush();
    const first = rowOf(X);
    assert.ok(first !== null);
    caret.setCurrent('workspace.selection', X);
    assert.equal(hasFrame(first), true);

    // resolve приносит новое имя: applyResolvedRows собирает строку заново.
    resolvedTitle = 'Персоны (resolve)';
    selection.invalidateSelectionThought(X);
    await flush();

    const rebuilt = rowOf(X);
    assert.ok(rebuilt !== null);
    assert.notEqual(rebuilt, first, 'applyResolvedRows заменил узел строки');
    assert.equal(hasFrame(rebuilt), true, 'рамка переехала на пересобранную строку');
  });
});

/** Клавиатурное нажатие через диспетчер (capture → bubble), как из окна. */
function keydown(key: string, target: HTMLElement | null): boolean {
  const event = {
    type: 'keydown',
    key,
    code: key,
    target,
    repeat: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: (): void => undefined,
    stopImmediatePropagation: (): void => undefined,
  };
  return (
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'capture') ||
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'bubble')
  );
}

describe('панель выделенных: ↑/↓ двигают каретку (решение заказчика 2026-11-28)', () => {
  const Y = '00000000-0000-4000-8000-0000000000a02';

  /** Список панели и его узлы для двух выделенных мыслей. */
  async function twoRows(): Promise<{
    listEl: ShimElement;
    first: HTMLElement;
    second: HTMLElement;
  }> {
    store.update({ selection: [X, Y] });
    await flush();
    const listEl = host.querySelector('.selection-list') as unknown as ShimElement;
    const first = rowOf(X);
    const second = rowOf(Y);
    assert.ok(listEl !== null, 'список панели смонтирован');
    assert.ok(first !== null && second !== null, 'обе строки выделения отрисованы');
    // Фокус попал в список — контекст клавиатуры списка взведён (как `focusin` окна).
    listEl.emit('focusin');
    return { listEl, first: first as HTMLElement, second: second as HTMLElement };
  }

  it('↓ переводит каретку на следующую строку, ↑ возвращает назад', async () => {
    const { first, second } = await twoRows();
    caret.setCurrent('workspace.selection', X);
    assert.equal(hasFrame(first), true, 'стартовая каретка на первой строке');

    const down = keydown('ArrowDown', first);
    assert.equal(down, true, '↓ обработана навигацией списка');
    assert.equal(caret.getCurrent('workspace.selection'), Y, 'каретка перешла на вторую строку');
    assert.equal(hasFrame(second), true, 'рамка каретки на второй строке');
    assert.equal(hasFrame(first), false, 'с прежней строки рамка снята');

    keydown('ArrowUp', second);
    assert.equal(caret.getCurrent('workspace.selection'), X, '↑ вернула каретку на первую строку');
    assert.equal(hasFrame(first), true, 'рамка вернулась на первую строку');
  });

  it('на краях списка ↑/↓ каретку не двигают', async () => {
    const { first } = await twoRows();
    caret.setCurrent('workspace.selection', X);

    keydown('ArrowUp', first);
    assert.equal(caret.getCurrent('workspace.selection'), X, 'каретка осталась на первой строке');
    assert.equal(hasFrame(first), true, 'рамка на месте');
  });
});
