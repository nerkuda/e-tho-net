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
import { EditorState } from '@codemirror/state';
import { autocompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';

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
const { createCommentCollapseState, decorateCommentView } =
  await import('../src/renderer/editor/comment-collapse.js');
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

/* ------------------------------------------------------------------------- *
 * F2 «на той же позиции», Ctrl+↑/↓ в просмотре и возврат после выхода
 * (задача 155b521c, требования 219fbabf/2d32fa15/b8a8420f)
 * ------------------------------------------------------------------------- */

/** Поле комментария с разметкой позиций единого рендерера (просмотр). */
function mountedView(md: string): HTMLElement {
  const root = createMarkdownField({
    md,
    html: '',
    sourceMapView: true,
    commentContext: COMMENT_CONTEXT,
    viewTabStop: true,
  });
  (globalThis as any).document.body.append(root);
  return root;
}

/** Фокус в просмотр + активация контекста сочетаний `comment-field`. */
function focusView(root: HTMLElement): any {
  const view = root.querySelector('.md-field-view') as unknown as ShimElement;
  assert.ok(view !== null, 'просмотр поля смонтирован');
  view.focus();
  (root as unknown as ShimElement).dispatch('focusin', { target: view });
  return view;
}

/** Задаёт прямоугольник блоку просмотра (раскладки в шиме нет). */
function placeBlock(node: ShimElement | null, top: number): void {
  assert.ok(node !== null, 'блок разметки найден');
  node.rect = {
    left: 0,
    top,
    right: 100,
    bottom: top + 10,
    width: 100,
    height: 10,
  };
}

/**
 * Блоки разметки просмотра вручную: шим хранит `innerHTML` строкой и не
 * разбирает его на узлы, поэтому `paintView` не создаёт `data-md-start`.
 * Разметка позиций та же, что отдаёт единый рендерер.
 */
function paintBlocks(
  root: HTMLElement,
  blocks: ReadonlyArray<{ tag: string; text: string; start: number }>,
): ShimElement[] {
  const view = root.querySelector('.md-field-view') as unknown as ShimElement;
  assert.ok(view !== null, 'просмотр поля смонтирован');
  view.replaceChildren();
  return blocks.map(({ tag, text, start }) => {
    const node = new ShimElement(tag, undefined, text);
    node.setAttribute('data-md-start', String(start));
    view.append(node);
    return node;
  });
}

/** Размечает разделы просмотра тем же состоянием, что поле (ключ владельца). */
function decorateSections(root: HTMLElement): void {
  const view = root.querySelector('.md-field-view') as unknown as HTMLElement;
  assert.ok(view !== null, 'просмотр поля смонтирован');
  decorateCommentView(view, createCommentCollapseState('net-1', 'comment:comment-1'));
}

describe('markdown-field: F2 из просмотра на той же позиции (2d32fa15)', () => {
  it('F2 входит в правку на первом видимом блоке; в правке F2 поглощается', () => {
    const md = '# Заголовок\n\nПервый абзац.\n\n## Второй\n\nВторой абзац.\n';
    const root = mountedView(md);
    try {
      const view = focusView(root);
      // Заголовок ушёл выше видимой части, первый абзац — её первый блок.
      const blocks = paintBlocks(root, [
        { tag: 'h1', text: 'Заголовок', start: 0 },
        { tag: 'p', text: 'Первый абзац.', start: md.indexOf('Первый абзац') },
        { tag: 'h2', text: 'Второй', start: md.indexOf('## Второй') },
        { tag: 'p', text: 'Второй абзац.', start: md.indexOf('Второй абзац') },
      ]);
      decorateSections(root);
      placeBlock(blocks[0] ?? null, -40);
      placeBlock(blocks[1] ?? null, 0);
      placeBlock(blocks[2] ?? null, 300);
      placeBlock(blocks[3] ?? null, 300);
      assert.ok(view !== null);

      assert.equal(dispatchKeyEvent(keyEvent({ key: 'F2', code: 'F2' })), true, 'F2 принят');
      assert.equal(isEditing(root), true, 'просмотр перешёл в правку');
      const editor = fieldView(root);
      assert.equal(
        editor.state.selection.main.head,
        md.indexOf('Первый абзац'),
        'каретка на первом видимом блоке, а не в конце текста',
      );

      // F2 в правке поглощается полем: команда true, правка не меняется
      // (иначе событие проваливается в `editor.editCurrent`, требование b8a8420f).
      assert.equal(runCommentCommand('comment.edit'), true, 'F2 в правке поглощён');
      assert.equal(isEditing(root), true, 'правка осталась открытой');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: Ctrl+↑/↓ в просмотре (219fbabf)', () => {
  const STORAGE_KEY = 'comment.collapse.net-1.comment:comment-1';
  const CTRL_UP = { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true } as const;
  const CTRL_DOWN = { key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true } as const;

  it('раздел под кареткой сворачивается и разворачивается идемпотентно', () => {
    const md = 'Вступление.\n\n# Раздел\n\nТело раздела.\n';
    (globalThis as any).localStorage.removeItem(STORAGE_KEY);
    const root = mountedView(md);
    try {
      const storage = (globalThis as any).localStorage as { getItem(k: string): string | null };
      focusView(root);
      const blocks = paintBlocks(root, [
        { tag: 'p', text: 'Вступление.', start: md.indexOf('Вступление.') },
        { tag: 'h1', text: 'Раздел', start: md.indexOf('# Раздел') },
        { tag: 'p', text: 'Тело раздела.', start: md.indexOf('Тело раздела') },
      ]);
      decorateSections(root);
      placeBlock(blocks[0] ?? null, -40);
      placeBlock(blocks[1] ?? null, 0);

      assert.equal(dispatchKeyEvent(keyEvent(CTRL_UP)), true, 'Ctrl+↑ принят');
      assert.equal(storage.getItem(STORAGE_KEY), '["h1#1"]', 'раздел свёрнут в общем состоянии');
      assert.equal(dispatchKeyEvent(keyEvent(CTRL_UP)), true, 'повтор принят (идемпотентно)');
      assert.equal(storage.getItem(STORAGE_KEY), '["h1#1"]', 'состояние не изменилось');
      assert.equal(dispatchKeyEvent(keyEvent(CTRL_DOWN)), true, 'Ctrl+↓ принят');
      assert.equal(storage.getItem(STORAGE_KEY), '[]', 'раздел развёрнут');
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('текст до первого заголовка — сочетание не перехватывается', () => {
    const md = 'Вступление.\n\n# Раздел\n\nТело.\n';
    (globalThis as any).localStorage.removeItem(STORAGE_KEY);
    const root = mountedView(md);
    try {
      focusView(root);
      const blocks = paintBlocks(root, [
        { tag: 'p', text: 'Вступление.', start: md.indexOf('Вступление.') },
        { tag: 'h1', text: 'Раздел', start: md.indexOf('# Раздел') },
        { tag: 'p', text: 'Тело.', start: md.indexOf('Тело.') },
      ]);
      decorateSections(root);
      placeBlock(blocks[0] ?? null, 0); // первый видимый — вступление, не раздел
      placeBlock(blocks[1] ?? null, 300);
      assert.equal(dispatchKeyEvent(keyEvent(CTRL_UP)), false, 'Ctrl+↑ молчит');
      assert.equal(dispatchKeyEvent(keyEvent(CTRL_DOWN)), false, 'Ctrl+↓ молчит');
      const storage = (globalThis as any).localStorage as { getItem(k: string): string | null };
      assert.equal(storage.getItem(STORAGE_KEY), null, 'свёртка не создана');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: возврат прокрутки и фокуса после Esc (b8a8420f)', () => {
  it('просмотр остаётся на той же позиции, фокус в поле, выделения нет', () => {
    const root = mountedView('# Раздел\n\nДлинный текст.\n');
    try {
      const view = focusView(root);
      view.scrollTop = 17;
      enterEdit(root);
      // Шим ведёт `document.activeElement` только с согласием документа;
      // включаем его ПОСЛЕ монтажа редактора: CodeMirror при фокусе читает
      // `activeElement` и в шиме без раскладки падает на текстовых узлах.
      const doc = (globalThis as any).document as Record<string, unknown>;
      doc['activeElementTracking'] = true;

      assert.equal(dispatchKeyEvent(keyEvent(ESCAPE)), true, 'Esc отменил правку');
      assert.equal(isEditing(root), false, 'поле вернулось в просмотр');
      assert.equal(view.scrollTop, 17, 'прокрутка просмотра восстановлена');
      assert.equal(doc['activeElement'], view, 'фокус в поле просмотра');
      // Программного выделения не создаём: шим не даёт выделения вовсе.
      assert.equal((doc['getSelection'] as () => unknown).call(doc), null, 'выделения нет');
    } finally {
      disposeMarkdownField(root);
    }
  });
});

describe('markdown-field: Tab при открытом автодополнении (b8a8420f)', () => {
  it('Tab не запускает отступ поля, пока список открыт; без списка — запускает', async () => {
    const { commentFieldKeymapExtension } = await import('../src/renderer/editor/comment-format.js');
    const { pushCommentCommandHost } = await import('../src/renderer/editor/comment-commands.js');
    let indents = 0;
    const releaseHost = pushCommentCommandHost({
      getEditor: () => ({}) as any,
      root: new ShimElement('div') as unknown as HTMLElement,
      // Поле перехватывает отступ своим обработчиком: считаем вызовы.
      runFieldCommand: (command: string) => {
        if (command === 'comment.indentList') {
          indents += 1;
          return true;
        }
        return false;
      },
    } as any);
    const tab = { key: 'Tab', code: 'Tab' } as const;
    const view = new EditorView({
      state: EditorState.create({
        doc: '[[',
        extensions: [
          commentFieldKeymapExtension(),
          autocompletion({ override: [() => ({ from: 0, options: [{ label: 'Мысль' }] })] }),
        ],
      }),
    });
    try {
      assert.equal(runScopeHandlers(view, keyEvent(tab), 'editor'), true, 'без списка Tab принят');
      assert.equal(indents, 1, 'отступ выполнен один раз');

      startCompletion(view);
      // Список открывается через дебаунс CM (50 мс) и асинхронный ответ источника.
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(completionStatus(view.state), 'active', 'список открыт — проверка не вакуумная');

      assert.equal(
        runScopeHandlers(view, keyEvent(tab), 'editor'),
        false,
        'при открытом списке наша привязка Tab уступает',
      );
      assert.equal(indents, 1, 'повторного отступа нет (не двоится и не уводит фокус)');
    } finally {
      releaseHost();
      view.destroy();
    }
  });
});

describe('markdown-field: маркер владельца вложений для палитры (ошибка eb49417c)', () => {
  it('поле комментария с attachmentsOwner ставит маркер, без владельца и вне комментария — нет', async () => {
    const { COMMENT_FIELD_ATTR, COMMENT_FIELD_ATTACHMENTS_ATTR } = await import(
      '../src/renderer/editor/comment-source.js'
    );
    const withOwner = createMarkdownField({
      md: 'текст',
      html: '<p>текст</p>',
      commentContext: COMMENT_CONTEXT,
      attachmentsOwner: { ownerType: 'thought', ownerId: 'owner-1' },
    });
    assert.equal(
      withOwner.getAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR),
      '1',
      'поле комментария с владельцем вложений несёт маркер для палитры',
    );

    const withoutOwner = createMarkdownField({
      md: 'текст',
      html: '<p>текст</p>',
      commentContext: COMMENT_CONTEXT,
    });
    assert.equal(
      withoutOwner.getAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR),
      null,
      'без владельца вложений маркера нет',
    );

    const plain = createMarkdownField({
      md: 'текст',
      html: '<p>текст</p>',
      // Владелец вложений у НЕ-комментария (например, тело публикации):
      // область комментария не регистрируется, маркера тоже нет.
      attachmentsOwner: { ownerType: 'publication', ownerId: 'pub-1' },
    });
    assert.equal(plain.getAttribute(COMMENT_FIELD_ATTR), null, 'не поле комментария');
    assert.equal(
      plain.getAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR),
      null,
      'маркер ставится только полю комментария',
    );
  });
});

describe('markdown-field: шаблон типа мысли и источник условий палитры (ошибка d90a5e64)', () => {
  it('поле с непустым шаблоном: источник видит шаблон, пункт меню и команда вставляют его', async () => {
    // Тест выше (b8a8420f) включает отслеживание activeElement; для монтажа и
    // фокуса CodeMirror в шиме без раскладки оно обязано быть выключено —
    // режим не глобальный контракт шима, а настройка конкретного кейса.
    (globalThis as any).document.activeElementTracking = false;
    const { currentCommentCommandHost } = await import('../src/renderer/editor/comment-commands.js');
    const { commentSourceForField } = await import('../src/renderer/editor/comment-source.js');
    const { commentInsertTemplateText, insertTemplateMenuItem } = await import(
      '../src/renderer/editor/markdown-field.js'
    );
    const { closeMenu, showMenuAt } = await import('../src/renderer/lib/menu.js');
    const { chordLabelInternals } = await import('../src/renderer/lib/chord-label.js');
    const root = createMarkdownField({
      md: 'текст',
      html: '<p>текст</p>',
      commentContext: COMMENT_CONTEXT,
      onInsertTemplate: () => 'Шаблон комментария',
    });
    (globalThis as any).document.body.append(root);
    try {
      const source = commentSourceForField(root);
      assert.equal(source?.hasInsertTemplate?.(), true, 'источник поля знает про шаблон');
      assert.equal(source?.canInsertThoughts?.(), true, 'у комментария есть мысль-владелец');

      enterEdit(root);
      const host = currentCommentCommandHost();
      assert.ok(host !== null, 'поле в правке — хост команд текущий');
      assert.equal(commentInsertTemplateText(host), 'Шаблон комментария', 'непустой шаблон найден');

      chordLabelInternals.setPlatform('win32');
      const item = insertTemplateMenuItem(host);
      assert.ok(item !== null, 'пункт меню есть при непустом шаблоне');
      assert.equal(item.actionId, 'comment.insertTemplate', 'пункт адресует действие реестра');
      showMenuAt(10, 10, [item]);
      const body = (globalThis as any).document.body as ShimElement;
      const menuRoot = body.children[body.children.length - 1] as ShimElement;
      const row = menuRoot.children.find((child) => child.classList.contains('menu-item'));
      assert.ok(row !== undefined, 'строка меню построена');
      assert.equal(
        row.dataset['actionId'],
        'comment.insertTemplate',
        'id действия — в разметке строки',
      );
      const chord = row.children.find((child) => child.classList.contains('menu-item-chord'));
      assert.equal(chord?.textContent, 'Ctrl+Alt+Shift+M', 'колонка показывает сочетание действия');
      closeMenu();

      assert.equal(runCommentCommand('comment.insertTemplate'), true, 'команда обработана полем');
      assert.ok(
        fieldView(root).state.doc.toString().includes('Шаблон комментария'),
        'шаблон вставлен в каретку редактора',
      );
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('без шаблона: признак источника ложен, пункта нет, команда не обрабатывается', async () => {
    (globalThis as any).document.activeElementTracking = false;
    const { currentCommentCommandHost } = await import('../src/renderer/editor/comment-commands.js');
    const { commentSourceForField } = await import('../src/renderer/editor/comment-source.js');
    const { insertTemplateMenuItem } = await import('../src/renderer/editor/markdown-field.js');
    const root = createMarkdownField({
      md: 'текст',
      html: '<p>текст</p>',
      commentContext: COMMENT_CONTEXT,
    });
    (globalThis as any).document.body.append(root);
    try {
      const source = commentSourceForField(root);
      assert.equal(source?.hasInsertTemplate?.(), false, 'шаблона нет — признак ложен');
      enterEdit(root);
      const host = currentCommentCommandHost();
      assert.ok(host !== null);
      assert.equal(insertTemplateMenuItem(host), null, 'без шаблона пункта меню нет');
      assert.equal(
        runCommentCommand('comment.insertTemplate'),
        false,
        'команда не обрабатывается без шаблона',
      );
      assert.equal(fieldView(root).state.doc.toString(), 'текст', 'текст поля не изменился');
    } finally {
      disposeMarkdownField(root);
    }
  });

  it('пустой шаблон (пробелы) — шаблона нет', async () => {
    const { commentSourceForField } = await import('../src/renderer/editor/comment-source.js');
    const root = createMarkdownField({
      md: '',
      html: '',
      commentContext: COMMENT_CONTEXT,
      onInsertTemplate: () => '   ',
    });
    try {
      assert.equal(
        commentSourceForField(root)?.hasInsertTemplate?.(),
        false,
        'пробельный шаблон не считается шаблоном',
      );
    } finally {
      disposeMarkdownField(root);
    }
  });
});
