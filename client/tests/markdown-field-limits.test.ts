/**
 * Markdown-поле: пределы длины значения и пометки (задача 3e106642; требования
 * 8dae3d86, 275f708e, a3bcc5a1; решение предполёта 14.12.2026).
 *
 * Контракт:
 *  1. жёсткий предел блокирует РОСТ значения фильтром транзакций CodeMirror,
 *     но не обрезает сохранённое длинное значение: 900 при пределе 600 видно
 *     целиком и помечено ошибкой;
 *  2. пока длина больше предела, рост блокируется, удаление разрешено; после
 *     сокращения до предела действует обычный предел; «900 → выделить всё →
 *     вставить 700» проходит (длина уменьшилась), пометка остаётся;
 *  3. undo/redo не подчиняются фильтру (история CM шлёт их с `filter: false`) —
 *     отмена удаления возвращает прежний текст;
 *  4. рекомендуемый предел (6000/4000) только помечает превышение
 *     предупреждением — набор и сохранение свободны;
 *  5. технический предел 20 000 блокирует рост без пометки (серверной проверки
 *     нет — «изменения не сохранятся» было бы неправдой);
 *  6. счёт — кодовые точки Unicode: суррогатная пара — один знак, предел не
 *     режется посередине пары;
 *  7. счётчик и пометка живут в корне поля (видны в просмотре и правке),
 *     обновляются на вводе и `setMarkdownField`.
 *
 * Прогон без живого окна: DOM-шим + реальные `createMarkdownField` и
 * CodeMirror 6 (прецедент — `markdown-field-comment-gestures.test.ts`).
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  // CodeMirror различает окно и узел через `instanceof Window`.
  (globalThis as any).Window = class Window {};
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: () => null,
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
    createTextNode: (text: string) => {
      const node = new ShimElement('#text');
      node.textContent = text;
      return node;
    },
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['getSelection'] = () => null;
  win['etn'] = { ui: { getState: async () => null, setState: async () => undefined } };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  // Раскладки в шиме нет: замеры CodeMirror по кадрам не запускаем.
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  doc.defaultView = win;
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* раскладка/мутации в шиме не наблюдаются */
    }
    disconnect(): void {
      /* no-op */
    }
    takeRecords(): unknown[] {
      return [];
    }
  };
  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
}

installShim();

const { store } = await import('../src/renderer/state.js');
store.update({ networkId: 'net-1' });

const { createMarkdownField, editMarkdownField, disposeMarkdownField, setMarkdownField, markdownFieldValue } =
  await import('../src/renderer/editor/markdown-field.js');
const { codePointLength } = await import('../src/renderer/lib/text.js');
const { HOME_COMMENT_RECOMMENDED_MAX, NETWORK_CONVENTIONS_RECOMMENDED_MAX } = await import(
  '../src/renderer/lib/network-field-limits.js'
);
type FieldLengthHintOptions = import('../src/renderer/lib/ui/field.js').FieldLengthHintOptions;

const mounted: HTMLElement[] = [];

/** Поле в просмотре, прикреплённое к документу шима. */
function mountField(md: string, lengthLimit?: FieldLengthHintOptions): HTMLElement {
  const root = createMarkdownField({
    md,
    html: '',
    ...(lengthLimit === undefined ? {} : { lengthLimit }),
  });
  (globalThis as any).document.body.append(root);
  mounted.push(root);
  return root;
}

function enterEdit(root: HTMLElement): EditorView {
  editMarkdownField(root);
  assert.ok(root.classList.contains('md-field--editing'), 'поле в правке');
  const editorDom = root.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

function hint(root: HTMLElement): HTMLElement | null {
  return root.querySelector('.ui-field-length') as HTMLElement | null;
}

/** Текст счётчика `N/предел`; `null` — счётчика нет. */
function counterText(root: HTMLElement): string | null {
  return root.querySelector('.ui-field-counter')?.textContent ?? null;
}

/** Текст пометки; `null` — пометки нет. */
function markText(root: HTMLElement): string | null {
  return root.querySelector('.ui-field-length-mark')?.textContent ?? null;
}

function hasTone(root: HTMLElement, tone: 'error' | 'warning'): boolean {
  return hint(root)?.classList.contains(`ui-field-length--${tone}`) === true;
}

/** Один пользовательский ввод: вставка `insert` в позицию `from..to`. */
function userChange(
  view: EditorView,
  spec: { from: number; to?: number; insert: string; userEvent: string },
): void {
  view.dispatch({
    changes: { from: spec.from, to: spec.to ?? spec.from, insert: spec.insert },
    userEvent: spec.userEvent,
  });
}

afterEach(() => {
  for (const root of mounted.splice(0)) disposeMarkdownField(root);
});

describe('markdown-field: предел длины значения и пометки', () => {
  it('счёт длины — кодовые точки: суррогатная пара считается одним знаком', () => {
    assert.equal(codePointLength('текст'), 5);
    assert.equal('😀'.length, 2, 'в UTF-16 эмодзи — две единицы');
    assert.equal(codePointLength('😀'), 1, 'для поля эмодзи — один знак');
    assert.equal(codePointLength('a😀b'), 3);
  });

  it('сохранённые 900 при пределе 600: целиком, помечено, рост блокирован, удаление разрешено', () => {
    const md = 'о'.repeat(900);
    const root = mountField(md, { hard: 600 });

    // Просмотр: значение не обрезано, счётчик фактической длины, ошибка.
    assert.equal(markdownFieldValue(root), md, 'сохранённое значение не обрезано');
    assert.equal(counterText(root), '900/600', 'счётчик фактической длины');
    assert.equal(hasTone(root, 'error'), true, 'пометка — ошибка');
    assert.equal(
      markText(root),
      'превышен предел — 600 знаков (изменения этого поля не сохранятся, пока длина больше 600)',
    );

    const view = enterEdit(root);
    assert.equal(view.state.doc.length, 900, 'в правку пришло всё значение');

    // Ввод, увеличивающий длину, блокируется.
    userChange(view, { from: view.state.doc.length, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 900, 'рост сверх фактической длины блокирован');
    assert.equal(counterText(root), '900/600');

    // Удаление разрешено — пометка остаётся, пока длина больше 600.
    userChange(view, { from: 800, to: 900, insert: '', userEvent: 'delete.selection' });
    assert.equal(view.state.doc.length, 800, 'удаление прошло');
    assert.equal(counterText(root), '800/600');
    assert.equal(hasTone(root, 'error'), true);

    // Пока длина больше 600, ввод по-прежнему блокируется.
    userChange(view, { from: 800, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 800, 'рост при 800 всё ещё блокирован');

    // Сокращение до 600 — пометка снимается, дальше действует обычный предел.
    userChange(view, { from: 600, to: 800, insert: '', userEvent: 'delete.selection' });
    assert.equal(counterText(root), '600/600');
    assert.equal(markText(root), '', 'на пределе пометки нет');
    assert.equal(hasTone(root, 'error'), false);

    userChange(view, { from: 600, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 600, 'на пределе 600 ввод блокируется');
  });

  it('«900 → выделить всё → вставить 700» проходит, пометка остаётся', () => {
    const root = mountField('о'.repeat(900), { hard: 600 });
    const view = enterEdit(root);
    userChange(view, { from: 0, to: 900, insert: 'я'.repeat(700), userEvent: 'input.paste' });
    assert.equal(view.state.doc.length, 700, 'замена короче фактической длины проходит');
    assert.equal(counterText(root), '700/600');
    assert.equal(hasTone(root, 'error'), true, 'пометка остаётся — сохранение поля отклонит сервер');
  });

  it('undo удаления возвращает прежний текст выше предела', () => {
    const root = mountField('о'.repeat(900), { hard: 600 });
    const view = enterEdit(root);
    userChange(view, { from: 800, to: 900, insert: '', userEvent: 'delete.selection' });
    assert.equal(view.state.doc.length, 800);
    undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
    assert.equal(view.state.doc.length, 900, 'история CM не подчиняется фильтру роста');
    assert.equal(counterText(root), '900/600');
  });

  it('рекомендуемый предел 6000 помечает, но не блокирует набор', () => {
    const root = mountField('п'.repeat(7000), {
      hard: 20_000,
      recommended: NETWORK_CONVENTIONS_RECOMMENDED_MAX,
      markHard: false,
    });
    assert.equal(counterText(root), '7000/6000', 'показывается рекомендованный предел');
    assert.equal(hasTone(root, 'warning'), true);
    assert.equal(hasTone(root, 'error'), false, 'рекомендуемый предел — не ошибка');
    assert.equal(markText(root), 'сверх рекомендуемого объёма — 6000 знаков');

    const view = enterEdit(root);
    userChange(view, { from: 7000, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 7001, 'рост при рекомендованном пределе свободен');
    assert.equal(hasTone(root, 'warning'), true);

    userChange(view, { from: 6000, to: 7001, insert: '', userEvent: 'delete.selection' });
    assert.equal(view.state.doc.length, 6000);
    assert.equal(markText(root), '', 'на рекомендованном пределе пометки нет');
    assert.equal(hasTone(root, 'warning'), false);
  });

  it('HOME: рекомендуемые 4000 — пометка без блокировки', () => {
    const root = mountField('т'.repeat(5000), { recommended: HOME_COMMENT_RECOMMENDED_MAX });
    assert.equal(counterText(root), '5000/4000');
    assert.equal(hasTone(root, 'warning'), true);
    assert.equal(markText(root), 'сверх рекомендуемого объёма — 4000 знаков');
    const view = enterEdit(root);
    userChange(view, { from: 5000, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 5001, 'набор не блокируется');
  });

  it('технический 20 000: рост блокируется, пометки нет, значение не обрезано', () => {
    const md = 'т'.repeat(25_000);
    const root = mountField(md, { hard: 20_000, counter: false, markHard: false });
    assert.equal(markdownFieldValue(root), md, 'значение сверх 20 000 не обрезано');
    assert.equal(counterText(root), null, 'счётчика нет');
    assert.equal(markText(root), '', 'пометки нет — серверной проверки объёма нет');
    assert.equal(hint(root)?.hidden, true, 'строка длины скрыта');

    const view = enterEdit(root);
    userChange(view, { from: 25_000, insert: 'x', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 25_000, 'рост сверх 20 000 блокирован');
    userChange(view, { from: 24_000, to: 25_000, insert: '', userEvent: 'delete.selection' });
    assert.equal(view.state.doc.length, 24_000, 'удаление разрешено');
  });

  it('счётчик считает кодовые точки: 600 эмодзи — на пределе, 601-й блокируется', () => {
    const root = mountField('😀'.repeat(600), { hard: 600 });
    assert.equal(counterText(root), '600/600', '600 эмодзи — 600 знаков, не 1200');
    assert.equal(markText(root), '');
    const view = enterEdit(root);
    assert.equal(view.state.doc.length, 1200, 'в UTF-16 это 1200 единиц');
    userChange(view, { from: 1200, insert: '😀', userEvent: 'input.paste' });
    assert.equal(view.state.doc.length, 1200, '601-й знак блокирован, пара не разрезана');
    userChange(view, { from: 1198, to: 1200, insert: '', userEvent: 'delete.selection' });
    assert.equal(counterText(root), '599/600', 'удаление эмодзи снимает ровно один знак');
  });

  it('команда панели ограничена пределом: транзакция без userEvent не растит длину', () => {
    const root = mountField('о'.repeat(900), { hard: 600 });
    const view = enterEdit(root);
    // `applyEdit` (кнопки форматирования) и `insertAtCaret` (картинки, ссылки)
    // шлют транзакции без `userEvent` — правило границ действует и на них.
    view.dispatch({ changes: { from: 900, insert: 'б'.repeat(100) } });
    assert.equal(view.state.doc.length, 900, 'рост командой панели блокирован');
    view.dispatch({ changes: { from: 0, to: 900, insert: 'я'.repeat(700) } });
    assert.equal(view.state.doc.length, 700, 'сокращение командой проходит');
    assert.equal(counterText(root), '700/600');
  });

  it('setMarkdownField — программная синхронизация: предел к ней не применяется', () => {
    const root = mountField('а'.repeat(100), { hard: 600 });
    const view = enterEdit(root);
    assert.equal(view.state.doc.length, 100);
    // Внешний снапшот/слияние приходят снаружи — показываются целиком.
    setMarkdownField(root, 'в'.repeat(1000), '');
    assert.equal(markdownFieldValue(root), 'в'.repeat(1000));
    assert.equal(view.state.doc.length, 1000, 'синхронизация заменила текст выше предела');
    assert.equal(counterText(root), '1000/600');
    assert.equal(hasTone(root, 'error'), true, 'превышение помечено');
  });

  it('после программной синхронизации предел снова действует (docSyncDepth сброшен)', () => {
    const root = mountField('а'.repeat(100), { hard: 600 });
    const view = enterEdit(root);
    // Продуктовый путь: setMarkdownField → handles.set → syncEditorValue.
    setMarkdownField(root, 'в'.repeat(1000), '');
    assert.equal(view.state.doc.length, 1000, 'синхронизация показала 1000');
    // Счётчик вложенности обязан вернуться к нулю в finally: иначе
    // пользовательский рост навсегда обходил бы предел.
    userChange(view, { from: 1000, insert: 'г', userEvent: 'input.type' });
    assert.equal(view.state.doc.length, 1000, 'после синхронизации рост сверх предела блокирован');
  });

  it('без lengthLimit счётчика и пометки нет', () => {
    const root = mountField('обычный текст');
    assert.equal(hint(root), null, 'строки длины нет');
    const view = enterEdit(root);
    userChange(view, { from: 13, insert: 'x'.repeat(500), userEvent: 'input.paste' });
    assert.equal(view.state.doc.length, 513, 'поле без предела не ограничивает');
  });
});
