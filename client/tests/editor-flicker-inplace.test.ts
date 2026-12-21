/**
 * Регресс теста ошибки e75e66c8 «Поля редактора мысли мигают при обновлении
 * в 0.17.2»: при смене версии той же сущности (внешнее `thought.updated`,
 * локальное сохранение заголовка) и при обновлении значения свойства
 * (`property-value.set`, локальная запись) редактор обязан обновлять поля
 * НА МЕСТЕ — узлы шапки (`editor-fields`, `editor-title-input`), строки
 * `tr`, ячейка имени и `input` значения переживают обновление; фокус и
 * недописанный черновик не затираются, соседние строки не трогаются.
 *
 * До исправления тест красный:
 *  • `render()` для той же сущности звал `patchHeader` → `replaceHeader`
 *    (`scrollBox.replaceChild(newHeader, headerEl)`) и пересоздавал шапку;
 *  • `fillRow`/`outsideRowSpec` на каждом изменении значения вызывали
 *    `row.replaceChildren()`, пересоздавая `td` и поле значения.
 *
 * DOM-шим — как в диагностике (.tmp/diag-flicker/probe.ts, probe-props.ts).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const NET = 'n1';
const FOCUS = 't1';
/** Мысль-цель снимка `editorTarget` (открыта кликом по облачку/«Структурами»). */
const TARGET = 't9';
/** Чужая мысль (не открыта в редакторе) — для проверок «чужого владельца». */
const OTHER = 't8';
const TAB = 'main';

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

/**
 * Элемент шима, годный для вендорской сетки: фасад списков (`lib/ui/table.ts`)
 * создаёт `<vaadin-grid>` и ждёт у него методы Grid (шапка `table-grid.ts`).
 * Копия стаба из `chrono-tab-esc-cancel.test.ts`.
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
    node['getEventContext'] = () => null;
  }
  return node;
}

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  // CodeMirror в `isScrolledToBottom` проверяет `elt instanceof Window` —
  // без класса глобал падает при измерении после входа поля в правку.
  (globalThis as any).Window = class Window {};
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
    createElement: (tag: string) => vendorElement(tag),
    createElementNS: (_ns: string, tag: string) => vendorElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    // CodeMirror измеряет текст через Range (`textRange` → `createRange`).
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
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
    // CodeMirror пишет `textNode.nodeValue = '…'` при обновлении строки.
    set(this: { textContent: string }, value: string): void {
      this.textContent = value;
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

/** Мысль-цель снимка `editorTarget` (ошибка 5e2ea541). */
function makeTargetThought(overrides: Record<string, unknown> = {}): any {
  return makeThought({ id: TARGET, title: 'TargetOld', ...overrides });
}

function makeType(id: string, overrides: Record<string, unknown> = {}): any {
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

const definitions = [
  {
    id: 'binding-text',
    property_id: 'p-text',
    owner_type: 'thought_type',
    owner_id: 'ty1',
    key: 'textProp',
    value_type: 'text',
    config: null,
    required: false,
    position: 0,
  },
  {
    id: 'binding-multi',
    property_id: 'p-multi',
    owner_type: 'thought_type',
    owner_id: 'ty1',
    key: 'multiProp',
    value_type: 'text',
    config: { multiple: true },
    required: false,
    position: 1,
  },
];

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

/** Хроно-запись/комментарий владельца для моков `etn.comments.*` (7064b22b). */
function makeComment(overrides: Record<string, unknown> = {}): any {
  const ownerId = (overrides['owner_id'] as string | undefined) ?? FOCUS;
  const ownerType = (overrides['owner_type'] as string | undefined) ?? 'thought';
  return {
    id: 'cm1',
    owner_type: ownerType,
    owner_id: ownerId,
    targets: [{ owner_type: ownerType, owner_id: ownerId }],
    kind: 'chronological',
    title: null,
    body_md: 'Текст записи',
    body_html: '<p>Текст записи</p>',
    valid_from: '2026-02-01T00:00:00.000Z',
    valid_to: '2026-02-01T00:00:00.000Z',
    use_time: false,
    version: 1,
    created_at: '2026-02-01T00:00:00.000Z',
    updated_at: '2026-02-01T00:00:00.000Z',
    updated_at_ms: Date.UTC(2026, 1, 1),
    created_by: 'u1',
    updated_by: 'u1',
    ...overrides,
  };
}

interface HarnessState {
  currentThought: any;
  /** DTO мыслей по id для `thoughts.get` (иначе — `currentThought`). */
  thoughtsById: Record<string, any>;
  focusResponses: any[];
  values: any[];
  updateCalls: Array<{ patch: any; version: number }>;
  setCalls: Array<{ key: string; value: unknown }>;
  focusCalls: number;
  tabs: string;
  updateResult: any;
  activeTab: string;
  currentLink: any;
  linkTypes: any[];
  linkUpdateCalls: Array<{ patch: any; version: number }>;
  linkUpdateResult: any;
  thoughtTypes: any[];
  /** Комментарии/хроно-записи владельца (мок `etn.comments.*`, 7064b22b). */
  comments: any[];
  commentCreateCalls: Array<{ ownerType: string; ownerId: string; input: any }>;
  commentUpdateCalls: Array<{ id: string; fields: any; version: number | undefined }>;
  commentRemoveCalls: Array<{ id: string; version: number | undefined }>;
  /** Id, по которым уходил `etn.thoughts.get` (счётчик GET владельца). */
  thoughtsGets: string[];
  /** Макрозадачная задержка `ui.draftList` (e8a8ca12). */
  draftListDelayMs: number;
  /** Подмена ответа `etn.thoughts.get` (гонки и чужие ответы, 46867a36). */
  thoughtsGetImpl: ((id: string) => Promise<any>) | null;
  /** Id, по которым уходил `etn.links.get`. */
  linksGets: string[];
  /** Подмена ответа `etn.links.get`. */
  linksGetImpl: ((id: string) => Promise<any>) | null;
  /** Вызовы `etn.tasks.patch` и подменённый ответ (90d40f50). */
  taskPatchCalls: any[];
  taskPatchResult: any;
  /** Строки `etn.tasks.list` для реальной панели задач (90d40f50). */
  taskItems: any[];
  /** Вызовы `etn.comments.createMulti` (90d40f50). */
  commentCreateMultiCalls: Array<{ targets: any[]; input: any }>;
  /** Ключи, снятые `etn.properties.remove` (меню строки «Очистить»/«Удалить»). */
  removeCalls: Array<{ key: string }>;
  /** Ростер для `etn.networks.listMembers` (кэш имён `lib/users.ts`). */
  members: any[];
}

let state: HarnessState;

function freshState(activeTab = TAB, textValue: unknown = 'baseline'): HarnessState {
  return {
    currentThought: makeThought(),
    thoughtsById: {},
    focusResponses: [],
    currentLink: null,
    linkTypes: [],
    linkUpdateCalls: [],
    linkUpdateResult: null,
    thoughtTypes: [],
    comments: [],
    commentCreateCalls: [],
    commentUpdateCalls: [],
    commentRemoveCalls: [],
    thoughtsGets: [],
    draftListDelayMs: 0,
    thoughtsGetImpl: null,
    linksGets: [],
    linksGetImpl: null,
    taskPatchCalls: [],
    taskPatchResult: null,
    taskItems: [],
    commentCreateMultiCalls: [],
    removeCalls: [],
    members: [],
    values: [
      {
        id: 'v-text',
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: textValue,
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'v-multi',
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-multi',
        value: 'one',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    updateCalls: [],
    setCalls: [],
    focusCalls: 0,
    tabs: '',
    updateResult: null,
    activeTab,
  };
}

function installEtn(): void {
  const api: any = {
    ui: {
      getState: async (_networkId: string, key: string) => {
        if (key === 'editor_active_tab') return state.activeTab;
        return null;
      },
      setState: async (_n: string, _key: string, value: string) => {
        state.activeTab = value;
      },
      draftSave: async () => ({ id: 'draft-1' }),
      draftList: async () => {
        if (state.draftListDelayMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, state.draftListDelayMs));
        }
        return [];
      },
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: {
      list: async (_n: string, ownerType: string, ownerId: string) =>
        state.comments.filter(
          (c) =>
            (c.owner_type === ownerType && c.owner_id === ownerId) ||
            (Array.isArray(c.targets) &&
              c.targets.some((t: any) => t.owner_type === ownerType && t.owner_id === ownerId)),
        ),
      get: async (_n: string, id: string) => state.comments.find((c) => c.id === id) ?? null,
      create: async (_n: string, ownerType: string, ownerId: string, input: any) => {
        state.commentCreateCalls.push({ ownerType, ownerId, input });
        const created = makeComment({
          id: `cm${state.comments.length + 1}`,
          owner_type: ownerType,
          owner_id: ownerId,
          targets: [{ owner_type: ownerType, owner_id: ownerId }],
          kind: input?.kind ?? 'permanent',
          title: input?.title ?? null,
          body_md: input?.body_md ?? '',
          body_html: `<p>${input?.body_md ?? ''}</p>`,
          valid_from: input?.valid_from ?? '2026-02-01T00:00:00.000Z',
          valid_to: input?.valid_to ?? input?.valid_from ?? '2026-02-01T00:00:00.000Z',
          use_time: input?.use_time === true,
        });
        state.comments.push(created);
        return { ...created };
      },
      createMulti: async (_n: string, targets: any[], input: any) => {
        state.commentCreateMultiCalls.push({ targets, input });
        const created = makeComment({
          id: `cm${state.comments.length + 1}`,
          owner_type: targets[0]?.owner_type ?? 'thought',
          owner_id: targets[0]?.owner_id ?? FOCUS,
          targets,
          kind: input?.kind ?? 'chronological',
          title: input?.title ?? null,
          body_md: input?.body_md ?? '',
          body_html: `<p>${input?.body_md ?? ''}</p>`,
        });
        state.comments.push(created);
        return { ...created };
      },
      update: async (_n: string, id: string, fields: any, version?: number) => {
        state.commentUpdateCalls.push({ id, fields, version });
        const index = state.comments.findIndex((c) => c.id === id);
        const base = index >= 0 ? state.comments[index] : makeComment({ id });
        const body = fields?.body_md ?? base.body_md;
        const updated = {
          ...base,
          ...fields,
          body_html: `<p>${body}</p>`,
          version: (base.version ?? 1) + 1,
        };
        if (index >= 0) state.comments[index] = updated;
        return { ...updated };
      },
      remove: async (_n: string, id: string, version?: number) => {
        state.commentRemoveCalls.push({ id, version });
        state.comments = state.comments.filter((c) => c.id !== id);
      },
      addTarget: async (_n: string, id: string, ownerType: string, ownerId: string) => {
        const index = state.comments.findIndex((c) => c.id === id);
        const base = index >= 0 ? state.comments[index] : makeComment({ id });
        const updated = {
          ...base,
          targets: [...base.targets, { owner_type: ownerType, owner_id: ownerId }],
          version: (base.version ?? 1) + 1,
        };
        if (index >= 0) state.comments[index] = updated;
        return { ...updated };
      },
      removeTarget: async (_n: string, id: string, ownerType: string, ownerId: string) => {
        const index = state.comments.findIndex((c) => c.id === id);
        const base = index >= 0 ? state.comments[index] : makeComment({ id });
        const targets = base.targets.filter(
          (t: any) => !(t.owner_type === ownerType && t.owner_id === ownerId),
        );
        const updated = { ...base, targets, version: (base.version ?? 1) + 1 };
        if (index >= 0) state.comments[index] = updated;
        return { ...updated };
      },
    },
    attachments: { list: async () => [] },
    thoughts: {
      get: async (_n: string, id?: string) => {
        if (id !== undefined) {
          state.thoughtsGets.push(id);
          if (state.thoughtsGetImpl !== null) return state.thoughtsGetImpl(id);
        }
        return (id !== undefined ? state.thoughtsById[id] : undefined) ?? state.currentThought;
      },
      resolve: async () => [],
      findDuplicates: async () => [],
      focus: async () => {
        state.focusCalls += 1;
        return state.focusResponses.shift() ?? makeFocus(state.currentThought);
      },
      update: async (_n: string, _id: string, patch: any, version: number) => {
        state.updateCalls.push({ patch, version });
        return state.updateResult ?? makeThought({ ...state.currentThought, ...patch, version: version + 1 });
      },
    },
    types: {
      listTypeProperties: async (_n: string, _owner: string, typeId: string) => {
        // У другого типа другой набор свойств — панели обязаны пересобраться.
        return typeId === 'ty2' ? definitions.slice(0, 1) : definitions;
      },
      list: async () => state.thoughtTypes ?? [],
      listThoughtTypes: async () => state.thoughtTypes ?? [],
      listLinkTypes: async () => state.linkTypes,
    },
    properties: {
      get: async () => state.values,
      set: async (_n: string, _ot: string, _oid: string, key: string, value: unknown) => {
        state.setCalls.push({ key, value });
        return true;
      },
      remove: async (_n: string, _ot: string, _oid: string, key: string) => {
        state.removeCalls.push({ key });
        return true;
      },
      reorder: async () => undefined,
    },
    propertyRegistry: {
      list: async () => [
        { id: 'p-text', name: 'textProp', value_type: 'text', config: null, description: null },
        {
          id: 'p-multi',
          name: 'multiProp',
          value_type: 'text',
          config: { multiple: true },
          description: null,
        },
      ],
    },
    system: { openExternal: async () => ({ status: 'ok' }) },
    tasks: {
      list: async () => ({ items: state.taskItems, cursor: null, max_revision: 1 }),
      patch: async (_n: string, input: any) => {
        state.taskPatchCalls.push(input);
        return state.taskPatchResult ?? { results: [], revisions: [] };
      },
    },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    links: {
      get: async (_n: string, id: string) => {
        state.linksGets.push(id);
        if (state.linksGetImpl !== null) return state.linksGetImpl(id);
        return state.currentLink !== null && state.currentLink.id === id ? state.currentLink : null;
      },
      update: async (_n: string, id: string, patch: any, version: number) => {
        state.linkUpdateCalls.push({ patch, version });
        if (state.linkUpdateResult !== null) return state.linkUpdateResult;
        return makeLink(id, { ...state.currentLink, ...patch, version: version + 1 });
      },
    },
    linksApi: {},
    publications: { get: async () => null },
    history: { rotate: async () => undefined },
    trash: { list: async () => ({ items: [], total: 0 }) },
    networks: { list: async () => [], listMembers: async () => state.members },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

async function flush(ms = 0): Promise<void> {
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
}

/** Ждёт выполнения условия не дольше `timeoutMs` (шаг 10 мс). */
async function waitFor(cond: () => boolean, timeoutMs = 1500, label = 'waitFor'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(cond(), `не дождались: ${label}`);
}

function findClass(root: ShimElement, cls: string): ShimElement | null {
  if (root.className.split(/\s+/).includes(cls)) return root;
  for (const child of root.children) {
    const found = findClass(child, cls);
    if (found !== null) return found;
  }
  return null;
}

function findAllByClass(root: ShimElement, cls: string): ShimElement[] {
  const out: ShimElement[] = [];
  const walk = (node: ShimElement): void => {
    if (node.className.split(/\s+/).includes(cls)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

/**
 * Открыть контекстное меню строки свойства (реальный путь `contextmenu` на
 * ячейке имени) и нажать пункт по подписи — действия меню зовут серверные
 * операции ровно как у пользователя.
 */
function clickRowMenuItem(scrollBox: ShimElement, rowName: string, label: string): void {
  const cell = findAllByClass(scrollBox, 'prop-name-cell').find((node) =>
    node.textContent.includes(rowName),
  );
  assert.ok(cell !== undefined, `ячейка имени строки «${rowName}» найдена`);
  cell!.dispatchEvent({
    type: 'contextmenu',
    clientX: 10,
    clientY: 10,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  });
  const body = (globalThis as any).document.body as ShimElement;
  const item = body
    .findAll((node) => node.className.split(/\s+/).includes('menu-item'))
    .find((node) => node.textContent.includes(label));
  assert.ok(item !== undefined, `пункт меню «${label}» найден`);
  item!.dispatchEvent({ type: 'click', stopPropagation: () => undefined });
}

async function loadValueEditor(): Promise<any> {
  shimDom();
  installEtn();
  return import('../src/renderer/editor/value-editor.js');
}

function syntheticDefinition(valueType: string, config: any = null): any {
  return {
    value_type: valueType,
    config,
    required: false,
    default_value: null,
    key: 'syntheticProp',
    property_id: 'p-synthetic',
    allowed_opposite_type_ids: [],
  };
}

interface Mounted {
  host: ShimElement;
  scrollBox: ShimElement;
  store: any;
  editorInternals: any;
}

async function mountEditorHarness(
  activeTab: string,
  textValue: unknown = 'baseline',
  targetThought: any = null,
  focusThought: any = null,
  comments: any[] = [],
): Promise<Mounted> {
  state = freshState(activeTab, textValue);
  state.comments = comments;
  if (focusThought !== null) state.currentThought = focusThought;
  if (targetThought !== null) {
    state.values = state.values.map((v) => ({ ...v, owner_id: targetThought.id }));
  }
  shimDom();
  installEtn();

  const keymap = await import('../src/renderer/lib/keymap.js');
  const reg = await import('../src/renderer/lib/action-registry.js');
  keymap.keymapInternals.reset();
  reg.actionRegistryInternals.reset();
  reg.registerFieldActions();

  const { store } = await import('../src/renderer/state.js');
  const { mountEditor, editorInternals } = await import('../src/renderer/editor/editor.js');
  const resync = await import('../src/renderer/lib/layer-resync.js');
  const registry = await import('../src/renderer/lib/live/query-registry.js');
  const router = await import('../src/renderer/lib/live/event-router.js');
  const effects = await import('../src/renderer/realtime-effects.js');

  registry.resetQueryRegistry();
  resync.deactivateFocusQuery();
  resync.resetZoneOrderTrackingForTests();
  router.resetEventRouter();

  state.focusResponses = [makeFocus(state.currentThought), makeFocus(state.currentThought), makeFocus(state.currentThought)];
  store.update({
    networkId: NET,
    screen: 'workspace',
    focus: makeFocus(state.currentThought),
    thoughtTypes: [makeType('root', { is_root: true }), makeType('ty1'), makeType('ty2')],
    selectedLinkId: null,
    editorTarget:
      targetThought === null
        ? null
        : { kind: 'thought', id: targetThought.id, thought: targetThought },
    structuresActiveThought: targetThought,
    structuresActiveThoughtId: targetThought === null ? null : targetThought.id,
    collapsedGroups: {},
    showInactive: true,
    editorPosition: 'right',
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
  } as any);

  const host = new ShimElement('div');
  resync.activateFocusQuery(NET, FOCUS);
  mountEditor(host as unknown as HTMLElement);
  await flush(30);
  await flush(30);
  // `activeTabLoaded` — модульный флаг: сохранённое предпочтение читается один
  // раз за жизнь модуля (первый тест файла). Для последующих монтирований
  // нужную вкладку открываем штатным путём: активная вкладка — модульное
  // состояние редактора и переживает монтирование (после «Свойств» «главная»
  // осталась бы на «Свойствах», и `.md-field` не построен).
  editorInternals.activateTab(activeTab as any);
  await flush(30);
  await flush(30);

  (globalThis as any).__etnTestModules = { router, effects, resync, store };
  return { host, scrollBox: host.children[1] as ShimElement, store, editorInternals };
}

function routeEvent(type: string, data: Record<string, unknown>, seq: number): void {
  const mods = (globalThis as any).__etnTestModules as {
    router: any;
    effects: any;
  };
  const evt: any = {
    seq,
    network_id: NET,
    type,
    occurred_at: new Date().toISOString(),
    data,
  };
  mods.router.routeRealtimeEvent(evt, { networkId: NET });
  mods.effects.applyDerivedRealtime(evt);
}

/** Текст всех узлов поддерева — для проверки содержимого шапки связи. */
function collectText(node: ShimElement, out: string[] = []): string[] {
  if (node.textContent !== '') out.push(node.textContent);
  for (const child of node.children) collectText(child, out);
  return out;
}

/** Первый элемент-потомок с точным тегом (обход, не селектор шима). */
function firstByTag(root: ShimElement, tag: string): ShimElement | null {
  if (root.tagName.toLowerCase() === tag) return root;
  for (const child of root.children) {
    const found = firstByTag(child, tag);
    if (found !== null) return found;
  }
  return null;
}

/** Показать редактор связи l1 (тип `la`, активна) в изолированном store. */
async function mountLinkEditorHarness(
  activeTab: string = 'main',
  link: any = null,
): Promise<Mounted> {
  state = freshState(activeTab);
  state.currentLink = link ?? makeLink('l1', { type_id: 'la', active: true, version: 1 });
  state.linkTypes = [
    makeLinkType('root', { is_root: true }),
    makeLinkType('la', { parent_id: 'root' }),
    makeLinkType('lb', { parent_id: 'root' }),
  ];
  shimDom();
  installEtn();

  const keymap = await import('../src/renderer/lib/keymap.js');
  const reg = await import('../src/renderer/lib/action-registry.js');
  keymap.keymapInternals.reset();
  reg.actionRegistryInternals.reset();
  reg.registerFieldActions();

  const { store } = await import('../src/renderer/state.js');
  const { mountEditor, editorInternals } = await import('../src/renderer/editor/editor.js');
  const resync = await import('../src/renderer/lib/layer-resync.js');
  const registry = await import('../src/renderer/lib/live/query-registry.js');
  const router = await import('../src/renderer/lib/live/event-router.js');
  const effects = await import('../src/renderer/realtime-effects.js');

  registry.resetQueryRegistry();
  resync.deactivateFocusQuery();
  resync.resetZoneOrderTrackingForTests();
  router.resetEventRouter();

  state.focusResponses = [makeFocus(state.currentThought)];
  store.update({
    networkId: NET,
    screen: 'workspace',
    focus: makeFocus(state.currentThought),
    thoughtTypes: [makeType('root', { is_root: true }), makeType('ty1'), makeType('ty2')],
    linkTypes: state.linkTypes,
    selectedLinkId: 'l1',
    editorTarget: { kind: 'link', id: 'l1', link: state.currentLink },
    structuresActiveThought: null,
    structuresActiveThoughtId: null,
    collapsedGroups: {},
    showInactive: true,
    editorPosition: 'right',
    rtStatus: 'connected',
    rtStatusByNetwork: { [NET]: 'connected' },
  } as any);

  const host = new ShimElement('div');
  mountEditor(host as unknown as HTMLElement);
  await flush(30);
  await flush(30);
  // Активная вкладка — модульное состояние редактора и переживает
  // монтирование: открываем нужную штатным путём (как в mountEditorHarness).
  editorInternals.activateTab(activeTab as any);
  await flush(30);
  await flush(30);
  (globalThis as any).__etnTestModules = { router, effects, resync, store };
  return { host, scrollBox: host.children[1] as ShimElement, store, editorInternals };
}

describe('e75e66c8: обновление той же сущности не пересобирает поля редактора', () => {
  it('внешнее thought.updated обновляет шапку на месте (узлы шапки и заголовка живы)', async () => {
    const { scrollBox, store } = await mountEditorHarness('main');
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    const field0 = scrollBox.querySelector('.md-field');
    assert.ok(header0 !== null && title0 !== null && field0 !== null, 'шапка и поле комментария построены');

    const updated = makeThought({ title: 'External', version: 2 });
    state.currentThought = updated;
    state.focusResponses = [makeFocus(updated), makeFocus(updated)];
    routeEvent('thought.updated', { id: FOCUS, version: 2, changes: { title: 'External' } }, 10);
    await flush(320);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields');
    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    const field1 = scrollBox.querySelector('.md-field');
    assert.equal(store.state.focus?.focused?.version, 2, 'фокус получил новую версию');
    assert.equal(store.state.focus?.focused?.title, 'External', 'фокус получил новое название');
    assert.equal(title1?.value, 'External', 'поле заголовка показывает внешнее значение');
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана');
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
    assert.ok(field1 === field0, 'поле комментария не пересоздано');
  });

  it('локальное сохранение заголовка обновляет шапку на месте (узлы живы)', async () => {
    const { scrollBox, store } = await mountEditorHarness('main');
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(header0 !== null && title0 !== null, 'шапка построена');

    const saved = makeThought({ title: 'Local', version: 2 });
    state.updateResult = saved;
    state.currentThought = saved;
    state.focusResponses = [makeFocus(saved), makeFocus(saved)];

    title0.value = 'Local';
    title0.emit('blur', {});
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.updateCalls.map((c) => c.patch),
      [{ title: 'Local' }],
      'заголовок сохранён одним PATCH',
    );
    const header1 = scrollBox.querySelector('.editor-fields');
    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.equal(store.state.focus?.focused?.version, 2, 'фокус получил новую версию');
    assert.equal(title1?.value, 'Local', 'поле показывает сохранённое значение');
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана при локальном сохранении');
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
  });

  it('смена типа мысли пересобирает шапку и типозависимые вкладки', async () => {
    const { scrollBox, store, editorInternals } = await mountEditorHarness('properties');
    const header0 = scrollBox.querySelector('.editor-fields');
    assert.ok(header0 !== null, 'шапка построена');
    const buildsBefore = editorInternals.paneBuildCount('properties');
    assert.equal(buildsBefore, 1, 'вкладка «Свойства» построена при монтировании');

    const changed = makeThought({ type_id: 'ty2', version: 2 });
    state.currentThought = changed;
    store.update({ focus: makeFocus(changed) } as any);
    await flush(60);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields');
    assert.ok(header1 !== header0, 'смена типа обязана пересобрать шапку');
    assert.equal(
      editorInternals.paneBuildCount('properties'),
      buildsBefore + 1,
      'смена типа обязана пересобрать типозависимую вкладку «Свойства»',
    );
  });

  it('внешнее property-value.set обновляет значение на месте: tr, ячейка имени и input живы', async () => {
    const { scrollBox } = await mountEditorHarness('properties');
    const propsTab = scrollBox.querySelector('.properties-tab');
    assert.ok(propsTab !== null, 'вкладка «Свойства» построена');
    const findTextRow = (): ShimElement =>
      propsTab!.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('textProp'),
      ) as ShimElement;
    const findMultiRow = (): ShimElement =>
      propsTab!.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('multiProp'),
      ) as ShimElement;
    const tr0 = findTextRow();
    const nameCell0 = tr0.querySelector('.prop-name-cell') as ShimElement;
    const input0 = tr0.querySelector('.prop-editor') as ShimElement;
    const multiTr0 = findMultiRow();
    const multiNameCell0 = multiTr0.querySelector('.prop-name-cell') as ShimElement;
    const multiInput0 = multiTr0.querySelector('.value-chips-input') as ShimElement;
    assert.ok(input0 !== null && multiInput0 !== null, 'поля значений построены');
    assert.equal(nameCell0.textContent, 'textProp', 'ячейка имени построена');

    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: 'external-new' } : v,
    );
    routeEvent(
      'property-value.set',
      {
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: 'external-new',
      },
      50,
    );
    await flush(320);
    await flush(80);

    const tr1 = findTextRow();
    const nameCell1 = tr1.querySelector('.prop-name-cell') as ShimElement;
    const input1 = tr1.querySelector('.prop-editor') as ShimElement;
    const multiTr1 = findMultiRow();
    assert.equal(input1?.value, 'external-new', 'значение обновлено');
    assert.ok(tr1 === tr0, 'строка tr — тот же узел');
    assert.ok(nameCell1 === nameCell0, 'ячейка имени — тот же узел');
    assert.ok(input1 === input0, 'input значения — тот же узел');
    assert.ok(multiTr1 === multiTr0, 'соседняя строка tr не тронута');
    assert.ok(
      multiTr1.querySelector('.prop-name-cell') === multiNameCell0,
      'ячейка имени соседней строки не тронута',
    );
    assert.ok(
      multiTr1.querySelector('.value-chips-input') === multiInput0,
      'input соседней строки не тронут',
    );
  });

  it('локальная запись значения (blur + эхо) сохраняет узел значения и строку', async () => {
    const { scrollBox } = await mountEditorHarness('properties');
    const propsTab = scrollBox.querySelector('.properties-tab');
    assert.ok(propsTab !== null, 'вкладка «Свойства» построена');
    const findTextRow = (): ShimElement =>
      propsTab!.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('textProp'),
      ) as ShimElement;
    const tr0 = findTextRow();
    const nameCell0 = tr0.querySelector('.prop-name-cell') as ShimElement;
    const input0 = tr0.querySelector('.prop-editor') as ShimElement;
    assert.ok(input0 !== null, 'поле значения построено');

    input0.value = 'local-new';
    input0.emit('blur', { relatedTarget: null });
    await flush(40);
    assert.deepEqual(
      state.setCalls.map((c) => ({ key: c.key, value: c.value })),
      [{ key: 'textProp', value: 'local-new' }],
      'blur записал значение',
    );

    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: 'local-new' } : v,
    );
    routeEvent(
      'property-value.set',
      {
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: 'local-new',
      },
      51,
    );
    await flush(320);
    await flush(80);

    const tr1 = findTextRow();
    const nameCell1 = tr1.querySelector('.prop-name-cell') as ShimElement;
    const input1 = tr1.querySelector('.prop-editor') as ShimElement;
    assert.equal(input1?.value, 'local-new', 'значение — сохранённое');
    assert.ok(tr1 === tr0, 'строка tr — тот же узел');
    assert.ok(nameCell1 === nameCell0, 'ячейка имени — тот же узел');
    assert.ok(input1 === input0, 'input значения — тот же узел');
  });

  it('фокус и недописанный черновик не затираются внешним обновлением', async () => {
    const { scrollBox } = await mountEditorHarness('properties');
    const propsTab = scrollBox.querySelector('.properties-tab');
    assert.ok(propsTab !== null, 'вкладка «Свойства» построена');
    const findTextRow = (): ShimElement =>
      propsTab!.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('textProp'),
      ) as ShimElement;
    const tr0 = findTextRow();
    const input0 = tr0.querySelector('.prop-editor') as ShimElement;
    assert.ok(input0 !== null, 'поле значения построено');

    input0.focus();
    input0.value = 'draft';
    assert.ok((globalThis as any).document.activeElement === input0, 'фокус в поле значения');

    // Внешнее обновление пришло, пока пользователь не дописал значение.
    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: 'external-new' } : v,
    );
    routeEvent(
      'property-value.set',
      {
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: 'external-new',
      },
      60,
    );
    await flush(320);
    await flush(80);

    const tr1 = findTextRow();
    const input1 = tr1.querySelector('.prop-editor') as ShimElement;
    assert.ok(tr1 === tr0, 'строка tr не тронута');
    assert.ok(input1 === input0, 'input значения — тот же узел, фокус не потерян');
    assert.ok((globalThis as any).document.activeElement === input1, 'фокус остался в поле');
    assert.equal(input1.value, 'draft', 'недописанный черновик не затёрт внешним значением');
  });

  it('черновик заголовка и фокус не затираются внешним thought.updated', async () => {
    const { scrollBox, store } = await mountEditorHarness('main');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(title0 !== null, 'поле заголовка построено');
    title0.focus();
    title0.value = 'Draft title';
    title0.emit('input', {});
    assert.ok((globalThis as any).document.activeElement === title0, 'фокус в заголовке');

    const updated = makeThought({ title: 'External title', version: 2 });
    state.currentThought = updated;
    state.focusResponses = [makeFocus(updated), makeFocus(updated)];
    routeEvent(
      'thought.updated',
      { id: FOCUS, version: 2, changes: { title: 'External title' } },
      70,
    );
    await flush(320);
    await flush(80);

    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
    assert.equal(title1.value, 'Draft title', 'черновик заголовка не затёрт внешним значением');
    assert.ok(
      (globalThis as any).document.activeElement === title1,
      'фокус остался в поле заголовка',
    );
    assert.equal(store.state.focus?.focused?.title, 'External title', 'версия мысли обновлена');
  });

  it('черновик синонимов и фокус не затираются внешним thought.updated', async () => {
    const { scrollBox } = await mountEditorHarness('main');
    const synonyms0 = scrollBox.querySelector('.synonyms-input') as ShimElement;
    assert.ok(synonyms0 !== null, 'поле синонимов построено');
    synonyms0.focus();
    synonyms0.value = 'draftSyn';
    synonyms0.emit('input', {});
    assert.ok((globalThis as any).document.activeElement === synonyms0, 'фокус в синонимах');

    const updated = makeThought({ synonyms: ['externalSyn'], version: 2 });
    state.currentThought = updated;
    state.focusResponses = [makeFocus(updated), makeFocus(updated)];
    routeEvent(
      'thought.updated',
      { id: FOCUS, version: 2, changes: { synonyms: ['externalSyn'] } },
      71,
    );
    await flush(320);
    await flush(80);

    const synonyms1 = scrollBox.querySelector('.synonyms-input') as ShimElement;
    assert.ok(synonyms1 === synonyms0, 'поле синонимов — тот же узел');
    assert.equal(synonyms1.value, 'draftSyn', 'черновик синонимов не затёрт внешним значением');
    assert.ok(
      (globalThis as any).document.activeElement === synonyms1,
      'фокус остался в поле синонимов',
    );
  });

  it('clear-кнопка text-свойства синхронна после внешнего property-value.set (пусто ↔ значение)', async () => {
    const { scrollBox } = await mountEditorHarness('properties', '');
    const propsTab = scrollBox.querySelector('.properties-tab');
    assert.ok(propsTab !== null, 'вкладка «Свойства» построена');
    const findTextRow = (): ShimElement =>
      propsTab!.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('textProp'),
      ) as ShimElement;
    const tr0 = findTextRow();
    const input0 = tr0.querySelector('.prop-editor') as ShimElement;
    const clear0 = tr0.querySelector('.ui-clearable-btn') as ShimElement;
    assert.ok(input0 !== null && clear0 !== null, 'поле и «✕» построены');
    assert.equal(input0.value, '');
    assert.equal(clear0.hidden, true, 'у пустого поля «✕» скрыта');

    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: 'external-new' } : v,
    );
    routeEvent(
      'property-value.set',
      {
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: 'external-new',
      },
      80,
    );
    await flush(320);
    await flush(80);

    const tr1 = findTextRow();
    const input1 = tr1.querySelector('.prop-editor') as ShimElement;
    const clear1 = tr1.querySelector('.ui-clearable-btn') as ShimElement;
    assert.ok(input1 === input0, 'input значения — тот же узел');
    assert.ok(clear1 === clear0, 'кнопка очистки — тот же узел');
    assert.equal(input1.value, 'external-new', 'значение обновлено');
    assert.equal(clear1.hidden, false, 'у непустого поля «✕» видима');

    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: null } : v,
    );
    routeEvent(
      'property-value.set',
      {
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: null,
      },
      81,
    );
    await flush(320);
    await flush(80);

    const tr2 = findTextRow();
    const input2 = tr2.querySelector('.prop-editor') as ShimElement;
    const clear2 = tr2.querySelector('.ui-clearable-btn') as ShimElement;
    assert.ok(input2 === input0, 'input значения — тот же узел после очистки');
    assert.ok(clear2 === clear0, 'кнопка очистки — тот же узел после очистки');
    assert.equal(input2.value, '');
    assert.equal(clear2.hidden, true, 'после очистки «✕» скрыта');
  });
  it('внешнее thought.updated обновляет шапку цели-снимка editorTarget на месте', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    const field0 = scrollBox.querySelector('.md-field');
    assert.ok(header0 !== null && title0 !== null && field0 !== null, 'шапка цели построена');
    assert.equal(title0.value, 'TargetOld', 'поле заголовка показывает снимок цели');

    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { title: 'TargetNew' } }, 20);
    await flush(320);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields');
    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    const field1 = scrollBox.querySelector('.md-field');
    assert.equal(store.state.editorTarget?.thought?.title, 'TargetNew', 'снимок цели обновлён');
    assert.equal(store.state.editorTarget?.thought?.version, 2, 'версия снимка цели продвинулась');
    assert.equal(title1?.value, 'TargetNew', 'поле заголовка показывает внешнее название');
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана');
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
    assert.ok(field1 === field0, 'поле комментария не пересоздано');
  });

  it('внешняя пометка корзины цели-снимка доходит до шапки (title-strike)', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(header0 !== null && title0 !== null, 'шапка цели построена');

    routeEvent(
      'thought.updated',
      { id: TARGET, version: 2, changes: { marked_for_deletion: true } },
      21,
    );
    await flush(60);
    await flush(60);

    assert.equal(
      store.state.editorTarget?.thought?.marked_for_deletion,
      true,
      'пометка корзины в снимке',
    );
    assert.equal(store.state.editorTarget?.thought?.version, 2, 'версия снимка продвинулась');
    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
    assert.ok(title1.className.split(/\s+/).includes('title-strike'), 'заголовок зачёркнут');
  });

  it('черновик заголовка цели-снимка не затирается внешним thought.updated', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(title0 !== null, 'поле заголовка построено');
    title0.focus();
    title0.value = 'Draft target';
    title0.emit('input', {});

    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { title: 'TargetNew' } }, 22);
    await flush(60);
    await flush(60);

    const title1 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.ok(title1 === title0, 'поле заголовка — тот же узел');
    assert.equal(title1.value, 'Draft target', 'черновик заголовка не затёрт');
    assert.ok((globalThis as any).document.activeElement === title1, 'фокус остался в поле');
    assert.equal(store.state.editorTarget?.thought?.version, 2, 'версия снимка цели продвинулась');
  });

  it('внешняя смена типа цели-снимка пересобирает шапку и типозависимые вкладки', async () => {
    const target = makeTargetThought();
    const { scrollBox, editorInternals, store } = await mountEditorHarness(
      'properties',
      'baseline',
      target,
    );
    const header0 = scrollBox.querySelector('.editor-fields');
    assert.ok(header0 !== null, 'шапка цели построена');
    assert.ok(
      scrollBox.querySelector('.properties-tab') !== null,
      'вкладка «Свойства» построена при монтировании',
    );
    const buildsBefore = editorInternals.paneBuildCount('properties');

    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { type_id: 'ty2' } }, 23);
    await flush(60);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields');
    assert.equal(store.state.editorTarget?.thought?.type_id, 'ty2', 'тип снимка цели обновлён');
    assert.ok(header1 !== header0, 'смена типа пересобирает шапку');
    assert.equal(
      editorInternals.paneBuildCount('properties'),
      buildsBefore + 1,
      'смена типа перечитывает типозависимую вкладку «Свойства»',
    );
  });
});

describe('e75e66c8: updateValueEditor — все апдейтеры и clear-кнопка', () => {
  it('text (scalar): пусто → значение → пусто, input тот же, «✕» синхронна', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('text'),
      value: '',
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'prop-editor') as ShimElement;
    const clear = findClass(root, 'ui-clearable-btn') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true, 'пустое поле — «✕» скрыта');
    assert.equal(updateValueEditor(root, 'new-value'), true, 'апдейтер зарегистрирован');
    assert.equal(input.value, 'new-value', 'значение обновлено');
    assert.equal(clear.hidden, false, 'непустое поле — «✕» видима');
    assert.ok(findClass(root, 'prop-editor') === input, 'input — тот же узел');
    assert.ok(findClass(root, 'ui-clearable-btn') === clear, 'кнопка «✕» — тот же узел');
    assert.equal(updateValueEditor(root, ''), true, 'повторный апдейт');
    assert.equal(input.value, '');
    assert.equal(clear.hidden, true, 'очистка — «✕» снова скрыта');
  });

  it('text (config.options): значение обновляет поле и «✕» в строке с кнопкой ▾', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('text', { options: ['alpha', 'beta'] }),
      value: '',
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'prop-editor') as ShimElement;
    const clear = findClass(root, 'ui-clearable-btn') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true);
    assert.equal(updateValueEditor(root, 'alpha'), true, 'апдейтер зарегистрирован');
    assert.equal(input.value, 'alpha');
    assert.equal(clear.hidden, false, '«✕» синхронизирована');
    assert.ok(findClass(root, 'prop-editor') === input, 'input — тот же узел');
  });

  it('url: значение обновляет поле и «✕» в строке с кнопкой «Открыть»', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('url'),
      value: '',
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'prop-editor') as ShimElement;
    const clear = findClass(root, 'ui-clearable-btn') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true);
    assert.equal(updateValueEditor(root, 'https://example.test'), true, 'апдейтер зарегистрирован');
    assert.equal(input.value, 'https://example.test');
    assert.equal(clear.hidden, false, '«✕» синхронизирована');
    assert.ok(findClass(root, 'prop-editor') === input, 'input — тот же узел');
  });

  it('text (multiple): чипы меняются, input добавления тот же', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('text', { multiple: true }),
      value: 'one',
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'value-chips-input') as ShimElement;
    assert.ok(input !== null, 'поле добавления построено');
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 1, 'один чип');
    // Легаси-скаляр множественного text — одно значение (0.17.3, ошибка 328189e2):
    // по запятой не делим, хранимый массив — отдельные чипы.
    assert.equal(updateValueEditor(root, 'one, two'), true, 'апдейтер зарегистрирован');
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 1, 'легаси-строка — один чип');
    assert.equal(updateValueEditor(root, ['one', 'two']), true, 'массив — апдейтер зарегистрирован');
    const chips = findAllByClass(root, 'prop-ref-cloud');
    assert.equal(chips.length, 2, 'два чипа');
    assert.ok(chips.some((chip) => (chip.textContent ?? '').includes('two')), 'новый чип на месте');
    assert.ok(findClass(root, 'value-chips-input') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, null), true, 'очистка значения');
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 0, 'чипы убраны');
    assert.ok(findClass(root, 'value-chips-input') === input, 'input — тот же узел после очистки');
  });

  it('number: значение меняет input и «✕», затем очистка', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('number'),
      value: null,
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'prop-editor') as ShimElement;
    const clear = findClass(root, 'ui-clearable-btn') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(input.value, '');
    assert.equal(clear.hidden, true, 'пустое поле — «✕» скрыта');
    assert.equal(updateValueEditor(root, 42), true, 'апдейтер зарегистрирован');
    assert.equal(input.value, '42');
    assert.equal(clear.hidden, false, 'непустое поле — «✕» видима');
    assert.ok(findClass(root, 'prop-editor') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, null), true, 'очистка значения');
    assert.equal(input.value, '');
    assert.equal(clear.hidden, true, 'после очистки «✕» скрыта');
  });

  it('date: значение меняет input и «✕», затем очистка', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('date'),
      value: null,
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'prop-editor') as ShimElement;
    const clear = findClass(root, 'ui-clearable-btn') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(input.value, '');
    assert.equal(clear.hidden, true, 'пустое поле — «✕» скрыта');
    assert.equal(updateValueEditor(root, '2026-12-19'), true, 'апдейтер зарегистрирован');
    assert.equal(input.value, '2026-12-19');
    assert.equal(clear.hidden, false, 'непустое поле — «✕» видима');
    assert.ok(findClass(root, 'prop-editor') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, null), true, 'очистка значения');
    assert.equal(input.value, '');
    assert.equal(clear.hidden, true, 'после очистки «✕» скрыта');
  });

  it('bool: checkbox и трёхзначный select обновляются на месте', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const check = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('bool'),
      value: false,
      save: async () => true,
    }) as unknown as ShimElement;
    assert.equal(updateValueEditor(check, true), true, 'checkbox: апдейтер зарегистрирован');
    assert.equal(check.checked, true, 'checkbox включён');
    assert.equal(updateValueEditor(check, false), true, 'checkbox: повторный апдейт');
    assert.equal(check.checked, false, 'checkbox выключен');

    const select = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('bool'),
      value: null,
      boolTriState: true,
      save: async () => true,
    }) as unknown as ShimElement;
    const initial = select.value;
    assert.equal(updateValueEditor(select, true), true, 'select: апдейтер зарегистрирован');
    assert.notEqual(select.value, initial, 'значение select изменилось');
    assert.equal(updateValueEditor(select, null), true, 'select: очистка');
    assert.equal(select.value, initial, 'значение select вернулось к пустому');
  });

  it('link: чипы меняются, input тот же, угловая «✕» синхронна', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('link'),
      value: [],
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'link-value-add') as ShimElement;
    const corner = findClass(root, 'link-value-corner') as ShimElement;
    const clear = corner?.children.find((c) => c.textContent === '✕') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true, 'пустое значение — «✕» скрыта');
    assert.equal(
      updateValueEditor(root, [
        {
          link_id: 'l1',
          target_id: 't2',
          target_title: 'Target',
          target_type_id: null,
          comment: null,
        },
      ]),
      true,
      'апдейтер зарегистрирован',
    );
    const chips = findAllByClass(root, 'prop-ref-cloud');
    assert.equal(chips.length, 1, 'чип добавлен');
    assert.ok((chips[0]!.textContent ?? '').includes('Target'), 'подпись чипа обновлена');
    assert.equal(clear.hidden, false, 'непустое значение — «✕» видима');
    assert.ok(findClass(root, 'link-value-add') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, []), true, 'очистка значения');
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 0, 'чипы убраны');
    assert.equal(clear.hidden, true, 'после очистки «✕» скрыта');
  });

  it('cross_network_ref: чипы меняются, input тот же, «✕» синхронна', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const address = 'n:22222222-2222-4222-8222-222222222222#33333333-3333-4333-8333-333333333333';
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('cross_network_ref'),
      value: null,
      save: async () => true,
    }) as unknown as ShimElement;
    const input = findClass(root, 'cross-network-ref-add') as ShimElement;
    const corner = findClass(root, 'link-value-corner') as ShimElement;
    const clear = corner?.children.find((c) => c.textContent === '✕') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true, 'пустое значение — «✕» скрыта');
    assert.equal(updateValueEditor(root, address), true, 'апдейтер зарегистрирован');
    const chips = findAllByClass(root, 'cross-network-ref-chip');
    assert.equal(chips.length, 1, 'чип добавлен');
    assert.equal(clear.hidden, false, 'непустое значение — «✕» видима');
    assert.ok(findClass(root, 'cross-network-ref-add') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, null), true, 'очистка значения');
    assert.equal(findAllByClass(root, 'cross-network-ref-chip').length, 0, 'чипы убраны');
    assert.equal(clear.hidden, true, 'после очистки «✕» скрыта');
  });

  it('publication: чипы меняются, input тот же, «✕» синхронна', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditor();
    const pubId = '44444444-4444-4444-8444-444444444444';
    const root = buildValueEditor({
      networkId: NET,
      definition: syntheticDefinition('publication'),
      value: null,
      save: async () => true,
    }) as unknown as ShimElement;
    await flush(20);
    const input = findClass(root, 'entity-chip-input') as ShimElement;
    const corner = findClass(root, 'link-value-corner') as ShimElement;
    const clear = corner?.children.find((c) => c.textContent === '✕') as ShimElement;
    assert.ok(input !== null && clear !== null, 'поле и «✕» построены');
    assert.equal(clear.hidden, true, 'пустое значение — «✕» скрыта');
    assert.equal(updateValueEditor(root, pubId), true, 'апдейтер зарегистрирован');
    await flush(20);
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 1, 'чип добавлен');
    assert.equal(clear.hidden, false, 'непустое значение — «✕» видима');
    assert.ok(findClass(root, 'entity-chip-input') === input, 'input — тот же узел');
    assert.equal(updateValueEditor(root, null), true, 'очистка значения');
    await flush(20);
    assert.equal(findAllByClass(root, 'prop-ref-cloud').length, 0, 'чипы убраны');
    assert.equal(clear.hidden, true, 'после очистки «✕» скрыта');
  });
});

describe('e75e66c8: редактор связи — обновление на месте (11055e57)', () => {
  it('внешнее обновление reflectLinkUpdate: шапка на месте, узлы живы', async () => {
    const { scrollBox, store, editorInternals } = await mountLinkEditorHarness();
    const { reflectLinkUpdate } = await import('../src/renderer/editor/editor.js');
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo0 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const row0 = header0.querySelector('.ui-choice-row') as ShimElement;
    const checkbox0 = firstByTag(row0, 'input') as ShimElement;
    assert.ok(header0 !== null && combo0 !== null && checkbox0 !== null, 'шапка связи построена');
    const headerText0 = collectText(header0).join(' | ');
    assert.ok(headerText0.includes('la / la_back'), `шапка показывает тип связи «la»: ${headerText0}`);

    const updated = makeLink('l1', { type_id: 'la', active: false, version: 2 });
    state.currentLink = updated;
    reflectLinkUpdate(updated);
    await flush(60);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo1 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const checkbox1 = firstByTag(header1.querySelector('.ui-choice-row') as ShimElement, 'input') as ShimElement;
    assert.equal(store.state.editorTarget?.link?.version, 2, 'снимок связи в store обновлён');
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана');
    assert.ok(combo1 === combo0, 'поле типа связи — тот же узел');
    assert.ok(checkbox1 === checkbox0, 'флажок «актуально» — тот же узел');
    assert.equal((checkbox1 as any).checked, false, 'флажок показывает внешнее значение');
    // Отличие от мысли (в отчёт): внутреннее облачко типа в поле combo
    // перерисовывает `setValue` (entity-picker) даже при том же type_id —
    // узел чипа и его «✕» пересоздаются, корни шапки/поля/флажка живы.
    assert.ok(editorInternals.paneBuildCount('main') >= 1, 'вкладка «Комментарий» построена');
  });

  it('локальное сохранение «актуально» обновляет шапку на месте (узлы живы)', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo0 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const row0 = header0.querySelector('.ui-choice-row') as ShimElement;
    const checkbox0 = firstByTag(row0, 'input') as ShimElement;
    assert.ok(checkbox0 !== null, 'флажок «актуально» построен');

    checkbox0.checked = false;
    checkbox0.emit('change', {});
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.linkUpdateCalls,
      [{ patch: { active: false }, version: 1 }],
      'связь сохранена одним PATCH',
    );
    assert.equal(store.state.editorTarget?.link?.active, false, 'снимок связи в store обновлён');
    assert.equal(store.state.editorTarget?.link?.version, 2, 'версия связи продвинулась');
    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo1 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const checkbox1 = firstByTag(header1.querySelector('.ui-choice-row') as ShimElement, 'input') as ShimElement;
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана при локальном сохранении');
    assert.ok(combo1 === combo0, 'поле типа связи — тот же узел');
    assert.ok(checkbox1 === checkbox0, 'флажок — тот же узел');
    assert.equal((checkbox1 as any).checked, false, 'флажок показывает сохранённое значение');
  });

  it('у редактора связи нет вкладки «Свойства» (отличие от мысли)', async () => {
    const { editorInternals } = await import('../src/renderer/editor/editor.js');
    const propertiesBefore = editorInternals.paneBuildCount('properties');
    const { scrollBox } = await mountLinkEditorHarness();
    assert.equal(
      scrollBox.querySelectorAll('.editor-tab').length,
      3,
      'у связи три вкладки: Комментарий, Мысли, Метаданные',
    );
    assert.equal(
      editorInternals.paneBuildCount('properties'),
      propertiesBefore,
      'вкладка «Свойства» у связи не строится',
    );
    assert.ok(scrollBox.querySelector('.properties-tab') === null, 'таблицы свойств у связи нет');
  });

  it('кнопка «✕» облачка типа очищает тип связи и сохраняет его', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const clear = findClass(header0, 'st-f-clear-inline') as ShimElement;
    assert.ok(clear !== null, 'кнопка «✕» облачка типа построена');

    const cleared = makeLink('l1', { type_id: null, active: true, version: 2 });
    state.currentLink = cleared;
    state.linkUpdateResult = cleared;
    clear.emit('click', { stopPropagation: () => undefined });
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.linkUpdateCalls,
      [{ patch: { type_id: null }, version: 1 }],
      '«✕» сохраняет очистку типа связи',
    );
    assert.equal(store.state.editorTarget?.link?.type_id, null, 'тип связи очищен в store');
    assert.equal(store.state.editorTarget?.link?.version, 2, 'версия связи продвинулась');
    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    assert.ok(header1 !== header0, 'смена типа (la → без типа) пересобирает шапку');
  });

  it('смена типа связи внешним обновлением пересобирает шапку и показывает новый тип', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const { reflectLinkUpdate } = await import('../src/renderer/editor/editor.js');
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const updated = makeLink('l1', { type_id: 'lb', active: true, version: 2 });
    state.currentLink = updated;
    reflectLinkUpdate(updated);
    await flush(60);
    await flush(60);

    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    assert.equal(store.state.editorTarget?.link?.type_id, 'lb', 'снимок связи в store обновлён');
    assert.ok(header1 !== header0, 'смена типа связи пересобирает шапку');
    const headerText = collectText(header1).join(' | ');
    assert.ok(headerText.includes('lb / lb_back'), `шапка показывает новый тип: ${headerText}`);
  });

  it('внешнее link.updated (активность) обновляет шапку связи на месте', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo0 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const row0 = header0.querySelector('.ui-choice-row') as ShimElement;
    const checkbox0 = firstByTag(row0, 'input') as ShimElement;
    assert.ok(header0 !== null && combo0 !== null && checkbox0 !== null, 'шапка связи построена');
    assert.equal((checkbox0 as any).checked, true, 'исходно связь актуальна');

    routeEvent('link.updated', { id: 'l1', version: 2, changes: { active: false } }, 30);
    await flush(60);
    await flush(60);

    assert.equal(
      store.state.editorTarget?.link?.active,
      false,
      'снимок связи в store обновлён realtime-событием',
    );
    assert.equal(store.state.editorTarget?.link?.version, 2, 'версия снимка связи продвинулась');
    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const combo1 = scrollBox.querySelector('.entity-combo') as ShimElement;
    const checkbox1 = firstByTag(
      header1.querySelector('.ui-choice-row') as ShimElement,
      'input',
    ) as ShimElement;
    assert.ok(header1 === header0, 'шапка .editor-fields не пересоздана');
    assert.ok(combo1 === combo0, 'поле типа связи — тот же узел');
    assert.ok(checkbox1 === checkbox0, 'флажок «актуально» — тот же узел');
    assert.equal((checkbox1 as any).checked, false, 'флажок показывает внешнее значение');
  });

  it('внешняя смена типа связи через link.updated пересобирает шапку и показывает новый тип', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;

    routeEvent('link.updated', { id: 'l1', version: 2, changes: { type_id: 'lb' } }, 31);
    await flush(60);
    await flush(60);

    assert.equal(store.state.editorTarget?.link?.type_id, 'lb', 'тип связи в снимке store обновлён');
    assert.equal(store.state.editorTarget?.link?.version, 2, 'версия снимка связи продвинулась');
    const header1 = scrollBox.querySelector('.editor-fields') as ShimElement;
    assert.ok(header1 !== header0, 'смена типа связи пересобирает шапку');
    const headerText = collectText(header1).join(' | ');
    assert.ok(headerText.includes('lb / lb_back'), `шапка показывает новый тип: ${headerText}`);
  });
});

describe('5e2ea541: ветки applyRealtimeToEditorTarget удержаны постоянными тестами', () => {
  it('устаревшее thought.updated (version <= снимка) игнорируется', async () => {
    const target = makeTargetThought({ version: 3, title: 'Current' });
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    assert.equal((scrollBox.querySelector('.editor-title-input') as ShimElement).value, 'Current');
    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { title: 'Stale' } }, 60);
    await flush(60);
    await flush(60);
    assert.equal(store.state.editorTarget?.thought?.version, 3, 'версия снимка не откатилась');
    assert.equal(store.state.editorTarget?.thought?.title, 'Current', 'заголовок снимка не откатился');
    assert.equal((scrollBox.querySelector('.editor-title-input') as ShimElement).value, 'Current');
  });

  it('событие чужой сети не трогает снимок (и через роутер, и в обход ctx)', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    const mods = (globalThis as any).__etnTestModules;
    const evt: any = {
      seq: 70,
      network_id: 'n2',
      type: 'thought.updated',
      occurred_at: new Date().toISOString(),
      data: { id: TARGET, version: 2, changes: { title: 'Foreign' } },
    };
    mods.router.routeRealtimeEvent(evt, { networkId: NET });
    mods.router.routeRealtimeEvent(evt);
    mods.effects.applyDerivedRealtime(evt);
    await flush(60);
    await flush(60);
    assert.equal(store.state.editorTarget?.thought?.version, 1, 'версия снимка не изменилась');
    assert.equal(store.state.editorTarget?.thought?.title, 'TargetOld', 'заголовок снимка не изменился');
    assert.equal((scrollBox.querySelector('.editor-title-input') as ShimElement).value, 'TargetOld');
  });

  it('parent_id из changes не попадает в снимок мысли', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    routeEvent(
      'thought.updated',
      { id: TARGET, version: 2, changes: { title: 'Moved', parent_id: 'pX' } },
      61,
    );
    await flush(60);
    await flush(60);
    const snap = store.state.editorTarget?.thought;
    assert.equal(snap?.title, 'Moved');
    assert.equal(snap?.version, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(snap, 'parent_id'), false, 'parent_id отброшен');
    assert.equal((scrollBox.querySelector('.editor-title-input') as ShimElement).value, 'Moved');
  });

  it('устаревшее link.updated (version <= снимка) игнорируется', async () => {
    const { scrollBox, store } = await mountLinkEditorHarness();
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const row0 = header0.querySelector('.ui-choice-row') as ShimElement;
    const checkbox0 = firstByTag(row0, 'input') as ShimElement;
    assert.equal((checkbox0 as any).checked, true, 'исходно связь актуальна');
    routeEvent('link.updated', { id: 'l1', version: 1, changes: { active: false } }, 62);
    await flush(60);
    await flush(60);
    assert.equal(store.state.editorTarget?.link?.active, true, 'активность связи не откатилась');
    assert.equal(store.state.editorTarget?.link?.version, 1);
    assert.equal((checkbox0 as any).checked, true, 'флажок не изменился');
  });

  it('внешнее thought.updated обновляет и structuresActiveThought той же мысли', async () => {
    const target = makeTargetThought();
    const { scrollBox, store } = await mountEditorHarness('main', 'baseline', target);
    assert.equal(store.state.structuresActiveThought?.id, TARGET);
    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { title: 'BothNew' } }, 63);
    await flush(60);
    await flush(60);
    assert.equal(store.state.editorTarget?.thought?.title, 'BothNew', 'снимок цели обновлён');
    assert.equal(store.state.structuresActiveThought?.title, 'BothNew', 'structuresActiveThought обновлён');
    assert.equal(store.state.structuresActiveThought?.version, 2);
    assert.equal((scrollBox.querySelector('.editor-title-input') as ShimElement).value, 'BothNew');
  });
});

/** Снимок узлов вкладки «Метаданные» для проверки обновления на месте. */
interface MetadataSnapshot {
  tab: ShimElement;
  block: ShimElement;
  labels: ShimElement[];
  values: ShimElement[];
}

function readMetadata(scrollBox: ShimElement): MetadataSnapshot {
  const tab = scrollBox.querySelector('.metadata-tab') as ShimElement | null;
  assert.ok(tab !== null, 'вкладка «Метаданные» построена');
  const block = tab.querySelector('.metadata-block') as ShimElement | null;
  assert.ok(block !== null, 'блок метаданных построен');
  const labels = findAllByClass(block, 'metadata-field-label');
  const values = findAllByClass(block, 'metadata-field-value');
  assert.equal(labels.length, 4, 'четыре подписи строк метаданных');
  assert.equal(values.length, 4, 'четыре значения строк метаданных');
  return { tab, block, labels, values };
}

describe('46867a36: вкладка «Метаданные» обновляется после локального сохранения на месте', () => {
  const OLD_MS = Date.UTC(2026, 0, 1, 10, 0, 0);
  const NEW_MS = Date.UTC(2026, 0, 1, 11, 30, 45);
  const OLD_ISO = new Date(OLD_MS).toISOString();
  const NEW_ISO = new Date(NEW_MS).toISOString();

  it('цель из фокуса: сохранение заголовка обновляет время и автора, узлы живы', async () => {
    const baseThought = makeThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время изменения');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор изменения');
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    const saved = makeThought({
      title: 'LocalMeta',
      version: 2,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    state.updateResult = saved;
    state.currentThought = saved;
    state.focusResponses = [makeFocus(saved), makeFocus(saved)];
    title0.value = 'LocalMeta';
    title0.emit('blur', {});
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.updateCalls.map((c) => c.patch),
      [{ title: 'LocalMeta' }],
      'заголовок сохранён',
    );
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(
      after.labels.length === before.labels.length &&
        after.labels.every((node, i) => node === before.labels[i]),
      'подписи строк — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
    assert.equal(store.state.focus?.focused?.updated_by, 'u2', 'фокус получил свежего автора');
  });

  it('цель-снимок editorTarget: сохранение заголовка обновляет метаданные на месте', async () => {
    const target = makeTargetThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время цели');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор цели');
    const header0 = scrollBox.querySelector('.editor-fields');
    const title0 = scrollBox.querySelector('.editor-title-input') as ShimElement;
    assert.equal(title0.value, 'TargetOld', 'поле заголовка показывает снимок цели');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    const saved = makeTargetThought({
      title: 'TargetSaved',
      version: 2,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    state.updateResult = saved;
    title0.value = 'TargetSaved';
    title0.emit('blur', {});
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.updateCalls.map((c) => c.patch),
      [{ title: 'TargetSaved' }],
      'заголовок цели сохранён',
    );
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u2', 'снимок цели получил автора');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время цели обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор цели обновлён');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('редактор связи: сохранение «актуально» обновляет метаданные связи на месте', async () => {
    const link = makeLink('l1', {
      type_id: 'la',
      active: true,
      version: 1,
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountLinkEditorHarness('metadata', link);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время связи');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор связи');
    const header0 = scrollBox.querySelector('.editor-fields') as ShimElement;
    const row0 = header0.querySelector('.ui-choice-row') as ShimElement;
    const checkbox0 = firstByTag(row0, 'input') as ShimElement;
    assert.ok(checkbox0 !== null, 'флажок «актуально» построен');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    state.linkUpdateResult = makeLink('l1', {
      type_id: 'la',
      active: false,
      version: 2,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    checkbox0.checked = false;
    checkbox0.emit('change', {});
    await flush(60);
    await flush(60);

    assert.deepEqual(
      state.linkUpdateCalls,
      [{ patch: { active: false }, version: 1 }],
      'связь сохранена одним PATCH',
    );
    assert.equal(store.state.editorTarget?.link?.updated_by, 'u2', 'снимок связи получил автора');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время связи обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор связи обновлён');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка связи не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('смена типа мысли: метаданные обновляются на месте, типозависимые вкладки пересобираются штатно', async () => {
    const baseThought = makeThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    state.updateResult = makeThought({
      type_id: 'ty2',
      version: 2,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    state.currentThought = state.updateResult;
    state.focusResponses = [
      makeFocus(state.updateResult),
      makeFocus(state.updateResult),
      makeFocus(state.updateResult),
    ];
    const ok = await editorInternals.saveThought({ type_id: 'ty2' } as any);
    await flush(60);
    await flush(60);

    assert.equal(ok, true, 'смена типа сохранена');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.block === before.block, 'блок метаданных пережил смену типа');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(
      scrollBox.querySelector('.editor-fields') !== header0,
      'шапка пересобрана сменой типа',
    );
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась сменой типа',
    );
  });

  it('локальная запись значения свойства обновляет метаданные; строки свойств и шапка живы', async () => {
    const baseThought = makeThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время изменения');
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('properties');
    await flush(30);
    await flush(30);
    const propsTab = scrollBox.querySelector('.properties-tab') as ShimElement;
    assert.ok(propsTab !== null, 'вкладка «Свойства» построена');
    const findTextRow = (): ShimElement =>
      propsTab.querySelectorAll('tr').find((r: any) =>
        (r.querySelector('.prop-name-cell')?.textContent ?? '').includes('textProp'),
      ) as ShimElement;
    const tr0 = findTextRow();
    const nameCell0 = tr0.querySelector('.prop-name-cell') as ShimElement;
    const input0 = tr0.querySelector('.prop-editor') as ShimElement;
    assert.ok(input0 !== null, 'поле значения построено');

    // Сервер после `touchOwner` отдаёт свежее авторство при той же версии
    // мысли (REST записи значения возвращает только значение).
    state.currentThought = makeThought({
      ...baseThought,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    state.values = state.values.map((v) =>
      v.property_id === 'p-text' ? { ...v, value: 'local-meta' } : v,
    );
    input0.value = 'local-meta';
    input0.emit('blur', { relatedTarget: null });
    await flush(80);
    await flush(80);
    assert.deepEqual(
      state.setCalls.map((c) => ({ key: c.key, value: c.value })),
      [{ key: 'textProp', value: 'local-meta' }],
      'blur записал значение',
    );

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
    const tr1 = findTextRow();
    assert.ok(tr1 === tr0, 'строка свойства — тот же узел');
    assert.ok(tr1.querySelector('.prop-name-cell') === nameCell0, 'ячейка имени — тот же узел');
    assert.ok(tr1.querySelector('.prop-editor') === input0, 'input значения — тот же узел');
  });
});

describe('046cd76a: авторство внешних событий доходит до вкладки «Метаданные»', () => {
  const OLD_MS = Date.UTC(2026, 0, 2, 10, 0, 0);
  const NEW_MS = Date.UTC(2026, 0, 2, 12, 34, 56);
  const OLD_ISO = new Date(OLD_MS).toISOString();
  const NEW_ISO = new Date(NEW_MS).toISOString();

  it('цель-снимок мысли: внешнее thought.updated с полями авторства обновляет метаданные на месте', async () => {
    const target = makeTargetThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время изменения');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор изменения');
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    routeEvent(
      'thought.updated',
      {
        id: TARGET,
        version: 2,
        changes: { title: 'TargetNew' },
        updated_at: NEW_ISO,
        updated_at_ms: NEW_MS,
        updated_by: 'u2',
      },
      80,
    );
    await flush(60);
    await flush(60);

    const snap = store.state.editorTarget?.thought;
    assert.equal(snap?.updated_at, NEW_ISO, 'снимок цели получил updated_at');
    assert.equal(snap?.updated_at_ms, NEW_MS, 'снимок цели получил updated_at_ms');
    assert.equal(snap?.updated_by, 'u2', 'снимок цели получил updated_by');
    assert.equal(store.state.structuresActiveThought?.updated_by, 'u2', 'пассажир «Структур» получил автора');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка мысли не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('цель-снимок связи: внешнее link.updated с полями авторства обновляет метаданные на месте', async () => {
    const link = makeLink('l1', {
      type_id: 'la',
      active: true,
      version: 1,
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountLinkEditorHarness('metadata', link);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время связи');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор связи');
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    routeEvent(
      'link.updated',
      {
        id: 'l1',
        version: 2,
        changes: { active: false },
        updated_at: NEW_ISO,
        updated_at_ms: NEW_MS,
        updated_by: 'u2',
      },
      81,
    );
    await flush(60);
    await flush(60);

    assert.equal(store.state.editorTarget?.link?.updated_at, NEW_ISO, 'снимок связи получил updated_at');
    assert.equal(store.state.editorTarget?.link?.updated_at_ms, NEW_MS, 'снимок связи получил updated_at_ms');
    assert.equal(store.state.editorTarget?.link?.updated_by, 'u2', 'снимок связи получил updated_by');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время связи обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор связи обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка связи не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('событие без полей авторства (сервер прежней версии): метаданные остаются прежними', async () => {
    const target = makeTargetThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store } = await mountEditorHarness('metadata', 'baseline', target);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);

    routeEvent('thought.updated', { id: TARGET, version: 2, changes: { title: 'LegacyNew' } }, 82);
    await flush(60);
    await flush(60);

    const snap = store.state.editorTarget?.thought;
    assert.equal(snap?.title, 'LegacyNew', 'заголовок снимка обновлён');
    assert.equal(snap?.updated_at_ms, OLD_MS, 'updated_at_ms не подменён');
    assert.equal(snap?.updated_by, 'u1', 'updated_by не подменён');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(OLD_MS), 'время прежнее');
    assert.equal(after.values[2]!.textContent, '(u1)', 'автор прежний');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
  });

  it('цель-снимок мысли: внешнее property-value.set перечитывает владельца и обновляет метаданные на месте', async () => {
    const target = makeTargetThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    // `touchOwner`: версия владельца не растёт, авторство — свежее.
    state.thoughtsById[TARGET] = makeTargetThought({
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v2' },
      84,
    );
    await flush(80);
    await flush(60);

    assert.equal(store.state.editorTarget?.thought?.updated_at_ms, NEW_MS, 'снимок цели перечитан');
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u2', 'автор снимка цели свежий');
    assert.equal(store.state.structuresActiveThought?.updated_by, 'u2', 'пассажир «Структур» свежий');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('цель-снимок связи: внешний comment.created перечитывает владельца и обновляет метаданные на месте', async () => {
    const link = makeLink('l1', {
      type_id: 'la',
      active: true,
      version: 1,
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, store, editorInternals } = await mountLinkEditorHarness('metadata', link);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    // `touchOwnerActivity`: активность комментария обновляет авторство связи.
    state.currentLink = makeLink('l1', {
      type_id: 'la',
      active: true,
      version: 1,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    routeEvent(
      'comment.created',
      {
        comment: {
          id: 'c1',
          owner_type: 'link',
          owner_id: 'l1',
          targets: [{ owner_type: 'link', owner_id: 'l1' }],
          kind: 'permanent',
        },
      },
      85,
    );
    await flush(80);
    await flush(60);

    assert.equal(store.state.editorTarget?.link?.updated_at_ms, NEW_MS, 'снимок связи перечитан');
    assert.equal(store.state.editorTarget?.link?.updated_by, 'u2', 'автор снимка связи свежий');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });

  it('цель из фокуса: внешнее thought.updated обновляет метаданные после перечитывания фокуса', async () => {
    const baseThought = makeThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const updated = makeThought({
      title: 'FocusNew',
      version: 2,
      updated_at: NEW_ISO,
      updated_at_ms: NEW_MS,
      updated_by: 'u2',
    });
    const { scrollBox, store } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    state.currentThought = updated;
    state.focusResponses = [makeFocus(updated), makeFocus(updated), makeFocus(updated)];

    routeEvent(
      'thought.updated',
      { id: FOCUS, version: 2, changes: { title: 'FocusNew' }, updated_at: NEW_ISO, updated_at_ms: NEW_MS, updated_by: 'u2' },
      83,
    );
    await flush(400);
    await flush(60);

    assert.equal(store.state.focus?.focused?.updated_by, 'u2', 'фокус получил свежего автора');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
  });
});

describe('7064b22b: вкладка «Метаданные» обновляется после локальной записи комментария и хроно-записи', () => {
  const OLD_MS = Date.UTC(2026, 0, 3, 10, 0, 0);
  const NEW_MS = Date.UTC(2026, 0, 3, 12, 34, 56);
  const OLD_ISO = new Date(OLD_MS).toISOString();
  const NEW_ISO = new Date(NEW_MS).toISOString();

  function baseThought(): any {
    return makeThought({ updated_at: OLD_ISO, updated_at_ms: OLD_MS, updated_by: 'u1' });
  }

  /** Свежее авторство владельца после `touchOwnerActivity` на сервере. */
  function freshThought(): any {
    return makeThought({ updated_at: NEW_ISO, updated_at_ms: NEW_MS, updated_by: 'u2' });
  }

  /** Войти в правку поля и заменить весь текст (как вставка пользователя). */
  async function startEditWith(field: ShimElement, text: string): Promise<any> {
    const md = await import('../src/renderer/editor/markdown-field.js');
    const { EditorView } = await import('@codemirror/view');
    md.editMarkdownField(field as unknown as HTMLElement);
    const editorDom = field.querySelector('.cm-editor');
    assert.ok(editorDom !== null, 'редактор поля смонтирован');
    const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
    assert.ok(view !== null, 'инстанс редактора найден по DOM');
    view!.dispatch({
      changes: { from: 0, to: view!.state.doc.length, insert: text },
      userEvent: 'input.paste',
    });
    return md;
  }

  function assertMetadataFresh(
    scrollBox: ShimElement,
    before: MetadataSnapshot,
    formatDateTime: (ms: number) => string,
    buildsBefore: number,
    editorInternals: any,
    header0: ShimElement | null,
  ): void {
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время изменения обновлено');
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения обновлён');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(
      after.labels.length === before.labels.length &&
        after.labels.every((node, i) => node === before.labels[i]),
      'подписи строк — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  }

  it('постоянный комментарий: сохранение обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
      [
        makeComment({ id: 'cm1', kind: 'permanent', body_md: 'Старый текст', body_html: '<p>Старый текст</p>' }),
      ],
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    assert.equal(before.values[3]!.textContent, formatDateTime(OLD_MS), 'исходное время изменения');
    assert.equal(before.values[2]!.textContent, '(u1)', 'исходный автор изменения');
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('main');
    await flush(60);
    await flush(60);
    const fields = scrollBox.findAll((el) => el.classList.contains('md-field'));
    assert.equal(fields.length, 1, 'поле постоянного комментария построено');
    const md = await startEditWith(fields[0]!, 'Новый текст комментария');
    state.thoughtsById[FOCUS] = freshThought();
    md.commitMarkdownField(fields[0] as unknown as HTMLElement);
    await flush(80);
    await flush(80);

    assert.equal(state.commentUpdateCalls.length, 1, 'постоянный комментарий сохранён одним PATCH');
    assert.deepEqual(
      state.commentUpdateCalls[0]!.fields,
      { body_md: 'Новый текст комментария' },
      'уходит только тело',
    );

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });

  it('постоянный комментарий: создание обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('main');
    await flush(60);
    await flush(60);
    const fields = scrollBox.findAll((el) => el.classList.contains('md-field'));
    assert.equal(fields.length, 1, 'поле постоянного комментария построено');
    const md = await startEditWith(fields[0]!, 'Первый комментарий');
    state.thoughtsById[FOCUS] = freshThought();
    md.commitMarkdownField(fields[0] as unknown as HTMLElement);
    await flush(80);
    await flush(80);

    assert.equal(state.commentCreateCalls.length, 1, 'постоянный комментарий создан');
    assert.equal(state.commentCreateCalls[0]!.input.kind, 'permanent', 'вид — постоянный');
    assert.equal(state.commentCreateCalls[0]!.input.body_md, 'Первый комментарий', 'тело записано');

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });

  it('e8a8ca12: макрозадачная задержка clearDraft не рождает второй GET владельца', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
      [
        makeComment({
          id: 'cm1',
          kind: 'permanent',
          body_md: 'Старый текст',
          body_html: '<p>Старый текст</p>',
        }),
      ],
    );

    editorInternals.activateTab('main');
    await flush(60);
    await flush(60);
    const fields = scrollBox.findAll((el) => el.classList.contains('md-field'));
    assert.equal(fields.length, 1, 'поле постоянного комментария построено');
    const md = await startEditWith(fields[0]!, 'Новый текст комментария');
    state.thoughtsById[FOCUS] = freshThought();
    state.thoughtsGets.length = 0;
    // ui.draftList — IPC: ответ приходит следующей макрозадачей (e8a8ca12).
    state.draftListDelayMs = 5;
    md.commitMarkdownField(fields[0] as unknown as HTMLElement);
    await flush(80);
    await flush(80);

    assert.equal(state.commentUpdateCalls.length, 1, 'постоянный комментарий сохранён одним PATCH');
    assert.deepEqual(
      state.thoughtsGets,
      [FOCUS],
      'одно сохранение — один GET владельца (без лишнего GET2 из-за clearDraft)',
    );
  });

  it('хроно-запись: «Добавить» (создание) обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    state.comments = [];
    editorInternals.activateTab('chrono');
    await flush(60);
    await flush(60);
    const toolbar = scrollBox.findAll((el) => el.classList.contains('chrono-toolbar'))[0];
    assert.ok(toolbar !== undefined, 'панель «Дневник» построена');
    const addBtn = toolbar!.querySelector('button');
    assert.ok(addBtn !== null, 'кнопка «Добавить» построена');
    state.thoughtsById[FOCUS] = freshThought();
    addBtn!.click();
    await flush(100);
    await flush(80);

    assert.equal(state.commentCreateCalls.length, 1, 'хроно-запись создана');
    assert.equal(state.commentCreateCalls[0]!.input.kind, 'chronological', 'вид — хронологический');

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });

  it('хроно-запись: правка заголовка и тела (единый PATCH) обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    state.comments = [
      makeComment({ id: 'cm1', kind: 'chronological', body_md: 'Старое тело записи' }),
    ];
    editorInternals.activateTab('chrono');
    await flush(80);
    await flush(80);
    const fields = scrollBox.findAll((el) => el.classList.contains('md-field'));
    assert.equal(fields.length, 1, 'поле записи построено');
    const md = await startEditWith(fields[0]!, 'Новое тело записи');
    state.thoughtsById[FOCUS] = freshThought();
    md.commitMarkdownField(fields[0] as unknown as HTMLElement);
    await flush(100);
    await flush(80);

    assert.equal(state.commentUpdateCalls.length, 1, 'запись сохранена одним PATCH');
    assert.equal(
      state.commentUpdateCalls[0]!.fields.body_md,
      'Новое тело записи',
      'новое тело в PATCH',
    );

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });

  it('хроно-запись: запись дат из диалога периода обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
      [makeComment({ id: 'cm1', kind: 'chronological', body_md: 'Запись с датами' })],
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('chrono');
    await flush(80);
    await flush(80);
    const dateBtn = scrollBox.findAll((el) => el.classList.contains('chrono-date-value'))[0];
    assert.ok(dateBtn !== undefined, 'кнопка периода построена');
    state.thoughtsById[FOCUS] = freshThought();
    dateBtn!.click();
    await flush(40);
    await flush(40);
    const body = (globalThis as any).document.body as ShimElement;
    const day = body.findAll((node) => node.classList.contains('cal-day'))[0];
    assert.ok(day !== undefined, 'диалог периода открыт');
    day!.emit('click', { detail: 1 });
    day!.emit('click', { detail: 2 });
    await flush(100);
    await flush(80);

    assert.equal(state.commentUpdateCalls.length, 1, 'даты записаны одним PATCH');
    assert.ok(
      state.commentUpdateCalls[0]!.fields.valid_from !== undefined &&
        state.commentUpdateCalls[0]!.fields.valid_to !== undefined,
      'в PATCH переданы обе границы периода',
    );

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });

  it('хроно-запись: удаление обновляет метаданные на месте', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      baseThought(),
      [makeComment({ id: 'cm1', kind: 'chronological', body_md: 'Удаляемая запись' })],
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('chrono');
    await flush(80);
    await flush(80);
    const grid = scrollBox.findAll((el) => el.tagName.toLowerCase() === 'vaadin-grid')[0];
    assert.ok(grid !== undefined, 'сетка записей построена');
    (grid as any).getEventContext = () => ({ index: 0 });
    state.thoughtsById[FOCUS] = freshThought();
    grid!.dispatchContextMenu(10, 20);
    await flush(60);
    const body = (globalThis as any).document.body as ShimElement;
    const deleteItem = body.findAll((el) => el.classList.contains('menu-item-danger'))[0];
    assert.ok(deleteItem !== undefined, 'пункт «Удалить» в меню строки');
    deleteItem!.click();
    await flush(60);
    const footer = body.findAll((el) => el.classList.contains('dialog-footer'))[0];
    assert.ok(footer !== undefined, 'подтверждение удаления открыто');
    const buttons = footer!.findAll((el) => el.tagName.toLowerCase() === 'button');
    assert.ok(buttons.length >= 2, 'кнопки подтверждения есть');
    buttons[buttons.length - 1]!.click();
    await flush(100);
    await flush(80);

    assert.equal(state.commentRemoveCalls.length, 1, 'запись удалена');

    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    assertMetadataFresh(scrollBox, before, formatDateTime, buildsBefore, editorInternals, header0);
  });
});

describe('46867a36 / 046cd76a: ветки обновления «Метаданных» закреплены постоянными тестами (круг 1)', () => {
  const OLD_MS = Date.UTC(2026, 0, 4, 10, 0, 0);
  const NEW_MS = Date.UTC(2026, 0, 4, 12, 34, 56);
  const NEW2_MS = Date.UTC(2026, 0, 4, 14, 56, 7);
  const OLD_ISO = new Date(OLD_MS).toISOString();
  const NEW_ISO = new Date(NEW_MS).toISOString();
  let eventSeq = 300;
  const nextSeq = (): number => (eventSeq += 1);

  function oldFocus(): any {
    return makeThought({ updated_at: OLD_ISO, updated_at_ms: OLD_MS, updated_by: 'u1' });
  }

  function oldTarget(): any {
    return makeTargetThought({ updated_at: OLD_ISO, updated_at_ms: OLD_MS, updated_by: 'u1' });
  }

  function freshTarget(ms: number, by: string, overrides: Record<string, unknown> = {}): any {
    return makeTargetThought({
      updated_at: new Date(ms).toISOString(),
      updated_at_ms: ms,
      updated_by: by,
      ...overrides,
    });
  }

  function freshFocus(ms: number, by: string): any {
    return makeThought({
      updated_at: new Date(ms).toISOString(),
      updated_at_ms: ms,
      updated_by: by,
    });
  }

  /** Ожидает свежие строки времени/автора и нетронутые узлы вкладки. */
  async function assertFreshMetadata(
    scrollBox: ShimElement,
    before: MetadataSnapshot,
    header0: ShimElement | null,
    buildsBefore: number,
    editorInternals: any,
    ms: number,
    by: string,
  ): Promise<void> {
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    editorInternals.activateTab('metadata');
    await flush(30);
    await flush(30);
    const after = readMetadata(scrollBox);
    assert.equal(after.values[3]!.textContent, formatDateTime(ms), 'время изменения свежее');
    assert.equal(after.values[2]!.textContent, `(${by})`, 'автор изменения свежий');
    assert.ok(after.tab === before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(
      after.labels.length === before.labels.length &&
        after.labels.every((node, i) => node === before.labels[i]),
      'подписи строк — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка жива');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  }

  it('properties.ts: «Очистить» скаляр типовой строки обновляет метаданные на месте (W1-P01)', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      oldFocus(),
    );
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;
    state.removeCalls.length = 0;
    state.currentThought = freshFocus(NEW_MS, 'u2');

    editorInternals.activateTab('properties');
    await flush(60);
    await flush(60);
    clickRowMenuItem(scrollBox, 'textProp', 'Очистить');
    await waitFor(() => state.removeCalls.length === 1, 1500, 'properties.remove после «Очистить»');
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца после «Очистить»');
    await flush(60);
    await flush(60);

    assert.deepEqual(state.removeCalls, [{ key: 'textProp' }], 'скалярное значение снято');
    assert.deepEqual(state.thoughtsGets, [FOCUS], 'ровно один GET владельца');

    await assertFreshMetadata(scrollBox, before, header0, buildsBefore, editorInternals, NEW_MS, 'u2');
  });

  it('properties.ts: «Удалить» внетиповой скалярной строки обновляет метаданные на месте (W1-P02)', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      oldFocus(),
    );
    state.values = [
      ...state.values,
      {
        id: 'v-out-text',
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-out-text',
        property_name: 'Внешнее',
        value_type: 'text',
        value: 'old',
        outside_type: true,
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ];
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;
    state.removeCalls.length = 0;
    state.currentThought = freshFocus(NEW_MS, 'u2');

    editorInternals.activateTab('properties');
    await flush(60);
    await flush(60);
    assert.ok(
      findAllByClass(scrollBox, 'prop-name-cell').some((node) =>
        node.textContent.includes('Внешнее'),
      ),
      'внетиповая строка построена',
    );
    clickRowMenuItem(scrollBox, 'Внешнее', 'Удалить');
    await waitFor(() => state.removeCalls.length === 1, 1500, 'properties.remove после «Удалить»');
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца после «Удалить»');
    await flush(60);
    await flush(60);

    assert.deepEqual(state.removeCalls, [{ key: 'Внешнее' }], 'внетиповое значение удалено');
    assert.deepEqual(state.thoughtsGets, [FOCUS], 'ровно один GET владельца');

    await assertFreshMetadata(scrollBox, before, header0, buildsBefore, editorInternals, NEW_MS, 'u2');
  });

  it('properties.ts: запись набора внетипового свойства-связи («×» ячейки) обновляет метаданные на месте (W1-P03)', async () => {
    const { scrollBox, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      null,
      oldFocus(),
    );
    state.values = [
      ...state.values,
      {
        id: 'v-out-link',
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: '',
        property_name: 'Цели',
        value_type: 'link',
        link_type_id: 'la',
        structural: false,
        count: 1,
        values: [{ target_id: 't2', link_id: 'l2', target_title: 'Target' }],
        outside_type: true,
        side: null,
      },
    ];
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');

    editorInternals.activateTab('properties');
    await flush(60);
    await flush(60);
    const clearBtn = findAllByClass(scrollBox, 'prop-outside-remove')[0];
    assert.ok(clearBtn !== undefined, 'крестик очистки набора внетиповой связи построен');

    state.setCalls.length = 0;
    state.thoughtsGets.length = 0;
    state.currentThought = freshFocus(NEW_MS, 'u2');
    // Локальная запись связи гасит focusAll — отложенный ответ фокуса в
    // реальности уже содержит свежего владельца (90d40f50: сигнал JSON идёт
    // раньше refetch фокуса, поэтому заготовка обязана быть свежей).
    state.focusResponses = [
      makeFocus(state.currentThought),
      makeFocus(state.currentThought),
      makeFocus(state.currentThought),
    ];
    clearBtn!.click();
    await waitFor(() => state.setCalls.length === 1, 1500, 'properties.set набора связей');
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца после записи набора');
    await flush(80);
    await flush(80);

    assert.deepEqual(
      state.setCalls.map((call) => ({ key: call.key, value: call.value })),
      [{ key: 'Цели', value: null }],
      'набор внетиповых связей очищен записью',
    );
    assert.deepEqual(state.thoughtsGets, [FOCUS], 'ровно один GET владельца');

    await assertFreshMetadata(scrollBox, before, header0, buildsBefore, editorInternals, NEW_MS, 'u2');
  });

  it('editor.ts: смена автора без смены времени обновляет строку автора (штамп с updated_by, W1-E23)', async () => {
    const target = oldTarget();
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;

    // Владение читается GET-ом после внешней активности (property-value.set):
    // версия и время прежние, автор — новый.
    state.thoughtsById[TARGET] = freshTarget(NEW_MS, 'u2', {
      version: 1,
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
    });
    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v2' },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца');
    await flush(80);
    await flush(80);

    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u2', 'снимок цели получил автора');
    assert.equal(store.state.editorTarget?.thought?.updated_at_ms, OLD_MS, 'время не изменилось');
    assert.equal(store.state.editorTarget?.thought?.version, 1, 'версия не изменилась');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u2)', 'строка автора обновлена по одному автору');
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    assert.equal(after.values[3]!.textContent, formatDateTime(OLD_MS), 'время прежнее');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка жива');
    assert.equal(editorInternals.paneBuildCount('metadata'), buildsBefore, 'панель не пересобиралась');
  });

  it('editor.ts: ответ GET с чужим id (fresh.id !== ownerId) не применяется (W2-E12)', async () => {
    const target = oldTarget();
    const { scrollBox, store } = await mountEditorHarness('metadata', 'baseline', target);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    state.thoughtsGets.length = 0;
    state.thoughtsGetImpl = async () =>
      makeThought({
        id: OTHER,
        title: 'Wrong',
        updated_at: NEW_ISO,
        updated_at_ms: NEW_MS,
        updated_by: 'u2',
      });

    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v' },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'GET был');
    assert.equal(
      store.state.editorTarget?.thought?.updated_by,
      'u1',
      'ответ с чужим id не переписал авторство',
    );
    const after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u1)', 'автор прежний');
    assert.equal(after.values[3]!.textContent, formatDateTime(OLD_MS), 'время прежнее');
  });

  it('editor.ts: два события подряд в полёте дают один GET (in-flight коалессинг, 90d40f50)', async () => {
    const target = oldTarget();
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;
    const resolvers: Array<(v: any) => void> = [];
    state.thoughtsGetImpl = () =>
      new Promise<any>((resolve) => {
        resolvers.push(resolve);
      });

    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v1' },
      nextSeq(),
    );
    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v2' },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'один GET в полёте');
    await flush(30);
    assert.equal(resolvers.length, 1, 'второй сигнал схлопнут в полёт первого');
    assert.equal(state.thoughtsGets.length, 1, 'ровно один GET владельца');

    resolvers[0]!(freshTarget(NEW2_MS, 'u3'));
    await flush(80);
    await flush(80);
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u3', 'ответ применён');
    let after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u3)');
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW2_MS));
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка жива');
    assert.equal(editorInternals.paneBuildCount('metadata'), buildsBefore, 'панель не пересобиралась');

    // Завершённый полёт снят с карты: следующее событие снова идёт в GET.
    state.thoughtsGetImpl = async () => freshTarget(NEW_MS, 'u4');
    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v3' },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 2, 1500, 'GET после завершения полёта');
    await flush(80);
    await flush(80);
    assert.deepEqual(state.thoughtsGets, [TARGET, TARGET], 'по GET на завершённый полёт');
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u4');
    after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u4)', 'автор следующего ответа применён');
  });

  it('editor.ts: контекст сменился, пока GET в полёте — поздний ответ не применяется (ctxAfter, W2-E15)', async () => {
    const target = oldTarget();
    const { scrollBox, store } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    state.thoughtsGets.length = 0;
    let resolveGet!: (v: any) => void;
    state.thoughtsGetImpl = () =>
      new Promise<any>((resolve) => {
        resolveGet = resolve;
      });

    routeEvent(
      'property-value.set',
      { owner_type: 'thought', owner_id: TARGET, property_id: 'p-text', value: 'v2' },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET в полёте');
    // Дать закрыться realtime-окну: перечитывание фокуса по событию уже прошло
    // до переключения контекста и не затрёт результат позднего ответа.
    await waitFor(() => state.focusCalls >= 2, 1500, 'перечитывание фокуса по событию');
    await flush(30);
    await flush(30);

    // Пока GET в полёте, редактор переключён на другую мысль (фокус остался
    // на прежней цели — без ctxAfter поздний ответ переписал бы его авторство).
    const other = makeThought({
      id: OTHER,
      title: 'OtherThought',
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u7',
    });
    store.update({
      editorTarget: { kind: 'thought', id: OTHER, thought: other },
      structuresActiveThought: other,
      structuresActiveThoughtId: OTHER,
    });
    await flush(80);
    await flush(80);

    resolveGet(freshTarget(NEW_MS, 'u2'));
    await flush(80);
    await flush(80);

    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u7', 'снимок новой цели не тронут');
    assert.equal(
      store.state.focus?.focused?.updated_by,
      'u1',
      'поздний ответ прежнему владельцу не применён (контекст сменился)',
    );
    const after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u7)', 'вкладка показывает новую цель');
    assert.equal(after.values[3]!.textContent, formatDateTime(OLD_MS));
  });

  it('editor.ts: comment.created перечитывает открытую цель-мысль, отличную от владельца комментария (W2-E19)', async () => {
    const target = oldTarget();
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;
    state.thoughtsById[TARGET] = freshTarget(NEW_MS, 'u2');

    routeEvent(
      'comment.created',
      {
        comment: {
          id: 'c1',
          owner_type: 'thought',
          owner_id: OTHER,
          targets: [
            { owner_type: 'thought', owner_id: OTHER },
            { owner_type: 'thought', owner_id: TARGET },
          ],
          kind: 'permanent',
        },
      },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length >= 1, 1500, 'GET цели комментария');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитана открытая цель, а не чужой владелец');
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u2', 'снимок цели свежий');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор обновлён');
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время обновлено');
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка жива');
    assert.equal(editorInternals.paneBuildCount('metadata'), buildsBefore, 'панель не пересобиралась');
  });

  it('editor.ts: comment.updated и comment.deleted (без снимка) перечитывают открытого владельца (W2-E20)', async () => {
    const target = oldTarget();
    const { scrollBox, store } = await mountEditorHarness('metadata', 'baseline', target);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    state.thoughtsGets.length = 0;

    state.thoughtsById[TARGET] = freshTarget(NEW_MS, 'u2');
    routeEvent(
      'comment.updated',
      {
        id: 'c1',
        owner_type: 'thought',
        owner_id: TARGET,
        kind: 'chronological',
        changes: { body_md: 'b' },
        version: 2,
      },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после comment.updated');
    await flush(80);
    await flush(80);
    let after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор после comment.updated');
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW_MS), 'время после comment.updated');

    state.thoughtsById[TARGET] = freshTarget(NEW2_MS, 'u3');
    routeEvent(
      'comment.deleted',
      { id: 'c1', owner_type: 'thought', owner_id: TARGET },
      nextSeq(),
    );
    await waitFor(() => state.thoughtsGets.length === 2, 1500, 'GET после comment.deleted');
    await flush(80);
    await flush(80);
    after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u3)', 'автор после comment.deleted');
    assert.equal(after.values[3]!.textContent, formatDateTime(NEW2_MS), 'время после comment.deleted');
    assert.deepEqual(state.thoughtsGets, [TARGET, TARGET], 'по одному GET на событие');
    assert.equal(store.state.editorTarget?.thought?.updated_by, 'u3');
  });

  it('lib/metadata.ts: смена формы id (null ↔ строка) подменяет строку id, сохраняя строки метаданных (W1-M03)', async () => {
    shimDom();
    installEtn();
    const users = await import('../src/renderer/lib/users.js');
    users.__resetForTests();
    const { createMetadataBlock } = await import('../src/renderer/lib/metadata.js');
    const fields = {
      id: null as string | null,
      createdAtMs: OLD_MS,
      createdBy: 'u1',
      updatedAtMs: NEW_MS,
      updatedBy: 'u2',
    };
    const handle = createMetadataBlock(fields);
    const root = handle.root as unknown as ShimElement;
    assert.ok(root.querySelector('.metadata-id-hint') !== null, 'пустой id — подсказка');
    assert.ok(root.querySelector('.metadata-id-value') === null, 'кода id нет');
    const valueNodes = findAllByClass(root, 'metadata-field-value');

    handle.update({ ...fields, id: 'abc-123' });
    assert.ok(root.querySelector('.metadata-id-hint') === null, 'подсказка убрана');
    const code = root.querySelector('.metadata-id-value') as ShimElement | null;
    assert.ok(code !== null, 'код id построен');
    assert.equal(code.textContent, 'abc-123', 'значение id показано');
    assert.ok(
      findAllByClass(root, 'metadata-field-value').length === valueNodes.length &&
        findAllByClass(root, 'metadata-field-value').every((node, i) => node === valueNodes[i]),
      'строки метаданных пережили подмену id',
    );

    handle.update({ ...fields, id: null });
    assert.ok(root.querySelector('.metadata-id-hint') !== null, 'подсказка вернулась');
    assert.ok(root.querySelector('.metadata-id-value') === null, 'код id убран');
    assert.ok(
      findAllByClass(root, 'metadata-field-value').length === valueNodes.length &&
        findAllByClass(root, 'metadata-field-value').every((node, i) => node === valueNodes[i]),
      'строки метаданных живы после обратной подмены',
    );
    handle.dispose();
    users.__resetForTests();
  });

  it('metadata-tab.ts: onDispose снимает подписку блока — кэш имён не трогает разобранную вкладку (W1-T04)', async () => {
    const users = await import('../src/renderer/lib/users.js');
    users.__resetForTests();
    const base = makeThought({
      updated_at: OLD_ISO,
      updated_at_ms: OLD_MS,
      updated_by: 'u2',
    });
    const { scrollBox, store } = await mountEditorHarness('metadata', 'baseline', null, base);
    const before = readMetadata(scrollBox);
    assert.equal(before.values[2]!.textContent, '(u2)', 'исходно имя автора не резолвится');
    const oldBlock = before.block;
    const oldValues = before.values;

    // Закрытие вкладки: полная пересборка каркаса (смена слоя) вызывает
    // disposePane('metadata') → lifecycle.onDispose.
    store.update({ currentLayer: { id: 'layer-2', title: 'Слой 2' } });
    await flush(80);
    await flush(80);
    assert.equal(
      findAllByClass(scrollBox, 'metadata-block').includes(oldBlock),
      false,
      'старый блок снят с панели',
    );

    // Кэш имён получает имя автора: живой блок перерисуется, разобранный — нет.
    state.members = [{ user_id: 'u2', username: 'user2', display_name: 'User Two' }];
    store.update({ networkId: 'n2' });
    users.ensureLoaded();
    await flush(80);
    await flush(80);

    const live = findAllByClass(scrollBox, 'metadata-block')[0];
    assert.ok(live !== undefined, 'новая вкладка «Метаданные» построена');
    assert.ok(live !== oldBlock, 'новый блок — другой узел');
    await waitFor(
      () => findAllByClass(live!, 'metadata-field-value')[2]?.textContent === 'User Two',
      1500,
      'живой блок получил имя автора из кэша',
    );
    assert.equal(
      oldValues[2]!.textContent,
      '(u2)',
      'разобранная вкладка не тронута обновлением кэша имён',
    );
    users.__resetForTests();
  });
});

describe('90d40f50: локальные сохранения вне вкладок комментария/хроники обновляют «Метаданные» (общий сигнал)', () => {
  const OLD_MS = Date.UTC(2026, 0, 5, 10, 0, 0);
  const NEW_MS = Date.UTC(2026, 0, 5, 12, 34, 56);
  const OLD_ISO = new Date(OLD_MS).toISOString();
  const NEW_ISO = new Date(NEW_MS).toISOString();

  function oldTarget(): any {
    return makeTargetThought({ updated_at: OLD_ISO, updated_at_ms: OLD_MS, updated_by: 'u1' });
  }

  function freshTarget(): any {
    return makeTargetThought({ updated_at: NEW_ISO, updated_at_ms: NEW_MS, updated_by: 'u2' });
  }

  /** Многоцелевая запись: первичный владелец OTHER, вторичный TARGET. */
  function multiRecord(overrides: Record<string, unknown> = {}): any {
    return makeComment({
      id: 'multi1',
      owner_type: 'thought',
      owner_id: OTHER,
      targets: [
        { owner_type: 'thought', owner_id: OTHER },
        { owner_type: 'thought', owner_id: TARGET },
      ],
      ...overrides,
    });
  }

  interface Prepared {
    scrollBox: ShimElement;
    store: any;
    editorInternals: any;
    before: MetadataSnapshot;
    header0: ShimElement | null;
    buildsBefore: number;
    formatDateTime: (ms: number) => string;
  }

  async function prepare(): Promise<Prepared> {
    const target = oldTarget();
    const { scrollBox, store, editorInternals } = await mountEditorHarness(
      'metadata',
      'baseline',
      target,
    );
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.thoughtsGets.length = 0;
    state.thoughtsById[TARGET] = freshTarget();
    return { scrollBox, store, editorInternals, before, header0, buildsBefore, formatDateTime };
  }

  function assertFreshMeta(p: Prepared, expectedBy = 'u2', expectedMs = NEW_MS): void {
    const after = readMetadata(p.scrollBox);
    assert.equal(after.values[2]!.textContent, `(${expectedBy})`, 'автор изменения обновлён');
    assert.equal(
      after.values[3]!.textContent,
      p.formatDateTime(expectedMs),
      'время изменения обновлено',
    );
    assert.ok(after.tab === p.before.tab, 'корень вкладки — тот же узел');
    assert.ok(after.block === p.before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === p.before.values.length &&
        after.values.every((node, i) => node === p.before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(
      after.labels.length === p.before.labels.length &&
        after.labels.every((node, i) => node === p.before.labels[i]),
      'подписи строк — те же узлы',
    );
    assert.ok(p.scrollBox.querySelector('.editor-fields') === p.header0, 'шапка не пересоздана');
    assert.equal(
      p.editorInternals.paneBuildCount('metadata'),
      p.buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  }

  it('etn.comments.update: многоцелевая запись обновляет метаданные ВТОРИЧНОГО владельца', async () => {
    const p = await prepare();
    state.comments = [multiRecord()];
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.comments.update(NET, 'multi1', { body_md: 'Новое тело' }, 1);
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET вторичного владельца');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assert.equal(state.commentUpdateCalls.length, 1, 'запись сохранена');
    assertFreshMeta(p);
  });

  it('lib/comment-template.ts: создание постоянного комментария шаблоном обновляет метаданные', async () => {
    const p = await prepare();
    state.comments = [];
    p.store.update({
      thoughtTypes: [
        makeType('root', { is_root: true }),
        makeType('ty1', { comment_template_md: 'Шаблон' }),
        makeType('ty2'),
      ],
    });
    await flush(30);
    await flush(30);
    p.before = readMetadata(p.scrollBox);
    p.header0 = p.scrollBox.querySelector('.editor-fields');
    p.buildsBefore = p.editorInternals.paneBuildCount('metadata');

    const { applyCommentTemplateIfEmpty } = await import(
      '../src/renderer/lib/comment-template.js'
    );
    await applyCommentTemplateIfEmpty(NET, TARGET, 'ty1');
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET владельца после шаблона');
    await flush(80);
    await flush(80);

    assert.equal(state.commentCreateCalls.length, 1, 'постоянный комментарий создан шаблоном');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан владелец TARGET');
    assertFreshMeta(p);
  });

  it('lib/record-attach.ts: привязка TARGET к записи обновляет метаданные нового владельца', async () => {
    const p = await prepare();
    state.comments = [
      makeComment({
        id: 'rec1',
        owner_type: 'thought',
        owner_id: OTHER,
        targets: [{ owner_type: 'thought', owner_id: OTHER }],
      }),
    ];
    const { attachThoughtsToRecord } = await import('../src/renderer/lib/record-attach.js');
    await attachThoughtsToRecord(NET, 'rec1', [TARGET]);
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET нового владельца');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан привязанный владелец TARGET');
    assertFreshMeta(p);
  });

  it('editor/task-checkbox-toggle.ts: галочка в многоцелевой записи обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [
      multiRecord({
        body_md: '- [ ] задача',
        body_html: '<p><input type="checkbox"></p>',
        version: 3,
      }),
    ];
    const { wireTaskCheckboxes } = await import(
      '../src/renderer/editor/task-checkbox-toggle.js'
    );
    const host = new ShimElement('div');
    const box = new ShimElement('input') as ShimElement & Record<string, unknown>;
    box['type'] = 'checkbox';
    box['checked'] = true;
    box['disabled'] = true;
    host.append(box);
    const off = wireTaskCheckboxes(host as unknown as HTMLElement, () => ({
      commentId: 'multi1',
    }));
    host.emit('click', {
      target: box,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после галочки');
    await flush(80);
    await flush(80);
    off();

    assert.equal(state.commentUpdateCalls.length, 1, 'галочка записала строку');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('etn.tasks.patch: ревизии многоцелевой записи обновляют метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [multiRecord()];
    state.taskPatchResult = {
      results: [{ ok: true }],
      revisions: [multiRecord({ version: 2 })],
    };
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.tasks.patch(NET, {
      ops: [
        {
          comment_id: 'multi1',
          line_no: 0,
          action: 'toggle',
          done: true,
          expected_revision: 1,
        },
      ],
    });
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после tasks.patch');
    await flush(80);
    await flush(80);

    assert.equal(state.taskPatchCalls.length, 1, 'tasks.patch вызван');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('etn.comments.removeTarget: удалённый владелец из аргументов получает сигнал (targets ответа + аргументы)', async () => {
    const p = await prepare();
    state.comments = [multiRecord({ version: 2 })];
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.comments.removeTarget(NET, 'multi1', 'thought', TARGET, 2);
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET снятого владельца');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'снятый владелец TARGET перечитан');
    assertFreshMeta(p);
  });

  it('etn.properties.remove: запись свойства вне editor/properties обновляет метаданные', async () => {
    const p = await prepare();
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.properties.remove(NET, 'thought', TARGET, 'textProp');
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после properties.remove');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан владелец TARGET');
    assertFreshMeta(p);
  });

  it('чужой владелец: запись без TARGET в targets не запускает GET', async () => {
    const p = await prepare();
    state.comments = [
      makeComment({
        id: 'otherRec',
        owner_type: 'thought',
        owner_id: OTHER,
        targets: [{ owner_type: 'thought', owner_id: OTHER }],
      }),
    ];
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.comments.update(NET, 'otherRec', { body_md: 'Чужое тело' }, 1);
    await flush(120);
    await flush(120);

    assert.deepEqual(state.thoughtsGets, [], 'чужие владельцы GET не запускают');
    const after = readMetadata(p.scrollBox);
    assert.equal(after.values[2]!.textContent, '(u1)', 'автор прежний');
    assert.equal(after.values[3]!.textContent, p.formatDateTime(OLD_MS), 'время прежнее');
  });

  it('in-flight коалессинг: два локальных сигнала подряд дают один GET владельца', async () => {
    const p = await prepare();
    state.comments = [multiRecord()];
    const resolvers: Array<(v: any) => void> = [];
    state.thoughtsGetImpl = () =>
      new Promise<any>((resolve) => {
        resolvers.push(resolve);
      });
    const { etn } = await import('../src/renderer/lib/etn.js');
    await Promise.all([
      etn.comments.update(NET, 'multi1', { body_md: 'a' }, 1),
      etn.comments.update(NET, 'multi1', { body_md: 'b' }, 2),
    ]);
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'один GET в полёте');
    await flush(30);

    assert.equal(resolvers.length, 1, 'второй локальный сигнал схлопнут в полёт первого');
    assert.equal(state.thoughtsGets.length, 1, 'ровно один GET владельца');
    resolvers[0]!(freshTarget());
    await flush(80);
    await flush(80);
    assertFreshMeta(p);
  });

  it('P1: запись во время полёта GET не теряется — устаревший ответ отброшен, запущен второй GET', async () => {
    const p = await prepare();
    state.comments = [multiRecord()];
    const resolvers: Array<(v: any) => void> = [];
    state.thoughtsGetImpl = () =>
      new Promise<any>((resolve) => {
        resolvers.push(resolve);
      });
    const { etn } = await import('../src/renderer/lib/etn.js');

    await etn.comments.update(NET, 'multi1', { body_md: 'a' }, 1);
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET1 в полёте');
    // Вторая запись — следующее сохранение: пересекаем границу макрозадачи.
    await flush(20);
    await etn.comments.update(NET, 'multi1', { body_md: 'b' }, 2);
    await flush(20);
    assert.equal(resolvers.length, 1, 'пока первый GET в полёте, второй не запущен');
    assert.equal(state.commentUpdateCalls.length, 2, 'обе записи сохранены');

    // Первый GET отдаёт снимок на момент отправки — устаревший (u2, время до T2).
    const staleMs = NEW_MS - 60_000;
    resolvers[0]!(
      makeTargetThought({
        updated_at: new Date(staleMs).toISOString(),
        updated_at_ms: staleMs,
        updated_by: 'u2',
      }),
    );
    await waitFor(() => resolvers.length === 2, 1500, 'отложенный GET2 после снятия ключа');
    assert.equal(state.thoughtsGets.length, 2, 'после завершения первого запущен второй GET');
    const between = readMetadata(p.scrollBox);
    assert.equal(between.values[2]!.textContent, '(u1)', 'устаревший ответ не применён (автор)');
    assert.equal(
      between.values[3]!.textContent,
      p.formatDateTime(OLD_MS),
      'устаревший ответ не применён (время)',
    );

    resolvers[1]!(
      makeTargetThought({ updated_at: NEW_ISO, updated_at_ms: NEW_MS, updated_by: 'u3' }),
    );
    await flush(80);
    await flush(80);
    assert.deepEqual(state.thoughtsGets, [TARGET, TARGET], 'GET владельца — по одному на снимок');
    assertFreshMeta(p, 'u3', NEW_MS);
  });

  it('chronicle.ts removeRecord: явный сигнал активности владельцев с реальными owner_type/owner_id', async () => {
    await prepare();
    state.comments = [
      makeComment({
        id: 'rec-del',
        owner_type: 'thought',
        owner_id: OTHER,
        targets: [
          { owner_type: 'thought', owner_id: TARGET },
          { owner_type: 'link', owner_id: 'l1' },
        ],
      }),
    ];
    const { onQueryInvalidated } = await import('../src/renderer/lib/live/query-registry.js');
    const got: Array<{ ownerType: unknown; ownerId: unknown }> = [];
    const off = onQueryInvalidated((prefix, _keys, cause) => {
      if (prefix !== 'owner-activity') return;
      const signal = cause as { local?: string; data?: Record<string, unknown> } | undefined;
      if (signal?.local !== 'owner-activity') return;
      got.push({
        ownerType: signal.data?.['owner_type'],
        ownerId: signal.data?.['owner_id'],
      });
    });
    const { removeRecord } = await import(
      '../src/renderer/screens/chronicle/chronicle.js'
    );
    const pending = removeRecord('rec-del');
    await flush(20);
    const body = (globalThis as any).document.body as ShimElement;
    const footer = body.findAll((el) => el.classList.contains('dialog-footer'))[0];
    assert.ok(footer !== undefined, 'подтверждение удаления открыто');
    const buttons = footer!.findAll((el) => el.tagName.toLowerCase() === 'button');
    buttons[buttons.length - 1]!.emit('click');
    await pending;
    await flush(20);
    off();

    assert.equal(state.commentRemoveCalls.length, 1, 'запись удалена');
    assert.deepEqual(
      got,
      [
        { ownerType: 'thought', ownerId: TARGET },
        { ownerType: 'link', ownerId: 'l1' },
      ],
      'сигналы несут реальные тип и id каждой цели fresh.targets',
    );
  });

  it('lib/ui/task-list.ts: галочка в панели задач обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [multiRecord({ body_md: '- [ ] задача', version: 1 })];
    state.taskItems = [
      {
        comment_id: 'multi1',
        line_no: 0,
        text: 'задача',
        period_from: null,
        period_to: null,
        due: '2026-11-20',
        auto_period: false,
        done: false,
        subject_thoughts: [],
        subject_state: 'active',
        parent_task: null,
        subtask: false,
        revision: 1,
        parsed_revision: 1,
        owner_type: 'thought',
        owner_id: OTHER,
        kind: 'permanent',
      },
    ];
    state.taskPatchResult = {
      results: [{ comment_id: 'multi1', line_no: 0, ok: true }],
      revisions: [multiRecord({ version: 2 })],
    };
    const { mountTaskList } = await import('../src/renderer/lib/ui/task-list.js');
    const host = new ShimElement('div');
    const handle = mountTaskList(host as unknown as HTMLElement, {
      source: { kind: 'thought', ownerId: TARGET },
      view: {
        headless: true,
        doneSection: 'collapsed',
        inactiveRows: 'filter',
        rowSubjectClouds: false,
        renderText: (node, item) => {
          node.textContent = item.text;
        },
      },
    });
    await flush(30);
    await flush(30);
    const check = host.querySelector('.ui-task-row-check') as unknown as ShimElement | null;
    assert.ok(check !== null, 'панель построила строку задачи');
    (check as any).checked = true;
    check!.emit('change', { target: check });
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после галочки панели задач');
    await flush(80);
    await flush(80);
    handle.destroy();

    assert.equal(state.taskPatchCalls.length, 1, 'tasks.patch вызван панелью задач');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('editor/date-chip-menu.ts: смена даты в записи обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    const body = 'см. [[2026-11-02]] и [[2026-11-05]]';
    state.comments = [multiRecord({ body_md: body, body_html: `<p>${body}</p>`, version: 4 })];
    const { __testing } = await import('../src/renderer/editor/date-chip-menu.js');
    await __testing.applyDateChange(
      {
        kind: 'view',
        commentId: 'multi1',
        offset: body.indexOf('2026-11-02'),
        ordinal: null,
        lineNo: null,
      } as never,
      '2026-11-02',
      '2026-11-10',
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после смены даты');
    await flush(80);
    await flush(80);

    assert.equal(state.commentUpdateCalls.length, 1, 'comments.update записал дату');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('editor/transclusion.ts: единая запись источника обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [
      multiRecord({ kind: 'permanent', body_md: 'Старое', body_html: '<p>Старое</p>', version: 5 }),
    ];
    const { commitTransclusionEdit } = await import('../src/renderer/editor/transclusion.js');
    const result = await commitTransclusionEdit({
      networkId: NET,
      saves: [{ key: TARGET, sourceId: TARGET, section: null, text: 'Новое' }],
      writeEnv: null,
    });
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после записи источника');
    await flush(80);
    await flush(80);

    assert.deepEqual(result.savedKeys, [TARGET], 'источник записан');
    assert.equal(state.commentUpdateCalls.length, 1, 'comments.update записал источник');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('renderer/drafts.ts: отправка черновика комментария обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [multiRecord({ version: 1 })];
    const { draftsInternals } = await import('../src/renderer/drafts.js');
    const outcome = await draftsInternals.sendDraft({
      id: 'd1',
      networkId: NET,
      entityType: 'comment',
      entityId: 'multi1',
      field: 'body_md',
      value: 'Из черновика',
      baseVersion: 1,
      status: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после черновика');
    await flush(80);
    await flush(80);

    assert.equal(outcome, 'sent', 'черновик отправлен');
    assert.equal(state.commentUpdateCalls.length, 1, 'comments.update вызван отправкой черновика');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('etn.comments.createMulti: многоцелевое создание обновляет метаданные вторичного владельца', async () => {
    const p = await prepare();
    state.comments = [];
    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.comments.createMulti(
      NET,
      [
        { owner_type: 'thought', owner_id: OTHER },
        { owner_type: 'thought', owner_id: TARGET },
      ],
      {
        kind: 'chronological',
        body_md: 'Новая запись',
        valid_from: '2026-02-01T00:00:00.000Z',
        valid_to: '2026-02-01T00:00:00.000Z',
      },
    );
    await waitFor(() => state.thoughtsGets.length === 1, 1500, 'GET после createMulti');
    await flush(80);
    await flush(80);

    assert.equal(state.commentCreateMultiCalls.length, 1, 'запись создана многоцелевой');
    assert.deepEqual(state.thoughtsGets, [TARGET], 'перечитан вторичный владелец TARGET');
    assertFreshMeta(p);
  });

  it('etn.properties.set на связи: обновляет метаданные открытой связи на месте', async () => {
    const link = makeLink('l1', {
      type_id: 'la',
      active: true,
      version: 1,
      updated_at: new Date(OLD_MS).toISOString(),
      updated_at_ms: OLD_MS,
      updated_by: 'u1',
    });
    const { scrollBox, editorInternals } = await mountLinkEditorHarness('metadata', link);
    const { formatDateTime } = await import('../src/renderer/lib/metadata.js');
    const before = readMetadata(scrollBox);
    const header0 = scrollBox.querySelector('.editor-fields');
    const buildsBefore = editorInternals.paneBuildCount('metadata');
    state.linksGetImpl = async () =>
      makeLink('l1', {
        type_id: 'la',
        active: true,
        version: 2,
        updated_at: NEW_ISO,
        updated_at_ms: NEW_MS,
        updated_by: 'u2',
      });

    const { etn } = await import('../src/renderer/lib/etn.js');
    await etn.properties.set(NET, 'link', 'l1', 'textProp', 'Новое значение');
    await waitFor(() => state.linksGets.length === 1, 1500, 'GET связи после properties.set');
    await flush(80);
    await flush(80);

    assert.deepEqual(state.setCalls, [{ key: 'textProp', value: 'Новое значение' }]);
    assert.deepEqual(state.linksGets, ['l1'], 'перечитана открытая связь l1');
    const after = readMetadata(scrollBox);
    assert.equal(after.values[2]!.textContent, '(u2)', 'автор изменения связи обновлён');
    assert.equal(
      after.values[3]!.textContent,
      formatDateTime(NEW_MS),
      'время изменения связи обновлено',
    );
    assert.ok(after.block === before.block, 'блок метаданных — тот же узел');
    assert.ok(
      after.values.length === before.values.length &&
        after.values.every((node, i) => node === before.values[i]),
      'строки значений — те же узлы',
    );
    assert.ok(scrollBox.querySelector('.editor-fields') === header0, 'шапка связи не пересоздана');
    assert.equal(
      editorInternals.paneBuildCount('metadata'),
      buildsBefore,
      'панель «Метаданные» не пересобиралась',
    );
  });
});
