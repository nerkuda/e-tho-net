/**
 * Внешний репойнт связи перецеливает вкладку «Мысли» редактора связи
 * (ошибка `2ad817d8`; 08-ui-spec.md §6.3, элемент 0115096c).
 *
 * Симптом: внешний `link.updated` с `changes.source_id`/`changes.target_id`
 * применяется редактором к снимку `editorTarget.link`
 * (`applyRealtimeToEditorTarget`), но вкладка «Мысли» держит концы в слотах
 * сборки (`ctx.link`) и остаётся на старых мыслях до переоткрытия.
 *
 * Проверяется реальный путь `mountEditor` → вкладка «Мысли» →
 * `routeRealtimeEvent` (`link.updated`):
 *  1) оба конца сменились — вкладка перецеливается НА МЕСТЕ: корень
 *     `.link-thoughts-tab`, узел панели и оба блока `.link-endpoint` — те же
 *     узлы, облачка пересобраны внутри своих блоков, подписи ролей, aria,
 *     title, `data-hp-*` и фокус — на новых мыслях; редактор не пересоздан;
 *  2) смена одного конца — неизменённый блок и облачко сохраняют узлы;
 *     `link.updated` без смены концов не перечитывает мысли;
 *  3) скрытая вкладка не читает в фоне: репойнт копится dirty, показ
 *     перечитывает новые концы одним чтением на месте;
 *  4) переключение на другую связь (хук `registerTabRetarget('links')`)
 *     перецеливает вкладку на месте, не пересоздавая панель;
 *  5) репойнт на конец с той же видимой подписью, но другим id, пересобирает
 *     облачко (учёт `slot.thoughtId`): `data-hp-owner-id` — новый id;
 *  6) у владельца-мысли вкладка `links` («Упоминания») при смене мысли идёт
 *     прежним путём: хук возвращает `false`, панель пересобирает содержимое
 *     (новый корень `.links-tab` в том же узле панели).
 *
 * Гейт для мутаций: убрать вызов хука в редакторе — падают кейсы 1–3;
 * не обновлять `link`/концы в хуке — кейсы 1–3; пересоздавать блоки — кейсы
 * 1–2; не проверять `isConnected` — кейс 3; убрать регистрацию хука — кейс 4;
 * снять `slot.thoughtId === ref.id` — кейс 5; вернуть `true` из хука `links`
 * для владельца-мысли — кейс 6.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent, Link, ThoughtRef } from '@etn/shared';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NET = 'n1';
const SOURCE = 't-src';
const TARGET = 't-dst';
const NEW_SOURCE = 't-new-src';
const NEW_TARGET = 't-new-dst';
const LINK_ID = 'l1';

// ---------------------------------------------------------------------------
// DOM-шим (образец — renderer-link-thoughts-tab-realtime.test.ts)
// ---------------------------------------------------------------------------

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Window = class Window {};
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
  (globalThis as any).requestAnimationFrame = () => 1;
  (globalThis as any).cancelAnimationFrame = () => undefined;
  const computed = {
    getPropertyValue: () => '',
    paddingLeft: '0px',
    paddingRight: '0px',
  };
  (globalThis as any).getComputedStyle = () => computed;
  const docElementStyle = {
    setProperty: () => undefined,
    removeProperty: () => undefined,
    getPropertyValue: () => '',
  };
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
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
    documentElement: { style: docElementStyle },
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: false,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => computed;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  doc.defaultView = win;
  (globalThis as any).MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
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

// ---------------------------------------------------------------------------
// Данные и мок `window.etn`
// ---------------------------------------------------------------------------

function makeRef(id: string, overrides: Partial<ThoughtRef> = {}): ThoughtRef {
  return {
    id,
    title: `Мысль ${id}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    ...overrides,
  };
}

function makeLink(overrides: Partial<Link> = {}): Link {
  return {
    id: LINK_ID,
    source_id: SOURCE,
    target_id: TARGET,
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

const THOUGHT_TYPES: any[] = [
  {
    id: 'ty1',
    name: 'основной тип',
    is_root: true,
    parent_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_color: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  },
];

/** Минимальный DTO мысли для цели редактора с владельцем-мыслью. */
function makeThought(id: string, title: string): any {
  return {
    ...makeRef(id, { title }),
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

interface EtnMock {
  refs: Map<string, ThoughtRef>;
  resolveCalls: number;
  resolveIds: string[][];
}

function installEtn(initialRefs: ThoughtRef[]): EtnMock {
  const mock: EtnMock = {
    refs: new Map(initialRefs.map((r) => [r.id, r])),
    resolveCalls: 0,
    resolveIds: [],
  };
  const api: any = {
    ui: {
      getState: async (_networkId: string, key: string) =>
        key === 'editor_active_tab' ? 'links' : null,
      setState: async () => undefined,
      draftSave: async () => ({ id: 'draft-1' }),
      draftList: async () => [],
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: {
      list: async () => [],
      get: async () => {
        throw new Error('не найдено');
      },
      create: async () => undefined,
      update: async () => undefined,
      remove: async () => undefined,
    },
    attachments: { list: async () => [], uploadFile: async () => null },
    thoughts: {
      get: async () => null,
      resolve: async (_n: string, ids: string[]) => {
        mock.resolveCalls += 1;
        mock.resolveIds.push([...ids]);
        return ids
          .map((id) => mock.refs.get(id))
          .filter((ref): ref is ThoughtRef => ref !== undefined)
          .map((ref) => ({ ...ref }));
      },
      findDuplicates: async () => [],
      focus: async () => null,
      update: async (_n: string, id: string, patch: any, _version: number) => makeRef(id, patch),
    },
    types: {
      listTypeProperties: async () => [],
      list: async () => [],
      listThoughtTypes: async () => THOUGHT_TYPES,
      listLinkTypes: async () => [],
      get: async () => null,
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
      get: async (_n: string, id: string) => makeLink({ id }),
      update: async (_n: string, _id: string, patch: any) => makeLink(patch),
    },
    linksApi: {},
    publications: {
      get: async () => null,
      usage: async () => ({ items: [], total: 0, has_more: false }),
    },
    history: { rotate: async () => undefined },
    trash: { list: async () => ({ items: [], total: 0 }) },
    networks: { list: async () => [], listMembers: async () => [] },
    admin: { listUsers: async () => [] },
    structures: { query: async () => ({ items: [], total: 0, limit: 1, offset: 0 }) },
    realtime: {
      onStatusChange: () => undefined,
      onMaintenance: () => undefined,
      onStale: () => undefined,
      onNetworkLost: () => undefined,
      onLayerControl: () => undefined,
      onLanguage: () => undefined,
      onEvent: () => undefined,
      notifyOnline: () => undefined,
    },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
  return mock;
}

// ---------------------------------------------------------------------------
// Модули, монтирование редактора и поиск по DOM-шиму
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function flush(ms = 0): Promise<void> {
  if (ms > 0) await sleep(ms);
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

async function waitFor(cond: () => boolean, timeout = 2000, label = 'условие'): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (cond()) return;
    await sleep(10);
  }
  assert.ok(cond(), `не дождались: ${label}`);
}

interface EditorModules {
  editor: typeof import('../src/renderer/editor/editor.js');
  store: (typeof import('../src/renderer/state.js'))['store'];
  router: typeof import('../src/renderer/lib/live/event-router.js');
  queryRegistry: typeof import('../src/renderer/lib/live/query-registry.js');
  locks: typeof import('../src/renderer/lib/lock-cache.js');
  keymap: typeof import('../src/renderer/lib/keymap.js');
  actions: typeof import('../src/renderer/lib/action-registry.js');
  i18n: typeof import('../src/renderer/lib/i18n.js');
}

let modulesCache: EditorModules | null = null;

async function loadModules(): Promise<EditorModules> {
  if (modulesCache !== null) return modulesCache;
  const editor = await import('../src/renderer/editor/editor.js');
  const storeModule = await import('../src/renderer/state.js');
  const router = await import('../src/renderer/lib/live/event-router.js');
  const queryRegistry = await import('../src/renderer/lib/live/query-registry.js');
  const locks = await import('../src/renderer/lib/lock-cache.js');
  const keymap = await import('../src/renderer/lib/keymap.js');
  const actions = await import('../src/renderer/lib/action-registry.js');
  const i18n = await import('../src/renderer/lib/i18n.js');
  modulesCache = {
    editor,
    store: storeModule.store,
    router,
    queryRegistry,
    locks,
    keymap,
    actions,
    i18n,
  };
  return modulesCache;
}

function findAllByClass(root: ShimElement, className: string): ShimElement[] {
  const out: ShimElement[] = [];
  const walk = (node: ShimElement): void => {
    if (node.className.split(/\s+/).includes(className)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function cloudOf(block: ShimElement): ShimElement | null {
  return block.querySelector('.cloud');
}

function cloudTitle(cloud: ShimElement | null): string {
  return cloud?.querySelector('.cloud-title')?.textContent ?? '';
}

function endpointBlocks(root: ShimElement): ShimElement[] {
  return [...root.children].filter((child) =>
    child.className.split(/\s+/).includes('link-endpoint'),
  );
}

interface OpenedLink {
  mods: EditorModules;
  mock: EtnMock;
  emit: (type: string, data: unknown, networkId?: string) => void;
  host: ShimElement;
  root: ShimElement;
}

interface OpenLinkOptions {
  link?: Link;
  refs?: ThoughtRef[];
}

/** Монтирует редактор связи и ждёт первичного чтения вкладки «Мысли». */
async function openLinkEditor(options: OpenLinkOptions = {}): Promise<OpenedLink> {
  shimDom();
  const link = options.link ?? makeLink();
  const refs =
    options.refs ??
    [
      makeRef(SOURCE, { title: 'Источник' }),
      makeRef(TARGET, { title: 'Назначение' }),
      makeRef(NEW_SOURCE, { title: 'Новый источник' }),
      makeRef(NEW_TARGET, { title: 'Новое назначение' }),
    ];
  const mock = installEtn(refs);
  const mods = await loadModules();
  mods.router.resetEventRouter();
  mods.queryRegistry.resetQueryRegistry();
  mods.locks.__resetForTests();
  mods.keymap.keymapInternals.reset();
  mods.actions.actionRegistryInternals.reset();
  mods.actions.registerFieldActions();
  mods.store.update({
    networkId: NET,
    screen: 'workspace',
    me: { id: 'u1', display_name: 'Первый участник' },
    focus: null,
    editorTarget: { kind: 'link', id: link.id, link },
    selectedLinkId: link.id,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    thoughtTypes: THOUGHT_TYPES,
    linkTypes: [],
    collapsedGroups: {},
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
  } as any);
  const host = new ShimElement('div');
  mods.editor.mountEditor(host as any);
  await flush();
  mods.editor.editorInternals.activateTab('links');
  await flush();
  await waitFor(
    () => findAllByClass(host, 'link-thoughts-tab').length > 0,
    2000,
    'вкладка «Мысли» построена',
  );
  const root = findAllByClass(host, 'link-thoughts-tab')[0]!;
  await waitFor(() => endpointBlocks(root).length > 0, 2000, 'первичное чтение концов');
  await waitFor(() => mock.resolveCalls >= 1, 2000, 'resolve концов вызван');

  let seq = 0;
  const emit = (type: string, data: unknown, networkId = NET): void => {
    seq += 1;
    const evt = {
      type,
      seq,
      ts: '2026-01-01T00:00:00.000Z',
      actor: { user_id: 'u2', client_id: 'c2' },
      network_id: networkId,
      audience: 'network',
      layer_id: '00000000-0000-4000-8000-000000000001',
      data,
    } as unknown as AnyRealtimeEvent;
    mods.router.routeRealtimeEvent(evt, networkId === NET ? { networkId: NET } : {});
  };
  return { mods, mock, emit, host, root };
}

/** Монтирует редактор мысли (владелец-мысль) с открытой вкладкой `links`. */
async function openThoughtEditor(
  thought: any,
): Promise<{ mods: EditorModules; host: ShimElement }> {
  shimDom();
  installEtn([]);
  const mods = await loadModules();
  mods.router.resetEventRouter();
  mods.queryRegistry.resetQueryRegistry();
  mods.locks.__resetForTests();
  mods.keymap.keymapInternals.reset();
  mods.actions.actionRegistryInternals.reset();
  mods.actions.registerFieldActions();
  mods.store.update({
    networkId: NET,
    screen: 'workspace',
    me: { id: 'u1', display_name: 'Первый участник' },
    focus: null,
    editorTarget: { kind: 'thought', id: thought.id, thought },
    selectedLinkId: null,
    structuresActiveThoughtId: thought.id,
    structuresActiveThought: thought,
    thoughtTypes: THOUGHT_TYPES,
    linkTypes: [],
    collapsedGroups: {},
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
  } as any);
  const host = new ShimElement('div');
  mods.editor.mountEditor(host as any);
  await flush();
  mods.editor.editorInternals.activateTab('links');
  await flush();
  await waitFor(
    () => findAllByClass(host, 'links-tab').length > 0,
    2000,
    'вкладка «Упоминания» мысли построена',
  );
  return { mods, host };
}

// ---------------------------------------------------------------------------
// Кейсы
// ---------------------------------------------------------------------------

describe('вкладка «Мысли» редактора связи: внешний репойнт (ошибка 2ad817d8)', () => {
  it('link.updated с source_id/target_id перецеливает оба конца на месте', async () => {
    const { mods, mock, emit, host, root } = await openLinkEditor();
    const pane = root.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');
    const blocks0 = endpointBlocks(root);
    assert.equal(blocks0.length, 2, 'два блока концов');
    const [sourceBlock0, targetBlock0] = blocks0 as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;
    assert.equal(cloudTitle(sourceCloud0), 'Источник');
    assert.equal(cloudTitle(targetCloud0), 'Назначение');

    const doc = (globalThis as any).document as {
      activeElement: unknown;
      activeElementTracking: boolean;
    };
    doc.activeElementTracking = true;
    sourceCloud0.focus();

    const before = mock.resolveCalls;
    emit('link.updated', {
      id: LINK_ID,
      changes: { source_id: NEW_SOURCE, target_id: NEW_TARGET },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание новых концов');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Новый источник',
      2000,
      'источник перецелен',
    );
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Новое назначение',
      2000,
      'назначение перецелено',
    );

    assert.deepEqual(mock.resolveIds[mock.resolveIds.length - 1], [NEW_SOURCE, NEW_TARGET]);
    assert.equal(mock.resolveCalls - before, 1, 'репойнт — одно чтение новых концов');
    const blocks1 = endpointBlocks(root);
    assert.equal(blocks1.length, 2, 'оба блока на месте');
    assert.ok(blocks1[0] === sourceBlock0, 'блок источника — тот же узел');
    assert.ok(blocks1[1] === targetBlock0, 'блок назначения — тот же узел');
    const sourceCloud1 = cloudOf(blocks1[0]!)!;
    const targetCloud1 = cloudOf(blocks1[1]!)!;
    assert.ok(sourceCloud1 !== sourceCloud0, 'облачко источника пересобрано');
    assert.ok(targetCloud1 !== targetCloud0, 'облачко назначения пересобрано');
    assert.ok(sourceCloud1.parentNode === sourceBlock0, 'облачко источника внутри своего блока');
    assert.ok(targetCloud1.parentNode === targetBlock0, 'облачко назначения внутри своего блока');
    assert.equal(sourceBlock0.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.istochnik'));
    assert.equal(targetBlock0.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.naznachenie'));
    assert.equal(sourceCloud1.getAttribute('aria-label'), 'Новый источник');
    assert.equal(targetCloud1.getAttribute('aria-label'), 'Новое назначение');
    assert.equal(sourceCloud1.dataset['hpOwnerId'], NEW_SOURCE);
    assert.equal(targetCloud1.dataset['hpOwnerId'], NEW_TARGET);
    assert.equal(sourceCloud1.dataset['hpTitle'], 'Новый источник');
    assert.equal(targetCloud1.dataset['hpTitle'], 'Новое назначение');
    assert.ok(doc.activeElement === sourceCloud1, 'фокус переведён на новое облачко источника');
    assert.ok(
      !root.textContent.includes(mods.i18n.t('common.loading')),
      'заглушки «Загрузка…» нет',
    );
    assert.ok(root.closest('.tab-pane') === pane, 'панель вкладки не пересоздана');
    assert.ok(findAllByClass(host, 'link-thoughts-tab')[0] === root, 'корень вкладки тот же узел');

    const target = mods.store.state.editorTarget as {
      kind: string;
      id: string;
      link: Link;
    };
    assert.equal(target.kind, 'link', 'редактор связи остаётся открыт');
    assert.equal(target.id, LINK_ID, 'цель редактора — та же связь');
    assert.equal(target.link.source_id, NEW_SOURCE);
    assert.equal(target.link.target_id, NEW_TARGET);
    assert.equal(target.link.version, 2);
  });

  it('смена одного конца сохраняет неизменённый блок; link.updated без концов не перечитывает', async () => {
    const { mods, mock, emit, root } = await openLinkEditor();
    const [sourceBlock0, targetBlock0] = endpointBlocks(root) as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;

    const before = mock.resolveCalls;
    emit('link.updated', { id: LINK_ID, changes: { target_id: NEW_TARGET }, version: 2 });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание нового назначения');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Новое назначение',
      2000,
      'назначение перецелено',
    );
    assert.deepEqual(mock.resolveIds[mock.resolveIds.length - 1], [SOURCE, NEW_TARGET]);
    const blocks1 = endpointBlocks(root);
    assert.ok(blocks1[0] === sourceBlock0, 'блок источника — тот же узел');
    assert.ok(blocks1[1] === targetBlock0, 'блок назначения — тот же узел');
    assert.ok(cloudOf(blocks1[0]!) === sourceCloud0, 'облачко неизменённого источника не тронуто');
    assert.equal(cloudTitle(cloudOf(blocks1[0]!)), 'Источник');
    const targetCloud1 = cloudOf(blocks1[1]!)!;
    assert.ok(targetCloud1 !== targetCloud0, 'облачко назначения пересобрано');
    assert.equal(cloudTitle(targetCloud1), 'Новое назначение');
    assert.equal(targetCloud1.dataset['hpOwnerId'], NEW_TARGET);

    // link.updated без смены концов (цвет): концы не перечитываются, узлы те же.
    const callsAfterRepoint = mock.resolveCalls;
    emit('link.updated', { id: LINK_ID, changes: { color: '#ff0000' }, version: 3 });
    await flush(120);
    assert.equal(mock.resolveCalls, callsAfterRepoint, 'смена цвета не перечитывает мысли');
    assert.ok(endpointBlocks(root)[0] === sourceBlock0, 'блок источника тот же');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === sourceCloud0, 'облачко источника то же');
    assert.ok(cloudOf(endpointBlocks(root)[1]!) === targetCloud1, 'облачко назначения то же');
    const target = mods.store.state.editorTarget as { kind: string; id: string; link: Link };
    assert.equal(target.link.color, '#ff0000', 'снимок связи обновлён');
    assert.equal(target.link.target_id, NEW_TARGET, 'новый конец в снимке сохранён');
  });

  it('скрытая вкладка копит репойнт и обновляет концы при показе', async () => {
    const { mods, mock, emit, root } = await openLinkEditor();
    const pane = root.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');
    const [sourceBlock0, targetBlock0] = endpointBlocks(root) as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;

    mods.editor.editorInternals.activateTab('metadata');
    await flush();
    pane.isConnected = false;
    const baseline = mock.resolveCalls;
    emit('link.updated', {
      id: LINK_ID,
      changes: { source_id: NEW_SOURCE, target_id: NEW_TARGET },
      version: 2,
    });
    await flush(150);
    assert.equal(mock.resolveCalls, baseline, 'скрытая вкладка не читает новые концы в фоне');
    assert.equal(cloudTitle(cloudOf(endpointBlocks(root)[0]!)), 'Источник', 'старый источник на месте');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === sourceCloud0, 'облачко источника не пересобрано');
    assert.ok(cloudOf(endpointBlocks(root)[1]!) === targetCloud0, 'облачко назначения не пересобрано');

    pane.isConnected = true;
    mods.editor.editorInternals.activateTab('links');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Новый источник',
      2000,
      'показ вкладки перечитал новые концы',
    );
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Новое назначение',
      2000,
      'новое назначение после показа',
    );
    await sleep(250);
    assert.equal(mock.resolveCalls - baseline, 1, 'показ после репойнта — одно чтение');
    assert.deepEqual(mock.resolveIds[mock.resolveIds.length - 1], [NEW_SOURCE, NEW_TARGET]);
    const blocks1 = endpointBlocks(root);
    assert.ok(blocks1[0] === sourceBlock0, 'блок источника — тот же узел');
    assert.ok(blocks1[1] === targetBlock0, 'блок назначения — тот же узел');
    assert.ok(cloudOf(blocks1[0]!) !== sourceCloud0, 'облачко источника пересобрано');
    assert.ok(cloudOf(blocks1[1]!) !== targetCloud0, 'облачко назначения пересобрано');
  });

  it('переключение на другую связь перецеливает вкладку на месте (хук links)', async () => {
    const { mods, mock, root } = await openLinkEditor();
    const [sourceBlock0, targetBlock0] = endpointBlocks(root) as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;

    const before = mock.resolveCalls;
    const other = makeLink({
      id: 'l2',
      source_id: NEW_SOURCE,
      target_id: NEW_TARGET,
      version: 1,
    });
    mods.store.update({
      editorTarget: { kind: 'link', id: 'l2', link: other },
      selectedLinkId: 'l2',
    } as any);
    await waitFor(() => mock.resolveCalls > before, 2000, 'чтение концов другой связи');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Новый источник',
      2000,
      'источник другой связи',
    );
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Новое назначение',
      2000,
      'назначение другой связи',
    );
    assert.deepEqual(mock.resolveIds[mock.resolveIds.length - 1], [NEW_SOURCE, NEW_TARGET]);
    const blocks1 = endpointBlocks(root);
    assert.ok(blocks1[0] === sourceBlock0, 'блок источника — тот же узел при смене связи');
    assert.ok(blocks1[1] === targetBlock0, 'блок назначения — тот же узел при смене связи');
    assert.ok(cloudOf(blocks1[0]!) !== sourceCloud0, 'облачко источника пересобрано');
    assert.ok(cloudOf(blocks1[1]!) !== targetCloud0, 'облачко назначения пересобрано');
  });

  it('репойнт на конец с той же подписью пересобирает облачко по thoughtId', async () => {
    const sharedTitle = 'Одинаковая подпись';
    const { mock, emit, root } = await openLinkEditor({
      refs: [
        makeRef(SOURCE, { title: sharedTitle }),
        makeRef(TARGET, { title: 'Назначение' }),
        makeRef(NEW_SOURCE, { title: sharedTitle }),
        makeRef(NEW_TARGET, { title: 'Новое назначение' }),
      ],
    });
    const [sourceBlock0] = endpointBlocks(root) as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    assert.equal(cloudTitle(sourceCloud0), sharedTitle);
    assert.equal(sourceCloud0.dataset['hpOwnerId'], SOURCE);

    const before = mock.resolveCalls;
    emit('link.updated', {
      id: LINK_ID,
      changes: { source_id: NEW_SOURCE, target_id: NEW_TARGET },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание новых концов');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Новое назначение',
      2000,
      'назначение перецелено',
    );

    assert.deepEqual(mock.resolveIds[mock.resolveIds.length - 1], [NEW_SOURCE, NEW_TARGET]);
    const sourceCloud1 = cloudOf(endpointBlocks(root)[0]!)!;
    assert.ok(sourceCloud1 !== sourceCloud0, 'облачко с той же подписью пересобрано под новый id');
    assert.equal(sourceCloud1.dataset['hpOwnerId'], NEW_SOURCE, 'облачко указывает на новый id');
    assert.equal(sourceCloud1.dataset['hpTitle'], sharedTitle, 'видимая подпись не изменилась');
  });

  it('смена мысли у владельца-мысли на вкладке links идёт прежним путём (хук вернул false)', async () => {
    const first = makeThought('t-first', 'Первая мысль');
    const second = makeThought('t-second', 'Вторая мысль');
    const { mods, host } = await openThoughtEditor(first);
    const root0 = findAllByClass(host, 'links-tab')[0]!;
    const pane = root0.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');

    mods.store.update({
      editorTarget: { kind: 'thought', id: second.id, thought: second },
      structuresActiveThought: second,
      structuresActiveThoughtId: second.id,
    } as any);
    await waitFor(
      () => {
        const roots = findAllByClass(host, 'links-tab');
        return roots.length === 1 && roots[0] !== root0;
      },
      2000,
      'вкладка «Упоминания» пересобрана по умолчанию при смене мысли',
    );
    const root1 = findAllByClass(host, 'links-tab')[0]!;
    assert.ok(root1.closest('.tab-pane') === pane, 'панель вкладки — тот же узел');
    assert.ok(!pane!.contains(root0), 'прежний корень вкладки снят');
  });
});
