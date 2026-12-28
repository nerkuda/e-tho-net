/**
 * Тесты редактора сочетаний — каркас диалога (задача 5d756190, элемент
 * `2b84929e`, требования c089b880 «группы и строка», e3bfd7a2 «поиск»,
 * 7e3e6b7a «сброс в черновике», 54334971 «клавиатура») с учётом решений
 * заказчика от 2026-11-28 по составу списка.
 *
 * Проверяем закрытый контракт библиотечного модуля `lib/shortcut-editor.ts`:
 *   • в диалоге 65 переназначаемых действий в 14 группах; стандартные
 *     сочетания (буфер, F6/панельный уровень, Ctrl+W/Tab сетей, конвенции
 *     полей, механизмы диалогов/меню/полос/подсказок) и жесты (`gesture`) в
 *     список не попадают — состав задаёт таблица групп, а не весь реестр;
 *   • строка — название, ОСНОВНАЯ комбинация и подстрока «также: …» с
 *     остальными вариантами набора (без повтора основной); модификатор — по
 *     платформе, numpad и знаки — человекочитаемо (`Ctrl+Num +`, `Ctrl++`);
 *   • строка ДВУХСТРОЧНАЯ: основная комбинация и кнопки — в первой строке,
 *     «также: …» — отдельной подстрокой мелким шрифтом (ревизия 2026-11-28, п. 2);
 *   • замена ЧАСТИЧНАЯ: переопределение меняет только основную комбинацию,
 *     остальные варианты продолжают работать; сброс возвращает основную;
 *   • заголовки групп входят в стрелочную навигацию как текущая строка:
 *     ↓/↑ выделяют их, Enter сворачивает/разворачивает группу (п. 1); массовые
 *     кнопки «Свернуть все»/«Развернуть все» управляют всеми группами (п. 3);
 *   • группы сворачиваются общим компонентом `collapsible`, поиск (только по
 *     названию) раскрывает совпадения, после очистки свёрнутость цела;
 *   • после клика по строке фокус возвращается в поле поиска (кроме заголовка
 *     группы — фокусируемой раскрывашки), навигационная клавиша при фокусе вне
 *     поля тоже переводит фокус в поиск; ↑/↓/Enter из поля идут мостом
 *     `search-nav` и обработчиком списка;
 *   • сброс строки и «Сбросить все» меняют только черновик — слой настроек
 *     (`getKeymapOverrides`) не трогается.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`, прецедент
 * `dialog-dirty-close.test.ts`): диалог открывается на подставном каркасе
 * `lib/dialog.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

/**
 * Тестовое окружение: каркасу диалога нужны `body`/`createElement`,
 * компоненту списка — `addEventListener`/`removeEventListener` (есть у шима)
 * и `activeElement` (уда исходного фокуса после действий).
 */
function installShim(): void {
  const html = new ShimElement('html');
  const bodyEl = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: html,
    body: bodyEl,
    activeElement: bodyEl,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  // Реестр оконных слушателей: режим записи ставит временный capture-слушатель
  // `keydown` и обязан снимать его — тесты проверяют и нажатие, и время жизни.
  const windowListeners: Array<{ type: string; fn: (event: unknown) => void; capture: boolean }> =
    [];
  (globalThis as any).__windowListeners = windowListeners;
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (
      type: string,
      fn: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) => {
      const capture =
        options === true || (typeof options === 'object' && options?.capture === true);
      windowListeners.push({ type, fn, capture });
    },
    removeEventListener: (
      type: string,
      fn: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) => {
      const capture =
        options === true || (typeof options === 'object' && options?.capture === true);
      const index = windowListeners.findIndex(
        (listener) => listener.type === type && listener.fn === fn && listener.capture === capture,
      );
      if (index >= 0) windowListeners.splice(index, 1);
    },
  };
  // Клик по заголовку группы идёт через `collapsibleSection`, а он проверяет
  // `event.target instanceof HTMLElement` (шиму нужен свой конструктор).
  (globalThis as any).HTMLElement = ShimElement;
}

installShim();

const { closeDialog } = await import('../src/renderer/lib/dialog.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const { GLOBAL_ACTION_SCOPE, defineActions } =
  await import('../src/renderer/lib/action-registry.js');
const {
  EDITOR_GROUP_DEFS,
  displayChords,
  isShortcutEditable,
  openShortcutCapture,
  openShortcutEditor,
  planAssignment,
} = await import('../src/renderer/lib/shortcut-editor.js');
const { formatChord, chordLabelInternals } = await import('../src/renderer/lib/chord-label.js');

/**
 * Состав редактора — 65 переназначаемых действий в 14 группах: 56 прежних
 * (52 до волны 23 плюс четыре команды вставки меню поля, ошибка d90a5e64),
 * восемь команд поверхности «Таймлапс» (волна 23, ошибка 909ebbf3; в волне 26
 * `timelapse.screenshot` убрана — скриншот стал глобальной командой) и одна
 * команда приложения «Сделать скриншот» (волна 26, задача 9ad1ea8d).
 * Таблица повторяет `EDITOR_GROUP_DEFS` модуля и служит независимым ожиданием:
 * id, ключи названий и наборы умолчаний совпадают с продакшн-реестром
 * (`app.ts`, `COMMENT_ACTION_DEFS`, `PUBLICATION_DOCUMENT_ACTION_DEFS`,
 * `PANEL_COMMAND_DEFS`).
 */
interface FixtureAction {
  readonly id: string;
  readonly titleKey: string;
  readonly defaultChords: readonly string[];
}

interface FixtureGroup {
  readonly id: string;
  readonly titleKey: string;
  readonly actions: readonly FixtureAction[];
}

function action(id: string, titleKey: string, defaultChords: readonly string[]): FixtureAction {
  return { id, titleKey, defaultChords };
}

const EXPECTED_GROUPS: readonly FixtureGroup[] = [
  {
    id: 'panel-jumps',
    titleKey: 'shortcutEditor.group.panelJumps',
    actions: [
      action('panel.jump.editor', 'action.panel.jump.editor', ['Ctrl+Shift+E', 'Shift+Meta+E']),
      action('panel.jump.plex', 'action.panel.jump.plex', ['Ctrl+Shift+P', 'Shift+Meta+P']),
      action('panel.jump.feed', 'action.panel.jump.feed', ['Ctrl+Shift+L', 'Shift+Meta+L']),
      action('panel.jump.search', 'action.panel.jump.search', ['Ctrl+Shift+F', 'Shift+Meta+F']),
      action('panel.jump.filters', 'action.panel.jump.filters', ['Ctrl+Shift+O']),
    ],
  },
  {
    id: 'thought-jumps',
    titleKey: 'shortcutEditor.group.thoughtJumps',
    actions: [
      action('thought.jumpToComment', 'action.thought.jumpToComment', [
        'Ctrl+Shift+M',
        'Shift+Meta+M',
      ]),
      action('thought.jumpToDiary', 'action.thought.jumpToDiary', ['Ctrl+Shift+D', 'Shift+Meta+D']),
    ],
  },
  {
    id: 'canvas-zoom',
    titleKey: 'shortcutEditor.group.canvasZoom',
    actions: [
      // Numpad покрыт формами «=»/«-»: chordsConflict считает Add/Subtract
      // тем же событием (4-й круг c81342e0), отдельные Add/Subtract — дубль.
      action('canvas.zoomIn', 'action.canvas.zoomIn', [
        'Ctrl+Alt+=',
        'Ctrl+Alt+Shift+=',
        'Alt+Meta+=',
        'Alt+Shift+Meta+=',
      ]),
      action('canvas.zoomOut', 'action.canvas.zoomOut', ['Ctrl+Alt+-', 'Alt+Meta+-']),
      action('canvas.zoomReset', 'action.canvas.zoomReset', ['Ctrl+Alt+0', 'Alt+Meta+0']),
    ],
  },
  {
    id: 'comment-format',
    titleKey: 'shortcutEditor.group.commentFormat',
    actions: [
      action('comment.bold', 'comment.cmd.bold', ['Ctrl+B']),
      action('comment.italic', 'comment.cmd.italic', ['Ctrl+I']),
      action('comment.underline', 'comment.cmd.underline', ['Ctrl+U']),
      action('comment.strike', 'comment.cmd.strike', ['Ctrl+S']),
      action('comment.inlineCode', 'comment.cmd.inlineCode', ['Ctrl+E']),
      action('comment.highlight', 'comment.cmd.highlight', ['Ctrl+Shift+H']),
    ],
  },
  {
    id: 'comment-blocks',
    titleKey: 'shortcutEditor.group.commentBlocks',
    actions: [
      action('comment.h1', 'comment.cmd.h1', ['Ctrl+Alt+1']),
      action('comment.h2', 'comment.cmd.h2', ['Ctrl+Alt+2']),
      action('comment.h3', 'comment.cmd.h3', ['Ctrl+Alt+3']),
      action('comment.bulletList', 'comment.cmd.bulletList', ['Ctrl+Shift+8']),
      action('comment.orderedList', 'comment.cmd.orderedList', ['Ctrl+Shift+7']),
      action('comment.taskList', 'comment.cmd.taskList', ['Ctrl+Shift+9']),
      action('comment.blockquote', 'comment.cmd.blockquote', ['Ctrl+Shift+Q']),
      action('comment.codeBlock', 'comment.cmd.codeBlock', ['Ctrl+Shift+K']),
    ],
  },
  {
    id: 'comment-lines',
    titleKey: 'shortcutEditor.group.commentLines',
    actions: [
      action('comment.moveLineUp', 'comment.cmd.moveLineUp', ['Alt+ArrowUp']),
      action('comment.moveLineDown', 'comment.cmd.moveLineDown', ['Alt+ArrowDown']),
      action('comment.fold', 'comment.cmd.fold', ['Ctrl+ArrowUp']),
      action('comment.unfold', 'comment.cmd.unfold', ['Ctrl+ArrowDown']),
    ],
  },
  // Задача 70d8105d: команды, жившие вне реестра.
  {
    id: 'comment-thoughts',
    titleKey: 'shortcutEditor.group.commentThoughts',
    actions: [
      action('comment.createFromSection', 'comment.cmd.createFromSection', [
        'Ctrl+Alt+Shift+Enter',
      ]),
      action('comment.createFromSelection', 'comment.cmd.createFromSelection', ['Ctrl+Alt+Enter']),
    ],
  },
  {
    id: 'comment-text-clipboard',
    titleKey: 'shortcutEditor.group.commentTextClipboard',
    actions: [
      action('comment.copyAsText', 'comment.cmd.copyAsText', ['Ctrl+Shift+C']),
      action('comment.cutAsText', 'comment.cmd.cutAsText', ['Ctrl+Shift+X']),
      action('comment.pasteAsText', 'comment.cmd.pasteAsText', ['Ctrl+Shift+V']),
    ],
  },
  // Ошибки eb49417c, d90a5e64: все команды меню поля комментария —
  // записи реестра с собственными сочетаниями, поэтому переназначаются из
  // редактора.
  {
    id: 'comment-insert',
    titleKey: 'shortcutEditor.group.commentInsert',
    actions: [
      action('comment.insertImage', 'comment.cmd.insertImage', ['Ctrl+Shift+B']),
      action('comment.insertPublication', 'comment.cmd.insertPublication', [
        'Ctrl+Alt+Shift+P',
      ]),
      action('comment.insertThoughtLink', 'comment.cmd.insertThoughtLink', [
        'Ctrl+Alt+Shift+K',
      ]),
      action('comment.insertThoughtTransclusion', 'comment.cmd.insertThoughtTransclusion', [
        'Ctrl+Alt+Shift+T',
      ]),
      action('comment.insertTemplate', 'comment.cmd.insertTemplate', ['Ctrl+Alt+Shift+M']),
    ],
  },
  {
    id: 'tabs',
    titleKey: 'shortcutEditor.group.tabs',
    actions: [
      action('tabs.container.1', 'action.tabs.container1', ['Alt+1']),
      action('tabs.container.2', 'action.tabs.container2', ['Alt+2']),
      action('tabs.container.3', 'action.tabs.container3', ['Alt+3']),
      action('tabs.container.4', 'action.tabs.container4', ['Alt+4']),
      action('tabs.container.5', 'action.tabs.container5', ['Alt+5']),
      action('tabs.container.6', 'action.tabs.container6', ['Alt+6']),
      action('tabs.container.7', 'action.tabs.container7', ['Alt+7']),
      action('tabs.container.8', 'action.tabs.container8', ['Alt+8']),
      action('tabs.container.9', 'action.tabs.containerLast', ['Alt+9']),
    ],
  },
  {
    id: 'screens',
    titleKey: 'shortcutEditor.group.screens',
    actions: [
      action('screen.map', 'action.screen.map', ['Alt+Shift+1']),
      action('screen.structures', 'action.screen.structures', ['Alt+Shift+2']),
      action('screen.chronicle', 'action.screen.chronicle', ['Alt+Shift+3']),
      action('screen.publications', 'action.screen.publications', ['Alt+Shift+4']),
      action('screen.activity', 'action.screen.activity', ['Alt+Shift+5']),
      action('app.settings', 'userMenu.settings', ['Ctrl+,', 'Meta+,']),
    ],
  },
  {
    id: 'publication-document',
    titleKey: 'shortcutEditor.group.publicationDocument',
    actions: [
      action('publicationDocument.moveBlockUp', 'action.publicationDocument.moveUp', [
        'Ctrl+Shift+ArrowUp',
      ]),
      action('publicationDocument.moveBlockDown', 'action.publicationDocument.moveDown', [
        'Ctrl+Shift+ArrowDown',
      ]),
      action('publicationDocument.back', 'action.publicationDocument.back', ['Ctrl+Backspace']),
    ],
  },
  // Волна 23 (ошибка 909ebbf3, требование a78dabe1): команды поверхности и
  // настраиваемые тогглы вида «Таймлапс» — переназначаются в редакторе.
  {
    id: 'timelapse-commands',
    titleKey: 'shortcutEditor.group.timelapse',
    actions: [
      action('timelapse.play', 'action.timelapse.play', ['Ctrl+Alt+Space']),
      action('timelapse.jumpStart', 'action.timelapse.jumpStart', ['Ctrl+Alt+Home']),
      action('timelapse.jumpEnd', 'action.timelapse.jumpEnd', ['Ctrl+Alt+End']),
      action('timelapse.recordToggle', 'action.timelapse.recordToggle', ['Ctrl+Alt+V']),
      action('timelapse.settings', 'action.timelapse.settings', ['Ctrl+Alt+,']),
      action('timelapse.fitNetwork', 'action.timelapse.fitNetwork', ['Ctrl+Alt+F']),
      action('timelapse.toggleHideInactive', 'action.timelapse.toggleHideInactive', ['Ctrl+Alt+H']),
      action('timelapse.toggleShowDiary', 'action.timelapse.toggleShowDiary', ['Ctrl+Alt+D']),
    ],
  },
  // Волна 26 (задача 9ad1ea8d): группа приложения — снимок окна.
  {
    id: 'app-commands',
    titleKey: 'shortcutEditor.group.app',
    actions: [action('app.screenshot', 'action.app.screenshot', ['Ctrl+F3'])],
  },
];

/** Все 65 записей фикстуры — плоский список в порядке показа. */
const FIXTURE_ACTIONS: readonly FixtureAction[] = EXPECTED_GROUPS.flatMap((group) => group.actions);

/**
 * Стандартные сочетания и жест, которых в диалоге быть НЕ должно (решение
 * 2026-11-28, п. 6): буфер, F6/панельный уровень, поиск комментария,
 * конвенции полей и модификатор-онли жест лупы.
 */
const EXCLUDED_ACTIONS = [
  {
    id: 'app.copyThought',
    titleKey: 'listActions.copy',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: ['Ctrl+C', 'Meta+C'],
  },
  {
    id: 'panel.next',
    titleKey: 'action.panel.next',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['F6'],
  },
  {
    id: 'comment.find',
    titleKey: 'comment.cmd.find',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+F'],
  },
  {
    id: 'comment.save',
    titleKey: 'comment.cmd.save',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+Enter'],
  },
  // Стандартные команды буфера (задача 70d8105d): записи реестра есть, в
  // диалог не выводятся — стандартные сочетания не переназначаются
  // (решение заказчика 2026-11-28, элемент 2b84929e, п. 1).
  {
    id: 'comment.copy',
    titleKey: 'comment.cmd.copy',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+C', 'Meta+C'],
  },
  {
    id: 'comment.cut',
    titleKey: 'comment.cmd.cut',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+X', 'Meta+X'],
  },
  {
    id: 'comment.paste',
    titleKey: 'comment.cmd.paste',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+V', 'Meta+V'],
  },
  {
    id: 'imageZoom.toggle',
    titleKey: 'action.imageZoom.show',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl'],
    gesture: true,
  },
  // Глобальные умолчания, перекрываемые локальными действиями редактора
  // (требование e4e6f170): в таблицу групп они не входят, но имя контекста и
  // название для пометки берутся из реестра.
  {
    id: 'panel.collapse',
    titleKey: 'action.panel.collapse',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+ArrowUp', 'Meta+ArrowUp'],
  },
  {
    id: 'panel.expand',
    titleKey: 'action.panel.expand',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+ArrowDown', 'Meta+ArrowDown'],
  },
  // Локальное действие, перекрывающее глобальный «Перейти в поиск на карте»
  // тем же Ctrl+Shift+F: строка глобального действия получает пометку.
  {
    id: 'comment.globalSearch',
    titleKey: 'comment.cmd.globalSearch',
    scopeTitleKey: 'comment.scope.field',
    scope: 'comment-field',
    defaultChords: ['Ctrl+Shift+F'],
  },
] as const;

/** Регистрирует фикстуру: 65 действий редактора + исключённые записи. */
function registerFixtures(): void {
  defineActions([
    ...FIXTURE_ACTIONS.map((entry) => {
      const comment = entry.id.startsWith('comment.');
      return {
        id: entry.id,
        titleKey: entry.titleKey,
        scopeTitleKey: comment ? 'comment.scope.field' : 'action.scope.global',
        scope: comment ? 'comment-field' : GLOBAL_ACTION_SCOPE,
        ...(comment ? {} : { class: 'navigation' }),
        defaultChords: [...entry.defaultChords],
      };
    }),
    ...EXCLUDED_ACTIONS.map((entry) => ({ ...entry, defaultChords: [...entry.defaultChords] })),
  ] as any);
}

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Все подложки диалогов: верхняя открывается последней. */
function backdrops(): ShimElement[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

/** Закрыть все накопленные диалоги, чтобы тесты не делили состояние. */
function drainDialogs(): void {
  for (let i = 0; i < 20; i += 1) closeDialog();
}

function editorBackdrop(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 1, 'редактор открыт один');
  return all[0]!;
}

function listOf(backdrop: ShimElement): ShimElement {
  const scroll = backdrop.querySelector('.admin-table-wrap');
  assert.ok(scroll !== null, 'область списка есть в теле диалога');
  const list = scroll!.children.find((child) => child.id.startsWith('shortcut-editor-list-'));
  assert.ok(list !== undefined, 'в области списка есть сам список');
  return list!;
}

function scrollOf(backdrop: ShimElement): ShimElement {
  const scroll = backdrop.querySelector('.admin-table-wrap');
  assert.ok(scroll !== null, 'область списка есть в теле диалога');
  return scroll!;
}

function rowsOf(backdrop: ShimElement): ShimElement[] {
  return listOf(backdrop).querySelectorAll('.shortcut-editor-row');
}

/**
 * Последовательность навигации в порядке DOM: заголовок каждой группы и её
 * видимые строки (строки свёрнутой группы сняты с экрана компонентом).
 */
function navEntriesOf(backdrop: ShimElement): ShimElement[] {
  const out: ShimElement[] = [];
  for (const group of groupsOf(backdrop)) {
    out.push(headerOf(group), ...group.querySelectorAll('.shortcut-editor-row'));
  }
  return out;
}

function groupsOf(backdrop: ShimElement): ShimElement[] {
  return listOf(backdrop).children.filter((child) =>
    child.classList.contains('shortcut-editor-group'),
  );
}

function groupTitleOf(group: ShimElement): string {
  return group.querySelector('.group-title')?.textContent ?? '';
}

function groupOf(backdrop: ShimElement, groupId: string): ShimElement {
  const group = listOf(backdrop).querySelector(`[data-key="group:${groupId}"]`);
  assert.ok(group !== null, `группа <${groupId}> есть в списке`);
  return group!;
}

function headerOf(group: ShimElement): ShimElement {
  const header = group.querySelector('.group-header');
  assert.ok(header !== null, `у группы «${groupTitleOf(group)}» есть заголовок`);
  return header!;
}

function rowOf(backdrop: ShimElement, actionId: string): ShimElement {
  const row = rowOfSafe(backdrop, actionId);
  assert.ok(row !== null, `строка действия <${actionId}> есть в списке`);
  return row!;
}

/** Строка действия, если она сейчас в списке (свёрнутая группа её прячет). */
function rowOfSafe(backdrop: ShimElement, actionId: string): ShimElement | null {
  return listOf(backdrop).querySelector(`[data-key="action:${actionId}"]`);
}

function searchOf(backdrop: ShimElement): ShimElement {
  const input = backdrop
    .querySelectorAll('input')
    .find((node) => node.getAttribute('role') === 'combobox');
  assert.ok(input !== undefined, 'поле поиска — combobox');
  return input!;
}

function footerButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop.querySelectorAll('button').find((b) => b.textContent === label);
  assert.ok(btn !== undefined, `в футере есть кнопка <${label}>`);
  return btn!;
}

/** Ввод текста в поле поиска и обработка того же события, что у живого поля. */
function typeQuery(input: ShimElement, value: string): void {
  input.value = value;
  input.emit('input', { target: input });
}

function textOf(selector: string, row: ShimElement): string {
  return row.querySelector(selector)?.textContent ?? '';
}

/** Пометки затенения строки (по одной на строку) — текстом. */
function shadowNotesOf(backdrop: ShimElement, actionId: string): string[] {
  const box = rowOf(backdrop, actionId).querySelector('[data-shadow]');
  if (box === null) return [];
  return box.querySelectorAll('.shortcut-editor-shadow-line').map((line) => line.textContent ?? '');
}

function pressEscape(): void {
  const event = {
    key: 'Escape',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: () => {
      event.defaultPrevented = true;
    },
  };
  pressThroughDispatcher(event);
}

/** Нажатие из поля поиска: контекст моста кладёт `focusin` поля. */
function pressInSearch(
  input: ShimElement,
  key: string,
  ctrlKey = false,
  shiftKey = false,
): void {
  input.emit('focusin', {});
  pressThroughDispatcher({
    key,
    ctrlKey,
    metaKey: false,
    shiftKey,
    altKey: false,
    target: input,
    preventDefault: () => undefined,
  });
  input.emit('focusout', {});
}

/** Открытые меню в теле документа: корень `.menu` (`lib/menu.ts`). */
function menusOf(): ShimElement[] {
  return body().children.filter((child) => child.classList.contains('menu'));
}

/** Подписи пунктов меню в порядке DOM. */
function menuLabelsOf(menu: ShimElement): string[] {
  return menu
    .querySelectorAll('.menu-item-label')
    .map((label) => label.textContent ?? '');
}

/** Нажатие на самом узле (заголовок-раскрывашка вне поля поиска). */
function pressOn(target: ShimElement, key: string): void {
  target.dispatchEvent({
    type: 'keydown',
    key,
    target,
    bubbles: true,
    preventDefault: () => undefined,
  });
}

/** Нажатие при фокусе на элементе внутри списка (кнопка строки, заголовок). */
function pressOnListControl(
  scroll: ShimElement,
  target: ShimElement,
  key: string,
  ctrlKey = false,
): void {
  scroll.emit('focusin', {});
  target.focus();
  pressThroughDispatcher({
    key,
    ctrlKey,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target,
    preventDefault: () => undefined,
  });
  scroll.emit('focusout', {});
}

/** Клик с всплытием до корня списка (шин `click()` не всплывает). */
function clickInside(root: ShimElement, target: ShimElement): void {
  target.dispatchEvent({
    type: 'click',
    target,
    bubbles: true,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  });
  void root;
}

function activeElement(): unknown {
  return (globalThis as any).document.activeElement;
}

/** Оконные capture-слушатели `keydown` — временный перехват режима записи. */
function windowCaptureCount(): number {
  const listeners: Array<{ type: string; capture: boolean }> =
    (globalThis as any).__windowListeners ?? [];
  return listeners.filter((listener) => listener.type === 'keydown' && listener.capture).length;
}

/**
 * Нажатие, которое видит временный capture-слушатель записи: событие клавиатуры
 * приходит в capture-фазе на `window` (раскладка задаётся `key`+`code`).
 */
function pressCaptured(init: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
}): { listeners: number; defaultPrevented: boolean; stopped: boolean } {
  const listeners: Array<{ type: string; capture: boolean; fn: (event: unknown) => void }> = (
    (globalThis as any).__windowListeners ?? []
  ).filter((listener: { type: string; capture: boolean }) => {
    return listener.type === 'keydown' && listener.capture;
  });
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code ?? '',
    target: activeElement(),
    repeat: init.repeat ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    defaultPrevented: false,
    stopped: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      event.stopped = true;
    },
  };
  for (const listener of [...listeners]) listener.fn(event);
  return {
    listeners: listeners.length,
    defaultPrevented: event.defaultPrevented,
    stopped: event.stopped,
  };
}

/** Текст строки ошибки в футере диалога редактора (конфликт/запись). */
function statusOf(backdrop: ShimElement): string {
  return backdrop.querySelector('.dialog-footer-error')?.textContent ?? '';
}

/** Диалог записи сочетания — верхний в стеке, открыт поверх редактора. */
function captureDialogOf(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 2, 'диалог записи открыт поверх редактора');
  return all[1]!;
}

/** Диалог записи, открытый публичным входом без редактора (палитра). */
function captureAloneOf(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 1, 'открыт только диалог записи');
  return all[0]!;
}

/** Поле диалога записи: показывает нажатую комбинацию (`aria-live`). */
function captureChordOf(capture: ShimElement): string {
  return (capture.querySelector('[data-capture-chord]') as ShimElement | null)?.value ?? '';
}

/** Подсказка диалога записи. */
function captureHintOf(capture: ShimElement): string {
  return capture.querySelector('[data-capture-hint]')?.textContent ?? '';
}

/** Клик «Применить» в диалоге записи (как пользователь). */
function applyCapture(capture: ShimElement): void {
  footerButton(capture, t('actions.apply')).click();
}

/** Основная комбинация строки действия в её текущем виде. */
function mainChordOf(backdrop: ShimElement, actionId: string): string {
  return textOf('[data-chords]', rowOf(backdrop, actionId));
}

/** Начать запись сочетания кнопкой строки (как пользователь). */
function startRowCapture(backdrop: ShimElement, actionId: string): void {
  const record = rowOf(backdrop, actionId).querySelector('[data-record]') as ShimElement;
  record.click();
}

/** Дождаться микрозадач асинхронных ветвей (сохранение, подтверждение). */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

/** Подменяет мост настроек: `ok` — запись проходит, `fail` — сервер отказал. */
function stubSettings(behavior: 'ok' | 'fail'): Array<{ key: string; value: unknown }> {
  const calls: Array<{ key: string; value: unknown }> = [];
  (globalThis as any).window.etn = {
    me: {
      setSetting: async (key: string, value: unknown) => {
        calls.push({ key, value });
        if (behavior === 'fail') throw new Error('server down');
      },
      getSettings: async () => ({}),
    },
  };
  return calls;
}

beforeEach(() => {
  installShim();
  drainDialogs();
  keymap.setKeymapOverrides({});
  registerFixtures();
});

describe('shortcut-editor: состав и группы (решение 2026-11-28)', () => {
  it('65 переназначаемых действий в 14 группах, стандартные и жесты исключены', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const rows = rowsOf(backdrop);
    assert.equal(rows.length, 65, 'в списке ровно 65 переназначаемых действий');
    const keys = rows.map((row) => row.getAttribute('data-key'));
    assert.equal(new Set(keys).size, keys.length, 'дублей строк нет');
    assert.deepEqual(
      keys,
      FIXTURE_ACTIONS.map((entry) => `action:${entry.id}`),
      'порядок строк — порядок таблицы групп',
    );

    const groups = groupsOf(backdrop);
    assert.deepEqual(
      groups.map((group) => group.getAttribute('data-key')),
      EXPECTED_GROUPS.map((group) => `group:${group.id}`),
      '14 групп в порядке решения',
    );
    assert.deepEqual(
      groups.map((group) => groupTitleOf(group)),
      EXPECTED_GROUPS.map((group) => t(group.titleKey as any)),
      'заголовки групп — из словаря',
    );

    for (const excluded of EXCLUDED_ACTIONS) {
      assert.ok(
        listOf(backdrop).querySelector(`[data-key="action:${excluded.id}"]`) === null,
        `<${excluded.id}> не переназначается и в диалог не выводится`,
      );
    }
  });

  it('действие без сочетания в редактор не выводится, состав групп не расширяется', () => {
    defineActions([
      {
        id: 'probe.chordless',
        titleKey: 'action.panel.jump.editor',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: [],
      } as any,
    ]);

    // Состав редактора — таблица групп, а не весь реестр: пустой набор не
    // добавляет строку (решение заказчика 08.12.2026).
    const ids = EDITOR_GROUP_DEFS.flatMap((def) => [...def.actions]);
    assert.equal(ids.includes('probe.chordless'), false, 'в таблице групп строки нет');

    openShortcutEditor();
    const backdrop = editorBackdrop();
    assert.equal(rowsOf(backdrop).length, 65, 'число строк не изменилось');
    assert.ok(
      listOf(backdrop).querySelector('[data-key="action:probe.chordless"]') === null,
      'строки действия без сочетания в редакторе нет',
    );
  });

  it('строка: название, основная комбинация, «также» без повтора основной', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();

    const bold = rowOf(backdrop, 'comment.bold');
    assert.equal(textOf('[data-title]', bold), t('comment.cmd.bold'), 'название по titleKey');
    assert.equal(textOf('[data-chords]', bold), 'Ctrl+B', 'основная комбинация одна');
    assert.equal(
      (bold.querySelector('[data-also]') as ShimElement).hidden,
      true,
      'подстроки «также» нет: набор из одной комбинации',
    );

    const zoomIn = rowOf(backdrop, 'canvas.zoomIn');
    assert.equal(textOf('[data-chords]', zoomIn), 'Ctrl+Alt++', 'основная — Ctrl+Alt++');
    assert.equal(
      (zoomIn.querySelector('[data-also]') as ShimElement).textContent,
      `${t('shortcutEditor.also')} Ctrl+Alt+Shift++`,
      '«также» — остальные варианты набора без повтора основной',
    );
    // Двухстрочность (ревизия 2026-11-28, п. 2): комбинация — в первой строке,
    // «также» — отдельным вторым ребёнком контейнера, а не в той же строке.
    const mainLine = zoomIn.querySelector('.shortcut-editor-main') as ShimElement | null;
    assert.ok(mainLine !== null, 'первая строка строки действия есть');
    assert.equal(
      mainLine!.contains(zoomIn.querySelector('[data-chords]') as ShimElement),
      true,
      'основная комбинация — в первой строке',
    );
    assert.equal(
      mainLine!.contains(zoomIn.querySelector('[data-also]') as ShimElement),
      false,
      '«также» не приклеено к основной комбинации',
    );
    assert.ok(
      zoomIn.children[1] === zoomIn.querySelector('[data-also]'),
      '«также» — вторая строка контейнера',
    );

    const zoomOut = rowOf(backdrop, 'canvas.zoomOut');
    assert.equal(textOf('[data-chords]', zoomOut), 'Ctrl+Alt+−', 'основная — Ctrl+Alt+−');
    assert.equal(
      (zoomOut.querySelector('[data-also]') as ShimElement).hidden,
      true,
      'видимый набор — одна комбинация: отдельного numpad-варианта нет, его покрывает форма «−»',
    );

    const lastTab = rowOf(backdrop, 'tabs.container.9');
    assert.equal(
      textOf('[data-title]', lastTab),
      t('shortcutEditor.tab.last'),
      'подпись строки вкладки остаётся «Последняя вкладка»',
    );
    assert.notEqual(
      t('shortcutEditor.tab.last'),
      t('action.tabs.containerLast'),
      'реестр и палитра остаются на терминологии «контейнер»',
    );
    assert.equal(textOf('[data-chords]', lastTab), 'Alt+9', 'её комбинация');
    assert.equal(rowOf(backdrop, 'tabs.container.1').dataset['custom'], 'false');
  });

  it('частичная замена: переопределение меняет только основную комбинацию', () => {
    keymap.setKeymapOverrides({ 'canvas.zoomIn': 'Ctrl+Alt+Q' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const row = rowOf(backdrop, 'canvas.zoomIn');
    assert.equal(textOf('[data-chords]', row), 'Ctrl+Alt+Q', 'основная — пользовательская');
    assert.equal(
      (row.querySelector('[data-also]') as ShimElement).textContent,
      `${t('shortcutEditor.also')} Ctrl+Alt+Shift++`,
      'остальные варианты набора не изменились и видны',
    );
    assert.equal(row.dataset['custom'], 'true', 'строка помечена пользовательской');
    assert.ok(
      row.querySelector('.shortcut-editor-chord--custom') !== null,
      'пользовательская основная — жирным',
    );
  });

  it('поиск по двум осям: название и текст действующей комбинации', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);

    typeQuery(input, t('comment.cmd.bold'));
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:comment.bold'],
      'по названию строка находится',
    );

    typeQuery(input, 'Ctrl+B');
    const byChord = rowsOf(backdrop).map((row) => row.getAttribute('data-key'));
    assert.ok(
      byChord.includes('action:comment.bold'),
      'текст комбинации находит команду (подстрочно, без учёта регистра)',
    );
    assert.equal(
      byChord.includes('action:comment.italic'),
      false,
      'команда без Ctrl+B в наборе не попадает',
    );

    typeQuery(input, 'CTRL+SHIFT');
    const chordMatches = rowsOf(backdrop).map((row) => row.getAttribute('data-key'));
    assert.ok(chordMatches.includes('action:panel.jump.editor'), 'прыжок с Ctrl+Shift найден');
    assert.ok(chordMatches.includes('action:comment.highlight'), 'оформление с Ctrl+Shift найдено');
    assert.ok(
      chordMatches.includes('action:publicationDocument.moveBlockUp'),
      'перемещение блока с Ctrl+Shift найдено',
    );
    assert.equal(
      chordMatches.includes('action:comment.bold'),
      false,
      'команда без Ctrl+Shift в наборе не попадает',
    );

    // Платформенные формы: Meta/Cmd и Ctrl — один токен сопоставления.
    typeQuery(input, 'Meta+Shift+P');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:panel.jump.plex'],
      'Meta-форма находит команду',
    );
    typeQuery(input, 'cmd+shift+p');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:panel.jump.plex'],
      'Cmd-форма находит ту же команду',
    );

    // Подстрочный поиск не выдумывает комбинаций: «Ctrl+P» — не «Ctrl+Shift+P»
    // и не Meta-двойник умолчаний (`Shift+Meta+P`), которого в строке нет.
    typeQuery(input, 'Ctrl+P');
    assert.equal(
      rowsOf(backdrop).length,
      0,
      'Ctrl+P не является видимой комбинацией ни одной строки',
    );
  });

  it('поиск по комбинации учитывает заменённую основную', () => {
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+Alt+9' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);

    typeQuery(input, 'Ctrl+Alt+9');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:comment.bold'],
      'новая основная комбинация находится',
    );

    typeQuery(input, 'Ctrl+B');
    assert.equal(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === 'action:comment.bold'),
      false,
      'заменённая основная больше не находится по прежнему тексту',
    );
  });

  it('снятая основная не находится через Meta-двойник умолчаний', () => {
    // Блокер приёмки 49b5c9ef: после замены в наборе остаются `Meta`-двойники
    // умолчаний, и запрос прежней Ctrl-формы находил действие через них.
    keymap.setKeymapOverrides({ 'canvas.zoomIn': 'Ctrl+M', 'panel.jump.plex': 'Ctrl+Shift+U' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);

    const zoomRow = rowOf(backdrop, 'canvas.zoomIn');
    assert.equal(textOf('[data-chords]', zoomRow), 'Ctrl+M', 'в строке видна новая основная');
    assert.equal(
      (zoomRow.querySelector('[data-also]') as ShimElement).textContent,
      `${t('shortcutEditor.also')} Ctrl+Alt+Shift++`,
      'Meta-двойники умолчаний в строке не показаны',
    );
    const jumpRow = rowOf(backdrop, 'panel.jump.plex');
    assert.equal(textOf('[data-chords]', jumpRow), 'Ctrl+Shift+U', 'и у прыжка тоже');
    const jumpAlso = jumpRow.querySelector('[data-also]') as ShimElement;
    assert.equal(jumpAlso.hidden, true, 'двойник умолчания скрыт');

    typeQuery(input, 'Ctrl+Alt+=');
    assert.equal(
      rowsOf(backdrop).length,
      0,
      'запрос снятой основной не находит масштаб через Meta+Alt+= умолчаний',
    );
    typeQuery(input, 'Ctrl+P');
    assert.equal(
      rowsOf(backdrop).length,
      0,
      'запрос Ctrl+P не находит прыжок через Shift+Meta+P умолчаний',
    );

    // Видимые варианты набора по-прежнему находятся.
    typeQuery(input, 'Ctrl+Alt+Shift+=');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:canvas.zoomIn'],
      'остаток «также» находится',
    );
    typeQuery(input, 'Ctrl+Shift+U');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:panel.jump.plex'],
      'новая основная прыжка находится',
    );
  });

  it('порядок модификаторов в запросе не важен: Shift+Ctrl ≡ Ctrl+Shift', () => {
    // Реестр хранит парные формы как `Shift+Meta+P` — обратный порядок в запросе
    // не экзотика. Слово-сочетание канонизируется тем же порядком, что и индекс.
    // `Ctrl+Shift+B` больше не свободно: умолчание `comment.insertImage` (ошибка
    // eb49417c), поэтому переназначение пробы — на свободное `Ctrl+Shift+J`.
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+Shift+J' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);

    typeQuery(input, 'Shift+Ctrl+P');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:panel.jump.plex'],
      'обратный порядок находит прыжок',
    );

    typeQuery(input, 'Ctrl+Shift+P');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:panel.jump.plex'],
      'прямой порядок — та же строка',
    );

    typeQuery(input, 'shift+ctrl+h');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:comment.highlight'],
      'регистр и порядок в запросе не важны',
    );

    typeQuery(input, 'Shift+Ctrl+J');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:comment.bold'],
      'пользовательская Ctrl+Shift+J находится в обратном порядке',
    );

    // Обычные слова названий не канонизируются: подстрочный поиск прежний.
    typeQuery(input, t('comment.cmd.bold'));
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:comment.bold'],
      'поиск по названию не сломан',
    );
  });

  it('несколько слов — пересечение осей: все слова обязательны', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const zoomTitle = t('action.canvas.zoomIn');

    typeQuery(input, `${zoomTitle} Ctrl+Alt+Shift`);
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:canvas.zoomIn'],
      'одно слово — из названия, другое — из комбинации',
    );

    typeQuery(input, `${zoomTitle} Enter`);
    assert.equal(rowsOf(backdrop).length, 0, 'слово не найдено ни на одной оси — пусто');
    assert.ok(backdrop.querySelector('.ui-empty') !== null, 'заглушка пустого результата');
  });
});

describe('shortcut-editor: отображение сочетаний (платформа, numpad)', () => {
  it('Ctrl на Windows/Linux, Cmd на macOS; вторая форма в «также» не дублируется', () => {
    const zoomIn = [
      'Ctrl+Alt+=',
      'Ctrl+Alt+Shift+=',
      'Ctrl+Alt+Add',
      'Alt+Meta+=',
      'Alt+Shift+Meta+=',
      'Alt+Meta+Add',
    ];
    assert.deepEqual(displayChords(zoomIn, 'win32'), [
      'Ctrl+Alt++',
      'Ctrl+Alt+Shift++',
      'Ctrl+Alt+Num +',
    ]);
    assert.deepEqual(displayChords(zoomIn, 'linux'), [
      'Ctrl+Alt++',
      'Ctrl+Alt+Shift++',
      'Ctrl+Alt+Num +',
    ]);
    assert.deepEqual(displayChords(zoomIn, 'darwin'), [
      'Alt+Cmd++',
      'Alt+Shift+Cmd++',
      'Alt+Cmd+Num +',
    ]);
    assert.deepEqual(displayChords(['Ctrl+B', 'Meta+B'], 'win32'), ['Ctrl+B'], 'Ctrl-форма');
    assert.deepEqual(displayChords(['Ctrl+B', 'Meta+B'], 'darwin'), ['Cmd+B'], 'Cmd-форма');
    assert.equal(formatChord('Ctrl+Shift+=', 'win32'), 'Ctrl+Shift++');
    assert.equal(formatChord('Ctrl+Subtract', 'win32'), 'Ctrl+Num −');
  });

  it('закрытие редактора снимает подписку на готовность раскладки (задача ddaec9b0)', () => {
    const baseline = chordLabelInternals.layoutListenerCount();
    const close = openShortcutEditor();
    assert.equal(
      chordLabelInternals.layoutListenerCount(),
      baseline + 1,
      'пока диалог открыт, подписка держится',
    );
    close();
    assert.equal(
      chordLabelInternals.layoutListenerCount(),
      baseline,
      'после закрытия подписок не остаётся',
    );
  });

  it('поздний ответ раскладки обновляет поле открытого диалога записи (задача ddaec9b0)', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    const capture = captureDialogOf();
    pressCaptured({ key: 'q', code: 'KeyQ', ctrlKey: true });
    assert.equal(captureChordOf(capture), 'Ctrl+Q', 'поле записи показывает en-имя');
    try {
      // Ответ раскладки пришёл, пока диалог записи открыт.
      chordLabelInternals.setLayoutMap(new Map([['KeyQ', 'a']]));
      assert.equal(captureChordOf(capture), 'Ctrl+A', 'поле записи уточнено событием');
      assert.equal(
        mainChordOf(backdrop, 'panel.jump.filters'),
        'Ctrl+Shift+O',
        'строка под диалогом показывает черновик, а не нажатую комбинацию',
      );
    } finally {
      chordLabelInternals.resetLayout();
    }
  });

  it('поздний ответ раскладки перестраивает подписи открытого редактора (задача ddaec9b0)', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    assert.equal(mainChordOf(backdrop, 'panel.jump.editor'), 'Ctrl+Shift+E', 'до раскладки');
    try {
      // Keyboard API ответил уже после открытия диалога.
      chordLabelInternals.setLayoutMap(new Map([['KeyE', 'y']]));
      assert.equal(mainChordOf(backdrop, 'panel.jump.editor'), 'Ctrl+Shift+Y');
    } finally {
      chordLabelInternals.resetLayout();
    }
  });
});

describe('shortcut-editor: группы и поиск (c089b880, e3bfd7a2)', () => {
  it('группа сворачивается заголовком и разворачивается обратно', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const group = groupOf(backdrop, 'comment-lines');
    const before = rowsOf(backdrop).length;
    const inside = group.querySelectorAll('.shortcut-editor-row').length;
    assert.ok(inside > 0, 'в группе есть строки');
    const header = headerOf(group);
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'по умолчанию группа раскрыта');

    header.click();
    assert.equal(header.getAttribute('aria-expanded'), 'false', 'заголовок сообщил о свёртке');
    assert.equal(
      rowsOf(backdrop).length,
      before - inside,
      'строки свёрнутой группы ушли из списка',
    );

    header.click();
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'повторный клик раскрыл группу');
    assert.equal(rowsOf(backdrop).length, before, 'строки вернулись');
  });

  it('поиск раскрывает группу с совпадением; после очистки свёрнутость возвращается', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const group = groupOf(backdrop, 'publication-document');
    headerOf(group).click();
    assert.equal(
      rowsOf(backdrop).some(
        (row) => row.getAttribute('data-key') === 'action:publicationDocument.back',
      ),
      false,
      'до поиска строка свёрнутой группы скрыта',
    );

    typeQuery(searchOf(backdrop), t('action.publicationDocument.back'));
    assert.ok(
      rowsOf(backdrop).some(
        (row) => row.getAttribute('data-key') === 'action:publicationDocument.back',
      ),
      'поиск показал совпадение из свёрнутой группы',
    );

    typeQuery(searchOf(backdrop), '');
    assert.equal(
      rowsOf(backdrop).some(
        (row) => row.getAttribute('data-key') === 'action:publicationDocument.back',
      ),
      false,
      'после очистки запроса группа снова свёрнута',
    );
  });

  it('Ctrl+↑ при непустом запросе не сворачивает группу и не теряет совпадения', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('comment.cmd.fold'));
    const beforeActive = input.getAttribute('aria-activedescendant');
    assert.ok(beforeActive !== null, 'текущая строка объявлена до сворачивания');
    const group = groupOf(backdrop, 'comment-lines');

    pressInSearch(input, 'ArrowUp', true);

    assert.equal(
      headerOf(group).getAttribute('aria-expanded'),
      'true',
      'группа осталась раскрытой — совпадения видны (требование c089b880)',
    );
    assert.ok(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === 'action:comment.fold'),
      'строка совпадения осталась в DOM',
    );
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      beforeActive,
      'aria-activedescendant не остался на скрытом узле',
    );

    typeQuery(input, '');
    assert.equal(rowsOf(backdrop).length, 65, 'свёрнутость не пережила очистку запроса');
  });
});

describe('shortcut-editor: сброс только в черновике (7e3e6b7a)', () => {
  it('сброс строки возвращает основную комбинацию, фокус в поиск, слой цел', () => {
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+Shift+B' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const row = rowOf(backdrop, 'comment.bold');
    assert.equal(textOf('[data-chords]', row), 'Ctrl+Shift+B', 'показано переопределение');
    assert.equal(row.dataset['custom'], 'true');
    const reset = row.querySelector('[data-reset]') as ShimElement;
    assert.equal(reset.disabled, false, 'сброс доступен');

    reset.click();
    const updated = rowOf(backdrop, 'comment.bold');
    assert.equal(textOf('[data-chords]', updated), 'Ctrl+B', 'вернулась основная к умолчанию');
    assert.equal(updated.dataset['custom'], 'false', 'строка снова в умолчании');
    assert.ok(activeElement() === searchOf(backdrop), 'после сброса фокус в поле поиска');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { 'comment.bold': 'Ctrl+Shift+B' },
      'слой настроек не тронут',
    );
  });

  it('«Сбросить все» меняет черновик, отмена возвращает прежний набор', () => {
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+F7', 'comment.italic': 'Ctrl+F8' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    footerButton(backdrop, t('shortcutEditor.resetAll')).click();

    for (const id of ['comment.bold', 'comment.italic']) {
      assert.equal(rowOf(backdrop, id).dataset['custom'], 'false', `<${id}> в умолчании`);
    }
    assert.equal(
      backdrop.querySelectorAll('.shortcut-editor-row[data-custom="true"]').length,
      0,
      'пользовательских строк в черновике не осталось',
    );
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { 'comment.bold': 'Ctrl+F7', 'comment.italic': 'Ctrl+F8' },
      'настройки не перезаписаны',
    );

    pressEscape();
    const all = backdrops();
    assert.equal(all.length, 2, 'открыт диалог подтверждения несохранённых правок');
    footerButton(all[1]!, t('dialog.unsaved.discard')).click();
    assert.equal(backdrops().length, 0, '«Не сохранять» закрыло редактор');
  });
});

describe('shortcut-editor: клавиатура и фокус (54334971, решение 2026-11-28)', () => {
  it('↓/↑ ходят по заголовкам и строкам, Enter активирует текущую — без мыши', () => {
    const captured: string[] = [];
    openShortcutEditor({ onRequestCapture: (id) => captured.push(id) });
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const entries = navEntriesOf(backdrop);
    // Первая строка навигации — заголовок первой группы (ревизия 2026-11-28, п. 1).
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      entries[0]!.id,
      'при открытии текущий — первый заголовок группы',
    );
    assert.equal(
      entries[0]!.classList.contains('group-header'),
      true,
      'текущая сущность — заголовок',
    );

    pressInSearch(input, 'ArrowDown');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      entries[1]!.id,
      '↓ перевёл текущую на первую строку действия',
    );
    assert.equal(
      (entries[1]!.getAttribute('data-key') ?? '').startsWith('action:'),
      true,
      'вторая строка навигации — действие',
    );
    assert.equal(entries[0]!.getAttribute('aria-current'), null, 'заголовок больше не текущий');
    assert.equal(entries[1]!.getAttribute('aria-selected'), 'true', 'строка выделена');

    pressInSearch(input, 'Enter');
    assert.deepEqual(
      captured,
      [(entries[1]!.getAttribute('data-key') ?? '').replace(/^action:/, '')],
      'Enter активировал текущее действие',
    );
  });

  it('↑ с первой строки возвращает текущую на заголовок группы', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const entries = navEntriesOf(backdrop);
    const header = entries[0]!;

    pressInSearch(input, 'ArrowDown');
    pressInSearch(input, 'ArrowUp');

    assert.equal(input.getAttribute('aria-activedescendant'), header.id, 'текущий — заголовок');
    assert.equal(header.getAttribute('aria-current'), 'true', 'заголовок объявлен текущим');
    assert.equal(header.classList.contains('is-current'), true, 'заголовок подсвечен');
    assert.equal(entries[1]!.getAttribute('aria-selected'), 'false', 'строка больше не выделена');
  });

  it('Enter на текущем заголовке сворачивает и разворачивает его группу', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const header = headerOf(groupOf(backdrop, 'panel-jumps'));
    assert.equal(input.getAttribute('aria-activedescendant'), header.id, 'заголовок текущий');

    pressInSearch(input, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'false', 'Enter свернул группу');
    assert.ok(
      rowOfSafe(backdrop, 'panel.jump.editor') === null,
      'строки свёрнутой группы ушли из списка',
    );
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      header.id,
      'текущая осталась на заголовке — он виден',
    );

    pressInSearch(input, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'повторный Enter развернул группу');
    assert.ok(rowOfSafe(backdrop, 'panel.jump.editor') !== null, 'строки вернулись');
  });

  it('«Свернуть все»/«Развернуть все» управляют всеми группами; при поиске недоступны', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const collapseAll = backdrop.querySelector('[data-collapse-all]') as ShimElement;
    const expandAll = backdrop.querySelector('[data-expand-all]') as ShimElement;
    assert.ok(collapseAll !== null && expandAll !== null, 'массовые кнопки в ряду поиска');
    assert.equal(collapseAll.disabled, false, 'есть что сворачивать');
    assert.equal(expandAll.disabled, true, 'разворачивать нечего');

    collapseAll.click();
    const groups = groupsOf(backdrop);
    assert.equal(
      groups.every((group) => headerOf(group).getAttribute('aria-expanded') === 'false'),
      true,
      'все группы свёрнуты',
    );
    assert.equal(rowsOf(backdrop).length, 0, 'строк действий на экране нет');
    assert.equal(collapseAll.disabled, true, 'сворачивать больше нечего');
    assert.equal(expandAll.disabled, false, 'теперь можно развернуть');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      headerOf(groups[0]!).id,
      'текущий переведён на первый заголовок',
    );
    // Нажатая кнопка стала disabled; фокус не должен упасть в BODY (замечание
    // приёмки 2026-11-28): иначе следующая ↓ не двигает текущую строку.
    assert.ok(activeElement() === input, 'после «Свернуть все» фокус в поле поиска');
    pressInSearch(input, 'ArrowDown');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      navEntriesOf(backdrop)[1]!.id,
      '↓ двигает текущую по заголовкам свёрнутых групп',
    );
    assert.ok(activeElement() === input, 'фокус остался в поле поиска');

    expandAll.click();
    assert.equal(
      groupsOf(backdrop).every((group) => headerOf(group).getAttribute('aria-expanded') === 'true'),
      true,
      'все группы развёрнуты',
    );
    assert.equal(rowsOf(backdrop).length, 65, 'строки вернулись');
    assert.ok(activeElement() === input, 'после «Развернуть все» фокус в поле поиска');

    typeQuery(input, t('comment.cmd.bold'));
    assert.equal(collapseAll.disabled, true, 'при поиске «Свернуть все» недоступна');
    assert.equal(expandAll.disabled, true, 'при поиске «Развернуть все» недоступна');
    collapseAll.click();
    assert.equal(
      headerOf(groupOf(backdrop, 'comment-format')).getAttribute('aria-expanded'),
      'true',
      'в режиме поиска массовая свёртка не применяется',
    );

    typeQuery(input, '');
    assert.equal(collapseAll.disabled, false, 'после очистки кнопки снова доступны');
  });

  it('клик по строке выделяет её и возвращает фокус в поле поиска', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const scroll = scrollOf(backdrop);
    const input = searchOf(backdrop);
    const row = rowOf(backdrop, 'comment.h1');
    const title = row.querySelector('[data-title]') as ShimElement;
    title.focus();
    assert.ok(activeElement() !== input, 'до клика фокус вне поля');

    clickInside(scroll, title);

    assert.equal(row.getAttribute('aria-selected'), 'true', 'клик выделил строку');
    assert.ok(activeElement() === input, 'фокус вернулся в поле поиска');
  });

  it('клик по заголовку группы не отнимает его фокус, но переключает группу', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const scroll = scrollOf(backdrop);
    const header = headerOf(groupOf(backdrop, 'tabs'));
    header.focus();
    assert.ok(activeElement() === header, 'фокус на раскрывашке');

    clickInside(scroll, header);

    assert.equal(header.getAttribute('aria-expanded'), 'false', 'клик свернул группу');
    assert.ok(activeElement() === header, 'фокус остался на заголовке, а не ушёл в поиск');
  });

  it('навигационная клавиша при фокусе на кнопке строки переводит фокус в поиск', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const scroll = scrollOf(backdrop);
    const input = searchOf(backdrop);
    const record = rowOf(backdrop, 'comment.bold').querySelector('[data-record]') as ShimElement;
    const first = input.getAttribute('aria-activedescendant');

    pressOnListControl(scroll, record, 'ArrowDown');

    assert.ok(activeElement() === input, 'фокус переведён в поле поиска');
    assert.notEqual(
      input.getAttribute('aria-activedescendant'),
      first,
      'клавиша при этом отработала навигацией списка',
    );
  });

  it('Enter на заголовке группы не вытягивает фокус из раскрывашки (после ↓)', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    // «Взводим» навигацию, как это делает ↓ из поля: navActive = true.
    pressInSearch(input, 'ArrowDown');

    const header = headerOf(groupOf(backdrop, 'comment-lines'));
    header.focus();
    assert.ok(activeElement() === header, 'фокус на раскрывашке');

    pressOn(header, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'false', 'Enter свернул группу');
    assert.ok(activeElement() === header, 'фокус остался на раскрывашке, а не ушёл в поиск');

    pressOn(header, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'повторный Enter развернул группу');
  });

  it('Shift+F10 из единственного Tab-стопа открывает меню текущей строки', () => {
    // Строка с пользовательским сочетанием: в меню два пункта — «Назначить»
    // и «Сбросить к умолчанию» (задача 9ccc567b, круг 2: кнопки строки из Tab
    // выведены, поэтому клавиатурный путь к сбросу — меню строки).
    keymap.setKeymapOverrides({ 'panel.jump.editor': 'Ctrl+Shift+U' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const row = rowOf(backdrop, 'panel.jump.editor');

    // Единственная остановка Tab списка — поле поиска.
    assert.equal(input.tabIndex, 0, 'поле поиска — остановка Tab');
    assert.equal(
      (row.querySelector('[data-record]') as ShimElement).tabIndex,
      -1,
      'кнопка «Назначить» вне Tab',
    );
    assert.equal(
      (row.querySelector('[data-reset]') as ShimElement).tabIndex,
      -1,
      'кнопка «Сбросить» вне Tab',
    );

    pressInSearch(input, 'ArrowDown');
    assert.equal(input.getAttribute('aria-activedescendant'), row.id, 'текущая — нужная строка');

    pressInSearch(input, 'F10', false, true);

    const menu = menusOf().at(-1);
    assert.ok(menu !== undefined, 'Shift+F10 из поля открыл меню строки');
    assert.deepEqual(
      menuLabelsOf(menu),
      [t('shortcutEditor.record'), t('shortcutEditor.resetRow')],
      'пункты меню — те же операции, что у кнопок строки',
    );

    const reset = menu
      .querySelectorAll('.menu-item')
      .find((item) => item.textContent === t('shortcutEditor.resetRow'));
    assert.ok(reset !== undefined, 'пункт «Сбросить» есть в меню');
    reset!.click();

    assert.equal(
      mainChordOf(backdrop, 'panel.jump.editor'),
      'Ctrl+Shift+E',
      'сброс из меню вернул основную комбинацию',
    );
    assert.ok(activeElement() === input, 'после сброса фокус в поле поиска');
  });

  it('ContextMenu из поля поиска — тот же путь меню, без пункта сброса у строки в умолчании', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);

    pressInSearch(input, 'ArrowDown');
    pressInSearch(input, 'ContextMenu');

    const menu = menusOf().at(-1);
    assert.ok(menu !== undefined, 'ContextMenu из поля открыл меню строки');
    assert.deepEqual(
      menuLabelsOf(menu),
      [t('shortcutEditor.record')],
      'у строки в умолчании только «Назначить»',
    );
  });

  it('после назначения сочетания меню строки сразу предлагает «Сбросить» (круг 3)', async () => {
    // Воспроизведение верификатора: Ctrl+F2 → ↓ → Shift+F10 → Enter (Назначить)
    // → Ctrl+Shift+U → Enter → Shift+F10. Перерисовка списка заменяет объекты
    // строк; каретка обязана указывать на свежую запись, иначе меню читает
    // `entry.custom` устаревшего объекта и теряет пункт сброса до ухода
    // каретки на другую строку.
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    stubSettings('ok');

    pressInSearch(input, 'ArrowDown');
    pressInSearch(input, 'F10', false, true);
    const firstMenu = menusOf().at(-1);
    assert.ok(firstMenu !== undefined, 'меню строки открыто');
    const record = firstMenu
      .querySelectorAll('.menu-item')
      .find((item) => item.textContent === t('shortcutEditor.record'));
    assert.ok(record !== undefined, 'в меню есть «Назначить»');
    record!.click();

    const capture = captureDialogOf();
    pressCaptured({ key: 'u', code: 'KeyU', ctrlKey: true, shiftKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(
      rowOf(backdrop, 'panel.jump.editor').dataset['custom'],
      'true',
      'строка стала пользовательской',
    );

    pressInSearch(input, 'F10', false, true);
    const menu = menusOf().at(-1);
    assert.ok(menu !== undefined, 'Shift+F10 сразу после назначения открыл меню');
    assert.deepEqual(
      menuLabelsOf(menu),
      [t('shortcutEditor.record'), t('shortcutEditor.resetRow')],
      'меню свежей строки содержит «Сбросить» без ухода каретки',
    );
  });
});

describe('shortcut-editor: запись сочетания (4a50cfcd, 858243b5, ревизия 2026-11-29)', () => {
  it('нажатие канонизируется по event.code: русская раскладка даёт латинскую клавишу', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    const capture = captureDialogOf();

    assert.equal(windowCaptureCount(), 1, 'в диалоге записи ровно один capture-слушатель');
    assert.equal(captureHintOf(capture), t('shortcutEditor.captureHint'), 'подсказка — в диалоге');
    assert.equal(captureChordOf(capture), '', 'поле пустое до нажатия');
    assert.equal(statusOf(backdrop), '', 'футер редактора чист');

    const press = pressCaptured({ key: 'и', code: 'KeyB', ctrlKey: true });
    assert.equal(press.defaultPrevented, true, 'нажатие диалога записи погашено');
    await settle();

    assert.equal(windowCaptureCount(), 1, 'слушатель жив, пока комбинация не применена');
    assert.equal(captureChordOf(capture), 'Ctrl+B', 'поле показывает нажатые клавиши');
    assert.equal(
      mainChordOf(backdrop, 'panel.jump.filters'),
      'Ctrl+Shift+O',
      'до «Применить» черновик не меняется',
    );

    applyCapture(capture);
    await settle();

    assert.equal(windowCaptureCount(), 0, 'слушатель снят после применения');
    assert.equal(backdrops().length, 1, 'диалог записи закрыт, редактор открыт');
    assert.equal(mainChordOf(backdrop, 'panel.jump.filters'), 'Ctrl+B');
    assert.equal(rowOf(backdrop, 'panel.jump.filters').dataset['custom'], 'true');
  });

  it('одиночный модификатор не назначается, диалог записи продолжает ждать', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    const capture = captureDialogOf();

    pressCaptured({ key: 'Control', code: 'ControlLeft', ctrlKey: true });
    await settle();
    assert.equal(windowCaptureCount(), 1, 'слушатель на месте');
    assert.equal(captureChordOf(capture), '', 'модификатор-онли в поле не попадает');

    pressCaptured({ key: 'b', code: 'KeyB', ctrlKey: true });
    await settle();
    assert.equal(captureChordOf(capture), 'Ctrl+B');
    applyCapture(capture);
    await settle();
    assert.equal(mainChordOf(backdrop, 'panel.jump.filters'), 'Ctrl+B');
    assert.equal(windowCaptureCount(), 0);
  });

  it('«Применить» выключена без нажатой комбинации и включается после нажатия', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    const capture = captureDialogOf();
    const apply = footerButton(capture, t('actions.apply'));

    assert.equal(apply.disabled, true, 'без комбинации кнопка выключена');
    assert.equal(apply.title, t('shortcutEditor.capture.applyHint'), 'подсказка в title');

    pressCaptured({ key: 'b', code: 'KeyB', ctrlKey: true });
    await settle();
    assert.equal(apply.disabled, false, 'нажатая комбинация включает «Применить»');
    assert.equal(apply.title, '', 'подсказка снята');

    apply.click();
    await settle();
    assert.equal(mainChordOf(backdrop, 'panel.jump.filters'), 'Ctrl+B');
    assert.equal(backdrops().length, 1);
  });

  it('отказ по занятости — в футере диалога записи; новое нажатие и отмена его снимают', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    // Ctrl+I держится умолчанием «Курсив»: назначение даёт отказ в диалоге записи.
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'i', code: 'KeyI', ctrlKey: true });
    await settle();
    applyCapture(capture);
    await settle();
    const status = statusOf(capture);
    assert.ok(status.includes('Ctrl+I'), `в отказе названо сочетание: ${status}`);
    assert.equal(
      backdrops().length,
      2,
      'диалог записи остаётся открытым: можно нажать другое сочетание',
    );
    assert.equal(statusOf(backdrop), '', 'футер редактора чист');

    // Новое нажатие начинает запись заново: прежний отказ снимается.
    pressCaptured({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true });
    await settle();
    assert.equal(statusOf(capture), '', 'прежний отказ снят новым нажатием');

    pressEscape();
    assert.equal(backdrops().length, 1, 'закрыт только диалог записи');
    assert.equal(statusOf(backdrop), '', 'футер редактора чист');
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+B', 'черновик цел');
  });

  it('Esc отменяет запись и закрывает только диалог записи', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    const capture = captureDialogOf();
    pressCaptured({ key: 'b', code: 'KeyB', ctrlKey: true });
    assert.equal(windowCaptureCount(), 1);

    pressEscape();

    assert.equal(backdrops().length, 1, 'редактор остался открытым');
    assert.equal(windowCaptureCount(), 0, 'слушатель снят');
    assert.equal(mainChordOf(backdrop, 'panel.jump.filters'), 'Ctrl+Shift+O', 'черновик цел');
    assert.equal(captureChordOf(capture), '', 'поле закрытого диалога пусто');
    assert.equal(statusOf(backdrop), '');
  });

  it('Tab и Shift+Tab назначаемы: нажатие гасится до перевода фокуса, Enter применяет', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'panel.jump.filters');
    let capture = captureDialogOf();
    const press = pressCaptured({ key: 'Tab', code: 'Tab' });
    await settle();
    assert.equal(press.stopped, true, 'нажатие не уходит обработчикам фокуса');
    assert.equal(captureChordOf(capture), 'Tab');
    // Enter без модификаторов — «Применить»: диалог закрывается, сочетание назначено.
    pressCaptured({ key: 'Enter', code: 'Enter' });
    await settle();
    assert.equal(mainChordOf(backdrop, 'panel.jump.filters'), 'Tab');
    assert.equal(backdrops().length, 1);

    startRowCapture(backdrop, 'canvas.zoomReset');
    capture = captureDialogOf();
    pressCaptured({ key: 'Tab', code: 'Tab', shiftKey: true });
    await settle();
    assert.equal(captureChordOf(capture), 'Shift+Tab');
    applyCapture(capture);
    await settle();
    assert.equal(mainChordOf(backdrop, 'canvas.zoomReset'), 'Shift+Tab');
  });
});

describe('shortcut-editor: конфликт и перезапись (8d138bf5, fcdb8447)', () => {
  it('план: свободное сочетание, возврат к умолчанию, перезапись, умолчание владельца', () => {
    const free = planAssignment('comment.bold', 'Ctrl+Alt+B', {});
    assert.deepEqual(free?.owners, []);
    assert.deepEqual(free?.next, { 'comment.bold': 'Ctrl+Alt+B' });

    const reset = planAssignment('comment.bold', 'Ctrl+B', { 'comment.bold': 'Ctrl+K' });
    assert.deepEqual(reset?.next, {}, 'основная вернулась к умолчанию — запись удалена');

    const overwrite = planAssignment('comment.bold', 'Ctrl+Alt+J', {
      'comment.italic': 'Ctrl+Alt+J',
    });
    assert.deepEqual(overwrite?.owners, ['comment.italic']);
    assert.deepEqual(overwrite?.blocking, []);
    assert.deepEqual(overwrite?.next, { 'comment.bold': 'Ctrl+Alt+J' });

    const blocked = planAssignment('comment.bold', 'Ctrl+I', {});
    assert.deepEqual(blocked?.owners, ['comment.italic']);
    assert.deepEqual(blocked?.blocking, ['comment.italic']);
    assert.equal(blocked?.next, null, 'умолчание владельца перезаписью не снимается');
  });

  it('занятость по событию: формы одного нажатия блокируют друг друга в обе стороны (круг 6)', () => {
    // Владелец в любой форме события блокирует назначение в других формах
    // того же события — занятость считает `chordsConflict`, а не пересечение
    // key-токенов (блокер 1 шестого круга c81342e0).
    const pairs: ReadonlyArray<readonly [owner: string, assigned: string]> = [
      ['Ctrl+.', 'Ctrl+Period'],
      ['Ctrl+Period', 'Ctrl+.'],
      ['Ctrl+.', 'Ctrl+NumpadDecimal'],
      ['Ctrl+NumpadDecimal', 'Ctrl+.'],
      ['Ctrl+Add', 'Ctrl+NumpadAdd'],
      ['Ctrl+NumpadAdd', 'Ctrl+Add'],
      ['Ctrl+;', 'Ctrl+Semicolon'],
      ['Ctrl+Semicolon', 'Ctrl+;'],
    ];
    for (const [owner, assigned] of pairs) {
      const plan = planAssignment('comment.bold', assigned, { 'comment.italic': owner });
      assert.deepEqual(plan?.owners, ['comment.italic'], `${owner} занимает ${assigned}`);
    }
    // Разные физические клавиши не блокируют: общий токен «.» событие не образует.
    const different = planAssignment('comment.bold', 'Ctrl+NumpadDecimal', {
      'comment.italic': 'Ctrl+Period',
    });
    assert.deepEqual(different?.owners, [], 'Period и NumpadDecimal — разные нажатия');
  });

  it('мультисочетания: занятость по всем действующим сочетаниям владельца (круг 7)', () => {
    // Фикстуры повторяют воспроизведения верификатора: пробы
    // probe-editor-multichord6a/6b упали на представителе группы
    // `chordConflicts` — группы сливаются по составу действий, и их
    // лексикографический chord может принадлежать другому событию.
    defineActions([
      {
        id: 'probe.ownerMulti',
        titleKey: 'action.scope.global',
        scopeTitleKey: 'action.scope.global',
        scope: 'probe-multi-b',
        defaultChords: ['Ctrl+B', 'Ctrl+NumpadDecimal'],
      },
      {
        id: 'probe.targetMulti',
        titleKey: 'action.scope.global',
        scopeTitleKey: 'action.scope.global',
        scope: 'probe-multi-b',
        defaultChords: ['Ctrl+Period', 'Ctrl+B'],
      },
      {
        id: 'probe.ownerPeriod',
        titleKey: 'action.scope.global',
        scopeTitleKey: 'action.scope.global',
        scope: 'probe-multi-a',
        defaultChords: ['Ctrl+Period'],
      },
      {
        id: 'probe.targetDot',
        titleKey: 'action.scope.global',
        scopeTitleKey: 'action.scope.global',
        scope: 'probe-multi-a',
        defaultChords: ['Ctrl+B', 'Ctrl+.'],
      },
    ] as any);

    // Кейс 6b: назначаемое сочетание — второе действующее сочетание владельца.
    // Представитель группы (`Ctrl+B`) принадлежит другому событию — владелец
    // не теряется: назначение занято и умолчанием не перезаписывается.
    const ownerKept = planAssignment('probe.targetMulti', 'Ctrl+NumpadDecimal', {});
    assert.deepEqual(ownerKept?.owners, ['probe.ownerMulti']);
    assert.deepEqual(ownerKept?.blocking, ['probe.ownerMulti']);
    assert.equal(ownerKept?.next, null);

    // Кейс 6a: у цели второе сочетание `Ctrl+.` создаёт группу с владельцем
    // `Ctrl+Period`, но назначаемый `Ctrl+NumpadDecimal` с ним не конфликтует —
    // ложной блокировки свободного сочетания нет.
    const free = planAssignment('probe.targetDot', 'Ctrl+NumpadDecimal', {});
    assert.deepEqual(free?.owners, []);
    assert.deepEqual(free?.blocking, []);
    assert.deepEqual(free?.next, { 'probe.targetDot': 'Ctrl+NumpadDecimal' });
  });

  it('занято умолчанием другого действия — отказ в диалоге записи, без подтверждения', async () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'i', code: 'KeyI', ctrlKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(backdrops().length, 2, 'вопроса о перезаписи нет — сразу отказ');
    assert.ok(capture === backdrops()[1], 'отказ показан в диалоге записи');
    const status = statusOf(capture);
    assert.ok(status.includes('Ctrl+I'), `в отказе названо сочетание: ${status}`);
    assert.ok(status.includes(t('comment.cmd.italic')), `в отказе назван владелец: ${status}`);
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+B', 'черновик не изменён');
    assert.equal(rowOf(backdrop, 'comment.bold').dataset['custom'], 'false');
  });

  it('подтверждённая перезапись снимает запись прежнего владельца', async () => {
    keymap.setKeymapOverrides({ 'comment.italic': 'Ctrl+Alt+J' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(backdrops().length, 3, 'поверх диалога записи показан вопрос о занятости');
    assert.ok(backdrops()[1] === capture, 'диалог записи под вопросом');
    const warning = backdrops()[2]!;
    const message = warning.querySelector('.dialog-text')?.textContent ?? '';
    assert.ok(message.includes('Ctrl+Alt+J'), `предупреждение называет сочетание: ${message}`);
    assert.ok(
      message.includes(t('comment.cmd.italic')),
      `предупреждение называет владельца: ${message}`,
    );

    footerButton(warning, t('shortcutEditor.conflict.overwrite')).click();
    await settle();

    assert.equal(backdrops().length, 1, 'вопрос и диалог записи закрыты');
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+Alt+J');
    assert.equal(
      mainChordOf(backdrop, 'comment.italic'),
      'Ctrl+I',
      'владелец вернулся к умолчанию',
    );
    assert.equal(
      rowOf(backdrop, 'comment.italic').dataset['custom'],
      'false',
      'запись владельца снята',
    );
  });

  it('отказ от подтверждения оставляет черновик прежним', async () => {
    keymap.setKeymapOverrides({ 'comment.italic': 'Ctrl+Alt+J' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();
    const warning = backdrops()[2]!;
    footerButton(warning, t('actions.cancel')).click();
    await settle();

    assert.equal(backdrops().length, 1);
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+B');
    assert.equal(mainChordOf(backdrop, 'comment.italic'), 'Ctrl+Alt+J');
    assert.equal(rowOf(backdrop, 'comment.italic').dataset['custom'], 'true');
  });
});

describe('shortcut-editor: сохранение (665c4cca, 941cc289)', () => {
  it('«Сохранить» отдаёт черновик перехватчику и закрывает диалог', () => {
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+F7' });
    let saved: Record<string, string | null> | null = null;
    openShortcutEditor({
      onSave: (draft, close) => {
        saved = { ...draft };
        close();
      },
    });
    const backdrop = editorBackdrop();
    footerButton(backdrop, t('shortcutEditor.resetAll')).click();
    footerButton(backdrop, t('actions.save')).click();

    assert.equal(backdrops().length, 0, 'диалог закрыт');
    assert.deepEqual(saved, {}, 'в обработчик ушёл черновик без переопределений');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { 'comment.bold': 'Ctrl+F7' },
      'карта настроек не изменена перехватчиком',
    );
  });

  it('пишет полную карту через общий слой и применяет набор сразу', async () => {
    const calls = stubSettings('ok');
    keymap.setKeymapOverrides({});
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true });
    await settle();
    assert.equal(captureChordOf(capture), 'Ctrl+Alt+B');
    applyCapture(capture);
    await settle();
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+Alt+B');

    footerButton(backdrop, t('actions.save')).click();
    await settle();

    assert.equal(backdrops().length, 0, 'диалог закрыт после успешной записи');
    assert.equal(calls.length, 1, 'одна операция записи');
    assert.equal(calls[0]?.key, 'keymap_overrides');
    assert.deepEqual(calls[0]?.value, { 'comment.bold': 'Ctrl+Alt+B' }, 'уехала полная карта');
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });
    assert.deepEqual(
      keymap.effectiveChords('comment.bold'),
      ['Ctrl+Alt+B'],
      'новое сочетание действует без перезапуска',
    );
  });

  it('ошибка PUT не применяет набор и оставляет черновик с сообщением в футере', async () => {
    const calls = stubSettings('fail');
    keymap.setKeymapOverrides({});
    openShortcutEditor();
    const backdrop = editorBackdrop();
    startRowCapture(backdrop, 'comment.bold');
    const capture = captureDialogOf();
    pressCaptured({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    footerButton(backdrop, t('actions.save')).click();
    await settle();

    assert.equal(backdrops().length, 1, 'диалог остаётся открытым');
    assert.ok(statusOf(backdrop).includes('server down'), 'ошибка записи — в футере');
    assert.deepEqual(keymap.getKeymapOverrides(), {}, 'набор не применён');
    assert.equal(mainChordOf(backdrop, 'comment.bold'), 'Ctrl+Alt+B', 'черновик цел');
    assert.equal(calls.length, 1);
  });

  it('кнопка назначения строки отдаёт id действия перехватчику', () => {
    const captured: string[] = [];
    openShortcutEditor({ onRequestCapture: (id) => captured.push(id) });
    const backdrop = editorBackdrop();
    const record = rowOf(backdrop, 'comment.italic').querySelector('[data-record]') as ShimElement;
    record.click();
    assert.deepEqual(captured, ['comment.italic'], 'кнопка отдала id действия');
  });
});

describe('shortcut-editor: затенения (e4e6f170, задача 74ebd295)', () => {
  it('пометки обеих сторон — по реестру, с локализованными именами контекстов', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();

    // Перекрытое глобальное действие: имя контекста — по scopeTitleKey записи
    // реестра (требование 238aa693), название перекрывающего — из реестра.
    const shadowedNote = t('shortcutEditor.shadow.shadowedBy', [
      t('comment.scope.field'),
      t('comment.cmd.globalSearch'),
    ]);
    assert.deepEqual(
      shadowNotesOf(backdrop, 'panel.jump.search'),
      [shadowedNote],
      'глобальная строка говорит, какой контекст её перекрывает',
    );
    assert.ok(
      shadowedNote.includes(t('comment.scope.field')),
      'имя контекста выведено локализованной строкой',
    );
    assert.ok(!shadowedNote.includes('comment-field'), 'id контекста в текст не попадает');

    // Перекрывающее локальное действие: название глобального — из реестра.
    assert.deepEqual(
      shadowNotesOf(backdrop, 'comment.fold'),
      [t('shortcutEditor.shadow.shadows', [t('action.panel.collapse')])],
      'локальная строка называет перекрытое глобальное действие',
    );
    assert.deepEqual(
      shadowNotesOf(backdrop, 'comment.unfold'),
      [t('shortcutEditor.shadow.shadows', [t('action.panel.expand')])],
      'второе локальное действие перекрывает своё глобальное',
    );

    // Строка без пересечений пометок не имеет, узел затенений скрыт.
    assert.deepEqual(shadowNotesOf(backdrop, 'comment.bold'), []);
    const box = rowOf(backdrop, 'comment.bold').querySelector('[data-shadow]') as ShimElement;
    assert.equal(box.hidden, true, 'пустая строка затенений скрыта');
  });

  it('скрытая строка пометок не остаётся в раскладке: [hidden] перебивает display:flex', () => {
    // Замечание приёмки к 74ebd295: атрибут `hidden` сам по себе не прячет
    // узел, если авторское правило задаёт `display: flex`, — пустой flex-item
    // добавлял по 2px к каждой строке без пометок. Вычисленный display
    // проверяется на стенде (проба `shadow-rows-default`), здесь — правило
    // стилей, которое его задаёт (jsdom нет, каскад в юните не посчитать).
    const css = readFileSync(
      new URL('../src/renderer/styles/dialogs.css', import.meta.url),
      'utf8',
    );
    const rule = /\.shortcut-editor-shadow\[hidden\]\s*\{([^}]*)\}/.exec(css);
    assert.ok(rule !== null, 'правило .shortcut-editor-shadow[hidden] есть');
    assert.match(rule[1] ?? '', /display:\s*none/, 'скрытая строка убрана из раскладки');
  });

  it('сброс локального переопределения пересчитывает пометки обеих сторон', () => {
    // Ctrl+Shift+E у локального «жирного» перекрывает глобальный прыжок в
    // редактор: затенение создано переопределением и обязано исчезнуть сбросом.
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+Shift+E' });
    openShortcutEditor();
    const backdrop = editorBackdrop();

    assert.deepEqual(
      shadowNotesOf(backdrop, 'panel.jump.editor'),
      [t('shortcutEditor.shadow.shadowedBy', [t('comment.scope.field'), t('comment.cmd.bold')])],
      'переназначенное локальное действие перекрыло глобальное',
    );
    assert.deepEqual(
      shadowNotesOf(backdrop, 'comment.bold'),
      [t('shortcutEditor.shadow.shadows', [t('action.panel.jump.editor')])],
      'локальная строка показывает перекрытие',
    );

    const reset = rowOf(backdrop, 'comment.bold').querySelector('[data-reset]') as ShimElement;
    reset.click();

    assert.deepEqual(
      shadowNotesOf(backdrop, 'panel.jump.editor'),
      [],
      'после сброса пометка перекрытого действия снята',
    );
    assert.deepEqual(
      shadowNotesOf(backdrop, 'comment.bold'),
      [],
      'перекрытие исчезло и со стороны локального действия',
    );
  });
});

describe('shortcut-editor: публичный вход с id действия (27dbcb55, задача 23dc28a6)', () => {
  it('с id действия строка становится текущей, группа развёрнута, поиск очищен', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('shortcutEditor.tab.2'));
    assert.ok(rowOfSafe(backdrop, 'tabs.container.1') === null, 'запрос отфильтровал строки');

    openShortcutEditor({ actionId: 'comment.h1' });

    assert.equal(backdrops().length, 1, 'повторный вход не создаёт второй диалог');
    assert.ok(rowOfSafe(backdrop, 'comment.h1') !== null, 'запрос очищен — строка видна');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      rowOf(backdrop, 'comment.h1').id,
      'текущая строка — запрошенное действие',
    );
    assert.ok(activeElement() === input, 'набор запроса продолжается в поле поиска');
  });

  it('свёрнутая группа разворачивается при входе на её действие', () => {
    const close = openShortcutEditor();
    const backdrop = editorBackdrop();
    const header = headerOf(groupOf(backdrop, 'comment-blocks'));
    header.click();
    assert.ok(rowOfSafe(backdrop, 'comment.h1') === null, 'группа свёрнута');

    openShortcutEditor({ actionId: 'comment.h1' });

    assert.equal(
      header.getAttribute('aria-expanded'),
      'true',
      'группа действия развёрнута перед подсветкой',
    );
    assert.equal(
      searchOf(backdrop).getAttribute('aria-activedescendant'),
      rowOf(backdrop, 'comment.h1').id,
      'строка найдена после раскрытия группы',
    );
    close();
  });

  it('неизвестный id — обычное открытие без ошибки и без выделения строки', () => {
    assert.doesNotThrow(
      () => openShortcutEditor({ actionId: 'unknown.action' }),
      'неизвестный id не ломает вход',
    );
    const backdrop = editorBackdrop();
    assert.equal(rowsOf(backdrop).length, 65, 'список показан целиком');
    assert.ok(activeElement() === searchOf(backdrop), 'фокус в поиске, как при обычном входе');
  });

  it('вход возвращает функцию закрытия; повторный вызов поднимает тот же диалог', () => {
    const close = openShortcutEditor();
    assert.equal(backdrops().length, 1, 'диалог открыт');

    const closeAgain = openShortcutEditor({ actionId: 'canvas.zoomReset' });
    assert.equal(backdrops().length, 1, 'второй экземпляр не создан');
    assert.equal(
      searchOf(editorBackdrop()).getAttribute('aria-activedescendant'),
      rowOf(editorBackdrop(), 'canvas.zoomReset').id,
      'поднятый диалог перевёл подсветку на новое действие',
    );

    closeAgain();
    assert.equal(backdrops().length, 0, 'функция закрытия закрыла диалог');
    close();
    assert.equal(backdrops().length, 0, 'повторное закрытие идемпотентно');

    const next = openShortcutEditor();
    assert.equal(backdrops().length, 1, 'после закрытия новый вход открывает диалог заново');
    next();
  });
});

describe('shortcut-editor: публичный вход записи сочетания (ошибка edfbd8c4)', () => {
  it('openShortcutCapture открывает только диалог записи — без списка и поиска', () => {
    openShortcutCapture({ actionId: 'comment.h1' });
    const capture = captureAloneOf();

    assert.equal(captureHintOf(capture), t('shortcutEditor.captureHint'), 'подсказка — в диалоге');
    assert.equal(captureChordOf(capture), '', 'поле пустое до нажатия');
    assert.ok(activeElement() === capture.querySelector('[data-capture-chord]'), 'фокус в поле');
    assert.equal(windowCaptureCount(), 1, 'в диалоге записи ровно один capture-слушатель');
    assert.ok(capture.querySelector('.shortcut-editor-row') === null, 'строки-списка нет');
    assert.ok(capture.querySelector('.shortcut-editor-toolbar') === null, 'поиска нет');
    assert.ok(capture.querySelector('.list-dialog-body') === null, 'раскладки списка нет');
    assert.equal(
      footerButton(capture, t('actions.apply')).disabled,
      true,
      'без комбинации «Применить» выключена',
    );
  });

  it('непереназначаемое, неизвестное и жестовое действие диалог не открывает', () => {
    openShortcutCapture({ actionId: 'app.copyThought' });
    assert.equal(backdrops().length, 0, 'стандартное сочетание не переназначается');

    openShortcutCapture({ actionId: 'unknown.action' });
    assert.equal(backdrops().length, 0, 'неизвестное действие — отказано');

    openShortcutCapture({ actionId: 'imageZoom.toggle' });
    assert.equal(backdrops().length, 0, 'жест — отказано');
  });

  it('«Применить» сразу пишет полную карту в настройки и закрывает диалог', async () => {
    const calls = stubSettings('ok');
    keymap.setKeymapOverrides({});
    openShortcutCapture({ actionId: 'comment.h1' });
    const capture = captureAloneOf();
    pressCaptured({ key: 'F12', code: 'F12', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(backdrops().length, 0, 'диалог записи закрыт');
    assert.equal(calls.length, 1, 'одна операция записи');
    assert.equal(calls[0]?.key, 'keymap_overrides');
    assert.deepEqual(calls[0]?.value, { 'comment.h1': 'Ctrl+Alt+F12' }, 'уехала полная карта');
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.h1': 'Ctrl+Alt+F12' });
    assert.equal(windowCaptureCount(), 0, 'перехват снят');
  });

  it('занято умолчанием другого действия — отказ в этом же диалоге, он остаётся открытым', async () => {
    const calls = stubSettings('ok');
    keymap.setKeymapOverrides({});
    openShortcutCapture({ actionId: 'comment.h1' });
    const capture = captureAloneOf();
    // Ctrl+I держится умолчанием «Курсив».
    pressCaptured({ key: 'i', code: 'KeyI', ctrlKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(backdrops().length, 1, 'ни вопроса, ни второго диалога — отказ на месте');
    const status = statusOf(capture);
    assert.ok(status.includes('Ctrl+I'), `в отказе названо сочетание: ${status}`);
    assert.ok(status.includes(t('comment.cmd.italic')), `в отказе назван владелец: ${status}`);
    assert.equal(calls.length, 0, 'настройки не тронуты');
    assert.deepEqual(keymap.getKeymapOverrides(), {}, 'карта не изменена');
  });

  it('занято переназначением другого действия — вопрос о перезаписи, подтверждение пишет карту', async () => {
    const calls = stubSettings('ok');
    keymap.setKeymapOverrides({ 'comment.italic': 'Ctrl+Alt+H' });
    openShortcutCapture({ actionId: 'comment.h1' });
    const capture = captureAloneOf();
    pressCaptured({ key: 'h', code: 'KeyH', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(backdrops().length, 2, 'поверх диалога записи — вопрос о занятости');
    const warning = backdrops()[1]!;
    const message = warning.querySelector('.dialog-text')?.textContent ?? '';
    assert.ok(message.includes('Ctrl+Alt+H'), `вопрос называет сочетание: ${message}`);
    assert.ok(message.includes(t('comment.cmd.italic')), `вопрос называет владельца: ${message}`);

    footerButton(warning, t('shortcutEditor.conflict.overwrite')).click();
    await settle();

    assert.equal(backdrops().length, 0, 'вопрос и диалог записи закрыты');
    assert.equal(calls.length, 1, 'одна операция записи');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { 'comment.h1': 'Ctrl+Alt+H' },
      'перезапись сняла запись прежнего владельца',
    );
  });

  it('Escape закрывает только диалог записи; повторный вызов второго не создаёт', () => {
    const close = openShortcutCapture({ actionId: 'comment.h1' });
    assert.equal(backdrops().length, 1, 'диалог открыт');

    openShortcutCapture({ actionId: 'comment.bold' });
    assert.equal(backdrops().length, 1, 'второй экземпляр не создан');

    pressEscape();
    assert.equal(backdrops().length, 0, 'Escape закрыл диалог записи');
    assert.equal(windowCaptureCount(), 0, 'перехват снят');
    close();
    assert.equal(backdrops().length, 0, 'повторное закрытие идемпотентно');
  });

  it('ошибка записи настроек — сообщение в диалоге, он остаётся открытым', async () => {
    const calls = stubSettings('fail');
    keymap.setKeymapOverrides({});
    openShortcutCapture({ actionId: 'comment.h1' });
    const capture = captureAloneOf();
    pressCaptured({ key: 'F12', code: 'F12', ctrlKey: true, altKey: true });
    await settle();
    applyCapture(capture);
    await settle();

    assert.equal(calls.length, 1, 'попытка записи была');
    assert.equal(backdrops().length, 1, 'диалог не закрыт: можно повторить');
    assert.ok(statusOf(capture) !== '', 'сообщение об ошибке — в футере диалога записи');
    assert.deepEqual(keymap.getKeymapOverrides(), {}, 'карта не изменена');
  });

  it('isShortcutEditable: переназначаемая — да; стандартная, жест, неизвестная — нет', () => {
    assert.equal(isShortcutEditable('comment.h1'), true, 'команда из таблицы групп редактируется');
    assert.equal(isShortcutEditable('app.copyThought'), false, 'стандартное сочетание не редактируется');
    assert.equal(isShortcutEditable('imageZoom.toggle'), false, 'жест не назначается');
    assert.equal(isShortcutEditable('unknown.action'), false, 'неизвестное действие — нет');
  });
});
