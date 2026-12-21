/**
 * Команды поля комментария: тулбар, контекстное меню и регистрация контекста
 * сочетаний (0.12.1, задача 3d6f98cb, ТП1 «Команды редактирования
 * комментария»; требование b5ecb360 — команды есть расширение общего поля
 * markdown, а не отдельный редактор).
 *
 * Модуль владеет:
 *  1. **Раскладкой команд** — элемент интерфейса «Тулбар команд поля
 *     комментария» (`1ab005ca`) и «Контекстное меню поля комментария»
 *     (`0562e0e3`): порядок кнопок, подменю, дублирование команд в меню.
 *     Сюда же — пункты контекстного меню блока трансклюзии (элемент
 *     `1e0fb0bd`, ТП2): пять команд на общем словаре пунктов (правка +
 *     навигация; меню чипа в просмотре — четыре навигационные), тела — в
 *     `editor/transclusion.ts`.
 *  2. **Реестром исполнителей** «команда → обработчик» — точки расширения.
 *     Сами тела команд форматирования приходят задачей `ab0c4470`; команды
 *     «как текст» — ТП2, «разделение» — ТП3. До их регистрации кнопка/пункт
 *     присутствует по макету, но нажатие — no-op (не ошибка).
 *  3. **Подключением к диспетчеру контекстов** `lib/keymap.ts` (ADR
 *     `b420b08c`): контекст `comment-field` строится из записей реестра
 *     действий (`COMMENT_ACTION_DEFS`, задача 631bf35d) через
 *     `keymap.binding` — умолчаний в этом модуле нет. Контекст активен, только
 *     пока поле в правке и в фокусе, поэтому команды доступны лишь в режиме
 *     редактирования (требование `6f8575a5`) и только у текущего элемента.
 *
 * Значки — только через фасад `lib/ui/icon.ts` (требование `c5fedf98`), кнопки —
 * через словарь `lib/ui/button.ts`, пункты меню — через общий словарь
 * `lib/menu.ts` (требование `f9ad4f53`). Строки — из словаря `t()`.
 */

import {
  COMMENT_ACTION_DEFS,
  COMMENT_ACTION_SCOPE,
  COMMENT_CLIPBOARD_ACTION_DEFS,
  defineActions,
  getAction,
} from '../lib/action-registry.js';
import { div } from '../lib/dom.js';
import type { MessageKey } from '../lib/i18n.js';
import { t } from '../lib/i18n.js';
import {
  actionEventMatches,
  binding,
  defineKeyContext,
  effectiveChords,
  getKeymapOverrides,
  pushKeyContext,
  type KeyBindingDef,
} from '../lib/keymap.js';
import { clientPlatform, displayChords } from '../lib/chord-label.js';
import {
  guardMenuFocus,
  MENU_SEPARATOR,
  menuAction,
  menuSubmenu,
  showMenuAt,
  type MenuItem,
} from '../lib/menu.js';
import { iconButton, setButtonActive, uiButton } from '../lib/ui/button.js';
import { renderIcon, type IconName } from '../lib/ui/icon.js';
import type { MdEditor, MdEditorSnapshot } from './md-editor.js';

/** Идентификатор контекста сочетаний поля комментария (он же область реестра). */
export const COMMENT_KEY_CONTEXT_ID = COMMENT_ACTION_SCOPE;

/** Класс корня тулбара (вид — в `styles/editor.css`). */
export const COMMENT_TOOLBAR_CLASS = 'md-field-toolbar';

/** Класс панели кнопок режима под полем (вид — в `styles/editor.css`). */
export const COMMENT_ACTIONS_CLASS = 'md-field-actions';

/* ------------------------------------------------------------------ *
 * Хост команд: поле, к которому применяется команда.
 * ------------------------------------------------------------------ */

/**
 * Поле комментария, исполняющее команды. Тулбар/меню собирает владелец поля
 * (markdown-field), поэтому «текущее поле» известно точно; контекст сочетаний
 * берёт поле с вершины стека активных (текущий элемент = фокус).
 */
export interface CommentCommandHost {
  /** Редактор поля; `null` — поле не в правке. */
  getEditor(): MdEditor | null;
  /** Корень поля (для проверок принадлежности фокуса и т. п.). */
  root: HTMLElement;
  /**
   * Владелец комментария — текущая мысль (родитель новых мыслей) или связь.
   * `null` — поле не привязано к комментарию (командам создания мыслей нечего
   * дать в родители). Задаётся владельцем поля из опции `commentContext`.
   */
  getCommentOwner?(): CommentOwnerRef | null;
  /**
   * Владелец вложений поля — сущность, к которой привязываются вставляемые
   * картинки/файлы (`attachmentsOwner` поля markdown). `null` — владельца нет.
   * Структурный тип: `comment-commands` не импортирует `markdown-field` (цикл),
   * поле передаёт свой `AttachmentsOwner`. Нужен команде «Вставить картинку…»
   * (ошибка eb49417c).
   */
  getAttachmentsOwner?(): CommentAttachmentsOwner | null;
  /**
   * Мысли-владельцы комментария (родители новых мыслей): у дневниковой записи —
   * все её цели-чипсы, у обычного комментария — владелец. `null` — вложенного
   * списка нет, родитель выводится из {@link getCommentOwner}; пустой массив —
   * тоже откат к владельцу. Задаётся владельцем поля из `commentContext`
   * (ТЗ5 «Дневник без псевдослота»).
   */
  getCommentParents?(): readonly string[] | null;
  /**
   * Шаблон комментария типа мысли-владельца (`comment_template_md`); `null` или
   * пустая строка — шаблона нет. Нужен команде «Вставить текст шаблона из типа
   * мысли» (ошибка d90a5e64): и пункту меню, и доступности в палитре. Поле
   * отдаёт опцию `onInsertTemplate` без побочных эффектов — палитра спрашивает
   * значение при снятии состояния.
   */
  getInsertTemplate?(): string | null;
  /**
   * Хук привязки СОЗДАННОЙ мысли к контейнеру поля (0.12.2, задача e36d23a3,
   * требование `d6361b9c`): у дневниковой записи привязывает мысль к этой
   * записи — она попадает в слот мыслей записи (прецедент «+ мысль», ошибка
   * `0c3a8b69`). Задаётся владельцем поля из опции `commentContext`; у команды,
   * выполненной ВНЕ дневника, хука нет — привязки не происходит. Ошибку
   * обрабатывает сам хук: привязка не должна отменять вставку ссылки или
   * трансклюзии в комментарий.
   */
  attachCreatedThought?(thoughtId: string): void | Promise<void>;
  /**
   * Команды уровня поля, которые знает само поле (отмена, сохранение и
   * прочие команды режима правки). `true` — команда обработана.
   */
  runFieldCommand?(command: string): boolean;
  /**
   * Активный редактор вставки: вложенный редактор блока трансклюзии, если
   * каретка/фокус сейчас в нём, иначе `null` (вставка идёт во внешнее поле).
   * Нужно командам, которые открывают диалог и вставляют markdown позже: цель
   * фиксируется СИНХРОННО в начале команды, пока фокус ещё во вложенном
   * редакторе (меню/тулбар не крадут фокус — `guardMenuFocus`), иначе вставка
   * ушла бы в конец внешнего документа (ошибка `f37ae845`).
   */
  getActiveInsertEditor?(): CommentInsertTarget | null;
  /**
   * Подписка на изменения текста/выделения редактора — для обновления
   * состояния кнопок тулбара. Возвращает функцию отписки. Поле может ещё не
   * иметь редактора — тогда подписка на будущий (возвращается no-op).
   */
  subscribe?(listener: () => void): () => void;
  /**
   * Ошибка команды, которую тело само не показывает (например, запись в буфер
   * обмена не удалась). Поле решает, как сообщить (тост). Введено действиями
   * ПРОСМОТРА (задача `c410ab3c`): сбой копирования обязан быть виден и без
   * входа в правку; поля без обработчика сохраняют прежнее молчание.
   */
  onError?(error: unknown): void;
}

/** Владелец комментария: мысль (родитель новых мыслей) или связь. */
export interface CommentOwnerRef {
  ownerType: 'thought' | 'link';
  ownerId: string;
}

/**
 * Владелец вложений поля в структурном виде (без импорта `markdown-field`):
 * совпадает с `AttachmentsOwner` поля markdown. Команда вставки картинки
 * передаёт его загрузке/привязке вложения (ошибка eb49417c).
 */
export interface CommentAttachmentsOwner {
  ownerType: 'thought' | 'link' | 'publication';
  ownerId: string;
}

/**
 * Цель вставки команды — активный редактор поля. Внешнее поле даёт `null`
 * (команда пишет через {@link CommentCommandContext.editor}); вложенный редактор
 * блока трансклюзии — этот интерфейс, и вставка идёт в ЕГО документ (ошибка
 * `f37ae845`).
 */
export interface CommentInsertTarget {
  /** Вставляет текст в позицию каретки активного редактора. */
  insert(text: string): void;
}

/** Контекст исполнения команды, передаваемый зарегистрированному обработчику. */
export interface CommentCommandContext {
  /** Редактор текущего поля. */
  editor: MdEditor;
  /** Корень поля. */
  root: HTMLElement;
  /** Владелец комментария (родитель новых мыслей) либо `null`. */
  getCommentOwner(): CommentOwnerRef | null;
  /**
   * Владелец вложений поля либо `null` (см.
   * {@link CommentCommandHost.getAttachmentsOwner}). Команда вставки картинки
   * передаёт его диалогу/вставке (ошибка eb49417c).
   */
  getAttachmentsOwner(): CommentAttachmentsOwner | null;
  /**
   * Мысли-владельцы комментария (родители новых мыслей, ТЗ5): цели-чипсы
   * дневниковой записи либо владелец обычного комментария. `null` — списка нет,
   * родитель выводится из `getCommentOwner`.
   */
  getCommentParents(): readonly string[] | null;
  /**
   * Хук привязки созданной мысли к контейнеру поля (0.12.2, задача
   * e36d23a3, требование `d6361b9c`): у дневниковой записи — привязка к
   * записи, вне дневника хук не задан — привязки нет. См.
   * {@link CommentCommandHost.attachCreatedThought}.
   */
  attachCreatedThought?(thoughtId: string): void | Promise<void>;
  /** Запустить другую команду этого же поля (для составных команд). */
  run(command: string): boolean;
  /**
   * Активный редактор вставки (вложенный блок трансклюзии) либо `null` —
   * цель команды, открывающей диалог. Вызывается СИНХРОННО в начале команды
   * (см. {@link CommentCommandHost.getActiveInsertEditor}).
   */
  getActiveInsertEditor?(): CommentInsertTarget | null;
  /** Сообщить об ошибке команды (см. {@link CommentCommandHost.onError}). */
  onError?(error: unknown): void;
}

/** Состояние команды для кнопки тулбара (элемент `1ab005ca`). */
export interface CommentCommandState {
  /** Команда применена к текущему выделению/блоку — кнопка «нажата». */
  active?: boolean;
  /** Команда сейчас неприменима — кнопка заблокирована. */
  disabled?: boolean;
}

/** Запись реестра: обработчик команды и её состояние. */
export interface CommentCommandEntry {
  /** Тело команды. `false` — команда отказалась обрабатывать (как в keymap). */
  run(ctx: CommentCommandContext): boolean | void;
  /** Состояние кнопки для текущего снимка редактора (элемент `1ab005ca`). */
  state?(snapshot: MdEditorSnapshot): CommentCommandState;
}

const commandEntries = new Map<string, CommentCommandEntry>();
const activeHosts: CommentCommandHost[] = [];

/** Регистрирует (или заменяет) обработчик команды поля комментария. */
export function registerCommentCommand(id: string, entry: CommentCommandEntry): void {
  commandEntries.set(id, entry);
}

/** Снимает регистрацию обработчика команды. */
export function unregisterCommentCommand(id: string): void {
  commandEntries.delete(id);
}

/** Есть ли у команды зарегистрированный обработчик. */
export function hasCommentCommandRunner(id: string): boolean {
  return commandEntries.has(id);
}

/** Состояние команды для снимка редактора (по умолчанию — пустое). */
export function commentCommandState(id: string, snapshot: MdEditorSnapshot): CommentCommandState {
  return commandEntries.get(id)?.state?.(snapshot) ?? {};
}

/** Кладёт поле на вершину стека активных (текущий элемент). */
export function pushCommentCommandHost(host: CommentCommandHost): () => void {
  activeHosts.push(host);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const index = activeHosts.lastIndexOf(host);
    if (index >= 0) activeHosts.splice(index, 1);
  };
}

/** Поле на вершине стека активных, либо `null`. */
export function currentCommentCommandHost(): CommentCommandHost | null {
  return activeHosts[activeHosts.length - 1] ?? null;
}

function contextOf(host: CommentCommandHost, editor: MdEditor): CommentCommandContext {
  return {
    editor,
    root: host.root,
    getCommentOwner: () => host.getCommentOwner?.() ?? null,
    getAttachmentsOwner: () => host.getAttachmentsOwner?.() ?? null,
    getCommentParents: () => host.getCommentParents?.() ?? null,
    attachCreatedThought: (thoughtId) => host.attachCreatedThought?.(thoughtId),
    run: (nested) => runCommentCommand(nested, host),
    getActiveInsertEditor: () => host.getActiveInsertEditor?.() ?? null,
    onError: (error) => host.onError?.(error),
  };
}

/**
 * Исполняет команду у заданного поля (или у текущего активного). Сначала
 * спрашивает само поле (`runFieldCommand`), затем реестр. Возвращает `true`,
 * если команда обработана — этот же признак использует диспетчер сочетаний.
 */
export function runCommentCommand(command: string, host?: CommentCommandHost): boolean {
  const target = host ?? currentCommentCommandHost();
  if (target === null) return false;
  // Поле обрабатывает свои команды первым и без редактора: поиск в просмотре
  // (Ctrl+F) открывает панель, хотя правки нет (требование d72ea6eb).
  if (target.runFieldCommand?.(command) === true) return true;
  const editor = target.getEditor();
  if (editor === null) return false;
  const entry = commandEntries.get(command);
  if (entry === undefined) return false;
  const ctx = contextOf(target, editor);
  return entry.run(ctx) !== false;
}

/* ------------------------------------------------------------------ *
 * Раскладка команд.
 * ------------------------------------------------------------------ */

/** Описание команды: подпись, значок и сочетание по умолчанию. */
export interface CommentCommandDef {
  id: string;
  labelKey: MessageKey;
  icon: IconName;
}

/** Команда-лист раскладки. */
export interface CommentLayoutCommand {
  kind: 'command';
  id: string;
}

/** Подменю раскладки. */
export interface CommentLayoutSubmenu {
  kind: 'submenu';
  id: string;
  labelKey: MessageKey;
  icon: IconName;
  items: CommentLayoutNode[];
}

/** Разделитель (только в контекстном меню). */
export interface CommentLayoutSeparator {
  kind: 'separator';
}

/** Узел раскладки тулбара/меню. */
export type CommentLayoutNode =
  CommentLayoutCommand | CommentLayoutSubmenu | CommentLayoutSeparator;

/** Описания команд поля комментария (ключ — идентификатор команды). */
export const COMMENT_COMMANDS: Readonly<Record<string, CommentCommandDef>> = Object.freeze({
  'comment.bold': { id: 'comment.bold', labelKey: 'comment.cmd.bold', icon: 'bold' },
  'comment.italic': { id: 'comment.italic', labelKey: 'comment.cmd.italic', icon: 'italic' },
  'comment.highlight': {
    id: 'comment.highlight',
    labelKey: 'comment.cmd.highlight',
    icon: 'highlight',
  },
  'comment.underline': {
    id: 'comment.underline',
    labelKey: 'comment.cmd.underline',
    icon: 'underline',
  },
  'comment.strike': {
    id: 'comment.strike',
    labelKey: 'comment.cmd.strike',
    icon: 'strikethrough',
  },
  'comment.inlineCode': {
    id: 'comment.inlineCode',
    labelKey: 'comment.cmd.inlineCode',
    icon: 'inline-code',
  },
  'comment.bulletList': {
    id: 'comment.bulletList',
    labelKey: 'comment.cmd.bulletList',
    icon: 'list-bullet',
  },
  'comment.orderedList': {
    id: 'comment.orderedList',
    labelKey: 'comment.cmd.orderedList',
    icon: 'list-ordered',
  },
  'comment.taskList': {
    id: 'comment.taskList',
    labelKey: 'comment.cmd.taskList',
    icon: 'list-task',
  },
  'comment.indentList': {
    id: 'comment.indentList',
    labelKey: 'comment.cmd.indentList',
    icon: 'indent',
  },
  'comment.outdentList': {
    id: 'comment.outdentList',
    labelKey: 'comment.cmd.outdentList',
    icon: 'outdent',
  },
  'comment.h1': { id: 'comment.h1', labelKey: 'comment.cmd.h1', icon: 'heading-1' },
  'comment.h2': { id: 'comment.h2', labelKey: 'comment.cmd.h2', icon: 'heading-2' },
  'comment.h3': { id: 'comment.h3', labelKey: 'comment.cmd.h3', icon: 'heading-3' },
  'comment.blockquote': {
    id: 'comment.blockquote',
    labelKey: 'comment.cmd.blockquote',
    icon: 'quote',
  },
  'comment.codeBlock': {
    id: 'comment.codeBlock',
    labelKey: 'comment.cmd.codeBlock',
    icon: 'code-block',
  },
  'comment.table': { id: 'comment.table', labelKey: 'comment.cmd.table', icon: 'table' },
  'comment.hr': { id: 'comment.hr', labelKey: 'comment.cmd.hr', icon: 'separator' },
  'comment.htmlComment': {
    id: 'comment.htmlComment',
    labelKey: 'comment.cmd.htmlComment',
    icon: 'html-comment',
  },
  'comment.copy': { id: 'comment.copy', labelKey: 'comment.cmd.copy', icon: 'copy' },
  'comment.copyAsText': {
    id: 'comment.copyAsText',
    labelKey: 'comment.cmd.copyAsText',
    icon: 'copy-text',
  },
  'comment.cut': { id: 'comment.cut', labelKey: 'comment.cmd.cut', icon: 'cut' },
  'comment.cutAsText': {
    id: 'comment.cutAsText',
    labelKey: 'comment.cmd.cutAsText',
    icon: 'cut',
  },
  'comment.paste': { id: 'comment.paste', labelKey: 'comment.cmd.paste', icon: 'paste' },
  'comment.pasteAsText': {
    id: 'comment.pasteAsText',
    labelKey: 'comment.cmd.pasteAsText',
    icon: 'paste',
  },
  'comment.find': { id: 'comment.find', labelKey: 'comment.cmd.find', icon: 'search' },
  'comment.replace': { id: 'comment.replace', labelKey: 'comment.cmd.replace', icon: 'replace' },
  'comment.findNext': {
    id: 'comment.findNext',
    labelKey: 'comment.cmd.findNext',
    icon: 'arrow-down',
  },
  'comment.findPrevious': {
    id: 'comment.findPrevious',
    labelKey: 'comment.cmd.findPrevious',
    icon: 'arrow-up',
  },
  'comment.globalSearch': {
    id: 'comment.globalSearch',
    labelKey: 'comment.cmd.globalSearch',
    icon: 'search',
  },
  'comment.moveLineUp': {
    id: 'comment.moveLineUp',
    labelKey: 'comment.cmd.moveLineUp',
    icon: 'arrow-up',
  },
  'comment.moveLineDown': {
    id: 'comment.moveLineDown',
    labelKey: 'comment.cmd.moveLineDown',
    icon: 'arrow-down',
  },
  // Сворачивание/разворачивание раздела под кареткой в режиме правки (задача
  // 558cac34). В тулбар/меню не выносятся — только команды и их сочетания
  // реестра (`COMMENT_ACTION_DEFS`).
  'comment.fold': {
    id: 'comment.fold',
    labelKey: 'comment.cmd.fold',
    icon: 'chevrons-up',
  },
  'comment.unfold': {
    id: 'comment.unfold',
    labelKey: 'comment.cmd.unfold',
    icon: 'chevrons-down',
  },
  'comment.split': { id: 'comment.split', labelKey: 'comment.cmd.split', icon: 'split' },
  // Команды создания мыслей из выделения (ТП3, задача 5f854e7a; элемент
  // интерфейса `2a21c27e`). Тела команд живут в `editor/comment-thought-create.ts`.
  'comment.createFromSection': {
    id: 'comment.createFromSection',
    labelKey: 'comment.cmd.createFromSection',
    icon: 'heading-2',
  },
  'comment.createFromSelection': {
    id: 'comment.createFromSelection',
    labelKey: 'comment.cmd.createFromSelection',
    icon: 'plus',
  },
  'comment.cancel': { id: 'comment.cancel', labelKey: 'comment.cmd.cancel', icon: 'x' },
  'comment.save': { id: 'comment.save', labelKey: 'comment.cmd.save', icon: 'save' },
  // Команды контекстного меню блока трансклюзии (ТП2, задача 955478e8;
  // элемент интерфейса `1e0fb0bd`). Тела команд живут в `editor/transclusion.ts`
  // (владелец блока), здесь — только пункты общего словаря. Прежних «Изменить
  // ссылку» и «Редактировать» нет: ссылка правится чипом-шапкой, а вход в блок —
  // кареткой (клик/стрелки/Enter; задача `73ae1d4b`).
  'transclusion.openSource': {
    id: 'transclusion.openSource',
    labelKey: 'comment.transclusion.menu.open',
    icon: 'external-link',
  },
  'transclusion.focusSource': {
    id: 'transclusion.focusSource',
    labelKey: 'comment.transclusion.menu.focus',
    icon: 'focus',
  },
  'transclusion.copyLink': {
    id: 'transclusion.copyLink',
    labelKey: 'comment.transclusion.menu.copy',
    icon: 'copy',
  },
  'transclusion.copyId': {
    id: 'transclusion.copyId',
    labelKey: 'comment.transclusion.menu.copyId',
    icon: 'hash',
  },
});

/** Подменю «Прочие внутристрочные». */
const INLINE_MORE: CommentLayoutSubmenu = {
  kind: 'submenu',
  id: 'comment.submenu.inline',
  labelKey: 'comment.tb.inlineMore',
  icon: 'ellipsis',
  items: [
    { kind: 'command', id: 'comment.underline' },
    { kind: 'command', id: 'comment.strike' },
    { kind: 'command', id: 'comment.inlineCode' },
  ],
};

/**
 * Подменю «Прочие блочные». Три хвостовых пункта — «Таблица», «Разделитель»,
 * «HTML-комментарий» — записи области `comment-field` без сочетаний (ошибка
 * a8ced902, ADR fc1f92c9): пункт несёт `actionId`, палитра исполняет их в том
 * же контексте правки, что и меню.
 */
const BLOCK_MORE: CommentLayoutSubmenu = {
  kind: 'submenu',
  id: 'comment.submenu.block',
  labelKey: 'comment.tb.blockMore',
  icon: 'ellipsis',
  items: [
    { kind: 'command', id: 'comment.h1' },
    { kind: 'command', id: 'comment.h2' },
    { kind: 'command', id: 'comment.h3' },
    { kind: 'command', id: 'comment.blockquote' },
    { kind: 'command', id: 'comment.codeBlock' },
    { kind: 'command', id: 'comment.table' },
    { kind: 'command', id: 'comment.hr' },
    { kind: 'command', id: 'comment.htmlComment' },
  ],
};

/**
 * Раскладка тулбара слева направо (элемент `1ab005ca`): три кнопки выделения,
 * подменю внутристрочных, кнопки списков, подменю блочных.
 */
export const COMMENT_TOOLBAR_LAYOUT: readonly CommentLayoutNode[] = Object.freeze([
  { kind: 'command', id: 'comment.bold' },
  { kind: 'command', id: 'comment.italic' },
  { kind: 'command', id: 'comment.highlight' },
  INLINE_MORE,
  { kind: 'command', id: 'comment.bulletList' },
  { kind: 'command', id: 'comment.orderedList' },
  { kind: 'command', id: 'comment.taskList' },
  { kind: 'command', id: 'comment.indentList' },
  { kind: 'command', id: 'comment.outdentList' },
  BLOCK_MORE,
]);

/**
 * Раскладка контекстного меню (элемент `0562e0e3`): повторяет команды тулбара
 * и добавляет команды уровня поля. Команды «как текст» (ТП2)
 * и «разделение» (ТП3) присутствуют как точки расширения — их исполнение
 * регистрируют соответствующие под-проекты. «Переместить строку выше/ниже»
 * (Alt+↑/↓) — в меню, но не в тулбаре (решение пользователя по ошибке
 * `ea97b0a1`, 2026-10-07). Сочетание у КАЖДОГО пункта показывает общий
 * механизм меню (`MenuItem.actionId`, требование `3cc99fb8`): отдельной
 * колонкой справа, основным действующим сочетанием.
 */
export const COMMENT_MENU_LAYOUT: readonly CommentLayoutNode[] = Object.freeze([
  { kind: 'command', id: 'comment.bold' },
  { kind: 'command', id: 'comment.italic' },
  { kind: 'command', id: 'comment.highlight' },
  INLINE_MORE,
  { kind: 'command', id: 'comment.bulletList' },
  { kind: 'command', id: 'comment.orderedList' },
  { kind: 'command', id: 'comment.taskList' },
  { kind: 'command', id: 'comment.indentList' },
  { kind: 'command', id: 'comment.outdentList' },
  BLOCK_MORE,
  { kind: 'separator' },
  { kind: 'command', id: 'comment.copy' },
  { kind: 'command', id: 'comment.copyAsText' },
  { kind: 'command', id: 'comment.cut' },
  { kind: 'command', id: 'comment.cutAsText' },
  { kind: 'command', id: 'comment.paste' },
  { kind: 'command', id: 'comment.pasteAsText' },
  { kind: 'separator' },
  { kind: 'command', id: 'comment.find' },
  { kind: 'separator' },
  { kind: 'command', id: 'comment.createFromSection' },
  { kind: 'command', id: 'comment.createFromSelection' },
  { kind: 'command', id: 'comment.split' },
  { kind: 'command', id: 'comment.moveLineUp' },
  { kind: 'command', id: 'comment.moveLineDown' },
  { kind: 'separator' },
  { kind: 'command', id: 'comment.cancel' },
  { kind: 'command', id: 'comment.save' },
]);

/* ------------------------------------------------------------------ *
 * Сборка пунктов меню и тулбара.
 * ------------------------------------------------------------------ */

function layoutToMenuItems(
  nodes: readonly CommentLayoutNode[],
  host: CommentCommandHost,
): MenuItem[] {
  const items: MenuItem[] = [];
  for (const node of nodes) {
    if (node.kind === 'separator') {
      items.push(MENU_SEPARATOR);
      continue;
    }
    if (node.kind === 'submenu') {
      items.push(
        menuSubmenu(t(node.labelKey), layoutToMenuItems(node.items, host), {
          icon: renderIcon(node.icon),
        }),
      );
      continue;
    }
    const def = COMMENT_COMMANDS[node.id];
    if (def === undefined) continue;
    items.push(
      menuAction(
        // Подпись — только название: сочетание рисует общий словарь меню
        // отдельной колонкой по `actionId` (требование `3cc99fb8`), а не
        // самодельная склейка «Название (сочетание)».
        t(def.labelKey),
        () => {
          runCommentCommand(node.id, host);
        },
        {
          icon: renderIcon(def.icon),
          disabled: isCommandDisabled(node.id, host),
          // actionId — только у зарегистрированных команд: «разделение»
          // (ТП3) — единственная точка расширения без записи реестра, подписи
          // у неё нет.
          ...(getAction(node.id) === undefined ? {} : { actionId: node.id }),
        },
      ),
    );
  }
  return items;
}

/** Недоступна ли команда для текущего выделения (для пунктов меню/подменю). */
function isCommandDisabled(id: string, host: CommentCommandHost): boolean {
  const editor = host.getEditor();
  if (editor === null) return false;
  return commentCommandState(id, editor.snapshot()).disabled === true;
}

/** Пункты контекстного меню поля комментария в порядке раскладки. */
export function buildCommentMenuItems(host: CommentCommandHost): MenuItem[] {
  return layoutToMenuItems(COMMENT_MENU_LAYOUT, host);
}

/**
 * Раскладка контекстного меню блока трансклюзии (ТП2, задача 955478e8;
 * элемент интерфейса `1e0fb0bd`) в правке: четыре команды навигации. Пункта
 * «Редактировать» нет — вход в блок идёт кареткой (задача `73ae1d4b`).
 */
export const TRANSCLUSION_MENU_LAYOUT: readonly string[] = Object.freeze([
  'transclusion.openSource',
  'transclusion.focusSource',
  'transclusion.copyLink',
  'transclusion.copyId',
]);

/**
 * Раскладка меню чипа блока в ПРОСМОТРЕ (задача `68591b8a`): только команды
 * навигации — просмотр не пишет, смены ссылки здесь нет.
 */
export const TRANSCLUSION_NAV_MENU_LAYOUT: readonly string[] = Object.freeze([
  'transclusion.openSource',
  'transclusion.focusSource',
  'transclusion.copyLink',
  'transclusion.copyId',
]);

/**
 * Собирает пункты контекстного меню блока трансклюзии на общем словаре
 * пунктов (`lib/menu.ts`) и словаре команд `COMMENT_COMMANDS`. Обработчики
 * задаёт вызывающий (`editor/transclusion.ts`) — их отсутствие делает пункт
 * недоступным, не убирая его из меню. `layout` — раскладка (по умолчанию меню
 * правки; просмотр передаёт {@link TRANSCLUSION_NAV_MENU_LAYOUT}).
 */
export function buildTransclusionMenuItems(
  handlers: Readonly<Record<string, (() => void) | undefined>>,
  layout: readonly string[] = TRANSCLUSION_MENU_LAYOUT,
): MenuItem[] {
  const items: MenuItem[] = [];
  for (const id of layout) {
    const def = COMMENT_COMMANDS[id];
    if (def === undefined) continue;
    const handler = handlers[id];
    items.push(
      menuAction(t(def.labelKey), handler, {
        icon: renderIcon(def.icon),
        disabled: handler === undefined,
      }),
    );
  }
  return items;
}

/**
 * Раскладка контекстного меню поля комментария в ПРОСМОТРЕ (задача
 * `c410ab3c`): действия с ГОТОВЫМ текстом над непустым выделением без входа в
 * правку. Форматирование, вырезать/вставить, отмена и сохранение сюда не
 * входят: они меняют текст и живут только в правке (требование `6f8575a5`).
 *
 * Круг 2 (расширение 2026-12-10, замечание заказчика): все ТРИ команды
 * создания мыслей доступны в просмотре — «Создать мысль из раздела», «Создать
 * мысль из выделенного», «Разделить выделение на мысли» (паритет с меню
 * правки над выделением, относительный порядок трёх команд — как в
 * `COMMENT_MENU_LAYOUT`). Копирование идёт после блока создания — принятый
 * порядок круга 1 («создание мысли, затем копирование»).
 */
export const COMMENT_VIEW_MENU_LAYOUT: readonly string[] = Object.freeze([
  'comment.createFromSection',
  'comment.createFromSelection',
  'comment.split',
  'comment.copy',
  'comment.copyAsText',
]);

/**
 * Команды меню ПРОСМОТРА, которые ПИШУТ текст (`body_md`): три команды
 * создания мыслей. Копирование ничего не пишет. Множество — условие гейта
 * записи: чужая блокировка (`beforeEdit`) и отсутствие порта записи делают
 * ровно эти пункты недоступными (ошибка `132c80bd`), а перед исполнением
 * блокировка проверяется ещё раз.
 */
export const COMMENT_VIEW_WRITE_COMMANDS: ReadonlySet<string> = new Set([
  'comment.createFromSection',
  'comment.createFromSelection',
  'comment.split',
]);

/**
 * Множество недоступных команд меню ПРОСМОТРА по снимку выделения и
 * доступности записи. `canWrite: false` — у владельца комментария нет порта
 * записи `body_md`; `blocked: true` — чужой захват (`beforeEdit` вернул
 * `false`). Оба условия касаются только команд записи; копирование остаётся
 * доступным (чтение не блокируется, ADR 705fb6d3). Вдобавок учитывается
 * состояние команды по снимку (`planSelectionCommand` и родственные): пустое
 * или непереводимое выделение, отсутствие единиц разбора для «разделения»,
 * позиция вне раздела для «из раздела».
 */
export function commentViewMenuDisabled(
  snapshot: MdEditorSnapshot,
  availability: { canWrite: boolean; blocked: boolean },
): ReadonlySet<string> {
  const disabled = new Set<string>();
  for (const id of COMMENT_VIEW_MENU_LAYOUT) {
    if (COMMENT_VIEW_WRITE_COMMANDS.has(id) && (!availability.canWrite || availability.blocked)) {
      disabled.add(id);
    }
    if (commentCommandState(id, snapshot).disabled === true) disabled.add(id);
  }
  return disabled;
}

/**
 * Собирает пункты меню ПРОСМОТРА на общем словаре (`lib/menu.ts` и
 * `COMMENT_COMMANDS`). Обработчики задаёт поле (`markdown-field`), недоступные
 * команды — множеством `disabled` (пробельное/непереводимое выделение, чужая
 * блокировка записи, отсутствие порта записи).
 *
 * `actionId` пунктам НЕ ставится: сочетания команд действуют только в правке,
 * а контекст `comment-field` в просмотре уже активен — колонка показала бы
 * неработающее сочетание (технический шов постановки задачи `c410ab3c`).
 */
export function buildCommentViewMenuItems(
  handlers: Readonly<Record<string, (() => void) | undefined>>,
  disabled: ReadonlySet<string> = new Set<string>(),
): MenuItem[] {
  const items: MenuItem[] = [];
  for (const id of COMMENT_VIEW_MENU_LAYOUT) {
    const def = COMMENT_COMMANDS[id];
    if (def === undefined) continue;
    const handler = handlers[id];
    items.push(
      menuAction(t(def.labelKey), handler, {
        icon: renderIcon(def.icon),
        disabled: handler === undefined || disabled.has(id),
      }),
    );
  }
  return items;
}

/**
 * Подпись команды для ПОДСКАЗКИ кнопки тулбара: название и действующее
 * сочетание. Вид сочетания — общий `formatChord` через `displayChords`
 * (требование 6f4c3220): раньше подсказка показывала сырую каноническую строку
 * (`Alt+ArrowUp`). В самом меню сочетание стоит отдельной колонкой и этот
 * помощник не используется (требование `3cc99fb8`).
 */
function commandTitle(id: string, def: CommentCommandDef): string {
  const label = t(def.labelKey);
  const action = COMMENT_ACTION_DEFS.find((candidate) => candidate.id === id);
  if (action === undefined) return label;
  // Действующее сочетание: пользовательское переопределение или сочетание из
  // объявленного контекста, иначе — умолчание реестра (контекст объявляется
  // при входе в правку, а тулбар собирается раньше).
  const labels = displayChords(effectiveChords(id), clientPlatform(), action.defaultChords);
  return labels.length === 0 ? label : `${label} (${labels[0]})`;
}

function openToolbarSubmenu(
  anchor: HTMLElement,
  node: CommentLayoutSubmenu,
  host: CommentCommandHost,
): void {
  const rect = anchor.getBoundingClientRect();
  const menuRoot = showMenuAt(rect.left, rect.bottom + 2, layoutToMenuItems(node.items, host));
  // Защита фокуса — общий механизм меню (`lib/menu.ts`): делегированный
  // обработчик покрывает и лениво построенные строки подменю (ошибка 64b18420).
  guardMenuFocus(menuRoot);
}

function commandButton(id: string, host: CommentCommandHost): HTMLButtonElement {
  const def = COMMENT_COMMANDS[id];
  if (def === undefined) throw new Error(`Неизвестная команда комментария: ${id}`); // i18n: technical — ошибка программиста, не пользовательская строка
  const btn = iconButton({
    icon: renderIcon(def.icon),
    title: commandTitle(id, def),
    role: 'ghost',
    size: 's',
    onClick: () => {
      runCommentCommand(id, host);
    },
  });
  btn.dataset['command'] = id;
  btn.addEventListener('mousedown', (event) => event.preventDefault());
  return btn;
}

function submenuButton(node: CommentLayoutSubmenu, host: CommentCommandHost): HTMLButtonElement {
  const btn = iconButton({
    icon: renderIcon(node.icon),
    title: t(node.labelKey),
    role: 'ghost',
    size: 's',
    onClick: () => openToolbarSubmenu(btn, node, host),
  });
  btn.dataset['submenu'] = node.id;
  btn.addEventListener('mousedown', (event) => event.preventDefault());
  return btn;
}

/**
 * Обновляет состояние кнопок тулбара по текущему выделению/блоку (элемент
 * `1ab005ca`: «кнопка отражает применимость команды к текущему выделению»).
 */
export function refreshCommentToolbar(bar: HTMLElement, host: CommentCommandHost): void {
  const editor = host.getEditor();
  if (editor === null) return;
  const snapshot = editor.snapshot();
  for (const btn of bar.querySelectorAll<HTMLButtonElement>('[data-command]')) {
    const id = btn.dataset['command'];
    if (id === undefined) continue;
    const state = commentCommandState(id, snapshot);
    setButtonActive(btn, state.active === true);
    btn.disabled = state.disabled === true;
  }
}

/** Собирает тулбар команд поля комментария (виден только в правке). */
export function buildCommentToolbar(host: CommentCommandHost): HTMLElement {
  const bar = div(COMMENT_TOOLBAR_CLASS);
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', t('comment.toolbar.label'));
  for (const node of COMMENT_TOOLBAR_LAYOUT) {
    if (node.kind === 'submenu') {
      bar.append(submenuButton(node, host));
    } else if (node.kind === 'command') {
      bar.append(commandButton(node.id, host));
    }
  }
  refreshCommentToolbar(bar, host);
  host.subscribe?.(() => refreshCommentToolbar(bar, host));
  return bar;
}

/* ------------------------------------------------------------------ *
 * Кнопки режима под полем (элемент a0e5bc2e).
 * ------------------------------------------------------------------ */

/** Панель кнопок режима поля и переключение её вида по режиму. */
export interface CommentModeActions {
  /** Корень панели — вставляется под полем. */
  readonly root: HTMLElement;
  /** Показывает кнопки режима: `true` — правка, `false` — просмотр. */
  setEditing(editing: boolean): void;
}

/**
 * Собирает панель кнопок режима под полем комментария (элемент `a0e5bc2e`):
 * в просмотре — иконочная кнопка «Редактировать» (иконка `pencil`, подсказка
 * «Редактировать текст»), в правке — «Отменить»/«Сохранить». Кнопки — через
 * словарь `lib/ui` (требование `edc5faea`), строки — из словаря `t()`.
 *
 * Действия идут тем же путём, что и сочетания Esc/Ctrl+Enter: командой поля
 * через диспетчер `runCommentCommand` (`comment.edit` / `comment.cancel` /
 * `comment.save`), поэтому клик и клавиша делают ровно одно и то же.
 */
export function createCommentModeActions(host: CommentCommandHost): CommentModeActions {
  // Кнопка входа в правку — иконочная (подсказка «Редактировать текст»): в
  // правом верхнем углу поля она не должна занимать ширину текста (ошибка
  // de14e6d2). Иконочная кнопка словаря сама ставит `aria-label` из `title`.
  const edit = iconButton({
    icon: renderIcon('pencil'),
    title: t('comment.action.editTooltip'),
    role: 'secondary',
    size: 's',
    onClick: () => {
      runCommentCommand('comment.edit', host);
    },
  });
  edit.dataset['action'] = 'edit';
  const cancel = uiButton({
    label: t('comment.cmd.cancel'),
    role: 'secondary',
    size: 's',
    onClick: () => {
      runCommentCommand('comment.cancel', host);
    },
  });
  cancel.dataset['action'] = 'cancel';
  const save = uiButton({
    label: t('comment.cmd.save'),
    role: 'primary',
    size: 's',
    onClick: () => {
      runCommentCommand('comment.save', host);
    },
  });
  save.dataset['action'] = 'save';

  // Клик по кнопке не должен снимать фокус/выделение редактора до обработчика:
  // иначе `blur` сохранит правку раньше, чем «Отмена» её отменит (как у строк
  // контекстного меню, `guardMenuFocus`).
  for (const btn of [edit, cancel, save]) {
    btn.addEventListener('mousedown', (event) => event.preventDefault());
  }

  const root = div(COMMENT_ACTIONS_CLASS);
  root.append(edit, cancel, save);
  let mode: 'view' | 'edit' = 'view';
  const render = (): void => {
    edit.hidden = mode !== 'view';
    cancel.hidden = mode !== 'edit';
    save.hidden = mode !== 'edit';
  };
  const setEditing = (editing: boolean): void => {
    mode = editing ? 'edit' : 'view';
    render();
  };
  setEditing(false);
  return { root, setEditing };
}

/* ------------------------------------------------------------------ *
 * Контекст сочетаний поля комментария.
 * ------------------------------------------------------------------ */

/**
 * Регистрирует записи реестра команд поля комментария (идемпотентно). Вынесено
 * отдельно: сочетания CM6-жестов поля берутся из реестра ещё до объявления
 * контекста (редактор монтируется раньше, чем поле становится текущим
 * элементом), поэтому записи должны существовать к моменту сборки расширений.
 */
export function registerCommentActions(): void {
  defineActions(COMMENT_ACTION_DEFS);
  // Стандартные команды буфера — тоже записи реестра (задача 70d8105d); в
  // таблицу умолчаний `COMMENT_KEYMAP_DEFAULTS` они не входят: CM6-жесты поля
  // их не перекрывают.
  defineActions(COMMENT_CLIPBOARD_ACTION_DEFS);
}

// Реестр должен быть полон уже к первому открытию палитры/редактора сочетаний
// (требование 9564a82a): регистрируем записи при загрузке модуля команд, не
// дожидаясь входа в правку. Повторная регистрация идемпотентна.
registerCommentActions();

/**
 * Совпадает ли событие с действующим сочетанием команды (реестр + пользовательское
 * переопределение). Нужно CM6-жестам поля (`Esc`, `Ctrl+Enter`): их привязки в
 * keymap CodeMirror должны следовать реестру, иначе переопределение не доходило
 * бы до поля (сценарий 8c504e1c). Реализация общая с диспетчером —
 * {@link actionEventMatches} (`lib/keymap.ts`).
 */
export function commentEventMatches(command: string, event: KeyboardEvent): boolean {
  return actionEventMatches(command, event);
}

/**
 * Стандартные команды буфера остаются на нативном пути, пока пользователь не
 * переназначил действие (задача 70d8105d): `copy`/`cut` делает браузер, вставку
 * файлов-вложений и мыслей — `paste`-событие поля (`markdown-field.ts`).
 * Перехват нативного умолчания сломал бы эти пути. После переназначения
 * сочетание исполняет команду реестра.
 */
const NATIVE_CLIPBOARD_COMMANDS: ReadonlySet<string> = new Set([
  'comment.copy',
  'comment.cut',
  'comment.paste',
]);

/** Привязка команды буфера: `false` — нажатие принадлежит платформе. */
function runClipboardCommand(command: string): boolean {
  if (NATIVE_CLIPBOARD_COMMANDS.has(command) && getKeymapOverrides()[command] === undefined) {
    return false;
  }
  return runCommentCommand(command);
}

/**
 * Объявляет контекст `comment-field` записями реестра (`COMMENT_ACTION_DEFS`,
 * задача 631bf35d): контекст не повторяет умолчания, а ссылается на действия
 * через {@link binding} (требование f806ea75). Стандартные команды буфера —
 * записи `COMMENT_CLIPBOARD_ACTION_DEFS` с нативным пропуском по умолчанию.
 * Идемпотентно.
 */
export function defineCommentKeyContext(): void {
  registerCommentActions();
  const bindings: KeyBindingDef[] = [
    ...COMMENT_ACTION_DEFS.map((action) => binding(action.id, () => runCommentCommand(action.id))),
    ...COMMENT_CLIPBOARD_ACTION_DEFS.map((action) =>
      binding(action.id, () => runClipboardCommand(action.id)),
    ),
  ];
  defineKeyContext({ id: COMMENT_KEY_CONTEXT_ID, bindings });
}

/**
 * Включает контекст сочетаний поля: поле становится текущим элементом.
 * Возвращает функцию выключения (идемпотентную).
 */
export function enterCommentEdit(host: CommentCommandHost): () => void {
  defineCommentKeyContext();
  const popContext = pushKeyContext(COMMENT_KEY_CONTEXT_ID);
  const popHost = pushCommentCommandHost(host);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    popHost();
    popContext();
  };
}

/** Тестовый слой: сброс реестра и активных полей между тестами. */
export const commentCommandsInternals = {
  reset(): void {
    commandEntries.clear();
    activeHosts.length = 0;
  },
};
