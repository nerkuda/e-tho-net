/**
 * Вкладка «Дневник» редактора: `Esc` в теле записи отменяет правку ЦЕЛИКОМ
 * (ошибка `1d696c75`).
 *
 * Тело вкладки на каждом `onInput` пишет черновик (`bodyDraft = md`), а по `Esc`
 * поле откатывается само (`commitOrRevert` делает `editor.setValue(currentMd,
 * true)` — silent, `onInput` не приходит) — черновик оставался с отменённым
 * текстом. Надпись заголовка в просмотре (`titleLabel`) берёт производный
 * заголовок из `bodyDraft`, поэтому запись без своего `title` показывала первую
 * строку ОТМЕНЁННОГО текста до ближайшей перезагрузки данных.
 *
 * Проверяется поведенчески: реальный `mountEditor` под DOM-шимом (образец —
 * `renderer-editor-open-record.test.ts`) и мок `etn.comments.*`:
 *   - правка первой строки тела → `Esc`: заголовок записи без `title` показывает
 *     первую строку СОХРАНЁННОГО текста, поле — сохранённый текст, PATCH нет;
 *   - `Ctrl+Enter` после правки: набранный текст уходит в PATCH, заголовок
 *     показывает его первую строку;
 *   - `Esc` следующей правки возвращает к ЗАКОММИЧЕННОМУ тексту, а не к
 *     построенному (коммит не отменяется).
 *
 * Границы покрытия. Чекбокс задачи В ПРОСМОТРЕ — второй путь коммита `body_md`
 * (остаток того же класса): он живёт в DOM, который рисует `innerHTML`, а шим
 * HTML на узлы не разбирает — инпута чекбокса в шиме нет. Этот путь проверяет
 * GUI-сценарий `client/scripts/ui-probe.1d696c75-task-checkbox-esc.scenario.json`
 * (реальный Chromium, скрытое окно). Запись тела из меню ПРОСМОТРА
 * (`saveRecordBody`) шиму тоже недостижима: нужны выделение по размеченному
 * просмотру и клик по пункту меню с диалогом команды. Её `committedMd` — та же
 * пара строк, что у коммита правки; решение о непокрытии зафиксировано в хроно
 * ошибки `1d696c75`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';

import type { Comment, FocusResponse, Thought } from '@etn/shared';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NET = 'n1';

/** Запись БЕЗ своего `title` — заголовок производный, из первой строки тела. */
const SAVED_BODY = 'Сохранённая первая строка\n\nВторой абзац сохранённого текста.';
/** Набор в правке: первая строка другая — отменённый по `Esc` текст. */
const TYPED_BODY = 'Отменённая первая строка\n\nВторой абзац сохранённого текста.';

/**
 * Элемент шима, годный для вендорской сетки: фасад списков (`lib/ui/table.ts`)
 * в тестах работает через адаптер, который ждёт у `<vaadin-grid>` методы Grid
 * (шапка `table-grid.ts`). Копия стаба из `renderer-editor-open-record.test.ts`.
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
  // `instanceof HTMLElement` проверяет фокус-логика продукта — шим и есть HTMLElement.
  (globalThis as any).HTMLElement = ShimElement;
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
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  // Продукт зовёт глобальный `getComputedStyle` (раскладка вкладок и полей) —
  // шим обязан отдать его и на `globalThis`, и на `window`.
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
  (globalThis as any).document = {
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
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
  };
  // Поле markdown читает `ownerDocument`/`getSelection` у своих узлов
  // (позиция каретки, выделение просмотра) — как в тесте настроек сети.
  (ShimElement.prototype as any).ownerDocument = (globalThis as any).document;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = (globalThis as any).document;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  // Кадры CodeMirror в шиме не исполняются (как в тесте настроек сети):
  // синхронный `requestAnimationFrame` запускал измерение прямо в конструкторе
  // `EditorView`, до готовности `observer`.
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
  // CodeMirror берёт окно у `ownerDocument.defaultView` (`get win`), а
  // наблюдение за DOM — через глобальный `MutationObserver`.
  (globalThis as any).document.defaultView = win;
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* раскладка/мутации в шиме не наблюдаются */
    }
    disconnect(): void {
      /* no-op */
    }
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

function makeComment(input: { id: string; ownerId: string; body: string }): Comment {
  return {
    id: input.id,
    owner_type: 'thought',
    owner_id: input.ownerId,
    targets: [{ owner_type: 'thought', owner_id: input.ownerId }],
    kind: 'chronological',
    title: null,
    body_md: input.body,
    body_html: `<p>${input.body.replaceAll('\n\n', ' ')}</p>`,
    valid_from: '2026-02-01T00:00:00.000Z',
    valid_to: '2026-02-01T00:00:00.000Z',
    use_time: false,
    version: 1,
    created_at: '2026-02-01T00:00:00.000Z',
    updated_at: '2026-02-01T00:00:00.000Z',
    created_by: 'u1',
    updated_by: 'u1',
  };
}

/** Один `PATCH` записи — предмет проверки «сохранение уносит набранный текст». */
interface CommentPatch {
  id: string;
  fields: Record<string, unknown>;
}

/** «Серверное» состояние одной записи: мок помнит тело и версию между PATCH. */
interface EtnMock {
  patches: CommentPatch[];
  record: Comment;
}

/**
 * Мок `window.etn`: список записей владельца, чтение и запись одной записи.
 * Семантика `update` — как у сервера: патч применяется, версия растёт, а `get`
 * отдаёт актуальное тело (коммит перечитывает версию перед записью).
 */
function installEtn(record: Comment): EtnMock {
  const mock: EtnMock = { patches: [], record: { ...record } };
  const win = (globalThis as any).window as Record<string, any>;
  win.etn = {
    ui: {
      getState: async () => 'main',
      setState: async () => undefined,
    },
    comments: {
      list: async (_networkId: string, ownerType: string, ownerId: string) =>
        mock.record.owner_type === ownerType && mock.record.owner_id === ownerId
          ? [mock.record]
          : [],
      get: async () => ({ ...mock.record }),
      update: async (_networkId: string, id: string, fields: Record<string, unknown>) => {
        mock.patches.push({ id, fields });
        const body = typeof fields['body_md'] === 'string' ? fields['body_md'] : mock.record.body_md;
        mock.record = {
          ...mock.record,
          ...(fields as Partial<Comment>),
          id,
          body_md: body,
          body_html: `<p>${body.replaceAll('\n\n', ' ')}</p>`,
          version: mock.record.version + 1,
          updated_at: new Date().toISOString(),
        };
        return { ...mock.record };
      },
    },
    attachments: { list: async () => [] },
    thoughts: {
      get: async (_networkId: string, id: string) => makeThought(id, id),
    },
    properties: { get: async () => [] },
    types: { listTypeProperties: async () => [] },
    admin: { listUsers: async () => [] },
    networks: { listMembers: async () => [] },
  };
  return mock;
}

/** Даёт осесть асинхронным цепочкам редактора (render, сборка вкладок, reload). */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** Надпись заголовка открытой записи в нижней области вкладки «Дневник». */
function shownRecordTitle(scrollBox: ShimElement): string {
  return scrollBox.querySelector('.chrono-title-view')?.textContent ?? '';
}

/** Поле markdown тела открытой записи на вкладке «Дневник». */
function recordField(scrollBox: ShimElement): ShimElement {
  // Селектор потомка шим не разбирает — идём по классам предикатом.
  const tab = scrollBox.findAll((el) => el.classList.contains('chrono-tab'))[0];
  assert.ok(tab !== undefined, 'панель «Дневника» построена');
  const fields = tab!.findAll((el) => el.classList.contains('md-field'));
  assert.equal(fields.length, 1, 'поле тела записи построено ровно одно');
  return fields[0]!;
}

/** Войти в правку тела и вернуть его редактор. */
function enterEdit(field: ShimElement): EditorView {
  markdownFieldModule.editMarkdownField(field as unknown as HTMLElement);
  const editorDom = field.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

/** Заменить весь текст поля так, как это делает вставка пользователя. */
function replaceAll(view: EditorView, text: string): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    userEvent: 'input.paste',
  });
}

/** Нажатие через диспетчер клиента: его отдаёт верхний слой правки поля. */
function pressKey(key: string, modifiers: { ctrlKey?: boolean } = {}): boolean {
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
  return keymapModule.dispatchKeyEvent(event as unknown as KeyboardEvent);
}

async function mountThoughtEditor(thought: Thought): Promise<{
  editor: typeof import('../src/renderer/editor/editor.js');
  scrollBox: ShimElement;
}> {
  const editor = await import('../src/renderer/editor/editor.js');
  const { store } = await import('../src/renderer/state.js');
  store.update({
    networkId: NET,
    focus: makeFocus(thought),
    editorTarget: null,
    selectedLinkId: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    collapsedGroups: {},
  } as any);
  const host = new ShimElement('div');
  editor.mountEditor(host as any);
  await flush();
  const scrollBox = host.children[1] as ShimElement;
  return { editor, scrollBox };
}

const RECORD = makeComment({ id: 'c1', ownerId: 't1', body: SAVED_BODY });

const markdownFieldModule = await import('../src/renderer/editor/markdown-field.js');
const keymapModule = await import('../src/renderer/lib/keymap.js');

describe('вкладка «Дневник»: Esc в теле отменяет правку целиком (1d696c75)', () => {
  it('Esc: заголовок записи без title показывает сохранённую первую строку', async () => {
    shimDom();
    const mock = installEtn(RECORD);
    const { editor, scrollBox } = await mountThoughtEditor(makeThought('t1', 'T1'));

    editor.openRecordInEditor('t1', 'c1');
    await flush();
    assert.equal(shownRecordTitle(scrollBox), 'Сохранённая первая строка', 'до правки');

    const field = recordField(scrollBox);
    const view = enterEdit(field);
    replaceAll(view, TYPED_BODY);

    assert.equal(pressKey('Escape'), true, 'Esc принят верхним слоем правки поля');

    assert.equal(
      markdownFieldModule.markdownFieldValue(field as unknown as HTMLElement),
      SAVED_BODY,
      'поле вернулось к сохранённому тексту',
    );
    assert.equal(
      shownRecordTitle(scrollBox),
      'Сохранённая первая строка',
      'надпись заголовка — из СОХРАНЁННОГО текста, а не из отменённого по Esc',
    );
    assert.equal(mock.patches.length, 0, 'отменённая правка не уходит на сервер');
  });

  it('Ctrl+Enter: набранный текст уходит в PATCH и становится заголовком', async () => {
    shimDom();
    const mock = installEtn(RECORD);
    const { editor, scrollBox } = await mountThoughtEditor(makeThought('t1', 'T1'));

    editor.openRecordInEditor('t1', 'c1');
    await flush();

    const field = recordField(scrollBox);
    const view = enterEdit(field);
    replaceAll(view, TYPED_BODY);
    assert.equal(pressKey('Enter', { ctrlKey: true }), true, 'Ctrl+Enter принят полем');
    await flush();

    assert.equal(mock.patches.length, 1, 'ровно один PATCH записи');
    assert.equal(mock.patches[0]!.fields['body_md'], TYPED_BODY, 'ушёл набранный текст');
    assert.equal(
      shownRecordTitle(scrollBox),
      'Отменённая первая строка',
      'заголовок показывает первую строку сохранённого текста',
    );
  });

  it('Esc после коммита возвращает к закоммиченному тексту, а не к построенному', async () => {
    shimDom();
    const mock = installEtn(RECORD);
    const { editor, scrollBox } = await mountThoughtEditor(makeThought('t1', 'T1'));

    editor.openRecordInEditor('t1', 'c1');
    await flush();

    // Первая правка коммитится: текст фиксируется и в поле, и в черновике.
    const field = recordField(scrollBox);
    const first = enterEdit(field);
    replaceAll(first, TYPED_BODY);
    assert.equal(pressKey('Enter', { ctrlKey: true }), true, 'первый Ctrl+Enter');
    await flush();
    assert.equal(mock.patches.length, 1, 'первый коммит записан');

    // Вторая правка отменяется: заголовок и поле — из ЗАКОММИЧЕННОГО текста.
    const second = enterEdit(field);
    replaceAll(second, 'Черновик второй правки');
    assert.equal(pressKey('Escape'), true, 'Esc второй правки');
    assert.equal(
      markdownFieldModule.markdownFieldValue(field as unknown as HTMLElement),
      TYPED_BODY,
      'поле — закоммиченный текст',
    );
    assert.equal(
      shownRecordTitle(scrollBox),
      'Отменённая первая строка',
      'заголовок — из закоммиченного текста, коммит Esc не отменяет',
    );
    assert.equal(mock.patches.length, 1, 'Esc не пишет на сервер');
  });
});
