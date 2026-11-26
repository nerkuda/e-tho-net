/**
 * Поле комментария: жесты `Esc`/`Ctrl+Enter` следуют реестру действий
 * (задача 631bf35d, круг 1 по вердикту верификатора; требования 64b86346,
 * 8c504e1c; пакет конвенций `ad2229fd`).
 *
 * Контракт:
 *  1. слой `Escape` правки (`markdown-edit`) отменяет её только по ДЕЙСТВУЮЩЕМУ
 *     сочетанию `comment.cancel`: после переопределения старый `Esc` правку не
 *     отменяет, новое сочетание — отменяет;
 *  2. жесты CM6 (`mdEditorExtensions`) поля идут через предикаты реестра:
 *     в фасете `keymap` ровно одна `any`-привязка, и переопределение
 *     `comment.save`/`comment.cancel` меняет жест у уже смонтированного
 *     редактора (сценарий 8c504e1c на уровне поля);
 *  3. `comment.save` переопределяется так же (регресс);
 *  4. прочие markdown-поля (без `commentContext`, напр. публикация или строка
 *     задачи) вне области `comment-field`: `Esc`/`Ctrl+Enter` работают как
 *     раньше, переопределения сочетаний комментария их не меняют.
 *
 * Прогон без живого окна: DOM-шим + реальные `createMarkdownField` и
 * CodeMirror 6.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { EditorView, keymap, runScopeHandlers, type KeyBinding } from '@codemirror/view';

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

const { createMarkdownField, editMarkdownField, disposeMarkdownField } =
  await import('../src/renderer/editor/markdown-field.js');
const { runCommentCommand } = await import('../src/renderer/editor/comment-commands.js');
const { dispatchKeyEvent, keymapInternals, setKeymapOverrides } =
  await import('../src/renderer/lib/keymap.js');

/** Минимальное событие клавиатуры для диспетчера и CM6. */
interface FakeKeyEvent {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: false,
    defaultPrevented: false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* всплытие в шиме не моделируется */
    },
  };
  return event as unknown as KeyboardEvent;
}

const ESCAPE = { key: 'Escape', code: 'Escape', keyCode: 27 } as const;
const ESCAPE_CUSTOM = { ...ESCAPE, ctrlKey: true, altKey: true } as const;
const COMMIT = { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true } as const;
const COMMIT_CUSTOM = { ...COMMIT, altKey: true } as const;

/** Контекст комментария: им поле отличается от прочих markdown-полей. */
const COMMENT_CONTEXT = {
  ownerType: 'thought' as const,
  ownerId: 'owner-1',
  getCommentId: () => 'comment-1',
};

/**
 * Поле в правке, прикреплённое к документу шима. По умолчанию — поле
 * комментария (область действий `comment-field`); `comment: false` — прочее
 * markdown-поле (публикация, строка задачи).
 */
function mountedField(options: { comment?: boolean } = {}): HTMLElement {
  const root = createMarkdownField({
    md: 'текст',
    html: '<p>текст</p>',
    ...(options.comment === false ? {} : { commentContext: COMMENT_CONTEXT }),
  });
  (globalThis as any).document.body.append(root);
  return root;
}

function enterEdit(root: HTMLElement): void {
  editMarkdownField(root);
  assert.ok(root.classList.contains('md-field--editing'), 'поле в правке');
}

function isEditing(root: HTMLElement): boolean {
  return root.classList.contains('md-field--editing');
}

/** Смонтированный редактор поля (реальный инстанс CodeMirror 6). */
function fieldView(root: HTMLElement): EditorView {
  const editorDom = root.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

/** Все привязки действующей раскладки редактора (фасет `keymap`). */
function keyBindings(view: EditorView): KeyBinding[] {
  return view.state.facet(keymap).reduce<KeyBinding[]>((all, group) => all.concat(group), []);
}

beforeEach(() => {
  keymapInternals.reset();
});

afterEach(() => {
  setKeymapOverrides({});
  keymapInternals.reset();
});

describe('markdown-field: слой Escape правки следует реестру действий', () => {
  it('умолчание отменяет правку, переопределение вытесняет Esc (блокер круга 1)', () => {
    const root = mountedField();
    try {
      enterEdit(root);
      assert.deepEqual(keymapInternals.overlayIds(), ['markdown-edit'], 'слой правки открыт');

      // Умолчание: Esc — действующее сочетание comment.cancel.
      assert.equal(dispatchKeyEvent(keyEvent(ESCAPE)), true, 'Esc принят');
      assert.equal(isEditing(root), false, 'умолчание отменяет правку');

      // Переопределение: старое сочетание вытеснено целиком (требование 64b86346).
      enterEdit(root);
      setKeymapOverrides({ 'comment.cancel': 'Ctrl+Alt+Escape' });
      assert.equal(dispatchKeyEvent(keyEvent(ESCAPE)), false, 'прежний Esc больше не принят');
      assert.equal(isEditing(root), true, 'правка осталась открытой');
      assert.equal(dispatchKeyEvent(keyEvent(ESCAPE_CUSTOM)), true, 'новое сочетание принято');
      assert.equal(isEditing(root), false, 'новое сочетание отменяет правку');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: жесты CM6 идут через реестр действий', () => {
  it('редактор поля несёт ровно одну any-привязку жестов', () => {
    const root = mountedField();
    try {
      enterEdit(root);
      const bindings = keyBindings(fieldView(root));
      const gesture = bindings.filter((binding) => binding.any !== undefined);
      assert.equal(gesture.length, 1, 'жесты поля — одна any-привязка из предикатов реестра');
      assert.equal(gesture[0]?.key, undefined, 'привязка жестов не зашита литеральным сочетанием');
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('переопределение comment.save меняет жест у смонтированного редактора (8c504e1c)', () => {
    const root = mountedField();
    try {
      // Умолчание: Ctrl+Enter сохраняет и закрывает правку.
      enterEdit(root);
      let view = fieldView(root);
      assert.equal(runScopeHandlers(view, keyEvent(COMMIT), 'editor'), true, 'Ctrl+Enter принят');
      assert.equal(isEditing(root), false, 'умолчание сохраняет');

      // После переопределения прежнее сочетание больше не сохраняет (его
      // обработку забирает штатный `Mod-Enter` CM6), новое — сохраняет.
      enterEdit(root);
      view = fieldView(root);
      setKeymapOverrides({ 'comment.save': 'Ctrl+Alt+Enter' });
      runScopeHandlers(view, keyEvent(COMMIT), 'editor');
      assert.equal(isEditing(root), true, 'старое сочетание правку не сохраняет');
      assert.equal(
        runScopeHandlers(view, keyEvent(COMMIT_CUSTOM), 'editor'),
        true,
        'новое сочетание принято',
      );
      assert.equal(isEditing(root), false, 'новое сочетание сохраняет');
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('переопределение comment.cancel меняет жест отмены в CM6', () => {
    const root = mountedField();
    try {
      enterEdit(root);
      const view = fieldView(root);
      setKeymapOverrides({ 'comment.cancel': 'Ctrl+Alt+Escape' });
      assert.equal(runScopeHandlers(view, keyEvent(ESCAPE), 'editor'), false, 'старый Esc молчит');
      assert.equal(isEditing(root), true, 'правка осталась открытой');
      assert.equal(
        runScopeHandlers(view, keyEvent(ESCAPE_CUSTOM), 'editor'),
        true,
        'новое сочетание принято',
      );
      assert.equal(isEditing(root), false, 'новое сочетание отменяет');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('dispatchKeyEvent: comment.save через диспетчер (регресс)', () => {
  it('умолчание сохраняет, переопределение вытесняет Ctrl+Enter', () => {
    const root = mountedField();
    try {
      enterEdit(root);
      assert.equal(dispatchKeyEvent(keyEvent(COMMIT)), true, 'Ctrl+Enter принят диспетчером');
      assert.equal(isEditing(root), false, 'правка сохранена и закрыта');

      enterEdit(root);
      setKeymapOverrides({ 'comment.save': 'Ctrl+Alt+Enter' });
      assert.equal(dispatchKeyEvent(keyEvent(COMMIT)), false, 'прежнее сочетание молчит');
      assert.equal(isEditing(root), true, 'правка осталась открытой');
      assert.equal(dispatchKeyEvent(keyEvent(COMMIT_CUSTOM)), true, 'новое сочетание принято');
      assert.equal(isEditing(root), false, 'новое сочетание сохраняет');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: прочие markdown-поля вне области comment-field', () => {
  it('Esc отменяет правку независимо от переопределения comment.cancel', () => {
    const root = mountedField({ comment: false });
    try {
      enterEdit(root);
      setKeymapOverrides({ 'comment.cancel': 'Ctrl+Alt+Escape' });
      assert.equal(dispatchKeyEvent(keyEvent(ESCAPE)), true, 'Esc принят слоем поля');
      assert.equal(
        isEditing(root),
        false,
        'Esc отменяет как раньше — переопределение не действует',
      );
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('CM6-жесты статические: предикатов нет, Ctrl+Enter сохраняет при переопределении', () => {
    const root = mountedField({ comment: false });
    try {
      enterEdit(root);
      const view = fieldView(root);
      assert.equal(
        keyBindings(view).filter((binding) => binding.any !== undefined).length,
        0,
        'предикаты реестра к некомментарийному полю не подключены',
      );
      assert.equal(
        keyBindings(view).filter((binding) => binding.key === 'Mod-Enter').length > 0,
        true,
        'статический Mod-Enter на месте',
      );
      setKeymapOverrides({ 'comment.save': 'Ctrl+Alt+Enter' });
      assert.equal(runScopeHandlers(view, keyEvent(COMMIT), 'editor'), true, 'Ctrl+Enter принят');
      assert.equal(isEditing(root), false, 'правка сохранена как раньше');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: dispose снимает контекст и хост команд (замечание верификации cd8aac0d)', () => {
  it('после dispose команда адресует следующее поле, а не уничтоженное', () => {
    const first = mountedField();
    const second = mountedField();
    try {
      enterEdit(first);
      enterEdit(second);
      assert.equal(runCommentCommand('comment.cancel'), true, 'команда уходит верхнему полю');
      assert.equal(isEditing(second), false, 'верхнее поле отменило правку');
      assert.equal(isEditing(first), true, 'нижнее поле не тронуто');

      // Верхнее поле снимают вместе с экраном — оно снова в правке, чтобы
      // проверка ловила именно утечку хоста, а не закрытую правку.
      enterEdit(second);
      disposeMarkdownField(second);
      second.remove();

      assert.equal(
        runCommentCommand('comment.cancel'),
        true,
        'команда принята живым полем — хост уничтоженного снят',
      );
      assert.equal(isEditing(first), false, 'команда адресована следующему полю');
    } finally {
      disposeMarkdownField(first);
      disposeMarkdownField(second);
    }
  });
});
