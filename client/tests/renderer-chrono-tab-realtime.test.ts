/**
 * Realtime-свежесть вкладки «Дневник» редактора (ошибка `219e1301`;
 * 08-ui-spec.md §6.6, ревизия 0.17.3 «Вкладка „Дневник“ редактора: реальное
 * время»).
 *
 * Симптом: вкладка не подписана на realtime — внешние изменения записей и
 * целей (другой клиент, REST, MCP) не обновляли список, счётчик, нижний
 * редактор и право правки до переоткрытия вкладки. Проверяется реальный путь
 * `mountEditor` → вкладка «Дневник» → `routeRealtimeEvent` (событие сети
 * клиента проходит роутер слоя и доходит до `onRoutedRealtimeEvent`):
 *  1) `comment.created` хроно-записи, где открытая мысль — вторичная цель,
 *     появляется строкой и увеличивает счётчик; `comment.updated` обновляет
 *     строку и открытый просмотр НА МЕСТЕ (узлы вкладки, таблицы и нижнего
 *     редактора те же); `comment.deleted` убирает строку (в т.ч. вторичной
 *     цели);
 *  2) события чужой сети, постоянных комментариев и чужих записей вкладку не
 *     трогают; релевантная волна из трёх событий схлопывается в ОДИН
 *     пересчёт списка (окно 250/1000 мс);
 *  3) скрытая вкладка помечается грязной и не читает в фоне, показ перечитывает
 *     свежее; `lifecycle.onDispose` снимает подписку (события после закрытия
 *     чтений не дают);
 *  4) активная правка внешним обновлением не перезаписывается — черновик,
 *     заголовок, период, каретка и фокус сохранены, список обновлён, сохранение
 *     идёт по свежей версии;
 *  5) свежие цели: `canEditRecord` считает по обновлённому набору `targets`
 *     (чужой захват новой цели блокирует вход в правку); отвязка выбранной
 *     записи уводит нижнюю область в пустое состояние и показывает тост;
 *  6) внешнее удаление выбранной вне правки — пустое состояние, счётчик −1,
 *     тост, черновик не уходит; удаление в правке редактор не закрывает
 *     (ошибка сохранения — существующим сообщением);
 *  7) свои сохранения (`startNew`/`saveBoth`/`saveDates`/`removeComment`)
 *     дают одно обновление: собственное эхо `comment.*` (сервер публикует его
 *     ДО ответа) гасится по id/версии; чекбокс задачи в просмотре идёт своим
 *     путём (`beginTaskSave`/`onTaskSaved`);
 *  8) запись тела из меню ПРОСМОТРА (`saveBodyMd` → `saveRecordBody`): одно
 *     перечитывание списка, собственное эхо `comment.updated` погашено,
 *     заголовок и даты не тронуты;
 *  9) смена мысли A → B → A: подписка прежней мысли снята, поздний ответ
 *     прежней мысли не применяется; поколение чтения отбрасывает устаревший
 *     ответ; новая строка не перехватывает выбор, однократный авто-выбор
 *     пустой вкладки сохранён.
 *
 * Гейт для мутаций: убрать подписку/фильтр — падают кейсы 1–2; убрать склейку
 * волны — кейс 2; убрать dirty/onShow — кейс 3; убрать `applyExternal` или
 * ранний выход в правке — кейс 4; не обновлять `existing.targets` — кейс 5;
 * не очищать редактор/не уведомлять об исчезновении — кейсы 5–6; убрать
 * гашение эха — кейс 7; убрать перечитывание в `saveRecordBody` — кейс 8;
 * убрать `reloadSeq`/отписку — кейс 9.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';
import type { AnyRealtimeEvent, Comment, FocusResponse, Thought } from '@etn/shared';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NET = 'n1';
const OWNER = 't1';
const SECOND = 't2';
const HOME = 'home-thought';
const EXTRA = 't-extra';

// ---------------------------------------------------------------------------
// DOM-шим (образец — chrono-tab-esc-cancel.test.ts)
// ---------------------------------------------------------------------------

/**
 * Элемент шима, годный для вендорской сетки: фасад списков (`lib/ui/table.ts`)
 * работает через адаптер, который ждёт у `<vaadin-grid>` методы Grid. Строки
 * (`items`) и текущая строка (`activeItem`) остаются читаемыми полями, а
 * `getEventContext` понимает тестовый `gridIndex` — так тест кликает по строке
 * и открывает контекстное меню «как вендор».
 */
function vendorElement(tag: string): ShimElement {
  const node = new ShimElement(tag) as ShimElement & Record<string, unknown>;
  if (tag === 'vaadin-grid') {
    node['items'] = [];
    node['activeItem'] = null;
    node['selectedItems'] = [];
    node['shadowRoot'] = null;
    node['clearCache'] = () => undefined;
    node['generateCellPartNames'] = () => undefined;
    node['scrollToIndex'] = () => undefined;
    node['getEventContext'] = (event: any) =>
      typeof event?.gridIndex === 'number' ? { index: event.gridIndex } : null;
  }
  return node;
}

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
  // Кадры в шиме не исполняются (как в chrono-tab-esc-cancel): синхронный
  // requestAnimationFrame запускал измерение CodeMirror до готовности DOM.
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
    createElement: (tag: string) => vendorElement(tag),
    createElementNS: (_ns: string, tag: string) => vendorElement(tag),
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

function makeThought(id: string, title: string, version = 1): Thought {
  return {
    id,
    title,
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
    version,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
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

function makeComment(input: {
  id: string;
  ownerId?: string;
  targets?: string[];
  title?: string | null;
  body?: string;
  validFrom?: string;
  validTo?: string;
  useTime?: boolean;
  version?: number;
  kind?: Comment['kind'];
  updatedBy?: string;
}): Comment {
  const ownerId = input.ownerId ?? OWNER;
  const targetIds = input.targets ?? [ownerId];
  const from = input.validFrom ?? '2026-01-01T00:00:00.000Z';
  const body = input.body ?? `Тело записи «${input.title ?? input.id}»`;
  return {
    id: input.id,
    owner_type: 'thought',
    owner_id: ownerId,
    targets: targetIds.map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
    kind: input.kind ?? 'chronological',
    title: input.title === undefined ? input.id : input.title,
    body_md: body,
    body_html: `<p>${body}</p>`,
    valid_from: from,
    valid_to: input.validTo ?? from,
    use_time: input.useTime === true,
    version: input.version ?? 1,
    created_at: from,
    updated_at: from,
    created_by: 'u1',
    updated_by: input.updatedBy ?? 'u1',
  };
}

function cloneComment(c: Comment): Comment {
  return { ...c, targets: c.targets.map((t) => ({ ...t })) };
}

function visibleComments(
  comments: readonly Comment[],
  ownerType: string,
  ownerId: string,
): Comment[] {
  return comments
    .filter(
      (c) =>
        (c.owner_type === ownerType && c.owner_id === ownerId) ||
        c.targets.some((t) => t.owner_type === ownerType && t.owner_id === ownerId),
    )
    .map(cloneComment);
}

interface EtnMock {
  comments: Comment[];
  thoughts: Record<string, Thought>;
  listCalls: number;
  getCalls: number;
  createCalls: Array<{ ownerType: string; ownerId: string; input: any }>;
  updateCalls: Array<{ id: string; fields: Record<string, unknown>; version: number | undefined }>;
  removeCalls: Array<{ id: string; version: number | undefined }>;
  setStateCalls: Array<{ networkId: string; key: string; value: unknown }>;
  /** Хук «сервер опубликовал событие ДО ответа» (B1 broadcast-to-all). */
  onCreate: ((created: Comment) => void) | null;
  onUpdate: ((updated: Comment, fields: Record<string, unknown>) => void) | null;
  onRemove: ((removed: Comment) => void) | null;
  /** Отложить вызов `comments.list` для владельца (гонки поздних ответов). */
  deferList: ((ownerId: string) => Promise<Comment[]> | null) | null;
  nextId: number;
}

function installEtn(initial: Comment[], thoughts: Record<string, Thought> = {}): EtnMock {
  const mock: EtnMock = {
    comments: initial.map(cloneComment),
    thoughts,
    listCalls: 0,
    getCalls: 0,
    createCalls: [],
    updateCalls: [],
    removeCalls: [],
    setStateCalls: [],
    onCreate: null,
    onUpdate: null,
    onRemove: null,
    deferList: null,
    nextId: 100,
  };
  const api: any = {
    ui: {
      getState: async (_networkId: string, key: string) =>
        key === 'editor_active_tab' ? 'main' : null,
      setState: async (networkId: string, key: string, value: unknown) => {
        mock.setStateCalls.push({ networkId, key, value });
      },
      draftSave: async () => ({ id: 'draft-1' }),
      draftList: async () => [],
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: {
      list: async (_networkId: string, ownerType: string, ownerId: string) => {
        mock.listCalls += 1;
        const deferred = mock.deferList?.(ownerId) ?? null;
        if (deferred !== null) return deferred;
        return visibleComments(mock.comments, ownerType, ownerId);
      },
      get: async (_networkId: string, id: string) => {
        mock.getCalls += 1;
        const found = mock.comments.find((c) => c.id === id);
        if (found === undefined) throw new Error('объект не найден — возможно, его удалили');
        return cloneComment(found);
      },
      create: async (
        _networkId: string,
        ownerType: Comment['owner_type'],
        ownerId: string,
        input: any,
      ) => {
        mock.createCalls.push({ ownerType, ownerId, input });
        const from = input?.valid_from ?? new Date().toISOString();
        const created: Comment = {
          id: `new-${mock.nextId++}`,
          owner_type: ownerType,
          owner_id: ownerId,
          targets: [{ owner_type: ownerType, owner_id: ownerId }],
          kind: input?.kind ?? 'chronological',
          title: input?.title ?? null,
          body_md: input?.body_md ?? '',
          body_html: `<p>${input?.body_md ?? ''}</p>`,
          valid_from: from,
          valid_to: input?.valid_to ?? from,
          use_time: input?.use_time === true,
          version: 1,
          created_at: from,
          updated_at: from,
          created_by: 'u1',
          updated_by: 'u1',
        };
        mock.comments.push(created);
        mock.onCreate?.(cloneComment(created));
        return cloneComment(created);
      },
      createMulti: async (_networkId: string, targets: any[], input: any) => {
        const created = makeComment({
          id: `new-${mock.nextId++}`,
          ownerId: targets[0]?.owner_id ?? OWNER,
          targets: targets.map((t: any) => t.owner_id),
          title: input?.title ?? null,
          body: input?.body_md ?? '',
          kind: input?.kind ?? 'chronological',
        });
        mock.comments.push(created);
        return cloneComment(created);
      },
      update: async (
        _networkId: string,
        id: string,
        fields: Record<string, unknown>,
        version?: number,
      ) => {
        mock.updateCalls.push({ id, fields, version });
        const index = mock.comments.findIndex((c) => c.id === id);
        if (index < 0) throw new Error('объект не найден — возможно, его удалили');
        const base = mock.comments[index]!;
        const body = typeof fields['body_md'] === 'string' ? fields['body_md'] : base.body_md;
        const nextTargets = Array.isArray(fields['targets'])
          ? (fields['targets'] as Comment['targets']).map((t) => ({ ...t }))
          : base.targets;
        const updated: Comment = {
          ...base,
          ...(fields as Partial<Comment>),
          targets: nextTargets,
          body_md: body,
          body_html: `<p>${body}</p>`,
          version: base.version + 1,
          updated_at: new Date().toISOString(),
          updated_by: 'u1',
        };
        mock.comments[index] = updated;
        mock.onUpdate?.(cloneComment(updated), fields);
        return cloneComment(updated);
      },
      remove: async (_networkId: string, id: string, version?: number) => {
        mock.removeCalls.push({ id, version });
        const index = mock.comments.findIndex((c) => c.id === id);
        if (index < 0) throw new Error('объект не найден — возможно, его удалили');
        const [removed] = mock.comments.splice(index, 1);
        mock.onRemove?.(cloneComment(removed!));
        return undefined;
      },
      addTarget: async (_n: string, id: string, ownerType: string, ownerId: string) => {
        const index = mock.comments.findIndex((c) => c.id === id);
        if (index < 0) throw new Error('объект не найден — возможно, его удалили');
        const base = mock.comments[index]!;
        const updated = {
          ...base,
          targets: [...base.targets, { owner_type: ownerType as any, owner_id: ownerId }],
          version: base.version + 1,
        };
        mock.comments[index] = updated;
        return cloneComment(updated);
      },
      removeTarget: async (_n: string, id: string, ownerType: string, ownerId: string) => {
        const index = mock.comments.findIndex((c) => c.id === id);
        if (index < 0) throw new Error('объект не найден — возможно, его удалили');
        const base = mock.comments[index]!;
        const updated = {
          ...base,
          targets: base.targets.filter(
            (t) => !(t.owner_type === ownerType && t.owner_id === ownerId),
          ),
          version: base.version + 1,
        };
        mock.comments[index] = updated;
        return cloneComment(updated);
      },
    },
    attachments: { list: async () => [], uploadFile: async () => null },
    thoughts: {
      get: async (_n: string, id: string) => mock.thoughts[id] ?? makeThought(id, id),
      resolve: async (_n: string, ids: string[]) =>
        ids.map((id) => ({ id, title: id, icon: null, icon_kind: 'emoji' })),
      findDuplicates: async () => [],
      focus: async () => makeFocus(mock.thoughts[OWNER] ?? makeThought(OWNER, 'T1')),
      update: async (_n: string, id: string, patch: any, version: number) =>
        makeThought(id, patch?.title ?? id, version + 1),
    },
    types: {
      listTypeProperties: async () => [],
      list: async () => [],
      listThoughtTypes: async () => [],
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
    links: { get: async () => null, update: async () => undefined },
    linksApi: {},
    publications: { get: async () => null, usage: async () => ({ items: [], total: 0, has_more: false }) },
    history: { rotate: async () => undefined },
    trash: { list: async () => ({ items: [], total: 0 }) },
    networks: { list: async () => [], listMembers: async () => [] },
    admin: { listUsers: async () => [] },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
  return mock;
}

// ---------------------------------------------------------------------------
// Модули и монтирование редактора
// ---------------------------------------------------------------------------

async function flush(ms = 0): Promise<void> {
  if (ms > 0) await sleep(ms);
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond: () => boolean, timeout = 1200, label = 'условие'): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (cond()) return;
    await sleep(10);
  }
  assert.ok(cond(), `не дождались: ${label}`);
}

interface EditorModules {
  editor: typeof import('../src/renderer/editor/editor.js');
  markdownField: typeof import('../src/renderer/editor/markdown-field.js');
  keymap: typeof import('../src/renderer/lib/keymap.js');
  actions: typeof import('../src/renderer/lib/action-registry.js');
  store: (typeof import('../src/renderer/state.js'))['store'];
  router: typeof import('../src/renderer/lib/live/event-router.js');
  queryRegistry: typeof import('../src/renderer/lib/live/query-registry.js');
  locks: typeof import('../src/renderer/lib/lock-cache.js');
  i18n: typeof import('../src/renderer/lib/i18n.js');
  datePeriod: typeof import('../src/renderer/lib/date-period-dialog.js');
}

let modulesCache: EditorModules | null = null;

async function loadModules(): Promise<EditorModules> {
  if (modulesCache !== null) return modulesCache;
  const editor = await import('../src/renderer/editor/editor.js');
  const markdownField = await import('../src/renderer/editor/markdown-field.js');
  const keymap = await import('../src/renderer/lib/keymap.js');
  const actions = await import('../src/renderer/lib/action-registry.js');
  const storeModule = await import('../src/renderer/state.js');
  const router = await import('../src/renderer/lib/live/event-router.js');
  const queryRegistry = await import('../src/renderer/lib/live/query-registry.js');
  const locks = await import('../src/renderer/lib/lock-cache.js');
  const i18n = await import('../src/renderer/lib/i18n.js');
  const datePeriod = await import('../src/renderer/lib/date-period-dialog.js');
  modulesCache = {
    editor,
    markdownField,
    keymap,
    actions,
    store: storeModule.store,
    router,
    queryRegistry,
    locks,
    i18n,
    datePeriod,
  };
  return modulesCache;
}

async function mountThought(thought: Thought): Promise<{
  mods: EditorModules;
  host: ShimElement;
  scrollBox: ShimElement;
}> {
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
    focus: makeFocus(thought),
    editorTarget: null,
    selectedLinkId: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    collapsedGroups: {},
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
  } as any);
  const host = new ShimElement('div');
  mods.editor.mountEditor(host as any);
  await flush();
  const scrollBox = host.children[1] as ShimElement;
  return { mods, host, scrollBox };
}

type GridStub = ShimElement & { items: Comment[]; activeItem: Comment | null };

function gridOf(root: ShimElement): GridStub {
  const grid = root.findAll((el) => el.classList.contains('ui-table-grid'))[0];
  assert.ok(grid !== undefined, 'сетка записей построена');
  return grid as unknown as GridStub;
}

function activeTabBadge(scrollBox: ShimElement): string {
  const tab = scrollBox
    .querySelectorAll('.editor-tab')
    .find((el) => el.classList.contains('active'));
  return tab?.querySelector('.editor-tab-count')?.textContent ?? '';
}

function shownTitle(scrollBox: ShimElement): string {
  return scrollBox.querySelector('.chrono-title-view')?.textContent ?? '';
}

function shownPeriodLabel(scrollBox: ShimElement): string {
  return scrollBox.querySelector('.chrono-date-value')?.textContent ?? '';
}

function recordField(scrollBox: ShimElement): ShimElement {
  const tab = scrollBox.findAll((el) => el.classList.contains('chrono-tab'))[0];
  assert.ok(tab !== undefined, 'панель «Дневника» построена');
  const fields = tab!.findAll((el) => el.classList.contains('md-field'));
  assert.equal(fields.length, 1, 'поле тела записи построено ровно одно');
  return fields[0]!;
}

function viewHtml(field: ShimElement): string {
  return field.querySelector('.md-field-view')?.innerHTML ?? '';
}

function emptyEditorText(root: ShimElement): string {
  const bottom = root.findAll((el) => el.classList.contains('chrono-editor'))[0];
  return bottom?.textContent ?? '';
}

function toastTexts(): string[] {
  const body = (globalThis as any).document.body as ShimElement;
  return body
    .findAll((el) => el.classList.contains('notice-text'))
    .map((el) => el.textContent);
}

function enterEdit(field: ShimElement): EditorView {
  const mods = modulesCache!;
  mods.markdownField.editMarkdownField(field as unknown as HTMLElement);
  const editorDom = field.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

function replaceAll(view: EditorView, text: string): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    userEvent: 'input.paste',
  });
}

function pressKey(key: string, modifiers: { ctrlKey?: boolean } = {}): boolean {
  const mods = modulesCache!;
  const event = {
    key,
    code: key,
    keyCode: key === 'Escape' ? 27 : 13,
    type: 'keydown',
    ctrlKey: modifiers.ctrlKey === true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* всплытие в шиме не моделируется */
    },
  };
  return mods.keymap.dispatchKeyEvent(event as unknown as KeyboardEvent);
}

/** Клик по строке с таблицы (одиночный или двойной через `detail`). */
function clickRow(root: ShimElement, rowId: string, detail = 1): void {
  const grid = gridOf(root);
  const index = grid.items.findIndex((c) => c.id === rowId);
  assert.ok(index >= 0, `строка ${rowId} есть в таблице`);
  grid.dispatchEvent({
    type: 'click',
    detail,
    gridIndex: index,
    clientX: 10,
    clientY: 10,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  });
}

interface Emitter {
  emit: (type: string, data: unknown, networkId?: string) => void;
}

function makeEmitter(mods: EditorModules): Emitter {
  let seq = 0;
  return {
    emit(type: string, data: unknown, networkId = NET): void {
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
    },
  };
}

interface OpenedTab {
  mods: EditorModules;
  mock: EtnMock;
  emit: Emitter['emit'];
  scrollBox: ShimElement;
  root: ShimElement;
  thought: Thought;
}

/** Монтирует редактор мысли и открывает «Дневник» с выбранной записью. */
async function openChrono(
  initial: Comment[],
  openId: string,
  thoughts: Record<string, Thought> = {},
  thought: Thought = makeThought(OWNER, 'Открытая мысль'),
): Promise<OpenedTab> {
  shimDom();
  const mock = installEtn(initial, thoughts);
  const { mods, scrollBox } = await mountThought(thought);
  mods.editor.openRecordInEditor(thought.id, openId);
  await flush();
  const root = scrollBox.findAll((el) => el.classList.contains('chrono-tab'))[0];
  assert.ok(root !== undefined, 'вкладка «Дневник» построена');
  await waitFor(
    () => root.findAll((el) => el.classList.contains('md-field')).length === 1,
    1200,
    'поле записи построено',
  );
  await waitFor(() => activeTabBadge(scrollBox) !== '', 1200, 'счётчик вкладки загружен');
  await sleep(30);
  const emitter = makeEmitter(mods);
  return { mods, mock, emit: emitter.emit, scrollBox, root, thought };
}

const RECORDS: Comment[] = [
  makeComment({
    id: 'c1',
    ownerId: OWNER,
    title: 'Утро',
    body: 'Утренний текст',
    validFrom: '2026-01-01T00:00:00.000Z',
  }),
  makeComment({
    id: 'c2',
    ownerId: OWNER,
    title: 'Вечер',
    body: 'Вечерний текст',
    validFrom: '2026-02-01T00:00:00.000Z',
  }),
  makeComment({
    id: 'p1',
    ownerId: OWNER,
    kind: 'permanent',
    title: null,
    body: 'Постоянный комментарий',
    validFrom: '2026-01-01T00:00:00.000Z',
  }),
  makeComment({
    id: 'c3',
    ownerId: SECOND,
    title: 'Чужая запись',
    body: 'Чужое тело',
    validFrom: '2026-03-01T00:00:00.000Z',
  }),
];

// ---------------------------------------------------------------------------
// Кейсы
// ---------------------------------------------------------------------------

describe('вкладка «Дневник»: realtime-свежесть (ошибка 219e1301)', () => {
  it('comment.created/updated/deleted касаются владельца: вторичная цель, обновление на месте, удаление', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');
    const grid = gridOf(root);
    const bottom = root.findAll((el) => el.classList.contains('chrono-editor'))[0]!;
    const field = recordField(scrollBox);
    const buildsBefore = mods.editor.editorInternals.paneBuildCount('chrono');

    assert.deepEqual(
      grid.items.map((c) => c.id),
      ['c2', 'c1'],
      'исходный состав и порядок периода desc',
    );
    assert.equal(activeTabBadge(scrollBox), '(2)', 'счётчик хроно-записей владельца');
    assert.equal(shownTitle(scrollBox), 'Утро', 'выбрана c1');

    // (а) Создание: запись принадлежит HOME, открытая мысль — вторичная цель.
    const created = makeComment({
      id: 'c4',
      ownerId: HOME,
      targets: [HOME, OWNER],
      title: 'Новая запись',
      body: 'Создана другим участником',
      validFrom: '2026-05-01T00:00:00.000Z',
    });
    mock.comments.push(created);
    const beforeCreate = mock.listCalls;
    emit('comment.created', { comment: cloneComment(created) });
    await waitFor(() => mock.listCalls >= beforeCreate + 2, 1200, 'перечитывание после created');
    await waitFor(
      () => gridOf(root).items.some((c) => c.id === 'c4'),
      1200,
      'новая строка появилась',
    );
    assert.deepEqual(
      gridOf(root).items.map((c) => c.id),
      ['c4', 'c2', 'c1'],
      'новая строка на своём месте по периоду (desc)',
    );
    assert.equal(activeTabBadge(scrollBox), '(3)', 'счётчик вырос на единицу');
    assert.equal(gridOf(root).activeItem?.id, 'c1', 'новая строка не перехватила выбор');
    assert.equal(shownTitle(scrollBox), 'Утро', 'нижняя область осталась на выбранной записи');
    assert.strictEqual(
      mods.editor.editorInternals.paneBuildCount('chrono'),
      buildsBefore,
      'каркас вкладки не пересобран',
    );
    assert.ok(
      root.findAll((el) => el.classList.contains('chrono-editor'))[0] === bottom,
      'нижняя область — тот же узел',
    );
    assert.ok(recordField(scrollBox) === field, 'узел поля не пересоздан');

    // (б) Внешняя правка выбранной записи: строка и просмотр обновляются на месте.
    const newFrom = '2026-01-03T10:00:00.000Z';
    const newTo = '2026-01-03T12:30:00.000Z';
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1'
        ? {
            ...c,
            title: 'Утро (правка извне)',
            body_md: 'Обновлённый внешний текст',
            body_html: '<p>Обновлённый внешний текст</p>',
            valid_from: newFrom,
            valid_to: newTo,
            use_time: true,
            version: 2,
            updated_by: 'u2',
          }
        : c,
    );
    const beforeUpdate = mock.listCalls;
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: {
        title: 'Утро (правка извне)',
        body_md: 'Обновлённый внешний текст',
        valid_from: newFrom,
        valid_to: newTo,
        use_time: true,
      },
      version: 2,
    });
    await waitFor(() => mock.listCalls >= beforeUpdate + 2, 1200, 'перечитывание после updated');
    await waitFor(
      () => shownTitle(scrollBox) === 'Утро (правка извне)',
      1200,
      'заголовок открытой записи обновлён',
    );
    const expectedPeriod = mods.datePeriod.formatRecordPeriod(newFrom, newTo, true);
    assert.equal(shownPeriodLabel(scrollBox), expectedPeriod, 'период открытой записи обновлён');
    assert.ok(
      viewHtml(recordField(scrollBox)).includes('Обновлённый внешний текст'),
      'текст просмотра обновлён',
    );
    assert.equal(
      mods.markdownField.markdownFieldValue(recordField(scrollBox) as unknown as HTMLElement),
      'Обновлённый внешний текст',
      'снапшот поля обновлён',
    );
    const c1Row = gridOf(root).items.find((c) => c.id === 'c1');
    assert.equal(c1Row?.title, 'Утро (правка извне)', 'строка таблицы обновлена');
    assert.ok(recordField(scrollBox) === field, 'узел поля пережил обновление');
    assert.ok(
      root.findAll((el) => el.classList.contains('chrono-editor'))[0] === bottom,
      'нижняя область — тот же узел',
    );
    assert.ok(gridOf(root) === grid, 'таблица не пересоздана');
    assert.strictEqual(
      mods.editor.editorInternals.paneBuildCount('chrono'),
      buildsBefore,
      'вкладка не пересобрана',
    );
    assert.equal(gridOf(root).activeItem?.id, 'c1', 'выбор сохранён');
    assert.deepEqual(toastTexts(), [], 'правка в просмотре — тихо, без тостов');

    // (в) Удаление записи вторичной цели (первичный владелец — HOME).
    mock.comments = mock.comments.filter((c) => c.id !== 'c4');
    const beforeDelete = mock.listCalls;
    emit('comment.deleted', { owner_type: 'thought', owner_id: HOME, id: 'c4' });
    await waitFor(() => mock.listCalls >= beforeDelete + 2, 1200, 'перечитывание после deleted');
    await waitFor(
      () => !gridOf(root).items.some((c) => c.id === 'c4'),
      1200,
      'удалённая строка исчезла',
    );
    assert.equal(activeTabBadge(scrollBox), '(2)', 'счётчик уменьшился');
    assert.equal(gridOf(root).activeItem?.id, 'c1', 'выбранная запись не тронута');
    assert.equal(shownTitle(scrollBox), 'Утро (правка извне)');
    assert.deepEqual(toastTexts(), [], 'удаление невыбранной записи — без тоста');
  });

  it('посторонние события не читают список; волна релевантных событий даёт один пересчёт', async () => {
    const { mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');
    const grid = gridOf(root);
    const baseline = mock.listCalls;
    const buildsBefore = (await loadModules()).editor.editorInternals.paneBuildCount('chrono');

    // Чужая сеть: событие приходит роутеру без контекста сети клиента.
    emit(
      'comment.updated',
      {
        id: 'c1',
        owner_id: OWNER,
        owner_type: 'thought',
        kind: 'chronological',
        changes: { body_md: 'Чужая сеть' },
        version: 2,
      },
      'other-network',
    );
    // Постоянный комментарий владельца — вкладка «Дневник» его не показывает.
    emit('comment.created', {
      comment: makeComment({ id: 'p2', ownerId: OWNER, kind: 'permanent', title: null }),
    });
    emit('comment.deleted', { owner_type: 'thought', owner_id: OWNER, id: 'p1' });
    // Чужая хроно-запись (не касается открытой мысли).
    emit('comment.created', {
      comment: makeComment({ id: 'cx', ownerId: SECOND, title: 'Чужая новая' }),
    });
    emit('comment.updated', {
      id: 'c3',
      owner_id: SECOND,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { body_md: 'Чужая правка' },
      version: 2,
    });
    emit('comment.deleted', { owner_type: 'thought', owner_id: SECOND, id: 'c3' });
    // Посторонние типы событий.
    emit('thought.updated', { id: OWNER, changes: { title: 'Новое имя' }, version: 2 });
    emit('property-value.set', { owner_type: 'thought', owner_id: OWNER, property_id: 'p1' });
    await sleep(420);
    assert.equal(mock.listCalls, baseline, 'посторонние события не перечитывали список');

    // Правка постоянного комментария владельца: существующий обработчик поля
    // постоянного комментария (`comments.ts`) перечитывает список один раз —
    // вкладка «Дневник» на это событие не реагирует (иначе было бы +3 к чтениям
    // и пересборка строк).
    emit('comment.updated', {
      id: 'p1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'permanent',
      changes: { body_md: 'Новый постоянный' },
      version: 2,
    });
    await sleep(420);
    assert.equal(mock.listCalls, baseline + 1, 'постоянный updated — только поле постоянного комментария');
    assert.deepEqual(
      gridOf(root).items.map((c) => c.id),
      ['c2', 'c1'],
      'строки «Дневника» не менялись от постоянного комментария',
    );
    assert.equal(shownTitle(scrollBox), 'Утро');
    const baselineWave = mock.listCalls;

    // Волна из трёх релевантных событий в одном тике — один пересчёт.
    const waveCreated = makeComment({
      id: 'cw',
      ownerId: OWNER,
      title: 'Волна',
      body: 'Волна',
      validFrom: '2026-04-01T00:00:00.000Z',
    });
    mock.comments.push(waveCreated);
    mock.comments = mock.comments.filter((c) => c.id !== 'c2');
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1' ? { ...c, title: 'Утро (волна)', version: 2 } : c,
    );
    emit('comment.created', { comment: cloneComment(waveCreated) });
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { title: 'Утро (волна)' },
      version: 2,
    });
    emit('comment.deleted', { owner_type: 'thought', owner_id: OWNER, id: 'c2' });
    await waitFor(() => mock.listCalls >= baselineWave + 2, 1200, 'волна перечитала список');
    await waitFor(
      () => gridOf(root).items.some((c) => c.id === 'cw') && !gridOf(root).items.some((c) => c.id === 'c2'),
      1200,
      'волна применилась',
    );
    await sleep(400);
    assert.equal(mock.listCalls - baselineWave, 2, 'волна из трёх событий — ровно один reload');
    assert.equal(activeTabBadge(scrollBox), '(2)', 'счётчик после волны');
    assert.equal(gridOf(root).activeItem?.id, 'c1', 'выбор пользователя сохранён');
    assert.equal(shownTitle(scrollBox), 'Утро (волна)', 'просмотр обновлён волной');
    assert.ok(gridOf(root) === grid, 'таблица та же');
    assert.strictEqual(
      (await loadModules()).editor.editorInternals.paneBuildCount('chrono'),
      buildsBefore,
      'вкладка не пересобрана',
    );
  });

  it('скрытая вкладка помечается и перечитывается при показе; onDispose снимает подписку', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');
    const field = recordField(scrollBox);
    const pane = root.closest('.tab-pane');
    assert.ok(pane !== null, 'панель вкладки найдена');

    // Уходим на «Метаданные»: панель «Дневника» отсоединена от хоста вкладок.
    mods.editor.editorInternals.activateTab('metadata');
    await flush();
    // Шим не распространяет отсоединение на потомков автоматически — эмулируем
    // браузерную правду: у отсоединённого поддерева `isConnected === false`.
    pane.isConnected = false;
    const baseline = mock.listCalls;

    mock.comments = mock.comments.map((c) =>
      c.id === 'c1' ? { ...c, title: 'Утро скрытое', body_md: 'Скрытое тело', version: 2 } : c,
    );
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { title: 'Утро скрытое', body_md: 'Скрытое тело' },
      version: 2,
    });
    await sleep(400);
    assert.equal(mock.listCalls, baseline, 'скрытая вкладка не читает список в фоне');
    assert.equal(shownTitle(root), 'Утро', 'скрытая вкладка не перерисована в фоне');
    assert.ok(recordField(pane) === field, 'узел поля тот же');

    // Возврат на вкладку: `onShow` перечитывает помеченную грязной вкладку сразу.
    pane.isConnected = true;
    mods.editor.editorInternals.activateTab('chrono');
    assert.ok(mock.listCalls > baseline, 'показ вкладки запустил перечитывание сразу');
    await waitFor(() => mock.listCalls >= baseline + 2, 1200, 'счётчик перечитан');
    await waitFor(() => shownTitle(scrollBox) === 'Утро скрытое', 1200, 'свежий заголовок');
    assert.ok(viewHtml(recordField(scrollBox)).includes('Скрытое тело'), 'свежее тело');
    await sleep(400);
    assert.equal(mock.listCalls - baseline, 2, 'показ вкладки — один reload');

    // Закрытие панели: подписка снята, события чтений не дают.
    mods.store.update({ focus: null, editorTarget: null } as any);
    await flush();
    const afterDispose = mock.listCalls;
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { body_md: 'После закрытия' },
      version: 3,
    });
    await sleep(400);
    assert.equal(mock.listCalls, afterDispose, 'после dispose события не читают список');
  });

  it('активная правка: внешнее обновление не затирает черновик, заголовок, период и фокус; сохранение идёт по свежей версии', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');
    const doc = (globalThis as any).document;
    const field = recordField(scrollBox);
    // Вход в правку — до включения слежения за фокусом: CodeMirror в шиме
    // (без nodeValue у текстовых узлов) синхронизирует выделение только когда
    // документ уже «сфокусирован».
    const view = enterEdit(field);
    const cmDom = field.querySelector('.cm-editor');
    const titleInput = scrollBox.querySelector('.chrono-meta-input') as unknown as ShimElement & {
      value: string;
    };
    assert.ok(titleInput !== null, 'поле заголовка в правке построено');
    const periodBefore = shownPeriodLabel(scrollBox);
    const draftBody = 'Черновик пользователя';
    replaceAll(view, draftBody);
    doc.activeElementTracking = true;
    titleInput.value = 'Черновик заголовка';
    titleInput.focus();
    assert.ok(doc.activeElement === titleInput, 'фокус в поле заголовка');

    // Собственное эхо своей записи публикуется сервером ДО ответа PATCH.
    mock.onUpdate = (updated, fields) => {
      emit('comment.updated', {
        id: updated.id,
        owner_id: updated.owner_id,
        owner_type: updated.owner_type,
        kind: updated.kind,
        changes: fields,
        version: updated.version,
      });
    };

    const newFrom = '2026-02-05T08:00:00.000Z';
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1'
        ? {
            ...c,
            title: 'Внешний заголовок',
            body_md: 'Внешний текст',
            body_html: '<p>Внешний текст</p>',
            valid_from: newFrom,
            valid_to: newFrom,
            version: 2,
            updated_by: 'u2',
          }
        : c,
    );
    const baseline = mock.listCalls;
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: {
        title: 'Внешний заголовок',
        body_md: 'Внешний текст',
        valid_from: newFrom,
        valid_to: newFrom,
      },
      version: 2,
    });
    await waitFor(() => mock.listCalls >= baseline + 2, 1200, 'список перечитан');
    await waitFor(
      () => gridOf(root).items.find((c) => c.id === 'c1')?.title === 'Внешний заголовок',
      1200,
      'строка списка обновлена',
    );

    assert.ok(recordField(scrollBox) === field, 'узел поля тот же');
    assert.ok(field.querySelector('.cm-editor') === cmDom, 'редактор поля тот же');
    assert.equal(
      mods.markdownField.markdownFieldValue(field as unknown as HTMLElement),
      draftBody,
      'черновик тела не затёрт',
    );
    assert.strictEqual(titleInput.value, 'Черновик заголовка', 'черновик заголовка не затёрт');
    assert.ok(doc.activeElement === titleInput, 'фокус сохранён');
    assert.equal(shownPeriodLabel(scrollBox), periodBefore, 'период правки не перезаписан');
    assert.ok(scrollBox.querySelector('.chrono-title-view') === null, 'правка остаётся открытой');

    // Сохранение: свежая версия (2) из `get`, черновик уходит одним PATCH.
    const updatesBefore = mock.updateCalls.length;
    assert.equal(pressKey('Enter', { ctrlKey: true }), true, 'Ctrl+Enter принят полем');
    await waitFor(() => mock.updateCalls.length > updatesBefore, 1200, 'PATCH отправлен');
    await waitFor(() => mock.listCalls >= baseline + 4, 1200, 'reload после сохранения');
    await sleep(400);
    assert.equal(mock.updateCalls.length - updatesBefore, 1, 'ровно один PATCH');
    const patch = mock.updateCalls[updatesBefore]!;
    assert.equal(patch.version, 2, 'PATCH по свежей версии записи');
    assert.equal(patch.fields['title'], 'Черновик заголовка', 'ушедший заголовок');
    assert.equal(patch.fields['body_md'], draftBody, 'ушедшее тело');
    assert.equal(mock.listCalls - baseline - 2, 2, 'собственное эхо не дало второго reload');
    assert.ok(recordField(scrollBox) === field, 'после сохранения узел поля тот же');
  });

  it('свежие цели: canEditRecord считает по обновлённым targets; отвязка выбранной уводит в пустое состояние', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');
    const { t } = mods.i18n;
    const field = recordField(scrollBox);
    // Чужой захват новой цели (EXTRA) — вход в правку по свежим целям запрещён.
    mods.locks.__setForTests([
      {
        id: 'lock-extra',
        entity_type: 'thought',
        entity_id: EXTRA,
        user_id: 'u2',
        client_id: null,
        acquired_at_ms: 1,
      },
    ]);

    // Внешняя смена целей: запись остаётся у t1, но привязана и к EXTRA.
    const withExtra = [
      { owner_type: 'thought' as const, owner_id: OWNER },
      { owner_type: 'thought' as const, owner_id: EXTRA },
    ];
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1' ? { ...c, targets: withExtra, version: 2 } : c,
    );
    const baseline = mock.listCalls;
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { targets: withExtra },
      version: 2,
    });
    await waitFor(() => mock.listCalls >= baseline + 2, 1200, 'цели перечитаны');
    await waitFor(() => toastTexts().length === 0, 1200, 'до входа в правку тостов нет');
    // Просмотр не трогаем: пытаемся войти в правку — свежие цели содержат
    // чужой захват EXTRA, вход обязан быть заблокирован.
    mods.markdownField.editMarkdownField(field as unknown as HTMLElement);
    await flush();
    assert.ok(
      field.querySelector('.cm-editor') === null,
      'чужая блокировка новой цели не пустила в правку',
    );
    assert.equal(root.querySelector('.chrono-title-view')?.textContent, 'Утро', 'просмотр на месте');
    assert.ok(
      toastTexts().some((text) => text.includes('поля заблокированы')),
      `тост чужого захвата показан (${toastTexts().join(' | ')})`,
    );

    // Захват снят — тот же свежий снимок целей пускает в правку.
    mods.locks.__setForTests([]);
    mods.markdownField.editMarkdownField(field as unknown as HTMLElement);
    assert.ok(field.querySelector('.cm-editor') !== null, 'без захвата правка открывается');
    assert.equal(pressKey('Escape'), true, 'Esc закрывает правку');
    await flush();

    // Отвязка: запись уходит от t1 (новый первичный владелец — EXTRA).
    const detachedTargets = [{ owner_type: 'thought' as const, owner_id: EXTRA }];
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1'
        ? { ...c, owner_id: EXTRA, targets: detachedTargets, version: 3 }
        : c,
    );
    const beforeDetach = mock.listCalls;
    const updatesBefore = mock.updateCalls.length;
    emit('comment.updated', {
      id: 'c1',
      owner_id: EXTRA,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { targets: detachedTargets },
      version: 3,
    });
    await waitFor(() => mock.listCalls >= beforeDetach + 2, 1200, 'отвязка перечитана');
    await waitFor(
      () => !gridOf(root).items.some((c) => c.id === 'c1'),
      1200,
      'отвязанная строка ушла из списка',
    );
    assert.equal(activeTabBadge(scrollBox), '(1)', 'счётчик уменьшился');
    assert.ok(
      emptyEditorText(root).includes(t('chrono.emptyEditor')),
      'выбранная запись исчезла — нижняя область в пустом состоянии',
    );
    assert.ok(
      toastTexts().includes(t('events.deletedKommentariy')),
      `тост об исчезновении записи показан (${toastTexts().join(' | ')})`,
    );
    assert.equal(mock.updateCalls.length, updatesBefore, 'черновик на сервер не уходил');
    assert.equal(mock.removeCalls.length, 0, 'PATCH/DELETE не уходили');
  });

  it('внешнее удаление выбранной: вне правки — пустое состояние и тост; в правке — редактор жив, ошибка сохранения', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c2');
    const { t } = mods.i18n;
    assert.equal(shownTitle(scrollBox), 'Вечер');
    assert.equal(activeTabBadge(scrollBox), '(2)');

    // (а) Удалена выбранная запись в просмотре.
    mock.comments = mock.comments.filter((c) => c.id !== 'c2');
    const beforeDelete = mock.listCalls;
    emit('comment.deleted', { owner_type: 'thought', owner_id: OWNER, id: 'c2' });
    await waitFor(() => mock.listCalls >= beforeDelete + 2, 1200, 'удаление перечитано');
    await waitFor(
      () => !gridOf(root).items.some((c) => c.id === 'c2'),
      1200,
      'строка удалена',
    );
    assert.equal(activeTabBadge(scrollBox), '(1)', 'счётчик уменьшился');
    assert.equal(gridOf(root).activeItem, null, 'выбор снят');
    assert.ok(
      emptyEditorText(root).includes(t('chrono.emptyEditor')),
      'нижняя область — пустое состояние',
    );
    assert.ok(
      toastTexts().includes(t('events.deletedKommentariy')),
      `тост об удалении показан (${toastTexts().join(' | ')})`,
    );
    assert.equal(mock.updateCalls.length, 0, 'черновик в PATCH не уходил');

    // (б) Удалена запись, открытая в правке.
    clickRow(root, 'c1');
    await flush();
    const field = recordField(scrollBox);
    const view = enterEdit(field);
    const cmDom = field.querySelector('.cm-editor');
    const titleInput = scrollBox.querySelector('.chrono-meta-input') as unknown as ShimElement & {
      value: string;
    };
    const draftBody = 'Черновик удалённой записи';
    replaceAll(view, draftBody);
    titleInput.value = 'Черновик заголовка';
    const doc = (globalThis as any).document;
    doc.activeElementTracking = true;
    titleInput.focus();

    mock.comments = mock.comments.filter((c) => c.id !== 'c1');
    const beforeEditDelete = mock.listCalls;
    const updatesBefore = mock.updateCalls.length;
    emit('comment.deleted', { owner_type: 'thought', owner_id: OWNER, id: 'c1' });
    await waitFor(() => mock.listCalls >= beforeEditDelete + 2, 1200, 'удаление в правке перечитано');
    await waitFor(() => gridOf(root).items.length === 0, 1200, 'список пуст');
    assert.equal(activeTabBadge(scrollBox), '(0)', 'счётчик записи 0');
    assert.ok(recordField(scrollBox) === field, 'редактор не закрыт и не пересоздан');
    assert.ok(field.querySelector('.cm-editor') === cmDom, 'узел редактора тот же');
    assert.equal(
      mods.markdownField.markdownFieldValue(field as unknown as HTMLElement),
      draftBody,
      'черновик сохранён',
    );
    assert.strictEqual(titleInput.value, 'Черновик заголовка', 'заголовок-черновик сохранён');
    assert.ok(doc.activeElement === titleInput, 'фокус остался в правке');
    assert.ok(
      toastTexts().includes(t('events.deletedKommentariy')),
      'тост об удалении показан и в правке',
    );

    // Сохранение после удаления: PATCH не уходит, ошибка — существующим тостом.
    assert.equal(pressKey('Enter', { ctrlKey: true }), true, 'Ctrl+Enter принят');
    await flush(60);
    assert.equal(mock.updateCalls.length, updatesBefore, 'PATCH в удалённую запись не ушёл');
    assert.ok(
      toastTexts().some((text) => text.startsWith('Не удалось сохранить комментарий')),
      `ошибка сохранения показана (${toastTexts().join(' | ')})`,
    );
    assert.ok(recordField(scrollBox) === field, 'поле осталось в правке после сбоя');
    assert.ok(field.querySelector('.cm-editor') === cmDom, 'узел редактора тот же после сбоя');
  });

  it('свои сохранения (startNew, saveDates, removeComment, чекбокс тела) дают одно обновление; эхо гасится', async () => {
    const { mods, mock, emit, scrollBox, root } = await openChrono(RECORDS, 'c1');

    // Эхо своей записи сервер публикует ДО ответа REST (B1).
    mock.onCreate = (created) => {
      emit('comment.created', { comment: created });
    };
    mock.onUpdate = (updated, fields) => {
      emit('comment.updated', {
        id: updated.id,
        owner_id: updated.owner_id,
        owner_type: updated.owner_type,
        kind: updated.kind,
        changes: fields,
        version: updated.version,
      });
    };
    mock.onRemove = (removed) => {
      emit('comment.deleted', {
        owner_type: removed.owner_type,
        owner_id: removed.owner_id,
        id: removed.id,
      });
    };

    // (а) «Добавить»: создание, эхо до ответа, одно обновление и открытая правка.
    const baselineCreate = mock.listCalls;
    const toolbar = root.findAll((el) => el.classList.contains('chrono-toolbar'))[0]!;
    const addBtn = toolbar.querySelector('button');
    assert.ok(addBtn !== null, 'кнопка «Добавить» построена');
    addBtn!.click();
    await waitFor(() => mock.createCalls.length === 1, 1200, 'create вызван');
    await waitFor(() => gridOf(root).items.length === 3, 1200, 'новая строка в таблице');
    await waitFor(() => activeTabBadge(scrollBox) === '(3)', 1200, 'счётчик вырос');
    await sleep(400);
    assert.equal(mock.listCalls - baselineCreate, 2, 'создание — ровно один reload (эхо погашено)');
    const createdId = gridOf(root).activeItem?.id ?? null;
    assert.ok(createdId !== null && createdId.startsWith('new-'), 'новая запись выбрана');
    assert.ok(
      recordField(scrollBox).querySelector('.cm-editor') !== null,
      'новая запись открыта в правке',
    );
    assert.equal(pressKey('Escape'), true, 'Esc закрывает правку');

    // Позднее эхо создания (после ответа POST и снятия счётчика create)
    // гасится по id/версии, а не только по счётчику в полёте.
    const createdEcho = mock.comments.find((c) => c.id === createdId)!;
    const afterCreateEcho = mock.listCalls;
    emit('comment.created', { comment: cloneComment(createdEcho) });
    await sleep(320);
    assert.equal(mock.listCalls, afterCreateEcho, 'позднее эхо создания погашено по версии');

    // (б) Диалог «Дата/период»: запись дат + эхо — один reload.
    clickRow(root, 'c1');
    await flush();
    // После startNew/выбора c1 нижний редактор перестроен — фиксируем его узел.
    const field = recordField(scrollBox);
    const baselineDates = mock.listCalls;
    const updatesBeforeDates = mock.updateCalls.length;
    const dateBtn = root.findAll((el) => el.classList.contains('chrono-date-value'))[0];
    assert.ok(dateBtn !== undefined, 'кнопка периода построена');
    dateBtn!.click();
    await flush(40);
    const body = (globalThis as any).document.body as ShimElement;
    const day = body.findAll((node) => node.classList.contains('cal-day'))[0];
    assert.ok(day !== undefined, 'диалог периода открыт');
    day!.emit('click', { detail: 1 });
    day!.emit('click', { detail: 2 });
    await waitFor(() => mock.updateCalls.length > updatesBeforeDates, 1200, 'даты записаны');
    await waitFor(() => mock.listCalls >= baselineDates + 2, 1200, 'reload после дат');
    await sleep(400);
    assert.equal(mock.updateCalls.length - updatesBeforeDates, 1, 'даты — один PATCH');
    assert.ok(
      mock.updateCalls[updatesBeforeDates]!.fields['valid_from'] !== undefined,
      'valid_from в патче',
    );
    assert.equal(mock.listCalls - baselineDates, 2, 'даты — ровно один reload (эхо погашено)');
    // Позднее эхо обновления после ответа PATCH гасится по id/версии.
    const c1Echo = mock.comments.find((c) => c.id === 'c1')!;
    const afterDatesEcho = mock.listCalls;
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { body_md: c1Echo.body_md },
      version: c1Echo.version,
    });
    await sleep(320);
    assert.equal(mock.listCalls, afterDatesEcho, 'позднее эхо обновления погашено по версии');

    // (в) Чекбокс задачи В ПРОСМОТРЕ — ещё один путь записи тела (метка
    // `beginTaskSave`, снапшот `onTaskSaved`): список тоже перечитывается, а
    // эхо `comment.updated`, опубликованное до ответа PATCH, погашено.
    const taskBody = '- [ ] Задача записи';
    mock.comments = mock.comments.map((c) =>
      c.id === 'c1'
        ? { ...c, title: null, body_md: taskBody, body_html: '<p><input type="checkbox"> Задача записи</p>' }
        : c,
    );
    // Свежий рендер просмотра с телом-задачей.
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { title: null, body_md: taskBody },
      version: mock.comments.find((c) => c.id === 'c1')!.version + 1,
    });
    await waitFor(
      () => viewHtml(recordField(scrollBox)).includes('Задача записи'),
      1200,
      'просмотр получил тело-задачу',
    );
    await flush();
    assert.ok(recordField(scrollBox) === field, 'поле переживает обновление');
    const viewEl = field.querySelector('.md-field-view')!;
    const box = new ShimElement('input');
    box.type = 'checkbox';
    box.checked = true;
    viewEl.append(box);
    const beforeTaskUpdate = mock.updateCalls.length;
    const baselineTaskAfterReload = mock.listCalls;
    viewEl.dispatchEvent({
      type: 'click',
      target: box,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    await waitFor(() => mock.updateCalls.length > beforeTaskUpdate, 1200, 'чекбокс записан');
    await waitFor(
      () => mock.listCalls >= baselineTaskAfterReload + 2,
      1200,
      'reload после чекбокса',
    );
    await sleep(400);
    assert.equal(mock.updateCalls.length - beforeTaskUpdate, 1, 'чекбокс — один PATCH');
    assert.equal(
      mock.updateCalls[beforeTaskUpdate]!.fields['body_md'],
      '- [x] Задача записи',
      'чекбокс переключён в теле',
    );
    assert.equal(
      mock.listCalls - baselineTaskAfterReload,
      2,
      'чекбокс — ровно один reload (эхо погашено)',
    );

    // (г) Удаление из контекстного меню строки: один reload, эхо погашено.
    const indexC2 = gridOf(root).items.findIndex((c) => c.id === 'c2');
    assert.ok(indexC2 >= 0, 'строка c2 есть перед удалением');
    clickRow(root, 'c2');
    await flush();
    const grid = gridOf(root);
    const originalGetContext = (grid as any).getEventContext;
    (grid as any).getEventContext = () => ({ index: indexC2 });
    const baselineRemove = mock.listCalls;
    grid.dispatchContextMenu(10, 20);
    await flush(30);
    const deleteItem = body.findAll((el) => el.classList.contains('menu-item-danger'))[0];
    assert.ok(deleteItem !== undefined, 'пункт «Удалить» в меню строки');
    deleteItem!.click();
    await flush(30);
    const footer = body.findAll((el) => el.classList.contains('dialog-footer'))[0];
    assert.ok(footer !== undefined, 'подтверждение удаления открыто');
    const buttons = footer!.findAll((el) => el.tagName.toLowerCase() === 'button');
    assert.ok(buttons.length >= 2, 'кнопки подтверждения есть');
    buttons[buttons.length - 1]!.click();
    await waitFor(() => mock.removeCalls.length === 1, 1200, 'remove вызван');
    await waitFor(() => mock.listCalls >= baselineRemove + 3, 1200, 'reload после удаления');
    await sleep(400);
    assert.equal(
      mock.listCalls - baselineRemove,
      3,
      'удаление — чтение свежей версии + один reload (эхо погашено)',
    );
    assert.equal(mock.removeCalls.length, 1);
    assert.ok(!gridOf(root).items.some((c) => c.id === 'c2'), 'строка удалена');
    assert.ok(
      emptyEditorText(root).includes(mods.i18n.t('chrono.emptyEditor')),
      'выбранная строка удалена локально — пустое состояние',
    );
    (grid as any).getEventContext = originalGetContext;
  });

  it('запись тела записи из меню ПРОСМОТРА (saveBodyMd → saveRecordBody): одно перечитывание списка, эхо погашено', async () => {
    const bodyMd = '- Первая задача\n- Вторая задача';
    const records = [
      makeComment({
        id: 'c1',
        ownerId: OWNER,
        title: 'Утро',
        body: bodyMd,
        validFrom: '2026-01-01T00:00:00.000Z',
      }),
    ];
    const { mods, mock, emit, scrollBox } = await openChrono(records, 'c1');
    const field = recordField(scrollBox);
    const viewEl = field.querySelector('.md-field-view');
    assert.ok(viewEl !== null, 'просмотр поля построен');
    const doc = (globalThis as any).document;
    const bodyEl = doc.body as ShimElement;

    // Выделение просмотра — весь текст записи. Шим не разбирает `innerHTML`,
    // поэтому размеченный блок (`data-md-start`/`data-md-end` единого
    // рендерера) кладём в просмотр узлом — `sourceOffsetFromCaret` читает
    // атрибуты и текст узла.
    const block = new ShimElement('ul');
    block.setAttribute('data-md-start', '0');
    block.setAttribute('data-md-end', String(bodyMd.length));
    const textNode = new ShimElement('#text');
    textNode.textContent = bodyMd;
    block.append(textNode);
    viewEl!.append(block);
    const selection = {
      rangeCount: 1,
      isCollapsed: false,
      anchorNode: textNode,
      anchorOffset: 0,
      focusNode: textNode,
      focusOffset: bodyMd.length,
      toString: () => bodyMd,
    };
    doc.getSelection = () => selection;

    // Эхо своего PATCH сервер публикует ДО ответа (B1).
    mock.onUpdate = (updated, fields) => {
      emit('comment.updated', {
        id: updated.id,
        owner_id: updated.owner_id,
        owner_type: updated.owner_type,
        kind: updated.kind,
        changes: fields,
        version: updated.version,
      });
    };

    // Порт создания мысли (тестовый шов): команда меню просмотра «Разделить
    // выделение на мысли» создаёт две мысли, затем пишет новое тело через
    // `writeBodyMd` → `saveBodyMd` → `saveRecordBody`.
    const thoughtCreate = await import('../src/renderer/editor/comment-thought-create.js');
    const createdThoughts: Array<{ parentId: string; title: string; bodyMd: string }> = [];
    thoughtCreate.setCommentThoughtCreatePort({
      resolveParent: async () => OWNER,
      create: async (request) => {
        createdThoughts.push(request);
        return { id: `th-${createdThoughts.length}` };
      },
      pick: async () => null,
      thoughtTitle: async () => '',
      candidates: async () => [],
      choose: async () => null,
    });

    try {
      viewEl!.dispatchContextMenu(10, 20);
      const splitLabel = mods.i18n.t('comment.cmd.split');
      const splitItem = bodyEl
        .findAll((el) => el.classList.contains('menu-item'))
        .find((item) => item.querySelector('.menu-item-label')?.textContent === splitLabel);
      assert.ok(splitItem !== undefined, 'пункт «Разделить выделение на мысли» в меню просмотра');
      assert.ok(
        !splitItem!.classList.contains('menu-item-disabled'),
        'пункт меню просмотра активен',
      );
      const baseline = mock.listCalls;
      const updatesBefore = mock.updateCalls.length;
      splitItem!.click();

      await waitFor(
        () => mock.updateCalls.length > updatesBefore,
        1200,
        'PATCH тела записи из меню просмотра',
      );
      await waitFor(
        () => mock.listCalls >= baseline + 2,
        1200,
        'reload после записи тела из меню просмотра',
      );
      await waitFor(
        () =>
          mods.markdownField
            .markdownFieldValue(field as unknown as HTMLElement)
            .includes('[[#th-1]]'),
        1200,
        'просмотр получил новое тело',
      );
      await sleep(400);

      assert.equal(createdThoughts.length, 2, 'команда создала две мысли');
      assert.equal(mock.updateCalls.length - updatesBefore, 1, 'запись из просмотра — один PATCH');
      const patch = mock.updateCalls[updatesBefore]!;
      assert.equal(patch.id, 'c1', 'PATCH ушёл в открытую запись');
      assert.deepEqual(
        patch.fields,
        { body_md: '- [[#th-1]]\n- [[#th-2]]' },
        'записан только body_md — заголовок и даты не тронуты',
      );
      assert.equal(patch.version, 3, 'PATCH по свежей версии записи');
      assert.equal(
        mock.listCalls - baseline,
        2,
        'запись тела из меню просмотра — ровно один reload (эхо погашено)',
      );
      assert.equal(
        mods.markdownField.markdownFieldValue(field as unknown as HTMLElement),
        '- [[#th-1]]\n- [[#th-2]]',
        'снапшот просмотра обновлён сохранённым телом',
      );

      // Позднее эхо обновления (после ответа PATCH) гасится по id/версии.
      const c1Echo = mock.comments.find((c) => c.id === 'c1')!;
      const afterEcho = mock.listCalls;
      emit('comment.updated', {
        id: 'c1',
        owner_id: OWNER,
        owner_type: 'thought',
        kind: 'chronological',
        changes: { body_md: c1Echo.body_md },
        version: c1Echo.version,
      });
      await sleep(320);
      assert.equal(mock.listCalls, afterEcho, 'позднее эхо записи тела из просмотра погашено');
    } finally {
      thoughtCreate.setCommentThoughtCreatePort(null);
      doc.getSelection = () => null;
    }
  });

  it('смена мысли A → B → A: поздние ответы отбрасываются, подписка одна; авто-выбор однократный', async () => {
    shimDom();
    const thoughts = { [SECOND]: makeThought(SECOND, 'Вторая мысль') };
    const initial = [
      ...RECORDS,
      makeComment({
        id: 'c9',
        ownerId: SECOND,
        title: 'Запись B',
        body: 'Тело B',
        validFrom: '2026-03-05T00:00:00.000Z',
      }),
    ];
    const mock = installEtn(initial, thoughts);
    const { mods, scrollBox } = await mountThought(makeThought(OWNER, 'Первая мысль'));
    // Вкладка открывается без отложенного выбора — срабатывает штатный авто-выбор.
    mods.editor.editorInternals.activateTab('chrono');
    await flush();
    const rootOf = (): ShimElement => {
      const found = scrollBox.findAll((el) => el.classList.contains('chrono-tab'))[0];
      assert.ok(found !== undefined, 'вкладка «Дневник» построена');
      return found;
    };
    let root = rootOf();
    await waitFor(
      () => root.findAll((el) => el.classList.contains('md-field')).length === 1,
      1200,
      'поле записи построено',
    );
    await waitFor(() => activeTabBadge(scrollBox) === '(2)', 1200, 'счётчик исходной мысли');
    const emit = makeEmitter(mods).emit;

    assert.equal(gridOf(root).activeItem?.id, 'c2', 'авто-выбор верхней строки (период desc)');
    assert.equal(shownTitle(scrollBox), 'Вечер', 'нижняя область показывает авто-выбранную');

    // Новая внешняя строка сверху не перехватывает выбор.
    const fresh = makeComment({
      id: 'c-new',
      ownerId: OWNER,
      title: 'Самый свежий',
      body: 'Свежее тело',
      validFrom: '2026-06-01T00:00:00.000Z',
    });
    mock.comments.push(fresh);
    const baselineNew = mock.listCalls;
    emit('comment.created', { comment: cloneComment(fresh) });
    await waitFor(() => gridOf(root).items.some((c) => c.id === 'c-new'), 1200, 'строка появилась');
    await sleep(30);
    assert.equal(gridOf(root).items[0]?.id, 'c-new', 'новая строка сверху');
    assert.equal(gridOf(root).activeItem?.id, 'c2', 'выбор не перехвачен новой строкой');
    assert.equal(shownTitle(scrollBox), 'Вечер', 'нижняя область прежняя');
    assert.equal(activeTabBadge(scrollBox), '(3)', 'счётчик 3');
    assert.equal(mock.listCalls - baselineNew, 2, 'одно перечитывание');

    // Отложенный ответ по A: начинаем reload, уходим на B до ответа.
    let releaseOld: ((rows: Comment[]) => void) | null = null;
    mock.deferList = (ownerId) => {
      if (ownerId !== OWNER || releaseOld !== null) return null;
      return new Promise<Comment[]>((resolve) => {
        releaseOld = resolve;
      });
    };
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { body_md: 'Поздний ответ A' },
      version: 2,
    });
    await waitFor(() => releaseOld !== null, 1200, 'старый list ушёл в полёт');

    // Переход на мысль B: панель «Дневника» пересобирается под B.
    mods.editor.openThoughtInEditor(SECOND);
    await flush();
    root = rootOf();
    assert.equal(gridOf(root).activeItem?.id, 'c9', 'вкладка B показывает авто-выбор записи B');
    assert.equal(shownTitle(scrollBox), 'Запись B');
    const rootBField = recordField(scrollBox);
    assert.ok(viewHtml(rootBField).includes('Тело B'), 'тело B в просмотре');

    // Поздний ответ A приходит после ухода — в B не применяется.
    releaseOld!(
      visibleComments(mock.comments, 'thought', OWNER).map((c) => ({
        ...c,
        title: 'ПОЗДНИЙ ОТВЕТ A',
        body_md: 'ПОЗДНИЙ ОТВЕТ A',
      })),
    );
    await flush(40);
    assert.deepEqual(
      gridOf(root).items.map((c) => c.id),
      ['c9', 'c3'],
      'поздний ответ A не попал в таблицу B (видны только записи B)',
    );
    assert.equal(shownTitle(scrollBox), 'Запись B', 'просмотр B не перезаписан');

    // Возврат A → B → A: панель строится заново, подписка одна.
    mock.deferList = null;
    mods.editor.openThoughtInEditor(OWNER);
    await flush();
    root = rootOf();
    await waitFor(() => gridOf(root).items.some((c) => c.id === 'c-new'), 1200, 'A перечитана');
    assert.equal(shownTitle(scrollBox), 'Самый свежий', 'авто-выбор верхней строки A');
    const baselineBack = mock.listCalls;
    const next = makeComment({
      id: 'c-after',
      ownerId: OWNER,
      title: 'После возврата',
      body: 'После возврата',
      validFrom: '2026-07-01T00:00:00.000Z',
    });
    mock.comments.push(next);
    emit('comment.created', { comment: cloneComment(next) });
    await waitFor(
      () => gridOf(root).items.some((c) => c.id === 'c-after'),
      1200,
      'событие после возврата применилось',
    );
    await sleep(400);
    assert.equal(
      mock.listCalls - baselineBack,
      2,
      'после возврата A подписка одна (иначе событие дало бы два reload)',
    );

    // Поколение чтения: устаревший ответ того же владельца не затирает свежий.
    let releaseFirst: ((rows: Comment[]) => void) | null = null;
    mock.deferList = (ownerId) => {
      if (ownerId !== OWNER || releaseFirst !== null) return null;
      return new Promise<Comment[]>((resolve) => {
        releaseFirst = resolve;
      });
    };
    const staleSnapshot = visibleComments(mock.comments, 'thought', OWNER).map((c) => ({
      ...c,
      title: 'УСТАРЕВШИЙ СНИМОК',
      valid_from: '2020-01-01T00:00:00.000Z',
    }));
    emit('comment.updated', {
      id: 'c1',
      owner_id: OWNER,
      owner_type: 'thought',
      kind: 'chronological',
      changes: { body_md: 'Первое чтение' },
      version: 2,
    });
    await waitFor(() => releaseFirst !== null, 1200, 'первое чтение в полёте');
    const freshRename = makeComment({
      id: 'c-fresh',
      ownerId: OWNER,
      title: 'Свежий снимок',
      body: 'Свежий',
      validFrom: '2026-08-01T00:00:00.000Z',
    });
    mock.comments.push(freshRename);
    emit('comment.created', { comment: cloneComment(freshRename) });
    await waitFor(
      () => gridOf(root).items.some((c) => c.id === 'c-fresh'),
      1200,
      'второе чтение применено',
    );
    releaseFirst!(staleSnapshot);
    await flush(40);
    assert.ok(
      !gridOf(root).items.some((c) => c.title === 'УСТАРЕВШИЙ СНИМОК'),
      'поколение чтения отбросило устаревший ответ',
    );
    assert.ok(
      gridOf(root).items.some((c) => c.id === 'c-fresh'),
      'свежий снимок сохранён',
    );
  });
});
