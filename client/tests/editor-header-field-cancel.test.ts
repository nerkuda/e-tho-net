/**
 * Отмена правки полей шапки мысли — `Esc` (записи реестра `thought.title.cancel`
 * и `synonyms.cancel`, задача cd8aac0d, круг 1 приёмки).
 *
 * Контракт, который здесь закреплён (замечание верификатора: мутация тела
 * отмены оставляла наборы зелёными):
 *  • `Esc` в заголовке мысли возвращает СОХРАНЁННОЕ значение и отпускает фокус —
 *    `blur`-коммит видит равенство и не шлёт `PATCH` (отмена ничего не пишет);
 *  • `Esc` в поле синонимов возвращает сохранённый список (строкой через
 *    запятую) и тоже не пишет;
 *  • жест разрешается ДЕЙСТВУЮЩИМ сочетанием записи реестра (контекст поля
 *    активен на фокусе), а не литеральной проверкой `key` в поле.
 *
 * Шапку строит НАСТОЯЩИЙ `mountEditor` под общим DOM-шимом — прецедент
 * `renderer-editor-entity-switch.test.ts` (тот же набор глобалей, что читают
 * CodeMirror и каркас редактора).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { FocusResponse, Thought, ThoughtType } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/** Сколько раз ушёл `PATCH` мысли: отмена не должна писать. */
let updateCalls = 0;

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const docElementStyle = {
    setProperty: () => undefined,
    removeProperty: () => undefined,
  };
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: docElementStyle },
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

/** Минимальный `window.etn`: запросы шапки не должны падать, `update` — считаем. */
function installEtn(): void {
  updateCalls = 0;
  const win = (globalThis as any).window as Record<string, unknown>;
  win.etn = {
    ui: { getState: async () => 'main', setState: async () => undefined },
    comments: { list: async () => [], create: async () => undefined },
    attachments: { list: async () => [] },
    thoughts: {
      get: async () => ({}),
      update: async () => {
        updateCalls += 1;
        return {};
      },
    },
    properties: { get: async () => [] },
    types: { listTypeProperties: async () => [] },
  };
}

function makeThought(overrides: Partial<Thought> = {}): Thought {
  return {
    id: 't1',
    title: 'T1',
    type_id: 'ta',
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeType(id: string, overrides: Partial<ThoughtType> = {}): ThoughtType {
  return {
    id,
    name: id,
    parent_id: null,
    is_root: false,
    comment_template_md: null,
    icon: null,
    icon_kind: 'emoji',
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    description: null,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  };
}

function makeFocus(focused: Thought): FocusResponse {
  return {
    focused,
    parents: [],
    siblings: [],
    children: [],
    edges: [],
    sorts: {
      parents: { sort: 'created', order: 'asc' },
      children: { sort: 'created', order: 'asc' },
      siblings: { sort: 'created', order: 'asc' },
    },
  };
}

/** Дождаться собственных асинхронных цепочек редактора (рендер, панели). */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** Событие клавиатуры в том виде, в каком его читают сочетания и обработчики. */
function keyEvent(init: {
  key: string;
  code: string;
  keyCode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): KeyboardEvent {
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code,
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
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

const ESCAPE = { key: 'Escape', code: 'Escape', keyCode: 27 } as const;

/** Контейнер прокрутки редактора с настоящей шапкой мысли. */
let scrollBox: ShimElement;
/** Диспетчер сочетаний (общий с продакшеном). */
let dispatchKeyEvent: (event: KeyboardEvent) => boolean;

before(async () => {
  shimDom();
  installEtn();
  ({ dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js'));
  const { mountEditor } = await import('../src/renderer/editor/editor.js');
  const { store } = await import('../src/renderer/state.js');
  store.update({
    networkId: 'n1',
    focus: makeFocus(makeThought({ title: 'Сохранённый заголовок', synonyms: ['один', 'два'] })),
    thoughtTypes: [makeType('root', { is_root: true }), makeType('ta')],
    editorTarget: null,
    collapsedGroups: {},
  } as any);
  const host = new ShimElement('div');
  mountEditor(host as any);
  await flush();
  scrollBox = host.children[1]!;
});

after(() => {
  assert.equal(updateCalls, 0, 'ни одна отмена не отправила PATCH мысли');
});

describe('шапка мысли: Esc отменяет правку записью реестра', () => {
  it('заголовок: откат к сохранённому значению и отпускание фокуса', () => {
    const title = scrollBox.querySelector('.editor-title-input') as unknown as ShimElement;
    assert.ok(title !== null, 'поле заголовка в шапке есть');
    assert.equal(title.value, 'Сохранённый заголовок', 'поле держит сохранённое значение');

    title.value = 'Недописанный черновик';
    title.focus();
    assert.equal(
      dispatchKeyEvent(keyEvent(ESCAPE)),
      true,
      'Esc — жест записи thought.title.cancel',
    );
    assert.equal(title.value, 'Сохранённый заголовок', 'отмена вернула сохранённый заголовок');
    assert.equal(title.focused, false, 'фокус отпущен (blur-коммит видит равенство)');
    assert.equal(updateCalls, 0, 'отмена не пишет мысль');
  });

  it('синонимы: откат к сохранённому списку и отпускание фокуса', () => {
    const synonyms = scrollBox.querySelector('.synonyms-input') as unknown as ShimElement;
    assert.ok(synonyms !== null, 'поле синонимов в шапке есть');
    assert.equal(synonyms.value, 'один, два', 'поле держит сохранённый список');

    synonyms.value = 'другое';
    synonyms.focus();
    assert.equal(dispatchKeyEvent(keyEvent(ESCAPE)), true, 'Esc — жест записи synonyms.cancel');
    assert.equal(synonyms.value, 'один, два', 'отмена вернула сохранённый список');
    assert.equal(synonyms.focused, false, 'фокус отпущен');
    assert.equal(updateCalls, 0, 'отмена не пишет мысль');
  });
});
