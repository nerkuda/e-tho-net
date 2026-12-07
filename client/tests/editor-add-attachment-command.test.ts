/**
 * Ошибка c0e28ac8 «Карта мыслей: команда «Добавить вложение» только выделяет
 * мысль — не открывает вкладку «Вложения» и диалог добавления».
 *
 * Контракт команды (решение заказчика 2026-12-05): КАЖДЫЙ вход
 * `thought.addAttachment` (палитра, меню облачка карты, дерево «Структур»,
 * меню шапки редактора) ведёт одинаково — мысль открывается или показывается
 * в редакторе, вкладка «Вложения» становится активной, поверх неё открывается
 * штатный диалог добавления вложения.
 *
 * Здесь проверяется механика редактора, общая для всех входов: опции открытия
 * (`ThoughtEditorOpenOptions.attachmentAdd` + `tab`) применяются и к новой
 * мысли, и к уже открытой (no-op-путь `openThoughtInEditor`), и к пути
 * «Структур» (`setThoughtEditorTarget`). Живая проводка палитры — сценарии
 * стенда `ui-probe.c0e28ac8-*.scenario.json`.
 *
 * DOM-shimmed, как соседние `renderer-*-panes.test.ts` (jsdom в проекте нет).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Thought } from '@etn/shared';
import { ShimElement } from './dom-shim.js';

/** Document-level listeners, keyed by event type — the editor listener lives here. */
const documentListeners = new Map<string, Set<(event: any) => void>>();

class ShimCustomEvent {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

function shimDom(): void {
  (globalThis as any).HTMLElement = class {};
  (globalThis as any).CustomEvent = ShimCustomEvent;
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
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body,
    addEventListener: (type: string, handler: (event: any) => void) => {
      const set = documentListeners.get(type) ?? new Set();
      set.add(handler);
      documentListeners.set(type, set);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      documentListeners.get(type)?.delete(handler);
    },
    dispatchEvent: (event: any): boolean => {
      for (const handler of [...(documentListeners.get(event.type) ?? [])]) handler(event);
      return true;
    },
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
  win.innerWidth = 1200;
  win.innerHeight = 800;
}

function makeThought(overrides: Partial<Thought> = {}): Thought {
  return {
    id: 't1',
    title: 'T1',
    type_id: null,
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

/** Waits for the editor's own async chains (render, tab pane builds, dialogs). */
async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Все диалоги в порядке открытия (последний — верхний). */
function dialogs(): ShimElement[] {
  return body().children.filter((child) => child.classList.contains('dialog-backdrop'));
}

/** Заголовок верхнего диалога или null, если диалогов нет. */
function topDialogTitle(): string | null {
  const all = dialogs();
  const backdrop = all[all.length - 1];
  if (backdrop === undefined) return null;
  return backdrop.querySelector('.dialog-title')?.textContent ?? null;
}

/** Закрыть верхний диалог кнопкой «Отмена» (Esc-стек в шиме не нужен). */
function closeTopDialog(cancelLabel: string): void {
  const all = dialogs();
  const backdrop = all[all.length - 1];
  assert.ok(backdrop !== undefined, 'диалог открыт');
  const footer = backdrop.querySelector('.dialog-footer');
  assert.ok(footer !== null, 'футер диалога построен');
  const cancel = footer
    .querySelectorAll('button')
    .find((button) => button.textContent === cancelLabel);
  assert.ok(cancel !== undefined, `кнопка «${cancelLabel}» есть`);
  cancel.emit('click');
}

/** Подпись активной вкладки редактора (null — скелета нет). */
function activeTabTitle(host: ShimElement): string | null {
  const active = host
    .querySelectorAll('.editor-tab')
    .find((tab) => tab.classList.contains('active'));
  return active?.querySelector('.editor-tab-title')?.textContent ?? null;
}

/** Элементы с классом внутри root (depth-first). */
function findByClass(root: ShimElement, className: string): ShimElement[] {
  const out: ShimElement[] = [];
  const walk = (node: ShimElement): void => {
    if (node.className.split(/\s+/).includes(className)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

describe('команда «Добавить вложение»: редактор + «Вложения» + диалог (ошибка c0e28ac8)', () => {
  it('опции открытия применяются к новой, уже открытой мысли и к пути «Структур»', async () => {
    shimDom();
    const thoughts: Record<string, Thought> = {
      t1: makeThought({ id: 't1', title: 'T1' }),
      t2: makeThought({ id: 't2', title: 'T2' }),
      t3: makeThought({ id: 't3', title: 'T3' }),
    };
    (globalThis as any).window.etn = {
      ui: { getState: async () => 'main', setState: async () => undefined },
      attachments: {
        list: async () => [],
        add: async () => undefined,
        update: async () => undefined,
        remove: async () => undefined,
        removeOwner: async () => undefined,
        copy: async () => ({ created: [], skipped: [] }),
        search: async () => [],
        getContent: async () => ({ text: null, html: null, truncated: false }),
        uploadFile: async () => undefined,
        updateContent: async () => ({ html: null }),
      },
      thoughts: {
        get: async (_networkId: string, id: string) => thoughts[id] ?? null,
        focus: async () => null,
      },
      comments: { list: async () => [], create: async () => undefined },
      properties: { get: async () => [] },
      links: { list: async () => [] },
      admin: { listUsers: async () => [] },
      realtime: {
        onStatusChange: () => undefined,
        onStale: () => undefined,
        onNetworkLost: () => undefined,
        onLayerControl: () => undefined,
        onLanguage: () => undefined,
        onEvent: () => undefined,
        notifyOnline: () => undefined,
      },
    };

    const { mountEditor, openThoughtInEditor, setThoughtEditorTarget } = await import(
      '../src/renderer/editor/editor.js'
    );
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const { store } = await import('../src/renderer/state.js');
    const { t } = await import('../src/renderer/lib/i18n.js');

    const attachmentsTabTitle = t('editor.title.attachments');
    const dialogTitle = t('contextMenu.addAttachment');

    store.update({
      networkId: 'n1',
      editorTarget: { kind: 'thought', id: 't1', thought: thoughts['t1'] },
      collapsedGroups: {},
    } as any);

    const host = new ShimElement('div');
    mountEditor(host as any);
    await flush();
    assert.equal(activeTabTitle(host), t('editor.title.main'), 'старт — «Основное»');

    // 1. Новая мысль: опции открытия обязаны перевести редактор на «Вложения»
    //    и открыть диалог добавления — одна последовательность для всех входов.
    openThoughtInEditor('t2', { tab: 'attachments', attachmentAdd: true });
    await flush();
    assert.equal(
      (store.state.editorTarget as any)?.id,
      't2',
      'мысль команды открыта в редакторе',
    );
    assert.equal(activeTabTitle(host), attachmentsTabTitle, 'активна вкладка «Вложения»');
    assert.ok(findByClass(host, 'attachments-tab').length > 0, 'панель «Вложения» построена');
    assert.equal(topDialogTitle(), dialogTitle, 'открыт диалог добавления вложения');
    closeTopDialog(t('actions.cancel'));
    await flush();
    assert.equal(topDialogTitle(), null, 'диалог закрыт');

    // 2. Уже открытая мысль: команда не «молчит» (прежний no-op входа), а
    //    показывает «Вложения» и открывает диалог.
    editorInternals.activateTab('main');
    await flush();
    assert.equal(activeTabTitle(host), t('editor.title.main'), 'пользователь ушёл на «Основное»');
    openThoughtInEditor('t2', { tab: 'attachments', attachmentAdd: true });
    await flush();
    assert.equal(activeTabTitle(host), attachmentsTabTitle, 'вкладка «Вложения» показана');
    assert.equal(topDialogTitle(), dialogTitle, 'диалог открыт у уже открытой мысли');
    closeTopDialog(t('actions.cancel'));
    await flush();

    // 3. Путь «Структур»: та же опция у `setThoughtEditorTarget` (мысль уже
    //    загружена экраном) — редактор на «Вложениях» с диалогом.
    await setThoughtEditorTarget(thoughts['t3']!, { tab: 'attachments', attachmentAdd: true });
    await flush();
    assert.equal(
      (store.state.editorTarget as any)?.id,
      't3',
      'мысль «Структур» открыта в редакторе',
    );
    assert.equal(activeTabTitle(host), attachmentsTabTitle, 'активна вкладка «Вложения»');
    assert.equal(topDialogTitle(), dialogTitle, 'диалог добавления вложения открыт');
  });
});
