/**
 * Подсказка при отказе «внешний путь не хранится на сервере» (0.17.2,
 * задача d59db37e; контракт отказа — ошибка 079163d8).
 *
 * Сервер читает и пишет файл вложения только внутри каталога вложений сети;
 * внешний путь при выключенном разрешении отвечает `404 NOT_FOUND` с
 * `details: { field: 'file_path', reason: 'not_server_stored' }` — одинаково
 * для `GET` и `PUT …/content`. Клиент различает эту причину по
 * машиночитаемому `details.reason` и показывает подсказку
 * `attachments.externalPathNotStored` вместо общего текста отказа:
 *  1) чтение — встроенный просмотр текстового вложения (`showTextEditor`,
 *     `attachments.getContent`);
 *  2) сохранение — запись правки поля (`onSave`, `attachments.updateContent`).
 * Прочие ошибки (например, `500`) идут прежним путём: общий текст чтения
 * `attachments.notSucceededReadFile` и общий текст сбоя записи
 * `comment.save.failed`.
 *
 * Путь проверки — реальный: панель `buildAttachmentsPane` под DOM-шимом,
 * чтение — клик по строке вложения, сохранение — правка живого поля
 * (`createMarkdownField` + CodeMirror 6) с коммитом `Ctrl+Enter`; ответы
 * `GET`/`PUT` подменяются заглушками `window.etn.attachments`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { EditorView, runScopeHandlers } from '@codemirror/view';
import { EtnError, type Attachment, type Thought } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/** События документа (шим ведёт их вручную, как и остальные DOM-тесты). */
const documentListeners = new Map<string, Set<(event: any) => void>>();

/** Таймеры, заведённые продуктом через `window.setTimeout` (тосты, отложенный коммит). */
const timers: number[] = [];

class ShimCustomEvent {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

/**
 * DOM-шим: объединение наборов, нужных панели вложений (события, таймеры,
 * ResizeObserver) и живому полю markdown (CodeMirror 6, MutationObserver,
 * matchMedia, localStorage, раскладка через `getComputedStyle`).
 */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  // CodeMirror различает окно и узел через `instanceof Window`.
  (globalThis as any).Window = class Window {};
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  };
  const computed = (): any => ({
    paddingLeft: '0px',
    paddingRight: '0px',
    getPropertyValue: () => '',
  });
  (globalThis as any).getComputedStyle = computed;

  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => {
      const node = new ShimElement('#text');
      node.textContent = text;
      return node;
    },
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: (type: string, handler: (event: any) => void) => {
      const set = documentListeners.get(type) ?? new Set();
      set.add(handler);
      documentListeners.set(type, set);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      documentListeners.get(type)?.delete(handler);
    },
    dispatchEvent: (event: any): boolean => {
      for (const handler of [...(documentListeners.get(event.type) ?? [])]) handler(event);
      return true;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
    hasFocus: () => false,
    contains: () => false,
    activeElement: null,
    nodeType: 9,
    defaultView: undefined as unknown,
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;

  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['getSelection'] = () => null;
  win['getComputedStyle'] = computed;
  win['matchMedia'] = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  // Таймеры продукта запоминаются, чтобы тост с TTL не держал прогон и не
  // переезжал в следующий тест.
  win.setTimeout = (fn: () => void, ms?: number): number => {
    const id = globalThis.setTimeout(fn, ms) as unknown as number;
    timers.push(id);
    return id;
  };
  win.clearTimeout = (id: number): void => globalThis.clearTimeout(id as unknown as any);
  // Раскладки в шиме нет: замеры CodeMirror по кадрам не запускаем.
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  (globalThis as any).requestAnimationFrame = () => 1;

  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => ls.get(key) ?? null,
    setItem: (key: string, value: string) => void ls.set(key, value),
    removeItem: (key: string) => void ls.delete(key),
    clear: () => ls.clear(),
    key: (index: number) => [...ls.keys()][index] ?? null,
    get length() {
      return ls.size;
    },
  };
  doc.defaultView = win;
}

installShim();

const { store } = await import('../src/renderer/state.js');
const { setLang, t } = await import('../src/renderer/lib/i18n.js');
const { disposeMarkdownField, editMarkdownField } = await import(
  '../src/renderer/editor/markdown-field.js'
);
const { buildAttachmentsPane } = await import('../src/renderer/editor/attachments.js');

setLang('ru');

/** Минимальное событие клавиатуры для CM6 (как в тестах поля). */
interface FakeKeyEvent {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: false,
    defaultPrevented: false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* всплытие в шиме не моделируется */
    },
  };
  return event as unknown as KeyboardEvent;
}

/** `Ctrl+Enter` — жест сохранения markdown-поля. */
const COMMIT = { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true } as const;

/** Подсказка из словаря: пустой ответ `t()` вернёт сам ключ — это красный тест. */
const HINT = t('attachments.externalPathNotStored');

/** Причина отказа сервера: внешний путь не хранится (контракт 079163d8). */
function notServerStored(): EtnError {
  return new EtnError('NOT_FOUND', 'the attachment file was not found', {
    field: 'file_path',
    reason: 'not_server_stored',
  });
}

/**
 * Чужие `NOT_FOUND`: причина внешнего пути обязана совпасть ТОЧНО. Без
 * `details.reason` и с другим `reason` клиент обязан показать прежний общий
 * текст — иначе подсказку про внешний путь получал бы любой `404` с `details`
 * (мутация предиката до `reason !== undefined` обязана краснить эти кейсы).
 */
const FOREIGN_NOT_FOUND: ReadonlyArray<{ name: string; details: Record<string, unknown> }> = [
  { name: 'без details.reason', details: { field: 'file_path' } },
  { name: 'с другим reason', details: { field: 'file_path', reason: 'no_file' } },
];

/** `404 NOT_FOUND` с заданным `details` — не отказ внешнего пути. */
function foreignNotFound(details: Record<string, unknown>): EtnError {
  return new EtnError('NOT_FOUND', 'the attachment was not found', details);
}

function makeThought(): Thought {
  return {
    id: 't1',
    title: 'T1',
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
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/** Текстовое вложение-файл: путь вне каталога вложений сети. */
function makeTextAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 'a1',
    owner_type: 'thought',
    owner_id: 't1',
    kind: 'file',
    url: null,
    file_path: 'C:/external/notes.md',
    file_size: 1024,
    mime_type: 'text/markdown',
    title: 'notes.md',
    icon: null,
    description: null,
    position: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    ...overrides,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}

interface PaneOptions {
  /** Ответ `GET …/content` (успех или отказ). */
  getContent: () => Promise<{ text: string | null; html: string | null; truncated: boolean }>;
  /** Ответ `PUT …/content` при сохранении правки. */
  updateContent: (mdBase64: string) => Promise<{ html: string | null }>;
}

interface Harness {
  pane: ShimElement;
  calls: { getContent: number; updateContent: number };
}

/** Собирает панель вложений с подставными `GET`/`PUT` содержимого. */
async function mountPane(options: PaneOptions): Promise<Harness> {
  (globalThis as any).document.body.replaceChildren();
  const calls: Harness['calls'] = { getContent: 0, updateContent: 0 };
  const rows = [makeTextAttachment()];
  (globalThis as any).window.etn = {
    ui: { getState: async () => 'attachments', setState: async () => undefined },
    attachments: {
      list: async () => rows.map((row) => ({ ...row })),
      getContent: async () => {
        calls.getContent++;
        return options.getContent();
      },
      updateContent: async (_networkId: string, _id: string, input: { data_base64: string }) => {
        calls.updateContent++;
        return options.updateContent(input.data_base64);
      },
      update: async () => rows[0],
      removeOwner: async () => ({ removed: true, attachment_deleted: false }),
      remove: async () => undefined,
      add: async () => undefined,
      copy: async () => ({ added: [], skipped: [] }),
      search: async () => [],
      uploadFile: async () => rows[0],
      getUsage: async () => ({ thoughts: [] }),
    },
    thoughts: { get: async () => null, focus: async () => null },
    comments: { list: async () => [], create: async () => undefined },
    properties: { get: async () => [] },
    admin: { listUsers: async () => [] },
    system: {
      openAttachmentFile: async () => ({ status: 'ok' }),
      openExternal: async () => ({ status: 'ok' }),
      pickFile: async () => ({ status: 'cancelled' }),
    },
    realtime: {
      onStatusChange: () => undefined,
      onStale: () => undefined,
      onNetworkLost: () => undefined,
      onLayerControl: () => undefined,
      onLanguage: () => undefined,
      onEvent: () => undefined,
      notifyOnline: () => undefined,
    },
  };

  store.update({ networkId: 'n1' } as any);
  const { resetQueryRegistry, resetEventRouter } = await import(
    '../src/renderer/lib/live/index.js'
  );
  resetQueryRegistry();
  resetEventRouter();

  const pane = buildAttachmentsPane({
    ownerType: 'thought',
    ownerId: 't1',
    thought: makeThought(),
  }) as unknown as ShimElement;
  (globalThis as any).document.body.append(pane);
  await flush();
  return { pane, calls };
}

/** Выбирает единственное вложение кликом по строке списка. */
function selectRow(pane: ShimElement): void {
  const row = pane.querySelector('.attachment-item') as unknown as ShimElement | null;
  assert.ok(row !== null, 'строка вложения собрана');
  row!.click();
}

/** Текст встроенного просмотра. */
function viewerText(pane: ShimElement): string {
  const area = pane.querySelector('.attachment-viewer-area') as unknown as ShimElement | null;
  assert.ok(area !== null, 'область просмотра собрана');
  return area!.flatText().trim();
}

/** Текст живого тоста (последний в стеке). */
function toastText(): string {
  const stack = (globalThis as any).document.body.children.find((node: ShimElement) =>
    node.classList?.contains('notice-stack'),
  ) as ShimElement | undefined;
  assert.ok(stack !== undefined, 'стек тостов собран');
  const alerts = stack!.children.filter((node) => node.classList?.contains('notice'));
  assert.ok(alerts.length > 0, 'тост с ошибкой показан');
  const last = alerts[alerts.length - 1] as any;
  const text = last.querySelector('.notice-text') as unknown as ShimElement | null;
  assert.ok(text !== null, 'текст тоста найден');
  return text!.flatText().trim();
}

/** Поле markdown встроенного просмотра (после успешного чтения). */
function markdownField(pane: ShimElement): ShimElement {
  const field = pane.querySelector('.md-field') as unknown as ShimElement | null;
  assert.ok(field !== null, 'поле просмотра вложения собрано');
  return field!;
}

/** Редактор CodeMirror смонтированного поля. */
function fieldEditor(field: ShimElement): EditorView {
  const editorDom = field.querySelector('.cm-editor') as unknown as ShimElement | null;
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view!;
}

/** Правка текста и коммит `Ctrl+Enter` — как у пользователя. */
async function editAndCommit(field: ShimElement, text: string): Promise<void> {
  editMarkdownField(field as unknown as HTMLElement);
  assert.equal(
    field.classList.contains('md-field--editing'),
    true,
    'поле вложения перешло в правку',
  );
  const view = fieldEditor(field);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  assert.equal(runScopeHandlers(view, keyEvent(COMMIT), 'editor'), true, 'Ctrl+Enter принят');
  await flush();
}

afterEach(() => {
  for (const id of timers.splice(0)) globalThis.clearTimeout(id as unknown as any);
  (globalThis as any).document.body.replaceChildren();
});

describe('вложение с внешним путём: подсказка вместо общего отказа (d59db37e)', () => {
  it('текст подсказки задан в словаре локалей', () => {
    assert.notEqual(HINT, 'attachments.externalPathNotStored', 'ключ локали переведён');
    assert.equal(HINT.includes('\n'), false, 'подсказка — одна строка без hard-wrap');
    assert.notEqual(HINT, t('attachments.notSucceededReadFile'), 'подсказка не общий текст');
  });

  it('чтение: 404 с details.reason = not_server_stored — подсказка', async () => {
    const { pane, calls } = await mountPane({
      getContent: async () => {
        throw notServerStored();
      },
      updateContent: async () => ({ html: null }),
    });
    try {
      selectRow(pane);
      await flush();
      assert.equal(calls.getContent, 1, 'содержимое запрошено');
      assert.equal(viewerText(pane), HINT, 'показана подсказка про внешний путь');
    } finally {
      pane.remove();
    }
  });

  for (const variant of FOREIGN_NOT_FOUND) {
    it(`чтение: 404 NOT_FOUND ${variant.name} — прежний общий текст отказа`, async () => {
      const { pane, calls } = await mountPane({
        getContent: async () => {
          throw foreignNotFound(variant.details);
        },
        updateContent: async () => ({ html: null }),
      });
      try {
        selectRow(pane);
        await flush();
        assert.equal(calls.getContent, 1, 'содержимое запрошено');
        const text = viewerText(pane);
        assert.equal(
          text.startsWith(`${t('attachments.notSucceededReadFile')}:`),
          true,
          `общий текст отказа сохранён, получено: ${text}`,
        );
        assert.equal(text.includes(HINT), false, 'подсказки внешнего пути нет');
      } finally {
        pane.remove();
      }
    });
  }

  it('чтение: 500 — прежний общий текст отказа', async () => {
    const { pane, calls } = await mountPane({
      getContent: async () => {
        throw new EtnError('INTERNAL', 'boom');
      },
      updateContent: async () => ({ html: null }),
    });
    try {
      selectRow(pane);
      await flush();
      assert.equal(calls.getContent, 1, 'содержимое запрошено');
      const text = viewerText(pane);
      assert.equal(
        text.startsWith(`${t('attachments.notSucceededReadFile')}:`),
        true,
        `общий текст отказа сохранён, получено: ${text}`,
      );
      assert.equal(text.includes(HINT), false, 'подсказки внешнего пути нет');
    } finally {
      pane.remove();
    }
  });

  it('сохранение: 404 с details.reason = not_server_stored — подсказка', async () => {
    const { pane, calls } = await mountPane({
      getContent: async () => ({ text: 'старый текст', html: '<p>старый текст</p>', truncated: false }),
      updateContent: async () => {
        throw notServerStored();
      },
    });
    let field: ShimElement | null = null;
    try {
      selectRow(pane);
      await flush();
      assert.equal(calls.getContent, 1, 'содержимое прочитано');
      field = markdownField(pane);
      await editAndCommit(field, 'новый текст');
      assert.equal(calls.updateContent, 1, 'запись содержимого запрошена');
      assert.equal(
        toastText(),
        t('comment.save.failed', HINT),
        'сбой записи объяснён подсказкой про внешний путь',
      );
    } finally {
      if (field !== null) disposeMarkdownField(field as unknown as HTMLElement);
      pane.remove();
    }
  });

  for (const variant of FOREIGN_NOT_FOUND) {
    it(`сохранение: 404 NOT_FOUND ${variant.name} — прежний общий текст сбоя записи`, async () => {
      const { pane, calls } = await mountPane({
        getContent: async () => ({
          text: 'старый текст',
          html: '<p>старый текст</p>',
          truncated: false,
        }),
        updateContent: async () => {
          throw foreignNotFound(variant.details);
        },
      });
      let field: ShimElement | null = null;
      try {
        selectRow(pane);
        await flush();
        assert.equal(calls.getContent, 1, 'содержимое прочитано');
        field = markdownField(pane);
        await editAndCommit(field, 'новый текст');
        assert.equal(calls.updateContent, 1, 'запись содержимого запрошена');
        const text = toastText();
        assert.equal(
          text,
          t('comment.save.failed', t('errors.code.NOT_FOUND')),
          `общий текст сбоя записи сохранён, получено: ${text}`,
        );
        assert.equal(text.includes(HINT), false, 'подсказки внешнего пути нет');
      } finally {
        if (field !== null) disposeMarkdownField(field as unknown as HTMLElement);
        pane.remove();
      }
    });
  }

  it('сохранение: 500 — прежний общий текст сбоя записи', async () => {
    const { pane, calls } = await mountPane({
      getContent: async () => ({ text: 'старый текст', html: '<p>старый текст</p>', truncated: false }),
      updateContent: async () => {
        throw new EtnError('INTERNAL', 'boom');
      },
    });
    let field: ShimElement | null = null;
    try {
      selectRow(pane);
      await flush();
      assert.equal(calls.getContent, 1, 'содержимое прочитано');
      field = markdownField(pane);
      await editAndCommit(field, 'новый текст');
      assert.equal(calls.updateContent, 1, 'запись содержимого запрошена');
      const text = toastText();
      assert.equal(
        text,
        t('comment.save.failed', t('errors.serverUnavailable')),
        `общий текст сбоя записи сохранён, получено: ${text}`,
      );
      assert.equal(text.includes(HINT), false, 'подсказки внешнего пути нет');
    } finally {
      if (field !== null) disposeMarkdownField(field as unknown as HTMLElement);
      pane.remove();
    }
  });
});
