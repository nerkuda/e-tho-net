/**
 * Палитра команд — библиотечный модуль клиента (ТП «Палитра команд»
 * `1f6dd64f`, ADR `8eaeaa78`, элемент `659a4261`, задача `b2425b36`,
 * версия 0.17.1).
 *
 * **Роль.** Модальный диалог поиска действия реестра по названию или сочетанию
 * и его выполнения из одного места (`Ctrl+F1`, элемент `659a4261`). Своего
 * перечня команд и индекса модуль не ведёт: данные — только реестр
 * (`lib/action-registry.ts`, ADR `be74c7f2`), исполнение — только диспетчер
 * (`lib/keymap.ts`, `runAction`), вид сочетаний, затенение и доступность — его
 * же функции (`effectiveChords`, `shadowing`, `isActionAvailable`). Единственное
 * собственное состояние сеанса — id последней исполненной из палитры команды
 * (память выделения при открытии, задача `fd7a27f7`).
 *
 * **Сборка — из фасадов** (ADR `8eaeaa78`, стандарт `a2488f05`): каркас
 * `lib/dialog.ts` (роль L, стабильные размеры, Escape — стек слоёв, возврат
 * фокуса), поле — `lib/ui/field.ts`, список и клавиатура — `lib/ui/list.ts`
 * (`createListNav`) + мост `lib/ui/search-nav.ts`, пустой результат —
 * `lib/ui/empty-state.ts`, кнопка футера — `lib/ui/button.ts`. Своих
 * `keydown`-слушателей, своего перехвата `Escape` и своих обработчиков стрелок
 * модуль не заводит (требование `885b9a12`, ADR `fadf99e0`).
 *
 * **Поиск** (требование `d9edc06e`): подстрочный без учёта регистра по
 * названию на языке интерфейса и по виду действующего сочетания; несколько слов
 * — все должны найтись; строковое сочетание нормализуется общей функцией
 * `normalizeChord` вместе с локализованными псевдонимами (`шифт`, `ктрл`,
 * `альт`, `вин`), которые живут в общей таблице разбора сочетаний
 * (`lib/keymap-chords.ts`, ADR `1711a783`), а не в палитре.
 *
 * **Порядок** (требование `308a6fc2`): доступные в текущем контексте первыми,
 * внутри — точное совпадение сочетания выше частичного (ошибка `4e0ba723`),
 * затем совпадение с начала названия, затем название на языке интерфейса.
 * Состояние (стек контекстов, затенения, редактируемый фокус) снимается ОДИН
 * раз при открытии: пока диалог модален, контексты не меняются, а фокус живёт в
 * поле поиска. Снимок — вход чистой модели {@link buildPaletteEntries}, поэтому
 * ранжирование и пометки покрываются юнит-тестом без GUI.
 *
 * **Настройка сочетания** (задача `b88c22dc`, карточка `b88c22dc`; ошибка
 * `edfbd8c4`, решение заказчика 2026-12-05): `F2` — локальное действие
 * контекста палитры `palette.configureShortcut` — открывает ДИАЛОГ ЗАПИСИ
 * сочетания выбранной команды поверх палитры публичным входом редактора
 * (`openShortcutCapture({ actionId })`): подсказка, поле нажатых клавиш,
 * «Отменить»/«Применить». Никакого списка сочетаний (ни общего, ни из одной
 * строки) палитра не показывает. «Применить» сохраняет сочетание сразу — без
 * кнопки «Сохранить» редактора: палитра остаётся смонтированной, запрос,
 * текущая строка и прокрутка не пересоздаются, фокус по закрытии диалога
 * возвращает каркас, сочетание в строке — новое. Если сочетание команды
 * переназначить нельзя (`isShortcutEditable`: команда не выведена в таблицу
 * групп редактора или это жест), диалог не открывается: причина остаётся
 * строкой в футере палитры. Если переопределения записаны, строки
 * пересобираются на том же снимке (новое действующее сочетание, пометки
 * затенения), затенения считаются диспетчером против стека, в котором палитра
 * открыта (`keymap.shadowing` со снимком стека).
 *
 * **Память последней команды** (задача `fd7a27f7`, сценарий `db46d086`): при
 * повторном открытии с пустым запросом выделение встаёт на действие, исполненное
 * из палитры последним в этом сеансе клиента (если оно есть в списке), строка
 * подводится в видимую область. Запоминается только действительно исполненная
 * команда (`execute` вернул `true`); стрелки, `Escape` и `F2` выбор не меняют.
 * Память — модульная переменная, в настройки/localStorage/на сервер не пишется;
 * применяется ТОЛЬКО при первичном построении списка на открытии — перерисовки
 * открытой палитры выделение по ней не переставляют (требование `9086c92d`).
 *
 * **Границы.** Палитра не хранит переназначения и не пишет их: запись делает
 * общий слой редактора (`saveKeymapOverrides`). Своего диалога настройки внутри
 * палитры нет — только вызов публичного входа редактора. Палитра не показывает
 * справку по всем сочетаниям и не исполняет команды в обход контекстов и
 * модальности.
 */

import {
  clientPlatform,
  displayChords,
  loadClientPlatform,
  onChordLabelLayoutReady,
  type ClientPlatform,
} from './chord-label.js';
import { div, span } from './dom.js';
import { openDialogCount, raiseOpenDialog, showDialog } from './dialog.js';
import { getLang, t, type MessageKey } from './i18n.js';
import {
  GLOBAL_CONTEXT_ID,
  binding,
  defineKeyContext,
  effectiveChords,
  getKeymapOverrides,
  isEditableTarget,
  keyContextStack,
  normalizeChord,
  pushKeyContext,
  runAction,
  shadowing,
  undefineKeyContext,
  type KeymapOverrides,
  type KeyShadowing,
} from './keymap.js';
import {
  ACTION_PANELS,
  COMMENT_ACTION_SCOPE,
  EDITOR_ACTION_SCOPE,
  EDITOR_GRAPH_ZOOM_SCOPE,
  MARKDOWN_ZOOM_SCOPE,
  allActions,
  defineActions,
  getAction,
  isActionAvailable,
  isAreaActionScope,
  type ActionDef,
  type ActionPanel,
  type RegisteredAction,
} from './action-registry.js';
import { COMMENT_FIELD_ATTACHMENTS_ATTR, commentSourceForField } from '../editor/comment-source.js';
import type { PaletteSurface } from './palette-surface.js';
import { paletteSurfaceHost } from './palette-surface-host.js';
import { uiButton } from './ui/button.js';
import { emptyState } from './ui/empty-state.js';
import { fieldInput } from './ui/field.js';
import { bindSearchNav } from './ui/search-nav.js';
import { createListNav, type ListNavAdapter, type ListNavHandle } from './ui/list.js';
import { reconcileKeyed } from './ui/keyed-list.js';
import { mountSourceFrame, type SourceFrameHandle } from './ui/source-frame.js';
import {
  isShortcutEditable,
  openShortcutCapture,
} from './shortcut-editor.js';

/* ------------------------------------------------------------------ *
 * Действия самой палитры (контекст `command-palette`, задача b88c22dc).
 * ------------------------------------------------------------------ */

/**
 * Область (контекст диспетчера) локальных действий палитры. Пока палитра
 * открыта, контекст — верхний локальный слой; Esc и «Закрыть» остаются за
 * каркасом диалога (`dialog.close`), собственного действия у них нет.
 */
export const PALETTE_ACTION_SCOPE = 'command-palette';

/**
 * Записи реестра действий палитры. `F2` («Настроить сочетание», карточка
 * `b88c22dc`) открывает диалог записи сочетания текущей строки; умолчание `F2`
 * свободно в реестре и в пакете конвенций не занято.
 */
export const PALETTE_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'palette.configureShortcut',
    titleKey: 'action.palette.configureShortcut',
    scopeTitleKey: 'action.scope.commandPalette',
    scope: PALETTE_ACTION_SCOPE,
    defaultChords: Object.freeze(['F2']),
  }),
]);

/** Регистрирует записи палитры (идемпотентно). */
export function registerPaletteActions(): void {
  defineActions(PALETTE_ACTION_DEFS);
}

// Реестр обязан быть полон уже к первому открытию палитры (требование
// 9564a82a): модуль загружается вместе с `app.ts`, поэтому строка «Настроить
// сочетание» и её привязка есть с первого кадра.
registerPaletteActions();

/* ------------------------------------------------------------------ *
 * Модель: снимок состояния и чистые функции отбора/порядка.
 * ------------------------------------------------------------------ */

/** Ключ диалога для поднятия уже открытой палитры. */
const PALETTE_DIALOG_KEY = 'command-palette';

/** Префикс DOM-id списка; номер экземпляра — для `aria-controls`. */
const LIST_ID = 'command-palette-list';

/** Снимок состояния диспетчера на момент открытия палитры. */
export interface PaletteState {
  /** Стек контекстов сочетаний до открытия (модальный диалог его не меняет). */
  readonly stack: readonly string[];
  /** Фокус в поле ввода до открытия: класс `text` там недоступен (c00c0439). */
  readonly editableFocus: boolean;
  /** Затенение действия по id (`keymap.shadowing`), снятое до открытия. */
  readonly shadows: ReadonlyMap<string, KeyShadowing | null>;
  /** Переопределения сочетаний на момент снимка — пометка «изменено». */
  readonly overrides: KeymapOverrides;
  /**
   * Текущая поверхность палитры — владелец каретки навигационного ядра
   * (`lib/palette-surface.ts`): экранная панель рабочего стола или редактор
   * мысли; `null` — рабочий стол не открыт. Состав списка — глобальные команды
   * и команды ТОЛЬКО этой поверхности (ревизия 2026-12-03, карточка `b2425b36`).
   */
  readonly panel: PaletteSurface | null;
  /**
   * В редакторе мысли отрисовано видимое поле комментария (атрибут
   * `data-etn-comment-field`). Считается только на поверхности редактора:
   * смонтированное поле на чужой панели своими командами не делает (ошибка
   * `908ab828`, отмена правила 8572ef40).
   */
  readonly commentArea: boolean;
  /** Область комментария сейчас в режиме правки (`md-field--editing`). */
  readonly commentEditing: boolean;
  /**
   * У поля комментария в правке задан владелец вложений (атрибут
   * `data-etn-comment-attachments`, `editor/comment-source.ts`): «Вставить
   * картинку…» есть куда привязать, команда доступна (ошибка eb49417c).
   */
  readonly commentAttachments: boolean;
  /**
   * Команды вставки мыслей применимы к полю комментария (`CommentSource`
   * `canInsertThoughts`, `editor/comment-source.ts`): у комментария есть
   * владелец или список мыслей-родителей — то же условие, что у пунктов меню
   * (ошибка d90a5e64).
   */
  readonly commentThoughtInsert: boolean;
  /**
   * У типа мысли-владельца есть непустой шаблон комментария (`CommentSource`
   * `hasInsertTemplate`): «Вставить текст шаблона из типа мысли» доступна
   * (ошибка d90a5e64).
   */
  readonly commentTemplate: boolean;
  /**
   * На поверхности редактора показан редактор МЫСЛИ (панель с шапкой и
   * владельцем `data-editor-owner="thought"`): команды `editor.*` осмысленны.
   * Видимость редактора на чужой панели (плекс/карта, списки, поиск) команд не
   * даёт — панель берётся из навигационного ядра, а не из DOM (ошибка
   * 908ab828).
   */
  readonly editor: boolean;
  /**
   * На поверхности есть видимое markdown-поле с кареткой: масштаб текста
   * (`markdownZoom.*`) меняет его с клавиатуры, поэтому команды видны, пока
   * поле активно (требование 8866647b).
   */
  readonly markdownArea: boolean;
}

/**
 * Затенения всех действий против стека: живой стек при открытии и снимок
 * (`PaletteState.stack`) при пересчёте после записи сочетания. Собственные слои
 * палитры в снимок не входят — пометки совпадают с состоянием «до палитры».
 */
function captureShadows(stack: readonly string[]): ReadonlyMap<string, KeyShadowing | null> {
  const shadows = new Map<string, KeyShadowing | null>();
  for (const action of allActions()) shadows.set(action.id, shadowing(action.id, stack));
  return shadows;
}

/** Активный узел документа — фокус ДО открытия палитры. */
function activeNode(): Element | null {
  return (
    (globalThis as { document?: { activeElement?: Element | null } }).document?.activeElement ??
    null
  );
}

/**
 * Область комментария на поверхности редактора и её режим. Признак области —
 * атрибут `data-etn-comment-field` (`editor/comment-source.ts`); режим правки —
 * класс `md-field--editing` на самом поле (`editor/markdown-field.ts`).
 * Скрытое поле (редактор свёрнут/скрыт, вкладка без комментария) областью не
 * считается. Поверхность проверяет вызывающий: на чужой панели смонтированное
 * поле команд не даёт (ошибка 908ab828).
 */
function detectCommentSurface(): {
  area: boolean;
  editing: boolean;
  attachments: boolean;
  thoughtInsert: boolean;
  template: boolean;
} {
  const empty = {
    area: false,
    editing: false,
    attachments: false,
    thoughtInsert: false,
    template: false,
  };
  const doc = (
    globalThis as {
      document?: { querySelectorAll?: (selector: string) => ArrayLike<Element> };
    }
  ).document;
  const nodes = doc?.querySelectorAll?.('[data-etn-comment-field]');
  if (nodes === undefined) return empty;
  for (let index = 0; index < nodes.length; index += 1) {
    const field = nodes[index] as HTMLElement | undefined;
    if (field === undefined) continue;
    const hidden = field.closest?.('.hidden, [hidden]');
    if (hidden !== null && hidden !== undefined) continue;
    // Источник поля — единственный владелец условий команд (ошибка d90a5e64):
    // доступность вставки мыслей и шаблона палитра НЕ выводит из своей копии
    // предикатов, а спрашивает поле (`CommentSource`).
    const source = commentSourceForField(field);
    return {
      area: true,
      editing: field.classList?.contains('md-field--editing') === true,
      // Владелец вложений — маркер того же поля (`registerCommentField`): без
      // него «Вставить картинку…» из палитры некуда привязывать (eb49417c).
      attachments: field.getAttribute?.(COMMENT_FIELD_ATTACHMENTS_ATTR) !== null,
      thoughtInsert: source?.canInsertThoughts?.() === true,
      template: source?.hasInsertTemplate?.() === true,
    };
  }
  return empty;
}

/**
 * Показан ли на поверхности редактор МЫСЛИ. Проверяется по DOM, как область
 * комментария: реестр о раскладке экранов не знает, а панель редактора может
 * показывать и связь, и публикацию. Признак владельца ставит сама панель
 * (`updateTitleEl`); скрытый редактор поверхностью не считается.
 */
function detectThoughtEditor(): boolean {
  const doc = (
    globalThis as { document?: { querySelectorAll?: (selector: string) => ArrayLike<Element> } }
  ).document;
  const hidden = (node: Element): boolean =>
    node.closest?.('.hidden, [hidden]') !== null &&
    node.closest?.('.hidden, [hidden]') !== undefined;
  const hosts = doc?.querySelectorAll?.('.editor');
  if (hosts === undefined) return false;
  for (let index = 0; index < hosts.length; index += 1) {
    const host = hosts[index] as HTMLElement | undefined;
    if (host === undefined || hidden(host)) continue;
    if (host.querySelector?.('.editor-header-row') === null) continue;
    if (host.dataset['editorOwner'] !== 'thought') continue;
    return true;
  }
  return false;
}

/**
 * Видимое markdown-поле с кареткой: масштаб текста действует на поле, в котором
 * стоит фокус (требование 8866647b). Видимое, но неактивное поле команду не
 * даёт — команда из палитры изменила бы чужой текст.
 */
function detectMarkdownArea(): boolean {
  const doc = (
    globalThis as { document?: { querySelectorAll?: (selector: string) => ArrayLike<Element> } }
  ).document;
  const fields = doc?.querySelectorAll?.('.md-field');
  if (fields === undefined) return false;
  const active = activeNode();
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] as HTMLElement | undefined;
    if (field === undefined) continue;
    const hidden = field.closest?.('.hidden, [hidden]');
    if (hidden !== null && hidden !== undefined) continue;
    if (field !== active && field.contains?.(active) !== true) continue;
    return true;
  }
  return false;
}

/**
 * Снять состояние диспетчера ДО показа диалога. Поверхность приходит из
 * навигационного ядра (`lib/palette-surface.ts`) — состав не выводится из DOM:
 * иначе смонтированный, но чужой редактор снова попал бы в палитру.
 */
export function capturePaletteState(panel: PaletteSurface | null): PaletteState {
  const stack = [...keyContextStack()];
  const onEditor = panel === 'editor';
  const comment = onEditor
    ? detectCommentSurface()
    : { area: false, editing: false, attachments: false, thoughtInsert: false, template: false };
  return {
    stack,
    editableFocus: isEditableTarget(document.activeElement),
    shadows: captureShadows(stack),
    overrides: getKeymapOverrides(),
    panel,
    commentArea: comment.area,
    commentEditing: comment.editing,
    commentAttachments: comment.attachments,
    commentThoughtInsert: comment.thoughtInsert,
    commentTemplate: comment.template,
    editor: onEditor && detectThoughtEditor(),
    markdownArea: detectMarkdownArea(),
  };
}

/** Равны ли карты переопределений (порядок ключей не важен). */
function sameOverrides(a: KeymapOverrides, b: KeymapOverrides): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/** Строка палитры: данные реестра, пометки и поисковый слепок. */
export interface PaletteEntry {
  readonly id: string;
  readonly title: string;
  /** Подпись действующего сочетания; `''` — сочетание не показано (жест). */
  readonly chord: string;
  /** Текстовые пометки состояния (недоступность контекста, затенение). */
  readonly notes: readonly string[];
  /**
   * Сочетание заменено пользователем (ошибка 34a3bcc7): признак — тот же
   * `data-custom`, что у строки редактора сочетаний; сочетание выводится
   * жирным, текстовой пометки «изменено» нет (решение заказчика 2026-12-05).
   */
  readonly custom: boolean;
  /** Доступно ли действие в текущем контексте. */
  readonly available: boolean;
  /** Нормализованные формы сочетаний — вторая ось поиска. */
  readonly chordForms: readonly string[];
}

/** Имя контекста для пометки: локализованный ключ записи реестра. */
function contextTitle(titleKey: string): string {
  return t(titleKey as MessageKey);
}

/** Доступность действия в снятом состоянии — те же правила, что у диспетчера. */
function availabilityOf(
  action: RegisteredAction,
  state: PaletteState,
): { available: boolean; note: string | null } {
  if (!isActionAvailable(action)) {
    // Положительная подсказка записи (ревизия элемента 659a4261, п. 1):
    // «Доступно при выбранной мысли» вместо программистского «недоступно в
    // контексте». Без своего ключа причина не формулируется — строка без пометки.
    return {
      available: false,
      note:
        action.unavailableHintKey === undefined ? null : t(action.unavailableHintKey as MessageKey),
    };
  }
  if (action.scope === GLOBAL_CONTEXT_ID) {
    // Класс `text` в поле ввода отдаётся нативной операции (требование c00c0439):
    // показывать такое действие доступным значило бы обещать исполнение, которого
    // `runAction` не сделает.
    const blockedInField = action.class === 'text' && state.editableFocus;
    return { available: !blockedInField, note: null };
  }
  // Команды области комментария (ошибка a0086529): на поверхности с областью
  // они видны, но исполняются только в правке; вне правки — недоступны с
  // позитивной подписью про редактирование. Исключение — вход в правку:
  // `comment.edit` доступен и в просмотре, это его штатное действие (F2/кнопка,
  // требование 2d32fa15, задача 155b521c).
  if (action.scope === COMMENT_ACTION_SCOPE) {
    if (state.commentEditing) {
      // «Вставить картинку…» есть только у поля с владельцем вложений (ошибка
      // eb49417c): в остальных полях правки команда видна, но недоступна — с
      // положительной подписью, а не молчаливым отказом. Остальные команды
      // области в правке доступны.
      if (action.id === 'comment.insertImage' && !state.commentAttachments) {
        return {
          available: false,
          note: t('commandPalette.insertImageAttachmentsOnly'),
        };
      }
      // Вставка мыслей (ошибка d90a5e64): условия те же, что у пунктов меню —
      // их наличие проверяет поле (`CommentSource.canInsertThoughts`). Своей
      // копии предиката у палитры нет.
      if (
        (action.id === 'comment.insertThoughtLink' ||
          action.id === 'comment.insertThoughtTransclusion') &&
        !state.commentThoughtInsert
      ) {
        return { available: false, note: t('commandPalette.thoughtInsertOwnerOnly') };
      }
      // Шаблон типа мысли (ошибка d90a5e64): без непустого шаблона пункта меню
      // нет, поэтому и в палитре команда недоступна с положительной подписью.
      if (action.id === 'comment.insertTemplate' && !state.commentTemplate) {
        return { available: false, note: t('commandPalette.insertTemplateTypeOnly') };
      }
      return { available: true, note: null };
    }
    if (action.id === 'comment.edit') return { available: true, note: null };
    return { available: false, note: t('commandPalette.commentEditOnly') };
  }
  if (!state.stack.includes(action.scope)) {
    return {
      available: false,
      note: t('commandPalette.availableOnly', [contextTitle(action.scopeTitleKey)]),
    };
  }
  return { available: true, note: null };
}

/** Поверхность — экранная панель рабочего стола (а не редактор мысли). */
function isScreenPanel(surface: PaletteSurface | null): surface is ActionPanel {
  return surface !== null && (ACTION_PANELS as readonly string[]).includes(surface);
}

/**
 * Показывается ли действие в палитре текущей поверхности (ревизия 2026-12-03,
 * карточка `b2425b36`): глобальные — всегда, кроме ограничения по экранам
 * (`paletteScreens`); `palette: false` — никогда (команды-механизмы); команды
 * поверхности — только на своей поверхности; команды чужих поверхностей скрыты
 * полностью, даже если их DOM смонтирован. Команды внутренних областей экрана
 * (заголовок мысли, синонимы, строка задачи, публикация) видны только при
 * активном контексте области — каретке в ней (решение заказчика 2026-12-05,
 * ошибка `a2163636`). Клавиатурные механизмы (без `panels`) не показываются.
 */
function isPaletteActionVisible(action: RegisteredAction, state: PaletteState): boolean {
  if (action.palette === false) return false;
  // Команда перехода к панели, существующей не на всех экранах (ошибка
  // a2163636): на остальных экранах её в списке нет — панели там нет.
  if (action.paletteScreens !== undefined) {
    return isScreenPanel(state.panel) && action.paletteScreens.includes(state.panel);
  }
  if (action.scope === GLOBAL_CONTEXT_ID) return true;
  // Область комментария — часть редактора мысли, а не экранная панель: она
  // есть только там, где отрисовано поле, и только при каретке в редакторе.
  if (action.scope === COMMENT_ACTION_SCOPE) {
    return state.panel === 'editor' && state.commentArea;
  }
  // Команды редактора и зума его контейнеров — только поверхность редактора.
  if (action.scope === EDITOR_ACTION_SCOPE || action.scope === EDITOR_GRAPH_ZOOM_SCOPE) {
    return state.panel === 'editor' && state.editor;
  }
  if (action.scope === MARKDOWN_ZOOM_SCOPE) return state.markdownArea;
  // Внутренняя область экрана: команда видна, только когда каретка в ней —
  // активный контекст области лежит в стеке (ошибка a2163636). Прежняя строка
  // «доступно только в области …» для этих команд больше не показывается.
  if (isAreaActionScope(action.scope)) return state.stack.includes(action.scope);
  return isScreenPanel(state.panel) && action.panels?.includes(state.panel) === true;
}

/** Снимок доступности действия: вердикт и причина недоступности для строки. */
export interface PaletteAvailability {
  readonly available: boolean;
  readonly note: string | null;
}

/**
 * Доступность всех действий ДО показа палитры (ошибка e1336b58). Палитра сама
 * модальна: пока диалог открыт, `enabled()` глобальных команд отвечает про
 * «сейчас» — например `canvasZoomAvailable` видит `hasOpenDialog()`. Строка же
 * палитры обязана отвечать про мир после закрытия: `activate` закрывает диалог
 * ДО `execute`. Поэтому поздние пересборки (раскладка, язык, платформа,
 * сочетания) берут этот снимок, а не пересчитывают `enabled()` поверх
 * собственного модального окна.
 */
export function capturePaletteAvailability(
  state: PaletteState,
): ReadonlyMap<string, PaletteAvailability> {
  const snapshot = new Map<string, PaletteAvailability>();
  for (const action of allActions()) snapshot.set(action.id, availabilityOf(action, state));
  return snapshot;
}

/** Поисковые формы сочетания: канонические варианты клавиши, нижним регистром. */
function chordFormsOf(chords: readonly string[]): readonly string[] {
  const forms = new Set<string>();
  for (const chord of chords) {
    forms.add(chord.toLowerCase());
    const normalized = normalizeChord(chord);
    if (normalized !== null) forms.add(normalized.toLowerCase());
  }
  return [...forms];
}

/**
 * Модель палитры: глобальные действия и команды текущей экранной панели с
 * пометками состояния (требование `308a6fc2`, ревизия элемента `659a4261` п. 2).
 * Функция чистая относительно реестра и снимка — вход юнит-теста ранжирования
 * и пометок. Готовый снимок доступности ({@link capturePaletteAvailability})
 * передают поздние пересборки: он снят до показа диалога и не видит его
 * модальности (ошибка e1336b58).
 */
export function buildPaletteEntries(
  platform: ClientPlatform,
  state: PaletteState,
  availability?: ReadonlyMap<string, PaletteAvailability>,
): readonly PaletteEntry[] {
  const entries: PaletteEntry[] = [];
  for (const action of allActions()) {
    // Действия самой палитры (F2 «Настроить сочетание») — команды её слоя, а не
    // действия, исполняемые из списка: о сочетании говорит подсказка футера.
    if (action.scope === PALETTE_ACTION_SCOPE) continue;
    if (!isPaletteActionVisible(action, state)) continue;
    const { available, note } = availability?.get(action.id) ?? availabilityOf(action, state);
    const chords = action.gesture === true ? [] : effectiveChords(action.id);
    const labels =
      action.gesture === true ? [] : displayChords(chords, platform, action.defaultChords);
    const shadow = state.shadows.get(action.id) ?? null;
    const notes: string[] = [];
    if (note !== null) notes.push(note);
    if (shadow !== null) {
      const byKey = getAction(shadow.byActionId)?.scopeTitleKey;
      const byTitle = getAction(shadow.byActionId)?.titleKey;
      notes.push(
        t('shortcutEditor.shadow.shadowedBy', [
          byKey === undefined ? shadow.byContextId : contextTitle(byKey),
          byTitle === undefined ? shadow.byActionId : t(byTitle as MessageKey),
        ]),
      );
    }
    entries.push({
      id: action.id,
      title: t(action.titleKey as MessageKey),
      chord: action.gesture === true ? '' : (labels[0] ?? t('shortcutEditor.chord.none')),
      notes,
      // Пользовательское сочетание различается начертанием, а не надписью
      // «изменено» (решение заказчика 2026-12-05, ошибка 34a3bcc7).
      custom: Object.prototype.hasOwnProperty.call(state.overrides, action.id),
      available,
      chordForms: action.gesture === true ? Object.freeze([]) : Object.freeze(chordFormsOf(chords)),
    });
  }
  return entries;
}

/** Слова запроса: несколько слов — все обязаны найтись (AND). */
export function paletteQueryWords(query: string): readonly string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
}

/**
 * Совпадение слова запроса с видом сочетания записи (требование `d9edc06e`):
 * нормализованная форма (`шифт+f` = `shift+f`, ADR `1711a783`) сравнивается
 * подстрокой; если слово состоит из нескольких частей (`ctrl+f`), каждая часть
 * обязана найтись в форме сочетания — поэтому «ctrl+f» находит и `Ctrl+F`, и
 * `Ctrl+Shift+F`, а порядок частей не важен.
 */
function wordMatchesChord(entry: PaletteEntry, word: string): boolean {
  const canonical = normalizeChord(word)?.toLowerCase() ?? word;
  const needles = canonical === word ? [word] : [word, canonical];
  if (entry.chordForms.some((form) => needles.some((needle) => form.includes(needle)))) {
    return true;
  }
  const parts = canonical.split('+').filter((part) => part !== '');
  if (parts.length < 2) return false;
  return entry.chordForms.some((form) => parts.every((part) => form.includes(part)));
}

/** Совпадение слова запроса с названием или видом сочетания записи. */
function wordMatches(entry: PaletteEntry, word: string): boolean {
  if (entry.title.toLowerCase().includes(word)) return true;
  // Сочетание ищется по нормализованной форме: «шифт+f» и «shift+f» — одно
  // нажатие (ADR 1711a783). Нераспознанная строка остаётся поиском по названию.
  return wordMatchesChord(entry, word);
}

/**
 * Точное совпадение слова запроса с сочетанием записи (ошибка `4e0ba723`):
 * нормализованные формы сравниваются на равенство, а не подстрокой. Полное
 * `Ctrl+Alt+Shift+T` не должно проигрывать частичному совпадению вроде
 * `Ctrl+Alt+Shift+K` (часть `t` находится в `ctrl`). Отбор по-прежнему
 * подстрочный — точность решает только порядок.
 */
function wordMatchesChordExactly(entry: PaletteEntry, word: string): boolean {
  const canonical = normalizeChord(word)?.toLowerCase() ?? word;
  return entry.chordForms.some(
    (form) => (normalizeChord(form)?.toLowerCase() ?? form) === canonical,
  );
}

/**
 * Порядок результатов: доступные первыми, внутри — точное совпадение сочетания
 * выше частичного, затем совпадение с начала названия и название на языке
 * интерфейса. При равенстве сохраняется текущий порядок (стабильная сортировка).
 */
function orderOf(
  a: PaletteEntry,
  b: PaletteEntry,
  words: readonly string[],
  exactChord: ReadonlySet<PaletteEntry>,
): number {
  if (a.available !== b.available) return a.available ? -1 : 1;
  const exactA = exactChord.has(a);
  const exactB = exactChord.has(b);
  if (exactA !== exactB) return exactA ? -1 : 1;
  const needle = words[0] ?? '';
  const startsA = needle !== '' && a.title.toLowerCase().startsWith(needle);
  const startsB = needle !== '' && b.title.toLowerCase().startsWith(needle);
  if (startsA !== startsB) return startsA ? -1 : 1;
  return a.title.localeCompare(b.title, getLang());
}

/**
 * Отбор и порядок строк: пустой запрос — полный список по доступности,
 * иначе — только совпадения (требования `308a6fc2`, `d9edc06e`).
 */
export function filterPaletteEntries(
  entries: readonly PaletteEntry[],
  query: string,
): readonly PaletteEntry[] {
  const words = paletteQueryWords(query);
  const matched =
    words.length === 0
      ? [...entries]
      : entries.filter((entry) => words.every((word) => wordMatches(entry, word)));
  const exactChord = new Set<PaletteEntry>();
  if (words.length > 0) {
    for (const entry of matched) {
      if (words.some((word) => wordMatchesChordExactly(entry, word))) exactChord.add(entry);
    }
  }
  return matched.sort((a, b) => orderOf(a, b, words, exactChord));
}

/* ------------------------------------------------------------------ *
 * Показ: диалог, список, клавиатура.
 * ------------------------------------------------------------------ */

/** Что делает палитра с выбранным действием. */
export interface CommandPaletteOptions {
  /**
   * Исполнение действия по id. По умолчанию — `runAction` диспетчера: тем же
   * путём, что и с клавиатуры (критерий приёмки, задача `968b24e4`).
   */
  readonly execute?: (actionId: string) => boolean;
  /**
   * Открытие диалога записи сочетания на действии (F2). По умолчанию —
   * публичный вход редактора `openShortcutCapture({ actionId })`: диалог
   * записи поверх палитры, применение сохраняет сочетание сразу (ошибка
   * `edfbd8c4`); подменяется тестами и встраиванием, как {@link execute}.
   */
  readonly configure?: (actionId: string) => void;
  /** Платформа для подписи сочетаний (тесты и встраивание). */
  readonly platform?: ClientPlatform;
  /**
   * Текущая поверхность палитры: её команды и глобальные (ревизия 2026-12-03,
   * карточка `b2425b36`). Значение готовит вызывающий из навигационного ядра
   * (`lib/palette-surface.ts`); по умолчанию поверхности нет — только
   * глобальные команды.
   */
  readonly panel?: PaletteSurface | null;
}

/** Управление открытой палитрой: поднятие и закрытие из повторного входа. */
interface PaletteHandle {
  focus(): void;
  close(): void;
}

/** Открытая палитра (одна на клиент — диалог модальный). */
let activePalette: PaletteHandle | null = null;

/**
 * id действия, исполненного из палитры последним в этом СЕАНСЕ клиента
 * (задача `fd7a27f7`, сценарий `db46d086`): при следующем открытии выделение
 * встаёт на него. Состояние живёт только в памяти модуля — не в настройках,
 * не в localStorage и не на сервере (сторож `guard-command-palette-memory`);
 * после перезапуска клиента пусто.
 */
let lastExecutedActionId: string | null = null;

/** Тестовый слой: сброс памяти между тестами (модуль импортируется один раз). */
export const commandPaletteInternals = {
  reset(): void {
    lastExecutedActionId = null;
  },
};

/** Номер экземпляра: DOM-id списка уникален между открытиями. */
let paletteSeq = 0;

/**
 * Открыть палитру команд (идемпотентно: повторный вызов поднимает открытую —
 * требование `27dbcb55` того же класса, что у редактора сочетаний).
 */
export function openCommandPalette(options: CommandPaletteOptions = {}): () => void {
  if (raiseOpenDialog(PALETTE_DIALOG_KEY)) {
    activePalette?.focus();
    return () => {
      activePalette?.close();
    };
  }
  paletteSeq += 1;
  const seq = paletteSeq;
  const listId = `${LIST_ID}-${seq}`;
  // Снимок состояния — ДО показа диалога: фокус ещё на прежнем элементе, стек
  // контекстов ещё прежний (модальный диалог переводит фокус в поле поиска).
  let state = capturePaletteState(options.panel ?? null);
  // Рамка области-источника (задача b6f37215): контейнер берётся из снимка
  // поверхности ДО показа диалога — после показа фокус на миг уходит в нижний
  // слой и активная панель навигационного ядра меняется (грабля 9870d16f).
  // Снятие — по запомненному здесь элементу в `onClose`, а не по повторному
  // вычислению поверхности: клик внутри диалога обнуляет активную панель.
  const sourceHost = paletteSurfaceHost(state.panel);
  const sourceFrame: SourceFrameHandle | null =
    sourceHost === null ? null : mountSourceFrame(sourceHost);
  // Доступность — тот же снимок «палитра закрыта» (ошибка e1336b58): поздние
  // пересборки идут при открытом диалоге и не должны гасить команды, которые
  // исполнятся уже после его закрытия.
  const availability = capturePaletteAvailability(state);
  const execute = options.execute ?? runAction;
  const configure =
    options.configure ?? ((actionId: string) => void openShortcutCapture({ actionId }));
  let platform: ClientPlatform = options.platform ?? clientPlatform();
  let entries = buildPaletteEntries(platform, state, availability);
  let query = '';
  let visible: readonly PaletteEntry[] = [];
  let closed = false;
  /**
   * Первое построение списка на открытии: только оно применяет память последней
   * выполненной команды (задача fd7a27f7). Перерисовки (ввод запроса, ответы
   * Keyboard API, закрытие диалога записи) выделение по памяти не переставляют —
   * требование `9086c92d`.
   */
  let initialRender = true;
  /** Диалог записи сочетания открыт поверх палитры (F2): повторный F2 не действует. */
  let capturing = false;

  const searchInput = fieldInput({
    placeholder: t('commandPalette.search'),
    ariaLabel: t('commandPalette.search'),
    extraClass: 'command-palette-search',
    onInput: (value) => {
      query = value;
      // Смена запроса меняет порядок строк: текущей становится лучшая строка
      // нового порядка (первая), а не прежняя, случайно оставшаяся в выборке
      // (ошибка 4e0ba723). Перерисовки без смены запроса (F2, раскладка)
      // по-прежнему сохраняют текущую строку.
      render(true);
    },
  });
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', listId);
  searchInput.spellcheck = false;

  const searchRow = div('form-row');
  searchRow.append(searchInput);

  const scroll = div('admin-table-wrap');
  const list = div();
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('commandPalette.list'));
  const emptyHost = div();
  emptyHost.classList.add('hidden');
  scroll.append(list, emptyHost);

  const body = div('list-dialog-body');
  body.append(searchRow, scroll);

  // Футер: подсказки клавиш слева, «Закрыть» справа. Тексты — словарные,
  // подсказка заменяется причиной отказа при Enter на недоступной строке.
  // Сочетание «Настроить» берётся действующее: F2 — действие реестра и может
  // быть переназначено (карточка b88c22dc).
  const footer = div('dialog-footer dialog-footer-with-error');
  const hint = span('', 'muted');
  hint.dataset['footerHint'] = '';
  const handle: PaletteHandle = { focus: () => searchInput.focus(), close: () => undefined };
  const closeButton = uiButton({
    label: t('commandPalette.close'),
    role: 'secondary',
    onClick: () => handle.close(),
  });
  footer.append(hint, closeButton);

  /** Подпись действующего сочетания «Настроить сочетание» для подсказки. */
  const configureChordLabel = (): string => {
    const action = getAction('palette.configureShortcut');
    const shown = displayChords(
      effectiveChords('palette.configureShortcut'),
      platform,
      action?.defaultChords ?? [],
    );
    return shown[0] ?? t('shortcutEditor.chord.none');
  };

  /** Показывать подсказку футера по умолчанию (после отказа — снова она). */
  const resetHint = (): void => {
    hint.textContent = t('commandPalette.footerHint', [configureChordLabel()]);
  };

  const rowNodeId = (entry: PaletteEntry): string => `command-palette-row-${seq}-${entry.id}`;

  const rowOf = (entry: PaletteEntry): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="action:${entry.id}"]`);

  /** Строка списка: название, действующее сочетание, пометки состояния. */
  const renderRow = (entry: PaletteEntry): HTMLElement => {
    const node = div('command-palette-row');
    node.dataset['available'] = entry.available ? 'true' : 'false';
    node.dataset['custom'] = entry.custom ? 'true' : 'false';
    node.id = rowNodeId(entry);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    const main = div('command-palette-main');
    const title = span(entry.title, 'command-palette-title');
    title.dataset['title'] = '';
    title.title = entry.title;
    const chord = span(entry.chord, 'command-palette-chord');
    chord.dataset['chords'] = '';
    chord.classList.toggle('muted', entry.chord === t('shortcutEditor.chord.none'));
    main.append(title, chord);

    const notes = div('command-palette-notes');
    notes.dataset['notes'] = '';
    for (const note of entry.notes) {
      notes.append(span(note, 'command-palette-note'));
    }
    notes.hidden = entry.notes.length === 0;

    node.append(main, notes);
    return node;
  };

  const updateRow = (node: HTMLElement, entry: PaletteEntry): void => {
    node.dataset['available'] = entry.available ? 'true' : 'false';
    node.dataset['custom'] = entry.custom ? 'true' : 'false';
    node.id = rowNodeId(entry);
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) {
      title.textContent = entry.title;
      title.title = entry.title;
    }
    const chord = node.querySelector<HTMLElement>('[data-chords]');
    if (chord !== null) {
      chord.textContent = entry.chord;
      chord.classList.toggle('muted', entry.chord === t('shortcutEditor.chord.none'));
    }
    const notes = node.querySelector<HTMLElement>('[data-notes]');
    if (notes !== null) {
      notes.replaceChildren(...entry.notes.map((note) => span(note, 'command-palette-note')));
      notes.hidden = entry.notes.length === 0;
    }
    node.setAttribute('aria-selected', 'false');
  };

  const adapter: ListNavAdapter<PaletteEntry> = {
    entries: () => visible,
    tokenOf: (entry) => entry.id,
    elementOf: (entry) => rowOf(entry),
    applyHighlight: (entry) => {
      for (const node of list.querySelectorAll<HTMLElement>('.command-palette-row')) {
        const isCurrent = entry !== null && node.getAttribute('data-key') === `action:${entry.id}`;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        node.classList.toggle('is-current', isCurrent);
      }
      if (entry === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', rowNodeId(entry));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, текущая строка
    // объявлена `aria-activedescendant` (элемент 659a4261, «Доступность»).
    focus: () => searchInput.focus(),
    onActivate: (entry) => activate(entry),
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      const id = node?.getAttribute('data-key') ?? '';
      if (!id.startsWith('action:')) return;
      const entry = visible.find((item) => item.id === id.slice('action:'.length));
      if (entry === undefined) return;
      nav.setCurrent(entry);
      searchInput.focus();
    },
    onNavKey: () => {
      // Навигационная клавиша обработана — маршрут набора запроса продолжается
      // в поиске, как в диалогах-списках (стандарт b6b2821d). Подсказку футера
      // здесь НЕ сбрасываем: отказ «недоступно в контексте» ставится активацией,
      // а `onNavKey` вызывается уже после неё.
      searchInput.focus();
    },
  };

  const nav: ListNavHandle<PaletteEntry> = createListNav<PaletteEntry>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  /**
   * Двойной клик по строке исполняет команду — как Enter (ошибка 8c7d5990).
   * Одиночный клик только ставит текущую строку, поэтому двойной её не
   * дублирует: второй клик приходит в ту же строку, а активация — одна.
   */
  const onListDoubleClick = (event: Event): void => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const node = target?.closest?.('[data-key]') ?? null;
    const id = node?.getAttribute('data-key') ?? '';
    if (!id.startsWith('action:')) return;
    const entry = visible.find((item) => item.id === id.slice('action:'.length));
    if (entry === undefined) return;
    event.preventDefault();
    nav.setCurrent(entry);
    activate(entry);
  };
  list.addEventListener('dblclick', onListDoubleClick as EventListener);

  /**
   * Выполнить текущее действие: палитра закрывается ДО исполнения (элемент
   * `659a4261`), чтобы модальность была снята и стек контекстов восстановлен.
   * Недоступная строка не исполняется и не закрывает палитру — причина в футере.
   */
  function activate(entry: PaletteEntry): void {
    if (closed) return;
    if (!entry.available) {
      hint.textContent = t('commandPalette.enterUnavailable');
      return;
    }
    handle.close();
    // Память выделения (задача fd7a27f7): «выбранная последней» — только
    // действительно исполненная команда. Отказ `runAction` (действие
    // недоступно диспетчеру или не исполнилось) выбор не меняет.
    if (execute(entry.id)) lastExecutedActionId = entry.id;
  }

  /**
   * F2 — «Настроить сочетание» (карточка `b88c22dc`): диалог записи сочетания
   * открывается поверх палитры на текущей строке, даже если действие в этом
   * контексте недоступно (требование `c2dde822`). Если сочетание команды
   * переназначить нельзя (ошибка `edfbd8c4`, `isShortcutEditable`), диалог не
   * открывается: причина — в футере, как у отказа Enter на недоступной строке.
   * Палитра остаётся смонтированной; повторный F2, пока диалог записи открыт,
   * ничего не делает.
   */
  function configureCurrentShortcut(): boolean {
    if (closed || capturing) return false;
    const current = nav.current();
    if (current === null) return false;
    if (!isShortcutEditable(current.id)) {
      hint.textContent = t('commandPalette.shortcutNotEditable');
      return false;
    }
    capturing = true;
    configure(current.id);
    return true;
  }

  /**
   * Возврат из диалога записи: если переопределения записаны, строки
   * пересобираются на том же снимке состояния — запрос, текущая строка и
   * прокрутка не сбрасываются (требование `9086c92d`). Затенения
   * пересчитываются диспетчером против стека, в котором палитра открыта:
   * собственные слои палитры в расчёт не входят, поэтому пометки совпадают с
   * состоянием «после закрытия палитры».
   *
   * Пока в стеке диалогов есть вложенный слой, фокус в поле палитры — не возврат
   * из диалога записи: `focus-trap` при открытии на миг отдаёт фокус нижнему
   * диалогу. Диалог закрыт, когда в стеке остался только сам диалог палитры.
   */
  function refreshAfterCapture(): void {
    if (!capturing || openDialogCount() > 1) return;
    capturing = false;
    const next = getKeymapOverrides();
    if (sameOverrides(next, state.overrides)) return;
    state = {
      stack: state.stack,
      editableFocus: state.editableFocus,
      shadows: captureShadows(state.stack),
      overrides: next,
      panel: state.panel,
      commentArea: state.commentArea,
      commentEditing: state.commentEditing,
      commentAttachments: state.commentAttachments,
      commentThoughtInsert: state.commentThoughtInsert,
      commentTemplate: state.commentTemplate,
      editor: state.editor,
      markdownArea: state.markdownArea,
    };
    entries = buildPaletteEntries(platform, state, availability);
    render();
  }

  // Фокус возвращает каркас диалога после закрытия диалога записи: это же
  // событие — точка пересчёта строк по факту записи (фокус снова в поле поиска).
  const onSearchFocus = (): void => refreshAfterCapture();
  searchInput.addEventListener('focus', onSearchFocus);

  function render(resetSelection = false): void {
    visible = filterPaletteEntries(entries, query);
    const before = resetSelection ? null : nav.current();
    reconcileKeyed<PaletteEntry>(list, visible, {
      key: (entry) => `action:${entry.id}`,
      build: (entry) => renderRow(entry),
      update: (node, entry) => updateRow(node, entry),
    });

    searchInput.setAttribute('aria-expanded', visible.length > 0 ? 'true' : 'false');
    if (visible.length === 0) {
      // Заглушка в ПРЕЖНЕЙ области списка: область не схлопывается
      // (требование 13464c39).
      emptyHost.classList.remove('hidden');
      emptyHost.replaceChildren(
        emptyState({
          title: t('commandPalette.emptyTitle'),
          hint: t('commandPalette.emptyHint'),
        }),
      );
    } else {
      emptyHost.classList.add('hidden');
      emptyHost.replaceChildren();
    }

    nav.refresh();
    if (visible.length > 0 && (resetSelection || nav.current() === null)) {
      // Первичное построение на открытии (задача fd7a27f7): если последняя
      // ДЕЙСТВИТЕЛЬНО исполненная команда сеанса есть в списке — выделяем её
      // (даже недоступной: Enter покажет причину) и подводим строку в видимую
      // область. Нет в списке — первая строка. Перерисовки открытой палитры
      // память не применяют (требование 9086c92d).
      const remembered =
        initialRender && query === ''
          ? visible.find((item) => item.id === lastExecutedActionId)
          : undefined;
      const kept = before === null ? undefined : visible.find((entry) => entry.id === before.id);
      nav.setCurrent(
        remembered ?? kept ?? visible[0] ?? null,
        remembered === undefined ? undefined : { reveal: true },
      );
    }
    initialRender = false;
    resetHint();
  }

  const unbindSearchNav = bindSearchNav(searchInput, {
    handleKey: (key, modifiers) => nav.handleKey(key, modifiers),
  });

  // Поздний ответ Keyboard API: подписи уже показанных строк уточняются на
  // месте (задача ddaec9b0). Модель пересобирается на том же снимке состояния,
  // запрос и текущая строка остаются.
  const unbindLayoutReady = onChordLabelLayoutReady(() => {
    if (closed) return;
    entries = buildPaletteEntries(platform, state, availability);
    render();
  });

  // Локальный контекст палитры (F2). Объявляется ДО `showDialog`: контекст
  // диалога ложится выше (LIFO), поэтому Escape остаётся за каркасом, а F2
  // достаётся палитре. Контекст уникален для экземпляра — замыкания у каждого
  // свои; снимается и объявление, а не только стек (замечание верификатора к
  // 103d39f5: иначе объявление живёт до конца сессии).
  const contextId = `command-palette-${seq}`;
  defineKeyContext({
    id: contextId,
    bindings: [binding('palette.configureShortcut', () => configureCurrentShortcut())],
  });
  const releaseKeys = pushKeyContext(contextId);

  const closeSelf = showDialog({
    title: () => t('commandPalette.title'),
    size: 'l',
    fixedHeight: true,
    // Повторный Ctrl+F1 поднимает открытую палитру, второй экземпляр не создаётся.
    dedupeKey: PALETTE_DIALOG_KEY,
    body,
    customFooter: footer,
    // Рамка области-источника живёт в подложке палитры — поверх затемнения и
    // под окном диалога (задача b6f37215). Повторный вход по `dedupeKey` и
    // диалог записи сочетания (F2) её не пересоздают и не снимают.
    backdropLayer: sourceFrame?.element,
    onLangChange: () => {
      searchInput.placeholder = t('commandPalette.search');
      searchInput.setAttribute('aria-label', t('commandPalette.search'));
      list.setAttribute('aria-label', t('commandPalette.list'));
      closeButton.textContent = t('commandPalette.close');
      // Названия и пометки — из словаря: пересобираем модель на том же снимке
      // состояния (затенения и контексты не зависят от языка).
      entries = buildPaletteEntries(platform, state, availability);
      render();
    },
    onClose: () => {
      closed = true;
      // Снятие рамки — единая воронка закрытия каркаса (Escape, ×, «Закрыть»,
      // Enter/двойной клик до исполнения, каскад, программное закрытие).
      sourceFrame?.remove();
      if (activePalette === handle) activePalette = null;
      searchInput.removeEventListener('focus', onSearchFocus);
      releaseKeys();
      undefineKeyContext(contextId);
      unbindLayoutReady();
      unbindSearchNav();
      list.removeEventListener('dblclick', onListDoubleClick as EventListener);
      nav.destroy();
    },
  });

  handle.close = () => {
    if (!closed) closeSelf();
  };
  activePalette = handle;

  // Платформа приходит из main после первого кадра: до ответа — Ctrl-форма.
  void loadClientPlatform().then((value) => {
    if (closed || value === '' || value === platform) return;
    platform = value;
    entries = buildPaletteEntries(platform, state, availability);
    render();
  });

  render();
  searchInput.focus();
  return handle.close;
}
