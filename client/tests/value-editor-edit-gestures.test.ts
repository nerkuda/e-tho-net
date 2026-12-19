/**
 * Клавиатурный контракт правки скалярного значения свойства (ошибка
 * `a34406af`, сценарий `de1c4f20` шаг 6, согласован заказчиком 2026-12-06):
 *
 *  • `Ctrl+Enter` — сохранить введённое и выйти из правки;
 *  • `Escape` — отменить правку: вернуть последнее сохранённое значение
 *    (baseline) и выйти БЕЗ записи;
 *  • уход фокуса (blur) — сохраняет введённое, как и раньше.
 *
 * Таблица — по видам скалярного значения (`text`, `url`, `number`, `date`), а
 * не по одному полю: жест принадлежит каркасу правки значения, а не текстовому
 * редактору (инструкция «Исправить ошибку», «Класс, а не случай»).
 *
 * Харнесс — общий DOM-шим (Node, без jsdom); жесты идут через диспетчер
 * контекстов `lib/keymap.ts` — иначе локальный обработчик ловил бы сторож
 * единственной точки перехвата.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NETWORK_ID = 'n1';

/** Минимальные DOM-глобалы редактора значения. */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  if ((globalThis as any).document !== undefined) return;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
    body: new ShimElement('body'),
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['innerWidth'] = 1024;
  win['innerHeight'] = 768;
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
  win['dispatchEvent'] = () => undefined;
  win['setTimeout'] = setTimeout;
  win['clearTimeout'] = clearTimeout;
}

/** Даёт осесть асинхронной цепочке `save`. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

/** Первое поле ввода в поддереве собранного редактора (или `null`). */
function findInputOrNull(node: ShimElement): ShimElement | null {
  if (node.tagName === 'input') return node;
  for (const child of node.children) {
    const hit = findInputOrNull(child);
    if (hit !== null) return hit;
  }
  return null;
}

/** Первое поле ввода: редактор обязан его содержать. */
function findInput(node: ShimElement): ShimElement {
  const found = findInputOrNull(node);
  if (found === null) throw new Error('поле ввода значения не найдено');
  return found;
}

/** Нажатие клавиши для диспетчера: то, что читают сочетания и обработчики. */
function keyEvent(init: {
  key: string;
  code: string;
  keyCode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
}): KeyboardEvent {
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code,
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* событие не путешествует по DOM в тесте */
    },
  };
  return event as unknown as KeyboardEvent;
}

/** Вид скалярного значения и его данные для трёх жестов. */
interface KindCase {
  /** Имя вида в отчёте и тексте проверки. */
  name: string;
  /** Определение свойства для общего редактора. */
  definition: Record<string, unknown>;
  /** Исходное (сохранённое) значение. */
  initial: unknown;
  /** Набранное в поле значение (как строка `input.value`). */
  dirty: string;
  /** Каким обязан стать `input.value` после отмены (baseline). */
  restored: string;
  /** Что обязано уйти в `save` при сохранении. */
  saved: unknown;
}

const KINDS: readonly KindCase[] = [
  {
    name: 'text',
    definition: { property_id: 'p-text', key: 'текст', value_type: 'text', config: {}, required: false },
    initial: 'старое',
    dirty: 'новое',
    restored: 'старое',
    saved: 'новое',
  },
  {
    name: 'url',
    definition: { property_id: 'p-url', key: 'ссылка', value_type: 'url', config: {}, required: false },
    initial: 'https://old.example',
    dirty: 'https://new.example',
    restored: 'https://old.example',
    saved: 'https://new.example',
  },
  {
    name: 'number',
    definition: { property_id: 'p-num', key: 'число', value_type: 'number', config: {}, required: false },
    initial: 1,
    dirty: '7',
    restored: '1',
    saved: 7,
  },
  {
    name: 'date',
    definition: { property_id: 'p-date', key: 'дата', value_type: 'date', config: {}, required: false },
    initial: '2026-01-02',
    dirty: '2026-03-04',
    restored: '2026-01-02',
    saved: '2026-03-04',
  },
];

describe('правка скалярного значения: Ctrl+Enter / Esc / blur (a34406af, de1c4f20 шаг 6)', () => {
  installShim();

  it('Ctrl+Enter сохраняет введённое и закрывает правку', async () => {
    const { buildValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const { dispatchKeyEvent, keymapInternals } = await import('../src/renderer/lib/keymap.js');
    for (const kind of KINDS) {
      keymapInternals.reset();
      const saved: unknown[] = [];
      const editor = buildValueEditor({
        networkId: NETWORK_ID,
        definition: kind.definition as any,
        value: kind.initial,
        save: (next) => {
          saved.push(next);
          return true;
        },
      }) as unknown as ShimElement;
      const input = findInput(editor);
      input.focus();
      input.value = kind.dirty;

      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true })),
        true,
        `Ctrl+Enter (${kind.name}) — жест поля значения`,
      );
      await flush();
      assert.deepEqual(saved, [kind.saved], `Ctrl+Enter (${kind.name}) сохраняет введённое`);
      assert.equal(input.focused, false, `Ctrl+Enter (${kind.name}) закрывает правку`);
    }
  });

  it('Escape возвращает baseline и закрывает правку без записи', async () => {
    const { buildValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const { dispatchKeyEvent, keymapInternals } = await import('../src/renderer/lib/keymap.js');
    for (const kind of KINDS) {
      keymapInternals.reset();
      const saved: unknown[] = [];
      const editor = buildValueEditor({
        networkId: NETWORK_ID,
        definition: kind.definition as any,
        value: kind.initial,
        save: (next) => {
          saved.push(next);
          return true;
        },
      }) as unknown as ShimElement;
      const input = findInput(editor);
      input.focus();
      input.value = kind.dirty;

      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27 })),
        true,
        `Esc (${kind.name}) — жест поля значения`,
      );
      await flush();
      assert.deepEqual(saved, [], `Esc (${kind.name}) не пишет значение`);
      assert.equal(input.value, kind.restored, `Esc (${kind.name}) возвращает baseline`);
      assert.equal(input.focused, false, `Esc (${kind.name}) закрывает правку`);
    }
  });

  it('blur сохраняет введённое, как и раньше', async () => {
    const { buildValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const { keymapInternals } = await import('../src/renderer/lib/keymap.js');
    for (const kind of KINDS) {
      keymapInternals.reset();
      const saved: unknown[] = [];
      const editor = buildValueEditor({
        networkId: NETWORK_ID,
        definition: kind.definition as any,
        value: kind.initial,
        save: (next) => {
          saved.push(next);
          return true;
        },
      }) as unknown as ShimElement;
      const input = findInput(editor);
      input.focus();
      input.value = kind.dirty;

      input.blur();
      await flush();
      assert.deepEqual(saved, [kind.saved], `blur (${kind.name}) сохраняет введённое`);
    }
  });
});
