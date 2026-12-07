/**
 * Запись живых правок перед сменой поколения workspace (ошибка `b48d4737`,
 * класс `ceb98de2`).
 *
 * Симптом: `Ctrl+Tab` (другая вкладка сети) теряет правку заголовка/синонимов
 * мысли, заголовка и тела записи «Дневника», inline-переименования полки и
 * строки поиска карты. Корень: смена сети публикуется в store ДО сноса прежнего
 * workspace, а blur-коммиты читают адрес и сеть в момент записи — уже новые.
 *
 * Контракт:
 *  1. `flushLiveEdits()` рассылает событие документа `etn:flush-live-edits` —
 *     живые редакторы записывают правку; нужно полям, чей фокус держит сосед по
 *     группе правки (тело дневниковой записи при фокусе в её заголовке);
 *  2. фокус из редактируемого элемента переводится в `body` (реальная передача
 *     фокуса, а НЕ программный `blur()`: markdown-поле намеренно не коммитит
 *     `focusout` с `relatedTarget = null`);
 *  3. нередактируемый элемент и `body` фокус не трогают — но событие всё равно
 *     уходит (правка может быть открыта без фокуса);
 *  4. `openNetwork` вызывает правило ДО публикации новой сети/вкладки, пока
 *     ambient-контекст ещё старый; под модальным диалогом правило молчит;
 *  5. строка поиска карты сохраняет набранное по уходу фокуса, даже если поиск
 *     ещё не сработал (таймер 250 мс снимается сбросом модуля при пересборке).
 *
 * Прогон без живого окна: DOM-шим + разбор исходников (как в соседних тестах
 * `openNetwork`/search).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

type Dict = Record<string, unknown>;

const RENDERER = resolve(import.meta.dirname, '..', 'src', 'renderer');

/** События, разосланные документом за время теста. */
const docEvents: string[] = [];

/** Установка минимума глобалей: фокус наблюдаем, документ ведёт activeElement. */
function installDom(): void {
  (globalThis as Dict).HTMLElement = ShimElement;
  // Как в браузере: `isEditableTarget` сравнивает `tagName` в верхнем регистре.
  ShimElement.uppercaseTagNames = true;
  const body = new ShimElement('body');
  (globalThis as Dict).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body,
    documentElement: new ShimElement('html'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: (event: Event) => {
      docEvents.push(event.type);
      return true;
    },
    querySelector: () => null,
    activeElement: null,
    activeElementTracking: true,
    getSelection: () => null,
  } satisfies Dict;
  const win = (((globalThis as Dict).window as Dict | undefined) ??= {}) as Dict;
  win.document = (globalThis as Dict).document;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

installDom();

const { FLUSH_LIVE_EDITS_EVENT, flushLiveEdits } = await import('../src/renderer/lib/field-exit.js');

/** Активный элемент документа. */
function active(): any {
  return (globalThis as any).document.activeElement;
}

/** `body` шим-документа. */
function body(): any {
  return (globalThis as any).document.body;
}

describe('flushLiveEdits: живая правка до смены контекста', () => {
  it('редактируемое поле: фокус уходит в body, программного blur() нет', () => {
    docEvents.length = 0;
    const input = new ShimElement('input');
    body().append(input);
    let blurCalls = 0;
    input.addEventListener('blur', () => {
      blurCalls += 1;
    });
    input.focus();
    assert.equal(active(), input, 'поле в фокусе перед уходом');

    flushLiveEdits();

    assert.deepEqual(docEvents, [FLUSH_LIVE_EDITS_EVENT], 'живым редакторам разослан запрос записи');
    assert.equal(active(), body(), 'фокус передан в body');
    assert.equal(body().tabIndex, -1, 'body получил tabindex, как в панельном уровне');
    assert.equal(blurCalls, 0, 'blur() не вызывается: у markdown-поля это не коммит');
  });

  it('поле не в фокусе (body): событие уходит, фокус не трогается', () => {
    docEvents.length = 0;
    body().focus();
    flushLiveEdits();
    assert.deepEqual(docEvents, [FLUSH_LIVE_EDITS_EVENT], 'запрос записи не зависит от фокуса');
    assert.equal(active(), body());
  });

  it('нередактируемая цель (кнопка): событие уходит, фокус остаётся на кнопке', () => {
    docEvents.length = 0;
    const button = new ShimElement('button');
    body().append(button);
    button.focus();
    flushLiveEdits();
    assert.deepEqual(docEvents, [FLUSH_LIVE_EDITS_EVENT], 'запрос записи не зависит от фокуса');
    assert.equal(active(), button, 'фокус остался на кнопке');
  });

  it('CodeMirror-поверхность (`.cm-content`) считается полем правки', () => {
    docEvents.length = 0;
    const editor = new ShimElement('div');
    editor.className = 'cm-content';
    const host = new ShimElement('div');
    host.append(editor);
    body().append(host);
    editor.focus();
    flushLiveEdits();
    assert.equal(active(), body(), 'фокус передан в body');
  });
});

describe('правило подключено к смене поколения workspace', () => {
  it('openNetwork записывает правки до публикации новой сети и молчит под диалогом', () => {
    const app = readFileSync(resolve(RENDERER, 'app.ts'), 'utf8');
    const start = app.indexOf('export async function openNetwork(');
    assert.ok(start >= 0, 'openNetwork объявлена');
    const head = app.slice(start, start + 1200);
    assert.match(
      head,
      /if \(!hasOpenDialog\(\)\) flushLiveEdits\(\);/,
      'правило вызывается первым действием, под модальным диалогом — молчит',
    );
    const flushAt = head.indexOf('flushLiveEdits()');
    const seqAt = head.indexOf('++openNetworkSeq');
    assert.ok(flushAt >= 0 && seqAt > flushAt, 'правки записываются до запуска смены сети');
  });

  it('markdown-поле слушает запрос записи, пока оно в правке', () => {
    const field = readFileSync(resolve(RENDERER, 'editor', 'markdown-field.ts'), 'utf8');
    assert.match(
      field,
      /document\.addEventListener\(FLUSH_LIVE_EDITS_EVENT, onFlushLiveEdits\)/,
      'запрос записи подключён',
    );
    assert.match(
      field,
      /document\.removeEventListener\(FLUSH_LIVE_EDITS_EVENT, onFlushLiveEdits\)/,
      'слушатель снимается вместе с выходом из правки',
    );
  });

  it('строка поиска карты сохраняет набранное по уходу фокуса', () => {
    const search = readFileSync(resolve(RENDERER, 'search', 'search.ts'), 'utf8');
    assert.match(
      search,
      /input\.addEventListener\('blur', \(\) => \{\s*if \(searchTimer === null\) return;[\s\S]*?persistState\(\);/,
      'pending-ввод сохраняется отложенной записью при blur',
    );
  });
});
