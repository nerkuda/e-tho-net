/**
 * Вид «Дневник» (рабочий стол) — 0.10.1, задача T6 64ca2b48.
 *
 * Экран (L20, был «Хроника»): в левой панели отбора первым элементом идёт
 * календарь месяца (0.10.1, элементы 9b424548/55b07702), в центре —
 * непрокручиваемая панель с кнопкой «Добавить запись дневника» и ниже лента
 * дневниковых записей, сгруппированная по локальным дням наблюдателя; панель
 * отбора — общий каркас `lib/filter-form.ts` (состав — набор «Структур»).
 *
 * Ключевые поведения заданы элементами спеки и требованиями:
 *  * «Вид «Дневник» (рабочий стол)» 9b424548 — компоновка;
 *  * «Календарь месяца в «Дневнике»» 55b07702 — клик по дате/неделе = «Применить»
 *    с новым периодом, остальные критерии не трогаются, лента перезагружается;
 *  * «Лента дневных записей» e01f383a — группировка по дням, дозагрузка «+50»,
 *    чипсы привязок с «+»/«✕», правка по месту;
 *  * «Sticky-панель новой записи» a2b993d7 + требование 26f0aa52 — «Добавить»
 *    сразу создаёт нормальную хроно-запись (дата + привязка, без содержания);
 *    псевдозаписи/слота нет (ТП «Дневник без псевдослота»);
 *  * требование 306f74cc — критерии целей (критерии панели едут в `targets`);
 *  * требование c6ddc1ea — порядок ленты (только по дате/времени: `valid_from`,
 *    `valid_to`, тайбрейкеры `created_at`/`id`; класс записи не участвует);
 *  * требование e0970b70 — длительная запись видна в каждом дне периода;
 *  * требование c81964c7 — владелец HOME, чипсы — вторичные привязки;
 *  * требование 80b31f7a — переименование «Хроника» → «Дневник».
 *
 * Правка по месту — оболочка комментария `lib/ui/comment.ts` и общее поле
 * markdown; даты записи и поля периода — общий контрол `lib/period-editor.ts`
 * (своих полей дат у экрана нет, сторож `guard-period-editor`). Значения
 * контрола, уходящие в запись, переводятся в полные UTC-инстансы помощником
 * `resolvePeriodInstants`: смена только даты сохраняет время суток, `valid_to`
 * непуст (ADR 994d076a, требование d58aa1a4). Состояние (критерии, страница,
 * месяц, выбранный отбор) — L4 `chronicle_state`.
 */

import {
  CHRONICLE_PAGE_SIZE,
  UI_STATE_KEY,
  type CalendarMarkerKind,
  type CalendarMarkersResult,
  type ChronicleRow,
  type ChronicleTarget,
  type ChronicleTargetLink,
  type Comment,
  type CommentTarget,
  type Link,
  type StructureKeywordScope,
  type ThoughtRef,
} from '@etn/shared';

import { requireNetworkId } from '../../app.js';
import { pickThoughtsDialog } from '../../canvas/add-dialog.js';
import { showOutOfCanvasThoughtMenu } from '../../canvas/context-menu.js';
import { registerDropActions } from '../../canvas/drag-cloud.js';
import {
  openLinkInEditor,
  openThoughtCommentTaskLine,
  setThoughtEditorTarget,
} from '../../editor/editor.js';
import {
  cancelMarkdownFieldEdit,
  commitMarkdownField,
  createMarkdownField,
  editMarkdownField,
  focusMarkdownFieldLineStart,
  focusMarkdownFieldStart,
  insertMentionLinkIntoField,
  markdownFieldValue,
  replaceMarkdownFieldDraft,
  setMarkdownField,
} from '../../editor/markdown-field.js';
import { annotateMentions } from '../../editor/mentions-annotate.js';
import { wireTaskCheckboxes } from '../../editor/task-checkbox-toggle.js';
import { markOverdueTaskItems } from '../../editor/task-lines-view.js';
import {
  paintWikiIdsInSnippet,
  resolveWikiIdsInSnippet,
  resolveWikiLinksInDom,
} from '../../editor/wiki-link-resolver.js';
import { createCommentCollapseState, decorateCommentView } from '../../editor/comment-collapse.js';
import { confirmDialog } from '../../lib/dialog.js';
import { isValidLocalDay, localDayOfInstant } from '../../lib/dates.js';
import { div, el, errText, span } from '../../lib/dom.js';
import { etn } from '../../lib/etn.js';
import {
  mountFilterPanelFrame,
  type FilterPanelFrameHandle,
} from '../../lib/filter-panel-frame.js';
import { markCommentPreview, markThoughtCommentPreview } from '../../lib/hover-preview.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { cachedHomeId, getHomeId, resetHomeCache } from '../../lib/home.js';
import { menuAction, showMenuAt, MENU_SEPARATOR, type MenuItem } from '../../lib/menu.js';
import { notice } from '../../lib/notice.js';
import { holdStatusMessage, type StatusMessageHold } from '../../lib/status-message.js';
import { resolvePeriodInstants } from '../../lib/period-editor.js';
import {
  datePeriodValueFromInstants,
  formatRecordPeriod,
  openDatePeriodDialog,
  resolveDatePeriodInstants,
  type DatePeriodValue,
} from '../../lib/date-period-dialog.js';
import { createThoughtCloud } from '../../lib/thought-cloud.js';
import {
  RECORD_SEARCH_MAX_RESULTS,
  mountRecordSearch,
  parseRecordSearchSettings,
  serializeRecordSearchSettings,
  type RecordSearchHandle,
  type RecordSearchSettings,
} from '../../lib/record-search.js';
import { iconButton, uiButton } from '../../lib/ui/button.js';
import { commentShell } from '../../lib/ui/comment.js';
import { bindWikiCreateContext } from '../../lib/wiki-create-context.js';
import { foreignCommentLockBlocks, type CommentLockTarget } from '../../lib/lock-guard.js';
import {
  attachThoughtsToRecord,
  registerRecordAttachRefresh,
} from '../../lib/record-attach.js';
import {
  selectViewTextRange,
  viewSelectionTextRange,
} from '../../lib/view-text-selection.js';
import { operationError } from '../../lib/ui/messages.js';
import { reconcileKeyed } from '../../lib/ui/keyed-list.js';
import { splitterElement, wireSplitter, type SplitterPlan } from '../../lib/ui/splitter.js';
import { declarePanel, registerFilterPanelsControl } from '../../lib/ui/panel-nav.js';
import { TABLE_ROW_KEY_ATTR } from '../../lib/ui/table.js';
import { shouldLoadMore, type ZonePagingCounters } from '../../lib/zone-paging.js';
import { store } from '../../state.js';
import { t } from '../../lib/i18n.js';
import { onRoutedRealtimeEvent } from '../../lib/live/event-router.js';
import { isThoughtVisualEvent } from '../../lib/live/thought-visual-events.js';
import { isTrashVisibilityEvent } from '../../lib/live/trash-events.js';
import { matchesKeyPrefix, queryKeys } from '../../lib/live/query-keys.js';
import { signalOwnerActivityChanged } from '../../lib/live/mutator.js';
import {
  asRealtimeCause,
  invalidateQueries,
  onQueryInvalidated,
  registerQuery,
  setQueryData,
} from '../../lib/live/query-registry.js';
import { buildMonthCalendar, type MonthCalendarHandle } from '../../lib/month-calendar.js';
import {
  attachmentOwnerForRow,
  clampPseudoDate,
  collectRowsToDepth,
  dayPeriod,
  formatDayLabel,
  groupByLocalDays,
  hasRowId,
  insertRowByDay,
  isLastChip,
  isWeekend,
  localDay,
  parentThoughtIds,
  periodValuesForRange,
  recordMentionsExcludeThoughtId,
  resolvePeriodDay,
  todayLocal,
  weekPeriod,
  type DiaryDay,
} from './diary.js';
import {
  groupCalendarMarkers,
  calendarDayCounts,
  type CalendarMarkersByDay,
} from './calendar-markers.js';
import { recordDisplayTitle, recordTitleFromBody } from '../../lib/record-title.js';
import {
  addThoughtToFilter,
  chronicleDefinition,
  chronicleFilterHasCriteria,
  chroniclePeriod,
  chronicleQueryDefinition,
  clearFilter,
  type ChronicleFilterState,
  defaultChroniclePeriod,
  filterIssuesFromQueryError,
  filterIssuesFromQueryResult,
  getFilterState,
  getSavedFilterId,
  mountChronicleFilterPanel,
  preloadFilterRegistry,
  readFilterDefinition,
  registryWithSides,
  resetFilterState,
  setChroniclePeriod,
  setFilterServerIssues,
  setFilterState,
  setSavedFilterId,
  unmountChronicleFilterPanel,
  wireChronicleApplyShortcut,
} from './filter-panel.js';
import {
  currentScreenPair,
  isCurrentScreenPair,
  readTabScreenState,
  tabBelongsToNetwork,
  type ScreenPair,
} from '../tabs/tab-state.js';
import { attachFeedNav, type FeedNavHandle } from './feed-nav.js';
import { feedEventRelevant } from './feed-relevance.js';
import { applyDayCollapsed, findDaySection, type DayGroupLabels } from './day-groups.js';
import {
  buildDayLinksBlock,
  groupDayLinks,
  renderDayLinks,
  withLinkDays,
  type DayLinksActions,
  type DayLinksData,
} from './day-links.js';
import {
  applyRecordCollapsed,
  applyRecordCollapsedForDay,
  dayOfCard,
  findRecordCard,
  recordCollapseKey,
  type RecordGroupLabels,
} from './record-groups.js';
import { type RecordTitleHandle } from './record-title.js';
import { pinFeedTop, recordEditPair, type RecordEditPairActions } from './record-edit-pair.js';
import { buildRecordHead, createRecordChips } from './record-head.js';
import { parseChronicleState } from './state.js';
import {
  mountTasksPanel,
  TASKS_PANEL_FEED_MIN,
  TASKS_PANEL_H_MAX,
  TASKS_PANEL_H_MIN,
  type TasksPanelHandle,
} from './tasks-panel.js';
import { filterPanelReserve, tasksPanelMaxHeight } from './tasks-panel-geometry.js';
import { renderRecordView } from './record-body.js';
import { mergeRecordBody } from './record-body-merge.js';
import { htmlHasTransclusionMarkup } from '../../editor/transclusion.js';

/**
 * Границы размера панели отбора (задача 2ebe4206): слева — ширина, вверху
 * (узкое полотно) — высота.
 */
const CHRONICLE_FILTER_MIN_W = 230;
const CHRONICLE_FILTER_MAX_W = 480;

let host: HTMLElement | null = null;
/** Composite cache key of the last init: `${networkId}:${tabId}`. */
let networkIdSeen: string | null = null;
/** Рукоятка общего каркаса панели отбора (волна 24, требование 7bc5c36d). */
let filterFrame: FilterPanelFrameHandle | null = null;
/** Применённые условия ленты отличаются от стартового дефолта «$today–$today». */
let appliedFilterHasCriteria = false;

/** Индикатор кнопки панели отборов: применён отбор, панель скрыта. */
function syncChronicleFilterIndicator(): void {
  const frame = filterFrame;
  if (frame === null) return;
  frame.setIndicator(appliedFilterHasCriteria && frame.isHidden());
}
/**
 * Пара «сеть + вкладка», для которой инициализирован ТЕКУЩИЙ модульный отбор.
 * Снимок отбора и пара снимаются вместе (ошибка 58c55bb9): в окне `openNetwork`
 * сеть в store уже новая, а отбор панели — ещё прежней пары; запрос с чужим
 * типом уходил бы в новую сеть и получал 422 «Тип … удалён из сети».
 */
let filterPair: ScreenPair | null = null;

/**
 * Отбор модуля принадлежит текущей паре «сеть + вкладка»? Запросы ленты,
 * «+50», счётчиков календаря и запись снимка идут только при `true`: иначе
 * определение отбора (`chronicleQueryDefinition`) относится к прежней паре, а
 * сеть запроса была бы новой (ошибка 58c55bb9).
 */
function chronicleFilterIsCurrent(pair: ScreenPair | null = currentScreenPair()): boolean {
  if (pair === null || filterPair === null) return false;
  return filterPair.networkId === pair.networkId && filterPair.tabId === pair.tabId;
}

// ---------------------------------------------------------------------------
// Feed state
// ---------------------------------------------------------------------------

let rows: ChronicleRow[] = [];
let total = 0;
/** Loading guard so a stale page does not clobber a newer one. */
let querySeq = 0;
let loadingMore = false;
/**
 * Локально вставленная запись ещё не подтверждена серверной страницей
 * (0.10.1, итерация приёмки №8, п.2): следующий запрос «+50» идёт полной
 * перезагрузкой, а не offset-пагинацией, чтобы не потерять/не удвоить строку.
 */
let pendingReconcile = false;
/**
 * Синхронно доступный HOME текущей сети (0.15.4, задача 33ed043c): резолвер и
 * кеш вынесены в общий `lib/home.ts` — тот же HOME нужен строке дневниковой
 * записи в результатах поиска. Здесь остаётся только чтение кеша для мест,
 * которые рисуются до получения промиса (геттеры/обработчики).
 */
function currentHomeId(): string | null {
  return cachedHomeId(store.state.networkId);
}
/** Stable scroll container of the feed (`.chron-table-wrap`). */
let feedWrap: HTMLElement | null = null;
/** Stable list element re-rendered inside the container (never rebuilt). */
let feedList: HTMLElement | null = null;
/** Контроллер клавиатурной навигации ленты (0.10.1, приёмка №9). */
let feedNav: FeedNavHandle | null = null;
/** Панель «Задачи и напоминания» над лентой (0.16.1, задача 64f7976a). */
let tasksPanel: TasksPanelHandle | null = null;
/** Данные блока «Связи дня» по дням последней загрузки (0.16.1, элемент 8ecc30cd). */
let dayLinksData = new Map<string, DayLinksData>();
/** Поколение чтения «связей дня»: ответ устаревшего запроса не перерисовывает. */
let dayLinksSeq = 0;

/**
 * Мысль видна в загруженных «связях дня» — фактом или владельцем-мыслью
 * date-ссылки (0.16.1, задача 739eb698). Смена визуала такой мысли требует
 * перечитать блоки; чужое событие запроса не стоит.
 */
function dayLinksContain(id: string): boolean {
  for (const day of dayLinksData.values()) {
    if (day.facts.some((fact) => fact.thought_id === id)) return true;
    if (
      day.links.some((link) => link.source.owner_type === 'thought' && link.source.owner_id === id)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Единый контроллер правки карточки записи (ТП «Дневник без псевдослота»):
 * режим правки принадлежит КАРТОЧКЕ — вход в правку любого поля (заголовок или
 * тело) открывает ОБА поля, выход идёт едиными жестами (Ctrl+Enter/«Записать»/
 * клик вне — запись обоих одним PATCH; Esc/«Отменить» — откат обоих). Вход в
 * правку по навигации идёт от DOM-узла карточки (требование 165323a7).
 */
interface CardEditor {
  readonly row: ChronicleRow;
  /** Идёт ли единая правка карточки сейчас. */
  editing(): boolean;
  /** Войти в правку с фокусом в заголовке. */
  openTitle(): void;
  /** Войти в правку с фокусом в теле. */
  openBody(): void;
  /**
   * Войти в единую правку тела и поставить каретку в НАЧАЛО строки `lineNo`
   * (с нуля) — переход «Открыть источник» строки задачи из панели «Дневника»
   * (0.16.1, задача `cfb8cb72`, пункт 3). Тело дочитывается точечно, как и при
   * обычном входе в правку. Промис завершается, когда правка уже открыта и
   * каретка поставлена: вызывающий скроллит ленту ПОСЛЕ этого (иначе прокрутка
   * к полю перебивает намеренный переход в начало — блокер `84c71c37`).
   */
  editLine(lineNo: number): Promise<void>;
  /**
   * Синхронизировать ШАПКУ карточки со свежей строкой модели (дата/период и
   * облачка привязок), не пересобирая карточку и не отсоединяя живой редактор.
   * Привязки не входят в поля единой правки: добавленная к несохранённой записи
   * мысль обязана появиться сразу (ошибка 78d600c9).
   */
  syncHead(next: ChronicleRow): void;
  /**
   * Вход в правку ЗАПРОШЕН и ещё не завершён: тело дочитывается
   * (`etn.comments.get`) перед созданием поля. Пересборка карточки в это окно
   * отсоединила бы тело, и `ensureWidget` вернул бы `null` — правка не открылась
   * бы вовсе (гонка пачки 4, вердикт `6df70910`).
   */
  pendingEdit(): boolean;
  /**
   * Свежее тело — в ОТКРЫТУЮ правку (пачка 4, замечание вердикта `6df70910`):
   * чужое изменение источника (например «Отменить задачу» из панели) не должно
   * оставлять в поле устаревший черновик — иначе сохранение вернёт отменённую
   * строку. Модель обновляется всегда, документ поля — только если пользователь
   * ничего не набрал поверх.
   */
  syncBody(next: ChronicleRow): void;
}

const cardEditors = new WeakMap<HTMLElement, CardEditor>();
let statusEl: HTMLElement | null = null;
let calendar: MonthCalendarHandle | null = null;
/**
 * Первый день недели, на который сейчас построен календарь (требование
 * 1b77decd). Смена настройки сети — событие `network.updated` или «Применить»
 * в диалоге настроек — перестраивает раскладку без перезапуска.
 */
let calendarFirstDayOfWeek: number | null = null;
/** Persisted month of the calendar (`chronicle_state.month`). */
let month: { year: number; month: number } | null = null;
/**
 * Маркеры дней календаря (0.16.1, требование ab9d627b): раскладка ответа
 * `etn.chronicle.calendarMarkers` по локальным дням. Источник для компонента —
 * замыкание `markers`, перерисовка — `calendar.refresh()`.
 */
let calendarMarkersByDay: CalendarMarkersByDay = new Map();
/**
 * Сырой ответ маркеров текущего месяца — источник СЧЁТЧИКОВ попапа даты
 * (0.16.1, уточнение 2026-11-19, пункт 7). Раскладка по дням не хранит чисел,
 * поэтому попап считает `calendarDayCounts` по ответу сервера.
 */
let calendarMarkersResult: CalendarMarkersResult | null = null;
/** Поколение чтения маркеров: ответ устаревшего запроса не перерисовывает. */
let calendarMarkersSeq = 0;
/** Запись, к которой выполнен переход: карточка подсвечена до следующего применения. */
let jumpHighlightId: string | null = null;
/** Строка поиска дневниковых записей (0.10.1, задача 46057359). */
let recordSearch: RecordSearchHandle | null = null;

/** Свёрнутые группы дат ленты (0.10.1, приёмка №2); состояние — L4 `ui_state`. */
const collapsedDays = new Set<string>();

let collapsedDaysLoaded = false;

/**
 * Свёрнутые ТЕЛА записей ленты (0.10.2, задача 41ed99ab): ключи вхождений
 * {@link recordCollapseKey} «день + id». Единица свёрнутости — вхождение, а не
 * запись; состояние — L4 `ui_state` рядом с `diary_collapsed_days`.
 */
const collapsedRecords = new Set<string>();

let collapsedRecordsLoaded = false;

/** Загрузить свёрнутые группы дат из клиентских настроек экрана (L4). */
async function loadCollapsedDays(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || collapsedDaysLoaded) return;
  collapsedDaysLoaded = true;
  try {
    const raw = await etn.ui.getState(networkId, UI_STATE_KEY.DIARY_COLLAPSED_DAYS);
    collapsedDays.clear();
    if (raw !== null && raw !== '') {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const day of parsed) if (typeof day === 'string') collapsedDays.add(day);
      }
    }
  } catch {
    // Настройка недоступна — считаем, что всё развёрнуто.
  }
}

/** Сохранить свёрнутые группы дат в клиентские настройки экрана (L4). */
function persistCollapsedDays(): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  void etn.ui
    .setState(networkId, UI_STATE_KEY.DIARY_COLLAPSED_DAYS, JSON.stringify([...collapsedDays]))
    .catch(() => undefined);
}

/** Загрузить свёрнутые тела записей из клиентских настроек экрана (L4). */
async function loadCollapsedRecords(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || collapsedRecordsLoaded) return;
  collapsedRecordsLoaded = true;
  try {
    const raw = await etn.ui.getState(networkId, UI_STATE_KEY.DIARY_COLLAPSED_RECORDS);
    collapsedRecords.clear();
    if (raw !== null && raw !== '') {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const key of parsed) if (typeof key === 'string') collapsedRecords.add(key);
      }
    }
  } catch {
    // Настройка недоступна — считаем, что всё развёрнуто.
  }
}

/** Сохранить свёрнутые тела записей в клиентские настройки экрана (L4). */
function persistCollapsedRecords(): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  void etn.ui
    .setState(
      networkId,
      UI_STATE_KEY.DIARY_COLLAPSED_RECORDS,
      JSON.stringify([...collapsedRecords]),
    )
    .catch(() => undefined);
}

/** Переключить свёрнутость группы даты (0.10.1, приёмка №2). */
function toggleDayCollapsed(day: string): void {
  setDayCollapsed(day, !collapsedDays.has(day));
}

/** Переключить свёрнутость тела записи (0.10.2, задача 41ed99ab). */
function toggleRecordCollapsed(day: string, id: string): void {
  setRecordCollapsed(day, id, !collapsedRecords.has(recordCollapseKey(day, id)));
}

/** Подписи заголовка группы дат из словаря (для in-place переключения). */
function dayGroupLabels(): DayGroupLabels {
  return { expand: t('listActions.expand'), collapse: t('listActions.collapse') };
}

/** Подписи заголовка записи из словаря (для in-place переключения). */
function recordGroupLabels(): RecordGroupLabels {
  return { expand: t('listActions.expand'), collapse: t('listActions.collapse') };
}

/**
 * Привести свёрнутость группы дня к заданному состоянию (0.10.1, приёмка №9):
 * единая точка для клика по заголовку и для клавиатуры (Enter/«влево»/«вправо»).
 *
 * Группа переключается НА МЕСТЕ (`applyDayCollapsed`): узлы ленты не
 * пересобираются, поэтому фокус клавиатурной навигации и позиция прокрутки
 * сохраняются (требование 165323a7, «Устойчивость»; ошибки ab78e7b5,
 * 407b1827). Полная перерисовка остаётся только запасным путём, когда секции
 * дня в текущем DOM нет (её ещё не показывали).
 */
function setDayCollapsed(day: string, collapsed: boolean): void {
  if (collapsedDays.has(day) === collapsed) return;
  if (collapsed) collapsedDays.add(day);
  else collapsedDays.delete(day);
  persistCollapsedDays();
  const section = feedList !== null ? findDaySection(feedList, day) : null;
  if (section !== null) {
    applyDayCollapsed(section, collapsed, dayGroupLabels());
    feedNav?.refresh();
    return;
  }
  renderFeed();
}

/**
 * Привести свёрнутость тела записи к состоянию (0.10.2, задача 41ed99ab):
 * единая точка для клика по заголовку и для клавиатуры (←/→). Запись
 * переключается НА МЕСТЕ (`applyRecordCollapsed`) — фокус на заголовке и
 * позиция прокрутки сохраняются. Фокус после переключения возвращает
 * контроллер навигации. Пока заголовок правится, сворачивание недоступно.
 */
function setRecordCollapsed(day: string, id: string, collapsed: boolean): void {
  const key = recordCollapseKey(day, id);
  if (collapsedRecords.has(key) === collapsed) return;
  if (collapsed) collapsedRecords.add(key);
  else collapsedRecords.delete(key);
  persistCollapsedRecords();
  if (feedList === null) return;
  const card = findRecordCard(feedList, day, id);
  if (card === null) {
    renderFeed();
    return;
  }
  applyRecordCollapsed(card, collapsed, recordGroupLabels());
}

/**
 * Свернуть/развернуть записи ОДНОГО дня (контекстное меню группы дня, 0.10.2,
 * задача 41ed99ab). Обе команды доступны всегда. «Развернуть записи дня»
 * разворачивает и сам день — иначе эффект не виден. Переключение — на месте.
 */
function setDayRecordsCollapsed(day: string, collapsed: boolean): void {
  const { from, to } = currentFromTo();
  const group = groupByLocalDays(rows, { from, to }).find((d) => d.day === day);
  if (group !== undefined) {
    for (const row of group.rows) {
      const key = recordCollapseKey(day, row.id);
      if (collapsed) collapsedRecords.add(key);
      else collapsedRecords.delete(key);
    }
  }
  persistCollapsedRecords();
  // «Развернуть записи дня» возвращает и сам день — иначе эффект не виден.
  if (!collapsed && collapsedDays.has(day)) setDayCollapsed(day, false);
  const section = feedList !== null ? findDaySection(feedList, day) : null;
  if (section !== null) {
    const labels = recordGroupLabels();
    for (const card of Array.from(section.querySelectorAll<HTMLElement>('.diary-record'))) {
      const id = card.getAttribute(TABLE_ROW_KEY_ATTR) ?? '';
      if (id === '') continue;
      // Ключ собираем и с карточки DOM: дозагруженная строка могла ещё не
      // попасть в `rows` (та же природа, что у «Свернуть все»).
      if (collapsed) collapsedRecords.add(recordCollapseKey(day, id));
      applyRecordCollapsed(card, collapsedRecords.has(recordCollapseKey(day, id)), labels);
    }
    persistCollapsedRecords();
  }
  feedNav?.refresh();
}

// ---------------------------------------------------------------------------
// Mount / init
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Разбор снимка отбора с реестром свойств (ошибка ad063c2f)
// ---------------------------------------------------------------------------
//
// Точка класса «чтение реестра/справочника без учёта отказа» (закрыт в
// 77f18626 для «Структур», 6400d261 для панели): конвертер определения
// выбрасывает условия по свойствам, которых нет в реестре, а перечитывание
// реестра само по себе уже разобранное дерево не пересобирает. Отказ чтения
// при разборе снимка оставляет снимок в ожидании, а штатный тик store (в т.ч.
// переход в `connected` после обрыва связи) повторяет чтение и ПЕРЕРАЗБИРАЕТ
// снимок.

/**
 * Сырой снимок отбора, не разобранный из-за отказа чтения реестра. Пара
 * «сеть + вкладка» — часть снимка: отложенный путь применяется только там, где
 * снимок снят (ошибка 58c55bb9).
 */
interface PendingFilterSnapshot {
  raw: string;
  pair: ScreenPair;
  /** Подпись панели, разобранной БЕЗ реестра: правка пользователя её меняет. */
  signature: string;
}
let pendingFilterSnapshot: PendingFilterSnapshot | null = null;
/** Сторож гонки: повтор уже идёт (тики store чаще, чем чтение реестра). */
let filterSnapshotRetryInFlight = false;

/** Подпись критериев панели (дерево, ключи сортировки, направление ленты). */
function signatureOfFilterState(state: ChronicleFilterState): string {
  return `${JSON.stringify(state.tree ?? null)}|${JSON.stringify(state.sortKeys ?? [])}|${state.order}`;
}

/** Подпись текущего состояния панели — для решения «снимок не перетёрт». */
function filterStateSignature(): string {
  return signatureOfFilterState(getFilterState());
}

/**
 * Разобрать снимок отбора с реестром свойств. Отказ чтения реестра —
 * состояние собирается из того, что есть (видимый набор не теряется целиком),
 * а СЫРОЙ снимок остаётся в ожидании переразбора на следующем тике store:
 * нормализация wire-определения тоже компилирует условия свойств под-выборки
 * целей и без реестра их выбрасывает, поэтому повтор разбирает снимок заново.
 */
async function loadFilterSnapshot(raw: string, pair: ScreenPair): Promise<void> {
  pendingFilterSnapshot = null;
  const ok = await preloadFilterRegistry();
  // Пара сменилась, пока читали реестр: снимок принадлежит прежней сети/вкладке
  // и в текущую применяться не должен (ошибка 58c55bb9).
  if (!isCurrentScreenPair(pair)) return;
  const parsed = parseChronicleState(raw, registryWithSides());
  // Отбор без периода — вход получает период по умолчанию (ошибка 167860ac):
  // снимок без строки «Период записи» (легаси/импорт) не должен открывать
  // ленту «за все записи».
  const saved = readFilterDefinition(parsed.filter);
  const savedPeriod = chroniclePeriod(saved);
  const savedHasPeriod = savedPeriod.from !== '' || savedPeriod.to !== '';
  setFilterState(defaultChroniclePeriod(saved));
  setSavedFilterId(parsed.savedFilterId);
  if (parsed.month !== null) {
    // Месяц без периода — остаток прежнего формата снимка, а не отбор: дневник
    // открывается на текущей дате, как при входе без снимка (ошибка 2770c2cc).
    // Нормальный снимок (период + месяц) применяется целиком (9b49d672).
    month = savedHasPeriod ? parsed.month : null;
  }
  if (ok) return;
  pendingFilterSnapshot = { raw, pair, signature: filterStateSignature() };
}

/**
 * Повтор разбора отложенного снимка отбора: снова читает реестр свойств и при
 * успехе ПЕРЕРАЗБИРАЕТ снимок — дерево условий получает свойства, а лента
 * перезапрашивается с восстановленными условиями. Отказ оставляет ожидание до
 * следующего тика store (подпись каталога панели при отказе тоже сброшена).
 */
async function retryPendingFilterSnapshot(): Promise<void> {
  const pending = pendingFilterSnapshot;
  if (pending === null || filterSnapshotRetryInFlight) return;
  // Экран уже в другой паре «сеть + вкладка» — ожидание недействительно
  // (ошибка 58c55bb9).
  if (!isCurrentScreenPair(pending.pair)) {
    pendingFilterSnapshot = null;
    return;
  }
  // Пользователь правил отбор, пока реестр ждал чтения: его состояние новее.
  if (pending.signature !== filterStateSignature()) {
    pendingFilterSnapshot = null;
    return;
  }
  filterSnapshotRetryInFlight = true;
  try {
    const ok = await preloadFilterRegistry();
    // Отказ — ожидание остаётся до следующего тика; снимок сменился за время
    // чтения — переразбирать нечего.
    if (!ok || pendingFilterSnapshot !== pending) return;
    // Пара сменилась, ПОКА шло чтение реестра: снимок прежней пары к текущей
    // не применяется (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pending.pair)) {
      pendingFilterSnapshot = null;
      return;
    }
    // Пользователь правил отбор, ПОКА шло чтение реестра: его правка приоритетна
    // (ошибка b177ae40, та же гонка, что f76a3ef9 в «Структурах»). Подпись
    // сверена и на входе, но между ней и чтением прошёл IPC-запрос: без
    // повторной сверки снимок перетёр бы правку.
    if (pending.signature !== filterStateSignature()) {
      pendingFilterSnapshot = null;
      return;
    }
    pendingFilterSnapshot = null;
    // Переразбор идёт тем же читателем, что первичный разбор: период по
    // умолчанию (ошибка 167860ac) обязан примениться и здесь — иначе повтор
    // после отказа реестра СНИМАЛ бы `$today` из отбора.
    const next = defaultChroniclePeriod(
      readFilterDefinition(parseChronicleState(pending.raw, registryWithSides()).filter),
    );
    // Переразбор без изменений (снимок новой модели реестра не требует) —
    // лишний сетевой перезапрос ленты не гоним.
    if (signatureOfFilterState(next) === filterStateSignature()) return;
    setFilterState(next);
    await reload();
  } finally {
    filterSnapshotRetryInFlight = false;
  }
}

/**
 * Инициализация пары «сеть + вкладка», которая ещё идёт. Второй вызов с той же
 * парой обязан ДОЖДАТЬСЯ её, а не вернуться сразу (0.16.1, задача 9ec9d72a):
 * `openChronicleDay` ставит период после загрузки снимка отбора, иначе
 * загруженный снимок перетёр бы выбранный кликом день.
 */
let initInFlight: { key: string; promise: Promise<void> } | null = null;

/** Switches to the diary view — lazily loads persisted state (L4). */
export function ensureChronicleInitialised(): Promise<void> {
  const networkId = store.state.networkId;
  const tabId = store.state.activeTabId;
  if (networkId === null || host === null) return Promise.resolve();
  const key = `${networkId}:${tabId ?? ''}`;
  if (networkIdSeen === key) {
    return initInFlight?.key === key ? initInFlight.promise : Promise.resolve();
  }
  networkIdSeen = key;
  const promise = initialiseChronicle(networkId, tabId).finally(() => {
    if (initInFlight?.promise === promise) initInFlight = null;
  });
  initInFlight = { key, promise };
  return promise;
}

/** Ленивая инициализация «Дневника» для уже смонтированного экрана. */
async function initialiseChronicle(networkId: string, tabId: string | null): Promise<void> {
  rows = [];
  total = 0;
  month = null;
  fullRefreshPending = false;
  collapsedDaysLoaded = false;
  collapsedDays.clear();
  collapsedRecordsLoaded = false;
  collapsedRecords.clear();
  // Подсветка перехода — состояние текущего входа, не персистится.
  jumpHighlightId = null;
  recordSearch?.hide();
  // Кэш HOME — тоже состояние сети: без сброса в сети, открытой не первой,
  // первичная привязка новой записи уходила бы с HOME прежней сети и сервер
  // отвечал `thought … not found` (ошибка ab4e499f).
  resetHomeCache();
  // Снимок прежней сети/вкладки отбора больше не касается: ожидание переразбора
  // снимается вместе с остальным состоянием. Панель — модульный синглтон,
  // поэтому её отбор сбрасывается ДО чтения нового снимка (ошибка 58c55bb9).
  pendingFilterSnapshot = null;
  resetFilterState();
  appliedFilterHasCriteria = false;
  syncChronicleFilterIndicator();
  // Пара этого запуска: любой await ниже может пережить смену сети/вкладки.
  const pair: ScreenPair = { networkId, tabId };
  // Сброшенный (и далее прочитанный из снимка) отбор принадлежит ЭТОЙ паре:
  // до следующей инициализации запросы идут только при её совпадении с парой
  // store (ошибка 58c55bb9).
  filterPair = pair;

  try {
    // Снимок вкладки ЧУЖОЙ сети не применяется (ошибка 58c55bb9).
    let raw = readTabScreenState(networkId, tabId, 'chronicle_state');
    if (raw === null) {
      raw = await etn.ui.getState(networkId, UI_STATE_KEY.CHRONICLE_STATE);
      if (!isCurrentScreenPair(pair)) return;
    }
    if (raw !== null && raw !== '') {
      // Реестр свойств нужен конвертеру определения (условия под-выборки целей
      // и свойств) — прежний плоский снимок иначе терял бы часть условий.
      // Отказ чтения не теряется: снимок остаётся в ожидании переразбора.
      await loadFilterSnapshot(raw, pair);
      if (!isCurrentScreenPair(pair)) return;
    }
  } catch {
    // Fall back to the empty filter.
  }
  // Вход без отбора: «снимка нет» либо снимок без строки «Период записи» —
  // период по умолчанию ТЕКУЩАЯ ДАТА (ошибка 167860ac, элементы 55b07702/
  // 9b424548). Токен `$today` (не голая дата) раскрывается в момент применения
  // (требование 91f8d8dd), поэтому вход на следующий день снова даёт
  // «сегодня». Дефолт не персистится: пустой снимок остаётся признаком
  // «отбор не настраивался».
  if (chroniclePeriod().from === '' && chroniclePeriod().to === '') {
    setChroniclePeriod('$today', '$today');
  }
  // Календарь собран в `mountChronicle` ДО чтения снимка: показываем месяц
  // входа — восстановленный из снимка (`month`, ошибка 9b49d672) либо месяц
  // сегодняшней даты, когда снимка месяца нет (ошибка 167860ac).
  alignEntryMonth();
  await getHomeId(requireNetworkId()).catch(() => undefined);
  if (!isCurrentScreenPair(pair)) return;
  await loadCollapsedDays();
  await loadCollapsedRecords();
  if (!isCurrentScreenPair(pair)) return;
  await reload();
  syncCalendar();
  // Маркеры показанного месяца — ВСЕГДА после входа (0.16.1, доработка по
  // вердикту приёмки): раньше запрос шёл только при фактической смене месяца
  // (`alignEntryMonth` возвращал снимок), и первый вход в «Дневник» оставался
  // с пустыми клетками, хотя месяц уже был нужный. Снимок строится по
  // фактически показанному месяцу после `syncCalendar`.
  void refreshCalendarMarkers(calendarMarkersSnapshot());
  // Панель задач — тоже период отбора: после входа в вид её данные актуальны.
  tasksPanel?.refresh();
}

/** Persists the current filter + month to L4 (per-tab). Запись адресуется
 *  паре «сеть + вкладка»: снимок экрана текущей сети не ложится в строку
 *  вкладки чужой сети (ошибка 58c55bb9). */
function persistState(): void {
  const tabId = store.state.activeTabId;
  const networkId = store.state.networkId;
  if (tabId === null || networkId === null) return;
  if (!tabBelongsToNetwork(networkId, tabId)) return;
  // Снимок пишется только от отбора ЭТОЙ пары: в окне `openNetwork` вкладка уже
  // новой сети, а модульный отбор — ещё прежней, и чужой фильтр лёг бы в
  // состояние вкладки новой сети (ошибка 58c55bb9).
  if (!chronicleFilterIsCurrent({ networkId, tabId })) return;
  void etn.tabs
    .updateState(tabId, {
      chronicle_state: JSON.stringify({
        filter: chronicleDefinition(),
        month: month ?? calendar?.getMonth() ?? null,
        savedFilterId: getSavedFilterId(),
      }),
    })
    .catch(() => undefined);
}

/** Builds and mounts the whole diary view into its host. Returns a teardown
 *  handle that releases the store subscription and the feed navigator
 *  (ошибка 37b713de). */
export function mountChronicle(hostEl: HTMLElement): () => void {
  host = hostEl;
  hostEl.replaceChildren();
  feedNav?.destroy();
  feedNav = null;
  // Новый монтаж = новое рабочее пространство: инициализация обязана пройти
  // заново даже для той же пары «сеть + вкладка». Иначе окно `openNetwork`
  // (вторая вкладка той же сети наследует вид) инициализировало экран на
  // ПРЕЖНЕМ хосте до пересборки рабочего пространства — ключ пары уже отмечен,
  // и лента/календарь нового хоста оставались пустыми до смены вкладки
  // (найдено GUI-стендом 167860ac). Тик store после `showScreen` (`screen`)
  // запускает инициализацию нового хоста.
  networkIdSeen = null;

  // Верхняя (непрокручиваемая) панель над лентой: кнопка «Добавить
  // хроно-запись» и компактные иконки «Развернуть все»/«Свернуть все» рядом
  // (0.10.1, приёмка №2 — кнопки не во всю ширину). Создаётся ДО каркаса панели
  // отбора: фактическая высота строки входит в резерв результатов (замечание Н1
  // репроверки 4b755c93), а геттер резерва мерит узел при каждом `apply()`.
  const addBar = div('chron-addbar');
  addBar.append(div('chron-addbar-actions'));
  /** Фактическая высота панели добавления, px (0, пока она не в DOM). */
  const addBarHeight = (): number => addBar.getBoundingClientRect().height;
  const addActions = addBar.firstElementChild as HTMLElement;
  addActions.append(
    uiButton({
      label: t('diary.addRecord'),
      role: 'primary',
      class: 'diary-add-btn',
      onClick: () => void addRecord(),
    }),
    iconButton({
      icon: svgIcon('chevrons-down', 16),
      title: t('diary.expandAll'),
      role: 'ghost',
      size: 's',
      class: 'diary-expand-all',
      onClick: () => setAllDaysCollapsed(false),
    }),
    iconButton({
      icon: svgIcon('chevrons-up', 16),
      title: t('diary.collapseAll'),
      role: 'ghost',
      size: 's',
      class: 'diary-collapse-all',
      onClick: () => setAllDaysCollapsed(true),
    }),
  );

  const filterArea = div('chron-filter-area');
  const splitter = splitterElement('chron-splitter');
  const main = div('chron-main');
  // Минимум места для ленты при auto-высоте панели задач (замечание Н1 вердикта
  // 84c71c37): панель без потолка выдавливала ленту до 22px при окне 761px.
  // Значение — TASKS_PANEL_FEED_MIN (тот же, что у слайдера высоты панели), оно
  // нужно обоим детям колонки (панель и лента) — переменная на общем родителе.
  main.style.setProperty('--tasks-panel-feed-min', `${TASKS_PANEL_FEED_MIN}px`);
  // Строка поиска записей — над панелью отбора и лентой, во всю ширину области
  // дневника (0.10.1, задача 46057359). Каркас панели отбора переезжает на
  // внутренний контейнер: полотно вида остаётся колонкой (строка + каркас).
  const searchArea = div('chron-search-area');
  const frameHost = div('chron-frame');
  hostEl.append(searchArea, frameHost);
  frameHost.append(filterArea, splitter, main);
  // Волна 24 (требование 7bc5c36d): та же кнопка панели отборов общего каркаса
  // получает индикатор заданного отбора — условия отличаются от стартового
  // дефолта «$today–$today» и панель скрыта.
  filterFrame = mountFilterPanelFrame({
    container: frameHost,
    panel: filterArea,
    splitter,
    stateKey: UI_STATE_KEY.CHRONICLE_FILTER_PANEL,
    minSize: CHRONICLE_FILTER_MIN_W,
    maxSize: CHRONICLE_FILTER_MAX_W,
    minSizeTop: 80,
    maxSizeTop: 800,
    // Резерв полотна под панелью отбора: панель добавления + минимум панели
    // задач, её шов, минимум ленты + шов панели отбора (tasks-panel-geometry.ts).
    // Высота полотна — фактическая: на низком полотне резерв упирается в
    // минимальную рабочую высоту отбора и не выдавливает его содержимое.
    resultsMinSize: () => filterPanelReserve(frameHost.clientHeight, addBarHeight()),
    onHiddenChange: () => {
      syncChronicleFilterIndicator();
    },
  });
  syncChronicleFilterIndicator();
  // Панель отборов — частично глобальная экранная панель (af1b8485 п. 6,
  // задача 49c66a95). Скрытие каркасом (`fp-hidden`) убирает панель с экрана
  // целиком, оставляя кнопку разворачивания; скрытая выпадает из обхода, иначе
  // F6 рисовал бы рамку на скрытом узле (см. «Структуры»).
  const filtersPanel = declarePanel({
    id: 'screen.chronicle.filters',
    labelKey: 'panel.filters',
    root: filterArea,
    caretContainerId: null,
    isHidden: () => frameHost.classList.contains('fp-hidden'),
  });
  // Ctrl+Shift+O — прыжок в панель отборов (требование 0c1e12f6, задача
  // b2238b7c): каркас показывает скрытую панель, вход исполняет `jumpToPanel`.
  const releaseFiltersControl = registerFilterPanelsControl({
    isAvailable: () => store.state.activeView === 'chronicle',
    show: () => {
      filterFrame?.setHidden(false);
      return true;
    },
    panelId: () => 'screen.chronicle.filters',
  });

  // Строка поиска дневниковых записей — переиспользуемый компонент
  // (`lib/record-search.ts`): мини-синтаксис keywords, выпадающий список
  // записей, настройки «неактивные мысли»/«корзина», переход к записи.
  recordSearch = mountRecordSearch(searchArea, {
    search: (query) => searchRecords(query),
    onPick: (row) => void jumpToRecord(row),
    loadSettings: () => loadRecordSearchSettings(),
    saveSettings: (settings) => persistRecordSearchSettings(settings),
  });

  // Календарь — первый элемент панели отбора (0.10.1, элемент 9b424548).
  const calWrap = div('chron-cal');
  calendarFirstDayOfWeek = networkFirstDayOfWeek();
  calendar = buildMonthCalendar({
    today: todayLocal(),
    month: month ?? undefined,
    // Маркеры дня — ТОЛЬКО у календаря панели отбора «Дневника» (0.16.1,
    // требование ab9d627b): диалог «Дата/период» режим `markers: off`.
    markers: (day) => dayMarkers(day),
    // Попап даты (0.16.1, уточнение 2026-11-19, пункт 7): наведение ровно 0.5 с
    // показывает цветные маркеры с количествами дня. Числа — из серверного
    // агрегата маркеров (`calendarDayCounts`), локальные сутки считает клиент.
    dayInfo: (day) =>
      calendarMarkersResult === null ? null : calendarDayCounts(calendarMarkersResult, day),
    firstDayOfWeek: calendarFirstDayOfWeek,
    // Перетаскивание по дням (задача 3054fe86): отпускание применяет период
    // через ту же `pickPeriod`, что клик по дню/неделе; выделение в процессе
    // рисует сам календарь. Клик без движения остаётся выбором одного дня.
    enableRangeDrag: true,
    onRangeChange: (from, to) => void pickPeriod({ from, to }),
    onPickDay: (day) => void pickPeriod(dayPeriod(day)),
    onPickWeek: (firstDay) => void pickPeriod(weekPeriod(firstDay, networkFirstDayOfWeek())),
    onToday: () => goToday(),
    onMonthChange: (year, monthNo) => {
      month = { year, month: monthNo };
      persistState();
      void refreshCalendarMarkers(calendarMarkersSnapshot());
    },
  });
  calWrap.append(calendar.root);

  mountChronicleFilterPanel(
    filterArea,
    {
      apply: () => void applyFilter(),
      jumpToRecord: (row) => void jumpToRecord(row),
    },
    { header: [calWrap] },
  );

  // Центр: лента, сгруппированная по локальным дням.
  feedWrap = div('admin-table-wrap chron-table-wrap chron-feed-wrap');
  feedList = div('chron-feed');
  statusEl = div('muted chron-feed-status');
  statusEl.hidden = true;
  feedWrap.append(statusEl, feedList);
  feedWrap.addEventListener('scroll', () => maybeLoadMore());
  // Лента — фокусируемая область: клавиатурная навигация слушает keydown здесь
  // (требование 165323a7). Клик по карточке/заголовку тоже делает сущность текущей.
  feedWrap.tabIndex = 0;
  feedNav = attachFeedNav(feedWrap, {
    onSetDayCollapsed: (day, collapsed) => setDayCollapsed(day, collapsed),
    onSetRecordCollapsed: (day, id, collapsed) => setRecordCollapsed(day, id, collapsed),
    onEditTitle: (_id, card) => cardEditors.get(card)?.openTitle(),
    onEditBody: (_id, card) => cardEditors.get(card)?.openBody(),
    onEditDates: (_id, card) => {
      const editor = cardEditors.get(card);
      if (editor !== undefined) void editRecordDates(editor.row);
    },
    onAddThought: (id) => void pickAndAttach(id),
    // Insert на ленте — новая запись дневника (решение заказчика 2026-12-06,
    // задача c2abc15f): стандартная команда добавления в списке.
    onAdd: () => createChronicleRecord(),
    // Shift+F10/клавиша ContextMenu на текущей записи/дне (требование
    // 07ab244c, сценарий 41ff1b1c): состав пунктов — тот же, что у правого
    // клика (пункты записи/дня), меню встаёт у нижней кромки элемента.
    onMenu: (entity, card) => {
      const rect = card.getBoundingClientRect();
      if (entity.kind === 'day') {
        showMenuAt(rect.left, rect.bottom + 2, dayMenuItems(entity.key));
        return true;
      }
      const row = cardEditors.get(card)?.row ?? rows.find((item) => item.id === entity.key);
      if (row === undefined) return false;
      showMenuAt(rect.left, rect.bottom + 2, recordMenuItems(row));
      return true;
    },
  });

  // Панель «Задачи и напоминания» — НАД лентой, вне блоков дней; при любом
  // периоде одна (0.16.1, задача 64f7976a, спека f76ed829/15f8ea2f).
  const tasksHost = div('chron-tasks-panel-host');
  // Слайдер высоты панели (пункт B ТЗ 2026-11-17): вертикальный сплиттер
  // между панелью и лентой, доступен только у развёрнутой панели.
  const tasksSplitter = splitterElement('chron-tasks-splitter');
  // Доступное имя грифа ставится СРАЗУ при создании: до первого взаимодействия
  // экранный диктор и подсказка обязаны называть элемент, а `plan()` вызывается
  // только началом драга/клавиатурной сессии (замечание проверки 2026-11-17).
  // В `plan()` имя лишь обновляется — на случай смены языка.
  tasksSplitter.title = t('tasks.panelHeightHint');
  tasksSplitter.setAttribute('aria-label', t('tasks.panelHeightAria'));
  wireSplitter(tasksSplitter, {
    stateClass: 'resizing',
    stateHost: () => main,
    plan: (): SplitterPlan | null => {
      if (tasksPanel === null || tasksPanel.panelCollapsed()) return null;
      tasksSplitter.title = t('tasks.panelHeightHint');
      tasksSplitter.setAttribute('aria-label', t('tasks.panelHeightAria'));
      // Стартовая метрика — фактическая высота панели: у панели ещё не было
      // сохранённой высоты, и по умолчанию её задаёт CSS (`40vh`).
      const start = tasksPanel.panelHeight() ?? tasksHost.getBoundingClientRect().height;
      // Потолок — остаток колонки центра после панели добавления, шва и ленты
      // (tasks-panel-geometry.ts): тот же резерв, что у панели отбора.
      const max = Math.min(
        TASKS_PANEL_H_MAX,
        Math.max(TASKS_PANEL_H_MIN + 1, tasksPanelMaxHeight(main.clientHeight, addBarHeight())),
      );
      return { axis: 'y', sign: 1, start, min: TASKS_PANEL_H_MIN, max };
    },
    apply: (size) => tasksPanel?.setPanelHeight(size),
  });
  tasksSplitter.hidden = true;
  tasksPanel?.destroy();
  const tasksHandle = mountTasksPanel(tasksHost, {
    getPeriod: () => currentFromTo(),
    openDay: (day) => void openChronicleDay(day),
    // «Открыть источник» строки: хроно-строка ведёт в свою запись (правка на
    // строке задачи, пункт 3), прочие — прежним путём по дню строки.
    openRowSource: (row) => {
      if (row.kind === 'chronological') {
        void openChronicleTaskLine(row);
        return;
      }
      // Задача из ПОСТОЯННОГО комментария (0.16.1, пачка 3, пункт 1): у записи
      // «Дневника» такого источника нет, поэтому открываем карточку владельца,
      // вкладку «Основное» и правку комментария на строке задачи. Раньше строка
      // без дат не находила день, и команда молча ничего не делала.
      if (row.ownerType === 'thought') {
        openThoughtCommentTaskLine(row.ownerId, row.lineNo);
        return;
      }
      const day = row.due ?? row.periodFrom;
      if (day !== null) void openChronicleDay(day);
    },
    // Созданная «на сегодня» задача — сразу к её строке (0.16.1, пачка 4,
    // пункт 3): тот же вход, что у «Открыть источник», второй копии перехода
    // нет.
    openCreatedTask: (ref) => void openChronicleTaskLine(ref),
    onRecordsChanged: () => void refreshFeedAndCalendar(),
    // Свёрнутая панель не имеет высоты: слайдер прячется (пункт B ТЗ).
    onPanelCollapsed: (collapsed) => {
      tasksSplitter.hidden = collapsed;
    },
    // Экран смонтирован заранее (скрытый вид рабочего пространства):
    // стартовую загрузку панели делает `refresh()` входа в вид, иначе на
    // входе она шла поверх уже сделанной — два запроса на каждый срез
    // (ошибка 5616a8d9).
    deferInitialLoad: true,
  });
  tasksPanel = tasksHandle;
  // «Задачи и напоминания» — отдельная экранная панель «Дневника» (af1b8485
  // п. 8, задача dadb0706): сворачиваемая, заголовок — штатная кнопка панели
  // (`lib/ui/collapsible`), тело — список задач. Объявлена ДО ленты: порядок
  // объявления — порядок F6, поэтому обход идёт «Задачи → лента». Свёрнутость
  // читается у панели, запись в L4 делает её `setPanelCollapsed`; Enter на
  // свёрнутой — разворот и вход (двухуровневая модель, требование 6d842f7c).
  const tasksHeader = tasksHandle.panelHeader();
  const tasksBody = tasksHandle.panelBody();
  const tasksScreenPanel = declarePanel({
    id: 'chronicle.tasks',
    labelKey: 'tasks.panelTitle',
    root: tasksHandle.panelRoot(),
    ...(tasksHeader !== null ? { header: tasksHeader } : {}),
    ...(tasksBody !== null ? { body: tasksBody } : {}),
    collapsible: true,
    // Вход Enter идёт в строку задач, а не в кнопку сворачивания: заголовок
    // остаётся в полном Tab-обходе, но не перехватывает первый вход.
    headerInteractive: false,
    getCollapsed: () => tasksPanel?.panelCollapsed() ?? false,
    setCollapsed: (collapsed) => {
      tasksPanel?.setPanelCollapsed(collapsed);
    },
    caretContainerId: null,
    // Цель входа — текущая строка списка (метка `.is-current` — память панели),
    // иначе первая строка, иначе тело панели.
    firstFocusable: () => {
      const bodyEl = tasksPanel?.panelBody() ?? null;
      return (
        bodyEl?.querySelector<HTMLElement>('.is-current .ui-task-row-text') ??
        bodyEl?.querySelector<HTMLElement>('.ui-task-row-text') ??
        bodyEl ??
        tasksHandle.panelRoot()
      );
    },
  });
  // Центральная область «Дневника» — лента записей — экранная панель (задача
  // d0b7f292, элемент af1b8485). Цель входа — сам хост ленты: он Tab-стоп и
  // владелец клавиатурного курсора `feed-nav.ts`, поэтому Enter/F6 возвращают в
  // ленту. На других экранах хост скрыт классом `.hidden` — панель выпадает
  // из обхода (требование dbd411e1).
  const screenPanel = declarePanel({
    id: 'screen.chronicle',
    labelKey: 'panel.chronicle',
    root: feedWrap,
    caretContainerId: null,
    firstFocusable: () => feedWrap,
  });

  main.append(addBar, tasksHost, tasksSplitter, feedWrap);
  // Пересчёт каркаса после вставки в DOM: до неё высота панели добавления была
  // 0, и резерв результатов оказался заниженным (замечание Н1 репроверки
  // 4b755c93). `apply()` мерит узел заново и обновляет `--fp-results-min`.
  filterFrame?.apply();
  void refreshCalendarMarkers(calendarMarkersSnapshot());

  // Лента — запрос слоя: подписка на инвалидации ключа `chronicle-feed` (G3).
  bindChronicleFeed();
  // Привязка мысли к записи — общая операция нижнего слоя
  // (`lib/record-attach.ts`): экран даёт ей свежий DOM ленты, если она
  // смонтирована (0.17.2, задача c410ab3c, круг 2).
  registerRecordAttachRefresh(refreshFeedAndCalendar);

  wireChronicleApplyShortcut(hostEl);
  registerDropActions({
    chronicleAttach: (thoughtId, rowId) => void attachToRecord(rowId, [thoughtId]),
    chronicleNewEntry: (thoughtId) => void addRecord([thoughtId]),
    chronicleFilterAdd: (thoughtId) => addThoughtToFilter(thoughtId),
  });

  // Удаление мысли/связи, корзина и смена настройки «показывать содержимое
  // корзины» меняют состав ленты, «связей дня» и маркеров календаря, не двигая
  // ревизию комментариев (пачка 11, задача 173e8368). Перечитываем тем же
  // путём, что инвалидация слоя: сохранение глубины, затем календарь и счётчики.
  // Смена визуала мысли (название/иконка/цвета/стиль) меняет только облачка
  // «связей дня» — их блоки перерисовываются без перечитывания всей ленты
  // (0.16.1, задача 739eb698).
  const trashUnsub = onRoutedRealtimeEvent((event) => {
    if (host === null) return;
    if (event.network_id !== store.state.networkId) return;
    if (isTrashVisibilityEvent(event)) {
      scheduleChronicleFeedRefresh();
      return;
    }
    if (isThoughtVisualEvent(event) && dayLinksContain((event.data as { id: string }).id)) {
      scheduleDayLinksRefresh();
    }
  });

  const unsubscribe = store.subscribe(() => {
    if (host === null || !host.isConnected) return;
    const networkId = store.state.networkId;
    const tabId = store.state.activeTabId;
    if (
      networkId !== null &&
      networkIdSeen !== `${networkId}:${tabId ?? ''}` &&
      store.state.activeView === 'chronicle'
    ) {
      void ensureChronicleInitialised();
    }
    // Снимок отбора разобран без реестра свойств и ждёт переразбора: тик store —
    // штатный повтор чтения реестра (ошибка ad063c2f), в том числе переход в
    // `connected` после обрыва связи.
    if (
      pendingFilterSnapshot !== null &&
      networkId !== null &&
      store.state.activeView === 'chronicle'
    ) {
      void retryPendingFilterSnapshot();
    }
    // Смена первого дня недели сети (настройки мыслесети, требование
    // 1b77decd) перестраивает раскладку календаря сразу и пересчитывает
    // границы периода: сетка, подписи столбцов и неделя `$weekStart`/
    // `$weekEnd` не должны ждать перезапуска или переоткрытия вида.
    const firstDayOfWeek = networkFirstDayOfWeek();
    if (firstDayOfWeek !== calendarFirstDayOfWeek) {
      calendarFirstDayOfWeek = firstDayOfWeek;
      calendar?.setFirstDayOfWeek(firstDayOfWeek);
      syncCalendar();
      scheduleChronicleFeedRefresh();
      // Пороги группировки панели считают недели по этой же настройке.
      tasksPanel?.refresh();
      if (store.state.activeView === 'chronicle') {
        void refreshCalendarMarkers(calendarMarkersSnapshot());
      }
    }
    // Показ скрытого вида снимает отложенную пометку одним перезапросом
    // (ошибка 8e702d8c) — событий копилось сколько угодно, запрос один.
    if (store.state.activeView === 'chronicle' && fullRefreshPending) {
      fullRefreshPending = false;
      void refreshFeedAndCalendar();
    }
  });

  return () => {
    releaseFiltersControl();
    filtersPanel.remove();
    tasksScreenPanel.remove();
    screenPanel.remove();
    unmountChronicleFilterPanel();
    unsubscribe();
    trashUnsub();
    feedNav?.destroy();
    feedNav = null;
    // Привязка мысли к записи больше не зовёт обновление ленты этого экрана
    // (0.17.2, задача `c410ab3c`, микрокруг 2): снимаем регистрацию и отпускаем
    // узел списка — иначе вкладка редактора дёргала бы запрос ленты и рисовала
    // в отсоединённый DOM.
    registerRecordAttachRefresh(null);
    feedList = null;
    tasksPanel?.destroy();
    tasksPanel = null;
    // Календарь снимает каретку сетки дней и её регистрацию (fd6aa128).
    calendar?.destroy();
    calendar = null;
    filterFrame = null;
    appliedFilterHasCriteria = false;
    host = null;
  };
}

// ---------------------------------------------------------------------------
// Query / feed loading
// ---------------------------------------------------------------------------

/** Applies the current filter from scratch (the «Применить» path). */
async function applyFilter(): Promise<void> {
  // Пара и месяц снимаются ДО ожиданий: после `await` текущая сеть может быть
  // уже другой (окно openNetwork), и маркеры ушли бы чужим месяцем в неё
  // (ошибка 58c55bb9).
  const pair = currentScreenPair();
  if (pair === null) return;
  const markersSnapshot = calendarMarkersSnapshot();
  // Ручное применение снимает подсветку перехода.
  jumpHighlightId = null;
  persistState();
  await getHomeId(requireNetworkId()).catch(() => undefined);
  if (!isCurrentScreenPair(pair)) return;
  await reload();
  // Смена отбора показывает ленту с начала: reload пересобирает её с якорем,
  // поэтому позицию сбрасываем явно поверх.
  if (feedWrap !== null) feedWrap.scrollTop = 0;
  if (!isCurrentScreenPair(pair)) return;
  syncCalendar();
  void refreshCalendarMarkers(markersSnapshot);
  // Панель «Задачи и напоминания» живёт периодом отбора — применяем новый.
  tasksPanel?.refresh();
}

/**
 * Задержка показа индикатора долгой перезагрузки ленты в статус-строке, мс
 * (пачка 10, задача a33b5fc7): быстрый ответ не мелькает «Загрузкой…».
 */
export const FEED_LOADING_NOTICE_DELAY_MS = 300;

/**
 * Индикатор перечитывания ленты, когда содержимое уже показано: через
 * {@link FEED_LOADING_NOTICE_DELAY_MS} в статус-строке появляется «Загрузка…»,
 * по завершении операции сообщение гасится. Первая загрузка (лента пуста) идёт
 * прежним путём — `renderStatus('loading')` в области ленты, статус-бар её не
 * дублирует. `clear` идемпотентен и безопасен, если показ не состоялся.
 */
function startFeedLoadingNotice(): StatusMessageHold {
  let hold: StatusMessageHold | null = null;
  let timer: number | null = window.setTimeout(() => {
    timer = null;
    hold = holdStatusMessage(t('common.loading'));
  }, FEED_LOADING_NOTICE_DELAY_MS);
  return {
    clear: () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      hold?.clear();
      hold = null;
    },
  };
}

/**
 * Re-fetches the feed (used after edits and real-time events).
 *
 * `preserveDepth` — перезапрос до УЖЕ загруженной глубины (`rows.length`):
 * refresh текущего вида не должен терять дозагруженные «+50» страницы (ошибка
 * f5809943 — завершение правки записи сбрасывало прокрутку в начало). Страницы
 * собираются {@link collectRowsToDepth} ДО единственной перерисовки. Смена
 * отбора/периода идёт без флага: лента показывается с первой страницы (это
 * ожидаемое поведение, `applyFilter`/`jumpToRecord`).
 */
async function reload(preserveDepth = false): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || feedList === null) return;
  // Ответ адресуется паре на старте: после смены сети/вкладки запись ленты
  // перетёрла бы состояние новой пары (ошибка 58c55bb9). Запрос ушёл в СВОЮ
  // сеть, поэтому 422 не даёт, но строки чужой сети до перезапроса
  // показывались бы как лента текущей.
  const pair: ScreenPair = { networkId, tabId: store.state.activeTabId };
  // Отбор запроса — только от ЭТОЙ пары: в окне `openNetwork` сеть уже новая,
  // а отбор ещё прежней, и запрос с чужим типом получал 422 (ошибка 58c55bb9).
  if (!chronicleFilterIsCurrent(pair)) return;
  // Волна 24 (требование 7bc5c36d): применённые условия ленты задают индикатор
  // кнопки панели отборов (дефолт «$today–$today» и пустое дерево не считаются).
  appliedFilterHasCriteria = chronicleFilterHasCriteria();
  syncChronicleFilterIndicator();
  // Отбор — часть ключа запроса слоя: смена критериев/периода переносит снимок
  // на новый ключ (инвалидации роутера адресуют актуальный ключ).
  retargetChronicleFeed();
  const seq = ++querySeq;
  // «Связи дня» читаются ДО отрисовки ленты (пачка 9, задача ef6d1aab): блоки
  // дня появляются вместе с секциями, одним изменением содержимого. Период
  // известен до обоих запросов, поэтому чтение идёт параллельно страницам
  // записей — ожидание не удлиняет смену периода.
  const dayLinksPending = fetchDayLinks();
  // Уже показанное содержимое при перечитывании не прячем, а долгую загрузку
  // показываем в статус-строке (пачка 10, задача a33b5fc7) — без мелькания на
  // быстрых ответах. Статус в области ленты остаётся для первой загрузки,
  // когда показывать нечего (образец — панель задач редактора, пачка 4).
  const hasContent = feedHasContent();
  const loadingNotice = hasContent ? startFeedLoadingNotice() : null;
  if (!hasContent) renderStatus('loading');
  try {
    const def = chronicleQueryDefinition();
    // Диагностика ядра едет в каждой странице конверта `meta`; редактору нужна
    // диагностика ПЕРВОЙ страницы — адреса строк (требование 44d61c8a).
    let pageWarnings: unknown = undefined;
    const result = await collectRowsToDepth(
      preserveDepth ? rows.length : CHRONICLE_PAGE_SIZE,
      CHRONICLE_PAGE_SIZE,
      (offset, limit) =>
        etn.chronicle.query(networkId, { ...def, limit, offset }).then((page) => {
          if (offset === 0) pageWarnings = (page as { warnings?: unknown }).warnings;
          return page;
        }),
    );
    // Связи дня ждём до отрисовки: `renderFeed` строит секции дней уже с ними.
    const dayLinksNext = await dayLinksPending;
    if (seq !== querySeq) return;
    if (!isCurrentScreenPair(pair)) return;
    rows = result.rows;
    total = result.total;
    // Устаревшее чтение связей (период перечитан позже) не подменяет данные:
    // `null` — отрисовка пройдёт со снимком прежнего прохода, а его перечитает
    // более поздний запрос.
    if (dayLinksNext !== null) dayLinksData = dayLinksNext;
    pendingReconcile = false;
    // Успешный запрос: строки редактора получают актуальную диагностику ядра
    // (жёлтое — не блокирует; красное пришло бы ошибкой выше).
    setFilterServerIssues(filterIssuesFromQueryResult({ warnings: pageWarnings }));
    renderFeed();
    publishChronicleSnapshot();
  } catch (err) {
    if (seq !== querySeq) return;
    // Ошибка запроса прежней пары не относится к текущей сети/вкладке
    // (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pair)) return;
    // Красная диагностика ядра (`details.diagnostics`) — в строки редактора.
    setFilterServerIssues(filterIssuesFromQueryError(err));
    renderStatus('error', err);
  } finally {
    // Индикатор статус-строки снимается на любом исходе (успех, ошибка,
    // вытеснение более поздним запросом) и гасит ТОЛЬКО своё сообщение.
    loadingNotice?.clear();
  }
}

/**
 * Refresh ТЕКУЩЕГО вида с сохранением уже загруженной глубины ленты — единая
 * точка для всех локальных refresh-путей (0.10.2, ошибка f5809943 и её
 * продолжение b72e199e): правка/удаление записи и локальная вставка не должны
 * терять дозагруженные «+50» страницы. Смена отбора/периода идёт через
 * {@link reload} без флага — лента показывается с первой страницы.
 */
async function reloadKeepingDepth(): Promise<void> {
  await reload(true);
}

/** Fetches the next «+50» page and appends it (scroll pagination). */
async function loadMore(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || loadingMore || rows.length >= total) return;
  // Догруженная страница принадлежит паре на старте (ошибка 58c55bb9).
  const pair: ScreenPair = { networkId, tabId: store.state.activeTabId };
  // Отбор дозагрузки — тоже отбор ЭТОЙ пары (окно `openNetwork`: сеть новая,
  // отбор прежней пары — 422 «Тип … удалён из сети»).
  if (!chronicleFilterIsCurrent(pair)) return;
  // После локальной вставки offset-страница сдвинулась бы: подтягиваем первую
  // страницу заново (данные важнее экономии запроса); прокрутку держит renderFeed.
  // Глубину сохраняем — иначе перезапрос усекает ленту до одной страницы и
  // клампит прокрутку (тот же класс, что f5809943).
  if (pendingReconcile) {
    await reloadKeepingDepth();
    return;
  }
  loadingMore = true;
  const seq = querySeq;
  try {
    const result = await etn.chronicle.query(networkId, {
      ...chronicleQueryDefinition(),
      limit: CHRONICLE_PAGE_SIZE,
      offset: rows.length,
    });
    if (seq !== querySeq) return;
    // Пара сменилась, пока шло чтение: страница прежней пары в ленту не
    // дописывается (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pair)) return;
    rows = [...rows, ...result.rows];
    total = result.total;
    // Дозагрузка «+50» дописывает страницу — прокрутка не должна прыгать вверх.
    renderFeed();
    publishChronicleSnapshot();
  } catch {
    // A failed page keeps what is already shown; the next scroll retries.
  } finally {
    loadingMore = false;
  }
}

function maybeLoadMore(): void {
  if (feedWrap === null) return;
  const counters: ZonePagingCounters = { loaded: rows.length, total, loading: loadingMore };
  if (shouldLoadMore(counters, feedWrap)) void loadMore();
}

// ---------------------------------------------------------------------------
// Лента «Дневника» на слое данных (G3 тех.проекта 269016e2)
// ---------------------------------------------------------------------------
//
// Лента — производный запрос слоя под ключом `chronicle-feed:@<filter>`. На
// чужие изменения (комментарии/мысли/связи/типы/предпочтения) ключ гасит
// роутер (`event-router.ts`), на локальные мутации — их же инвалидация
// (`invalidateQueries`, mutator-путь). Экран применяет ОДИН путь — отложенный
// полный перезапрос ленты ДО уже загруженной глубины (окно дебаунса 250 мс
// сохранено, ошибка f5809943), после чего публикует снимок в кэш слоя.
// Прежний bespoke-инкремент (`realtime-apply.ts`, `applyChronicleRealtime`,
// `applyChronicleOps`, `invalidateChronicleThought`) снесён: классификация
// события вне слоя запрещена, решение «когда обновлять» принято слоем.

/** Ключ кэша-снимка ленты по ТЕКУЩЕМУ отбору (запрос слоя). */
function chronicleFilterKey(): string {
  return JSON.stringify(chronicleQueryDefinition());
}

let chronicleQueryKey: string | null = null;
let chronicleInvalidationUnsub: (() => void) | null = null;
let chronicleSnapshotSeq = 0;

/** Окно дебаунса перезапроса ленты: одна пачка событий → один перезапрос. */
const CHRONICLE_REFRESH_WINDOW_MS = 250;
let feedRefreshTimer: number | null = null;
/** Отложенное перечитывание «связей дня» при смене визуала мысли (739eb698). */
let dayLinksRefreshTimer: number | null = null;
/**
 * Скрытый экран получил событие (ошибка 8e702d8c): снимок грязный, перезапрос
 * отложен до показа вида «Дневник».
 */
let fullRefreshPending = false;

/** Зарегистрировать ключ снимка ленты в реестре (инвалидации его видят). */
function retargetChronicleFeed(): void {
  const key = queryKeys.chronicleFeed(chronicleFilterKey());
  if (key === chronicleQueryKey) return;
  chronicleQueryKey = key;
  registerQuery(key, null);
}

/** Подписать ленту на инвалидации своих ключей слоя (один раз). */
function bindChronicleFeed(): void {
  retargetChronicleFeed();
  if (chronicleInvalidationUnsub !== null) return;
  chronicleInvalidationUnsub = onQueryInvalidated((prefix, _keys, cause) => {
    // Содержимое ленты (записи): роутер гасит `chronicle-feed`.
    if (matchesKeyPrefix(prefix, 'chronicle-feed')) {
      if (feedEventRelevant(asRealtimeCause(cause), rows)) scheduleChronicleFeedRefresh();
      return;
    }
    // Правка/удаление мысли адресна: перечитываем ленту ТОЛЬКО если мысль видна
    // чипсом загруженной записи (замечание G3: невидимая правка не тратит запрос).
    if (prefix.startsWith('chronicle-thought:@')) {
      const id = prefix.slice('chronicle-thought:@'.length);
      if (
        rows.some((row) => row.targets.some((t) => t.kind === 'thought' && t.thought.id === id))
      ) {
        scheduleChronicleFeedRefresh();
      }
      return;
    }
    // Связь-чипс — симметрично.
    if (prefix.startsWith('chronicle-link:@')) {
      const id = prefix.slice('chronicle-link:@'.length);
      if (rows.some((row) => row.targets.some((t) => t.kind === 'link' && t.link.id === id))) {
        scheduleChronicleFeedRefresh();
      }
    }
  });
}

/**
 * Отложенный перезапрос ленты по инвалидации слоя. Глубину ленты сохраняем
 * (`reloadKeepingDepth`) — дозагруженные «+50» не теряются, прокрутка не
 * прыгает (ошибка f5809943); календарь и его счётчики синхронизируются следом.
 *
 * Скрытый экран (активен другой вид) сетевых перезагрузок вхолостую не гоняет —
 * по образцу «Структур» (ошибка 8e702d8c): помечаем снимок «грязным», перезапрос
 * идёт при показе вида (см. store-подписчик в `mountChronicle`).
 */
function scheduleChronicleFeedRefresh(): void {
  if (host === null) return;
  if (store.state.activeView !== 'chronicle') {
    fullRefreshPending = true;
    return;
  }
  if (feedRefreshTimer !== null) window.clearTimeout(feedRefreshTimer);
  feedRefreshTimer = window.setTimeout(() => {
    feedRefreshTimer = null;
    if (host === null) return;
    void refreshFeedAndCalendar();
  }, CHRONICLE_REFRESH_WINDOW_MS);
}

/**
 * Перезапрос ленты до глубины + синхронизация календаря и счётчиков.
 *
 * Снимает отложенный перезапрос окна дебаунса: локальная мутация, которой
 * нужен свежий DOM сразу (например, прокрутка к перемещённой записи), зовёт
 * этот путь напрямую — второй сетевой заход не планируется.
 */
async function refreshFeedAndCalendar(): Promise<void> {
  if (feedRefreshTimer !== null) {
    window.clearTimeout(feedRefreshTimer);
    feedRefreshTimer = null;
  }
  // Пара и месяц — на входе: перезапрос, переживший смену сети/вкладки, не
  // должен посчитать календарь новой сети чужим месяцем (ошибка 58c55bb9).
  const pair = currentScreenPair();
  if (pair === null) return;
  const markersSnapshot = calendarMarkersSnapshot();
  await reloadKeepingDepth();
  if (!isCurrentScreenPair(pair)) return;
  syncCalendar();
  void refreshCalendarMarkers(markersSnapshot);
}

/** Опубликовать снимок ленты в кэш слоя (наблюдатели/диагностика). */
export function publishChronicleSnapshot(): void {
  retargetChronicleFeed();
  if (chronicleQueryKey === null) return;
  setQueryData(chronicleQueryKey, { seq: ++chronicleSnapshotSeq, rows, total });
}

/** В ленте есть что показывать: строки уже отрисованы либо есть секции дней. */
function feedHasContent(): boolean {
  if (rows.length > 0) return true;
  return feedList !== null && feedList.querySelector('.diary-day') !== null;
}

function renderStatus(kind: 'loading' | 'error', err?: unknown): void {
  if (statusEl === null) return;
  statusEl.hidden = false;
  if (kind === 'loading') {
    statusEl.replaceChildren(span(t('common.loading'), 'muted'));
  } else {
    statusEl.replaceChildren(operationError(err));
  }
  if (feedList !== null) feedList.hidden = kind === 'error';
}

// ---------------------------------------------------------------------------
// Feed rendering
// ---------------------------------------------------------------------------

/**
 * Первый день недели открытой сети (ISO 1 = пн … 7 = вс, требование 1b77decd) —
 * общая настройка календарных виджетов и календарных токенов. Нет сети или
 * настройки — понедельник (поведение по умолчанию).
 */
function networkFirstDayOfWeek(): number {
  const value = store.state.network?.first_day_of_week;
  return typeof value === 'number' && value >= 1 && value <= 7 ? value : 1;
}

/** Локальный день записи HOME — границы применённого периода ленты.
 *  Период — строка «Период записи» дерева (панель отбора, задача 608ecb79). */
function currentFromTo(): { from: string; to: string } {
  const period = chroniclePeriod();
  const fdw = networkFirstDayOfWeek();
  return {
    from: resolvePeriodDay(period.from, todayLocal(), fdw),
    to: resolvePeriodDay(period.to, todayLocal(), fdw),
  };
}

/** Маркеры дня для календаря (пусто — клетка без маркеров). */
function dayMarkers(day: string): readonly CalendarMarkerKind[] {
  return calendarMarkersByDay.get(day) ?? [];
}

/** Действия блока «Связи дня»: карточки владельцев и переход к дню источника. */
function dayLinksActions(): DayLinksActions {
  return {
    openThought: (id) => void openChronicleThought(id),
    // Подпись свойства датового факта (задача 3054fe86): та же мысль, но
    // редактор открывает вкладку «Свойства» и показывает строку свойства.
    openThoughtProperty: (id, propertyId) => void openChronicleThoughtProperty(id, propertyId),
    openSource: (source) => {
      if (source.owner_type === 'thought') {
        void openChronicleThought(source.owner_id);
        return;
      }
      if (source.owner_type === 'link') {
        void openChronicleLinkById(source.owner_id);
        return;
      }
      // Публикация: ленивый импорт — статический замкнул бы цикл экранов.
      void import('../active-view.js').then((mod) =>
        mod.openPublicationInWorkspace(source.owner_id),
      );
    },
    openSourceDay: (day) => void openChronicleDay(day),
  };
}

/**
 * Прочитать «связи дня» применённого периода. Отрисовку НЕ делает — данные
 * нужны вызывающему ДО `renderFeed` (пачка 9). `null` — чтение устарело: пока
 * шёл запрос, период перечитан более поздним проходом (`dayLinksSeq`).
 * Таблица проекции индексная, поэтому чтение одно на ленту: разбор по дням
 * делает клиент (`groupDayLinks`).
 */
async function fetchDayLinks(): Promise<Map<string, DayLinksData> | null> {
  const networkId = store.state.networkId;
  if (networkId === null) return null;
  const { from, to } = currentFromTo();
  const seq = (dayLinksSeq += 1);
  let next: Map<string, DayLinksData>;
  try {
    const result = await etn.chronicle.dayLinks(networkId, { from, to });
    next = groupDayLinks(result);
  } catch {
    // Сбой чтения блока не ломает ленту: блоки остаются пустыми до повтора.
    next = new Map();
  }
  return seq === dayLinksSeq ? next : null;
}

/**
 * Отложить перечитывание «связей дня» по событию смены визуала мысли (0.16.1,
 * задача 739eb698). Лента записей от такой правки не меняется — перезапрашивать
 * её незачем; облачка блока дня читают канон отображения из ответа
 * `chronicle.dayLinks`. Дебаунс склеивает пачку событий в один запрос.
 */
function scheduleDayLinksRefresh(): void {
  if (host === null) return;
  if (store.state.activeView !== 'chronicle') {
    // Скрытый вид перечитает связи при показе (`fullRefreshPending` → reload).
    fullRefreshPending = true;
    return;
  }
  if (dayLinksRefreshTimer !== null) window.clearTimeout(dayLinksRefreshTimer);
  dayLinksRefreshTimer = window.setTimeout(() => {
    dayLinksRefreshTimer = null;
    if (host === null) return;
    void refreshDayLinks();
  }, CHRONICLE_REFRESH_WINDOW_MS);
}

/**
 * Перечитать «связи дня» за применённый период и обновить блоки уже
 * отрисованных дней (точечные пути: локальная вставка записи, ручной refresh).
 * Смена периода сюда не ходит — `reload` читает связи до единственной
 * отрисовки ленты.
 */
async function refreshDayLinks(): Promise<void> {
  if (feedList === null) return;
  const next = await fetchDayLinks();
  if (next === null) return;
  dayLinksData = next;
  // Состав дней мог измениться: день без своих записей, но со «связями дня»,
  // обязан появиться секцией (замечание финальной приёмки 399c25d5). Секции
  // дней строит `renderFeed` — при расхождении перерисовываем ленту (keyed-
  // сверка не тронет существующие узлы и прокрутку).
  const expected = feedDays().map((day) => day.day);
  const rendered = Array.from(feedList.querySelectorAll<HTMLElement>('.diary-day')).map(
    (section) => section.dataset['day'] ?? '',
  );
  if (expected.length !== rendered.length || expected.some((day) => !rendered.includes(day))) {
    renderFeed();
    return;
  }
  const actions = dayLinksActions();
  for (const section of Array.from(feedList.querySelectorAll<HTMLElement>('.diary-day'))) {
    const day = section.dataset['day'] ?? '';
    const block = section.querySelector<HTMLElement>('.diary-day-links');
    if (block !== null) renderDayLinks(block, dayLinksData.get(day), actions);
  }
}

/**
 * Дни ленты за применённый период: локальные дни записей (порядок сервера) плюс
 * дни, у которых есть ТОЛЬКО «связи дня» (`withLinkDays`, замечание финальной
 * приёмки 399c25d5). Одна точка правды и для `renderFeed`, и для проверки
 * состава секций в `refreshDayLinks`.
 */
function feedDays(): DiaryDay[] {
  const { from, to } = currentFromTo();
  // Направление сортировки ленты (0.10.1, итерация приёмки №8, п.3): сервер
  // отдаёт строки в выбранном порядке, клиент уважает его и в группировке дней.
  const order = getFilterState().order;
  return withLinkDays(groupByLocalDays(rows, { from, to, order }), dayLinksData, {
    from,
    to,
    order,
  });
}

function renderFeed(): void {
  const list = feedList;
  if (list === null) return;
  if (statusEl !== null) statusEl.hidden = true;
  list.hidden = false;

  // Дни ленты — записи + дни, у которых есть только «связи дня» (`feedDays`).
  const days = feedDays();
  // Маркеры календаря приходят из отдельного запроса по месяцу
  // (`refreshCalendarMarkers`) — они не зависят от применённого периода, поэтому
  // видны и на выделенной, и на невыделенной дате (0.16.1, требование ab9d627b).
  // Инкрементальное обновление ленты (уровень 2 тех.проекта `1d48df6d`):
  // ВНЕШНИЙ уровень — группы дней по ключу дня (`data-day`), ВНУТРЕННИЙ —
  // карточки записей по `data-row-key`. Неизменные узлы не пересоздаются,
  // поэтому прокрутка, hover, фокус и открытые редакторы переживают правку
  // записи, realtime-перезапрос и дозагрузку «+50».
  reconcileKeyed(list, days, {
    keyAttr: 'data-day',
    key: (day) => day.day,
    build: (day) => buildDaySection(day.day),
    update: (section, day) => updateDaySection(section, day.day),
  });

  const linkActions = dayLinksActions();
  for (const day of days) {
    const section = findDaySection(list, day.day);
    if (section === null) continue;
    const dayList = section.querySelector<HTMLElement>('.diary-day-list');
    if (dayList === null) continue;
    reconcileKeyed(dayList, day.rows, {
      keyAttr: TABLE_ROW_KEY_ATTR,
      key: (row) => row.id,
      // День передаём ЯВНО: `reconcileKeyed` зовёт `build`/`update` ДО вставки
      // узла в DOM, поэтому `dayOfCard(card)` в этот момент ещё null, и
      // восстановление сохранённой свёрнутости не сработало бы (блокер проверки
      // 41ed99ab, круг 1).
      build: (row) => buildRecordCard(row, day.day),
      update: (card, row) => updateRecordCard(card, row, day.day),
    });
    // «Связи дня» — между записями и хвостом дня (элемент 8ecc30cd).
    const linksBlock = section.querySelector<HTMLElement>('.diary-day-links');
    if (linksBlock !== null) {
      renderDayLinks(linksBlock, dayLinksData.get(day.day), linkActions);
    }
  }

  // Хвост ленты («пусто»/«осталось N») — вне reconcile, монтируется после:
  // пересобирается целиком на каждой отрисовке.
  if (days.length === 0) {
    list.append(el('div', 'chron-feed-empty muted', t('diary.feedEmpty')));
  } else if (rows.length < total) {
    list.append(el('div', 'chron-feed-more muted', t('diary.moreLeft', [rows.length, total])));
  }
  // Переприменить выделение «текущей» сущности после перерисовки (требование
  // 165323a7): оно сохраняется, если сущность ещё видима, и сбрасывается иначе.
  feedNav?.refresh();
}

/**
 * Строка ленты из только что созданной записи (0.10.1, итерация приёмки №8,
 * п.2). `Comment` не несёт развёрнутых целей, поэтому не-HOME привязки
 * доразрешаются точечным чтением мысли (`etn.thoughts.get`; `Thought`
 * структурно включает `ThoughtRef`). Любая неурядица возвращает `null` —
 * вызывающий откатывается на полную перезагрузку ленты (в этом случае
 * спокойствие позиции не гарантируется, зато данные точны).
 */
async function localRowFromComment(comment: Comment, home: string): Promise<ChronicleRow | null> {
  const targets = await resolveRowTargets(comment.targets, home);
  if (targets === null) return null;
  return {
    id: comment.id,
    title: comment.title,
    valid_from: comment.valid_from,
    valid_to: comment.valid_to,
    use_time: comment.use_time === true,
    version: comment.version,
    created_at: comment.created_at,
    updated_at: comment.updated_at,
    created_by: comment.created_by,
    updated_by: comment.updated_by,
    // Производный заголовок записи с пустым `title` берётся из тела (0.10.2,
    // задача 41ed99ab): у локальной строки `snippet` считается из `body_md`.
    snippet: recordTitleFromBody(comment.body_md),
    body_html: comment.body_html,
    targets,
  };
}

/**
 * Привязки записи для ленты: HOME — служебная и в чипсах не показывается,
 * остальные мысли доразрешаются точечным чтением (`etn.thoughts.get`).
 * `null` — встретилась не-support'имая привязка (связь) или доар не удался;
 * вызывающий откатывается на полную перезагрузку (realtime) либо на серверную
 * строку.
 */
async function resolveRowTargets(
  targets: readonly CommentTarget[],
  home: string,
): Promise<ChronicleTarget[] | null> {
  const networkId = requireNetworkId();
  const out: ChronicleTarget[] = [];
  for (const target of targets) {
    if (target.owner_type !== 'thought') return null;
    if (target.owner_id === home) continue;
    try {
      const thought = await etn.thoughts.get(networkId, target.owner_id);
      out.push({ kind: 'thought', thought });
    } catch {
      return null;
    }
  }
  return out;
}

/**
 * Локальная вставка только что созданной записи: строка встаёт на своё место
 * (`insertRowByDay`), лента пересобирается keyed-сверкой без сетевого
 * перезапроса — соседние карточки и прокрутка сохраняются. Маркеры дня
 * календаря обновляются сразу (`syncCalendar` + `refreshCalendarMarkers`).
 *
 * Дедупликация по id: строку могла вставить другая ветка (realtime-событие,
 * перезагрузка/сверка) — повторная вставка дала бы ленте два узла с одним
 * ключом и уронила `reconcileKeyed`. Строка уже в ленте — вторую не вставляем,
 * но СЛИВАЕМ свежие поля.
 */
async function insertCreatedRecord(row: ChronicleRow): Promise<void> {
  if (hasRowId(rows, row.id)) {
    rows = rows.map((existing) => (existing.id === row.id ? row : existing));
  } else {
    rows = insertRowByDay(rows, row, getFilterState().order);
    total += 1;
  }
  pendingReconcile = true;
  renderFeed();
  void refreshDayLinks();
  publishChronicleSnapshot();
  syncCalendar();
  void refreshCalendarMarkers(calendarMarkersSnapshot());
  feedNav?.refresh();
}

/**
 * «Добавить запись» из палитры команд на панели «Дневник»: тот же путь, что у
 * кнопки `diary.addRecord` (задача `d08bb4b0`).
 */
export function createChronicleRecord(): void {
  void addRecord();
}

/**
 * «Добавить»: СРАЗУ создаёт обычную хроно-запись (привязки — HOME и, при
 * drop-жесте, указанные мысли; дата — `clamp(сегодня, период)`, текущее время),
 * без заголовка и текста. Карточка встаёт на место локально и открывается в
 * единой правке с фокусом в заголовке (требование 26f0aa52, модель немедленного
 * создания). Пустые записи не чистятся автоматически.
 */
async function addRecord(presetThoughtIds: string[] = []): Promise<void> {
  if (host === null) return;
  const period = chroniclePeriod();
  const targetDay = clampPseudoDate(
    todayLocal(),
    resolvePeriodDay(period.from, todayLocal(), networkFirstDayOfWeek()),
    resolvePeriodDay(period.to, todayLocal(), networkFirstDayOfWeek()),
  );
  const networkId = requireNetworkId();
  try {
    const home = await getHomeId(requireNetworkId());
    const targets: CommentTarget[] = [{ owner_type: 'thought', owner_id: home }];
    for (const id of presetThoughtIds) {
      if (id === home || targets.some((t) => t.owner_id === id)) continue;
      targets.push({ owner_type: 'thought', owner_id: id });
    }
    // Дата — указанный день + текущее время (ADR 994d076a): голую дату не шлём,
    // `valid_to` обязан быть непустым (требование d58aa1a4).
    const now = new Date().toISOString();
    const { from: validFrom, to: validTo } = resolvePeriodInstants(
      { from: targetDay, to: targetDay },
      { from: now, to: now },
    );
    const created = await etn.comments.createMulti(networkId, targets, {
      kind: 'chronological',
      title: null,
      body_md: '',
      valid_from: validFrom,
      valid_to: validTo,
      use_time: false,
    });
    const localRow = await localRowFromComment(created, home);
    if (localRow === null) {
      await reload();
      syncCalendar();
      return;
    }
    await insertCreatedRecord(localRow);
    // Новая карточка — сразу в правке, фокус в поле заголовка.
    const card = feedList?.querySelector<HTMLElement>(`[${TABLE_ROW_KEY_ATTR}="${created.id}"]`);
    if (card !== null && card !== undefined) {
      feedNav?.selectRecord(created.id, localDay(created.valid_from));
      cardEditors.get(card)?.openTitle();
    }
  } catch (err) {
    notice(t('diary.createFailed', [errText(err)]), 'error');
  }
}
/** Свернуть/развернуть все показанные группы дат И тела записей (кнопки панели). */
function setAllDaysCollapsed(collapsed: boolean): void {
  collapsedDays.clear();
  collapsedRecords.clear();
  const { from, to } = currentFromTo();
  if (collapsed) {
    for (const day of groupByLocalDays(rows, { from, to })) {
      collapsedDays.add(day.day);
      for (const row of day.rows) collapsedRecords.add(recordCollapseKey(day.day, row.id));
    }
  }
  // Переключение секций НА МЕСТЕ (требование 165323a7) — фокус и прокрутка
  // сохраняются. Ключи свёрнутости собираем и с ФАКТИЧЕСКИХ карточек DOM, а не
  // только с `rows`: дозагруженные «+50» карточки могли ещё не попасть в `rows`
  // на момент нажатия, и «Свернуть все» оставляло их развёрнутыми (замечание
  // проверки 41ed99ab, круг 1).
  if (feedList !== null) {
    const labels = dayGroupLabels();
    const recLabels = recordGroupLabels();
    let touched = false;
    for (const section of Array.from(feedList.querySelectorAll<HTMLElement>('.diary-day'))) {
      const day = section.dataset['day'] ?? '';
      if (day === '') continue;
      applyDayCollapsed(section, collapsed, labels);
      // Кнопки верхней панели действуют и на записи (0.10.2, задача 41ed99ab).
      for (const card of Array.from(section.querySelectorAll<HTMLElement>('.diary-record'))) {
        const id = card.getAttribute(TABLE_ROW_KEY_ATTR) ?? '';
        if (id === '') continue;
        if (collapsed) collapsedRecords.add(recordCollapseKey(day, id));
        applyRecordCollapsed(card, collapsed, recLabels);
      }
      touched = true;
    }
    if (touched) {
      persistCollapsedDays();
      persistCollapsedRecords();
      feedNav?.refresh();
      return;
    }
  }
  persistCollapsedDays();
  persistCollapsedRecords();
  renderFeed();
}

/**
 * Секция дня ленты: заголовок-кнопка сворачивания + пустой список записей.
 * Список наполняется отдельным (внутренним) keyed-проходом `renderFeed`.
 */
/** Пункты контекст-меню дня — единый состав для правого клика и Shift+F10. */
function dayMenuItems(day: string): MenuItem[] {
  return [
    menuAction(t('diary.collapseDayRecords'), () => setDayRecordsCollapsed(day, true)),
    menuAction(t('diary.expandDayRecords'), () => setDayRecordsCollapsed(day, false)),
  ];
}

function buildDaySection(day: string): HTMLElement {
  const section = div('diary-day');
  section.dataset['day'] = day;
  // Заголовок — кнопка: клик сворачивает/разворачивает группу (0.10.1,
  // приёмка №2). Шрифт даты — вдвое крупнее (CSS-токен темы).
  const head = uiButton({
    label: formatDayLabel(day),
    role: 'ghost',
    class: 'diary-day-head',
    onClick: () => toggleDayCollapsed(day),
  });
  // Выходной день (сб/вс) красится отдельным токеном (0.10.2, задача 41ed99ab).
  if (isWeekend(day)) head.classList.add('is-weekend');
  // Контекстное меню группы дня: обе команды записей дня доступны всегда.
  head.addEventListener('contextmenu', (event: MouseEvent) => {
    event.preventDefault();
    showMenuAt(event.clientX, event.clientY, dayMenuItems(day));
  });
  head.prepend(svgIcon('chevron-down', 18));
  const list = div('diary-day-list');
  // Блок «Связи дня» (0.16.1, элемент 8ecc30cd) — после записей дня; данные
  // приходят отдельным чтением периода, до него блок скрыт.
  section.append(head, list, buildDayLinksBlock());
  // Начальное состояние группы — тем же помощником, что и in-place переключение
  // (одна точка правды о классах/атрибутах свёрнутой группы).
  applyDayCollapsed(section, collapsedDays.has(day), dayGroupLabels());
  return section;
}

/** Обновление существующей секции дня при keyed-сверке: свёрнутость на месте. */
function updateDaySection(section: HTMLElement, day: string): void {
  applyDayCollapsed(section, collapsedDays.has(day), dayGroupLabels());
}

// ---------------------------------------------------------------------------
// Record card
// ---------------------------------------------------------------------------

/** Карточка записи ленты. Ключ строки (`data-row-key`) вешает keyed-сверка. */
function buildRecordCard(row: ChronicleRow, day: string): HTMLElement {
  const card = div('diary-record');
  // `data-row-key` ставится атрибутом: `dataset['data-row-key']` бросает
  // исключение (имя свойства dataset не может содержать дефис) — ошибка
  // 6 сентября (0.10.1, дефект приёмки).
  card.setAttribute(TABLE_ROW_KEY_ATTR, row.id);
  fillRecordCard(card, row, day);
  return card;
}

/**
 * Обновление существующей карточки при keyed-сверке: перерисовывается ТОЛЬКО
 * содержимое, сам узел карточки (и его DOM-позиция) сохраняется, поэтому правка
 * одной записи не пересоздаёт соседние карточки и не сбрасывает прокрутку.
 * Карточка В ЕДИНОЙ ПРАВКЕ не пересобирается: пересборка отсоединила бы живой
 * редактор и потеряла несохранённый текст. То же — пока вход в правку В ПОЛЁТЕ
 * (тело дочитывается перед созданием поля): пересборка отсоединила бы тело, и
 * вход терялся бы (гонка пачки 4, вердикт `6df70910`). При этом шапка
 * (дата/период и облачка привязок) — не поля правки, её обновляет `syncHead`
 * (78d600c9).
 */
function updateRecordCard(card: HTMLElement, row: ChronicleRow, day: string): void {
  const editor = cardEditors.get(card);
  // Карточка в единой правке: живой редактор (заголовок/тело) не пересобираем —
  // иначе отсоединится поле и потеряется набранный текст. Но дата/период и
  // облачка привязок — НЕ поля правки, а часть модели записи: шапка
  // синхронизируется сразу. Без этого добавленная к несохранённой записи мысль
  // появлялась в шапке только после сохранения (ошибка 78d600c9).
  if (editor !== undefined && (editor.editing() || editor.pendingEdit())) {
    editor.syncHead(row);
    // Открытая правка держит черновик: свежее тело источника подтягивается в
    // поле, иначе там остаётся устаревший текст (замечание вердикта 6df70910).
    if (editor.editing()) editor.syncBody(row);
    return;
  }
  fillRecordCard(card, row, day);
}

/**
 * Наполнить карточку содержимым записи (общая сборка и обновление) и завести
 * ЕДИНЫЙ контроллер её правки (ТП «Дневник без псевдослота»).
 *
 * Шапка (строка полей + строка заголовка) собирается единым конструктором
 * `buildRecordHead`; строка 1 — дата/период, облачка привязок, «+ мысль», меню
 * записи. Тело — оболочка комментария (`lib/ui/comment.ts`): в просмотре полный
 * `body_html`, в правке — общее поле markdown. Запись со ссылкой-трансклюзией
 * достраивается полем markdown уже в просмотре (серверный `body_html` её не
 * разворачивает — ошибка `e5e1f609`), см. `htmlHasTransclusionMarkup`.
 *
 * Режим правки принадлежит КАРТОЧКЕ: вход в правку заголовка ИЛИ тела открывает
 * оба поля; Ctrl+Enter / «Записать» / клик вне пишут оба одним PATCH; Esc /
 * «Отменить» откатывают оба (требование 26f0aa52).
 */
function fillRecordCard(card: HTMLElement, row: ChronicleRow, day: string): void {
  // Запись, к которой выполнен переход поиска, подсвечена (T7); при правке
  // класс пересчитывается (запись могла перестать быть целью перехода).
  card.classList.toggle('diary-record-target', row.id === jumpHighlightId);

  // Тело просмотра (0.15.1, ошибка 50a94510): REST-дефолт формата тела — `both`,
  // поэтому клиент `body_html` получает всегда. Общий `ChronicleRow` допускает
  // его отсутствие (агентский `body: 'md'`) — нормализуем один раз.
  const bodyHtml = row.body_html ?? '';

  let editing = false;
  /** Вход в правку запрошен, поле ещё дочитывает тело (гонка с пересборкой). */
  let enterPending = false;
  /** md тела загружен (лента несёт только `body_html`/`snippet`). */
  let bodyLoaded = false;
  let bodyDraft = '';
  /**
   * Markdown последнего успешного коммита (или построения) поля — к нему
   * возвращает черновик `Esc` (ошибка `1d696c75`, тот же класс, что `7e669fe4`).
   * Поле по `Esc` откатывается только визуально: `commitOrRevert` делает
   * `editor.setValue(currentMd, true)` (`silent` — `onInput` не приходит) и
   * зовёт `onCancel`, поэтому без явного восстановления `bodyDraft` оставался с
   * отменённым текстом — а он уходит в `md:` при ПЕРЕсборке поля (образец —
   * `committedMd` в `screens/settings.ts`).
   */
  let committedMd = '';
  /**
   * Последний известный СЕРВЕРНЫЙ `body_md` — база сравнения «пользователь
   * ничего не набрал поверх» при синхронизации открытой правки.
   */
  let serverMd = '';
  /** Версия записи, для которой черновик уже сверен с источником. */
  let knownVersion = row.version;
  let widget: HTMLElement | null = null;
  /**
   * Догрузка `body_md` и создание поля — ОДИН промис на карточку (0.17.2,
   * задача `c410ab3c`, микрокруг 2): два быстрых contextmenu/двойных клика во
   * время догрузки ждут ту же загрузку, а не шлют второй GET и не создают
   * второе поле. Неудача кеш не держит — повторный вход пробует снова.
   */
  let widgetLoad: Promise<HTMLElement | null> | null = null;
  let title: RecordTitleHandle | null = null;

  /**
   * Действия пары «заголовок ↔ тело» единой правки: правило фокуса живёт в
   * `record-edit-pair.ts` (проверяется без Electron), экран даёт реализации.
   * 0.16.1, блокер `84c71c37`: программно открытый заголовок фокус не забирает.
   */
  const recordEditActions: RecordEditPairActions = {
    bodyEditing: () => editing,
    titleEditing: () => title?.isEditing() === true,
    openTitle: () => title?.beginEdit(false),
    closeTitle: () => title?.endEdit(false, false),
    // Вход начался с ЗАГОЛОВКА: тело открывается, фокус остаётся в заголовке —
    // так решает `enterBodyEdit('title')` (дочитывание тела его не перебивает).
    enterBodyEdit: () => void enterBodyEdit('title'),
    focusFeedNavigation: () => feedNav?.focusNavigation(),
  };

  const shell = commentShell({ variant: 'plain' });
  const body = div('diary-record-body');
  // Тело просмотра — статичный `body_html`; декорируем его теми же шагами, что и
  // поле markdown (авто-подсветка упоминаний). Держим элемент для декорации.
  const recordView = renderRecordView(shell, { body_html: bodyHtml });
  // Просроченные задачи в тексте записи красным — там, где они фактически
  // записаны (0.16.1, пачка 7): тот же вид, что у строки панели, по готовому
  // DOM (`data-wiki-date` чекбокс-пункта).
  markOverdueTaskItems(recordView);
  body.append(shell.root);
  // Сворачивание заголовков в просмотре записи — тем же механизмом, что у
  // комментария мысли (ошибка c91a0067): статичный `body_html` без декоратора
  // не сворачивался, хотя в правке сворачивание работает. Владелец состояния —
  // сам хроно-комментарий (`row.id`): иначе записи одной мысли делили бы
  // свёрнутость. Это забота ЭКРАНА: `record-body.ts` остаётся чистым.
  const collapseNetworkId = store.state.networkId;
  if (collapseNetworkId !== null && bodyHtml.trim() !== '') {
    // Резолв ID-форм wiki-ссылок (`[[#<id>]]` / `[[n:<net>#<id>]]`) в просмотре
    // записи (ошибка ab8b6da8): серверный `body_html` отдаёт такие ссылки пустым
    // спаном `<span class="wiki-link" data-wiki-id>` — имя мысли подставляет
    // клиент. Просмотр комментария несёт одни и те же декорации в любом месте
    // (требование d574d116, «Подключается в полях просмотра комментария,
    // дневника и в сниппетах»): поле markdown резолвит ссылки в своём
    // `paintView`, лента «Дневника» обязана делать то же — иначе в режиме
    // ПРОСМОТРА ссылки на мысли невидимы (в правке имя подтягивает wikiIdPlugin).
    void resolveWikiLinksInDom(recordView, collapseNetworkId);
    decorateCommentView(recordView, createCommentCollapseState(collapseNetworkId, row.id));
    // Чекбоксы задач в СТАТИЧНОМ просмотре записи кликабельны (0.16.1, задача
    // `cfb8cb72`, пункт 8): клик переключает `- [ ]` ↔ `- [x]` в `body_md`
    // источника. Панели задач/напоминаний светят «Обновить» штатно — запись
    // публикует `comment.updated`, отдельной проводки из ленты нет.
    wireTaskCheckboxes(recordView, () => ({
      commentId: row.id,
      /**
       * Точечное обновление снапшота записи (0.16.1, уточнение 2026-11-19,
       * пункт 9). Прежде здесь гасился ключ ленты: полный перезапрос
       * пересобирал карточку и уводил прокрутку ленты вверх. Теперь строка
       * ленты получает ровно те поля, что изменились, — keyed-сверка видит
       * равенство и НЕ пересобирает карточку. Отложенный realtime-перезапрос
       * (событие `comment.updated` гасит ключ слоя) сравнивает свежие данные с
       * уже обновлённой строкой и тоже не трогает DOM: прокрутка, hover и фокус
       * живут.
       */
      onSaved: (md, html, comment) => {
        row.body_html = html;
        row.version = comment.version;
        row.updated_at = comment.updated_at;
        row.updated_by = comment.updated_by;
        row.snippet = recordTitleFromBody(md);
        bodyDraft = md;
        serverMd = md;
        // Запись чекбокса задачи — коммит тела: `Esc` следующей правки
        // возвращает к нему (ошибка `1d696c75`).
        committedMd = md;
        bodyLoaded = true;
      },
    }));
  }

  /**
   * Цель вложения/исключения упоминаний записи на момент обращения (первая
   * привязанная мысль, иначе HOME). Геттер, а не значение: `homeId` может
   * разрешиться позже сборки карточки, а `row.targets` — смениться к правке.
   */
  const currentOwner = (): { ownerType: 'thought'; ownerId: string } | null =>
    attachmentOwnerForRow(row.targets, currentHomeId());

  /**
   * Цели записи для проверки чужого захвата (0.17.2, задача `c410ab3c`,
   * круг 2): сервер запрещает запись комментария при захвате ЛЮБОЙ его цели
   * (`comment_targets`, ошибка 68be6829), поэтому гейт правки и действий
   * ПРОСМОТРА спрашивает весь набор чипсов, а не только владельца вложения.
   * Геттер: привязки могут смениться, пока карточка открыта.
   */
  const recordLockTargets = (): CommentLockTarget[] =>
    row.targets.map((target) =>
      target.kind === 'thought'
        ? { owner_type: 'thought', owner_id: target.thought.id }
        : { owner_type: 'link', owner_id: target.link.id },
    );

  // Просмотр записи — статичный `body_html` БЕЗ поля markdown (`.md-field`),
  // поэтому клик по легаси-ссылке `[[Имя]]` в ленте не находил контекста
  // владельца и показывал «Мысль «…» не найдена.» вместо диалога создания
  // (дефект визуальной проверки, задача 8e4e3dc5). Привязываем владельца
  // записи к корню оболочки ленивым источником: `homeId` разрешается позже
  // сборки карточки, а к моменту клика — уже да (`attachmentOwnerForRow`
  // отдаёт HOME, когда у записи нет привязанных мыслей).
  bindWikiCreateContext(shell.root, () => currentOwner());

  /**
   * Создать поле markdown тела при первом входе в правку (ленивое создание).
   * Полный `body_md` ленты не несёт — он точечно дочитывается `etn.comments.get`
   * (как и раньше). `null` — загрузка не удалась (сообщение уже показано).
   * Зовётся только через `ensureWidget` — тот кеширует незавершённую загрузку.
   */
  const loadWidget = async (): Promise<HTMLElement | null> => {
    if (widget !== null) return widget;
    if (!bodyLoaded) {
      try {
        const comment = await etn.comments.get(requireNetworkId(), row.id);
        bodyDraft = comment.body_md;
        serverMd = comment.body_md;
        // Построение поля: `Esc` первой правки возвращает к этому тексту.
        committedMd = comment.body_md;
        knownVersion = comment.version;
        row.body_html = comment.body_html;
        row.version = comment.version;
        bodyLoaded = true;
      } catch (err) {
        notice(t('diary.loadFailed', [errText(err)]), 'error');
        return null;
      }
    }
    if (!body.isConnected) return null;
    // Вставка картинки из буфера: цель вложения — первая привязанная мысль
    // записи, иначе HOME (паритет с постоянным комментарием мысли).
    const owner = currentOwner();
    widget = createMarkdownField({
      md: bodyDraft,
      html: bodyHtml,
      placeholder: t('diary.emptyRecordHint'),
      // Тихая подсказка задачи знает период записи (ошибка f720cfff): строка
      // без своих дат живёт в периоде этой хроно-записи.
      taskHintContext: {
        owner: 'chronological',
        fromDay: localDayOfInstant(row.valid_from),
        toDay: localDayOfInstant(row.valid_to ?? row.valid_from),
      },
      // Каретка/выделение при входе в правку — в месте клика в просмотре
      // (требование bac754e4, задача 189da39e).
      sourceMapView: true,
      // Группа единой правки — вся карточка: переход фокуса заголовок↔тело и
      // клик по её элементам (дата, чипсы, «+ мысль») правку не закрывают.
      editGroup: () => card,
      // Заголовок пишется тем же PATCH: коммит уходит, когда изменён заголовок
      // (тело поле видит само). При неизменных обоих полях PATCH не уходит.
      externalChanges: () =>
        (title !== null ? title.value().trim() : (row.title ?? '')) !== (row.title ?? ''),
      ...(owner !== null ? { attachmentsOwner: owner } : {}),
      // Авто-подсветка упоминаний в правке записи — БЕЗ исключения владельца
      // (ошибка 3ebb6512): геттер задан явно и перекрывает fallback
      // `attachmentsOwner` выше (владелец вложения — цель картинок, а не
      // «своя мысль» текста записи). Единая точка записи —
      // `recordMentionsExcludeThoughtId`, паритет с просмотром ленты.
      getMentionsExcludeThoughtId: recordMentionsExcludeThoughtId,
      // Контекст комментария (карточка 34ffbd75 + ТЗ5 «Дневник без псевдослота»):
      // флоу «создать мысль по legacy-ссылке», команды вставки ссылки/
      // трансклюзии и родители новой мысли — ВСЕ цели-чипсы записи.
      ...(owner !== null
        ? {
            commentContext: {
              ownerType: 'thought' as const,
              ownerId: owner.ownerId,
              getCommentId: () => row.id,
              getParentThoughtIds: () => parentThoughtIds(row.targets),
              // Мысль, созданная командой из текста тела записи, привязывается к
              // самой записи (0.12.2, задача e36d23a3, требование d6361b9c) —
              // тем же механизмом, что «+ мысль» (attachToRecord).
              attachCreatedThought: (thoughtId) => attachToRecord(row.id, [thoughtId]),
              // Запись тела из действий ПРОСМОТРА (0.17.2, задача `c410ab3c`):
              // только `body_md` с актуальной версией; строку ленты и
              // заголовок обновляет тот же `applySaved`, что у коммита правки.
              saveBodyMd: (md) => saveRecordBody(md),
              // Чекбокс задачи В ПРОСМОТРЕ — ещё один путь коммита `body_md`
              // (остаток ошибки `1d696c75`): поле обновляет свой снапшот само,
              // а строка ленты, черновик и точка отката `Esc` обязаны догнать
              // сохранённый текст. Тот же `applySaved`, что у коммита правки:
              // снапшот ленты обновляется в одном месте, заголовок — тоже.
              onTaskSaved: (updated) => applySaved(updated),
            },
          }
        : {}),
      // Чужой захват любой цели записи — вход в правку не начинается, а пункт
      // «Создать мысль» недоступен: причина показывается тем же тостом, что у
      // комментария мысли (ошибка 132c80bd, задача c410ab3c).
      beforeEdit: () => !foreignCommentLockBlocks(recordLockTargets()),
      onInput: (md) => {
        bodyDraft = md;
      },
      // `Esc` отменяет правку ЦЕЛИКОМ (ошибка `1d696c75`, тот же класс, что
      // `7e669fe4`): поле уже вернулось к сохранённому тексту, черновик обязан
      // вернуться туда же — он уходит в `md:` при пересборке поля.
      onCancel: () => {
        bodyDraft = committedMd;
      },
      onSave: (md) => saveBoth(md),
      onEditChange: (isEdit) => {
        editing = isEdit;
        shell.setMode(isEdit ? 'edit' : 'view');
        // Заголовок присоединяется к правке тела БЕЗ фокуса, а на выходе
        // закрывается вместе с ней: вход в тело владеет фокусом (блокер 84c71c37).
        recordEditPair.bodyChanged(recordEditActions, isEdit);
      },
    });
    shell.setField(widget);
    return widget;
  };

  /**
   * Ленивое поле тела с защитой от повторной догрузки (0.17.2, задача
   * `c410ab3c`, микрокруг 2). Пока `loadWidget` не завершилась, повторные
   * вызовы (второй contextmenu, двойной клик во время загрузки) ждут ТОТ ЖЕ
   * промис: один GET `etn.comments.get`, одно поле. После неудачи кеш
   * снимается — следующий вход пробует снова.
   */
  const ensureWidget = (): Promise<HTMLElement | null> => {
    if (widget !== null) return Promise.resolve(widget);
    if (widgetLoad !== null) return widgetLoad;
    const loading = loadWidget();
    widgetLoad = loading;
    const release = (): void => {
      if (widgetLoad === loading) widgetLoad = null;
    };
    void loading.then(release, release);
    return loading;
  };

  /**
   * Меню ПРОСМОТРА для статичного тела ленты (0.17.2, задача `c410ab3c`,
   * круг 2). Тело записи в ленте — готовый `body_html`, поля markdown у него
   * нет, поэтому обработчик меню (`markdown-field.ts`) не срабатывал и
   * оставалось только нативное меню. По правому клику на непустом выделении
   * лениво монтируем поле ЭТОЙ записи (`ensureWidget` — штатная дозагрузка
   * `body_md`), переносим выделение в его просмотр и отдаём событие штатному
   * обработчику поля: меню и тела команд остаются единственной реализацией
   * `markdown-field.ts`. Поле создаётся только у записи, где меню вызвали, —
   * вся лента тяжёлыми полями не обвешивается.
   */
  const openViewMenuFromStatic = (event: MouseEvent): void => {
    if (editing || widget !== null) return;
    // Меню — только для правого клика по самому телу: иначе выделение в теле
    // перехватывало бы нативное меню шапки и облачков записи.
    const target = event.target;
    if (!(target instanceof Node) || !recordView.contains(target)) return;
    const selection = viewSelectionTextRange(recordView);
    if (selection === null) return;
    event.preventDefault();
    event.stopPropagation();
    const point = { x: event.clientX, y: event.clientY };
    void ensureWidget().then((created) => {
      if (created === null) return;
      const fieldView = created.querySelector<HTMLElement>('.md-field-view');
      if (fieldView === null) return;
      const replay = (): void => {
        if (!selectViewTextRange(fieldView, selection)) return;
        fieldView.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: point.x,
            clientY: point.y,
          }),
        );
      };
      const networkId = store.state.networkId;
      if (networkId === null) {
        replay();
        return;
      }
      // Имена ID-форм дорезолвлены в обоих просмотрах: иначе текстовые
      // смещения выделения разойдутся (пустой span против имени мысли).
      void resolveWikiLinksInDom(fieldView, networkId).then(replay, replay);
    });
  };
  shell.root.addEventListener('contextmenu', openViewMenuFromStatic);

  // Просмотр тела в ленте — готовый серверный `body_html`, собранный из
  // ИСХОДНОГО `body_md`, поэтому ссылка-трансклюзия в нём не развёрнута и блок
  // невидим (ошибка e5e1f609). Записи с такой ссылкой достраиваются полем
  // markdown — тем же путём, что комментарий мысли: поле разворачивает
  // трансклюзии единым рендерером с блочными обёртками. Признак ищется по
  // разметке, `body_md` дочитывается точечно только для таких записей. Ждём
  // монтирования карточки (`ensureWidget` не создаёт поле до `body.isConnected`),
  // поэтому откладываем на макрозадачу; `setTimeout`, а не rAF — кадры скрытого
  // окна заторможены (грабли 03e33360).
  if (htmlHasTransclusionMarkup(bodyHtml)) {
    setTimeout(() => {
      if (body.isConnected) void ensureWidget();
    }, 0);
  }

  // Авто-подсветка упоминаний (L24) для статичного просмотра `body_html`
  // (ошибка 616207a9): поле markdown декорирует СВОЙ просмотр само (`paintView`),
  // а тело ленты рисовалось общим `renderHtml` без декораций — подчёркивания не
  // появлялись. Декорируем тем же `annotateMentions`, что и поле, — единый путь
  // подсветки в компоненте комментария. «Вставить ссылку» из меню создаёт поле и
  // делегирует ему (`insertMentionLinkIntoField`): замена вхождения и сохранение
  // идут единственной реализацией поля. Ждём монтирования карточки
  // (`annotateMentions` пропускает оторванный узел), поэтому откладываем на
  // макрозадачу; `setTimeout`, а не rAF — кадры скрытого окна заторможены
  // (грабли 03e33360).
  setTimeout(() => {
    if (!recordView.isConnected) return;
    annotateMentions(recordView, {
      // Владелец записи подсвечивается как любая мысль (ошибка 3ebb6512):
      // запись — самостоятельная лента, а не текст мысли, поэтому правило
      // «своё имя в своём комментарии не подчёркивается» здесь не действует.
      // Исключением раньше шёл первый чипс (`currentOwner()`), и привязанная
      // запись теряла ВСЕ упоминания этой мысли, включая синонимы.
      excludeThoughtId: recordMentionsExcludeThoughtId(),
      onInsertLink: (thought, matchedText) => {
        void ensureWidget().then((w) => {
          if (w !== null) insertMentionLinkIntoField(w, thought, matchedText);
        });
      },
    });
  }, 0);

  /**
   * Провести вход в правку под признаком «вход в полёте»: пока дочитывается
   * тело, карточка не пересобирается (`updateRecordCard`) — иначе отсоединённое
   * тело не дало бы создать поле (гонка пачки 4, вердикт `6df70910`).
   */
  const whileEntering = async (enter: () => Promise<void>): Promise<void> => {
    enterPending = true;
    try {
      await enter();
    } finally {
      enterPending = false;
    }
  };

  /**
   * Войти в единую правку с фокусом в заданном поле: тело создаётся при первом
   * входе, заголовок открывается тем же действием (через `onEditChange`).
   */
  const enterBodyEdit = async (focus: 'title' | 'body'): Promise<void> =>
    whileEntering(async () => {
      const w = await ensureWidget();
      if (w === null) return;
      if (editing) {
        if (focus === 'title') title?.beginEdit(true);
        else focusMarkdownFieldStart(w);
        return;
      }
      editMarkdownField(w);
      if (focus === 'title') title?.beginEdit(true);
    });

  /**
   * Войти в единую правку тела и поставить каретку в НАЧАЛО строки `lineNo`
   * (0.16.1, задача `cfb8cb72`, пункт 3): тело дочитывается тем же штатным
   * `ensureWidget`, вход в правку и позиция каретки — жестом поля
   * (`focusMarkdownFieldLineStart`), второй копии разбора смещений нет.
   */
  const enterBodyEditAtLine = async (lineNo: number): Promise<void> =>
    whileEntering(async () => {
      const w = await ensureWidget();
      if (w === null) return;
      focusMarkdownFieldLineStart(w, lineNo);
    });

  /** ЕДИНАЯ запись обоих полей одним PATCH (требование 26f0aa52). */
  const saveBoth = async (md: string): Promise<string> => {
    const networkId = requireNetworkId();
    const nextTitle = (title !== null ? title.value() : (row.title ?? '')).trim();
    const fresh = await etn.comments.get(networkId, row.id);
    const updated = await etn.comments.update(
      networkId,
      row.id,
      { title: nextTitle === '' ? null : nextTitle, body_md: md },
      fresh.version,
    );
    applySaved(updated);
    // Локальная мутация — тем же путём, что чужая: гасим ключ слоя, лента
    // перечитается отложенно (единственный путь обновления, G3).
    invalidateQueries(queryKeys.chronicleFeedAll());
    return updated.body_html;
  };

  /** Перенести сохранённые поля в строку ленты и в заголовок-компонент. */
  const applySaved = (updated: Comment): void => {
    row.title = updated.title;
    row.body_html = updated.body_html;
    row.version = updated.version;
    knownVersion = updated.version;
    row.snippet = recordTitleFromBody(updated.body_md);
    bodyDraft = updated.body_md;
    serverMd = updated.body_md;
    // Коммит фиксирует текст для отката следующей правки (`Esc`, ошибка
    // `1d696c75`).
    committedMd = updated.body_md;
    bodyLoaded = true;
    if (title !== null) {
      title.setContent(updated.title ?? '', derivedTitleLabel(updated.title, updated.body_md));
      refreshDerivedTitle(title, updated.title, updated.body_md);
    }
  };

  /**
   * Запись ТОЛЬКО тела записи из действий ПРОСМОТРА (0.17.2, задача
   * `c410ab3c`): свежая версия, один PATCH `body_md`; заголовок и даты не
   * трогаются. Возвращает новое тело и HTML для перерисовки поля.
   */
  const saveRecordBody = async (
    md: string,
  ): Promise<{ body_md: string; body_html: string }> => {
    const networkId = requireNetworkId();
    const fresh = await etn.comments.get(networkId, row.id);
    const updated = await etn.comments.update(
      networkId,
      row.id,
      { body_md: md },
      fresh.version,
    );
    applySaved(updated);
    invalidateQueries(queryKeys.chronicleFeedAll());
    return { body_md: updated.body_md, body_html: updated.body_html };
  };

  /** Откат ОБОИХ полей к сохранённым значениям (Esc / «Отменить»). */
  const cancelEdit = (): void => {
    if (widget !== null) cancelMarkdownFieldEdit(widget);
    if (title !== null && title.isEditing()) title.endEdit(false, false);
    editing = false;
  };

  // Облачка привязок — контейнер с перерисовкой НА МЕСТЕ: привязки не входят в
  // единую правку, поэтому их состав догоняет модель сразу, даже пока карточка в
  // правке (ошибка 78d600c9: мысль, добавленная к несохранённой записи, была
  // видна только после её сохранения).
  const chips = createRecordChips({ row, homeId: currentHomeId, buildChip });

  const head = buildRecordHead({
    dayLabel: recordDateLabel(row),
    onDateClick: () => void editRecordDates(row),
    dateTitle: t('chrono.dateTitle.periodDnevnikovoyRecords'),
    chips: chips.box,
    onAddThought: () => void pickAndAttach(row.id),
    trailing: iconButton({
      icon: svgIcon('menu', 16),
      title: t('chrono.title.actionsDnevnikovoyRecord'),
      role: 'ghost',
      size: 's',
      class: 'diary-record-actions',
      onClick: (event) => showMenuAt(event.clientX, event.clientY, recordMenuItems(row)),
    }),
    title: {
      value: row.title ?? '',
      label: recordTitleLabel(row),
      editHint: t('diary.titleEditHint'),
      placeholder: t('diary.titlePlaceholder'),
      // Тот же гейт, что у тела: заголовок пишется тем же PATCH записи, поэтому
      // чужой захват цели запрещает и вход в его правку (задача c410ab3c).
      beforeEdit: () => !foreignCommentLockBlocks(recordLockTargets()),
      // Единая правка: уход фокуса заголовок↔тело правку не закрывает.
      commitOnBlur: false,
      // Одиночный клик в просмотре сворачивает/разворачивает тело записи.
      onToggle: () => {
        const d = dayOfCard(card);
        if (d === null) return;
        toggleRecordCollapsed(d, row.id);
      },
      // Двойной клик / вход в правку заголовка открывает и тело записи.
      // Вход с заголовка открывает и тело; тело УЖЕ в правке — заголовок лишь
      // присоединился, фокус не перебиваем (блокер 84c71c37).
      onBeginEdit: () => recordEditPair.titleBegan(recordEditActions),
      // Enter в заголовке: Ctrl/Cmd — записать оба поля, иначе — фокус в тело,
      // курсор в позицию 0.
      onEnter: (event) => {
        const w = widget;
        if (w === null) return;
        if (event.ctrlKey || event.metaKey) commitMarkdownField(w);
        else focusMarkdownFieldStart(w);
      },
      onEscape: () => cancelEdit(),
    },
  });
  title = head.title;

  const editor: CardEditor = {
    row,
    editing: () => editing,
    // Вход в правку заголовка через компонент: он же откроет и тело (`onBeginEdit`).
    openTitle: () => title?.beginEdit(true),
    openBody: () => void enterBodyEdit('body'),
    // «Открыть источник» строки задачи (пункт 3): та же единая правка, каретка —
    // в начало строки задачи.
    editLine: (lineNo: number) => enterBodyEditAtLine(lineNo),
    // Шапка вне правки: свежая строка модели обновляет дату/период и облачка
    // привязок НА МЕСТЕ (карточка не пересобирается — живой редактор цел).
    syncHead: (next: ChronicleRow): void => {
      row.targets = next.targets;
      row.valid_from = next.valid_from;
      row.valid_to = next.valid_to;
      row.use_time = next.use_time;
      chips.sync(row);
      head.setDayLabel(recordDateLabel(row));
    },
    pendingEdit: () => enterPending,
    syncBody: (next: ChronicleRow): void => {
      if (next.version === knownVersion) return;
      // Версию запоминаем сразу: повторные отрисовки той же ленты не должны
      // плодить точечные чтения одной и той же редакции.
      knownVersion = next.version;
      void (async () => {
        let comment: Comment;
        try {
          comment = await etn.comments.get(requireNetworkId(), row.id);
        } catch {
          // Сбой дочитывания правку не отменяет: черновик остаётся прежним,
          // а лента попробует снова на следующем обновлении.
          return;
        }
        knownVersion = comment.version;
        row.body_html = comment.body_html;
        row.version = comment.version;
        row.snippet = recordTitleFromBody(comment.body_md);
        const field = widget;
        if (!editing || field === null) {
          bodyDraft = comment.body_md;
          serverMd = comment.body_md;
          bodyLoaded = true;
          return;
        }
        // Правки источника применяются ПОСТРОЧНО: строки, которых пользователь
        // не касался, берутся из свежего тела, набранные — остаются. Иначе
        // сохранение возвращало отменённую строку (блокер репроверки 90c35105).
        const userMd = markdownFieldValue(field);
        const merged = mergeRecordBody(serverMd, userMd, comment.body_md);
        bodyDraft = merged ?? userMd;
        serverMd = comment.body_md;
        bodyLoaded = true;
        // `null` — структура разошлась (строки добавили/удалили): документ не
        // трогаем, как и прежде.
        if (merged === null || merged === userMd) return;
        if (merged === comment.body_md) {
          // В слитом тексте только серверные редакции — поле получает снапшот.
          setMarkdownField(field, comment.body_md, comment.body_html);
          // Снапшот поля обновился — к нему вернёт `Esc` следующей правки.
          committedMd = comment.body_md;
          return;
        }
        // В слитом тексте остались набранные строки — это ЧЕРНОВИК: `Ctrl+Enter`
        // обязан его сохранить, поэтому снапшот поля не подменяем.
        replaceMarkdownFieldDraft(field, merged);
      })();
    },
  };

  // Производный заголовок записи может нести сырую ID-форму wiki-ссылки
  // (`[[#<id>]]`, ошибка 6b4e402a): синхронную подстановку из кеша уже сделал
  // `recordTitleLabel` (`derivedTitleLabel`), здесь дорезолвиваем имена мыслей
  // батчем и обновляем надпись (id не мелькает на экране).
  refreshDerivedTitle(title, row.title, row.snippet);
  cardEditors.set(card, editor);

  // Двойной клик по СТАТИЧНОМУ просмотру (поле ещё не создано) входит в правку
  // тела. После создания поля его собственный обработчик ведёт правку сам.
  shell.root.addEventListener('dblclick', () => {
    if (widget === null) editor.openBody();
  });

  card.replaceChildren(head.root, body);
  // Свёрнутость тела записи переприменяется при keyed-обновлении карточки и
  // realtime (0.10.2, задача 41ed99ab): день приходит ЯВНЫМ параметром (на
  // момент `build` карточка ещё не вставлена, `dayOfCard` вернул бы null).
  applyRecordCollapsedForDay(card, day, row.id, collapsedRecords, recordGroupLabels());
}

/** Подпись даты/периода записи — единый помощник периода дневниковой записи. */
function recordDateLabel(row: ChronicleRow): string {
  return formatRecordPeriod(row.valid_from, row.valid_to, row.use_time === true);
}

/** Отображаемый заголовок записи; пустой — «Пустая запись» из словаря. */
function recordTitleLabel(row: ChronicleRow): string {
  return derivedTitleLabel(row.title, row.snippet);
}

/**
 * Надпись производного заголовка записи с резолвом ID-форм wiki-ссылок (ошибка
 * 6b4e402a): поле `title` либо, при пустом, первая строка тела/сниппета.
 * ID-формы (`[[#<id>]]` / `[[n:<net>#<id>]]`) подменяются именами мыслей ОБЩИМ
 * резолвером сниппетов (`editor/wiki-link-resolver.ts`) — синхронно из кеша
 * слоя, поэтому id не мелькает на экране; пропущенное дорезолвит
 * {@link refreshDerivedTitle}. Снятие ведущих markdown-маркеров, разэкранирование
 * HTML и обрезка — {@link recordDisplayTitle} (потребитель тот же, путь — тот же).
 */
function derivedTitleLabel(title: string | null | undefined, source: string): string {
  const networkId = store.state.networkId;
  const painted =
    networkId === null || !source.includes('[[')
      ? source
      : paintWikiIdsInSnippet(source, networkId);
  return recordDisplayTitle(title, painted) || t('diary.emptyTitle');
}

/**
 * Дорезолвить ID-формы wiki-ссылок в производном заголовке и обновить надпись
 * компонента (ошибка 6b4e402a). Best-effort: без сети/ID-форм ничего не делает,
 * ошибка резолва не ломает показ (надпись остаётся как после синхронной
 * подстановки). Карточка могла быть перерисована — обновляем только связанный
 * узел (`isConnected`).
 */
function refreshDerivedTitle(
  handle: RecordTitleHandle | null,
  title: string | null | undefined,
  source: string,
): void {
  const networkId = store.state.networkId;
  if (handle === null || networkId === null || !source.includes('[[')) return;
  void resolveWikiIdsInSnippet(source, networkId).then((resolved) => {
    if (!handle.node().isConnected) return;
    handle.setContent(title ?? '', recordDisplayTitle(title, resolved) || t('diary.emptyTitle'));
  });
}

function recordMenuItems(row: ChronicleRow): MenuItem[] {
  return [
    menuAction(t('chrono.menu.copy'), () => void copyRecord(row.id)),
    MENU_SEPARATOR,
    menuAction(t('actions.delete'), () => void removeRecord(row.id), { danger: true }),
  ];
}

/**
 * Правка даты записи диалогом «Дата/период» (0.10.1, приёмка №5/№6). Инлайн-контрол
 * с переключателем режимов упразднён: клик по значению открывает модальный
 * диалог; период разрешён. Время РАЗРЕШЕНО ВСЕГДА (кнопка «С указанием времени» —
 * часть диалога): у записи без `use_time` время стартует скрытым, пользователь
 * включает его кнопкой, вводит значение — «ОК» пишет `use_time: true` и инстансы
 * со временем (путь сохранения — `saveRecordDates`). «ОК» применяет значение,
 * Esc/«Отмена» ничего не меняют.
 */
async function editRecordDates(row: ChronicleRow): Promise<void> {
  const previous = { from: row.valid_from, to: row.valid_to ?? row.valid_from };
  const result = await openDatePeriodDialog({
    allowPeriod: true,
    allowTime: true,
    firstDayOfWeek: networkFirstDayOfWeek(),
    // Время показано, только когда запись его уже учитывает; иначе — скрыто.
    initial: datePeriodValueFromInstants(previous.from, previous.to, row.use_time === true, true),
  });
  if (result === null) return;
  await saveRecordDates(row.id, result, previous);
}

/**
 * Сохраняет даты записи. Значение диалога переводится ЕГО ЖЕ помощником
 * `resolveDatePeriodInstants` (0.10.1, итерация приёмки №8, п.1): раньше экран
 * повторял ту же конверсию своими строками (`resolvePeriodInstants` +
 * `setInstantTime`), и расхождение двух реализаций не ловилось тестом на
 * диалоге. Теперь источник конверсии один — компонент диалога: смена только
 * даты сохраняет время суток, незаданный конец равен началу (`valid_to` непуст,
 * требование d58aa1a4), при `hasTime` время выставляется с сохранением
 * секунд/миллисекунд (ADR 994d076a). `previous` — исходные инстансы записи.
 */
async function saveRecordDates(
  id: string,
  value: DatePeriodValue,
  previous: { from: string; to: string },
): Promise<void> {
  if (value.from === '') return;
  const { from, to } = resolveDatePeriodInstants(value, previous);
  const networkId = requireNetworkId();
  try {
    const fresh = await etn.comments.get(networkId, id);
    await etn.comments.update(
      networkId,
      id,
      { valid_from: from, valid_to: to, use_time: value.hasTime === true },
      fresh.version,
    );
    // Локальная мутация — тем же путём, что чужая: гасим ключ слоя, лента
    // перечитается отложенно (единственный путь обновления, G3).
    invalidateQueries(queryKeys.chronicleFeedAll());
  } catch (err) {
    notice(t('diary.saveFailed', [errText(err)]), 'error');
  }
}

/**
 * Удалить запись ленты. Экспортируется ради поведенческого теста (ошибка
 * 90d40f50): `etn.comments.remove` возвращает void, поэтому сигнал активности
 * владельцев шлётся здесь явно по `fresh.targets`.
 */
export async function removeRecord(id: string): Promise<void> {
  const ok = await confirmDialog(t('diary.deleteTitle'), t('diary.deleteQuestion'), true);
  if (!ok) return;
  const networkId = requireNetworkId();
  try {
    const fresh = await etn.comments.get(networkId, id);
    await etn.comments.remove(networkId, id, fresh.version);
    // `comments.remove` возвращает void (ответа с targets нет) — явный сигнал
    // активности владельцев по прочитанным целям (ошибка 90d40f50): открытый
    // редактор любого из них перечитает строки «кем и когда изменено».
    for (const target of fresh.targets) {
      signalOwnerActivityChanged(target.owner_type, target.owner_id);
    }
    // Локальная мутация — тем же путём, что чужая: гасим ключ слоя, лента
    // перечитается отложенно до уже загруженной глубины (дозагруженные «+50»
    // не теряем, прокрутка не прыгает — f5809943).
    invalidateQueries(queryKeys.chronicleFeedAll());
  } catch (err) {
    notice(t('diary.deleteFailed', [errText(err)]), 'error');
  }
}

/** Копирует запись (привязки + заголовок + текст; даты = сегодня). */
async function copyRecord(id: string): Promise<void> {
  const networkId = requireNetworkId();
  try {
    const source = await etn.comments.get(networkId, id);
    const today = todayLocal();
    // Даты = сегодня + текущее время; голую дату не шлём (ADR 994d076a,
    // требование d58aa1a4 — полные UTC-инстансы, `valid_to` непуст).
    const now = new Date().toISOString();
    const { from, to } = resolvePeriodInstants({ from: today, to: today }, { from: now, to: now });
    await etn.comments.createMulti(networkId, source.targets, {
      kind: 'chronological',
      title: source.title,
      body_md: source.body_md,
      valid_from: from,
      valid_to: to,
      use_time: false,
    });
    // Локальная мутация — через слой: гасим ключ ленты (единственный путь, G3).
    invalidateQueries(queryKeys.chronicleFeedAll());
  } catch (err) {
    // Дублирование записи — серверная операция (comments.get + createMulti):
    // сбой создания дубля важен, показываем тостом (спека ea50cc5e).
    notice(t('diary.duplicateFailed', [errText(err)]), 'error');
  }
}

// ---------------------------------------------------------------------------
// Chips (attachments)
// ---------------------------------------------------------------------------
//
// Контейнер облачков и его перерисовка НА МЕСТЕ живут в компоненте шапки
// (`record-head.ts`: `createRecordChips`): состав привязок — модель записи, а не
// поля единой правки, поэтому он обновляется и во время правки. Здесь остаётся
// только доменное облачко привязки (мысль/связь) с её меню и командами записи.

function buildChip(target: ChronicleTarget, rowId: string): HTMLElement {
  const chip = target.kind === 'thought' ? thoughtChip(target.thought) : linkChip(target.link);
  chip.classList.add('diary-chip');
  chip.addEventListener('click', () => {
    if (target.kind === 'thought') void openChronicleThought(target.thought.id);
    else void openChronicleLinkById(target.link.id);
  });
  // Правый клик. Облачко мысли получает общее меню мысли (спецификация
  // «Контекстное меню мысли»; регресс 0.10.1 — правка T6 сняла его вместе с
  // прежним самодельным `showTargetMenu`), а команды записи «Отвязать»/
  // «Связать с…» добавляются блоком опций контекста. У чипа связи — своё
  // короткое меню записи: общее меню мысли к связи неприменимо.
  chip.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (target.kind === 'thought') {
      // Чип записи — облачко вне холста: родителя для «налево» резолвит общий
      // помощник меню вне холста ДО открытия и сверяет сеть после ответа
      // (ошибка 2baa78fb), а не конструктор по фокусу карты.
      void showOutOfCanvasThoughtMenu(
        { event },
        { id: target.thought.id, title: target.thought.title, dir: 'siblings' },
        {
          // Открытие из дневника — в редактор, фокус холста не двигаем.
          openHandler: (id) => void openChronicleThought(id),
          // Рядом с открытием обязателен «В фокус» (спецификация «Контекстное
          // меню мысли»): поставить мысль в фокус и переключить экран на «Карту
          // мыслей». Единый путь — общий `focusThoughtOnMap` (ошибка 562356a9),
          // а не пара «setActiveView + setFocus» копией. Импорт ленивый:
          // active-view статически тянет chronicle — замкнул бы цикл.
          focusHandler: () => {
            // Отказ фокуса показывает тостом `focusThoughtOnMap`; здесь гасим
            // только отказ ленивого импорта (ошибка 1656ef58).
            void import('../active-view.js')
              .then(({ focusThoughtOnMap }) => focusThoughtOnMap(target.thought.id))
              .catch((error) => {
                console.error('[chronicle] не удалось открыть карту мыслей', error); // i18n: technical — диагностика для разработчика
              });
          },
          extraItems: [
            menuAction(t('chrono.menu.detach'), () => void detachChip(rowId, target)),
            menuAction(t('chrono.menu.attach'), () => void pickAndAttach(rowId)),
          ],
        },
      );
      return;
    }
    showDiaryLinkMenu(event, rowId, target);
  });
  chip.append(
    uiButton({
      label: '✕',
      role: 'ghost',
      size: 's',
      class: 'diary-chip-remove',
      title: t('chrono.title.unsetPrivyazku'),
      onClick: (event) => {
        event.stopPropagation();
        void detachChip(rowId, target);
      },
    }),
  );
  return chip;
}

/**
 * Мини-меню чипа связи в ленте дневника. Общее меню мысли сюда не подходит
 * (связь — не мысль), но операции контекста записи те же: открыть, отвязать,
 * связать. Пункты собираются словарём `lib/menu.ts` (сторож
 * `guard-canvas-menu-dictionary`).
 */
function showDiaryLinkMenu(event: MouseEvent, rowId: string, target: ChronicleTarget): void {
  if (target.kind !== 'link') return;
  showMenuAt(event.clientX, event.clientY, [
    menuAction(t('chrono.menu.open'), () => void openChronicleLinkById(target.link.id)),
    MENU_SEPARATOR,
    menuAction(t('chrono.menu.detach'), () => void detachChip(rowId, target)),
    menuAction(t('chrono.menu.attach'), () => void pickAndAttach(rowId)),
  ]);
}

async function detachChip(rowId: string, target: ChronicleTarget): Promise<void> {
  const networkId = requireNetworkId();
  try {
    const fresh = await etn.comments.get(networkId, rowId);
    // HOME — служебная первичная привязка, крестика у неё нет (c81964c7).
    const meaningful = fresh.targets.filter(
      (tg) => !(tg.owner_type === 'thought' && tg.owner_id === currentHomeId()),
    );
    // Снятие последнего содержательного чипса оставляет запись в дневнике без
    // привязок к мыслям — действие подтверждаем (требование c81964c7). Позиция
    // записи в ленте при этом НЕ меняется (сортировка только по дате/времени,
    // требование c6ddc1ea): «прыжков» нет.
    const isLast = isLastChip(meaningful);
    if (isLast) {
      const ok = await confirmDialog(t('diary.detachTitle'), t('diary.detachQuestion'), true);
      if (!ok) return;
    }
    const ownerType = target.kind === 'thought' ? 'thought' : 'link';
    const ownerId = target.kind === 'thought' ? target.thought.id : target.link.id;
    await etn.comments.removeTarget(networkId, rowId, ownerType, ownerId, fresh.version);
    // Гасим ключ ленты и дожидаемся свежего DOM тем же путём, что отложенный
    // перезапрос. Запись остаётся на своём месте — прокрутку не сбрасываем.
    invalidateQueries(queryKeys.chronicleFeedAll());
    await refreshFeedAndCalendar();
  } catch (err) {
    notice(t('diary.detachFailed', [errText(err)]), 'error');
  }
}

/**
 * «+ мысль» на карточке записи: диалог открывается с ВКЛЮЧЁННЫМ созданием —
 * в слоте комментария можно не только найти, но и создать новую мысль (ошибка
 * 0c3a8b69). Созданные мысли привязываются к записи тем же путём, что найденные
 * (`attachToRecord`); их родителями становятся мысли-владельцы записи.
 */
async function pickAndAttach(rowId: string): Promise<void> {
  const networkId = requireNetworkId();
  const result = await pickThoughtsDialog({
    networkId,
    allowCreate: true,
    allowLinkType: false,
  });
  if (result === null) return;
  // Родители НОВЫХ мыслей — мысли-владельцы записи (ТЗ5 «Дневник без
  // псевдослота»): тот же контракт, что у команд вставки мысли в комментарий.
  const parentIds = await recordParentThoughtIds(networkId, rowId);
  const thoughtIds: string[] = [];
  let failed = 0;
  for (const item of result.items) {
    if (item.kind === 'existing') {
      thoughtIds.push(item.id);
      continue;
    }
    try {
      const created = await etn.thoughts.create(networkId, {
        title: item.title,
        synonyms: [...item.synonyms],
        type_id: result.thoughtTypeId,
      });
      // Структурные рёбра родителям ставит отдельная операция: `create_link`
      // знает только тип связи, не родителя, а владельцев у записи может быть
      // несколько (паритет с `linkParents` команд вставки мысли).
      if (parentIds.length > 0) {
        await etn.thoughts.batch(networkId, {
          ids: [created.id],
          op: 'link_parents',
          args: { parent_ids: [...parentIds], link_type_id: null },
        });
      }
      thoughtIds.push(created.id);
    } catch {
      failed++;
    }
  }
  if (failed > 0) notice(`${t('comment.create.error')}: ${failed}`, 'error');
  await attachToRecord(rowId, thoughtIds);
}

/**
 * Мысли-владельцы записи по её привязкам — родители новой мысли. Мысль-привязка
 * даёт свой id, привязка-связь — источник связи (паритет с `parentThoughtIds`
 * из `./diary.js`), дубли схлопываются. Ошибка чтения записи или связи —
 * пустой список (родителей не ставим, но мысль всё равно создаётся).
 */
async function recordParentThoughtIds(networkId: string, rowId: string): Promise<string[]> {
  try {
    const fresh = await etn.comments.get(networkId, rowId);
    const ids: string[] = [];
    for (const target of fresh.targets) {
      let id: string | null = null;
      if (target.owner_type === 'thought') {
        id = target.owner_id;
      } else {
        try {
          id = (await etn.links.get(networkId, target.owner_id)).source_id;
        } catch {
          id = null;
        }
      }
      if (id !== null && id !== '' && !ids.includes(id)) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Привязать мысли к дневниковой записи — экранный вход общей операции
 * `lib/record-attach.ts` (требование `d6361b9c`): «+ мысль», перетаскивание
 * облачка, команды вставки мысли из текста записи и вкладка «Дневник»
 * редактора идут одним путём. Сеть берётся у экрана; свежий DOM ленты после
 * локальной мутации заказывает зарегистрированное обновление
 * (`registerRecordAttachRefresh`).
 */
async function attachToRecord(rowId: string, thoughtIds: string[]): Promise<void> {
  await attachThoughtsToRecord(requireNetworkId(), rowId, thoughtIds);
}

// Calendar wiring
// ---------------------------------------------------------------------------

/**
 * Клик календаря = «Применить» с новым периодом (остальные критерии целы).
 * Период пишется в поля панели С УЧЁТОМ режима (приёмка №2, 0.10.1): в
 * «Пресетах» шаблон (день=сегодня, неделя/месяц/год, иначе день-арифметика)
 * распознаётся в токены, в «Датах» — точные даты (правило
 * `periodValuesForRange`).
 */
async function pickPeriod(period: { from: string; to: string }): Promise<void> {
  // Клик календаря пишет период строкой «Период записи» (задача 608ecb79):
  // «Пресеты» — токены календаря, которые панель показывает и раскрывает в
  // локальные сутки при запросе (`chronicleQueryDefinition`).
  const next = periodValuesForRange(
    period.from,
    period.to,
    todayLocal(),
    'presets',
    networkFirstDayOfWeek(),
  );
  setChroniclePeriod(next.from, next.to);
  persistState();
  await applyFilter();
}

/** Кнопка «Сегодня»: показать текущий месяц и выделить текущую дату. */
function goToday(): void {
  const today = todayLocal();
  month = null;
  calendar?.showDate(today);
  void pickPeriod(dayPeriod(today));
}

/** Согласовать выделение календаря с полями периода (поля — источник дат). */
function syncCalendar(): void {
  if (calendar === null) return;
  const period = chroniclePeriod();
  const fdw = networkFirstDayOfWeek();
  calendar.setSelection(
    resolvePeriodDay(period.from, todayLocal(), fdw),
    resolvePeriodDay(period.to, todayLocal(), fdw),
  );
  month = calendar.getMonth();
}

/**
 * Показать в календаре месяц ВХОДА. Календарь собран в `mountChronicle` ДО
 * чтения снимка и мог остаться на месяце прежней пары, поэтому показанный
 * месяц переводится на:
 *   • сохранённый в снимке (`chronicle_state.month`) — ошибка 9b49d672:
 *     после перезапуска календарь обязан открыться в сохранённом месяце;
 *   • месяц сегодняшней даты, когда снимок месяца не нёс, — ошибка 167860ac:
 *     вход без отбора позиционируется на текущей дате.
 * `showDate` не уведомляет `onMonthChange` (месяц уже проставлен в `month`),
 * поэтому маркеры показанного месяца загружает вызывающий ОТДЕЛЬНЫМ шагом —
 * всегда, а не только при фактической смене месяца (доработка 0.16.1 по
 * вердикту приёмки: первый вход оставался без маркеров).
 */
function alignEntryMonth(): void {
  if (calendar === null) return;
  const today = todayLocal();
  const target = month ?? {
    year: Number(today.slice(0, 4)),
    month: Number(today.slice(5, 7)),
  };
  const shown = calendar.getMonth();
  if (shown.year === target.year && shown.month === target.month) {
    month = target;
    return;
  }
  calendar.showDate(`${target.year}-${pad2(target.month)}-01`);
  month = target;
}

/**
 * Показать ДЕНЬ ЗАПИСИ в календаре при переходе к записи (0.10.1, ошибка
 * ecd91c1d): пункт «Открыть в дневнике» обязан «установить в календаре дату из
 * записи» (чек-лист задачи 8012a9b0, п.2) — то есть сменить ОТОБРАЖАЕМЫЙ месяц,
 * а не только выделение. Без этого календарь оставался на месяце, сохранённом
 * в состоянии вкладки, и дня записи в его сетке нет: ни отметки, ни выделения,
 * а отметки записей — по не относящемуся к записи месяцу. `showDate` уведомляет
 * `onMonthChange`: месяц персистится, счётчики дней пересчитываются для нового
 * месяца; следом `syncCalendar` проставляет выделение дня.
 */
function showRecordDayInCalendar(day: string): void {
  if (calendar === null || day === '') return;
  calendar.showDate(day);
  syncCalendar();
}

/**
 * Снимок для маркеров календаря: пара «сеть + вкладка», показанный месяц и
 * «сегодня» клиента снимаются ВМЕСТЕ, в одной точке. Иначе запрос уходит с
 * сетью текущего тика и месяцем прежней пары: окно `openNetwork` между
 * публикацией новой сети и переинициализацией скрытого экрана (ошибка
 * 58c55bb9) — маркеры чужой сети в клетках новой.
 */
interface CalendarMarkersSnapshot {
  pair: ScreenPair;
  /** Первый день показанного месяца (`YYYY-MM-DD`). */
  from: string;
  /** Последний день показанного месяца. */
  to: string;
  /** Локальные сутки клиента — граница просрочки (требование fcdcd75f). */
  today: string;
}

/** Снять пару, месяц и «сегодня» в текущей точке; `null` — считать нечего. */
function calendarMarkersSnapshot(): CalendarMarkersSnapshot | null {
  const pair = currentScreenPair();
  if (pair === null || calendar === null) return null;
  // Маркеры считаются ТОЛЬКО своей парой: в окне `openNetwork` сеть уже новая,
  // а отбор — ещё прежней пары; такой снимок не снимается вовсе (ошибка
  // 58c55bb9).
  if (!chronicleFilterIsCurrent(pair)) return null;
  const { year, month: monthNo } = calendar.getMonth();
  return {
    pair,
    from: `${year}-${pad2(monthNo)}-01`,
    to: new Date(Date.UTC(year, monthNo, 0)).toISOString().slice(0, 10),
    today: todayLocal(),
  };
}

/**
 * Маркеры дней ОТОБРАЖАЕМОГО месяца (0.16.1, требование ab9d627b): ОДИН
 * агрегатный запрос `GET /chronicle/calendar-markers` за месяц и «сегодня» —
 * вместо прежнего counts-запроса записей (упразднён) и поштучных чтений.
 * Данные маркеров НЕ зависят от применённого отбора: это ось времени, она
 * видна и на выделенной, и на невыделенной дате.
 *
 * Пара и месяц — из {@link CalendarMarkersSnapshot}: смена пары после `await`
 * отменяет запрос (маркеры чужой сети не рисуются). Сбой чтения не ломает
 * ленту, но и не остаётся незамеченным: клетки очищаются, а пользователю
 * показывается тост (как у прежних counts; штатная диагностика отбора — для
 * ошибок самого отбора — при этом не подменяется).
 */
async function refreshCalendarMarkers(snapshot: CalendarMarkersSnapshot | null): Promise<void> {
  if (snapshot === null || calendar === null) return;
  const { pair, from, to, today } = snapshot;
  if (!isCurrentScreenPair(pair)) return;
  const seq = (calendarMarkersSeq += 1);
  let next: CalendarMarkersByDay;
  let raw: CalendarMarkersResult | null = null;
  try {
    const result = await etn.chronicle.calendarMarkers(pair.networkId, { from, to, today });
    next = groupCalendarMarkers(result, { from, to });
    raw = result;
  } catch (err) {
    // Сбой чтения маркеров ТЕКУЩЕЙ пары — видимая проблема, а не тишина:
    // прежние counts показывали notice, и пользователь иначе видит пустой
    // календарь без объяснения. Отказ прежней пары после смены сети молчит —
    // его маркеры и не должны рисоваться.
    if (!isCurrentScreenPair(pair)) return;
    next = new Map();
    notice(t('diary.markersFailed', [errText(err)]), 'error');
  }
  if (seq !== calendarMarkersSeq || !isCurrentScreenPair(pair) || calendar === null) return;
  calendarMarkersByDay = next;
  // Сырой ответ — источник счётчиков попапа даты (пункт 7): без данных месяц
  // показывает только маркеры, а попап не открывается (`dayInfo` → `null`).
  calendarMarkersResult = raw;
  // Источник маркеров — замыкание `dayMarkers`: новые данные видны только
  // после перерисовки сетки, выделение периода при этом не трогается.
  calendar.refresh();
}

/** Двузначная запись числа. */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// Поиск дневниковых записей и переход к записи (0.10.1, задача 46057359)
// ---------------------------------------------------------------------------

/**
 * Области поиска строки поиска записей — прежние три, ЯВНЫМ списком.
 *
 * Новые области словаря (`diary`, 0.13.1) сюда НЕ подставляются автоматически:
 * строка ищет записи по их собственному тексту/заголовку и по мысли-владельцу,
 * а область `diary` потянула бы лишние строки — записи мыслей, совпавших по
 * своим записям (ошибка 2bc251de, решение оркестратора: прежнее поведение
 * строки сохраняется). Поэтому словарь областей здесь не разворачивается.
 */
const RECORD_SEARCH_KEYWORD_SCOPES: readonly StructureKeywordScope[] = [
  'title',
  'synonyms',
  'comment',
];

/**
 * Живой поиск записей строкой (задача 46057359): только хроно-записи, критерий
 * — мини-синтаксис keywords (как у строки поиска карты). Период и прочие
 * критерии панели не применяются: строка ищет по всей сети, иначе запись вне
 * текущего периода не нашлась бы. Настройки «неактивные мысли»/«корзина» —
 * клиентский отбор результатов (компонент `lib/record-search.ts`).
 */
async function searchRecords(query: string): Promise<ChronicleRow[]> {
  const networkId = store.state.networkId;
  if (networkId === null) return [];
  const result = await etn.chronicle.query(networkId, {
    keywords: query,
    // Области поиска — все три явно: строка ищет записи и по их собственному
    // тексту/заголовку (область `comment`), независимо от флагов панели отбора
    // (0.10.1, задача 46057359). Без `comment` сервер не ищет по тексту записи.
    keyword_scope: [...RECORD_SEARCH_KEYWORD_SCOPES],
    order: 'desc',
    limit: RECORD_SEARCH_MAX_RESULTS,
    offset: 0,
  });
  return result.rows;
}

/** Настройки строки поиска записей из L4 `ui_state` (0.10.1, задача 46057359). */
async function loadRecordSearchSettings(): Promise<RecordSearchSettings | null> {
  const networkId = store.state.networkId;
  if (networkId === null) return null;
  const raw = await etn.ui.getState(networkId, UI_STATE_KEY.RECORD_SEARCH).catch(() => null);
  if (raw === null) return null;
  try {
    return parseRecordSearchSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Сохранить настройки строки поиска записей в L4 `ui_state`. */
function persistRecordSearchSettings(settings: RecordSearchSettings): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  void etn.ui
    .setState(networkId, UI_STATE_KEY.RECORD_SEARCH, serializeRecordSearchSettings(settings))
    .catch(() => undefined);
}

/**
 * Прокручивает ленту к записи, делает её текущей и подсвечивает карточку.
 * Текущей запись делает контроллер навигации (`selectRecord`): выделение
 * переприменяется после перерисовки ленты (`feedNav.refresh`, требование 4).
 */
function focusRecord(id: string, day: string): void {
  jumpHighlightId = id;
  feedNav?.selectRecord(id, day);
  renderFeed();
  const card = feedList?.querySelector<HTMLElement>(`[${TABLE_ROW_KEY_ATTR}="${id}"]`);
  card?.scrollIntoView({ block: 'center' });
}

/** Догружает страницы ленты, пока запись не появится (она внутри периода). */
async function loadUntilRecord(id: string): Promise<boolean> {
  while (!rows.some((r) => r.id === id) && rows.length < total) {
    const before = rows.length;
    await loadMore();
    if (rows.length === before) break; // догрузка не продвинулась — не крутимся
  }
  return rows.some((r) => r.id === id);
}

/**
 * Переход к найденной записи (0.10.1, задача 46057359): период панели ← ДАТА
 * НАЧАЛА записи (её локальные сутки), программное «Применить», прокрутка ленты
 * и подсветка записи. Если запись не проходит текущий отбор (кроме периода) —
 * отбор СБРАСЫВАЕТСЯ, период остаётся датой начала записи; временной выборки с
 * плашкой больше нет (решение пользователя 2026-09-27).
 */
async function jumpToRecord(row: ChronicleRecordRef): Promise<void> {
  const startDay = localDay(row.valid_from);
  if (startDay === '') return;
  // Поля периода панели обязаны ПОКАЗЫВАТЬ дату начала записи (DoD 4, доработка
  // приёмки): значение пишется через mode-конвертер `periodValuesForRange` — как
  // в клике по календарю (`pickPeriod`). Сырые инстансы `localDayStart/End`
  // period-editor в режиме «Пресеты» не отображает (показывал «сегодня»).
  // «Пресеты» → токен `$today±Nd`, «Даты» → точная дата; раскрытие в ЛОКАЛЬНЫЕ
  // сутки наблюдателя делает запрос (`chronicleQueryDefinition` →
  // `resolvePeriodForQuery`), поэтому запись у полуночи не выпадает (ADR 994d076a).
  const values = periodValuesForRange(startDay, startDay, todayLocal(), 'presets');
  jumpHighlightId = null;
  // 1) Дата начала записи, прочие критерии отбора сохраняются.
  setChroniclePeriod(values.from, values.to);
  persistState();
  await getHomeId(requireNetworkId()).catch(() => undefined);
  await reload();
  // Календарь — на месяц записи (чек-лист 8012a9b0, п.2), иначе дня записи в
  // его сетке нет и переход выглядит как «отметок нет» (ошибка ecd91c1d).
  showRecordDayInCalendar(startDay);
  if (await loadUntilRecord(row.id)) {
    focusRecord(row.id, startDay);
    return;
  }
  // 2) Запись не проходит отбор — сброс отбора, дата начала записи остаётся.
  clearFilter();
  setChroniclePeriod(values.from, values.to);
  setSavedFilterId(null);
  persistState();
  await reload();
  showRecordDayInCalendar(startDay);
  await loadUntilRecord(row.id);
  focusRecord(row.id, startDay);
}

/** Минимальная ссылка на дневниковую запись для перехода к ней. */
export interface ChronicleRecordRef {
  id: string;
  valid_from: string;
  valid_to: string | null;
}

/**
 * Открыть ИСТОЧНИК строки задачи из панели «Задачи и напоминания» (0.16.1,
 * задача `cfb8cb72`, пункт 3): запись → текущая, лента — в самый верх, режим
 * правки тела, каретка в начало строки задачи. Запись не отображается в ленте —
 * сначала общий переход поиска (сброс отбора при необходимости, период записи,
 * дата в календарике, прокрутка к записи), затем тот же вход в правку.
 *
 * Единый вход для пунктов меню и чипа даты, адресация — `comment_id` + `line_no`
 * проекции строки (`line_no` — номер строки `body_md` С НУЛЯ, как в `TaskDTO`
 * и `PATCH /tasks`; поле переводит его в смещение символа само).
 */
export async function openChronicleTaskLine(ref: {
  commentId: string;
  lineNo: number;
}): Promise<void> {
  // Ленивый импорт: статический замкнул бы цикл active-view → chronicle.
  const { setActiveView } = await import('../active-view.js');
  setActiveView('chronicle');
  await ensureChronicleInitialised();
  let record = rows.find((item) => item.id === ref.commentId);
  if (record === undefined) {
    // Дату начала записи знает только сам источник: лента её не несёт, пока
    // запись не загружена. Точечное чтение — как у входа в правку тела.
    try {
      const comment = await etn.comments.get(requireNetworkId(), ref.commentId);
      await jumpToRecord({
        id: comment.id,
        valid_from: comment.valid_from,
        valid_to: comment.valid_to,
      });
    } catch (err) {
      notice(t('diary.loadFailed', [errText(err)]), 'error');
      return;
    }
    record = rows.find((item) => item.id === ref.commentId);
    if (record === undefined) return;
    await editRecordLine(record.id, ref.lineNo);
    // В самый верх — ПОСЛЕ входа в правку И её отложенного скролла: CodeMirror
    // прокручивает поле к каретке уже после завершения `editLine`, поэтому
    // одного `scrollTop = 0` мало (блокер Б2-Н репроверки 4b755c93): значение
    // переустанавливается в следующих кадрах (`pinFeedTop`).
    const wrap = feedWrap;
    if (wrap !== null) pinFeedTop((top) => (wrap.scrollTop = top));
    return;
  }
  const day = localDay(record.valid_from);
  if (day === '') return;
  // Запись УЖЕ в ленте: текущая + развёрнутое тело (иначе поле правки скрыто
  // свёрнутой карточкой).
  feedNav?.selectRecord(record.id, day);
  setRecordCollapsed(day, record.id, false);
  await editRecordLine(record.id, ref.lineNo);
  // Лента встаёт в самое начало уже после того, как каретка заняла строку
  // задачи, и удерживается там через отложенный скролл правки (Б2-Н).
  const localWrap = feedWrap;
  if (localWrap !== null) pinFeedTop((top) => (localWrap.scrollTop = top));
}

/**
 * Войти в правку тела записи на строке `lineNo` (карточка адресуется по id).
 * Промис завершается, когда правка открыта и каретка поставлена, — порядок
 * нужен вызывающему для прокрутки ленты после входа (блокер `84c71c37`).
 */
async function editRecordLine(id: string, lineNo: number): Promise<void> {
  if (feedList === null) return;
  const card = feedList.querySelector<HTMLElement>(`[${TABLE_ROW_KEY_ATTR}="${id}"]`);
  if (card === null) return;
  await cardEditors.get(card)?.editLine(lineNo);
}

/**
 * Открыть экран «Дневник» на конкретной записи (0.10.1, задача 8012a9b0):
 * переключить вид, установить в календаре дату записи и сделать запись текущей
 * в ленте. Единый вход для пункта меню строки вкладки «Дневник» редактора —
 * механика перехода одна (`jumpToRecord`), второй копии нет.
 */
export async function openChronicleRecord(record: ChronicleRecordRef): Promise<void> {
  // Ленивый импорт: статический замкнул бы цикл active-view → chronicle.
  const { setActiveView } = await import('../active-view.js');
  setActiveView('chronicle');
  await ensureChronicleInitialised();
  await jumpToRecord(record);
}

/**
 * Открыть «Дневник» на конкретном дне (0.16.1, требование 31fe2cc9 «Клик по
 * date-чипу открывает день»): период ленты — эти ЛОКАЛЬНЫЕ сутки, календарь
 * переводится на месяц дня, прочие критерии отбора сохраняются. Единый вход
 * для чипа в просмотре и в live-preview — второй копии перехода нет.
 *
 * Значения периода пишутся через mode-конвертер `periodValuesForRange` (так же
 * как переход к записи): period-editor в режиме «Пресеты» не отображает сырые
 * даты, и панель показывала бы «сегодня» (ошибка ecd91c1d/8012a9b0).
 */
export async function openChronicleDay(day: string): Promise<void> {
  if (!isValidLocalDay(day)) return;
  // Ленивый импорт: статический замкнул бы цикл active-view → chronicle.
  const { setActiveView } = await import('../active-view.js');
  setActiveView('chronicle');
  await ensureChronicleInitialised();
  const values = periodValuesForRange(day, day, todayLocal(), 'presets');
  setChroniclePeriod(values.from, values.to);
  persistState();
  // HOME нужен запросу ленты; без него первый запрос уходил бы с пустым HOME
  // (та же страховка, что в `jumpToRecord`).
  await getHomeId(requireNetworkId()).catch(() => undefined);
  await reload();
  showRecordDayInCalendar(day);
}

// ---------------------------------------------------------------------------
// Chips rendering helpers
// ---------------------------------------------------------------------------

/** A styled thought chip (icon + title), shared with the editor area. */
export function thoughtChip(ref: ThoughtRef): HTMLElement {
  const chip = createThoughtCloud(ref, { profile: 'chip' });
  chip.classList.add('chron-chip', 'thought');
  markThoughtCommentPreview(chip, ref.id, ref.title);
  return chip;
}

/** A link chip «source — type — target». */
function linkChip(link: ChronicleTargetLink): HTMLElement {
  const chip = el('span', 'chron-chip link');
  const sourceTitle = link.source.title;
  const targetTitle = link.target.title;
  chip.append(
    span('🔗', 'chip-icon'),
    span(sourceTitle, 'chip-title'),
    span(
      link.type_name_forward === null ? ' — ' : ` — ${link.type_name_forward} — `,
      'chip-type muted',
    ),
    span(targetTitle, 'chip-title'),
  );
  chip.title =
    link.type_name_forward === null
      ? `${sourceTitle} — ${targetTitle}`
      : `${sourceTitle} — ${link.type_name_forward} — ${targetTitle}`;
  markCommentPreview(chip, 'link', link.id, chip.title);
  return chip;
}

// ---------------------------------------------------------------------------
// Opening entities from the diary view (editor + history)
// ---------------------------------------------------------------------------

export async function openChronicleThought(id: string): Promise<void> {
  const networkId = requireNetworkId();
  const thought = await etn.thoughts.get(networkId, id);
  await setThoughtEditorTarget(thought);
}

/**
 * Открыть мысль датового факта на вкладке «Свойства» с показом строки свойства
 * (задача 3054fe86). Клик по облачку идёт прежним путём (`openChronicleThought`)
 * — вкладка не меняется.
 */
export async function openChronicleThoughtProperty(id: string, propertyId: string): Promise<void> {
  const networkId = requireNetworkId();
  const thought = await etn.thoughts.get(networkId, id);
  await setThoughtEditorTarget(thought, { tab: 'properties', revealPropertyId: propertyId });
}

export async function openChronicleLink(link: Link): Promise<void> {
  openLinkInEditor(link);
}

export async function openChronicleLinkById(id: string): Promise<void> {
  const link = await etn.links.get(requireNetworkId(), id);
  await openChronicleLink(link);
}

// ---------------------------------------------------------------------------
// HOME thought
// ---------------------------------------------------------------------------

//
// Резолвер и кеш HOME — общий `lib/home.ts` (0.15.4, задача 33ed043c): тот же
// HOME нужен строке дневниковой записи в результатах поиска. Экран читает кеш
// синхронно (`currentHomeId`) и разрешает его лениво (`getHomeId`).
