/**
 * Tab-обход панели редактора: поведенческие проверки на СМОНТИРОВАННОМ
 * редакторе (задача d4286655, требование c3aeba74, блокеры верификатора 1–2).
 *
 * Что держим:
 *  • Alt+1..7 срабатывают при фокусе в любом месте панели (включая поле
 *    наименования) и молчат вне панели — фактическая область действия,
 *    уточнённая в требовании c3aeba74 ревизией 2026-12-06;
 *  • каждая вкладка мысли и связи имеет ожидаемые остановки Tab: заголовки
 *    групп, списки/таблицы — по одной остановке на контейнер, сплиттеры
 *    остаются остановками; зона перетаскивания вложений фокуса не имеет;
 *  • свёрнутая группа снимает тело из обхода, оставляя заголовок;
 *  • F2 на списке вложений и строке упоминания исполняет Enter-активацию;
 *  • F2 на строке дневника открывает правку записи (шов `lib/ui/table.ts`).
 *
 * Проверки идут по реальному DOM, который строят компоненты продукта, а не по
 * исходникам: сценарий стенда (ui-probe.d4286655-editor-tab-traversal)
 * проверяет те же шаги в живом клиенте.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Attachment, Comment, FocusResponse, Thought, ThoughtType } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/** Минимальное событие клавиатуры (форма — как в keymap.test.ts). */
interface FakeKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  // CodeMirror различает окно и узел через `instanceof Window`.
  (globalThis as any).Window = class Window {};
  (globalThis as any).MutationObserver = class {
    observe(): void {
      // наблюдение в шиме не требуется
    }
    disconnect(): void {
      // наблюдение в шиме не требуется
    }
    takeRecords(): unknown[] {
      return [];
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {
      // раскладки в шиме нет
    }
    unobserve(): void {
      // раскладки в шиме нет
    }
    disconnect(): void {
      // раскладки в шиме нет
    }
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => {
      const element = new ShimElement(tag);
      // Vaadin Grid в Node не загружается: фасаду таблицы нужен минимум
      // методов сетки (setItems зовёт clearCache).
      if (tag === 'vaadin-grid') {
        (element as any).clearCache = () => undefined;
        (element as any).scrollToIndex = () => undefined;
      }
      return element;
    },
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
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
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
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
  // CodeMirror берёт окно как `dom.ownerDocument.defaultView` и читает из него
  // `document` — без этой связи правка markdown-поля падает в шиме.
  win.document = (globalThis as any).document;
  ((globalThis as any).document as Record<string, unknown>).defaultView = win;
  (ShimElement.prototype as any).ownerDocument = (globalThis as any).document;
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

function thought(id: string, overrides: Partial<Thought> = {}): Thought {
  return {
    id,
    title: `Мысль ${id}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    description: null,
    synonyms: [],
    active: true,
    marked_for_deletion: false,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  } as Thought;
}

function makeType(id: string): ThoughtType {
  return {
    id,
    name: id,
    parent_id: null,
    is_root: true,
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
  } as ThoughtType;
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
  } as FocusResponse;
}

const attachment: Attachment = {
  id: 'a1',
  owner_type: 'thought',
  owner_id: 't1',
  kind: 'url',
  title: 'Вложение A1',
  description: null,
  url: 'https://example.test/a1',
  mime_type: null,
  size: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  created_by: 'u1',
} as unknown as Attachment;

const chronoComment: Comment = {
  id: 'c1',
  owner_type: 'thought',
  owner_id: 't1',
  kind: 'chronological',
  title: 'Запись',
  body_md: 'Текст записи',
  body_html: '<p>Текст записи</p>',
  valid_from: '2026-01-02T00:00:00.000Z',
  valid_to: null,
  use_time: false,
  version: 1,
  created_at: '2026-01-02T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  created_by: 'u1',
} as Comment;

/** Журнал обращений к `thoughts.focus` (вход активации строки упоминания). */
const focusCalls: string[] = [];

function installEtn(): void {
  const api = {
    ui: {
      getState: async (_networkId: string, key: string) =>
        key === 'editor_active_tab' ? 'main' : null,
      setState: async () => undefined,
    },
    comments: {
      list: async () => [chronoComment],
      create: async () => undefined,
      get: async () => chronoComment,
      update: async () => chronoComment,
      remove: async () => undefined,
    },
    attachments: {
      list: async () => [attachment],
      getContent: async () => ({ kind: 'url', url: attachment.url }),
      search: async () => [],
    },
    thoughts: {
      get: async (_networkId: string, id: string) => thought(id),
      resolve: async (_networkId: string, ids: string[]) => ids.map((id) => thought(id)),
      focus: async (_networkId: string, id: string) => {
        focusCalls.push(id);
        return makeFocus(thought(id));
      },
      backlinks: async () => [],
      mentions: async () => [
        { owner_type: 'thought', owner_id: 'm1', title: 'Упоминание M1', snippet: 'текст' },
      ],
      neighbors: async (_networkId: string, _id: string, dir: string) =>
        dir === 'parents' ? [{ id: 'p1', title: 'Родитель P1' }] : [],
      // Вкладка «Граф» грузит соседей страницами до total (T1 608c9f2f).
      neighborsPage: async (
        _networkId: string,
        _id: string,
        dir: string,
        limit: number,
        offset: number,
      ) => {
        const items = dir === 'parents' ? [{ id: 'p1', title: 'Родитель P1' }] : [];
        return { items, total: items.length, limit, offset };
      },
      update: async () => thought('t1'),
    },
    properties: { get: async () => [] },
    propertyRegistry: { list: async () => [] },
    types: { listTypeProperties: async () => [] },
    tasks: {
      list: async () => ({
        items: [
          {
            comment_id: 'c1',
            line_no: 0,
            text: 'задача',
            period_from: null,
            period_to: null,
            due: '2026-11-14',
            auto_period: false,
            done: false,
            subject_thoughts: [],
            subject_state: 'active',
            parent_task: null,
            subtask: false,
            revision: 1,
            parsed_revision: 1,
            owner_type: 'thought',
            owner_id: 't1',
            kind: 'chronological',
          },
        ],
        cursor: null,
        max_revision: 2,
      }),
      patch: async () => ({ results: [], revisions: [] }),
    },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    links: {
      get: async () => null,
      listByThought: async () => ({
        by_type: [],
        untyped_parents: [
          {
            link: {
              id: 'l1',
              type_id: null,
              source_id: 'p1',
              target_id: 't1',
              comment: null,
              active: true,
              version: 1,
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            },
            target_thought: { id: 'p1', title: 'Родитель P1' },
          },
        ],
        untyped_children: [],
      }),
      update: async () => undefined,
    },
    publications: { usage: async () => ({ publications: [] }) },
    history: { rotate: async () => undefined },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

const NET = 'n1';

async function flush(): Promise<void> {
  for (let i = 0; i < 16; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

interface Harness {
  host: ShimElement;
  scrollBox: ShimElement;
  activateTab(id: string): Promise<void>;
  pane(): ShimElement | null;
  destroy(): void;
  editor: typeof import('../src/renderer/editor/editor.js');
}

async function setup(options: { owner?: 'thought' | 'link' } = {}): Promise<Harness> {
  shimDom();
  installEtn();
  focusCalls.length = 0;

  const { store } = await import('../src/renderer/state.js');
  const keymap = await import('../src/renderer/lib/keymap.js');
  const registry = await import('../src/renderer/lib/action-registry.js');
  keymap.keymapInternals.reset();
  registry.actionRegistryInternals.reset();
  const { initKeyboard } = await import('../src/renderer/app.js');
  initKeyboard();
  const { mountEditor } = await import('../src/renderer/editor/editor.js');
  const { resetEventRouter } = await import('../src/renderer/lib/live/event-router.js');
  resetEventRouter();

  const owner = options.owner ?? 'thought';
  const ownerThought = thought('t1');
  store.update({
    networkId: NET,
    focus: makeFocus(ownerThought),
    thoughtTypes: [makeType('root')],
    editorTarget:
      owner === 'link'
        ? {
            kind: 'link',
            id: 'l1',
            link: {
              id: 'l1',
              source_id: 't1',
              target_id: 't2',
              type_id: null,
              comment: null,
              active: true,
              version: 1,
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            },
          }
        : { kind: 'thought', id: 't1', thought: ownerThought },
    collapsedGroups: {},
    showInactive: true,
  } as any);

  const host = new ShimElement('div');
  (globalThis as any).document.body.append(host);
  mountEditor(host as unknown as HTMLElement);
  await flush();
  // Активная вкладка — модульное состояние, переживающее перемонтирование:
  // каждый тест начинает с «Основного» (или «Основного» связи).
  const editor = await import('../src/renderer/editor/editor.js');
  editor.editorInternals.activateTab('main');
  await flush();
  const scrollBox = host.children[1] as unknown as ShimElement;

  const harness: Harness = {
    host,
    scrollBox,
    editor,
    async activateTab(id: string): Promise<void> {
      harness.editor.editorInternals.activateTab(id as any);
      await flush();
    },
    pane(): ShimElement | null {
      const paneHost = scrollBox.children.find(
        (child: any) => child.classList?.contains('tab-pane-root'),
      ) as ShimElement | undefined;
      return (paneHost?.children[0] as ShimElement | undefined) ?? null;
    },
    destroy(): void {
      host.replaceChildren();
    },
  };
  return harness;
}

/** Заголовки групп активной панели в DOM-порядке. */
function groupHeaders(pane: ShimElement): ShimElement[] {
  return pane.querySelectorAll('.group-header') as unknown as ShimElement[];
}

/** Кнопки полосы вкладок. */
function tabButtons(host: ShimElement): ShimElement[] {
  return host.querySelectorAll('.editor-tab') as unknown as ShimElement[];
}

describe('Alt+цифры: область действия — панель редактора (блокер верификатора 1)', () => {
  it('Alt+3 из поля наименования переключает вкладку, вне панели — молчит', async () => {
    const h = await setup();
    try {
      const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
      const containers = await import('../src/renderer/lib/tab-containers.js');
      const title = h.scrollBox.querySelector('.editor-title-input') as unknown as ShimElement;
      assert.ok(title, 'поле наименования в шапке редактора есть');

      (globalThis as any).document.activeElement = title;
      containers.tabContainerInternals.sync();
      assert.equal(containers.tabContainerInternals.contextActive(), true, 'фокус в панели — контекст активен');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: '3', code: 'Digit3', altKey: true })),
        true,
        'Alt+3 из поля наименования перехвачен панелью',
      );
      assert.equal(
        tabButtons(h.host).findIndex((button) => button.classList.contains('active')),
        2,
        'активна третья вкладка',
      );

      const outside = new ShimElement('button', 'outside');
      (globalThis as any).document.body.append(outside);
      (globalThis as any).document.activeElement = outside;
      containers.tabContainerInternals.sync();
      assert.equal(containers.tabContainerInternals.contextActive(), false, 'вне панели контекста нет');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: '1', code: 'Digit1', altKey: true })),
        false,
        'вне панели Alt+1 не перехватывается',
      );
    } finally {
      h.destroy();
    }
  });
});

describe('остановки Tab по вкладкам мысли (требование c3aeba74)', () => {
  it('«Основное»: поле комментария и заголовки групп — остановки, свёрнутая группа тела не оставляет', async () => {
    const h = await setup();
    try {
      const pane = h.pane();
      assert.ok(pane, 'панель «Основное» собрана');
      const title = h.scrollBox.querySelector('.editor-title-input') as unknown as ShimElement;
      assert.ok(title, 'поле наименования в шапке редактора есть');
      assert.ok(title.tabIndex >= 0, 'поле наименования — остановка Tab шапки');
      const headers = groupHeaders(pane!);
      assert.ok(headers.length >= 1, 'в «Основном» есть заголовки групп');
      for (const header of headers) assert.equal(header.tabIndex, 0, 'заголовок группы — остановка Tab');
      const view = pane!.querySelector('.md-field-view') as unknown as ShimElement | null;
      assert.ok(view !== null, 'поле просмотра постоянного комментария есть');
      assert.ok(view!.tabIndex >= 0, 'поле просмотра — остановка Tab');

      const { setGroupExpanded } = await import('../src/renderer/editor/group.js');
      const group = pane!.querySelector('.group') as unknown as ShimElement;
      assert.equal(setGroupExpanded(group as unknown as HTMLElement, false), true);
      assert.ok(
        group.querySelector(':scope > .group-body') === null,
        'тело свёрнутой группы снято',
      );
      assert.equal(group.querySelector('.group-header')!.tabIndex, 0, 'заголовок остался остановкой');
    } finally {
      h.destroy();
    }
  });

  it('«Свойства»: заголовки групп и таблицы — по одной остановке, сплиттеры — остановки', async () => {
    const h = await setup();
    try {
      await h.activateTab('properties');
      const pane = h.pane()!;
      const headers = groupHeaders(pane);
      assert.ok(headers.length >= 2, 'группы «Свойства типа» и «Свойства вне типа»');
      for (const header of headers) assert.equal(header.tabIndex, 0, 'заголовок группы — остановка Tab');
      const typeBody = pane.querySelector('.properties-type-body') as unknown as ShimElement;
      const outsideBody = pane.querySelector('.properties-outside-body') as unknown as ShimElement;
      assert.ok(typeBody, 'тело «Свойства типа» собрано');
      assert.ok(outsideBody, 'тело «Свойства вне типа» собрано');
      // Без каретки Tab-стоп — ПЕРВАЯ строка тела (работа 0d842b67): Tab
      // входит в таблицу на строку, а не на корень; корень вне Tab-обхода.
      assert.equal(typeBody.tabIndex, -1, 'корень «Свойства типа» вне Tab-обхода');
      assert.equal(outsideBody.tabIndex, -1, 'корень «Свойства вне типа» вне Tab-обхода');
      for (const body of [typeBody, outsideBody]) {
        const cells = body.querySelectorAll('.prop-name-cell') as unknown as ShimElement[];
        const stops = cells.filter((cell) => cell.tabIndex === 0);
        assert.equal(
          stops.length,
          cells.length > 0 ? 1 : 0,
          'без каретки в теле не больше одной остановки — у первой строки',
        );
        for (const stop of stops) {
          assert.ok(stop === cells[0], 'остановка без каретки — ячейка имени первой строки');
        }
      }
      const splitters = pane.querySelectorAll('.row-splitter') as unknown as ShimElement[];
      assert.ok(splitters.length >= 1, 'между группами есть сплиттер');
      for (const splitter of splitters) assert.ok(splitter.tabIndex >= 0, 'сплиттер — остановка Tab');
      const headerButtons = (pane.querySelectorAll('.group-header button') as unknown as ShimElement[])
        .concat(pane.querySelectorAll('button.prop-outside-add') as unknown as ShimElement[]);
      assert.ok(headerButtons.length >= 1, 'кнопка действия в шапке группы есть');
      for (const button of headerButtons) assert.ok(button.tabIndex >= 0, 'кнопка шапки — остановка Tab');
    } finally {
      h.destroy();
    }
  });

  it('«Вложения»: список — одна остановка, зона перетаскивания фокуса не имеет, сплиттер — остановка', async () => {
    const h = await setup();
    try {
      await h.activateTab('attachments');
      const pane = h.pane()!;
      const list = pane.querySelector('.attachments-list') as unknown as ShimElement;
      assert.ok(list, 'список вложений собран');
      // Roving-режим (стандарт 6136196f, задача 9ccc567b): корень списка вне
      // Tab-обхода, единственная остановка — строка вложения (без каретки первая).
      assert.equal(list.tabIndex, -1, 'корень списка вложений вне Tab-обхода');
      const rows = list.querySelectorAll('.attachment-item') as unknown as ShimElement[];
      assert.ok(rows.length >= 1, 'строки вложений построены');
      const rowStops = rows.filter((row) => row.tabIndex === 0);
      assert.equal(rowStops.length, 1, 'у списка вложений ровно одна остановка Tab — у строки');
      assert.ok(rowStops[0] === rows[0], 'без каретки остановка — первая строка');
      for (const row of rows) {
        for (const control of row.querySelectorAll('button, [tabindex]') as unknown as ShimElement[]) {
          assert.ok(control.tabIndex < 0, 'кнопки строки выведены из Tab-обхода');
        }
      }
      const drop = pane.querySelector('.attachments-drop') as unknown as ShimElement;
      assert.ok(drop, 'зона перетаскивания есть');
      assert.equal(drop.hasAttribute('tabindex'), false, 'зона перетаскивания НЕ остановка Tab (фокуса нет)');
      const actions = pane.querySelector('.attachments-actions') as unknown as ShimElement;
      assert.ok(actions, 'панель действий вложений есть');
      const actionStops = (actions.children as unknown as ShimElement[]).filter(
        (node) => node.tabIndex >= 0 && !node.hasAttribute('disabled'),
      );
      assert.ok(actionStops.length >= 1, 'кнопка «Добавить вложение» — остановка Tab');
      const splitter = pane.querySelector('.row-splitter') as unknown as ShimElement;
      assert.ok(splitter, 'сплиттер списка и просмотрщика есть');
      assert.ok(splitter.tabIndex >= 0, 'сплиттер — остановка Tab');
    } finally {
      h.destroy();
    }
  });

  it('«Упоминания»: заголовки групп — остановки; раскрытая группа даёт одну остановку списка', async () => {
    const h = await setup();
    try {
      await h.activateTab('links');
      const pane = h.pane()!;
      const headers = groupHeaders(pane);
      assert.ok(headers.length >= 3, 'три группы: ссылки, упоминания, публикации');
      for (const header of headers) assert.equal(header.tabIndex, 0, 'заголовок группы — остановка Tab');
      const { setGroupExpanded } = await import('../src/renderer/editor/group.js');
      const mentionsGroup = headers[1]!.closest('.group') as unknown as ShimElement;
      assert.equal(setGroupExpanded(mentionsGroup as unknown as HTMLElement, true), true);
      await flush();
      const body = mentionsGroup.querySelector('.mentions-body') as unknown as ShimElement;
      assert.ok(body, 'тело группы упоминаний построено');
      // Roving-режим (стандарт 6136196f, задача 9ccc567b): корень списка вне
      // Tab-обхода, остановка — строка упоминания (без каретки первая).
      assert.equal(body.tabIndex, -1, 'корень списка упоминаний вне Tab-обхода');
      const rows = body.querySelectorAll('.mention-item') as unknown as ShimElement[];
      assert.ok(rows.length >= 1, 'строки упоминаний построены');
      const rowStops = rows.filter((row) => row.tabIndex === 0);
      assert.equal(rowStops.length, 1, 'у списка упоминаний ровно одна остановка Tab — у строки');
      assert.ok(rowStops[0] === rows[0], 'без каретки остановка — первая строка');
    } finally {
      h.destroy();
    }
  });

  it('«Дневник»: таблица — одна остановка; «Метаданные» — фокусируемые кнопки', async () => {
    const h = await setup();
    try {
      await h.activateTab('chrono');
      const chronoPane = h.pane()!;
      const table = chronoPane.querySelector('.ui-table') as unknown as ShimElement;
      assert.ok(table, 'таблица дневника собрана');
      assert.equal(table.tabIndex, 0, 'таблица дневника — одна остановка Tab');

      await h.activateTab('metadata');
      const metaPane = h.pane()!;
      const focusables = (metaPane.querySelectorAll('button, input, [tabindex]') as unknown as ShimElement[])
        .filter((node) => node.tabIndex >= 0 && !node.hasAttribute('disabled'));
      assert.ok(focusables.length >= 1, 'на вкладке «Метаданные» есть остановки Tab');
    } finally {
      h.destroy();
    }
  });

  it('«Граф»: мини-граф — одна остановка Tab (svg)', async () => {
    const h = await setup();
    try {
      await h.activateTab('graph');
      await flush();
      const pane = h.pane()!;
      assert.ok(pane.querySelector('.graph-tab') !== null, 'вкладка «Граф» собрана');
      let svg: ShimElement | null = null;
      for (let attempt = 0; attempt < 40 && svg === null; attempt += 1) {
        svg = pane.querySelector('svg') as unknown as ShimElement | null;
        if (svg === null) await flush();
      }
      assert.ok(
        svg !== null,
        `мини-граф отрисован (текст вкладки: ${pane.querySelector('.graph-tab')?.textContent ?? ''})`,
      );
      assert.equal(svg!.getAttribute('tabindex'), '0', 'svg мини-графа — одна остановка Tab');
    } finally {
      h.destroy();
    }
  });

  it('редактор связи: три вкладки без наименования, вход не упирается в поле наименования', async () => {
    const h = await setup({ owner: 'link' });
    try {
      assert.equal(tabButtons(h.host).length, 3, 'у связи три вкладки');
      assert.ok(
        h.scrollBox.querySelector('.editor-title-input') === null,
        'поля наименования у связи нет',
      );
      const mainPane = h.pane()!;
      const entry = h.editor.editorPanelEntryTarget();
      if (entry !== null) {
        assert.ok(mainPane.contains(entry as unknown as ShimElement), 'цель входа связи лежит в активной панели');
        assert.ok(entry.isConnected !== false, 'цель входа подключена');
      }

      await h.activateTab('links');
      const linksPane = h.pane()!;
      assert.ok(
        linksPane.querySelector('.link-thoughts-tab') !== null,
        'вкладка «Мысль» связи собрана',
      );
    } finally {
      h.destroy();
    }
  });
});

describe('F2 на строке (шов контейнеров)', () => {
  it('вложения: F2 выбирает текущее вложение — как Enter', async () => {
    const h = await setup();
    try {
      await h.activateTab('attachments');
      const list = h.pane()!.querySelector('.attachments-list') as unknown as ShimElement;
      const row = list.querySelector('.attachment-item') as unknown as ShimElement;
      assert.ok(row, 'строка вложения построена');
      const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
      list.dispatchEvent({ type: 'focusin', bubbles: true, target: list });
      list.focus();
      assert.equal(dispatchKeyEvent(keyEvent({ key: 'ArrowDown', code: 'ArrowDown' })), true, 'стрелка вниз сделала строку текущей');
      await flush();
      const { editorCommandInternals } = h.editor;
      assert.equal(editorCommandInternals.handlers['editor.editCurrent']!(), true, 'F2 обработан панелью');
      await flush();
      assert.equal(row.classList.contains('selected'), true, 'F2 выбрал вложение (как Enter)');
    } finally {
      h.destroy();
    }
  });

  it('упоминания: F2 на строке активирует её — запрос фокуса владельцу', async () => {
    const h = await setup();
    try {
      await h.activateTab('links');
      const { setGroupExpanded } = await import('../src/renderer/editor/group.js');
      const header = groupHeaders(h.pane()!)[1]!;
      const group = header.closest('.group') as unknown as ShimElement;
      setGroupExpanded(group as unknown as HTMLElement, true);
      await flush();
      const box = group.querySelector('.mentions-body') as unknown as ShimElement;
      assert.ok(box, 'тело группы упоминаний построено');
      const row = group.querySelector('.mention-item') as unknown as ShimElement | null;
      assert.ok(row, 'строка упоминания построена');
      const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
      box.dispatchEvent({ type: 'focusin', bubbles: true, target: box });
      box.focus();
      assert.equal(dispatchKeyEvent(keyEvent({ key: 'ArrowDown', code: 'ArrowDown' })), true, 'стрелка вниз сделала упоминание текущим');
      await flush();
      const { editorCommandInternals } = h.editor;
      assert.equal(editorCommandInternals.handlers['editor.editCurrent']!(), true, 'F2 обработан панелью');
      await flush();
      assert.deepEqual(focusCalls, ['m1'], 'F2 активировал упоминание (фокус владельцу)');
    } finally {
      h.destroy();
    }
  });

  it('дневник: F2 на текущей строке открывает правку записи', async () => {
    const h = await setup();
    try {
      await h.activateTab('chrono');
      const table = h.pane()!.querySelector('.ui-table') as unknown as ShimElement;
      assert.ok(table, 'таблица дневника собрана');
      await flush();
      const { editorCommandInternals } = h.editor;
      table.dispatchEvent({ type: 'focusin', bubbles: true, target: table });
      table.focus();
      const before = (h.pane()!.querySelector('.chrono-editor') as unknown as ShimElement).textContent;
      assert.equal(editorCommandInternals.handlers['editor.editCurrent']!(), true, 'F2 обработан панелью');
      await flush();
      const after = (h.pane()!.querySelector('.chrono-editor') as unknown as ShimElement).textContent;
      assert.notEqual(after, before, 'F2 открыл правку записи (редактор перестроен)');
      const editorField =
        h.pane()!.querySelector('.chrono-title') ??
        h.pane()!.querySelector('.md-field');
      assert.ok(editorField !== null, 'в области правки появилось поле');
    } finally {
      h.destroy();
    }
  });
});
