/**
 * Ошибка 92618488: «Редактор связи остаётся на старом id после смены концов
 * связи в рабочем слое».
 *
 * В рабочем слое `PATCH /links/{id}` со сменой концов — это tombstone + insert:
 * сервер возвращает НОВУЮ связь с новым `id` и `version: 1` (S14, 1f1200a1),
 * прежний id перестаёт существовать. Локальные способы смены концов:
 *  • разворот связи из контекстного меню холста (`invertLink`, context-menu.ts);
 *  • сохранение связи из редактора (`saveLink`, editor.ts) — если в PATCH
 *    пришли source_id/target_id (интерфейс шапки концы пока не меняет, но путь
 *    обязан переносить ссылки так же).
 *
 * Тест гоняет НАСТОЯЩИЕ обработчики и полный путь ответа: контекстное меню →
 * `etn.links.update` → `reflectLinkUpdate`/`migrateRepointedLink`, плюс
 * realtime-эхо через `routeRealtimeEvent` + `applyDerivedRealtime`. До фикса:
 * цель редактора и `selectedLinkId` остаются на старом id, ребро фокуса
 * получает дубль нового id рядом со старым, нормализованный кэш хранит старую
 * связь.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const NET = 'n1';
const FOCUS = 'f';
const NEIGHBOR = 'c';
const OLD_LINK = 'l1';
const NEW_LINK = 'l2';
const TYPE_ID = 'la';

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
  (globalThis as any).navigator ??= { userAgent: 'node', language: 'ru' };
}

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function flush(ms = 0): Promise<void> {
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
}

function makeThought(id: string, overrides: Record<string, unknown> = {}): any {
  return {
    id,
    title: id === FOCUS ? 'Focus' : 'Neighbour',
    type_id: null,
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
    source_id: FOCUS,
    target_id: NEIGHBOR,
    type_id: TYPE_ID,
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

function makeLinkType(id: string, overrides: Record<string, unknown> = {}): any {
  return {
    id,
    name_forward: id,
    name_reverse: `${id}_back`,
    parent_id: null,
    is_root: false,
    color: null,
    style: null,
    width: null,
    description: null,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  };
}

function makeFocus(link: any): any {
  const neighborRef = {
    id: NEIGHBOR,
    title: 'Neighbour',
    type_id: null,
    icon: null,
    active: true,
    link_id: link.id,
    link_type_id: link.type_id,
    link_active: true,
    link_marked_for_deletion: false,
    has_incoming: true,
    has_outgoing: false,
    manual_position: null,
  };
  return {
    focused: makeThought(FOCUS),
    parents: link.source_id === NEIGHBOR ? [neighborRef] : [],
    siblings: [],
    children: link.source_id === FOCUS ? [neighborRef] : [],
    edges: [
      {
        id: link.id,
        source_id: link.source_id,
        target_id: link.target_id,
        type_id: link.type_id,
        link_marked_for_deletion: link.marked_for_deletion === true,
        color: link.color,
        style: link.style,
        width: link.width,
      },
    ],
    sorts: {
      parents: { sort: 'created', order: 'asc' },
      children: { sort: 'created', order: 'asc' },
      siblings: { sort: 'created', order: 'asc' },
    },
  };
}

interface ApiState {
  byId: Map<string, any>;
  oldLink: any;
  working: boolean;
  updateCalls: Array<{ id: string; patch: any; version: number }>;
  getCalls: string[];
  linkUpdateImpl:
    | ((id: string, patch: any, version: number) => Promise<any> | any)
    | null;
  activeTab: string;
  linkTypes: any[];
  currentFocus: any;
}

let apiState: ApiState;

function resetApiState(working: boolean, oldLink: any): ApiState {
  apiState = {
    oldLink,
    working,
    byId: new Map([[oldLink.id, oldLink]]),
    updateCalls: [],
    getCalls: [],
    linkUpdateImpl: null,
    activeTab: 'main',
    linkTypes: [
      makeLinkType('root', { is_root: true }),
      makeLinkType(TYPE_ID, { parent_id: 'root' }),
      makeLinkType('lb', { parent_id: 'root' }),
    ],
    currentFocus: makeFocus(oldLink),
  };
  return apiState;
}

function defaultLinkUpdate(id: string, patch: any, version: number): any {
  const current = apiState.byId.get(id) ?? apiState.oldLink;
  const endpoints =
    patch.source_id !== undefined ||
    patch.target_id !== undefined;
  if (apiState.working && endpoints) {
    const next = makeLink(NEW_LINK, {
      ...current,
      ...patch,
      id: NEW_LINK,
      version: 1,
    });
    apiState.byId.delete(id);
    apiState.byId.set(NEW_LINK, next);
    return next;
  }
  const next = makeLink(id, { ...current, ...patch, id, version: version + 1 });
  apiState.byId.set(id, next);
  return next;
}

function installEtn(): void {
  const api: any = {
    ui: {
      getState: async (_n: string, key: string) => (key === 'editor_active_tab' ? apiState.activeTab : null),
      setState: async (_n: string, _key: string, value: string) => {
        apiState.activeTab = value;
      },
      draftSave: async () => ({ id: 'draft-1' }),
      draftList: async () => [],
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: { list: async () => [], create: async () => undefined },
    attachments: { list: async () => [] },
    thoughts: {
      get: async (_n: string, id: string) => (id === FOCUS ? makeThought(FOCUS) : makeThought(NEIGHBOR)),
      resolve: async () => [],
      findDuplicates: async () => [],
      focus: async () => {
        const link =
          apiState.byId.get(NEW_LINK) ?? apiState.byId.get(OLD_LINK) ?? apiState.oldLink;
        return makeFocus(link);
      },
      update: async (_n: string, id: string, patch: any, version: number) =>
        makeThought(id, { ...patch, version: version + 1 }),
    },
    types: {
      list: async () => apiState.linkTypes,
      listThoughtTypes: async () => [],
      listLinkTypes: async () => apiState.linkTypes,
      listTypeProperties: async () => [],
    },
    properties: {
      get: async () => [],
      set: async () => true,
      remove: async () => true,
      reorder: async () => undefined,
    },
    propertyRegistry: { list: async () => [] },
    system: { openExternal: async () => ({ status: 'ok' }) },
    tasks: {
      list: async () => ({ items: [], cursor: null, max_revision: 1 }),
      patch: async () => ({ results: [], revisions: [] }),
    },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    links: {
      get: async (_n: string, id: string) => {
        apiState.getCalls.push(id);
        return apiState.byId.get(id) ?? null;
      },
      update: async (_n: string, id: string, patch: any, version: number) => {
        apiState.updateCalls.push({ id, patch, version });
        if (apiState.linkUpdateImpl !== null) {
          return apiState.linkUpdateImpl(id, patch, version);
        }
        return defaultLinkUpdate(id, patch, version);
      },
      deletionCheck: async () => ({}),
    },
    publications: { get: async () => null },
    history: { remove: async () => undefined, list: async () => [], rotate: async () => undefined },
    trash: { list: async () => ({ thoughts: [], links: [], publications: [], shelves: [] }), purge: async () => ({ purged: 0, skipped: 0 }) },
    networks: { list: async () => [] },
    structures: { queryIds: async () => ({ ids: [], next_cursor: null }) },
    locks: {
      acquire: async () => ({ id: 'lock-1', user_id: 'u1', entity_type: 'link', entity_id: OLD_LINK }),
      release: async () => true,
    },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

interface World {
  store: any;
  live: any;
  router: any;
  effects: any;
  routeEvent: (type: string, data: Record<string, unknown>, seq: number) => void;
}

async function setupWorld(working = true): Promise<World> {
  shimDom();
  const oldLink = makeLink(OLD_LINK);
  resetApiState(working, oldLink);
  installEtn();

  const live = await import('../src/renderer/lib/live/index.js');
  live.resetQueryRegistry();
  live.clearEntities();
  const router = await import('../src/renderer/lib/live/event-router.js');
  router.resetEventRouter();
  const effects = await import('../src/renderer/realtime-effects.js');
  const { store } = await import('../src/renderer/state.js');

  // Старая связь лежит в нормализованном кэше и его проекции — как после
  // открытия связи на холсте/из поиска (кэш хранит загруженную сущность).
  live.commitEntity('link', oldLink.id, oldLink);

  store.update({
    networkId: NET,
    screen: 'workspace',
    me: { id: 'u1' },
    profileId: 'p1',
    activeTabId: 'tab1',
    focus: apiState.currentFocus,
    editorTarget: { kind: 'link', id: OLD_LINK, link: oldLink },
    selectedLinkId: OLD_LINK,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    selection: [],
    pins: [],
    linkTypes: apiState.linkTypes,
    thoughtTypes: [],
    showInactive: true,
    showTrash: false,
    activeView: 'map',
    editorPosition: 'right',
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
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

  return { store, live, router, effects, routeEvent };
}

async function clickInvertMenuItem(): Promise<void> {
  const { showLinkContextMenu } = await import('../src/renderer/canvas/context-menu.js');
  const { t } = await import('../src/renderer/lib/i18n.js');
  const body = (globalThis as any).document.body as ShimElement;
  showLinkContextMenu(
    {
      clientX: 10,
      clientY: 20,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    } as any,
    OLD_LINK,
  );
  await tick(10);
  const menuRoot = body.findAll((n) => n.classList.contains('menu'))[0];
  assert.ok(menuRoot !== undefined, 'меню связи открыто');
  const label = t('contextMenu.invert');
  const item = menuRoot.findAll(
    (n) => n.tagName === 'button' && n.textContent.trim() === label,
  )[0];
  assert.ok(item !== undefined, `в меню есть пункт «${label}»`);
  item.fire('click', { stopPropagation: () => undefined });
  await tick(80);
}

function assertSingleSwappedEdge(store: any): void {
  const edges = store.state.focus?.edges ?? [];
  assert.equal(edges.length, 1, 'ребро фокуса одно — без дубля старого и нового id');
  assert.deepEqual(
    edges[0],
    {
      id: NEW_LINK,
      source_id: NEIGHBOR,
      target_id: FOCUS,
      type_id: TYPE_ID,
      link_marked_for_deletion: false,
      color: null,
      style: null,
      width: null,
    },
    'ребро фокуса перенесено на новый id с развёрнутыми концами',
  );
}

describe('92618488: локальная смена концов связи переносит цель, выделение и кэш на новый id', () => {
  it('разворот связи из меню холста в рабочем слое мигрирует цель, выделение, ребро и кэш', async () => {
    const { store, live } = await setupWorld(true);
    await clickInvertMenuItem();
    assert.deepEqual(
      apiState.updateCalls,
      [{ id: OLD_LINK, patch: { source_id: NEIGHBOR, target_id: FOCUS }, version: 1 }],
      'разворот ушёл PATCH-ем старых концов',
    );
    const target = store.state.editorTarget;
    assert.equal(target?.kind, 'link', 'цель редактора остаётся связью');
    assert.equal(target?.id, NEW_LINK, 'цель редактора перешла на новый id');
    assert.equal(target?.link?.id, NEW_LINK);
    assert.equal(target?.link?.source_id, NEIGHBOR);
    assert.equal(target?.link?.target_id, FOCUS);
    assert.equal(target?.link?.version, 1);
    assert.equal(store.state.selectedLinkId, NEW_LINK, 'выделение связи перешло на новый id');
    assertSingleSwappedEdge(store);
    assert.equal(live.getEntity('link', OLD_LINK), undefined, 'старая связь удалена из кэша');
    assert.equal((live.getEntity('link', NEW_LINK) as any)?.id, NEW_LINK, 'новая связь в кэше');
    assert.equal(
      live.getQueryState(live.queryKeys.entity('link', OLD_LINK)).data,
      undefined,
      'проекция старой сущности погашена',
    );
    assert.equal(
      (live.getQueryState(live.queryKeys.entity('link', NEW_LINK)).data as any)?.id,
      NEW_LINK,
      'проекция новой сущности обновлена',
    );
  });

  it('saveLink с изменёнными концами мигрирует ссылки; следующее сохранение идёт по новому id', async () => {
    const { store, live } = await setupWorld(true);
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const ok = await editorInternals.saveLink(apiState.oldLink, {
      source_id: NEIGHBOR,
      target_id: FOCUS,
    });
    assert.equal(ok, true, 'сохранение с концами выполнено');
    assert.deepEqual(
      apiState.updateCalls[0],
      { id: OLD_LINK, patch: { source_id: NEIGHBOR, target_id: FOCUS }, version: 1 },
      'saveLink отправил смену концов',
    );
    const target = store.state.editorTarget;
    assert.equal(target?.id, NEW_LINK, 'цель редактора перешла на новый id');
    assert.equal(target?.link?.id, NEW_LINK);
    assert.equal(store.state.selectedLinkId, NEW_LINK, 'выделение перешло на новый id');
    assertSingleSwappedEdge(store);
    assert.equal(live.getEntity('link', OLD_LINK), undefined, 'старая связь удалена из кэша');
    assert.equal((live.getEntity('link', NEW_LINK) as any)?.id, NEW_LINK, 'новая связь в кэше');

    const ok2 = await editorInternals.saveLink(store.state.editorTarget.link, { type_id: 'lb' });
    assert.equal(ok2, true, 'второе сохранение выполнено');
    assert.equal(apiState.updateCalls[1]?.id, NEW_LINK, 'следующее сохранение уходит по новому id');
    assert.equal(apiState.updateCalls[1]?.version, 1, 'версия новой связи — 1');
    assert.deepEqual(apiState.updateCalls[1]?.patch, { type_id: 'lb' });
    assert.equal(store.state.editorTarget?.link?.type_id, 'lb', 'снимок цели обновлён вторым ответом');
    assert.equal(store.state.selectedLinkId, NEW_LINK);
  });

  it('событие link.deleted старого id во время локальной смены концов не сбрасывает цель', async () => {
    const { store, routeEvent } = await setupWorld(true);
    const deferred: { release?: (value: any) => void } = {};
    apiState.linkUpdateImpl = (_id, _patch, _version) =>
      new Promise((resolve) => {
        deferred.release = resolve;
      });
    await clickInvertMenuItem();
    assert.equal(apiState.updateCalls.length, 1, 'PATCH ушёл');
    assert.ok(deferred.release !== undefined, 'ответ ещё не пришёл');

    routeEvent('link.deleted', { id: OLD_LINK }, 50);
    await flush();
    const targetDuring = store.state.editorTarget;

    const next = makeLink(NEW_LINK, {
      ...apiState.oldLink,
      id: NEW_LINK,
      source_id: NEIGHBOR,
      target_id: FOCUS,
      version: 1,
    });
    apiState.byId.delete(OLD_LINK);
    apiState.byId.set(NEW_LINK, next);
    deferred.release?.(next);
    await tick(80);
    await flush();

    assert.equal(
      targetDuring?.id,
      OLD_LINK,
      'эхо link.deleted своего старого id не сбрасывает цель, пока ответ в полёте',
    );
    const target = store.state.editorTarget;
    assert.equal(target?.id, NEW_LINK, 'после ответа цель перешла на новый id');
    assert.equal(store.state.selectedLinkId, NEW_LINK, 'выделение перешло на новый id');
    assertSingleSwappedEdge(store);
  });

  it('внешняя смена концов (link.deleted + link.created) сбрасывает цель как удаление (граница)', async () => {
    const { store, routeEvent } = await setupWorld(true);
    const next = makeLink(NEW_LINK, {
      ...apiState.oldLink,
      id: NEW_LINK,
      source_id: NEIGHBOR,
      target_id: FOCUS,
    });
    routeEvent('link.deleted', { id: OLD_LINK }, 60);
    await flush();
    assert.equal(store.state.editorTarget, null, 'внешний link.deleted сбрасывает цель');
    assert.equal(store.state.selectedLinkId, null, 'внешний link.deleted снимает выделение');

    routeEvent('link.created', { link: next }, 61);
    await flush();
    assert.equal(
      store.state.editorTarget,
      null,
      'link.created новой связи не связывается со старой целью — корреляция не входит в карточку',
    );
    assert.equal(store.state.selectedLinkId, null);
  });

  it('базовый слой: id связи сохраняется — поведение прежнее', async () => {
    const { store, live } = await setupWorld(false);
    await clickInvertMenuItem();
    assert.deepEqual(
      apiState.updateCalls,
      [{ id: OLD_LINK, patch: { source_id: NEIGHBOR, target_id: FOCUS }, version: 1 }],
      'в базе разворот — обновление с тем же id',
    );
    const target = store.state.editorTarget;
    assert.equal(target?.id, OLD_LINK, 'цель осталась на прежнем id');
    assert.equal(target?.link?.id, OLD_LINK);
    assert.equal(target?.link?.source_id, NEIGHBOR);
    assert.equal(target?.link?.target_id, FOCUS);
    assert.equal(target?.link?.version, 2);
    assert.equal(store.state.selectedLinkId, OLD_LINK, 'выделение не изменилось');
    const edges = store.state.focus?.edges ?? [];
    assert.equal(edges.length, 1, 'ребро фокуса одно');
    assert.equal(edges[0]?.id, OLD_LINK);
    assert.equal(edges[0]?.source_id, NEIGHBOR);
    assert.equal(edges[0]?.target_id, FOCUS);
    // Старая запись кэша не удаляется как «мёртвая» — id тот же.
    assert.equal((live.getEntity('link', OLD_LINK) as any)?.id, OLD_LINK);
  });

  it('92618488: ошибка разворота после эха link.deleted в полёте — отложенный сброс цели и выделения', async () => {
    const { store, routeEvent } = await setupWorld(true);
    const deferred: { reject?: (err: unknown) => void } = {};
    apiState.linkUpdateImpl = () =>
      new Promise((_resolve, reject) => {
        deferred.reject = reject;
      });
    await clickInvertMenuItem();
    assert.equal(apiState.updateCalls.length, 1, 'PATCH разворота ушёл');
    routeEvent('link.deleted', { id: OLD_LINK }, 71);
    await flush();
    assert.equal(store.state.editorTarget?.id, OLD_LINK, 'эхо в полёте цель не сбрасывает');
    assert.ok(deferred.reject !== undefined, 'ответ ещё не пришёл');
    deferred.reject?.({ code: 'NETWORK', message: 'fail' });
    await tick(120);
    await flush();
    assert.equal(store.state.editorTarget, null, 'после ошибки и эха цель сброшена отложенно');
    assert.equal(store.state.selectedLinkId, null, 'выделение снято');
  });

  it('92618488: saveLink с эхом link.deleted в полёте удерживает цель, мигрирует её и снимает ожидание', async () => {
    const { store, routeEvent } = await setupWorld(true);
    const deferred: { release?: (value: any) => void } = {};
    apiState.linkUpdateImpl = () =>
      new Promise((resolve) => {
        deferred.release = resolve;
      });
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const { isLinkRepointPending } = await import('../src/renderer/state.js');
    const pending = editorInternals.saveLink(apiState.oldLink, {
      source_id: NEIGHBOR,
      target_id: FOCUS,
    });
    await flush();
    assert.equal(apiState.updateCalls.length, 1, 'PATCH смены концов ушёл');
    assert.equal(isLinkRepointPending(OLD_LINK), true, 'begin: связь в полёте');
    routeEvent('link.deleted', { id: OLD_LINK }, 73);
    await flush();
    assert.equal(store.state.editorTarget?.id, OLD_LINK, 'эхо в полёте цель не сбрасывает');
    const next = makeLink(NEW_LINK, {
      ...apiState.oldLink,
      id: NEW_LINK,
      source_id: NEIGHBOR,
      target_id: FOCUS,
      version: 1,
    });
    apiState.byId.delete(OLD_LINK);
    apiState.byId.set(NEW_LINK, next);
    deferred.release?.(next);
    const ok = await pending;
    await flush();
    assert.equal(ok, true, 'saveLink успешен');
    assert.equal(store.state.editorTarget?.id, NEW_LINK, 'после ответа цель перешла на новый id');
    assert.equal(store.state.selectedLinkId, NEW_LINK, 'выделение перешло на новый id');
    assert.equal(isLinkRepointPending(OLD_LINK), false, 'end снял ожидание');
  });

  it('92618488: saveLink со сменой концов перечитывает окрестность (scheduleRefresh)', async () => {
    await setupWorld(true);
    const api = (globalThis as any).etn;
    let focusCalls = 0;
    api.thoughts.focus = async (): Promise<any> => {
      focusCalls += 1;
      return makeFocus(apiState.byId.get(NEW_LINK) ?? apiState.oldLink);
    };
    const resync = await import('../src/renderer/lib/layer-resync.js');
    resync.deactivateFocusQuery();
    resync.resetZoneOrderTrackingForTests();
    resync.activateFocusQuery(NET, FOCUS);
    // Слить отложенные таймеры дебаунса соседних кейсов и начать счёт с нуля.
    await tick(250);
    focusCalls = 0;
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const ok = await editorInternals.saveLink(apiState.oldLink, {
      source_id: NEIGHBOR,
      target_id: FOCUS,
    });
    assert.equal(ok, true, 'saveLink успешен');
    await tick(260);
    assert.ok(focusCalls >= 1, 'после смены концов scheduleRefresh перечитал окрестность');
  });

  it('92618488: saveLink со сменой только target_id удерживает цель в полёте и мигрирует на новый id', async () => {
    const { store, routeEvent } = await setupWorld(true);
    const deferred: { release?: (value: any) => void } = {};
    apiState.linkUpdateImpl = () =>
      new Promise((resolve) => {
        deferred.release = resolve;
      });
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const { isLinkRepointPending } = await import('../src/renderer/state.js');
    const pending = editorInternals.saveLink(apiState.oldLink, { target_id: 'c2' });
    await flush();
    assert.equal(apiState.updateCalls.length, 1, 'PATCH частичной смены концов ушёл');
    assert.deepEqual(apiState.updateCalls[0]?.patch, { target_id: 'c2' });
    assert.equal(isLinkRepointPending(OLD_LINK), true, 'begin по target_id: связь в полёте');
    routeEvent('link.deleted', { id: OLD_LINK }, 74);
    await flush();
    assert.equal(store.state.editorTarget?.id, OLD_LINK, 'эхо в полёте цель не сбрасывает');
    const next = makeLink(NEW_LINK, {
      ...apiState.oldLink,
      id: NEW_LINK,
      source_id: FOCUS,
      target_id: 'c2',
      version: 1,
    });
    apiState.byId.delete(OLD_LINK);
    apiState.byId.set(NEW_LINK, next);
    deferred.release?.(next);
    const ok = await pending;
    await flush();
    assert.equal(ok, true, 'saveLink успешен');
    assert.equal(store.state.editorTarget?.id, NEW_LINK, 'цель мигрировала на новый id');
    assert.equal(store.state.editorTarget?.link?.target_id, 'c2', 'снимок цели несёт новый конец');
    assert.equal(isLinkRepointPending(OLD_LINK), false, 'ожидание снято');
  });

  it('открытый редактор связи переживает смену id на месте; следующее сохранение идёт по новому id', async () => {
    const world = await setupWorld(true);
    const { store } = world;
    const keymap = await import('../src/renderer/lib/keymap.js');
    const reg = await import('../src/renderer/lib/action-registry.js');
    keymap.keymapInternals.reset();
    reg.actionRegistryInternals.reset();
    reg.registerFieldActions();
    const resync = await import('../src/renderer/lib/layer-resync.js');
    resync.deactivateFocusQuery();
    resync.resetZoneOrderTrackingForTests();
    resync.activateFocusQuery(NET, FOCUS);
    const { mountEditor } = await import('../src/renderer/editor/editor.js');
    const host = new ShimElement('div');
    mountEditor(host as unknown as HTMLElement);
    await flush(80);
    await flush(80);
    const scrollBox = host.children[1] as ShimElement;
    const header0 = scrollBox.querySelector('.editor-fields');
    const combo0 = scrollBox.querySelector('.entity-combo');
    const row0 = header0?.querySelector('.ui-choice-row');
    assert.ok(header0 !== null && combo0 !== null && row0 !== null, 'шапка редактора связи построена');

    await clickInvertMenuItem();
    await flush(80);
    await flush(80);

    const target = store.state.editorTarget;
    assert.equal(target?.kind, 'link');
    assert.equal(target?.id, NEW_LINK, 'цель редактора — новая связь');
    assert.equal(store.state.selectedLinkId, NEW_LINK, 'выделение — новая связь');
    assertSingleSwappedEdge(store);
    const header1 = scrollBox.querySelector('.editor-fields');
    const combo1 = scrollBox.querySelector('.entity-combo');
    assert.ok(header1 === header0, 'шапка связи перепривязана на месте, без пересборки');
    assert.ok(combo1 === combo0, 'поле типа связи — тот же узел');

    const checkbox = firstByTag(
      (header1 ?? scrollBox).querySelector('.ui-choice-row') as ShimElement,
      'input',
    );
    assert.ok(checkbox !== null, 'флажок «актуально» построен');
    checkbox!.checked = false;
    checkbox!.emit('change', {});
    await flush(80);
    await tick(40);
    assert.equal(apiState.updateCalls.length, 2, 'второе сохранение ушло из шапки');
    assert.equal(apiState.updateCalls[1]?.id, NEW_LINK, 'шапка сохраняет связь по новому id');
    assert.equal(apiState.updateCalls[1]?.version, 1, 'версия новой связи');
    assert.deepEqual(apiState.updateCalls[1]?.patch, { active: false });
    assert.equal(store.state.editorTarget?.link?.active, false, 'снимок цели обновлён');
  });

  it('92618488: миграция смены концов пересобирает открытую вкладку «Граф»', async () => {
    const { store } = await setupWorld(true);
    const targetThought = makeThought(FOCUS);
    store.update({
      editorTarget: { kind: 'thought', id: FOCUS, thought: targetThought },
      structuresActiveThoughtId: FOCUS,
      structuresActiveThought: targetThought,
    } as any);
    const api = (globalThis as any).etn;
    api.thoughts.neighborsPage = async () => ({ items: [], total: 0 });
    api.links.listByThought = async () => ({ by_type: [], untyped_parents: [], untyped_children: [] });
    const keymap = await import('../src/renderer/lib/keymap.js');
    const reg = await import('../src/renderer/lib/action-registry.js');
    keymap.keymapInternals.reset();
    reg.actionRegistryInternals.reset();
    reg.registerFieldActions();
    const resync = await import('../src/renderer/lib/layer-resync.js');
    resync.deactivateFocusQuery();
    resync.resetZoneOrderTrackingForTests();
    resync.activateFocusQuery(NET, FOCUS);
    const { mountEditor, editorInternals } = await import('../src/renderer/editor/editor.js');
    const host = new ShimElement('div');
    mountEditor(host as unknown as HTMLElement);
    await flush(80);
    await flush(80);
    editorInternals.activateTab('graph');
    await flush(80);
    await flush(80);
    const before = editorInternals.paneBuildCount('graph');
    assert.ok(before >= 1, 'вкладка «Граф» построена у открытой мысли');
    await clickInvertMenuItem();
    await flush(80);
    await flush(80);
    assert.ok(
      editorInternals.paneBuildCount('graph') > before,
      'миграция смены концов пересобирает открытую вкладку «Граф»',
    );
  });
});

function firstByTag(root: ShimElement, tag: string): ShimElement | null {
  if (root.tagName.toLowerCase() === tag) return root;
  for (const child of root.children) {
    const found = firstByTag(child, tag);
    if (found !== null) return found;
  }
  return null;
}
