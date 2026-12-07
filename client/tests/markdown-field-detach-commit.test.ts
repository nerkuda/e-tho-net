/**
 * Коммит правки markdown-поля, снятого с документа В ФОКУСЕ (ошибка ceb98de2).
 *
 * Симптом заказчика: правка постоянного комментария не сохранялась, если во
 * время редактирования нажать шорткей перехода на другую вкладку или панель.
 * Причина: вкладка редактора/сеть пересобирает панель, поле уезжает из
 * документа, а `focusout` приходит без `relatedTarget` (фокуса некуда
 * перейти). Единое правило выхода (`ea9c76d3`/`e2c6c66c`/`0cb75868`) такой
 * уход коммитом не считало — правка оставалась в отсоединённом поле и до
 * сервера не доходила.
 *
 * Контракт:
 *  1. поле в правке снято с документа, `focusout` без `relatedTarget` —
 *     правка записывается ОДИН раз (уход из поля, не Esc);
 *  2. живое поле на такой же `focusout` не коммитит: это внутренняя
 *     навигация (снятие вложенного редактора блока трансклюзии, программный
 *     `blur()`), а не уход пользователя;
 *  3. повторные `focusout`/события снятого поля запись не повторяют
 *     (контракт ошибки ecdb2e7a — зависшее поле не коммитит на каждый клик).
 *
 * Прогон без живого окна: DOM-шим + реальные `createMarkdownField` и
 * CodeMirror 6.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Слушатели `document` (watchOutsideTap вешает capture-pointerdown). */
const docListeners: Record<string, Array<(event: any) => void>> = {};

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
    addEventListener: (type: string, handler: (event: any) => void) => {
      (docListeners[type] ??= []).push(handler);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      docListeners[type] = (docListeners[type] ?? []).filter((fn) => fn !== handler);
    },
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
  // Шим-элементы не знают своего документа, а CodeMirror читает
  // `element.ownerDocument.defaultView` — отдаём ему общий шим-документ.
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
    clear: () => void ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
}

installShim();

const { store } = await import('../src/renderer/state.js');
store.update({ networkId: 'net-1' });

const { createMarkdownField, commitMarkdownField, disposeMarkdownField, editMarkdownField } =
  await import('../src/renderer/editor/markdown-field.js');
const { FLUSH_LIVE_EDITS_EVENT } = await import('../src/renderer/lib/field-exit.js');

/** Даёт отработать отложенной проверке снятия и async-цепочке коммита. */
async function settleAsync(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Поле с обязательным коммитом: `externalChanges` делает правку «грязной». */
function buildField(saves: string[]): ShimElement {
  return createMarkdownField({
    md: 'текст',
    html: '<p>текст</p>',
    externalChanges: () => true,
    onSave: async (md: string) => {
      saves.push(md);
      return `<p>${md}</p>`;
    },
  }) as unknown as ShimElement;
}

/** `focusout` из снимаемого поддерева: браузер не находит приёмника фокуса. */
function dispatchDetachFocusOut(root: ShimElement): void {
  root.dispatchEvent({
    type: 'focusout',
    target: root,
    relatedTarget: null,
    bubbles: true,
  });
}

/** Событие документа (слушатели шим-документа). */
function dispatchDocument(type: string): void {
  for (const handler of docListeners[type] ?? []) handler({ type });
}

describe('markdown-field: уход из правки снятием поля с документа коммитит', () => {
  it('снятое поле коммитит правку один раз и не повторяет запись', async () => {
    const saves: string[] = [];
    const host = new ShimElement('div');
    const root = buildField(saves);
    (globalThis as any).document.body.append(host);
    host.append(root);

    editMarkdownField(root as unknown as HTMLElement);
    assert.ok(root.classList.contains('md-field--editing'), 'поле в режиме правки');

    // Смена вкладки редактора/пересборка панели: поддерево снято с документа,
    // фокус ушёл без приёмника — браузер шлёт `focusout` с `relatedTarget = null`.
    host.remove();
    (host as any).isConnected = false;
    dispatchDetachFocusOut(root);
    assert.deepEqual(saves, [], 'коммит отложен: сперва проверяем, не вернулось ли поле');

    await settleAsync();
    assert.deepEqual(saves, ['текст'], 'снятое поле записало правку ровно один раз');

    // Повторный `focusout` снятого поля правку не переписывает (ошибка ecdb2e7a).
    dispatchDetachFocusOut(root);
    await settleAsync();
    assert.deepEqual(saves, ['текст'], 'повторной записи нет');

    disposeMarkdownField(root as unknown as HTMLElement);
  });

  it('живое поле на focusout без relatedTarget не коммитит (внутренняя навигация)', async () => {
    const saves: string[] = [];
    const host = new ShimElement('div');
    const root = buildField(saves);
    (globalThis as any).document.body.append(host);
    host.append(root);

    editMarkdownField(root as unknown as HTMLElement);
    // Снятие вложенного редактора блока/программный blur: поле остаётся в
    // документе — это не уход пользователя, коммита нет.
    dispatchDetachFocusOut(root);
    await settleAsync();
    assert.deepEqual(saves, [], 'живое поле по null-фокусу не коммитит');

    disposeMarkdownField(root as unknown as HTMLElement);
  });

  it('запрос смены поколения workspace записывает правку, даже если фокус у соседа группы', async () => {
    const saves: string[] = [];
    const host = new ShimElement('div');
    const root = buildField(saves);
    (globalThis as any).document.body.append(host);
    host.append(root);

    editMarkdownField(root as unknown as HTMLElement);
    // Единая правка дневниковой записи: тело в правке, фокус держит заголовок —
    // своего `focusout` у поля нет. Запрос смены поколения (Ctrl+Tab) обязан
    // записать правку до того, как сменится сеть (ошибка b48d4737).
    dispatchDocument(FLUSH_LIVE_EDITS_EVENT);
    await settleAsync();
    assert.deepEqual(saves, ['текст'], 'поле записало правку по запросу');

    await settleAsync();
    assert.deepEqual(saves, ['текст'], 'повторной записи нет (идемпотентность)');

    disposeMarkdownField(root as unknown as HTMLElement);
  });

  it('слушатель запроса снимается выходом в просмотр, а не только dispose', async () => {
    const saves: string[] = [];
    const host = new ShimElement('div');
    const root = buildField(saves);
    (globalThis as any).document.body.append(host);
    host.append(root);
    const flushListeners = (): number => (docListeners[FLUSH_LIVE_EDITS_EVENT] ?? []).length;

    assert.equal(flushListeners(), 0, 'в просмотре слушателя нет');
    editMarkdownField(root as unknown as HTMLElement);
    assert.equal(flushListeners(), 1, 'вход в правку подключает слушателя');

    // Внешний жест «Записать» (Ctrl+Enter из заголовка единой правки) ведёт
    // через commit → finishEdit → showView; тот обязан снять слушателя, иначе
    // он живёт до dispose и висит на полях, давно вышедших из правки.
    commitMarkdownField(root as unknown as HTMLElement);
    await settleAsync();
    assert.equal(flushListeners(), 0, 'выход в просмотр снимает слушателя');

    disposeMarkdownField(root as unknown as HTMLElement);
  });
});
