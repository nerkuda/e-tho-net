/**
 * Ошибка 095cbb6b: цель редактора сбрасывается при любом физическом удалении
 * открытой сущности — класс «путь удаления → сбрасывается ли цель редактора».
 *
 * Тест поднимает НАСТОЯЩИЕ диалоги/меню/панель под DOM-шимом и кликает кнопки
 * поддельным `window.etn`: одиночный диалог мысли, одиночный диалог связи,
 * групповое удаление «Структур» (команда «Удалить»), панель использования
 * (мысль и связь), очистка корзины и удаление связи из корзины. Каждый путь
 * обязан оставить `editorTarget: null` (для связи — и `selectedLinkId: null`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl } from './dom-shim.js';

// ---------------------------------------------------------------------------
// DOM-шим: хватает пути «диалог/меню/панель → клик по кнопке».
// ---------------------------------------------------------------------------

function gridElement(tag: string): ShimEl {
  const grid = new ShimEl(tag);
  const carrier = grid as any;
  carrier.clearCache = () => undefined;
  carrier.generateCellPartNames = () => undefined;
  carrier.scrollToIndex = () => undefined;
  carrier.getEventContext = () => null;
  return grid;
}

function shimDom(): void {
  const doc: any = {
    createElement: (tag: string) => (tag === 'vaadin-grid' ? gridElement(tag) : new ShimEl(tag)),
    createElementNS: (_ns: string, tag: string) => new ShimEl(tag),
    body: new ShimEl('body'),
    documentElement: new ShimEl('html'),
    head: new ShimEl('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  (globalThis as any).document = doc;
  const win: any = ((globalThis as any).window ??= {});
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  win.cancelAnimationFrame = (id: any) => clearTimeout(id);
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node', language: 'ru' };
  }
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

shimDom();

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function body(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

function backdrops(): ShimEl[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

function topDialog(): ShimEl {
  const dialogs = backdrops();
  assert.ok(dialogs.length > 0, 'диалог открыт');
  return dialogs[dialogs.length - 1]!;
}

function button(root: ShimEl, label: string): ShimEl {
  const btn = root.findAll((n) => n.tagName === 'button' && n.textContent === label)[0];
  assert.ok(btn !== undefined, `кнопка «${label}» есть в диалоге`);
  return btn!;
}

async function resetDialogs(): Promise<void> {
  shimDom();
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
}

async function labels(): Promise<{ deleteForever: string; confirm: string; delete: string }> {
  const { t } = await import('../src/renderer/lib/i18n.js');
  return {
    deleteForever: t('actions.deleteForever'),
    confirm: t('actions.confirm'),
    delete: t('actions.delete'),
  };
}

// ---------------------------------------------------------------------------
// Общее окружение: store + поддельный window.etn.
// ---------------------------------------------------------------------------

const NET = 'n1';
const FOCUS = 't1';
const TARGET = 't9';
const LINK = 'l1';

function makeThought(overrides: Record<string, unknown> = {}): any {
  return {
    id: TARGET,
    title: 'Target',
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
    version: 2,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  };
}

function makeLink(overrides: Record<string, unknown> = {}): any {
  return {
    id: LINK,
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

interface ApiMock {
  calls: string[];
  api: any;
}

function buildEtn(): ApiMock {
  const calls: string[] = [];
  const rec =
    (name: string, value?: (args: unknown[]) => unknown) =>
    async (...args: unknown[]): Promise<unknown> => {
      calls.push(name);
      return value === undefined ? undefined : value(args);
    };
  const api: any = {
    ui: { getState: async () => null, setState: async () => undefined },
    meta: { get: async () => null, set: async () => undefined },
    locks: {
      acquire: rec('locks.acquire', () => ({ id: 'lock-1', user_id: 'u1', entity_type: 'thought', entity_id: TARGET })),
      release: rec('locks.release', () => true),
    },
    thoughts: {
      get: rec('thoughts.get', () => makeThought()),
      focus: rec('thoughts.focus', () => makeFocus(makeThought({ id: FOCUS }))),
      resolve: rec('thoughts.resolve', () => [{ id: TARGET, title: 'Target', type_id: 'ty1' }]),
      usage: rec('thoughts.usage', () => ({ total: 0, groups: [], holding_layers: [] })),
      deletionCheck: rec('thoughts.deletionCheck', () => ({
        [TARGET]: { blocked: false, blocking: { properties: 0, layers: [] }, orphaned_children: 0 },
      })),
      remove: rec('thoughts.remove', () => undefined),
      update: rec('thoughts.update', (args) => makeThought({ ...(args[2] as object), version: 3 })),
      batch: rec('thoughts.batch', () => ({ affected: 1, failures: [] })),
    },
    links: {
      get: rec('links.get', () => makeLink()),
      deletionCheck: rec('links.deletionCheck', () => ({
        [LINK]: { blocked: false, blocking: { layers: [] } },
      })),
      update: rec('links.update', (args) => makeLink({ ...(args[2] as object), version: 2 })),
    },
    structures: {
      queryIds: rec('structures.queryIds', () => ({ ids: [TARGET], next_cursor: null })),
    },
    trash: {
      purge: rec('trash.purge', () => ({ purged: 1, skipped: 0 })),
      list: rec('trash.list', () => ({ thoughts: [], links: [], publications: [], shelves: [] })),
    },
    history: { remove: rec('history.remove', () => undefined), list: rec('history.list', () => []) },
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
  return { calls, api };
}

interface SetupResult {
  store: any;
  mock: ApiMock;
}

async function setup(targetKind: 'thought' | 'link' | null): Promise<SetupResult> {
  await resetDialogs();
  const mock = buildEtn();
  const { store } = await import('../src/renderer/state.js');
  const target =
    targetKind === 'thought'
      ? { kind: 'thought', id: TARGET, thought: makeThought() }
      : targetKind === 'link'
        ? { kind: 'link', id: LINK, link: makeLink() }
        : null;
  store.update({
    networkId: NET,
    screen: 'workspace',
    me: { id: 'u1', username: 'u1' },
    profileId: 'p1',
    activeTabId: 'tab1',
    focus: makeFocus(makeThought({ id: FOCUS })),
    selection: [],
    pins: [],
    editorTarget: target,
    selectedLinkId: targetKind === 'link' ? LINK : null,
    structuresActiveThoughtId: targetKind === 'thought' ? TARGET : null,
    structuresActiveThought: targetKind === 'thought' ? makeThought() : null,
    linkTypes: [],
    thoughtTypes: [],
    showInactive: true,
    showTrash: false,
    activeView: 'map',
  } as any);
  return { store, mock };
}

describe('095cbb6b: локальные пути физического удаления сбрасывают цель редактора', () => {
  it('одиночный диалог мысли «Удалить совсем» сбрасывает открытую мысль-цель', async () => {
    const { store, mock } = await setup('thought');
    const L = await labels();
    const { openThoughtDeleteDialog } = await import('../src/renderer/trash.js');
    void openThoughtDeleteDialog(NET, { id: TARGET, title: 'Target' });
    await tick(80);
    button(topDialog(), L.deleteForever).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('thoughts.remove'), 'физическое удаление мысли выполнено');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.structuresActiveThoughtId, null, 'активная мысль «Структур» сброшена');
  });

  it('одиночный диалог связи «Удалить совсем» сбрасывает открытую связь-цель и её выделение', async () => {
    const { store, mock } = await setup('link');
    const L = await labels();
    const { openLinkDeleteDialog } = await import('../src/renderer/trash.js');
    void openLinkDeleteDialog(NET, LINK);
    await tick(80);
    button(topDialog(), L.deleteForever).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('trash.purge'), 'точечный purge связи выполнен');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.selectedLinkId, null, 'выделение связи снято');
  });

  it('групповое удаление «Структур» (команда «Удалить») сбрасывает открытую мысль-цель', async () => {
    const { store, mock } = await setup('thought');
    const L = await labels();
    const { openFilterCommandsMenu } = await import('../src/renderer/screens/structures/commands.js');
    const anchor = new ShimEl('button');
    (anchor as any).getBoundingClientRect = () => ({ left: 0, bottom: 0, top: 0, right: 0 });
    let refreshed = 0;
    openFilterCommandsMenu(anchor as unknown as HTMLElement, {
      filter: {} as any,
      refresh: () => {
        refreshed += 1;
      },
    });
    const menuRoot = body().findAll((n) => n.classList.contains('menu'))[0];
    assert.ok(menuRoot !== undefined, 'меню команд открыто');
    const deleteItem = menuRoot.findAll(
      (n) => n.tagName === 'button' && n.textContent.trim() === L.delete,
    )[0];
    assert.ok(deleteItem !== undefined, 'пункт «Удалить» есть в меню');
    deleteItem.fire('click', { stopPropagation: () => undefined });
    await tick(80);
    button(topDialog(), L.confirm).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('thoughts.batch'), 'батч удаления выполнен');
    assert.equal(refreshed, 1, 'список «Структур» перечитан');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.structuresActiveThoughtId, null, 'активная мысль «Структур» сброшена');
  });

  it('панель использования: «Удалить совсем» связи сбрасывает цель и выделение', async () => {
    const { store, mock } = await setup('link');
    mock.api.links.get = async () => makeLink({ marked_for_deletion: true });
    const L = await labels();
    const { createUsagePanel } = await import('../src/renderer/screens/usage-panel.js');
    const host = new ShimEl('div');
    const resizer = new ShimEl('div');
    const panel = createUsagePanel({ host: host as unknown as HTMLElement, resizer: resizer as unknown as HTMLElement, mode: 'screen' });
    panel.open({ kind: 'link', id: LINK, title: 'Link' });
    await tick(80);
    const purgeBtn = host.findAll((n) => n.dataset?.usageAction === 'purge')[0];
    assert.ok(purgeBtn !== undefined, 'кнопка удаления на панели построена');
    purgeBtn.fire('click', {});
    await tick(80);
    button(topDialog(), L.deleteForever).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('trash.purge'), 'точечный purge связи выполнен');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.selectedLinkId, null, 'выделение связи снято');
  });

  it('панель использования: «Удалить совсем» мысли сбрасывает цель', async () => {
    const { store, mock } = await setup('thought');
    mock.api.thoughts.get = async () => makeThought({ marked_for_deletion: true });
    const L = await labels();
    const { createUsagePanel } = await import('../src/renderer/screens/usage-panel.js');
    const host = new ShimEl('div');
    const resizer = new ShimEl('div');
    const panel = createUsagePanel({ host: host as unknown as HTMLElement, resizer: resizer as unknown as HTMLElement, mode: 'screen' });
    panel.open({ kind: 'thought', id: TARGET, title: 'Target' });
    await tick(80);
    const purgeBtn = host.findAll((n) => n.dataset?.usageAction === 'purge')[0];
    assert.ok(purgeBtn !== undefined, 'кнопка удаления на панели построена');
    purgeBtn.fire('click', {});
    await tick(80);
    button(topDialog(), L.deleteForever).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('thoughts.remove'), 'физическое удаление мысли выполнено');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
  });

  it('095cbb6b: панель использования мысли при цели вне активной мысли «Структур» сбрасывает цель', async () => {
    const { store, mock } = await setup('thought');
    // «Структуры» на этой мысли не активны: legacy-путь очистки активной мысли
    // молчит, сброс обязан дать `dropDeletedEditorTarget` из `onThoughtDeleted`.
    store.update({ structuresActiveThoughtId: null, structuresActiveThought: null } as any);
    mock.api.thoughts.get = async () => makeThought({ marked_for_deletion: true });
    const L = await labels();
    const { createUsagePanel } = await import('../src/renderer/screens/usage-panel.js');
    const host = new ShimEl('div');
    const resizer = new ShimEl('div');
    const panel = createUsagePanel({ host: host as unknown as HTMLElement, resizer: resizer as unknown as HTMLElement, mode: 'screen' });
    panel.open({ kind: 'thought', id: TARGET, title: 'Target' });
    await tick(80);
    const purgeBtn = host.findAll((n) => n.dataset?.usageAction === 'purge')[0];
    assert.ok(purgeBtn !== undefined, 'кнопка удаления на панели построена');
    purgeBtn.fire('click', {});
    await tick(80);
    button(topDialog(), L.deleteForever).fire('click', {});
    await tick(120);
    assert.ok(mock.calls.includes('thoughts.remove'), 'физическое удаление мысли выполнено');
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена (onThoughtDeleted)');
  });

  it('удаление связи из корзины (purgeTrashedLink) сбрасывает цель и выделение; заблокированная — нет', async () => {
    const { store, mock } = await setup('link');
    const { purgeTrashedLink } = await import('../src/renderer/trash.js');

    mock.api.trash.purge = async () => ({ purged: 0, skipped: 1 });
    await purgeTrashedLink(NET, LINK);
    assert.equal(store.state.editorTarget?.id, LINK, 'заблокированная связь цель не сбрасывает');
    assert.equal(store.state.selectedLinkId, LINK, 'выделение заблокированной связи сохранено');

    mock.api.trash.purge = async () => ({ purged: 1, skipped: 0 });
    await purgeTrashedLink(NET, LINK);
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена');
    assert.equal(store.state.selectedLinkId, null, 'выделение связи снято');
  });

  it('очистка корзины: сброс цели приходит realtime-эхом (thought.deleted)', async () => {
    const { store, mock } = await setup('thought');
    const router = await import('../src/renderer/lib/live/event-router.js');
    const effects = await import('../src/renderer/realtime-effects.js');
    router.resetEventRouter();
    mock.api.trash.purge = async () => {
      const evt: any = {
        seq: 90,
        network_id: NET,
        type: 'thought.deleted',
        occurred_at: new Date().toISOString(),
        data: { id: TARGET },
      };
      router.routeRealtimeEvent(evt, { networkId: NET });
      effects.applyDerivedRealtime(evt);
      return { purged: 1, skipped: 0 };
    };
    const L = await labels();
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { openTrashDialog } = await import('../src/renderer/trash.js');
    void openTrashDialog(NET);
    await tick(120);
    button(topDialog(), t('trash.label.deleteAllPossible')).fire('click', {});
    await tick(120);
    assert.equal(store.state.editorTarget, null, 'цель редактора сброшена эхом очистки корзины');
    assert.equal(store.state.structuresActiveThoughtId, null, 'активная мысль «Структур» сброшена');
    void L;
  });
});
