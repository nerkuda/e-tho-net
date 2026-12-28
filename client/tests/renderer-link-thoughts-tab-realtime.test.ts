/**
 * Realtime-свежесть вкладки «Мысли» редактора связи (ошибка `e77a8aae`;
 * 08-ui-spec.md §6.3, элемент 0115096c «Вкладка „Мысли“ редактора связи»,
 * решения предполёта — хроно 688130a6).
 *
 * Симптом: `buildLinkThoughtsTab` читает концы связи одним
 * `etn.thoughts.resolve([source_id, target_id])` при сборке и не подписан на
 * realtime — внешние изменения этих мыслей (название, тип/визуал, пометка
 * корзины, удаление) не видны до переоткрытия вкладки. Проверяется реальный
 * путь `mountEditor` → вкладка «Мысли» → `routeRealtimeEvent` (событие сети
 * клиента проходит роутер слоя и доходит до `onQueryInvalidated`):
 *  1) `thought.updated` меняет облачко конца НА МЕСТЕ: название, стиль/тип,
 *     корзина (`dim` + бейдж) и обратно, активность (`dim`); корень
 *     `.link-thoughts-tab` и неизменённый `.link-endpoint` сохраняют узлы,
 *     изменённое облачко пересобирается внутри своего блока; синонимы дают
 *     перечитывание без видимого изменения DOM; фокус на пересобранном
 *     облачке остаётся на новом облачке, заглушка «Загрузка…» снята;
 *  2) `thought.deleted` убирает блок конца, второй блок — тот же узел; оба
 *     удалены — сообщение `linksTab.koncyLinkNotFoundPossibleThought`, тоста
 *     нет, редактор связи не закрывается;
 *  3) чужая сеть, чужой id, `link.*` и `comment.*` не перечитывают концы;
 *  4) волна из трёх событий схлопывается в ОДНО перечитывание (окно 250/1000
 *     мс); поколение `reloadSeq` отбрасывает поздний ответ;
 *  5) ошибка фонового перечитывания (ошибка 907a2150) сохраняет прежнее
 *     содержимое без заглушки ошибки и повторяется по dirty (`onShow`) или
 *     `onReconnected`;
 *  6) жёсткий срок волны 1000 мс (`maxWaitTimer`): поток событий чаще 250 мс
 *     дольше 1 с всё равно читает концы на ~1 с, а не после конца потока;
 *  7) скрытая вкладка помечается dirty и не читает в фоне, показ перечитывает
 *     свежее одним чтением; `lifecycle.onDispose` снимает подписку и таймеры,
 *     поздний ответ после dispose DOM не трогает;
 *  8) самопетля `source_id === target_id` обновляет оба блока (сопоставление
 *     по роли, а не только по id).
 *
 * Гейт для мутаций: убрать подписку/фильтр — падают кейсы 1–3; убрать склейку
 * волны — кейс 4; убрать dirty/onShow — кейсы 5 и 7; убрать `reloadSeq` —
 * кейс 4; пересобирать корень/блок при обновлении — кейсы 1–2; сопоставлять
 * концы только по id — кейс 8; снять ветку сохранения содержимого при ошибке
 * фонового чтения — кейс 5; убрать `maxWaitTimer` — кейс 6; сделать
 * `clearPlaceholder` пустышкой — кейс 1; не возвращать фокус на новое
 * облачко — кейс 1.
 */

import assert from 'node:assert/strict';
import { describe, it, mock as testMock } from 'node:test';

import type { AnyRealtimeEvent, Link, ThoughtRef } from '@etn/shared';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NET = 'n1';
const SOURCE = 't-src';
const TARGET = 't-dst';
const LINK_ID = 'l1';

// ---------------------------------------------------------------------------
// DOM-шим (образец — renderer-chrono-tab-realtime.test.ts)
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

/** Типы мысли для резолва визуала облачка (корень + «красный» тип). */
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
  {
    id: 'ty2',
    name: 'Цветной тип',
    is_root: false,
    parent_id: 'ty1',
    icon: null,
    icon_kind: 'emoji',
    icon_color: null,
    fg_color: '#330000',
    bg_color: '#ffeeee',
    font_bold: true,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  },
];

interface EtnMock {
  /** Мысли, которые вернёт `thoughts.resolve` (id → снимок). */
  refs: Map<string, ThoughtRef>;
  resolveCalls: number;
  resolveIds: string[][];
  /** Отложить ближайший resolve: вернуть промис, резолвящийся вручную. */
  deferNextResolve: (() => { promise: Promise<ThoughtRef[]>; release: (refs: ThoughtRef[]) => void }) | null;
  /** Пока не null — `thoughts.resolve` падает этой ошибкой (сбой фонового чтения). */
  resolveError: unknown | null;
}

function installEtn(initialRefs: ThoughtRef[]): EtnMock {
  const mock: EtnMock = {
    refs: new Map(initialRefs.map((r) => [r.id, r])),
    resolveCalls: 0,
    resolveIds: [],
    deferNextResolve: null,
    resolveError: null,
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
      get: async (_n: string, _id: string) => null,
      resolve: async (_n: string, ids: string[]) => {
        mock.resolveCalls += 1;
        mock.resolveIds.push([...ids]);
        if (mock.resolveError !== null) throw mock.resolveError;
        if (mock.deferNextResolve !== null) {
          const deferred = mock.deferNextResolve();
          mock.deferNextResolve = null;
          return deferred.promise;
        }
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

/**
 * Прогон микрозадач и реальных macrotask'ов без `setTimeout`: нужен там, где
 * `setTimeout` подменён `mock.timers` (`setImmediate` подмена не трогает).
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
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
  const refs = options.refs ?? [makeRef(SOURCE, { title: 'Источник' }), makeRef(TARGET, { title: 'Назначение' })];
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
  await waitFor(() => findAllByClass(host, 'link-thoughts-tab').length > 0, 2000, 'вкладка «Мысли» построена');
  const root = findAllByClass(host, 'link-thoughts-tab')[0]!;
  await waitFor(() => endpointBlocks(root).length > 0 || root.textContent !== '', 2000, 'первичное чтение концов');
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
    // События своей сети идут с контекстом сети клиента (как в `realtime.ts`);
    // чужая сеть приходит БЕЗ контекста, чтобы роутер пропустил её к
    // слушателям слоя и вкладка отбросила её сама (фильтр по сети).
    mods.router.routeRealtimeEvent(evt, networkId === NET ? { networkId: NET } : {});
  };
  return { mods, mock, emit, host, root };
}

function setRef(mock: EtnMock, id: string, overrides: Partial<ThoughtRef>): void {
  const base = mock.refs.get(id) ?? makeRef(id);
  mock.refs.set(id, { ...base, ...overrides });
}

// ---------------------------------------------------------------------------
// Кейсы
// ---------------------------------------------------------------------------

describe('вкладка «Мысли» редактора связи: realtime-свежесть (ошибка e77a8aae)', () => {
  it('thought.updated обновляет облачко конца на месте: название, стиль, корзина, активность; синонимы — без DOM', async () => {
    const { mods, mock, emit, root } = await openLinkEditor();
    assert.deepEqual(mock.resolveIds[0], [SOURCE, TARGET], 'resolve одним запросом оба конца');
    const initialBlocks = endpointBlocks(root);
    assert.equal(initialBlocks.length, 2, 'два блока концов');
    const [sourceBlock, targetBlock] = initialBlocks as [ShimElement, ShimElement];
    assert.equal(sourceBlock.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.istochnik'));
    assert.equal(targetBlock.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.naznachenie'));
    const sourceCloud0 = cloudOf(sourceBlock)!;
    const targetCloud0 = cloudOf(targetBlock)!;
    assert.equal(cloudTitle(sourceCloud0), 'Источник');
    assert.equal(cloudTitle(targetCloud0), 'Назначение');
    assert.ok(sourceCloud0.classList.contains('cloud-width-container'), 'ширина облачка по колонке');
    assert.ok(!sourceCloud0.classList.contains('dim'), 'актуальная мысль не бледная');
    assert.ok(sourceCloud0.querySelector('.cloud-trash-badge') === null, 'бейджа корзины нет');
    // Заглушка «Загрузка…» снята после первого чтения (ошибка 907a2150):
    // мутация clearPlaceholder-no-op оставляет её в корне рядом с блоками.
    assert.ok(
      !root.textContent.includes(mods.i18n.t('common.loading')),
      'заглушка «Загрузка…» снята после первичного чтения',
    );
    assert.equal(root.children.length, 2, 'в корне только два блока концов');

    // Фокус на облачке источника до внешней правки (ошибка 907a2150):
    // пересборка облачка обязана вернуть фокус на новое облачко, а не на BODY.
    const doc = (globalThis as any).document as {
      activeElement: unknown;
      activeElementTracking: boolean;
    };
    doc.activeElementTracking = true;
    sourceCloud0.focus();
    assert.ok(doc.activeElement === sourceCloud0, 'фокус на облачке источника до правки');

    // (а) Название источника: облачко пересобирается ВНУТРИ своего блока;
    //     корень, блоки и облачко неизменённого назначения — те же узлы.
    let before = mock.resolveCalls;
    setRef(mock, SOURCE, { title: 'Источник (изменено извне)' });
    emit('thought.updated', {
      id: SOURCE,
      changes: { title: 'Источник (изменено извне)' },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после title');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Источник (изменено извне)',
      2000,
      'новое название источника',
    );
    const blocksAfterTitle = endpointBlocks(root);
    const sourceBlock1 = blocksAfterTitle[0]!;
    const targetBlock1 = blocksAfterTitle[1]!;
    const sourceCloud1 = cloudOf(sourceBlock1)!;
    assert.ok(sourceBlock1 === sourceBlock, 'блок источника — тот же узел');
    assert.ok(targetBlock1 === targetBlock, 'блок назначения — тот же узел');
    assert.ok(cloudOf(targetBlock1) === targetCloud0, 'облачко назначения не пересобрано');
    assert.ok(sourceCloud1 !== sourceCloud0, 'изменённое облачко пересобрано');
    assert.ok(sourceCloud1.parentNode === sourceBlock1, 'новое облачко внутри своего блока');
    assert.equal(sourceBlock1.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.istochnik'));
    assert.equal(sourceCloud1.getAttribute('aria-label'), 'Источник (изменено извне)');
    assert.equal(sourceCloud1.querySelector('.cloud-title')?.title, 'Источник (изменено извне)');
    assert.equal(sourceCloud1.dataset['hpTitle'], 'Источник (изменено извне)');
    assert.equal(sourceCloud1.dataset['hpOwnerId'], SOURCE);
    assert.equal(endpointBlocks(root).length, 2, 'состав блоков не изменился');
    assert.ok(doc.activeElement === sourceCloud1, 'фокус переведён на новое облачко источника');
    assert.ok(doc.activeElement !== sourceCloud0, 'фокус не остался на старом облачке');

    // (б) Тип/визуал назначения: стиль облачка сменился (цветной тип `ty2`
    //     даёт фон и цвет текста), блок назначения — прежний узел, облачко
    //     пересобрано.
    before = mock.resolveCalls;
    setRef(mock, TARGET, { type_id: 'ty2' });
    emit('thought.updated', { id: TARGET, changes: { type_id: 'ty2' }, version: 2 });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после type_id');
    await waitFor(
      () => cloudOf(endpointBlocks(root)[1]!)?.style.background === '#ffeeee',
      2000,
      'стиль назначения сменился (фон типа)',
    );
    const targetBlock2 = endpointBlocks(root)[1]!;
    const targetCloud2 = cloudOf(targetBlock2)!;
    assert.ok(targetBlock2 === targetBlock, 'блок назначения — тот же узел');
    assert.ok(targetCloud2 !== targetCloud0, 'облачко назначения пересобрано');
    assert.ok(targetCloud2.parentNode === targetBlock2, 'облачко назначения внутри своего блока');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === sourceCloud1, 'облачко источника не тронуто');
    assert.ok(doc.activeElement === sourceCloud1, 'пересборка чужого облачка не забирает фокус');

    // Собственный визуал мысли (начертание): смена `font_bold` тоже меняет
    // стиль облачка на месте.
    before = mock.resolveCalls;
    setRef(mock, TARGET, { font_bold: true });
    emit('thought.updated', { id: TARGET, changes: { font_bold: true }, version: 3 });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после font_bold');
    await waitFor(
      () => cloudOf(endpointBlocks(root)[1]!)?.classList.contains('font-bold') === true,
      2000,
      'начертание назначения сменилось',
    );
    assert.ok(endpointBlocks(root)[1] === targetBlock, 'блок назначения — тот же узел');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === sourceCloud1, 'облачко источника не тронуто');

    // (в) Корзина: `marked_for_deletion: true` → `dim` + бейдж корзины,
    //     `false` → бейдж снят; блок при этом тот же узел.
    before = mock.resolveCalls;
    setRef(mock, SOURCE, { marked_for_deletion: true });
    emit('thought.updated', {
      id: SOURCE,
      changes: { marked_for_deletion: true },
      version: 3,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после корзины');
    await waitFor(
      () => cloudOf(endpointBlocks(root)[0]!)?.classList.contains('dim') === true,
      2000,
      'источник помечен в корзину',
    );
    const sourceBlock3 = endpointBlocks(root)[0]!;
    const sourceCloud3 = cloudOf(sourceBlock3)!;
    assert.ok(sourceBlock3 === sourceBlock, 'блок источника — тот же узел');
    assert.ok(sourceCloud3.querySelector('.cloud-trash-badge') !== null, 'бейдж корзины появился');
    assert.ok(!cloudOf(endpointBlocks(root)[1]!)?.classList.contains('dim'), 'назначение не бледное');
    assert.ok(doc.activeElement === sourceCloud3, 'фокус переведён на новое облачко источника после корзины');

    before = mock.resolveCalls;
    setRef(mock, SOURCE, { marked_for_deletion: false });
    emit('thought.updated', {
      id: SOURCE,
      changes: { marked_for_deletion: false },
      version: 4,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после снятия корзины');
    await waitFor(
      () => cloudOf(endpointBlocks(root)[0]!)?.classList.contains('dim') === false,
      2000,
      'бейдж корзины снят',
    );
    const sourceCloud4 = cloudOf(endpointBlocks(root)[0]!)!;
    assert.ok(sourceCloud4.querySelector('.cloud-trash-badge') === null, 'бейдж корзины снят');
    assert.ok(endpointBlocks(root)[0] === sourceBlock, 'блок источника — тот же узел');

    // (г) Неактуальность: `active: false` → `dim` без бейджа корзины.
    before = mock.resolveCalls;
    setRef(mock, TARGET, { active: false });
    emit('thought.updated', { id: TARGET, changes: { active: false }, version: 3 });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после active');
    await waitFor(
      () => cloudOf(endpointBlocks(root)[1]!)?.classList.contains('dim') === true,
      2000,
      'назначение стало бледным',
    );
    const targetCloud5 = cloudOf(endpointBlocks(root)[1]!)!;
    assert.ok(
      targetCloud5.querySelector('.cloud-trash-badge') === null,
      'бледность без бейджа корзины',
    );

    // (д) Синонимы: перечитывание есть, видимого изменения DOM нет — те же
    //     узлы облачков и блоков.
    const snapshotClouds = endpointBlocks(root).map((block) => cloudOf(block));
    before = mock.resolveCalls;
    emit('thought.updated', {
      id: SOURCE,
      changes: { synonyms: ['Новый синоним'] },
      version: 5,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после синонимов');
    await sleep(60);
    const afterSynonyms = endpointBlocks(root);
    assert.equal(afterSynonyms.length, 2, 'состав блоков прежний');
    assert.ok(afterSynonyms[0] === sourceBlock, 'блок источника тот же');
    assert.ok(afterSynonyms[1] === targetBlock, 'блок назначения тот же');
    assert.ok(cloudOf(afterSynonyms[0]!) === snapshotClouds[0], 'облачко источника не пересобрано');
    assert.ok(cloudOf(afterSynonyms[1]!) === snapshotClouds[1], 'облачко назначения не пересобрано');
    assert.equal(cloudTitle(cloudOf(afterSynonyms[0]!)), 'Источник (изменено извне)');
  });

  it('thought.deleted убирает блок конца на месте; оба удалены — сообщение без тоста', async () => {
    const { mods, mock, emit, host, root } = await openLinkEditor();
    const [sourceBlock, targetBlock] = endpointBlocks(root) as [ShimElement, ShimElement];
    const targetCloud = cloudOf(targetBlock)!;
    const body = (globalThis as any).document.body as ShimElement;

    // (а) Удалён источник: его блок исчезает, блок назначения — тот же узел.
    let before = mock.resolveCalls;
    mock.refs.delete(SOURCE);
    emit('thought.deleted', { id: SOURCE });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после deleted');
    await waitFor(() => endpointBlocks(root).length === 1, 2000, 'блок источника исчез');
    const remaining = endpointBlocks(root)[0]!;
    assert.ok(remaining === targetBlock, 'блок назначения — тот же узел');
    assert.ok(cloudOf(remaining) === targetCloud, 'облачко назначения не пересобрано');
    assert.ok(sourceBlock.parentNode === null, 'удалённый блок отсоединён от корня');
    assert.ok(root.isConnected, 'корень вкладки на месте');
    const target = mods.store.state.editorTarget as { kind: string; id: string } | null;
    assert.equal(target?.kind, 'link', 'редактор связи не закрыт');
    assert.equal(target?.id, LINK_ID, 'цель редактора — та же связь');
    assert.deepEqual(
      findAllByClass(body, 'notice-text').map((node) => node.textContent),
      [],
      'тостов нет',
    );

    // (б) Удалён и второй конец: сообщение «концы не найдены», блоков нет.
    before = mock.resolveCalls;
    mock.refs.delete(TARGET);
    emit('thought.deleted', { id: TARGET });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после второго deleted');
    await waitFor(
      () => root.textContent.includes(mods.i18n.t('linksTab.koncyLinkNotFoundPossibleThought')),
      2000,
      'сообщение о ненайденных концах',
    );
    assert.equal(endpointBlocks(root).length, 0, 'блоков концов нет');
    const afterTarget = mods.store.state.editorTarget as { kind: string; id: string } | null;
    assert.equal(afterTarget?.kind, 'link', 'редактор связи не закрыт и после второго удаления');
    assert.ok(findAllByClass(host, 'link-thoughts-tab').length === 1, 'вкладка на месте');
    assert.deepEqual(
      findAllByClass(body, 'notice-text').map((node) => node.textContent),
      [],
      'тостов нет',
    );
  });

  it('фильтр событий: чужая сеть, чужой id, link.* и comment.* не перечитывают концы', async () => {
    const { mock, emit } = await openLinkEditor();
    const baseline = mock.resolveCalls;

    // Чужая сеть: событие приходит роутеру без контекста сети клиента.
    emit(
      'thought.updated',
      { id: SOURCE, changes: { title: 'Чужая сеть' }, version: 2 },
      'other-network',
    );
    await sleep(350);
    assert.equal(mock.resolveCalls, baseline, 'событие чужой сети не перечитало концы');

    // Чужой id мысли (не конец связи).
    emit('thought.updated', { id: 't-other', changes: { title: 'Чужая' }, version: 2 });
    await sleep(350);
    assert.equal(mock.resolveCalls, baseline, 'событие чужой мысли не перечитало концы');

    // Комментарии и рёбра вкладка «Мысли» не слушает (даже когда роутер гасит
    // окрестность показанного конца ребра).
    emit('comment.created', {
      comment: { id: 'c1', owner_type: 'thought', owner_id: SOURCE, kind: 'permanent' },
    });
    emit('comment.updated', {
      id: 'c1',
      owner_type: 'thought',
      owner_id: SOURCE,
      kind: 'permanent',
      changes: { body_md: 'a' },
      version: 2,
    });
    emit('comment.deleted', { id: 'c1', owner_type: 'thought', owner_id: SOURCE });
    emit('link.created', {
      link: {
        id: 'l-foreign',
        type_id: null,
        source_id: SOURCE,
        target_id: 't-other',
        active: true,
        version: 1,
      },
    });
    emit('link.updated', { id: LINK_ID, changes: { active: false }, version: 2 });
    emit('link.deleted', { id: 'l-foreign' });
    await sleep(400);
    assert.equal(mock.resolveCalls, baseline, 'link.* и comment.* не перечитали концы');
  });

  it('волна из трёх событий — одно перечитывание; поколение отбрасывает поздний ответ', async () => {
    const { mock, emit, root } = await openLinkEditor();
    const baseline = mock.resolveCalls;

    setRef(mock, SOURCE, { title: 'Волна-источник' });
    setRef(mock, TARGET, { title: 'Волна-назначение', marked_for_deletion: true });
    emit('thought.updated', { id: SOURCE, changes: { title: 'Волна-источник' }, version: 2 });
    emit('thought.updated', { id: TARGET, changes: { title: 'Волна-назначение' }, version: 2 });
    emit('thought.updated', {
      id: TARGET,
      changes: { marked_for_deletion: true },
      version: 3,
    });
    await waitFor(() => mock.resolveCalls > baseline, 2500, 'волна перечитала концы');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Волна-источник',
      2000,
      'волна применилась к источнику',
    );
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Волна-назначение',
      2000,
      'волна применилась к назначению',
    );
    await sleep(400);
    assert.equal(mock.resolveCalls - baseline, 1, 'волна из трёх событий — ровно одно чтение');

    // Поколение `reloadSeq`: медленный ответ первого чтения не затирает
    // свежий результат второго.
    let releaseFirst: ((refs: ThoughtRef[]) => void) | null = null;
    mock.deferNextResolve = () => {
      let release!: (refs: ThoughtRef[]) => void;
      const promise = new Promise<ThoughtRef[]>((resolve) => {
        release = resolve;
      });
      releaseFirst = release;
      return { promise, release };
    };
    setRef(mock, SOURCE, { title: 'Поздний ответ' });
    emit('thought.updated', { id: SOURCE, changes: { title: 'Поздний ответ' }, version: 4 });
    await waitFor(() => releaseFirst !== null, 2500, 'первое чтение в полёте');
    const callAtFirstPending = mock.resolveCalls;

    setRef(mock, SOURCE, { title: 'Свежий ответ' });
    emit('thought.updated', { id: SOURCE, changes: { title: 'Свежий ответ' }, version: 5 });
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Свежий ответ',
      2500,
      'второе чтение применено',
    );
    assert.ok(mock.resolveCalls > callAtFirstPending, 'второе чтение ушло после первого');

    releaseFirst!([makeRef(SOURCE, { title: 'Поздний ответ' }), makeRef(TARGET, { title: 'Волна-назначение', marked_for_deletion: true })]);
    await sleep(80);
    assert.equal(
      cloudTitle(cloudOf(endpointBlocks(root)[0]!)),
      'Свежий ответ',
      'поздний ответ старого поколения не затёр свежий',
    );
  });

  it('ошибка фонового перечитывания сохраняет содержимое; повтор — по показу и по возврату связи', async () => {
    const { mods, mock, emit, root } = await openLinkEditor();
    const pane = root.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');
    const [sourceBlock0, targetBlock0] = endpointBlocks(root) as [ShimElement, ShimElement];
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;
    const text0 = root.textContent;

    // (а) Несетевая ошибка фонового чтения: на экране остаётся прежнее
    //     содержимое, ни заглушки, ни текста ошибки нет; вкладка помечена
    //     dirty и повторяет чтение при показе.
    mock.resolveError = Object.assign(new Error('Внутренняя ошибка'), { code: 'INTERNAL' });
    let before = mock.resolveCalls;
    setRef(mock, SOURCE, { title: 'Источник после ошибки' });
    emit('thought.updated', {
      id: SOURCE,
      changes: { title: 'Источник после ошибки' },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2500, 'фоновое чтение с ошибкой ушло');
    await flush(60);
    const blocksErr = endpointBlocks(root);
    assert.equal(blocksErr.length, 2, 'оба блока на месте после ошибки фонового чтения');
    assert.ok(
      blocksErr[0] === sourceBlock0 && blocksErr[1] === targetBlock0,
      'блоки — те же узлы после ошибки',
    );
    assert.ok(
      cloudOf(blocksErr[0]!) === sourceCloud0 && cloudOf(blocksErr[1]!) === targetCloud0,
      'облачка не пересобраны после ошибки',
    );
    assert.equal(cloudTitle(sourceCloud0), 'Источник', 'прежнее название сохранено');
    assert.equal(root.textContent, text0, 'содержимое не изменилось, заглушки ошибки нет');
    assert.ok(
      !root.textContent.includes(mods.i18n.t('common.loading')),
      'заглушки «Загрузка…» после ошибки нет',
    );

    // Скрытие и показ вкладки: dirty (не снят ошибкой) даёт повторное чтение.
    // Панель вкладки отсоединяется синхронно с переключением (в браузере это
    // так и есть; шим не распространяет отсоединение на потомков — эмулируем).
    mods.editor.editorInternals.activateTab('metadata');
    pane.isConnected = false;
    await flush();
    mock.resolveError = null;
    pane.isConnected = true;
    mods.editor.editorInternals.activateTab('links');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Источник после ошибки',
      2000,
      'показ вкладки повторил чтение после ошибки',
    );
    assert.ok(endpointBlocks(root)[0] === sourceBlock0, 'блок источника — тот же узел');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) !== sourceCloud0, 'облачко пересобрано повтором');
    const text1 = root.textContent;

    // (б) Обрыв связи при фоновом чтении: содержимое сохраняется, повтор —
    //     по `onReconnected`, а не по таймеру.
    mock.resolveError = Object.assign(new Error('Not connected'), {
      details: { kind: 'connection-lost' },
    });
    before = mock.resolveCalls;
    setRef(mock, TARGET, { title: 'Назначение после обрыва' });
    emit('thought.updated', {
      id: TARGET,
      changes: { title: 'Назначение после обрыва' },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2500, 'фоновое чтение при обрыве ушло');
    await flush(60);
    assert.ok(
      cloudOf(endpointBlocks(root)[1]!) === targetCloud0,
      'облачко назначения не пересобрано при обрыве',
    );
    assert.equal(cloudTitle(targetCloud0), 'Назначение', 'прежнее название назначения');
    assert.equal(root.textContent, text1, 'содержимое сохранено и при обрыве');

    // Переподключение: статус сети снова connected → `onReconnected` повторяет.
    mock.resolveError = null;
    mods.store.update({ rtStatusByNetwork: { [NET]: 'reconnecting' } } as any);
    await flush(60);
    assert.equal(mock.resolveCalls, before + 1, 'при переподключении чтение ещё не ушло');
    mods.store.update({ rtStatusByNetwork: { [NET]: 'connected' } } as any);
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Назначение после обрыва',
      2000,
      'переподключение повторило чтение',
    );
    assert.ok(endpointBlocks(root)[1] === targetBlock0, 'блок назначения — тот же узел');
  });

  it('жёсткий срок волны 1000 мс: поток событий чаще 250 мс всё равно читает на ~1 с', async () => {
    const { mock, emit, root } = await openLinkEditor();
    const baseline = mock.resolveCalls;
    setRef(mock, SOURCE, { title: 'Поток' });
    // Время волны — управляемое (`mock.timers`, как в entity-picker): интервал
    // событий и жёсткий срок проверяются по виртуальным часам и не зависят от
    // того, насколько цикл событий отстал под параллельной нагрузкой.
    testMock.timers.enable({ apis: ['setTimeout'] });
    try {
      emit('thought.updated', { id: SOURCE, changes: { title: 'Поток' }, version: 2 });
      // События идут каждые 60 мс (< окна 250 мс): окно волны каждый раз
      // продлевается, и закрыть волну может только жёсткий срок 1000 мс от
      // первого события, а не конец потока.
      for (let t = 60; t <= 960; t += 60) {
        testMock.timers.tick(60);
        emit('thought.updated', { id: SOURCE, changes: { title: 'Поток' }, version: 2 });
      }
      testMock.timers.tick(39);
      assert.equal(mock.resolveCalls, baseline, 'чтение не раньше жёсткого срока (999 мс)');
      testMock.timers.tick(1);
      assert.ok(mock.resolveCalls > baseline, 'жёсткий срок 1000 мс закрыл волну');
      await settle();
      assert.equal(
        cloudTitle(cloudOf(endpointBlocks(root)[0]!)),
        'Поток',
        'чтение потока применено',
      );
      const readAt = mock.resolveCalls;
      testMock.timers.tick(400);
      assert.equal(mock.resolveCalls, readAt, 'поток — одно чтение');
    } finally {
      testMock.timers.reset();
    }
  });

  it('скрытая вкладка не читает; показ перечитывает; onDispose снимает подписку и не даёт позднему ответу тронуть DOM', async () => {
    const { mods, mock, emit, host, root } = await openLinkEditor();
    const pane = root.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');

    // Событие на показанной вкладке завело окно волны, но вкладку скрыли до
    // его закрытия: таймер срабатывает у скрытой вкладки — чтения нет, dirty.
    const waveBaseline = mock.resolveCalls;
    setRef(mock, SOURCE, { title: 'Скрыто в окне волны' });
    emit('thought.updated', { id: SOURCE, changes: { title: 'Скрыто в окне волны' }, version: 2 });
    mods.editor.editorInternals.activateTab('metadata');
    // Отсоединение панели — синхронно с переключением вкладки (браузерная
    // правда; шим не распространяет его на потомков): иначе задержка цикла
    // событий под нагрузкой успевала бы закрыть окно волны у «показанной»
    // вкладки и дать лишнее чтение до `pane.isConnected = false`.
    pane.isConnected = false;
    await flush();
    await sleep(400);
    assert.equal(mock.resolveCalls, waveBaseline, 'окно волны у скрытой вкладки не читает');
    assert.equal(cloudTitle(cloudOf(endpointBlocks(root)[0]!)), 'Источник', 'облачко не перерисовано');
    pane.isConnected = true;
    mods.editor.editorInternals.activateTab('links');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Скрыто в окне волны',
      2000,
      'показ перечитал dirty после скрытого окна волны',
    );
    await sleep(400);
    assert.equal(mock.resolveCalls - waveBaseline, 1, 'показ после скрытого окна волны — одно чтение');

    // Уходим на «Метаданные»: панель отсоединена от хоста вкладок. Шим не
    // распространяет отсоединение на потомков — эмулируем браузерную правду.
    const cloud0 = cloudOf(endpointBlocks(root)[0]!)!;
    mods.editor.editorInternals.activateTab('metadata');
    pane.isConnected = false;
    await flush();
    const baseline = mock.resolveCalls;

    setRef(mock, SOURCE, { title: 'Скрытая правка' });
    emit('thought.updated', { id: SOURCE, changes: { title: 'Скрытая правка' }, version: 2 });
    await sleep(400);
    assert.equal(mock.resolveCalls, baseline, 'скрытая вкладка не читает в фоне');
    assert.equal(cloudTitle(cloud0), 'Скрыто в окне волны', 'скрытая вкладка не перерисована');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === cloud0, 'узел облачка тот же');

    // Возврат на вкладку: `onShow` перечитывает помеченную грязной сразу.
    pane.isConnected = true;
    mods.editor.editorInternals.activateTab('links');
    assert.ok(mock.resolveCalls > baseline, 'показ вкладки запустил перечитывание сразу');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[0]!)) === 'Скрытая правка',
      2000,
      'свежее название после показа',
    );
    await sleep(400);
    assert.equal(mock.resolveCalls - baseline, 1, 'показ вкладки — одно чтение');

    // Поздний ответ после dispose: чтение начато, панель снята, ответ приходит.
    let release: ((refs: ThoughtRef[]) => void) | null = null;
    mock.deferNextResolve = () => {
      let resolveFn!: (refs: ThoughtRef[]) => void;
      const promise = new Promise<ThoughtRef[]>((resolve) => {
        resolveFn = resolve;
      });
      release = resolveFn;
      return { promise, release: resolveFn };
    };
    const beforeDeferred = mock.resolveCalls;
    setRef(mock, SOURCE, { title: 'После закрытия' });
    emit('thought.updated', { id: SOURCE, changes: { title: 'После закрытия' }, version: 3 });
    await waitFor(() => release !== null, 2500, 'чтение перед dispose в полёте');
    assert.ok(mock.resolveCalls > beforeDeferred, 'чтение ушло до dispose');
    const cloudBeforeDispose = cloudOf(endpointBlocks(root)[0]!)!;

    mods.store.update({ focus: null, editorTarget: null } as any);
    await flush();
    assert.equal(mods.store.state.editorTarget, null, 'цель редактора снята — панель disposed');

    release!([makeRef(SOURCE, { title: 'После закрытия' }), makeRef(TARGET, { title: 'Назначение' })]);
    await flush();
    assert.equal(cloudTitle(cloudBeforeDispose), 'Скрытая правка', 'поздний ответ не тронул DOM');
    assert.ok(cloudOf(endpointBlocks(root)[0]!) === cloudBeforeDispose, 'узел облачка не заменён');

    // Подписка снята: события после dispose чтений не дают.
    const afterDispose = mock.resolveCalls;
    emit('thought.updated', { id: SOURCE, changes: { title: 'Ещё позже' }, version: 4 });
    await sleep(400);
    assert.equal(mock.resolveCalls, afterDispose, 'после dispose события не читают концы');
    assert.ok(findAllByClass(host, 'link-thoughts-tab').length === 0, 'вкладка снята с хоста');
  });

  it('самопетля source_id === target_id обновляет оба блока по ролям', async () => {
    const SELF = 't-self';
    const { mods, mock, emit, root } = await openLinkEditor({
      link: makeLink({ id: 'l-self', source_id: SELF, target_id: SELF }),
      refs: [makeRef(SELF, { title: 'Самопетля' })],
    });
    const blocks0 = endpointBlocks(root);
    assert.equal(blocks0.length, 2, 'у самопетли два блока — источник и назначение');
    const [sourceBlock0, targetBlock0] = blocks0 as [ShimElement, ShimElement];
    assert.equal(sourceBlock0.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.istochnik'));
    assert.equal(targetBlock0.querySelector('.link-endpoint-label')?.textContent, mods.i18n.t('linksTab.naznachenie'));
    const sourceCloud0 = cloudOf(sourceBlock0)!;
    const targetCloud0 = cloudOf(targetBlock0)!;
    assert.ok(sourceCloud0 !== targetCloud0, 'два отдельных облачка');
    assert.equal(cloudTitle(sourceCloud0), 'Самопетля');
    assert.equal(cloudTitle(targetCloud0), 'Самопетля');

    let before = mock.resolveCalls;
    setRef(mock, SELF, { title: 'Самопетля (обновлено)', marked_for_deletion: true });
    emit('thought.updated', {
      id: SELF,
      changes: { title: 'Самопетля (обновлено)', marked_for_deletion: true },
      version: 2,
    });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание самопетли');
    await waitFor(
      () => cloudTitle(cloudOf(endpointBlocks(root)[1]!)) === 'Самопетля (обновлено)',
      2000,
      'оба блока самопетли обновлены',
    );
    const blocks1 = endpointBlocks(root);
    assert.ok(blocks1[0] === sourceBlock0, 'блок источника — тот же узел');
    assert.ok(blocks1[1] === targetBlock0, 'блок назначения — тот же узел');
    const sourceCloud1 = cloudOf(blocks1[0]!)!;
    const targetCloud1 = cloudOf(blocks1[1]!)!;
    assert.equal(cloudTitle(sourceCloud1), 'Самопетля (обновлено)');
    assert.equal(cloudTitle(targetCloud1), 'Самопетля (обновлено)');
    assert.ok(sourceCloud1 !== sourceCloud0 && targetCloud1 !== targetCloud0, 'оба облачка пересобраны');
    assert.ok(sourceCloud1.classList.contains('dim') && sourceCloud1.querySelector('.cloud-trash-badge') !== null);
    assert.ok(targetCloud1.classList.contains('dim') && targetCloud1.querySelector('.cloud-trash-badge') !== null);

    // Удаление единственной мысли самопетли убирает оба блока и даёт сообщение.
    before = mock.resolveCalls;
    mock.refs.delete(SELF);
    emit('thought.deleted', { id: SELF });
    await waitFor(() => mock.resolveCalls > before, 2000, 'перечитывание после deleted');
    await waitFor(
      () => root.textContent.includes(mods.i18n.t('linksTab.koncyLinkNotFoundPossibleThought')),
      2000,
      'сообщение самопетли',
    );
    assert.equal(endpointBlocks(root).length, 0, 'оба блока самопетли сняты');
  });
});
