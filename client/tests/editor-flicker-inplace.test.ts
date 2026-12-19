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

interface HarnessState {
  currentThought: any;
  focusResponses: any[];
  values: any[];
  updateCalls: Array<{ patch: any; version: number }>;
  setCalls: Array<{ key: string; value: unknown }>;
  focusCalls: number;
  tabs: string;
  updateResult: any;
  activeTab: string;
}

let state: HarnessState;

function freshState(activeTab = TAB): HarnessState {
  return {
    currentThought: makeThought(),
    focusResponses: [],
    values: [
      {
        id: 'v-text',
        owner_type: 'thought',
        owner_id: FOCUS,
        property_id: 'p-text',
        value: 'baseline',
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
      draftList: async () => [],
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: { list: async () => [], create: async () => undefined },
    attachments: { list: async () => [] },
    thoughts: {
      get: async () => state.currentThought,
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
      list: async () => [],
    },
    properties: {
      get: async () => state.values,
      set: async (_n: string, _ot: string, _oid: string, key: string, value: unknown) => {
        state.setCalls.push({ key, value });
        return true;
      },
      remove: async () => true,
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
    system: { openExternal: async () => '' },
    tasks: {
      list: async () => ({ items: [], cursor: null, max_revision: 1 }),
      patch: async () => ({ results: [], revisions: [] }),
    },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    links: { get: async () => null },
    linksApi: {},
    publications: { get: async () => null },
    history: { rotate: async () => undefined },
    trash: { list: async () => ({ items: [], total: 0 }) },
    networks: { list: async () => [] },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

async function flush(ms = 0): Promise<void> {
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
}

interface Mounted {
  host: ShimElement;
  scrollBox: ShimElement;
  store: any;
  editorInternals: any;
}

async function mountEditorHarness(activeTab: string): Promise<Mounted> {
  state = freshState(activeTab);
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
    editorTarget: null,
    structuresActiveThought: null,
    structuresActiveThoughtId: null,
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
  // нужную вкладку открываем штатным путём.
  if (activeTab === 'properties') {
    editorInternals.activateTab('properties');
    await flush(30);
    await flush(30);
  }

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
    assert.equal(header1, header0, 'шапка .editor-fields не пересоздана');
    assert.equal(title1, title0, 'поле заголовка — тот же узел');
    assert.equal(field1, field0, 'поле комментария не пересоздано');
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
    assert.equal(header1, header0, 'шапка .editor-fields не пересоздана при локальном сохранении');
    assert.equal(title1, title0, 'поле заголовка — тот же узел');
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
    assert.notEqual(header1, header0, 'смена типа обязана пересобрать шапку');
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
    assert.equal(tr1, tr0, 'строка tr — тот же узел');
    assert.equal(nameCell1, nameCell0, 'ячейка имени — тот же узел');
    assert.equal(input1, input0, 'input значения — тот же узел');
    assert.equal(multiTr1, multiTr0, 'соседняя строка tr не тронута');
    assert.equal(
      multiTr1.querySelector('.prop-name-cell'),
      multiNameCell0,
      'ячейка имени соседней строки не тронута',
    );
    assert.equal(
      multiTr1.querySelector('.value-chips-input'),
      multiInput0,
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
    assert.equal(tr1, tr0, 'строка tr — тот же узел');
    assert.equal(nameCell1, nameCell0, 'ячейка имени — тот же узел');
    assert.equal(input1, input0, 'input значения — тот же узел');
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
    assert.equal((globalThis as any).document.activeElement, input0, 'фокус в поле значения');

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
    assert.equal(tr1, tr0, 'строка tr не тронута');
    assert.equal(input1, input0, 'input значения — тот же узел, фокус не потерян');
    assert.equal((globalThis as any).document.activeElement, input1, 'фокус остался в поле');
    assert.equal(input1.value, 'draft', 'недописанный черновик не затёрт внешним значением');
  });
});
