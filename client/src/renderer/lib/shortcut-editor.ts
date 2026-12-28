/**
 * Редактор сочетаний клавиш — библиотечный модуль клиента (ТП «Редактор
 * сочетаний клавиш» `1efb393c`, ADR `2f920753`, элемент `2b84929e`, задача
 * `5d756190`, версия 0.17.1).
 *
 * **Роль.** Самостоятельный диалог настройки сочетаний ТОЛЬКО переназначаемых
 * действий реестра (`lib/action-registry.ts`): 49 действий в 10 предметных
 * группах (38 состава 2026-11-28 + команды и переходы, перенесённые в реестр
 * задачей `70d8105d`). Своего перечня команд модуль не ведёт — единственный
 * источник данных реестр (ADR `be74c7f2`); таблица {@link EDITOR_GROUP_DEFS}
 * задаёт ПОЛИТИКУ показа (какие действия переназначаемы и в какой группе), а не
 * команды: id берутся из реестра, отсутствующая в реестре запись просто не
 * показывается. Значения сочетаний — слой настроек (`getKeymapOverrides`) через
 * диспетчер `lib/keymap.ts`.
 *
 * **Состав (решение заказчика 2026-11-28, второй визуальный срез; расширен
 * задачей 70d8105d).** Показаны только переназначаемые действия: «Навигация по
 * панелям», «Масштаб карты», три группы комментария (оформление; заголовки и
 * блоки; строки и разделы) + «мысли из текста» и «буфер как текст»,
 * «Переключение вкладок», «Экраны и настройки» и «Текст публикации».
 * Стандартные сочетания
 * (буфер, F6 и панельный уровень, Ctrl+W/Tab сетей, конвенции полей, каркасы
 * диалогов/меню/полос/подсказок) и жесты (`gesture`: лупа, предпросмотр) в
 * диалог не выводятся — класса «стандартное» в модели нет, состав задаёт
 * таблица групп.
 *
 * **Строка — двухстрочная (ревизия 2026-11-28, п. 2).** Первая строка —
 * название действия, ОСНОВНАЯ комбинация и кнопки «Назначить»/«Сбросить»;
 * вторая — «также: …» мелким шрифтом под основной (без повтора основной).
 * Выделение живёт на контейнере обеих строк (одна nav-строка), поэтому
 * «также» не прилипает к комбинации. Платформенный
 * модификатор — `Ctrl` на Windows/Linux, `Meta` на macOS (платформа приходит из
 * `etn.system.appInfo().platform`, renderer своего API платформы не имеет);
 * парная форма другого модификатора в «также» не дублируется. Цифровой блок и
 * знаки показываются человекочитаемо: `Ctrl+Num +`, `Ctrl+Num −`, `Ctrl++`,
 * `Ctrl+−`.
 *
 * **Замена — частичная.** Переопределение адресует ОСНОВНУЮ комбинацию (первую
 * в `defaultChords`); остальные варианты набора продолжают работать
 * (`keymap.chordsForAction`). Сброс строки удаляет запись и возвращает основную
 * к умолчанию (сам редактор `null` не пишет); `null` в существующей карте
 * читается как «основная снята, остальные работают» — решение третьего среза
 * 2026-11-28.
 *
 * **Поиск — по двум осям (требование `e3bfd7a2`, правка 2026-11-28).**
 * Подстрочный, без учёта регистра: слова запроса ищутся и в названии действия,
 * и в тексте действующих комбинаций — только тех, что видны в строке (основная
 * и «также» по {@link platformChords}; `Ctrl`/`Meta`/`Cmd` — один токен, форма
 * другой ОС тоже находится; порядок модификаторов в запросе не важен —
 * `Shift+Ctrl+P` ≡ `Ctrl+Shift+P`). Парные формы другой ОС и снятые двойники не
 * индексируются: после замены основной запрос прежним текстом даёт пусто. Все
 * слова обязательны, но каждое может найтись на любой оси. Это ТЕКСТОВЫЙ поиск,
 * а не режим записи сочетания.
 *
 * **Группы.** Заголовки групп крупнее строк примерно на 50%, с собственным
 * фоном; тело группы сдвинуто вправо — визуальная вложенность (CSS
 * `.shortcut-editor-group*`). Группы сворачиваемые; строятся общим компонентом
 * `lib/ui/collapsible.ts` (`collapsibleSection`): клик, Enter и Space на
 * заголовке (WAI-ARIA disclosure, требование `0f4d4571`), Ctrl+↑ на текущей
 * строке — свёртка её группы (стандарт `b6b2821d`). Заголовки входят в
 * стрелочную навигацию как текущая строка (ревизия 2026-11-28, п. 1): ↓/↑
 * выделяют и их, Enter/Space на текущем заголовке сворачивают/разворачивают
 * группу. Кнопки «Свернуть все»/«Развернуть все» в ряду поиска управляют
 * всеми группами сразу (п. 3). При непустом поиске группы раскрываются, иначе
 * совпадение было бы спрятано; после очистки запроса прежняя свёрнутость
 * возвращается, а массовые кнопки в этом режиме не действуют.
 *
 * **Клавиатура.** Собственных обработчиков `keydown` нет (сторож
 * `guard-keymap-single-point`): полный набор списка (↑/↓, Home/End, PgUp/PgDn,
 * Enter) из поля поиска передаёт мост `lib/ui/search-nav.ts`, правила движения
 * и активации — ядро `lib/ui/nav-core.ts` через компонент `lib/ui/list.ts`
 * (требование `54334971`, сторож `guard-list-nav`). После клика по строке фокус
 * возвращается в поле поиска (кроме клика по заголовку группы: раскрывашка
 * владеет фокусом, иначе повторный Enter не переключил бы группу); навигационная
 * клавиша при фокусе вне поля тоже переводит фокус в поиск — маршрут набора
 * запроса не обрывается после `Tab`/клика по кнопке строки. Кнопка строки сама
 * владеет Enter/Space (общее правило вложенных контролов списка). После сброса
 * строки фокус возвращается в поиск — выключенная кнопка сброса иначе уронила бы
 * его в `body`.
 *
 * **A11y.** Поле поиска — `combobox` (`aria-expanded`, `aria-controls` на
 * список, `aria-autocomplete`), строки — `option` в `listbox`. Строка содержит
 * кнопки назначения и сброса — они достижимы `Tab`; заголовки групп —
 * фокусируемые раскрывашки (`aria-expanded`), текущий заголовок помечается
 * `aria-current`, текущая строка — `aria-selected`, `aria-activedescendant`
 * поля указывает на узел текущей строки любого вида.
 *
 * **Локализация.** Названия действий — по i18n-ключам записи реестра
 * (`titleKey`), групп и служебных строк — из словаря (требования `9fbc6041`,
 * `238aa693`). Исключение — вкладки: терминология РАЗДЕЛЕНА по потребителю
 * (решение третьего среза 2026-11-28; группа переименована в «Переключение
 * вкладок» ревизией 2026-11-28, п. 8): реестр и палитра команд говорят
 * «контейнер», редактор — «переключение вкладок» (`EditorGroupDef.titles`).
 * Литеральных названий в модуле нет.
 *
 * **Запись, конфликт, сохранение (задача `665c4cca`; ревизия 2026-11-29).**
 * «Назначить» открывает МАЛЕНЬКИЙ ДИАЛОГ записи поверх главного (как
 * `confirmDialog` перезаписи): подсказка «Нажмите нужное вам сочетание клавиш.
 * Esc для отмены», поле с нажатой комбинацией (обновляется по мере нажатия,
 * `aria-live`) и кнопки «Отменить»/«Применить» (Enter применяет). Пока диалог
 * открыт, на `window` стоит ОДИН временный capture-слушатель `keydown` —
 * единственное законное исключение сторожа `guard-keymap-single-point`,
 * обоснование «временный capture-слушатель записи сочетания»; он снимается при
 * закрытии диалога записи, закрытии главного диалога и на время подтверждения
 * перезаписи. Нажатие канонизируется `chordFromEvent` и `normalizeChord` по
 * `event.code` — раскладка не влияет; одиночный модификатор и `keyup` не
 * назначаются; `Tab`/`Shift+Tab` назначаемы (нажатие гасится до перевода
 * фокуса); `Esc` — LIFO-слой диалога записи, главный диалог остаётся открытым.
 * Занятость — по реестру в пределах области: совпадение с другим действием даёт
 * предупреждение с именем владельца и подтверждение перезаписи
 * (`confirmDialog`); перезапись снимает переопределение прежнего владельца, а
 * если сочетание осталось занятым его умолчанием — назначение отклоняется
 * строкой в футере ДИАЛОГА ЗАПИСИ, который остаётся открытым. «Сохранить»
 * пишет ПОЛНУЮ карту через `saveKeymapOverrides` (`lib/user-settings.ts`):
 * модуль не формирует значение ключа, не делает PUT и не обращается к
 * `localStorage`; при ошибке — строка в футере, черновик цел; набор
 * применяется слоем после успешного PUT, поэтому новое сочетание действует
 * сразу.
 *
 * **Публичный вход записи сочетания (ошибка `edfbd8c4`, решение заказчика
 * 2026-12-05).** {@link openShortcutCapture} открывает ТОЛЬКО диалог записи
 * поверх вызывающего окна — без списка сочетаний, поиска и кнопки «Сохранить».
 * Один механизм на оба входа: кнопка «Назначить» редактора передаёт `onApply`,
 * который пишет в черновик (сохранение — «Сохранить»); палитра команд вызывает
 * вход без `onApply` — сочетание сразу уходит в настройки (план против
 * действующей карты, подтверждение перезаписи, полная карта через
 * `saveKeymapOverrides`). Непереназначаемое действие (по
 * {@link isShortcutEditable}) диалог не открывает — причину объясняет
 * вызывающий (палитра пишет её в футер). Повторный вызов поднимает открытый
 * диалог записи (`raiseOpenDialog`, ключ {@link CAPTURE_DIALOG_KEY}).
 *
 * **Публичный вход.** Экспортируются {@link openShortcutEditor},
 * {@link openShortcutCapture} и предикат {@link isShortcutEditable}: без
 * аргументов редактор открывается списком, с `actionId` ставит фокус и
 * подсветку на строку действия (группа разворачивается, поиск очищается);
 * неизвестный id — обычное открытие без ошибки. Повторный вызов поднимает уже
 * открытый диалог (`raiseOpenDialog`, ключ {@link EDITOR_DIALOG_KEY}), второй
 * экземпляр не создаётся. Возвращённая функция закрывает диалог (ADR
 * `ee42b3cf`). Открытие действием реестра `app.shortcutEditor` (`Ctrl+F2`) — в
 * `app.ts`.
 */

import {
  allActions,
  chordConflicts,
  chordShadowing,
  getAction,
  type ChordShadowing,
  type RegisteredAction,
} from './action-registry.js';
import { confirmDialog, raiseOpenDialog, showDialog } from './dialog.js';
import {
  clientPlatform,
  displayChords,
  formatChord,
  loadClientPlatform,
  onChordLabelLayoutReady,
  platformChords,
  type ClientPlatform,
} from './chord-label.js';
import { div, el, span } from './dom.js';
import { t, type MessageKey } from './i18n.js';
import { chordInternals, chordsConflict } from './keymap-chords.js';
import {
  chordFromEvent,
  chordsForAction,
  getKeymapOverrides,
  normalizeChord,
  type KeymapOverrides,
} from './keymap.js';
import { menuAction, showMenuAt, type MenuItem } from './menu.js';
import { notice } from './notice.js';
import { uiButton, iconButton } from './ui/button.js';
import { collapsibleSection, type CollapsibleSection } from './ui/collapsible.js';
import { emptyState } from './ui/empty-state.js';
import { fieldInput } from './ui/field.js';
import { renderIcon } from './ui/icon.js';
import { reconcileKeyed } from './ui/keyed-list.js';
import { createListNav, type ListNavAdapter, type ListNavHandle } from './ui/list.js';
import { footerErrorLine, operationErrorText } from './ui/messages.js';
import { bindSearchNav } from './ui/search-nav.js';
import { saveKeymapOverrides } from './user-settings.js';

/** Черновик карты переопределений: ключ — id действия, значение — сочетание. */
type DraftOverrides = Record<string, string | null>;

// Прежние потребители (палитра, тесты) берут показ сочетаний отсюда; сами
// реализации живут в общем модуле `lib/chord-label.ts` (ошибка 2029119a).
export { displayChords, platformChords };
export type { ClientPlatform };

/** Публичные опции публичного входа редактора. */
export interface ShortcutEditorOptions {
  /**
   * Действие, на котором открыть редактор (публичный вход из палитры команд,
   * требование `27dbcb55`): поиск очищается, группа разворачивается, строка
   * получает фокус и подсветку. Неизвестный или чужой id — обычное открытие без
   * ошибки. Не задан — обычный режим.
   */
  actionId?: string;
  /**
   * Перехват запроса назначения сочетания (кнопка строки или Enter на текущей
   * строке). Не задан — редактор сам открывает диалог записи
   * ({@link openShortcutCapture}) и пишет назначение в черновик; задан —
   * вызывающий подменяет его (тесты, встраивание).
   */
  onRequestCapture?: (actionId: string) => void;
  /**
   * Перехват сохранения черновика. Не задан — редактор пишет полную карту через
   * `saveKeymapOverrides`; задан — вызывающий сам решает, что делать с картой
   * (тесты, встраивание).
   */
  onSave?: (draft: KeymapOverrides, close: () => void) => void;
}

/**
 * План назначения сочетания (задача `665c4cca`): кто занимает сочетание в
 * области, что мешает перезаписи и каким станет черновик после неё.
 * `next === null` — назначение невозможно (сочетание держится умолчанием
 * владельца, а не его переопределением).
 */
export interface AssignmentPlan {
  /** Действия той же области, у которых сочетание занято сейчас. */
  readonly owners: readonly string[];
  /** Владельцы, чьё умолчание оставит сочетание занятым даже после перезаписи. */
  readonly blocking: readonly string[];
  /** Черновик после назначения; `null` при `blocking`. */
  readonly next: DraftOverrides | null;
}

/**
 * Группа показа редактора: политика состава (решение заказчика 2026-11-28).
 * `id` — ключ группы в `data-key` (`group:<id>`) и суффикс i18n-ключа названия;
 * `actions` — id записей реестра в порядке показа; `titles` — собственные
 * подписи строк, если терминология редактора отличается от терминологии
 * реестра (решение третьего среза 2026-11-28: группа вкладок — «Переключение
 * вкладок», а палитра команд остаётся на «контейнере»).
 */
interface EditorGroupDef {
  readonly id: string;
  readonly titleKey: MessageKey;
  readonly actions: readonly string[];
  readonly titles?: Readonly<Record<string, MessageKey>>;
}

/**
 * Переназначаемые действия по группам — состав из решений заказчика
 * (2026-11-28) плюс команды, перенесённые в реестр задачей 70d8105d
 * (2026-11-29): 49 действий, 10 групп. Порядок групп и строк — порядок показа.
 * Стандартные сочетания и жесты сюда не входят и в диалоге не появляются;
 * действие, отсутствующее в реестре (ранний экран, тестовая фикстура), строки
 * не даёт.
 */
export const EDITOR_GROUP_DEFS: readonly EditorGroupDef[] = Object.freeze([
  Object.freeze({
    id: 'panel-jumps',
    titleKey: 'shortcutEditor.group.panelJumps',
    actions: Object.freeze([
      'panel.jump.editor',
      'panel.jump.plex',
      'panel.jump.feed',
      'panel.jump.search',
      'panel.jump.filters',
    ]),
  }),
  // Переходы к комментарию и дневнику текущей мысли (задача fd1ed139): частые
  // операции, стоят рядом с прыжками по панелям.
  Object.freeze({
    id: 'thought-jumps',
    titleKey: 'shortcutEditor.group.thoughtJumps',
    actions: Object.freeze(['thought.jumpToComment', 'thought.jumpToDiary']),
  }),
  // Команды редактора мысли: «править текущий» (F2) и действия «Действия ▾»
  // (задача d4286655, требование 1a4dbd86). Без группы эти сочетания не
  // переназначаются.
  Object.freeze({
    id: 'editor',
    titleKey: 'shortcutEditor.group.editor',
    actions: Object.freeze([
      'editor.editCurrent',
      'editor.focus',
      'editor.toggleTrash',
      'editor.toggleActive',
      'editor.reminder',
      'editor.link',
      'editor.preview',
    ]),
  }),
  Object.freeze({
    id: 'canvas-zoom',
    titleKey: 'shortcutEditor.group.canvasZoom',
    actions: Object.freeze(['canvas.zoomIn', 'canvas.zoomOut', 'canvas.zoomReset']),
  }),
  Object.freeze({
    id: 'comment-format',
    titleKey: 'shortcutEditor.group.commentFormat',
    actions: Object.freeze([
      'comment.bold',
      'comment.italic',
      'comment.underline',
      'comment.strike',
      'comment.inlineCode',
      'comment.highlight',
    ]),
  }),
  Object.freeze({
    id: 'comment-blocks',
    titleKey: 'shortcutEditor.group.commentBlocks',
    actions: Object.freeze([
      'comment.h1',
      'comment.h2',
      'comment.h3',
      'comment.bulletList',
      'comment.orderedList',
      'comment.taskList',
      'comment.blockquote',
      'comment.codeBlock',
    ]),
  }),
  Object.freeze({
    id: 'comment-lines',
    titleKey: 'shortcutEditor.group.commentLines',
    actions: Object.freeze([
      'comment.moveLineUp',
      'comment.moveLineDown',
      'comment.fold',
      'comment.unfold',
    ]),
  }),
  // Команды, жившие вне реестра до задачи 70d8105d: создание мыслей из текста
  // поля и буфер «как текст» (умолчания — предложение реализации, конвенций не
  // было). Стандартные copy/cut/paste остаются вне диалога (2b84929e, п. 1).
  Object.freeze({
    id: 'comment-thoughts',
    titleKey: 'shortcutEditor.group.commentThoughts',
    actions: Object.freeze(['comment.createFromSection', 'comment.createFromSelection']),
  }),
  Object.freeze({
    id: 'comment-text-clipboard',
    titleKey: 'shortcutEditor.group.commentTextClipboard',
    actions: Object.freeze(['comment.copyAsText', 'comment.cutAsText', 'comment.pasteAsText']),
  }),
  // Вставка в комментарий (ошибки eb49417c, d90a5e64): все пункты меню поля
  // комментария — команды реестра с собственными сочетаниями, поэтому
  // переназначаются из редактора.
  Object.freeze({
    id: 'comment-insert',
    titleKey: 'shortcutEditor.group.commentInsert',
    actions: Object.freeze([
      'comment.insertImage',
      'comment.insertPublication',
      'comment.insertThoughtLink',
      'comment.insertThoughtTransclusion',
      'comment.insertTemplate',
    ]),
  }),
  Object.freeze({
    id: 'tabs',
    titleKey: 'shortcutEditor.group.tabs',
    actions: Object.freeze([
      'tabs.container.1',
      'tabs.container.2',
      'tabs.container.3',
      'tabs.container.4',
      'tabs.container.5',
      'tabs.container.6',
      'tabs.container.7',
      'tabs.container.8',
      'tabs.container.9',
    ]),
    // Терминология РАЗДЕЛЕНА по потребителю (решение третьего среза
    // 2026-11-28): реестр и палитра команд говорят «контейнер», редактор —
    // «переключение вкладок»/«вкладка N». Поэтому подписи строк заданы здесь,
    // а не в реестре.
    titles: Object.freeze({
      'tabs.container.1': 'shortcutEditor.tab.1',
      'tabs.container.2': 'shortcutEditor.tab.2',
      'tabs.container.3': 'shortcutEditor.tab.3',
      'tabs.container.4': 'shortcutEditor.tab.4',
      'tabs.container.5': 'shortcutEditor.tab.5',
      'tabs.container.6': 'shortcutEditor.tab.6',
      'tabs.container.7': 'shortcutEditor.tab.7',
      'tabs.container.8': 'shortcutEditor.tab.8',
      'tabs.container.9': 'shortcutEditor.tab.last',
    }),
  }),
  // Экраны рабочего стола и настройки (задача 70d8105d): умолчания пакета
  // конвенций `ad2229fd`; порядок — порядок закладок видов и «Настройки» в меню
  // пользователя.
  Object.freeze({
    id: 'screens',
    titleKey: 'shortcutEditor.group.screens',
    actions: Object.freeze([
      'screen.map',
      'screen.structures',
      'screen.chronicle',
      'screen.timelapse',
      'screen.publications',
      'screen.activity',
      'app.settings',
    ]),
  }),
  Object.freeze({
    id: 'publication-document',
    titleKey: 'shortcutEditor.group.publicationDocument',
    actions: Object.freeze([
      'publicationDocument.moveBlockUp',
      'publicationDocument.moveBlockDown',
      'publicationDocument.back',
    ]),
  }),
  // Команды экранных панелей (задача d08bb4b0): появились в реестре вместе с
  // регистрацией контекстного меню мысли и тулбаров панелей.
  Object.freeze({
    id: 'thought-create',
    titleKey: 'shortcutEditor.group.thoughtCreate',
    actions: Object.freeze(['thought.addParent', 'thought.addChild']),
  }),
  Object.freeze({
    id: 'thought-edit',
    titleKey: 'shortcutEditor.group.thoughtEdit',
    actions: Object.freeze([
      'thought.toggleActive',
      'thought.changeType',
      'thought.changeIcon',
      'thought.addAttachment',
      'thought.togglePinned',
      'thought.delete',
    ]),
  }),
  Object.freeze({
    id: 'thought-view',
    titleKey: 'shortcutEditor.group.thoughtView',
    actions: Object.freeze(['thought.showEvents', 'thought.findOnMap']),
  }),
  Object.freeze({
    id: 'map-views',
    titleKey: 'shortcutEditor.group.mapViews',
    actions: Object.freeze(['filter.newTyped', 'filter.newCustom']),
  }),
  Object.freeze({
    id: 'publications-commands',
    titleKey: 'shortcutEditor.group.publications',
    actions: Object.freeze(['publication.create', 'publication.createShelf']),
  }),
  Object.freeze({
    id: 'chronicle-commands',
    titleKey: 'shortcutEditor.group.chronicle',
    actions: Object.freeze(['chronicle.addRecord']),
  }),
  Object.freeze({
    id: 'activity-commands',
    titleKey: 'shortcutEditor.group.activity',
    actions: Object.freeze(['activity.rollup', 'activity.truncate']),
  }),
  // «Таймлапс» (волна 23, ошибка 909ebbf3): команды поверхности вида и
  // настраиваемые тогглы вида — переназначаются в редакторе сочетаний.
  // Волна 26: `timelapse.screenshot` убрана (скриншот — глобальная команда).
  Object.freeze({
    id: 'timelapse-commands',
    titleKey: 'shortcutEditor.group.timelapse',
    actions: Object.freeze([
      'timelapse.play',
      'timelapse.jumpStart',
      'timelapse.jumpEnd',
      'timelapse.recordToggle',
      'timelapse.settings',
      'timelapse.fitNetwork',
      'timelapse.toggleHideInactive',
      'timelapse.toggleShowDiary',
    ]),
  }),
  // Группа приложения (волна 26, задача 9ad1ea8d): общеприложенческая
  // команда скриншота окна `app.screenshot` (умолчание Ctrl+F3, ряд
  // глобальных F-клавиш продолжается) — редактируется отдельной группой.
  Object.freeze({
    id: 'app-commands',
    titleKey: 'shortcutEditor.group.app',
    actions: Object.freeze(['app.screenshot']),
  }),
]);

/** Модель строки списка: действие реестра в текущем состоянии черновика. */
interface RowModel {
  readonly kind: 'row';
  /** Ключ keyed-сверки и DOM-адрес строки. */
  readonly key: string;
  readonly id: string;
  readonly title: string;
  /**
   * Готовый текст поиска: название и формы действующих комбинаций
   * (нормализованные, без учёта регистра). Поиск идёт по обеим осям
   * (требование `e3bfd7a2`, правка 2026-11-28).
   */
  readonly searchText: string;
  /** Основная действующая комбинация для показа; пустая строка — «не назначено». */
  readonly main: string;
  /** Остальные варианты набора («также») для показа — без основной. */
  readonly also: readonly string[];
  /**
   * Пометки затенения (требование `e4e6f170`, задача `74ebd295`): готовые
   * локализованные строки — «перекрыто областью …» у перекрытого глобального
   * действия и «перекрывает глобальное действие …» у перекрывающего локального.
   * Пусто — затенения нет. Текст, а не только цвет: так состояние читается
   * экранным диктором и не зависит от цветового восприятия.
   */
  readonly shadowNotes: readonly string[];
  /** У действия есть пользовательское переопределение в черновике. */
  readonly custom: boolean;
  /** Группа строки — цель Ctrl+↑. */
  readonly groupKey: string;
}

/** Группа действий (в редакторе все группы одного уровня). */
interface GroupModel {
  readonly kind: 'group';
  readonly key: string;
  readonly title: string;
  readonly rows: readonly RowModel[];
}

/**
 * Текущая строка списка: заголовок группы или строка действия (ревизия
 * 2026-11-28, п. 1 — заголовок входит в стрелочную навигацию как строка).
 * У обеих ветвей есть стабильный ключ `key`, он же `data-key` узла.
 */
type EditorNavEntry = GroupModel | RowModel;

/** Идентификатор списка в DOM — на него ссылается `aria-controls` поля. */
const LIST_ID = 'shortcut-editor-list';

/**
 * Ключ дедупликации диалога (`DialogOptions.dedupeKey`): повторный вход —
 * кнопкой меню, действием `Ctrl+F2` или из палитры — поднимает уже открытый
 * редактор, второй экземпляр не создаётся (требование `27dbcb55`).
 */
const EDITOR_DIALOG_KEY = 'shortcut-editor';

/**
 * Ключ дедупликации диалога записи сочетания: повторный вход (второй F2 в
 * палитре, повторный клик «Назначить») поднимает уже открытый диалог записи,
 * второго экземпляра нет (решение заказчика 2026-12-05, ошибка `edfbd8c4`).
 */
const CAPTURE_DIALOG_KEY = 'shortcut-capture';

/** Управление открытым редактором для повторного входа с id действия. */
interface EditorHandle {
  /** Фокус и подсветка строки; `undefined`/неизвестный id — фокус в поиск. */
  focusAction(actionId: string | undefined): void;
  /** Программное закрытие диалога (возвращается публичным входом). */
  close(): void;
}

/** Открытый редактор: один на приложение (диалог модальный, дедуплицирован). */
let activeEditor: EditorHandle | null = null;

/** Счётчик открытий: DOM-id строк уникальны между одновременно открытыми окнами. */
let editorSeq = 0;

/* ------------------------------------------------------------------ *
 * Показ сочетаний: наборы и снятие платформенного двойника приходят из
 * общего модуля `lib/chord-label.ts` (ошибка 2029119a: кэш платформы и
 * `platformChords`/`displayChords` больше не дублируются здесь и в палитре).
 * ------------------------------------------------------------------ */

/** Копия карты переопределений в изменяемый черновик. */
function copyOverrides(source: KeymapOverrides): DraftOverrides {
  const out: DraftOverrides = {};
  for (const [id, chord] of Object.entries(source)) out[id] = chord;
  return out;
}

/** Равны ли черновик и исходная карта (порядок ключей не важен). */
function sameDraft(a: Readonly<DraftOverrides>, b: Readonly<DraftOverrides>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/**
 * Нормализация текста поиска: регистр и синонимы модификаторов. `Ctrl`, `Meta`,
 * `Cmd` и `Command` сводятся к одному токену, поэтому запрос находит
 * комбинацию в ОБЕИХ платформенных формах (решение заказчика 2026-11-28,
 * требование `e3bfd7a2`).
 */
function normalizeSearchText(text: string): string {
  return text.toLocaleLowerCase().replace(/command|control|cmd|meta/g, 'ctrl');
}

/**
 * Порядок модификаторов в нормализованном каноническом тексте поиска. Не
 * зависит от порядка записи в реестре: `Shift+Meta+P` даёт `ctrl+shift+p`, а не
 * `shift+ctrl+p` — иначе запрос `Ctrl+P` находил бы его подстрокой. Тот же
 * порядок применяется к слову запроса (`normalizeQueryWord`), поэтому порядок
 * модификаторов в запросе не важен.
 */
const SEARCH_MODIFIER_ORDER = ['ctrl', 'alt', 'shift'] as const;

/** Модификаторы, после нормализации синонимов: слово из них — сочетание. */
const CHORD_MODIFIERS: ReadonlySet<string> = new Set(SEARCH_MODIFIER_ORDER);

/** Нормализованный канонический текст сочетания диспетчера. */
function canonicalSearchChord(chord: string): string {
  const { mods, key } = chordInternals.parseChord(chord);
  const present = new Set([...mods].map((modifier) => normalizeSearchText(modifier)));
  const canonical = new Set<string>();
  for (const modifier of SEARCH_MODIFIER_ORDER) {
    if (!present.has(modifier)) continue;
    canonical.add(modifier === 'ctrl' ? 'Ctrl' : modifier === 'alt' ? 'Alt' : 'Shift');
  }
  return chordInternals.composeChord(canonical, key.toLocaleLowerCase()).toLocaleLowerCase();
}

/**
 * Тексты действующего набора для поиска: канонический текст и подпись ТОЛЬКО
 * тех сочетаний, которые видны в строке на платформе клиента —
 * {@link platformChords} отбрасывает парные формы другой ОС, сверяясь с полным
 * набором умолчаний `baseline`. Индексировать видимый набор ДРУГОЙ платформы
 * нельзя: её родные `Meta`-формы после нормализации снова дают `ctrl+…` и
 * возвращают снятую основную. Поэтому набор одной платформы достаточен — форма
 * другой ОС в запросе (`Cmd+Shift+P`, `Meta+Shift+P`) нормализуется в тот же
 * токен. Сырые сочетания скрытых форм не индексируются: после частичной замены
 * в наборе остаются `Meta`-двойники умолчаний, и запрос снятой основной
 * («Ctrl+=» после `zoomIn → Ctrl+M`) находил бы действие через них. Требование
 * `e3bfd7a2`.
 */
function chordSearchForms(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[],
): string[] {
  const forms = new Set<string>();
  for (const chord of platformChords(chords, platform, baseline)) {
    // Канонический текст диспетчера (`Ctrl+Shift+=`) и подпись строки
    // (`Ctrl+Shift++`) — разные тексты одного сочетания; ищутся оба.
    forms.add(canonicalSearchChord(chord));
    forms.add(normalizeSearchText(formatChord(chord, platform)));
  }
  return [...forms];
}

/**
 * Нормализация слова запроса: слово, разбираемое как сочетание (все части до
 * последней — известные модификаторы), канонизируется теми же правилами, что и
 * индекс, — тогда `Shift+Ctrl+P` находит `Ctrl+Shift+P` (порядок модификаторов
 * у пользователя и в реестре разный, `app.ts` хранит `Shift+Meta+P`). Обычные
 * слова — названия — только приводятся к нижнему регистру: подстрочный поиск по
 * названиям не меняется.
 */
function normalizeQueryWord(word: string): string {
  const { mods } = chordInternals.parseChord(word);
  const isChord =
    mods.size > 0 &&
    [...mods].every((modifier) => CHORD_MODIFIERS.has(normalizeSearchText(modifier)));
  return isChord ? canonicalSearchChord(word) : normalizeSearchText(word);
}

/** Слова запроса: подстрочный поиск без учёта регистра, все слова обязательны. */
function searchWords(query: string): string[] {
  const trimmed = query.trim().toLocaleLowerCase();
  return trimmed === '' ? [] : trimmed.split(/\s+/).map(normalizeQueryWord);
}

/**
 * Совпадает ли строка со всеми словами запроса. Строка поиска уже содержит
 * название и формы комбинаций — слово может найтись на любой оси, но все слова
 * обязательны («сохран enter» без такой пары даёт пусто).
 */
function matchesSearch(searchText: string, words: readonly string[]): boolean {
  return words.every((word) => searchText.includes(word));
}

/** Действующие сочетания действия по черновику — та же семантика, что у диспетчера. */
function draftChords(action: RegisteredAction, draft: Readonly<DraftOverrides>): readonly string[] {
  return chordsForAction(action.id, draft);
}

/** Название действия для сообщений о конфликте (реестр — источник названий). */
function actionTitleOf(actionId: string): string {
  const action = getAction(actionId);
  return action === undefined ? actionId : t(action.titleKey as MessageKey);
}

/**
 * Затенения по черновику в двух направлениях: `shadowed` — перекрытое
 * глобальное действие → перекрывающие локальные, `shadowing` — перекрывающее
 * локальное → перекрытые глобальные. Пары считает реестр ({@link chordShadowing}),
 * редактор приоритеты контекстов не разрешает (требование `e4e6f170`).
 */
interface ShadowModel {
  readonly shadowed: ReadonlyMap<string, readonly ChordShadowing[]>;
  readonly shadowing: ReadonlyMap<string, readonly ChordShadowing[]>;
}

/** Индекс затенений по действию: ключ — id, значение — пары с этим действием. */
function pushShadow(
  index: Map<string, ChordShadowing[]>,
  actionId: string,
  pair: ChordShadowing,
): void {
  const list = index.get(actionId);
  if (list === undefined) index.set(actionId, [pair]);
  else list.push(pair);
}

/** Затенения по действующим сочетаниям черновика (частичная замена учтена). */
function buildShadowModel(draft: Readonly<DraftOverrides>): ShadowModel {
  const shadowed = new Map<string, ChordShadowing[]>();
  const shadowing = new Map<string, ChordShadowing[]>();
  for (const pair of chordShadowing((action) => draftChords(action, draft))) {
    pushShadow(shadowed, pair.shadowedActionId, pair);
    pushShadow(shadowing, pair.byActionId, pair);
  }
  return { shadowed, shadowing };
}

/**
 * Локализованные пометки затенения строки. Имя контекста — по `scopeTitleKey`
 * записи реестра (требование `238aa693`), названия действий — из реестра;
 * литеральных названий контекстов здесь нет. Повтор одной и той же пометки
 * показывается один раз.
 */
function shadowNotesOf(action: RegisteredAction, model: ShadowModel): readonly string[] {
  const notes: string[] = [];
  for (const pair of model.shadowed.get(action.id) ?? []) {
    notes.push(
      t('shortcutEditor.shadow.shadowedBy', [
        t(pair.byScopeTitleKey as MessageKey),
        actionTitleOf(pair.byActionId),
      ]),
    );
  }
  for (const pair of model.shadowing.get(action.id) ?? []) {
    notes.push(t('shortcutEditor.shadow.shadows', [actionTitleOf(pair.shadowedActionId)]));
  }
  return [...new Set(notes)];
}

/**
 * Эквивалентны ли сочетания как нажатия (`Ctrl+Shift+8` ≡ `Ctrl+Shift+Digit8`,
 * `Ctrl+.` ≡ `Ctrl+Period`): конфликт считает событийная семантика разборщика
 * {@link chordsConflict} — формы одного события блокируют друг друга, формы
 * разных событий (`Ctrl+Period` и `Ctrl+NumpadDecimal`) — нет.
 */
function sameChord(left: string, right: string): boolean {
  return chordsConflict(left, right);
}

/**
 * Черновик с назначенным сочетанием действия. Назначение сочетания, равного
 * ОСНОВНОЙ комбинации по умолчанию, — сброс: запись хранит только отличие от
 * умолчания (та же семантика, что у прежнего диалога).
 */
function withOverride(
  draft: Readonly<DraftOverrides>,
  action: RegisteredAction,
  chord: string,
): DraftOverrides {
  const next = copyOverrides(draft);
  if (action.defaultChords[0] === chord) delete next[action.id];
  else next[action.id] = chord;
  return next;
}

/**
 * Действия ТОЙ ЖЕ области, которые займут сочетание вместе с целевым
 * (требование `fcdb8447`): занятость считает реестр ({@link chordConflicts}) по
 * ЧЕРНОВИКУ, поэтому учитываются и заменённая основная, и «также»-варианты.
 * Целевое действие входит в расчёт: гипотетическое нажатие — тоже участник
 * конфликта, иначе единственный владелец остался бы незамеченным.
 */
function occupiedOwners(
  action: RegisteredAction,
  chord: string,
  draft: Readonly<DraftOverrides>,
): readonly string[] {
  const prospective = withOverride(draft, action, chord);
  const conflicts = chordConflicts(action.scope, (entry) => chordsForAction(entry.id, prospective));
  const owners = new Set<string>();
  for (const conflict of conflicts) {
    if (!conflict.actions.includes(action.id)) continue;
    for (const id of conflict.actions) {
      if (id === action.id) continue;
      // У владельца может быть несколько действующих сочетаний: назначение
      // занято, если конфликтует хотя бы с одним из них. Представитель группы
      // `chordConflicts` для проверки не годится — группы сливаются по составу
      // действий, и их лексикографический `chord` может принадлежать другому
      // событию (круг 7 c81342e0): без этого терялся занятый владелец
      // мультисочетания и ложно блокировалось свободное сочетание.
      const owned = chordsForAction(id, prospective);
      if (owned.some((ownerChord) => sameChord(ownerChord, chord))) owners.add(id);
    }
  }
  return [...owners];
}

/**
 * План назначения сочетания: свободно — `owners` пуст, черновик готов;
 * занято — владельцы и черновик после перезаписи; занято умолчанием владельца —
 * `blocking` и `next === null` (назначение невозможно, перезапись не поможет).
 * Перезапись снимает переопределения прежних владельцев — они возвращаются к
 * своим умолчаниям (требование `8d138bf5`).
 */
export function planAssignment(
  actionId: string,
  chord: string,
  draft: KeymapOverrides,
): AssignmentPlan | null {
  const action = getAction(actionId);
  if (action === undefined || action.gesture) return null;
  const canonical = normalizeChord(chord);
  if (canonical === null) return null;
  const owners = occupiedOwners(action, canonical, draft);
  if (owners.length === 0) {
    return { owners: [], blocking: [], next: withOverride(draft, action, canonical) };
  }
  const after = copyOverrides(draft);
  for (const id of owners) delete after[id];
  const blocking = occupiedOwners(action, canonical, after);
  if (blocking.length > 0) return { owners, blocking, next: null };
  return { owners, blocking: [], next: withOverride(after, action, canonical) };
}

/** Модель строки действия. */
function rowModel(
  action: RegisteredAction,
  draft: Readonly<DraftOverrides>,
  shadows: ShadowModel,
  platform: ClientPlatform,
  groupKey: string,
  titleKey: MessageKey,
): RowModel {
  const chords = draftChords(action, draft);
  const shown = displayChords(chords, platform, action.defaultChords);
  const [main, ...also] = shown;
  const title = t(titleKey);
  return {
    kind: 'row',
    key: `action:${action.id}`,
    id: action.id,
    title,
    searchText: [
      title.toLocaleLowerCase(),
      ...chordSearchForms(chords, platform, action.defaultChords),
    ].join(' '),
    main: main ?? '',
    also,
    shadowNotes: shadowNotesOf(action, shadows),
    custom: Object.prototype.hasOwnProperty.call(draft, action.id),
    groupKey,
  };
}

/**
 * Группы и строки списка по таблице {@link EDITOR_GROUP_DEFS}. Фильтр не
 * перегруппировывает строки, а пустые группы убирает; действие, которого нет в
 * реестре (тест/ранний экран), пропускается.
 */
function buildModel(
  query: string,
  draft: Readonly<DraftOverrides>,
  platform: ClientPlatform,
): { groups: GroupModel[]; rows: RowModel[] } {
  const words = searchWords(query);
  const registry = new Map(allActions().map((action) => [action.id, action]));
  // Затенения пересчитываются вместе с моделью: сброс/назначение меняют
  // действующие сочетания черновика, а значит и состав перекрытий.
  const shadows = buildShadowModel(draft);
  const groups: GroupModel[] = [];
  const rows: RowModel[] = [];
  for (const def of EDITOR_GROUP_DEFS) {
    const groupKey = `group:${def.id}`;
    const groupRows: RowModel[] = [];
    for (const id of def.actions) {
      const action = registry.get(id);
      if (action === undefined) continue;
      const titleKey = def.titles?.[id] ?? (action.titleKey as MessageKey);
      const row = rowModel(action, draft, shadows, platform, groupKey, titleKey);
      if (!matchesSearch(row.searchText, words)) continue;
      groupRows.push(row);
    }
    if (groupRows.length === 0) continue;
    groups.push({
      kind: 'group',
      key: groupKey,
      title: t(def.titleKey),
      rows: groupRows,
    });
    rows.push(...groupRows);
  }
  return { groups, rows };
}

/**
 * Строка редактора для действия: id и ключ его группы. `undefined` — действия
 * нет в реестре (исчезло) или оно не выводится в редакторе: по контракту это
 * обычное открытие без ошибки (требование `27dbcb55`).
 */
function editorRowOf(actionId: string): { id: string; groupKey: string } | undefined {
  if (getAction(actionId) === undefined) return undefined;
  for (const def of EDITOR_GROUP_DEFS) {
    if (def.actions.includes(actionId)) return { id: actionId, groupKey: `group:${def.id}` };
  }
  return undefined;
}

/**
 * Можно ли переназначить сочетание действия в редакторе (ошибка `edfbd8c4`).
 * ЕДИНСТВЕННОЕ место критерия «сочетание изменить нельзя»: действие не выведено
 * в таблицу групп {@link EDITOR_GROUP_DEFS} (стандартные сочетания платформы,
 * команды механизмов каркаса) либо является жестом (`gesture`). Палитра команд
 * по этому предикату показывает причину отказа вместо диалога записи, и
 * {@link openShortcutCapture} не открывает диалог для такого действия.
 */
export function isShortcutEditable(actionId: string): boolean {
  const action = getAction(actionId);
  if (action === undefined || action.gesture === true) return false;
  return editorRowOf(actionId) !== undefined;
}

/* ------------------------------------------------------------------ *
 * Диалог записи сочетания — общий вход палитры и кнопки «Назначить»
 * (ошибка edfbd8c4, решение заказчика 2026-12-05).
 * ------------------------------------------------------------------ */

/**
 * Итог применения нажатого сочетания: `applied` — назначено (диалог
 * закрывается), `cancelled` — отменено (отказ от перезаписи; диалог
 * закрывается), `blocked` — назначение невозможно, сообщение показывается в
 * футере диалога записи, который остаётся открытым.
 */
export type ShortcutCaptureOutcome = 'applied' | 'cancelled' | { readonly blocked: string };

/** Публичные опции диалога записи сочетания ({@link openShortcutCapture}). */
export interface ShortcutCaptureOptions {
  /** Действие, которому назначается сочетание; непереназначаемое — отказ. */
  readonly actionId: string;
  /**
   * Применение нажатого сочетания. Не задан — сразу в настройки: занятость по
   * действующей карте (`planAssignment`), перезапись переназначения —
   * подтверждение, полная карта — через `saveKeymapOverrides` (требование
   * `941cc289`). Задан — вызывающий сам решает, что делать с сочетанием
   * (редактор пишет в свой черновик).
   */
  readonly onApply?: (chord: string) => ShortcutCaptureOutcome | Promise<ShortcutCaptureOutcome>;
}

/**
 * Единственная точка записи карты переназначений (требование `941cc289`): и
 * «Сохранить» редактора, и мгновенное применение из палитры пишут ПОЛНУЮ карту
 * общим слоем `saveKeymapOverrides`; модуль не формирует значение ключа, не
 * делает PUT и не обращается к `localStorage`.
 */
async function commitOverrides(next: KeymapOverrides): Promise<void> {
  await saveKeymapOverrides(next);
}

/**
 * Штатное применение сочетания — сразу в настройки (вход из палитры): план
 * против ДЕЙСТВУЮЩЕЙ карты, отказ при занятости умолчанием владельца,
 * подтверждение перезаписи переназначения, запись полной карты. Отказ и вопрос
 * перезаписи — те же правила `planAssignment`, что у кнопки «Назначить».
 */
async function assignChordToSettings(
  actionId: string,
  chord: string,
): Promise<ShortcutCaptureOutcome> {
  const plan = planAssignment(actionId, chord, getKeymapOverrides());
  if (plan === null) return 'cancelled';
  const label = formatChord(chord, clientPlatform());
  if (plan.blocking.length > 0) {
    const blocking = plan.blocking.map(actionTitleOf).join(', ');
    return { blocked: t('shortcutEditor.conflict.blocked', [label, blocking]) };
  }
  if (plan.owners.length > 0) {
    const names = plan.owners.map(actionTitleOf).join(', ');
    const confirmed = await confirmDialog(
      t('shortcutEditor.conflict.title'),
      t('shortcutEditor.conflict.message', [label, names]),
      false,
      t('shortcutEditor.conflict.overwrite'),
    );
    if (!confirmed) return 'cancelled';
    // Пока открыт вопрос, карта не менялась, но план пересчитывается от
    // действующей: подтверждение относится к текущему состоянию настроек.
    const confirmedPlan = planAssignment(actionId, chord, getKeymapOverrides());
    if (confirmedPlan === null || confirmedPlan.next === null) {
      const blocking = (confirmedPlan?.blocking ?? plan.blocking).map(actionTitleOf).join(', ');
      return { blocked: t('shortcutEditor.conflict.blocked', [label, blocking]) };
    }
    await commitOverrides(confirmedPlan.next);
    return 'applied';
  }
  if (plan.next === null) return 'cancelled';
  await commitOverrides(plan.next);
  return 'applied';
}

/** Открытый диалог записи: один на приложение (слой модальный, дедуплицирован). */
let activeCapture: { close(): void } | null = null;

/**
 * Открыть диалог записи сочетания поверх вызывающего окна (публичный вход
 * модуля, ошибка `edfbd8c4`): подсказка, поле нажатых клавиш и кнопки
 * «Отменить»/«Применить». Никакого списка сочетаний не показывает — редактор
 * вызывает вход из кнопки «Назначить» и пишет результат в черновик, палитра
 * команд — без `onApply`, сочетание сразу уходит в настройки. Непереназначаемое
 * действие возвращает пустую функцию закрытия: причину объясняет вызывающий.
 * Повторный вызов поднимает открытый диалог записи, второй не создаётся.
 */
export function openShortcutCapture(options: ShortcutCaptureOptions): () => void {
  if (!isShortcutEditable(options.actionId)) return () => undefined;
  if (raiseOpenDialog(CAPTURE_DIALOG_KEY)) {
    return () => {
      activeCapture?.close();
    };
  }
  const actionId = options.actionId;
  const apply = options.onApply ?? ((chord: string) => assignChordToSettings(actionId, chord));
  let closed = false;
  let applying = false;
  /** Нажатая комбинация (канонический вид); `null` — ещё нет. */
  let pendingChord: string | null = null;
  /** Поле диалога записи — показывает нажатую комбинацию (`aria-live`). */
  let captureField: HTMLInputElement | null = null;
  /** Кнопка «Применить» (disabled, пока комбинация не нажата). */
  let applyButton: HTMLButtonElement | null = null;
  /** Снятие временного capture-слушателя (существует только при записи). */
  let releaseCapture: (() => void) | null = null;
  /** Закрытие диалога (каркас возвращает его после `showDialog`). */
  let closeDialog: (() => void) | null = null;
  let platform: ClientPlatform = clientPlatform();

  const handle: { close(): void } = {
    close: () => finishCapture(),
  };

  /** Снять временный capture-слушатель; вне диалога записи делать нечего. */
  const detachCapture = (): void => {
    releaseCapture?.();
    releaseCapture = null;
  };

  /** Поставить перехват ввода: он живёт только пока диалог ждёт нажатия. */
  const attachCapture = (): void => {
    if (releaseCapture !== null) return;
    window.addEventListener('keydown', onCaptureKey, true);
    releaseCapture = () => window.removeEventListener('keydown', onCaptureKey, true);
  };

  /** Общая точка завершения: снимает перехват, подписки и закрывает диалог. */
  function finishCapture(): void {
    if (closed) return;
    closed = true;
    if (captureField !== null) captureField.value = '';
    captureField = null;
    applyButton = null;
    pendingChord = null;
    detachCapture();
    unbindLayoutReady();
    if (activeCapture === handle) activeCapture = null;
    const close = closeDialog;
    closeDialog = null;
    if (close !== null) close();
  }

  /**
   * Перехват нажатия в диалоге записи — единственный временный capture-слушатель
   * клиента (ADR `858243b5`, исключение сторожа единственной точки перехвата).
   * Слушатель живёт ТОЛЬКО пока открыт диалог и ждёт нажатия: ставится
   * {@link attachCapture}, снимается {@link detachCapture} (в том числе на время
   * подтверждения перезаписи — иначе он погасил бы Enter в диалоге вопроса).
   *
   * `Esc` не гасим: его обрабатывает каркас диалога записи (LIFO) — нажатие
   * закрывает именно диалог записи, вызывающее окно остаётся открытым. Остальные
   * нажатия гасим в capture-фазе раньше обработчиков фокуса/вкладок: поэтому
   * `Tab`/`Shift+Tab` назначаемы, а не переводят фокус. Одиночный модификатор
   * (`chordFromEvent` → `null`) и `keyup` (слушателя нет) не назначаются.
   * `Enter` без модификаторов — кнопка «Применить»; нажатие лишь заполняет поле,
   * назначение делает {@link applyCapture}.
   */
  function onCaptureKey(event: KeyboardEvent): void {
    if (closed || applying) return;
    if (event.key === 'Escape') return;
    if (event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (
      event.key === 'Enter' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      void applyCapture();
      return;
    }
    const raw = chordFromEvent(event);
    if (raw === null) return;
    const chord = normalizeChord(raw);
    if (chord === null) return;
    pendingChord = chord;
    // Прежнее сообщение относится к прошлой попытке: новое нажатие начинает
    // запись заново.
    errorLine.clear();
    showPendingChord();
  }

  /** Показать нажатую комбинацию в поле диалога записи (`aria-live`). */
  const showPendingChord = (): void => {
    if (captureField === null) return;
    captureField.value = pendingChord === null ? '' : formatChord(pendingChord, platform);
    updateApplyState();
  };

  /**
   * «Применить» доступна только когда комбинация нажата и не идёт применение:
   * без комбинации кнопка выключена с подсказкой, а не молчит.
   */
  const updateApplyState = (): void => {
    if (applyButton === null) return;
    const empty = pendingChord === null;
    applyButton.disabled = empty || applying;
    if (empty) applyButton.title = t('shortcutEditor.capture.applyHint');
    else applyButton.title = '';
  };

  /**
   * «Применить» (кнопка и Enter): отдать сочетание вызывающему. На время
   * применения и подтверждения перезаписи перехват снимается; `applied` и
   * `cancelled` закрывают диалог, `blocked` показывает причину в футере ЭТОГО
   * диалога и возвращает перехват — пользователь может нажать другое сочетание
   * или отменить запись.
   */
  async function applyCapture(): Promise<void> {
    if (closed || applying || pendingChord === null) return;
    const chord = pendingChord;
    applying = true;
    detachCapture();
    errorLine.clear();
    updateApplyState();
    let outcome: ShortcutCaptureOutcome;
    try {
      outcome = await apply(chord);
    } catch (error) {
      outcome = { blocked: operationErrorText(error) };
    }
    applying = false;
    if (closed) return;
    if (outcome === 'applied' || outcome === 'cancelled') {
      finishCapture();
      return;
    }
    errorLine.show(outcome.blocked);
    attachCapture();
    updateApplyState();
    captureField?.focus();
  }

  const errorLine = footerErrorLine();
  const text = el('p', 'dialog-text', t('shortcutEditor.captureHint'));
  text.dataset['captureHint'] = '';
  const field = fieldInput({
    readonly: true,
    ariaLabel: t('shortcutEditor.capture.field'),
    placeholder: t('shortcutEditor.capture.waiting'),
    extraClass: 'shortcut-editor-capture-chord',
  });
  field.dataset['captureChord'] = '';
  // Поле объявляет нажатую комбинацию: экранный диктор узнаёт её по ходу
  // записи, как раньше узнавал строку футера.
  field.setAttribute('aria-live', 'polite');
  captureField = field;
  const body = div('form-stack');
  body.append(text, field);

  attachCapture();
  closeDialog = showDialog({
    title: () => t('shortcutEditor.capture.title'),
    size: 's',
    // Сообщение о занятости — как у кнопки «Назначить»: в панели кнопок, диалог
    // остаётся открытым (решение заказчика 2026-12-05).
    footerError: errorLine,
    dedupeKey: CAPTURE_DIALOG_KEY,
    body,
    buttons: [
      { label: () => t('actions.cancel'), onClick: () => finishCapture() },
      {
        label: () => t('actions.apply'),
        primary: true,
        confirm: true,
        keepOpen: true,
        ref: (button) => {
          applyButton = button;
          updateApplyState();
        },
        onClick: () => void applyCapture(),
      },
    ],
    // Закрытие любым путём (Esc, ×) отменяет запись и снимает перехват.
    onClose: () => finishCapture(),
    onLangChange: () => {
      text.textContent = t('shortcutEditor.captureHint');
      field.setAttribute('aria-label', t('shortcutEditor.capture.field'));
      field.placeholder = t('shortcutEditor.capture.waiting');
      updateApplyState();
    },
  });
  field.focus();

  // Поздний ответ Keyboard API: поле записи получает ту же подпись, что и
  // строка редактора (задача ddaec9b0).
  const unbindLayoutReady = onChordLabelLayoutReady(() => {
    if (closed) return;
    showPendingChord();
  });

  // Платформа приходит из main уже после первого кадра: до ответа — Ctrl-форма,
  // после — поле перерисовывается на платформенную (Meta на macOS).
  void loadClientPlatform().then((value) => {
    if (closed || value === '' || value === platform) return;
    platform = value;
    showPendingChord();
  });

  activeCapture = handle;
  return () => handle.close();
}

/**
 * Видимая последовательность навигации: заголовки групп — такие же строки
 * списка, как строки действий; строки свёрнутой группы скрыты, но её заголовок
 * остаётся достижимым стрелками. При непустом запросе группы раскрыты
 * принудительно — показываем все совпадения.
 */
function visibleEntriesOf(
  groups: readonly GroupModel[],
  collapsed: ReadonlySet<string>,
  filtering: boolean,
): EditorNavEntry[] {
  const out: EditorNavEntry[] = [];
  for (const group of groups) {
    out.push(group);
    if (!filtering && collapsed.has(group.key)) continue;
    out.push(...group.rows);
  }
  return out;
}

/** DOM-id строки для `aria-activedescendant` (уникален в документе). */
function optionId(seq: number, actionId: string): string {
  return `shortcut-editor-${seq}-option-${actionId}`;
}

/** DOM-id заголовка группы: цель `aria-activedescendant`, когда текущий — он. */
function groupOptionId(seq: number, groupKey: string): string {
  return `shortcut-editor-${seq}-option-${groupKey.replace(/^group:/, 'group-')}`;
}

/** Запись построенной группы: компонент, его постоянное тело, подпись и заголовок. */
interface GroupRecord {
  readonly section: CollapsibleSection;
  readonly body: HTMLElement;
  readonly title: HTMLElement | null;
  readonly header: HTMLElement;
}

/**
 * Открыть редактор сочетаний клавиш (публичный вход модуля, ADR `ee42b3cf`).
 * Диалог модальный, роль L с фиксированной высотой (требование `13464c39`).
 * С `actionId` — фокус и подсветка на действии; повторный вызов поднимает
 * открытый диалог; возвращённая функция закрывает диалог.
 */
export function openShortcutEditor(options: ShortcutEditorOptions = {}): () => void {
  if (raiseOpenDialog(EDITOR_DIALOG_KEY)) {
    activeEditor?.focusAction(options.actionId);
    return () => {
      activeEditor?.close();
    };
  }
  editorSeq += 1;
  const seq = editorSeq;
  const listId = `${LIST_ID}-${seq}`;
  const initial = copyOverrides(getKeymapOverrides());
  let draft: DraftOverrides = copyOverrides(initial);
  let query = '';
  let platform: ClientPlatform = clientPlatform();
  let closed = false;
  let saving = false;
  /** Закрытие диалога записи, открытого кнопкой «Назначить»; `null` — его нет. */
  let closeCapture: (() => void) | null = null;

  // Строка ошибки панели кнопок — требование 397c5a56: ошибки конфликта и
  // сохранения видны на любой вкладке; подсказка записи живёт в диалоге записи.
  const errorLine = footerErrorLine();

  const searchInput = fieldInput({
    placeholder: t('shortcutEditor.search'),
    ariaLabel: t('shortcutEditor.search'),
    onInput: (value) => {
      query = value;
      render();
    },
  });
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', listId);
  searchInput.spellcheck = false;

  // Массовые кнопки — в ряду поиска (ревизия 2026-11-28, п. 3). Они управляют
  // состоянием групп, а не списком, поэтому живут вне корня навигации.
  const collapseAllButton = uiButton({
    label: t('shortcutEditor.collapseAll'),
    role: 'secondary',
    size: 's',
    onClick: () => collapseAllGroups(),
  });
  collapseAllButton.dataset['collapseAll'] = '';
  const expandAllButton = uiButton({
    label: t('shortcutEditor.expandAll'),
    role: 'secondary',
    size: 's',
    onClick: () => expandAllGroups(),
  });
  expandAllButton.dataset['expandAll'] = '';

  const searchRow = div('form-row shortcut-editor-toolbar');
  searchRow.append(searchInput, collapseAllButton, expandAllButton);

  // Прокручиваемая область списка: `.admin-table-wrap` + `.list-dialog-body`
  // дают рамку и растяжение (существующие классы диалогов-списков).
  const scroll = div('admin-table-wrap');
  const list = div();
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('shortcutEditor.list'));
  const emptyHost = div();
  emptyHost.classList.add('hidden');
  scroll.append(list, emptyHost);

  const body = div('list-dialog-body');
  body.append(searchRow, scroll);

  /** Видимые строки текущей отрисовки (заголовки групп + строки) — вход навигации. */
  let visibleEntries: EditorNavEntry[] = [];
  /** Группы последней отрисовки — для пересчёта видимых строк при сворачивании. */
  let lastGroups: readonly GroupModel[] = [];
  /** Строки по id — для `elementOf` и обработки клика. */
  const rowsById = new Map<string, RowModel>();
  /** Свёрнутые группы (ключи `group:<id>`). */
  const collapsedGroups = new Set<string>();
  /** Записи групп: корень секции → компонент, тело и узел подписи. */
  const groupRecords = new WeakMap<HTMLElement, GroupRecord>();

  const rowNodeId = (row: RowModel): string => optionId(seq, row.id);

  const elementOfRow = (row: RowModel): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${row.key}"]`);

  /**
   * Цель фокуса списка — поле поиска: набор запроса продолжается после любого
   * действия строки, навигационная клавиша при фокусе вне поля тоже ведёт сюда.
   */
  const focusNavTarget = (): void => {
    searchInput.focus();
  };

  /**
   * Сбросить пользовательское сочетание строки (кнопка «Сбросить» и пункт меню
   * строки — один и тот же путь). После перерисовки кнопка сброса выключена, а
   * сфокусированный disabled-элемент теряет фокус, поэтому маршрут продолжается
   * из поля поиска (замечание верификатора по кругу 1).
   */
  const resetRow = (id: string): void => {
    if (saving) return;
    if (!Object.prototype.hasOwnProperty.call(draft, id)) return;
    delete draft[id];
    errorLine.clear();
    render();
    focusNavTarget();
  };

  const groupNode = (key: string): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${key}"]`);

  const recordOf = (key: string): GroupRecord | null => {
    const node = groupNode(key);
    return node === null ? null : (groupRecords.get(node) ?? null);
  };

  const headerOfGroup = (group: GroupModel): HTMLElement | null =>
    recordOf(group.key)?.header ?? null;

  const groupEntryOf = (key: string): GroupModel | undefined =>
    lastGroups.find((group) => group.key === key);

  /**
   * Привести тела групп к состоянию «свёрнуто/развёрнуто». При непустом
   * поиске группы раскрываются (иначе совпадение спрятано), при пустом —
   * возвращается свёрнутость, выбранная пользователем.
   */
  const applyExpansion = (groups: readonly GroupModel[], filtering: boolean): void => {
    for (const group of groups) {
      const record = recordOf(group.key);
      if (record === null) continue;
      const wantCollapsed = !filtering && collapsedGroups.has(group.key);
      if (record.section.collapsed() !== wantCollapsed) record.section.setCollapsed(wantCollapsed);
    }
  };

  /** Пересчитать видимые строки после сворачивания и переприменить выделение. */
  const syncVisibleEntries = (): void => {
    visibleEntries = visibleEntriesOf(lastGroups, collapsedGroups, query.trim() !== '');
    rowsById.clear();
    for (const entry of visibleEntries) {
      if (entry.kind === 'row') rowsById.set(entry.id, entry);
    }
    nav.refresh();
    // Массовые кнопки отражают состояние групп: после одиночной/массовой
    // свёртки доступность меняется без полной отрисовки.
    updateBulkButtons(query.trim() !== '');
  };

  /** Свернуть/развернуть группу программно (Ctrl+↑ на строке, клик по заголовку). */
  const setGroupCollapsed = (key: string, collapsed: boolean): void => {
    if (collapsed) collapsedGroups.add(key);
    else collapsedGroups.delete(key);
    const record = recordOf(key);
    if (record !== null && record.section.collapsed() !== collapsed) {
      record.section.setCollapsed(collapsed);
    }
    syncVisibleEntries();
    // Строки свёрнутой группы ушли из навигации — текущим становится её
    // заголовок: он остался видим и это та же сущность, что свернул пользователь.
    if (collapsed) {
      const group = groupEntryOf(key);
      if (group !== undefined) nav.setCurrent(group);
    }
  };

  /** Переключить группу с текущего заголовка (Enter/Space, Ctrl+↑/↓). */
  const toggleGroup = (group: GroupModel): boolean => {
    // Во время поиска группы раскрыты принудительно (требование c089b880):
    // свёртка спрятала бы найденные строки. Заголовок-раскрывашка в этом режиме
    // ведёт себя так же — отказываем.
    if (query.trim() !== '') return false;
    setGroupCollapsed(group.key, !collapsedGroups.has(group.key));
    return true;
  };

  /** Есть ли хотя бы одна раскрытая (видимая строками) группа. */
  const anyExpandedGroup = (): boolean =>
    lastGroups.some((group) => !collapsedGroups.has(group.key));

  /** Есть ли свёрнутая группа. */
  const anyCollapsedGroup = (): boolean =>
    lastGroups.some((group) => collapsedGroups.has(group.key));

  /** Обновить доступность массовых кнопок под текущий режим и состояние. */
  function updateBulkButtons(filtering: boolean): void {
    collapseAllButton.disabled = filtering || lastGroups.length === 0 || !anyExpandedGroup();
    expandAllButton.disabled = filtering || !anyCollapsedGroup();
  }

  /**
   * «Свернуть все»: свёрнутость всех групп; при поиске не действует.
   * После действия фокус возвращается в поле поиска: нажатая кнопка становится
   * disabled (сворачивать больше нечего), а сфокусированный disabled-элемент
   * теряет фокус в BODY — следующая ↓ тогда не двигала бы текущую строку
   * (замечание приёмки 2026-11-28). Поиск — вход клавиатурного маршрута списка.
   */
  function collapseAllGroups(): void {
    if (query.trim() !== '' || lastGroups.length === 0) return;
    for (const group of lastGroups) collapsedGroups.add(group.key);
    applyExpansion(lastGroups, false);
    syncVisibleEntries();
    const first = lastGroups[0];
    if (first !== undefined) nav.setCurrent(first);
    searchInput.focus();
  }

  /** «Развернуть все»: снять свёрнутость всех групп; при поиске не действует. */
  function expandAllGroups(): void {
    if (query.trim() !== '') return;
    collapsedGroups.clear();
    applyExpansion(lastGroups, false);
    syncVisibleEntries();
    // Та же причина, что у «Свернуть все»: кнопка выключается — фокус в поиск.
    searchInput.focus();
  }

  const entryNodeId = (entry: EditorNavEntry): string =>
    entry.kind === 'group' ? groupOptionId(seq, entry.key) : rowNodeId(entry);

  const adapter: ListNavAdapter<EditorNavEntry> = {
    entries: () => visibleEntries,
    tokenOf: (entry) => entry.key,
    elementOf: (entry) => (entry.kind === 'group' ? headerOfGroup(entry) : elementOfRow(entry)),
    applyHighlight: (entry) => {
      for (const node of list.querySelectorAll<HTMLElement>('.shortcut-editor-row')) {
        const isCurrent =
          entry !== null && entry.kind === 'row' && node.getAttribute('data-key') === entry.key;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        node.classList.toggle('is-current', isCurrent);
      }
      // Заголовок — раскрывашка (`role=button`), поэтому «текущий» объявляется
      // `aria-current`, а не `aria-selected` (тот принадлежит строкам-опциям).
      for (const group of lastGroups) {
        const header = headerOfGroup(group);
        if (header === null) continue;
        const isCurrent = entry !== null && entry.kind === 'group' && entry.key === group.key;
        header.classList.toggle('is-current', isCurrent);
        if (isCurrent) header.setAttribute('aria-current', 'true');
        else header.removeAttribute('aria-current');
      }
      if (entry === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', entryNodeId(entry));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, а текущая
    // строка видна и объявлена `aria-activedescendant`. Исключение — фокус на
    // заголовке группы: это фокусируемая раскрывашка (WAI-ARIA disclosure), и
    // навигация не должна вытягивать фокус из неё в поиск — иначе повторный
    // Enter/Space уже не переключит группу.
    focus: () => {
      if (document.activeElement?.closest('.group-header') != null) return;
      focusNavTarget();
    },
    onActivate: (entry) => {
      // Enter на текущем заголовке сворачивает/разворачивает его группу
      // (ревизия 2026-11-28, п. 1); на строке — запрашивает назначение.
      if (entry.kind === 'group') {
        toggleGroup(entry);
        return;
      }
      (options.onRequestCapture ?? startCapture)(entry.id);
    },
    onNavKey: () => {
      // Навигационная клавиша обработана при фокусе вне поля (заголовок группы,
      // кнопка строки): маршрут набора запроса продолжается в поиске.
      focusNavTarget();
    },
    // Shift+F10/клавиша ContextMenu на текущей строке (требование 07ab244c):
    // тот же состав действий, что у кнопок строки, — меню встаёт у строки.
    // Кнопки «Записать»/«Сбросить» выведены из Tab (стандарт 6136196f, решение
    // оркестратора 2026-12-09): клавиатурный путь строки — Enter (запись) и
    // это меню (сброс).
    onMenu: (entry) => {
      if (entry.kind !== 'row') return false;
      const node = elementOfRow(entry);
      if (node === null) return false;
      const rect = node.getBoundingClientRect();
      const items: MenuItem[] = [
        menuAction(t('shortcutEditor.record'), () =>
          (options.onRequestCapture ?? startCapture)(entry.id),
        ),
      ];
      if (entry.custom) {
        items.push(menuAction(t('shortcutEditor.resetRow'), () => resetRow(entry.id)));
      }
      showMenuAt(rect.left, rect.bottom, items);
      return true;
    },
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      if (node === null) return;
      const key = node.getAttribute('data-key') ?? '';
      if (key.startsWith('action:')) {
        const row = rowsById.get(key.slice('action:'.length));
        if (row !== undefined) nav.setCurrent(row);
      } else if (key.startsWith('group:')) {
        const group = groupEntryOf(key);
        if (group !== undefined) nav.setCurrent(group);
      } else {
        return;
      }
      // Фокус после клика по строке возвращается в поле поиска (решение
      // 2026-11-28): div строки не фокусируем, иначе `focusout` снял бы контекст
      // списка и стрелки умирали бы. Заголовок группы — фокусируемая
      // раскрывашка, у неё фокус не отнимаем; вложенная кнопка (назначить,
      // сбросить) владеет фокусом сама.
      if (target.closest('.group-header') !== null) return;
      if (target.closest('button') !== null) return;
      focusNavTarget();
    },
    onCollapse: (entry, collapsed) => {
      // На свёрнутом/развёрнутом заголовке Ctrl+↑/↓ — прямая свёрнутость группы.
      if (entry.kind === 'group') {
        if (query.trim() !== '') return false;
        if (collapsed === collapsedGroups.has(entry.key)) return false;
        setGroupCollapsed(entry.key, collapsed);
        return true;
      }
      // На строке: текущая строка всегда в раскрытой группе, поэтому Ctrl+↑
      // сворачивает её группу (как свёрнутость узла дерева, стандарт b6b2821d).
      // Развернуть строкой нельзя — раскрытие делает заголовок группы
      // (клавиатурный disclosure `collapsibleSection`): событие не перехватываем.
      if (!collapsed) return false;
      // Во время поиска группы раскрыты принудительно (требование c089b880):
      // свёртка спрятала бы найденные строки, оставив навигацию по невидимым
      // узлам и `aria-activedescendant` на отсутствующем элементе. Заголовок в
      // этом режиме ведёт себя так же — отказываем, как и он.
      if (query.trim() !== '') return false;
      if (collapsedGroups.has(entry.groupKey)) return false;
      setGroupCollapsed(entry.groupKey, true);
      return true;
    },
  };

  const nav: ListNavHandle<EditorNavEntry> = createListNav<EditorNavEntry>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  /** Построить сворачиваемую группу на общем компоненте `collapsibleSection`. */
  const createGroupSection = (group: GroupModel): HTMLElement => {
    // Телом владеем мы: компонент только показывает/прячет этот узел, поэтому
    // строки не пересоздаются при повторном раскрытии (черновик и фокус целы).
    const bodyBox = div('shortcut-editor-group-body');
    // Ссылка на компонент для `onToggle`: во время поиска свёртка заголовка
    // не должна прятать найденные строки, поэтому она сразу отменяется.
    const sectionRef: { current: CollapsibleSection | null } = { current: null };
    const section = collapsibleSection({
      id: group.key,
      title: group.title,
      getCollapsed: () => collapsedGroups.has(group.key),
      onToggle: (collapsed) => {
        // Во время поиска совпадения всех групп обязаны быть видны: заголовок
        // остаётся раскрывашкой, но свёртка не прячет найденные строки.
        if (query.trim() !== '') {
          if (collapsed) sectionRef.current?.setCollapsed(false);
          return;
        }
        if (collapsed) collapsedGroups.add(group.key);
        else collapsedGroups.delete(group.key);
        syncVisibleEntries();
        // Строки свёрнутой группы ушли из навигации — текущим становится её
        // заголовок (та же сущность, что свернул пользователь).
        if (collapsed) {
          const groupEntry = groupEntryOf(group.key);
          if (groupEntry !== undefined) nav.setCurrent(groupEntry);
        }
      },
      classes: {
        root: 'shortcut-editor-group',
        header: 'group-header',
        title: 'group-title',
        caret: 'group-caret',
        body: 'shortcut-editor-group-body',
      },
      body: bodyBox,
    });
    sectionRef.current = section;
    // Заголовок-раскрывашка остаётся клавиатурным disclosure (Enter/Space из
    // каретки списка и собственный контракт `collapsibleSection`), но отдельной
    // остановкой Tab не служит (стандарт 6136196f, задача 9ccc567b): список —
    // одна остановка (поле поиска), заголовок кликабелен и фокусируем
    // программно. Он же — строка навигации: DOM-id служит целью
    // `aria-activedescendant`.
    section.header.tabIndex = -1;
    section.header.id = groupOptionId(seq, group.key);
    section.root.setAttribute('role', 'group');
    section.root.setAttribute('aria-label', group.title);
    groupRecords.set(section.root, {
      section,
      body: bodyBox,
      title: section.header.querySelector<HTMLElement>('.group-title'),
      header: section.header,
    });
    return section.root;
  };

  const updateGroupNode = (node: HTMLElement, group: GroupModel): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    if (record.title !== null) record.title.textContent = group.title;
    node.setAttribute('aria-label', group.title);
  };

  /** Наполнить тело группы строками действий. */
  const renderGroupBody = (group: GroupModel, node: HTMLElement): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    reconcileKeyed<RowModel>(record.body, group.rows, {
      key: (row) => row.key,
      build: (row) => renderRow(row),
      update: (rowNode, row) => updateRowNode(rowNode, row),
      equals: () => false,
    });
  };

  const renderRow = (row: RowModel): HTMLElement => {
    // Контейнер — одна nav-строка из ДВУХ визуальных строк (ревизия
    // 2026-11-28, п. 2): выделение живёт здесь, обе строки подсвечиваются вместе.
    const node = div('shortcut-editor-row');
    // `data-key` строке ставит `reconcileKeyed` по ключу модели — вручную не
    // дублируем, чтобы адрес строки задавался одним местом.
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    node.id = rowNodeId(row);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    // Первая строка: название, основная комбинация и кнопки.
    const mainLine = div('form-row shortcut-editor-main');
    const title = span(row.title, 'shortcut-editor-title');
    title.dataset['title'] = '';
    title.title = row.title;
    const main = span('', 'shortcut-editor-chord');
    main.dataset['chords'] = '';
    mainLine.append(title, main);

    const record = uiButton({
      label: t('shortcutEditor.record'),
      role: 'secondary',
      size: 's',
      onClick: () => (options.onRequestCapture ?? startCapture)(row.id),
    });
    record.dataset['record'] = row.id;
    const reset = iconButton({
      icon: renderIcon('rotate-ccw'),
      title: t('shortcutEditor.resetRow'),
      role: 'ghost',
      size: 's',
      disabled: !row.custom,
      onClick: () => resetRow(row.id),
    });
    reset.dataset['reset'] = row.id;
    // Операции строки — не отдельные остановки Tab (стандарт 6136196f, решение
    // оркестратора 2026-12-09): список — одна остановка (поле поиска), Enter на
    // строке назначает сочетание, «Сбросить» доступен меню строки (Shift+F10).
    record.tabIndex = -1;
    reset.tabIndex = -1;
    mainLine.append(record, reset);

    // Вторая строка — «также: …» мелким шрифтом; отдельный узел, поэтому
    // подпись комбинации не склеивается с ней (п. 2: `Ctrl++` + `также`).
    const also = span('', 'shortcut-editor-also');
    also.dataset['also'] = '';
    // Третья строка — пометки затенения (требование e4e6f170): отдельный узел
    // под «также», чтобы перекрытие не смешивалось с набором сочетаний.
    const shadow = div('shortcut-editor-shadow');
    shadow.dataset['shadow'] = '';
    node.append(mainLine, also, shadow);

    updateChords(node, row);
    updateShadow(node, row);
    return node;
  };

  /**
   * Текст сочетаний: основная — «не назначено» приглушено, пользовательская
   * жирным; остальные варианты набора — отдельной подстрокой «также: …».
   */
  function updateChords(container: HTMLElement, row: RowModel): void {
    const main = container.querySelector<HTMLElement>('[data-chords]');
    if (main !== null) {
      main.textContent = row.main === '' ? t('shortcutEditor.chord.none') : row.main;
      main.classList.toggle('muted', row.main === '');
      main.classList.toggle('shortcut-editor-chord--custom', row.custom);
    }
    const also = container.querySelector<HTMLElement>('[data-also]');
    if (also !== null) {
      const text =
        row.also.length === 0 ? '' : `${t('shortcutEditor.also')} ${row.also.join(', ')}`;
      also.textContent = text;
      also.hidden = text === '';
      also.title = text;
    }
  }

  /**
   * Пометки затенения — отдельная строка мелким шрифтом (требование
   * `e4e6f170`): текст, а не только цвет, поэтому состояние читается и без
   * цветового восприятия. Нет затенений — узел скрыт.
   */
  function updateShadow(container: HTMLElement, row: RowModel): void {
    const box = container.querySelector<HTMLElement>('[data-shadow]');
    if (box === null) return;
    box.replaceChildren(
      ...row.shadowNotes.map((note) => span(note, 'shortcut-editor-shadow-line')),
    );
    box.hidden = row.shadowNotes.length === 0;
  }

  const updateRowNode = (node: HTMLElement, row: RowModel): void => {
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) {
      title.textContent = row.title;
      title.title = row.title;
    }
    updateChords(node, row);
    updateShadow(node, row);
    const record = node.querySelector<HTMLButtonElement>('[data-record]');
    if (record !== null) record.textContent = t('shortcutEditor.record');
    const reset = node.querySelector<HTMLButtonElement>('[data-reset]');
    if (reset !== null) {
      reset.disabled = !row.custom;
      const resetTitle = t('shortcutEditor.resetRow');
      reset.title = resetTitle;
      reset.setAttribute('aria-label', resetTitle);
    }
    node.setAttribute('aria-selected', 'false');
  };

  function currentEntry(): EditorNavEntry | null {
    return nav.current();
  }

  function render(): void {
    const model = buildModel(query, draft, platform);
    lastGroups = model.groups;
    reconcileKeyed<GroupModel>(list, model.groups, {
      key: (group) => group.key,
      build: (group) => createGroupSection(group),
      update: (node, group) => updateGroupNode(node, group),
      // Подпись группы зависит от языка, строка — от черновика: обновляем
      // каждую группу, структурного равенства недостаточно.
      equals: () => false,
    });
    for (const group of model.groups) {
      const node = groupNode(group.key);
      if (node !== null) renderGroupBody(group, node);
    }
    const filtering = query.trim() !== '';
    // При поиске все совпадения обязаны быть видны — группы раскрываем.
    applyExpansion(model.groups, filtering);
    visibleEntries = visibleEntriesOf(model.groups, collapsedGroups, filtering);
    rowsById.clear();
    for (const entry of visibleEntries) {
      if (entry.kind === 'row') rowsById.set(entry.id, entry);
    }

    searchInput.setAttribute('aria-expanded', visibleEntries.length > 0 ? 'true' : 'false');
    // Пустой результат — это пустая ПОСЛЕДОВАТЕЛЬНОСТЬ навигации; свёрнутые
    // группы оставляют свои заголовки, поэтому список не «пуст».
    if (visibleEntries.length === 0) {
      emptyHost.classList.remove('hidden');
      emptyHost.replaceChildren(
        emptyState({
          title: t('shortcutEditor.emptyTitle'),
          hint: t('shortcutEditor.emptyHint'),
        }),
      );
    } else {
      emptyHost.classList.add('hidden');
      emptyHost.replaceChildren();
    }

    const before = currentEntry();
    nav.refresh();
    if (visibleEntries.length > 0 && nav.current() === null) {
      const target =
        (before !== null ? visibleEntries.find((entry) => entry.key === before.key) : undefined) ??
        visibleEntries[0];
      nav.setCurrent(target ?? null);
    }
    updateBulkButtons(filtering);
  }

  /**
   * Фокус и подсветка строки действия (публичный вход с id, требование
   * `27dbcb55`): поиск очищается, свёрнутая группа действия разворачивается.
   * Неизвестный или чужой id (действия нет в реестре либо оно не выводится)
   * трактуется как обычное открытие — фокус просто в поиске, ошибки нет.
   */
  function focusAction(actionId: string | undefined): void {
    if (closed) return;
    const target = actionId === undefined ? undefined : editorRowOf(actionId);
    if (target === undefined) {
      focusNavTarget();
      return;
    }
    query = '';
    searchInput.value = '';
    collapsedGroups.delete(target.groupKey);
    render();
    const row = rowsById.get(target.id);
    if (row !== undefined) nav.setCurrent(row);
    focusNavTarget();
  }

  const unbindSearchNav = bindSearchNav(searchInput, {
    handleKey: (key, modifiers) => nav.handleKey(key, modifiers),
  });

  /**
   * Диалог записи поверх редактора (решение заказчика 2026-11-29; ревизия
   * 2026-12-05): единый механизм `openShortcutCapture`, назначение уходит в
   * ЧЕРНОВИК, сохранение — кнопкой «Сохранить». Главный диалог остаётся под
   * ним; Esc закрывает только верхний слой.
   */
  function startCapture(actionId: string): void {
    if (closed || saving) return;
    closeCapture = openShortcutCapture({
      actionId,
      onApply: (chord) => assignDraftChord(actionId, chord),
    });
  }

  /**
   * Применить назначенное сочетание к черновику. Свободно — сразу; занято
   * переопределением другого действия — подтверждение перезаписи (прежний
   * владелец теряет запись и возвращается к умолчанию); занято УМОЛЧАНИЕМ
   * владельца — отказ с объяснением (перезапись не поможет, требование
   * `8d138bf5`); отказ показывается в футере диалога записи, который остаётся
   * открытым. Сами правила занятости — из реестра (`planAssignment`).
   */
  async function assignDraftChord(
    actionId: string,
    chord: string,
  ): Promise<ShortcutCaptureOutcome> {
    const plan = planAssignment(actionId, chord, draft);
    if (plan === null) return 'cancelled';
    const label = formatChord(chord, platform);
    if (plan.blocking.length > 0) {
      const blocking = plan.blocking.map(actionTitleOf).join(', ');
      return { blocked: t('shortcutEditor.conflict.blocked', [label, blocking]) };
    }
    if (plan.owners.length === 0) {
      draft = plan.next ?? draft;
      errorLine.clear();
      render();
      return 'applied';
    }
    errorLine.clear();
    const names = plan.owners.map(actionTitleOf).join(', ');
    const confirmed = await confirmDialog(
      t('shortcutEditor.conflict.title'),
      t('shortcutEditor.conflict.message', [label, names]),
      false,
      t('shortcutEditor.conflict.overwrite'),
    );
    if (closed) return 'cancelled';
    if (!confirmed) return 'cancelled';
    const confirmedPlan = planAssignment(actionId, chord, draft);
    if (confirmedPlan === null || confirmedPlan.next === null) {
      return { blocked: t('shortcutEditor.conflict.blocked', [label, names]) };
    }
    draft = confirmedPlan.next;
    errorLine.clear();
    render();
    return 'applied';
  }

  /**
   * Сохранение черновика. Перехватчик вызывающего (тесты, встраивание) главнее;
   * штатно — ПОЛНАЯ карта через общий слой `saveKeymapOverrides`: редактор не
   * собирает значение ключа, не делает PUT и не обращается к `localStorage`
   * (требование `941cc289`). При ошибке — строка в футере, черновик цел.
   */
  async function saveDraft(close: () => void): Promise<void> {
    if (saving) return;
    if (options.onSave !== undefined) {
      options.onSave({ ...draft }, close);
      return;
    }
    saving = true;
    errorLine.clear();
    try {
      await commitOverrides(draft);
      notice(t('shortcutEditor.saved'), 'success');
      close();
    } catch (error) {
      errorLine.show(operationErrorText(error));
    } finally {
      saving = false;
    }
  }

  /** Управление открытым редактором; `close` заполняется после `showDialog`. */
  const handle: EditorHandle = { focusAction, close: () => {} };

  // Поздний ответ Keyboard API: подписи строк уточняются на месте (задача
  // ddaec9b0). Модель пересобирается из того же черновика и запроса, фокус и
  // раскрытие групп не сбрасываются; поле открытого диалога записи подпись
  // уточняет само (своя подписка в `openShortcutCapture`).
  const unbindLayoutReady = onChordLabelLayoutReady(() => {
    if (closed) return;
    render();
  });

  const closeSelf = showDialog({
    title: () => t('shortcutEditor.title'),
    size: 'l',
    fixedHeight: true,
    // Повторный вход (действие, меню, палитра) поднимает открытый диалог:
    // второй экземпляр не создаётся (требование 27dbcb55).
    dedupeKey: EDITOR_DIALOG_KEY,
    body,
    footerError: errorLine,
    buttons: [
      {
        label: () => t('shortcutEditor.resetAll'),
        keepOpen: true,
        onClick: () => {
          if (saving) return;
          draft = {};
          errorLine.clear();
          render();
        },
      },
      { label: () => t('actions.cancel') },
      {
        label: () => t('actions.save'),
        primary: true,
        keepOpen: true,
        onClick: (close) => void saveDraft(close),
      },
    ],
    dirty: {
      isDirty: () => !sameDraft(draft, initial),
      save: (close) => void saveDraft(close),
    },
    onLangChange: () => {
      searchInput.placeholder = t('shortcutEditor.search');
      searchInput.setAttribute('aria-label', t('shortcutEditor.search'));
      list.setAttribute('aria-label', t('shortcutEditor.list'));
      // Массовые кнопки не пересоздаются отрисовкой — подписи обновляем здесь.
      collapseAllButton.textContent = t('shortcutEditor.collapseAll');
      expandAllButton.textContent = t('shortcutEditor.expandAll');
      render();
    },
    onClose: () => {
      closed = true;
      if (activeEditor === handle) activeEditor = null;
      // Диалог записи — отдельный слой: закрытие редактора снимает и его.
      closeCapture?.();
      closeCapture = null;
      unbindLayoutReady();
      unbindSearchNav();
      nav.destroy();
    },
  });

  /** Закрытие диалога, возвращаемое публичным входом; идемпотентно. */
  handle.close = () => {
    if (!closed) closeSelf();
  };
  activeEditor = handle;

  // Платформа приходит из main уже после первого кадра: до ответа показываем
  // Ctrl-форму, после — перерисовываем на платформенную (Meta на macOS).
  void loadClientPlatform().then((value) => {
    if (closed || value === '' || value === platform) return;
    platform = value;
    render();
  });

  render();
  // Начальный фокус — в поиск; с id действия — на его строке (группа
  // развёрнута, поиск очищен).
  focusAction(options.actionId);
  return handle.close;
}
