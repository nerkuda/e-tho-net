/**
 * Ошибка 095cbb6b «Редактор остаётся на сущности после её внешнего физического
 * удаления (нефокусная мысль, любая связь)».
 *
 * Внешние `thought.deleted` / `link.deleted` не сбрасывали цель редактора
 * (`editorTarget`): для фокусной мысли сброс шёл существующим путём
 * (`onFocusLost` → `onThoughtDeleted`), а открытая нефокусная мысль и любая
 * открытая связь оставались на удалённой сущности. Локальный основной путь
 * (диалог удаления мысли/связи) цель сбрасывал.
 *
 * Тест гоняет событие полным путём рендерера: `routeRealtimeEvent` (патч кэша,
 * инвалидации, уведомление слушателей слоя) + `applyDerivedRealtime`
 * (производные эффекты — сюда же встаёт сброс цели). До исправления тесты
 * красные: после `thought.deleted`/`link.deleted` цель остаётся прежней.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const NET = 'n1';
const FOCUS = 't1';
const TARGET = 't9';

class ShimCustomEvent {
  readonly type: string;
  readonly detail: unknown;
  readonly bubbles: boolean;
  constructor(type: string, init: { detail?: unknown; bubbles?: boolean } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = init.bubbles === true;
  }
}

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const docElementStyle = { setProperty: () => undefined, removeProperty: () => undefined };
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: docElementStyle },
    body,
    head: new ShimElement('head'),
    activeElement: null,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
    hasFocus: () => true,
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  win.cancelAnimationFrame = (): void => undefined;
  win.getSelection = () => null;
  win.getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.document = doc;
  (doc as Record<string, unknown>).defaultView = win;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getClientRects = () => [];
  Object.defineProperty(ShimElement.prototype, 'nodeValue', {
    get(this: { textContent: string }): string {
      return this.textContent;
    },
    configurable: true,
  });
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
}

function makeThought(overrides: Record<string, unknown> = {}): any {
  return {
    id: FOCUS,
    title: 'T1',
    type_id: 'ty1',
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    description: null,
    synonyms: [],
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  };
}

function makeLink(id: string, overrides: Record<string, unknown> = {}): any {
  return {
    id,
    source_id: 's1',
    target_id: 't2',
    type_id: null,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFocus(focused: any): any {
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

function installEtn(focusThought: any): void {
  const api: any = {
    ui: { getState: async () => null, setState: async () => undefined },
    meta: { get: async () => null, set: async () => undefined },
    thoughts: {
      get: async (_n: string, id: string) => makeThought({ id }),
      focus: async () => makeFocus(focusThought),
      resolve: async () => [],
      update: async (_n: string, id: string, patch: any, version: number) =>
        makeThought({ id, ...patch, version: version + 1 }),
      deletionCheck: async () => ({}),
    },
    links: {
      get: async (_n: string, id: string) => makeLink(id),
      deletionCheck: async () => ({}),
    },
    history: { remove: async () => undefined, list: async () => [] },
    structures: { queryIds: async () => ({ ids: [], next_cursor: null }) },
    trash: { purge: async () => ({ purged: 0, skipped: 0 }), list: async () => ({ items: [] }) },
    types: { list: async () => [], listThoughtTypes: async () => [], listLinkTypes: async () => [] },
    properties: { get: async () => [] },
    comments: { list: async () => [] },
    attachments: { list: async () => [] },
    tasks: { list: async () => ({ items: [], cursor: null, max_revision: 1 }) },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    system: { openExternal: async () => ({ status: 'ok' }) },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r));
}

interface Harness {
  store: any;
  mods: { router: any; effects: any };
  routeEvent: (type: string, data: Record<string, unknown>, seq: number) => void;
}

async function setup(initial: Record<string, unknown> = {}): Promise<Harness> {
  shimDom();
  const focusThought = makeThought({ id: FOCUS });
  installEtn(focusThought);

  const { store } = await import('../src/renderer/state.js');
  const router = await import('../src/renderer/lib/live/event-router.js');
  const effects = await import('../src/renderer/realtime-effects.js');
  router.resetEventRouter();

  store.update({
    networkId: NET,
    screen: 'workspace',
    focus: makeFocus(focusThought),
    selectedLinkId: null,
    editorTarget: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    pins: [],
    selection: [],
    showInactive: true,
    showTrash: false,
    activeView: 'map',
    ...initial,
  } as any);

  const routeEvent = (type: string, data: Record<string, unknown>, seq: number): void => {
    const evt: any = {
      seq,
      network_id: NET,
      type,
      occurred_at: new Date().toISOString(),
      data,
    };
    router.routeRealtimeEvent(evt, { networkId: NET });
    effects.applyDerivedRealtime(evt);
  };
  return { store, mods: { router, effects }, routeEvent };
}

describe('095cbb6b: внешнее физическое удаление сбрасывает цель редактора', () => {
  it('внешний thought.deleted сбрасывает открытую нефокусную мысль-цель', async () => {
    const target = makeThought({ id: TARGET, title: 'Target' });
    const { store, routeEvent } = await setup({
      editorTarget: { kind: 'thought', id: TARGET, thought: target },
      structuresActiveThoughtId: TARGET,
      structuresActiveThought: target,
    });
    routeEvent('thought.deleted', { id: TARGET }, 10);
    await flush();
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.structuresActiveThoughtId, null, 'активная мысль «Структур» сброшена');
    assert.equal(store.state.structuresActiveThought, null, 'снимок активной мысли «Структур» сброшен');
  });

  it('внешний link.deleted сбрасывает открытую связь-цель и её выделение', async () => {
    const link = makeLink('l1');
    const { store, routeEvent } = await setup({
      editorTarget: { kind: 'link', id: 'l1', link },
      selectedLinkId: 'l1',
    });
    routeEvent('link.deleted', { id: 'l1' }, 11);
    await flush();
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.selectedLinkId, null, 'выделение связи снято');
  });

  it('удаление чужой мысли/связи не трогает открытую цель', async () => {
    const target = makeThought({ id: TARGET, title: 'Target' });
    const link = makeLink('l1');
    const { store, routeEvent } = await setup({
      editorTarget: { kind: 'thought', id: TARGET, thought: target },
      structuresActiveThoughtId: TARGET,
      structuresActiveThought: target,
    });
    routeEvent('thought.deleted', { id: 't-other' }, 12);
    await flush();
    assert.equal(store.state.editorTarget?.id, TARGET, 'чужая мысль не сбрасывает цель');

    store.update({
      editorTarget: { kind: 'link', id: 'l1', link },
      selectedLinkId: 'l1',
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
    });
    routeEvent('link.deleted', { id: 'l-other' }, 13);
    await flush();
    assert.equal(store.state.editorTarget?.id, 'l1', 'чужая связь не сбрасывает цель');
    assert.equal(store.state.selectedLinkId, 'l1', 'чужое выделение не тронуто');
  });

  it('пометка в корзину (thought.updated/link.updated marked_for_deletion) цель не закрывает', async () => {
    const target = makeThought({ id: TARGET, title: 'Target' });
    const { store, routeEvent } = await setup({
      editorTarget: { kind: 'thought', id: TARGET, thought: target },
      structuresActiveThoughtId: TARGET,
      structuresActiveThought: target,
    });
    routeEvent(
      'thought.updated',
      { id: TARGET, version: 2, changes: { marked_for_deletion: true } },
      14,
    );
    await flush();
    assert.equal(store.state.editorTarget?.id, TARGET, 'пометка мысли цель не закрывает');

    const link = makeLink('l1');
    store.update({
      editorTarget: { kind: 'link', id: 'l1', link },
      selectedLinkId: 'l1',
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
    });
    routeEvent(
      'link.updated',
      { id: 'l1', version: 2, changes: { marked_for_deletion: true } },
      15,
    );
    await flush();
    assert.equal(store.state.editorTarget?.id, 'l1', 'пометка связи цель не закрывает');
    assert.equal(store.state.selectedLinkId, 'l1');
  });

  it('удаление фокусной мысли не трогает чужую цель; повторный сброс идемпотентен', async () => {
    const target = makeThought({ id: TARGET, title: 'Target' });
    const { store, routeEvent } = await setup({
      editorTarget: { kind: 'thought', id: TARGET, thought: target },
      structuresActiveThoughtId: TARGET,
      structuresActiveThought: target,
    });
    routeEvent('thought.deleted', { id: FOCUS }, 16);
    await flush();
    assert.equal(store.state.editorTarget?.id, TARGET, 'удаление фокусной мысли не трогает чужую цель');
    assert.equal(store.state.structuresActiveThoughtId, TARGET);

    // Цель совпадает с фокусной мыслью: событие сбрасывает её; последующий
    // вызов того же помощника существующим путём (`onFocusLost` →
    // `onThoughtDeleted`) — no-op, двойной обработки нет.
    store.update({
      editorTarget: { kind: 'thought', id: FOCUS, thought: target },
      structuresActiveThoughtId: FOCUS,
      structuresActiveThought: target,
    } as any);
    routeEvent('thought.deleted', { id: FOCUS }, 17);
    await flush();
    assert.equal(store.state.editorTarget, null, 'цель-фокус сброшена');
    assert.equal(store.state.structuresActiveThoughtId, null);
    const { dropDeletedEditorTarget } = await import('../src/renderer/state.js');
    dropDeletedEditorTarget('thought', FOCUS);
    assert.equal(store.state.editorTarget, null, 'повторный сброс — no-op');
  });
});
