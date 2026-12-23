/**
 * Глобальные входы «Перейти в комментарий» / «Перейти к дневнику текущей
 * мысли» (задача fd1ed139, пп. 3–7 DoD): режимные условия перехода в редактор.
 *
 * Прогон без живого окна: DOM-шим + реальные `createMarkdownField`/CodeMirror 6.
 * Панель редактора подменена тестовым швом `editorInternals.setRevealPanelForTest`
 * (DOM-корень, владелец отрисовки, хост вкладок, показанная вкладка): проверяются
 * именно правила входа, а не сборка каркаса рабочего стола — её проверяет
 * сценарий стенда.
 *
 * Что держим:
 *  • поле ПРОСМОТРА постоянного комментария становится текущим элементом,
 *    правка не включается, `EDITOR_ACTIVE_TAB` не пишется (пп. 3–4);
 *  • скрытый редактор показывается в последней видимой позиции (п. 3);
 *  • уже открытая правка получает фокус без отмены/коммита и без переноса
 *    каретки (п. 3);
 *  • несохранённая правка мысли A записывается штатным жестом ДО перехода к B,
 *    редактор показывает B (п. 6);
 *  • таблица `.ui-table` вкладки «Дневник» становится текущим элементом, в том
 *    числе пустая; запись в правке фокус не теряет (п. 5);
 *  • F2 после прыжка открывает правку просмотра (§ п. 4).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';
import { UI_STATE_KEY } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/** Записи в `ui_state` — проверяем отсутствие персистенции вкладки/позиции. */
const uiWrites: Array<{ key: string; value: unknown }> = [];

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  // CodeMirror различает окно и узел через `instanceof Window`.
  (globalThis as any).Window = class Window {};
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null as unknown,
    // Фокус в шиме ведёт `document.activeElement` только по согласию теста.
    activeElementTracking: true,
    querySelectorAll: () => [],
    querySelector: () => null,
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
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
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['getSelection'] = () => null;
  win['etn'] = {
    ui: {
      getState: async () => null,
      setState: async (_networkId: string, key: string, value: unknown) => {
        uiWrites.push({ key, value });
      },
    },
    thoughts: {
      get: async (_networkId: string, id: string) => thought(id),
    },
    comments: {
      list: async () => [],
      get: async () => {
        throw new Error('comments.get не нужен в этом тесте');
      },
    },
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({
    getPropertyValue: () => '',
    paddingLeft: '0px',
    paddingRight: '0px',
  });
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

installShim();

/** Полная форма `Thought`: шапка редактора читает все поля, если рендер случится. */
function thought(id: string): any {
  return {
    id,
    title: `Мысль ${id}`,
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

const { store } = await import('../src/renderer/state.js');
store.update({ networkId: 'net-1' });

const { t } = await import('../src/renderer/lib/i18n.js');
const { keymapInternals, dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
const {
  createMarkdownField,
  editMarkdownField,
  markdownFieldValue,
} = await import('../src/renderer/editor/markdown-field.js');
const { editorInternals, revealThoughtCommentInEditor, revealThoughtDiaryInEditor } = await import(
  '../src/renderer/editor/editor.js'
);

/**
 * Дождаться состояния с тайм-аутом (ошибка cb9610e0). Вход в редактор —
 * ступенчатая цепочка таймеров 0 → 50 → 0 мс (`waitForEditorReveal`), поэтому
 * фиксированная пауза не гарантирует её завершения: под параллельной нагрузкой
 * тик активации попадает в конец окна, а постановка фокуса (следующий тик
 * нулевой длины) остаётся за его пределами — тест падал на
 * `activeElement === null`. `timeoutMs` — страховка от вечного ожидания, а не
 * ожидаемая длительность: штатно условие наступает за 50–60 мс.
 */
async function waitFor(what: string, cond: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline) assert.fail(`не дождались: ${what} (${timeoutMs}ms)`);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Пауза «покой» — только для проверки ОТСУТСТВИЯ события (фокус не
 * перехвачен): наблюдаемого условия окончания цепочки входа нет. Все кейсы,
 * где проверяется наступление состояния, ждут его через {@link waitFor}.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 60));
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Минимальная цель редактора: вход `openThoughtInEditor` её только читает. */
function editorTarget(id: string): any {
  return { kind: 'thought', id, thought: thought(id) };
}

/** Панель-заготовка: DOM-корень, владелец отрисовки, хост вкладок, вкладка. */
function installPanel(options: {
  ownerId: string;
  shownTab: 'main' | 'chrono' | 'properties';
  scrollBox: ShimElement;
  paneHost?: ShimElement;
}): { scrollBox: ShimElement; paneHost: ShimElement } {
  const paneHost = options.paneHost ?? new ShimElement('div', 'tab-host');
  editorInternals.setRevealPanelForTest({
    scrollBox: options.scrollBox as unknown as HTMLElement,
    renderCtx: {
      ownerType: 'thought',
      ownerId: options.ownerId,
      thought: thought(options.ownerId),
      link: null,
    },
    paneHost: paneHost as unknown as HTMLElement,
    shownTab: options.shownTab,
  });
  return { scrollBox: options.scrollBox, paneHost };
}

/** Корень панели, подключённый к документу шима (CM6 монтируется в body). */
function connectedScrollBox(): ShimElement {
  const root = new ShimElement('div', 'editor-scroll');
  (globalThis as any).document.body.append(root);
  return root;
}

/** Поле комментария в оболочке `.ui-comment` вкладки «Основное». */
function commentShell(root: ShimElement, options: { editing?: boolean } = {}): {
  shell: ShimElement;
  field: HTMLElement;
  view: ShimElement;
} {
  const mainTab = new ShimElement('div', 'main-tab');
  const shell = new ShimElement('div', 'ui-comment');
  shell.setAttribute('data-mode', 'view');
  mainTab.append(shell);
  root.append(mainTab);
  const field = createMarkdownField({
    md: 'текст комментария',
    html: '<p>текст комментария</p>',
    // Постоянный комментарий — единственный владелец имени просмотра (fd1ed139).
    viewAriaLabel: t('markdownField.textKommentariya'),
    ...(options.editing === true ? { onSave: async () => '<p>saved</p>' } : {}),
  }) as unknown as HTMLElement;
  shell.append(field as unknown as ShimElement);
  if (options.editing === true) {
    enterEdit(field);
    shell.setAttribute('data-mode', 'edit');
  }
  const view = field.querySelector('.md-field-view') as unknown as ShimElement;
  assert.ok(view !== null, 'просмотр поля смонтирован');
  return { shell, field, view };
}

/**
 * Вход в правку под шимом. CM6 в момент `focus()` синхронизирует DOM-выделение,
 * если ему отдать `document.activeElement` (шим не умеет `nodeValue` текстовых
 * плиток); в остальных клиентских тестах фокус окна шимом не ведётся — на время
 * монтажа ведём так же, после монтажа включаем обратно для проверок фокуса.
 */
function enterEdit(field: HTMLElement): void {
  setActiveElementTracking(false);
  try {
    editMarkdownField(field);
  } finally {
    setActiveElementTracking(true);
  }
}

/** Фокус окна в шиме: только тесты, которым важна подмена `activeElement`. */
function setActiveElementTracking(on: boolean): void {
  (globalThis as any).document.activeElementTracking = on;
}

/** Вид CM6 поля правки (для каретки и ввода). */
function fieldView(field: HTMLElement): EditorView {
  const content = field.querySelector('.cm-content');
  assert.ok(content !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(content as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс CM6 найден по DOM');
  return view;
}

/** Фокус внутри поля правки: сам узел, его потомок или редактор под обёрткой. */
function focusInsideField(field: HTMLElement): boolean {
  const active = (globalThis as any).document.activeElement as ShimElement | null;
  const fieldNode = field as unknown as ShimElement;
  return (
    active !== null &&
    (active === fieldNode || active.closest?.('.md-field') === fieldNode || fieldNode.contains(active))
  );
}

/** Набрать текст правки транзакцией CM6, как пользователь. */
function typeInto(field: HTMLElement, text: string): EditorView {
  const view = fieldView(field);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  return view;
}

/** Событие клавиатуры формы диспетчера. */
function keyEvent(init: {
  key: string;
  code?: string;
  keyCode?: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  target?: unknown;
}): KeyboardEvent {
  const event = {
    key: init.key,
    code: init.code ?? '',
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: init.target ?? (globalThis as any).document.activeElement,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* всплытие в шиме не моделируется */
    },
  };
  return event as unknown as KeyboardEvent;
}

beforeEach(() => {
  keymapInternals.reset();
  uiWrites.length = 0;
  setActiveElementTracking(true);
  (globalThis as any).document.activeElement = null;
  store.update({
    editorTarget: null,
    editorPosition: 'right',
    lastEditorPosition: 'right',
    collapsedGroups: {},
    activeView: 'map',
    selection: [],
  } as any);
});

afterEach(() => {
  // Ожидание входа может остаться в таймере: снимаем цель — цикл отменится по
  // состоянию (`editorRevealStillWanted`), а не по тайм-ауту.
  store.update({ editorTarget: null, focus: null } as any);
  editorInternals.setRevealPanelForTest(null);
});

describe('fd1ed139: «Перейти в комментарий» — текущий элемент и режим', () => {
  it('фокус на просмотре, правка не включается, EDITOR_ACTIVE_TAB не пишется', async () => {
    // Сохранённое предпочтение — «Дневник»: разовый переход обязан его сохранить.
    // Ставим его продуктовым путём и дожидаемся отложенной записи (200 мс),
    // чтобы её хвост не приняли за запись перехода.
    editorInternals.activateTab('chrono');
    await new Promise((resolve) => setTimeout(resolve, 250));
    uiWrites.length = 0;

    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'T1', shownTab: 'properties', scrollBox });
    const { shell, field, view } = commentShell(scrollBox);
    store.update({ focus: { focused: thought('T1') } } as any);

    revealThoughtCommentInEditor('T1');
    await waitFor(
      'фокус на просмотре постоянного комментария T1',
      () => (globalThis as any).document.activeElement === view,
    );

    assert.ok(
      (globalThis as any).document.activeElement === view,
      'текущий элемент — поле просмотра',
    );
    assert.equal(view.getAttribute('aria-label'), t('markdownField.textKommentariya'), 'у просмотра есть доступное имя');
    assert.equal(field.classList.contains('md-field--editing'), false, 'правка не включена');
    assert.equal(shell.getAttribute('data-mode'), 'view', 'оболочка осталась в просмотре');
    // `persistActiveTab` пишет с дебаунсом 200 мс: ждём дольше, иначе подмена
    // `displayTab` на `activateEditorTab` остаётся незамеченной (fd1ed139).
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.deepEqual(
      uiWrites.filter((write) => write.key === UI_STATE_KEY.EDITOR_ACTIVE_TAB),
      [],
      'разовый переход не пишет предпочтение вкладки',
    );
  });

  it('доступное имя просмотра ставится только по опции владельца', () => {
    const scrollBox = connectedScrollBox();
    const plain = createMarkdownField({
      md: 'сводка публикации',
      html: '<p>сводка публикации</p>',
    }) as unknown as ShimElement;
    scrollBox.append(plain);
    const plainView = plain.querySelector('.md-field-view') as unknown as ShimElement;
    assert.equal(
      plainView.getAttribute('aria-label'),
      null,
      'прочие потребители фабрики (сводка, вложение, дневник) имени не получают',
    );

    const comment = createMarkdownField({
      md: 'текст комментария',
      html: '<p>текст комментария</p>',
      viewAriaLabel: t('markdownField.textKommentariya'),
    }) as unknown as ShimElement;
    scrollBox.append(comment);
    const commentView = comment.querySelector('.md-field-view') as unknown as ShimElement;
    assert.equal(
      commentView.getAttribute('aria-label'),
      t('markdownField.textKommentariya'),
      'поле постоянного комментария называет просмотр',
    );
  });

  it('скрытый редактор показывается в последней видимой позиции до перехода', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'T2', shownTab: 'main', scrollBox });
    const { view } = commentShell(scrollBox);
    store.update({
      focus: { focused: thought('T2') },
      editorPosition: 'hidden',
      lastEditorPosition: 'bottom',
    } as any);

    revealThoughtCommentInEditor('T2');
    await waitFor(
      'фокус на просмотре постоянного комментария T2',
      () => (globalThis as any).document.activeElement === view,
    );

    assert.equal(store.state.editorPosition, 'bottom', 'редактор показан в последней позиции');
    assert.ok(
      uiWrites.some(
        (write) => write.key === UI_STATE_KEY.EDITOR_POSITION && write.value === 'bottom',
      ),
      'позиция записана через setEditorPosition (единственный путь L4)',
    );
    assert.ok((globalThis as any).document.activeElement === view, 'и переход состоялся');
  });

  it('уже открытая правка: фокус в редактор без отмены/коммита и без переноса каретки', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'T3', shownTab: 'main', scrollBox });
    const { shell, field } = commentShell(scrollBox, { editing: true });
    store.update({ focus: { focused: thought('T3') } } as any);
    const view = typeInto(field, 'незаписанный текст');
    view.dispatch({ selection: { anchor: 5 } });
    const caretBefore = view.state.selection.main.head;
    const textBefore = markdownFieldValue(field);

    revealThoughtCommentInEditor('T3');
    await waitFor('фокус внутри открытой правки T3', () => focusInsideField(field));

    assert.ok(focusInsideField(field), 'фокус внутри редактора поля');
    assert.equal(field.classList.contains('md-field--editing'), true, 'правка не отменена');
    assert.equal(shell.getAttribute('data-mode'), 'edit', 'оболочка осталась в правке');
    assert.equal(view.state.selection.main.head, caretBefore, 'каретка не сдвинута');
    assert.equal(markdownFieldValue(field), textBefore, 'текст правки не потерян');
  });

  it('F2 после прыжка открывает правку просмотра', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'T4', shownTab: 'main', scrollBox });
    const { field, view } = commentShell(scrollBox);
    store.update({ focus: { focused: thought('T4') } } as any);

    revealThoughtCommentInEditor('T4');
    await waitFor(
      'фокус на просмотре постоянного комментария T4',
      () => (globalThis as any).document.activeElement === view,
    );
    assert.ok(
      (globalThis as any).document.activeElement === view,
      'прыжок остановился на просмотре',
    );
    assert.equal(field.classList.contains('md-field--editing'), false);

    // Фокус пришёл программно: продуктовый путь фокуса в поле — `focusin` корня
    // (он же включает контекст `comment-field` с F2 = `comment.edit`).
    (field as unknown as ShimElement).dispatch('focusin', { target: view });
    setActiveElementTracking(false);
    try {
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'F2', code: 'F2', keyCode: 113, target: view })),
        true,
        'F2 принят контекстом поля',
      );
    } finally {
      setActiveElementTracking(true);
    }
    assert.equal(field.classList.contains('md-field--editing'), true, 'F2 включил правку');
  });
});

describe('fd1ed139: несохранённая правка не теряется', () => {
  it('правка A + переход к B: текст A записан, редактор показывает B', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'A', shownTab: 'main', scrollBox });
    const saved: string[] = [];
    const mainTab = new ShimElement('div', 'main-tab');
    const shell = new ShimElement('div', 'ui-comment');
    shell.setAttribute('data-mode', 'edit');
    mainTab.append(shell);
    scrollBox.append(mainTab);
    const fieldA = createMarkdownField({
      md: 'старый текст A',
      html: '<p>старый текст A</p>',
      onSave: async (md: string) => {
        saved.push(md);
        return '<p>saved</p>';
      },
    }) as unknown as HTMLElement;
    shell.append(fieldA as unknown as ShimElement);
    enterEdit(fieldA);
    typeInto(fieldA, 'правка A');
    store.update({ focus: { focused: thought('A') }, editorTarget: editorTarget('A') } as any);

    revealThoughtCommentInEditor('B');
    // Переход к B состоялся сразу; запись A уходит штатным жестом поля.
    assert.equal((store.state.editorTarget as any).id, 'B', 'редактор переведён на B');
    await waitFor('запись несохранённой правки A', () => saved.length === 1);
    assert.deepEqual(saved, ['правка A'], 'незаписанный текст A ушёл в запись до переключения');

    // Отрисовка B пришла асинхронно — переход завершается фокусом её просмотра.
    scrollBox.replaceChildren();
    const { view: viewB } = commentShell(scrollBox);
    editorInternals.setRevealPanelForTest({
      scrollBox: scrollBox as unknown as HTMLElement,
      renderCtx: {
        ownerType: 'thought',
        ownerId: 'B',
        thought: thought('B'),
        link: null,
      },
      paneHost: new ShimElement('div', 'tab-host') as unknown as HTMLElement,
      shownTab: 'main',
    });
    await waitFor(
      'фокус на просмотре реальной мысли B',
      () => (globalThis as any).document.activeElement === viewB,
    );
    assert.ok(
      (globalThis as any).document.activeElement === viewB,
      'реальная мысль B показана и в фокусе',
    );
  });
});

describe('fd1ed139: «Перейти к дневнику текущей мысли»', () => {
  it('текущий элемент — таблица записей, в том числе пустая, без записи вкладки', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'D1', shownTab: 'main', scrollBox });
    const chrono = new ShimElement('div', 'chrono-tab');
    const table = new ShimElement('div', 'ui-table');
    table.tabIndex = 0;
    table.setAttribute('aria-label', t('chrono.aria'));
    chrono.append(table);
    scrollBox.append(chrono);
    store.update({ focus: { focused: thought('D1') } } as any);

    revealThoughtDiaryInEditor('D1');
    await waitFor('фокус на таблице дневника D1', () => (globalThis as any).document.activeElement === table);

    assert.ok(
      (globalThis as any).document.activeElement === table,
      'текущий элемент — обёртка таблицы',
    );
    assert.deepEqual(
      uiWrites.filter((write) => write.key === UI_STATE_KEY.EDITOR_ACTIVE_TAB),
      [],
      'вкладка «Дневник» активирована без записи предпочтения',
    );
  });

  it('запись в правке: фокус не перехватывается', async () => {
    const scrollBox = connectedScrollBox();
    installPanel({ ownerId: 'D2', shownTab: 'chrono', scrollBox });
    const chrono = new ShimElement('div', 'chrono-tab');
    const table = new ShimElement('div', 'ui-table');
    table.tabIndex = 0;
    chrono.append(table);
    const editing = new ShimElement('div', 'md-field md-field--editing');
    chrono.append(editing);
    scrollBox.append(chrono);
    const sentinel = new ShimElement('input');
    (globalThis as any).document.body.append(sentinel);
    sentinel.focus();
    store.update({ focus: { focused: thought('D2') } } as any);

    revealThoughtDiaryInEditor('D2');
    await settle();

    assert.ok(
      (globalThis as any).document.activeElement === sentinel,
      'фокус остался в правке записи',
    );
  });
});
