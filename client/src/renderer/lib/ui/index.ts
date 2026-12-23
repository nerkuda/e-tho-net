/**
 * `lib/ui` — фасады дизайн-системы клиента (компонент f3979068, ADR
 * «Основа lib/ui: готовые Web Components за фасадами», задача 95dd50b9).
 *
 * Единственная точка доступа экранов и модулей рендерера к готовым Web
 * Components. Голые `wa-*`-элементы вне фасадов запрещены — экраны обязаны
 * ходить через модули-фасады этого каталога.
 *
 * Сейчас это каркас: импорт модуля регистрирует вендорские компоненты и
 * подключает карту маппинга токенов ETN → `--wa-*` (`./register.ts`).
 * Фасады (кнопки, поля, переключатели, вкладки, тосты, тултипы, деревья,
 * свёртки, сплиттеры) добавляются задачами этапа 2 и реэкспортируются
 * отсюда.
 */

import './register.js';

// Словарь кнопок — единственный API кнопок клиента (задача 56f1dcb2).
export {
  BUTTON_CLASS,
  BUTTON_ACTIVE_CLASS,
  BUTTON_LABEL_CLASS,
  uiButton,
  iconButton,
  setButtonActive,
} from './button.js';
export type { ButtonRole, ButtonSize, ButtonOptions, IconButtonOptions } from './button.js';

// Вкладки — единый механизм вкладок диалогов и экранов (задача a57e7998).
export { uiTabs } from './tabs.js';
export type { TabSpec, TabsOptions, TabsHandle } from './tabs.js';

// Сворачиваемые группы — единый компонент секций (задача a57e7998).
export { collapsibleSection } from './collapsible.js';
export type { CollapsibleSpec, CollapsibleSection, CollapsibleClasses } from './collapsible.js';

// Вложенный контрол внутри контейнера с собственной клавиатурой (требование
// 0d64d860): общее правило disclosure-заголовка и фабрики облачка мысли.
export { isControlNode, isFromNestedControl } from './nested-control.js';

// Сообщения и строки ошибок — единственный вид строк ошибок клиента
// (задача e20761c2, требование 397c5a56).
export {
  ERROR_LINE_CLASS,
  FIELD_ERROR_CLASS,
  FOOTER_ERROR_CLASS,
  ERROR_LINE_LINK_CLASS,
  errorLine,
  errorParagraph,
  fieldError,
  operationError,
  operationErrorText,
  setStatusText,
  footerErrorLine,
  isFooterErrorLine,
} from './messages.js';
export type { ErrorAddress, FooterErrorLine } from './messages.js';

// Поле ввода — единый фасад (задача f351b894, требование e64083b5).
export {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FIELD_HINT_CLASS,
  FIELD_COUNTER_CLASS,
  FIELD_LENGTH_CLASS,
  FIELD_LENGTH_MARK_CLASS,
  FIELD_CONTROL_CLASS,
  FIELD_MULTILINE_CLASS,
  FIELD_DISABLED_CLASS,
  FIELD_CLEARABLE_CLASS,
  FIELD_CLEAR_BTN_CLASS,
  fieldInput,
  fieldTextarea,
  fieldSelect,
  fieldRow,
  fieldLengthHint,
  wrapClearable,
  setFieldDisabled,
} from './field.js';
export type {
  FieldInputType,
  FieldControlOptions,
  FieldInputOptions,
  FieldTextareaOptions,
  FieldSelectOption,
  FieldSelectOptions,
  FieldRowOptions,
  FieldLengthHintOptions,
  FieldLengthHintHandle,
} from './field.js';

// Строка-переключатель (флажок / радиокнопка) — единый фасад.
export {
  CHOICE_ROW_CLASS,
  CHOICE_GROUP_CLASS,
  CHOICE_ROW_LABEL_CLASS,
  choiceRow,
  checkboxRow,
  radioRow,
  choiceControl,
  choiceGroup,
} from './choice-row.js';
export type {
  ChoiceKind,
  ChoiceRowOptions,
  ChoiceRowHandle,
  ChoiceControlOptions,
} from './choice-row.js';

// Сегментный переключатель — ряд взаимоисключающих кнопок.
export { SEGMENTED_CLASS, segmentedControl } from './segmented.js';
export type { SegmentSpec, SegmentedOptions, SegmentedHandle } from './segmented.js';

// Тумблер (кнопка с состоянием «нажато»).
export { TOGGLE_CLASS, TOGGLE_GROUP_CLASS, toggleButton } from './toggle.js';
export type { ToggleVariant, ToggleOptions, ToggleHandle } from './toggle.js';

// Бейдж — метка/счётчик.
export { BADGE_CLASS, badge, setBadgeText } from './badge.js';
export type { BadgeTone, BadgeKind, BadgeOptions } from './badge.js';

// Поле пути к файлу — «поле + Обзор…».
export { filePathField } from './file-path-field.js';
export type { FilePathFieldOptions, FilePathFieldHandle } from './file-path-field.js';

// Поле цвета — picker (+ hex).
export { COLOR_PICKER_CLASS, COLOR_HEX_CLASS, colorField } from './color-field.js';
export type { ColorFieldOptions, ColorFieldHandle } from './color-field.js';

// Всплывающая панель — общая механика поповеров (задача dd1f47d4,
// требование f74f1aae): единый вид, позиционирование у якоря/курсора,
// закрытие кликом вне / Escape / прокруткой / потерей фокуса. Движки
// (Ctrl+hover-предпросмотр, лупа изображений) — потребители компонента.
export {
  POPOVER_CLASS,
  POPOVER_HEAD_CLASS,
  POPOVER_BODY_CLASS,
  POPOVER_MARGIN,
  POPOVER_GAP,
  POPOVER_CURSOR_GAP,
  placeUnderAnchor,
  placeAtCursor,
  openPopover,
  watchOutsideTap,
  isInsidePopover,
} from './popover.js';
export type {
  RectLike,
  SizeLike,
  PointLike,
  AnchorPlacement,
  PointPlacement,
  PopoverContent,
  PopoverAnchor,
  PopoverOptions,
  PopoverHandle,
} from './popover.js';

// Оболочка комментария — единый каркас просмотра/правки (задача 9cb87c42,
// требование 24ca6770): рамка, панель действий, тело-поле markdown, состояния
// загрузки/пустоты/ошибки и режим «просмотр / правка» в `data-mode`.
export {
  COMMENT_CLASS,
  COMMENT_HEAD_CLASS,
  COMMENT_TOOLS_CLASS,
  COMMENT_BODY_CLASS,
  COMMENT_FOOT_CLASS,
  COMMENT_STATE_CLASS,
  COMMENT_FILL_CLASS,
  COMMENT_SCROLL_CLASS,
  commentShell,
} from './comment.js';
export type {
  CommentMode,
  CommentVariant,
  CommentState,
  CommentShellOptions,
  CommentShell,
} from './comment.js';

// Сплиттер — единый разделитель/ресайзер (задача 50f57b82, инвентаризация
// 3fc7c54d — раздел «Splitter»): жизненный цикл pointer-drag и гриф живут
// здесь, ось/знак/min/max/персист задаёт владелец.
export {
  SPLITTER_CLASS,
  SPLITTER_GRIP_CLASS,
  GRIP_GLYPH,
  splitterElement,
  wireSplitter,
  uiSplitter,
} from './splitter.js';
export type {
  SplitterAxis,
  SplitterSign,
  SplitterLimit,
  SplitterPlan,
  SplitterDragOptions,
  SplitterOptions,
} from './splitter.js';

// Реактивная основа списков — селекторы поверх store (задача 60fcc702,
// требование 628d33ee, компонент ebe5e19f). Не вендорский фасад, а слой
// состояния для будущего табличного фасада; реэкспортируется здесь по
// barrel-дисциплине `lib/ui` (сторож guard-ui-facades).
export { select, selectMany, deepEqual } from './state.js';
export type { StateSelector, SelectOptions } from './state.js';

// Единая таблица списков — фасад над Vaadin Grid (задача dad2b029,
// требование 93115633, компонент 88111458). Единственный разрешённый способ
// сборки списков в рендерере (сторож guard-ui-tables).
export {
  TABLE_CLASS,
  TABLE_EMPTY_CLASS,
  TABLE_CELL_EMPTY_CLASS,
  TABLE_CELL_CLASS,
  TABLE_CELL_CURRENT_CLASS,
  TABLE_FOCUSABLE_CLASS,
  TABLE_FOCUSABLE_CURRENT_CLASS,
  TABLE_ROW_KEY_ATTR,
  TABLE_EMPTY_CELL,
  NO_SORT,
  cycleSort,
  sortRows,
  nextRowIndex,
  isNavKey,
  escapeTsvCell,
  cellText,
  rowsToTsv,
  createTable,
} from './table.js';
export type {
  SortDir,
  SortState,
  SortMode,
  NavMode,
  NavKey,
  CellCursor,
  CellContext,
  TableColumn,
  TableSpec,
  TableHandle,
} from './table.js';

// Адаптер таблицы к вендорскому Vaadin Grid (задача dad2b029): контракт
// `GridTableAdapter` (стаб в тестах) и реализация поверх `vaadin-grid`.
export { vaadinGridAdapter } from './table-grid.js';
export type { GridColumnSpec, GridTableAdapter, GridPoint } from './table-grid.js';

// Общее ЯДРО клавиатурной навигации таблиц и списков (ADR fadf99e0,
// требование 93115633, задача 7893e429): какие клавиши, границы, Home/End,
// PgUp/PgDn, поведение без выделения, отсечка полей ввода. Правила живут
// только здесь — применяются сразу ко всем таблицам и спискам.
export {
  NAV_KEY_ACTIONS,
  resolveNavAction,
  isReorderAction,
  nextNavIndex,
  listTargetIndex,
  isEditingTarget,
} from './nav-core.js';
export type { NavAction, NavKeyModifiers, NavIndexOptions } from './nav-core.js';

// Порядок обхода Tab (работа 0d842b67): общий список табулируемых остановок и
// ближайшая остановка за пределами контейнера — для каркаса диалога и roving-списка.
export { collectFocusables, isFocusableNode, tabStopOutside } from './tab-order.js';

// Мост «поле поиска → навигация списка» (ошибка 58981cf5, стандарт b6b2821d):
// ↑/↓/Enter из первой строки поиска исполняет штатный обработчик списка.
// Второго разбора клавиш не заводить — правила остаются в nav-core/фасадах.
export { SEARCH_NAV_CONTEXT_ID, SEARCH_NAV_KEYS, bindSearchNav } from './search-nav.js';
export type { SearchNavTarget } from './search-nav.js';

// Шов активации контейнеров каретки (задача d4286655, требование 1a4dbd86):
// F2 исполняет то же действие, что Enter контейнера; вход в панель
// восстанавливает позицию roving после перерисовки.
export {
  activateNavAt,
  navRovingAt,
  registerNavActivation,
  restoreNavRoving,
  unregisterNavActivation,
} from './nav-activation.js';
export type { NavActivate, NavRovingHooks } from './nav-activation.js';

// Навигационная каретка — «текущий элемент окна» (ТП «Навигационная модель»,
// ADR d99c9d78, element c2e1a8d5, задача 5246bd93): единственный владелец
// понятия «на этот элемент применятся клавиши». Одна каретка на окно, две
// механики (roving tabindex / aria-activedescendant), один класс рамки и
// персист позиции per-контейнер колбэками владельца. Клавиш не заводит —
// правила остаются в nav-core.ts.
export {
  CARET_FRAME_CLASS,
  applyCaretFrame,
  clearCaret,
  currentCaret,
  currentElementInternals,
  firstCaretKey,
  getCurrent,
  onCaretChange,
  registerCaretContainer,
  releaseCaret,
  restoreCaret,
  setCurrent,
  unregisterCaretContainer,
} from './current-element.js';
export type {
  CaretContainerOptions,
  CaretKey,
  CaretListener,
  CaretMechanic,
  CaretPersist,
  CaretPosition,
  SetCurrentOptions,
} from './current-element.js';

// Индикатор масштаба полотна — общий помощник для карты и «Структур мыслей»
// (задача 62ad518e): значок лупы и проценты, вид `.ui-zoom`.
export {
  ZOOM_INDICATOR_CLASS,
  zoomIndicator,
  setZoomIndicator,
} from './zoom-indicator.js';

// Панельное дерево рабочего стола (ТП 5, ADR 5480424c, элемент af1b8485,
// задача 59271539): единственный владелец понятия «панель экрана» — регионы с
// подписью, pre-order обход с циклом в пределах объявленного экрана, цель входа
// через каретку `current-element.ts`, заголовок-кнопка у сворачиваемых панелей.
// Клавиш не перехватывает: F6/Shift+F6 — действия реестра, исполняет диспетчер.
export {
  UI_PANEL_CLASS,
  UI_PANEL_HEADER_CLASS,
  activePanel,
  canJumpToPanel,
  declarePanel,
  filterPanelsJumpAvailable,
  hasPanels,
  jumpToFilterPanels,
  jumpToPanel,
  nextPanel,
  onPanelEnter,
  panelNavInternals,
  panelOrder,
  prevPanel,
  registerFilterPanelsControl,
  removePanel,
} from './panel-nav.js';
export type {
  FilterPanelsControl,
  PanelHandle,
  PanelId,
  PanelSpec,
  PanelTarget,
} from './panel-nav.js';

// Рамка области-источника — декоративное кольцо поверх затемнения модального
// диалога (задача b6f37215): элемент живёт в подложке диалога между фоном и
// окном, геометрия — прямоугольник запомненного контейнера, пересчёт на resize.
// Не панельная рамка и не рамка каретки — свои классы у `panel-nav.ts` и
// `current-element.ts`.
export { SOURCE_FRAME_CLASS, mountSourceFrame, sourceFrameRect } from './source-frame.js';
export type { SourceFrameHandle, SourceFrameRect } from './source-frame.js';

// Стрелки горизонтальной полосы кнопок (решение заказчика 2026-11-28, задача
// 02a99e32): ←/→ ходят по кнопкам полосы, ↓ на кнопке-меню раскрывает меню.
// Клавиши — записи реестра `STRIP_ACTION_DEFS`; своих `keydown` нет.
export { bindStripNav } from './strip-nav.js';
export type { StripNavSpec } from './strip-nav.js';

// Диапазонный ползунок — единый фасад (задача ea1b5f14): владелец задаёт
// границы/шаг/начальное значение и обработчики, фасад владеет разметкой, ARIA
// и показом текущего значения. Своих `<input type="range">` в экранах нет —
// за этим следит сторож `guard-ui-slider`.
export { SLIDER_CLASS, uiSlider } from './slider.js';
export type { SliderOptions, SliderHandle } from './slider.js';

// Полоса прогресса — единый фасад (задача 423a4288, Q17 техпроекта
// 6d4161de-1751-4a9a-992d-4042c55c07e1): владелец задаёт доступное имя,
// границы и значение; разметка, ARIA (progressbar/aria-valuenow) и движение
// неопределённого хода живут здесь. Своих `role="progressbar"` в экранах нет —
// за этим следит сторож `guard-ui-progress-bar`.
export {
  PROGRESS_BAR_CLASS,
  PROGRESS_BAR_FILL_CLASS,
  PROGRESS_BAR_INDETERMINATE_CLASS,
  progressBar,
} from './progress-bar.js';
export type { ProgressBarOptions, ProgressBarHandle } from './progress-bar.js';

// Общий КОМПОНЕНТ СПИСКА (ADR fadf99e0, требование 93115633, задача 7893e429):
// навигация списков (лента «Дневника», библиотека «Публикаций») через общее
// ядро. Разметку caller рисует keyed-сверкой; компонент отдаёт адаптеру
// выделение по ключу, прокрутку и фокус.
export {
  createListNav,
  LIST_CONTENT_CHANGED_EVENT,
  notifyListContentChanged,
} from './list.js';
export type {
  ListNavAdapter,
  ListNavOptions,
  ListNavSetOptions,
  ListNavHandle,
  ListNavKeyEvent,
  ListNavClickEvent,
} from './list.js';

// Сортируемый список (задача d13fd645): общий drag-фасад ручного порядка над
// компонентом списка — pointer-драг, клон-призрак, линии вставки, авто-скролл
// и клавиатурный сдвиг Alt+↑/↓. Drag-логика живёт только здесь (сторож
// guard-drag-list), а не в экранах.
export {
  DRAG_HANDLE_CLASS,
  DRAG_ITEM_CLASS,
  DRAG_ACTIVE_CLASS,
  DRAG_OVER_BEFORE_CLASS,
  DRAG_OVER_AFTER_CLASS,
  DRAG_GHOST_CLASS,
  DRAG_HANDLE_GLYPH,
  DRAG_THRESHOLD,
  AUTO_SCROLL_STEP,
  AUTO_SCROLL_EDGE,
  dragHandle,
  createDragList,
} from './drag-list.js';
export type {
  DragListItem,
  DragListAdapter,
  DragListNav,
  DragListOptions,
  DragListHandle,
} from './drag-list.js';

// Кросс-групповой перенос узлов дерева (задача 31b228f0, ADR 442e7ff5):
// pointer-канал с целью «группа + индекс вставки», Shift-копированием и
// Escape-отменой. Drag-логика — только здесь; фильтры передают пути/ключи.
export {
  DRAG_TREE_OVER_EMPTY_CLASS,
  createDragTree,
  resolveDragTreeRowTarget,
} from './drag-tree.js';
export type {
  DragTreeItem,
  DragTreeAdapter,
  DragTreeTarget,
  DragTreeResolveRequest,
  DragTreeDropEvent,
  DragTreeDropPosition,
  DragTreeModifiers,
  DragTreeOptions,
  DragTreeHandle,
  DragTreeRow,
  DragTreeRowTarget,
} from './drag-tree.js';

// Единое дерево списков — общий рендер строк над типом-деревом данных
// (задача d1c15a2d, требование 0086037c, компонент 24a05c95). Единственный
// разрешённый способ сборки деревьев типов в рендерере (сторож guard-ui-tree).
export {
  TREE_CLASS,
  TREE_ROW_CLASS,
  TREE_ROW_CURRENT_CLASS,
  TREE_CARET_CLASS,
  TREE_CHECK_CLASS,
  TREE_CONTENT_CLASS,
  TREE_CELL_CLASS,
  TREE_HEAD_CLASS,
  TREE_EMPTY_CLASS,
  TREE_COUNT_CLASS,
  TREE_CARET_OPEN,
  TREE_CARET_CLOSED,
  treeChildIds,
  treeChildCounts,
  treeDepthOf,
  treeFilterKeepIds,
  treeVisibleIds,
  createTree,
} from './tree.js';
export type { TreeItem, TreeRowContext, TreeColumn, TreeOptions, TreeHandle } from './tree.js';

// Generic-чип-лист — чипы выбранных значений с крестиком снятия и поле
// добавления (требование d1cd2095). Значения и подписи даёт владелец;
// чипы-облачка сущностей остаются у `lib/entity-picker.ts`.
export {
  CHIP_LIST_CLASS,
  CHIP_CLASS,
  CHIP_REMOVE_CLASS,
  CHIP_LIST_ADD_CLASS,
  CHIP_LIST_EMPTY_CLASS,
  chipList,
} from './chip-list.js';
export type { ChipListOption, ChipListOptions, ChipListHandle } from './chip-list.js';

// Облачко публикации — прямые углы, значок-книга, контекстное меню и крестик
// снятия владельца (замечание Б2 приёмки b02ef1cf). Единственное место показа
// облачка публикации.
export {
  PUBLICATION_CLOUD_CLASS,
  PUBLICATION_CLOUD_ICON_CLASS,
  PUBLICATION_CLOUD_TITLE_CLASS,
  PUBLICATION_CLOUD_REMOVE_CLASS,
  PUBLICATION_CLOUD_CONTAINER_CLASS,
  createPublicationCloud,
} from './publication-cloud.js';
export type {
  PublicationCloudInput,
  PublicationCloudOptions,
  PublicationCloudLabels,
  PublicationCloudActions,
} from './publication-cloud.js';

// Состояния списков и панелей — пустое состояние с подсказкой и точкой входа
// к действию, загрузка и ошибка (задача d7b7c367, требование e514768f).
// Единственный разрешённый способ показать «пусто/грузлю/ошибка» в списках,
// таблицах и панелях (сторож guard-ui-empty-state).
export {
  EMPTY_STATE_CLASS,
  EMPTY_STATE_TITLE_CLASS,
  EMPTY_STATE_HINT_CLASS,
  EMPTY_STATE_ACTION_CLASS,
  LOADING_STATE_CLASS,
  ERROR_STATE_CLASS,
  emptyState,
  loadingState,
  errorState,
} from './empty-state.js';
export type { StateAction, EmptyStateOptions } from './empty-state.js';

// Фасад иконок — единственный доступ к библиотеке Lucide (задача 6d8db38b,
// ADR bd224643, требование e52d249e): рендер значка обвязки, полный каталог
// имён библиотеки (лениво) и поиск по нему. Прямой импорт `lucide` вне этого
// фасада запрещён.
export {
  ICON_CLASS,
  ICON_NAMES,
  svgIcon,
  renderIcon,
  renderIconNode,
  isIconName,
  iconNameFromExport,
  buildIconCatalog,
  loadIconCatalog,
  searchIconCatalog,
  iconAliases,
  renderLibraryIcon,
} from './icon.js';
export type { IconName, IconOptions, IconCatalog } from './icon.js';

// Дефолтная иконка мысли — встроенное облачко (задача 26006db4): собственный
// inline-SVG значка (форма v1), которым фолбэкается отсутствующая иконка мысли
// вместо эмодзи 💭. Цвет — приглушённый серый токен `--text-dim` (задача
// 54c82d64), размер — от контекста.
export {
  renderDefaultThoughtIcon,
  THOUGHT_DEFAULT_ICON_STROKE,
  THOUGHT_DEFAULT_ICON_VIEW_BOX,
} from './thought-default-icon.js';

// Якорь возврата клавиатурного фокуса — общий атрибут обоих фасадов списков
// (дерева и таблицы) для правила 10 требования 11ddd910 (ошибка 28d69bc6).
export { FOCUS_ANCHOR_ATTR, FOCUS_ANCHOR_SELECTOR } from './focus-anchor.js';

// Сохранение позиции прокрутки при пересборке списка — общий модуль дизайн-
// системы (задача 3bfef1f7, уровень 1 тех.проекта 1d48df6d): якорь по ключу
// строки вместо простого `scrollTop`. Остаётся для списков, пересборка которых
// легитимна; для keyed-списков прокрутку удерживает сама identity узлов.
export { preserveScroll } from './scroll-anchor.js';

// Keyed-обновление списков — примитив инкрементального рендера (задача
// 6952c619, уровень 2 тех.проекта 1d48df6d): сверка набора узлов с массивом
// по ключу без пересоздания неизменных элементов; статистика — вход для FLIP.
export { DEFAULT_KEY_ATTR, reconcileKeyed } from './keyed-list.js';
export type { KeyedRenderSpec, KeyedReconcileStats } from './keyed-list.js';

// Панель «Задачи и напоминания» над лентой «Дневника» (0.16.1, задача
// 64f7976a; элементы f76ed829/15f8ea2f/498f23e0): группы задач и напоминаний,
// секции, счётчики, команды строки/группы и подсветка «Обновить». Вид —
// `task-panel.css`, правила — модель `task-panel-model.ts`.
export {
  TASK_PANEL_CLASS,
  TASK_PANEL_GROUP_CLASS,
  TASK_PANEL_SECTION_CLASS,
  TASK_PANEL_SUBGROUP_CLASS,
  TASK_PANEL_ROW_CLASS,
  TASK_PANEL_ROW_STALE_CLASS,
  REMINDER_PANEL_ROW_CLASS,
  mountTaskPanel,
  shiftIso,
} from './task-panel.js';
export type {
  TaskPanelView,
  TaskPanelHandle,
  TaskPanelActions,
  TaskPanelSectionView,
  TaskPanelSubgroupView,
  ReminderPanelSectionView,
  TaskRowCommand,
  TaskShift,
  ReminderRowAction,
} from './task-panel.js';

// Модель панели задач и напоминаний — чистые правила секций, счётчиков и
// признака «строка устарела» (0e85b66e). Группировки по порогам больше нет
// (уточнение 2026-11-18, задача cfb8cb72, пункт 6).
export {
  shiftDay,
  taskRowKey,
  taskRowIsStale,
  taskRowView,
  taskCounters,
  panelNeedsRefresh,
  reminderRowKey,
  reminderPanelRows,
} from './task-panel-model.js';
export type { PanelGroupable, TaskPanelRow, ReminderPanelRow } from './task-panel-model.js';

// Единая компонента списка задач (0.16.1, задача 7446eb25): общий контроллер
// «источник → загрузка → операции → устаревание → realtime» для панели
// «Дневника» и зоны «Задачи» карточки мысли. Рендер — `task-panel.ts`, правила
// — `task-panel-model.ts`; экраны остаются тонкими обвязками.
export { TASK_LIST_HEIGHT, mountTaskList } from './task-list.js';
export type {
  TaskListSource,
  TaskListViewOptions,
  TaskListActions,
  TaskListPersistence,
  TaskListOptions,
  TaskListHandle,
} from './task-list.js';
