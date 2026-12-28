/**
 * «События» workspace view (задача f27809d0 «Вид workspace «События» в
 * клиенте», элемент UI 8cd9ad55 «Лента «События» — вид workspace»,
 * 08-ui-spec.md §18, docs/03-server-api.md §13d).
 *
 * Layout: filter panel on top (one row with period / participant / entity
 * type / action / refresh) + a topbar with maintenance commands «Свернуть до
 * даты…» / «Обрезать до даты…» + the activity table itself.
 *
 * Columns (по UI-элементу 8cd9ad55): время, автор, действие, сущность (по
 * снимку `entity_title`), слой. Сортировка по `occurred_at_ms` убыв — это
 * порядок, в котором сервер возвращает ленту (03-server-api.md §13d).
 *
 * Live update через real-time отсутствует: сервер пока пишет `activity_log`
 * без эмита события `activity.new` (см. задачу f27809d0 §5 — «если уже
 * публикуется»). Подписка на события захвата (`edit.*`) уже есть в realtime
 * и косвенно сужает окно расхождений, но не заменяет полный refresh. Лента
 * обновляется при возврате в вид через `ensureActivityInitialised`.
 *
 * Клик по строке открывает сущность, если она ещё жива (thought/link/...);
 * удалённые сущности показываются read-only с пометкой «удалена».
 */

import type { ActivityRow, AttachmentOwnerType } from '@etn/shared';
import { t } from '../../lib/i18n.js';

import { requireNetworkId } from '../../app.js';
import { setThoughtEditorTarget } from '../../editor/editor.js';
import { confirmDialog, errorDialog, showDialog } from '../../lib/dialog.js';
import { buildFilterEditor, type FilterEditorHandle } from '../../lib/filter-editor.js';
import {
  filterIssuesFromError,
  mergeFilterIssues,
  sameFilterIssues,
  type FilterIssue,
} from '../../lib/filter-diagnostics.js';
import {
  ACTIVITY_ACTION_FILTERS,
  buildFilterAst,
  filterTreeHasAnyCriteria,
  parseActivityCriteriaTreeDetailed,
} from '../../lib/filter-builder.js';
import type { FilterTreeData } from '../../lib/filter-tree.js';
import type { FilterValueEnumOption } from '../../lib/filter-value.js';
import { resolveFirstDayOfWeek } from '../../lib/dates.js';
import { div, el, span, setTooltip } from '../../lib/dom.js';
import { operationError } from '../../lib/ui/messages.js';
import { loadingState } from '../../lib/ui/empty-state.js';
import { createTable, type TableHandle } from '../../lib/ui/table.js';
import { splitterElement } from '../../lib/ui/splitter.js';
import { captureFocusWithin } from '../../lib/focus-keep.js';
import { declarePanel, registerFilterPanelsControl } from '../../lib/ui/panel-nav.js';
import { etn } from '../../lib/etn.js';
import { resolveThoughtRefs } from '../../lib/thought-ref-batch.js';
import { formatDateTime } from '../../lib/metadata.js';
import { notice } from '../../lib/notice.js';
import { openLayerPropsDialog } from '../layers.js';
import { showThoughtTypeEditor } from '../type-manager.js';
import { openPropertyManagerEditor } from '../property-manager.js';

import { mountFilterPanelFrame, type FilterPanelFrameHandle } from '../../lib/filter-panel-frame.js';
import { matchesKeyPrefix, onQueryInvalidated, queryKeys } from '../../lib/live/index.js';
import {
  createSavedFilterController,
  type SavedFilterController,
  type SavedFilterRow,
} from '../../lib/saved-filter-controller.js';
import { filterSaveRequest } from '../../lib/filter-footer.js';
import {
  registerFilterPanelCommands,
  unregisterFilterPanelCommands,
} from '../../lib/filter-panel-commands.js';
import { resolve, ensureLoaded, subscribe as subscribeUsers } from '../../lib/users.js';
import { store } from '../../state.js';
import { FILTER_AST_VERSION, UI_STATE_KEY, type FilterAst } from '@etn/shared';
import { uiButton } from '../../lib/ui/button.js';
import { fieldInput } from '../../lib/ui/field.js';
import { fieldRow } from '../../lib/ui/field.js';
import {
  ENTITY_TYPE_OPTIONS,
  createDefaultActivityFilter,
  parseActivityState,
  type ActionFilter,
  type ActivityFilterState,
} from './state.js';
import {
  isCurrentScreenPair,
  readTabScreenState,
  tabBelongsToNetwork,
  type ScreenPair,
} from '../tabs/tab-state.js';

const PAGE_SIZE = 50;

/** Russian labels for action codes (the wire format is English); из словаря
 *  локализации — это строки списка (задача ae76b75e, требование 93115633).
 *  Геттеры: подписи берутся в момент рендера (ошибка ebed42d3). */
const ACTION_LABELS: Record<ActionFilter, string> = {
  get created() { return t('activity.action.created'); },
  get updated() { return t('activity.action.updated'); },
  get deleted() { return t('activity.action.deleted'); },
  get trashed() { return t('activity.action.trashed'); },
  get restored() { return t('activity.action.restored'); },
};

/** Russian labels for entity types used in the «сущность» column. */
const ENTITY_LABELS: Record<string, string> = {
  get thought() { return t('activity.entity.thought'); },
  get link() { return t('activity.entity.link'); },
  get thought_type() { return t('activity.entity.thought_type'); },
  get link_type() { return t('activity.entity.link_type'); },
  get property() { return t('activity.entity.property'); },
  get comment() { return t('activity.entity.comment'); },
  get attachment() { return t('activity.entity.attachment'); },
  get layer() { return t('activity.entity.layer'); },
};

/** Подпись действия строки (метка из словаря, иначе — сырой код). */
function actionLabel(action: string): string {
  return ACTION_LABELS[action as ActionFilter] ?? action;
}

/** Подпись типа сущности строки (метка из словаря, иначе — сырой код). */
function entityTypeLabel(entityType: string): string {
  return ENTITY_LABELS[entityType] ?? entityType;
}

/** Варианты enum-ячейки «Тип действия» (флажки словаря, требование db5e1063).
 *  Функция: подписи берутся в момент рендера (ошибка ebed42d3). */
function actionEnumOptions(): ReadonlyArray<FilterValueEnumOption> {
  return (ACTIVITY_ACTION_FILTERS as ReadonlyArray<ActionFilter>).map((action) => ({
    value: action,
    label: ACTION_LABELS[action],
  }));
}

/** Варианты enum-ячейки «Вид сущности» — словарь экрана; текст — в момент рендера. */
function entityTypeEnumOptions(): ReadonlyArray<FilterValueEnumOption> {
  return ENTITY_TYPE_OPTIONS.map((o) => ({
    value: o.value,
    label: ENTITY_LABELS[o.value] ?? o.value,
  }));
}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let host: HTMLElement | null = null;
/** Composite cache key `${networkId}:${tabId}` — re-init when either changes
 *  (Q4: per-tab snapshot), `null` until the first init. */
let networkIdSeen: string | null = null;
let filter: ActivityFilterState = createDefaultActivityFilter();
/** id применённого личного сохранённого отбора «Событий» (0.13.3). */
let savedFilterId: string | null = null;
/** Имя отбора в поле футера — переживает перерисовку панели. */
let filterName = '';
/** Имя применённого сохранённого отбора; `null` — отбор ещё не сохранён. */
let savedFilterName: string | null = null;
/** Снимок определения на момент сохранения (маркер ● футера). */
let savedDefinition: unknown = null;
/** Общий контроллер личных отборов «Событий» (создаётся при монтировании). */
let savedFilters: SavedFilterController | null = null;
/** Слой подписан на `saved-filter.*` — один раз. */
let savedFiltersWired = false;
/**
 * Запрос перехода из меню мысли «что происходило с этой сущностью»
 * (сценарий 7a1a354b, шаг 3): лента по `entity_id`. Живёт до инициализации
 * вида — иначе первое чтение сохранённого отбора перезаписало бы его.
 * `networkId` — сеть, в которой переход запрошен: после смены сети отложенный
 * переход прежней сети не применяется к новой (ошибка 58c55bb9).
 */
let pendingEntity: { id: string; title: string | null; networkId: string } | null = null;
let rows: ActivityRow[] = [];
let total = 0;
let offset = 0;
/** Loading guard against stale data. */
let querySeq = 0;
/** Последний увиденный первый день недели сети (пересборка панели на смене). */
let firstDayOfWeekSeen = 1;
/** id строки под курсором клавиатуры (`null` — курсора нет). */
let currentRowId: string | null = null;
/** Рукоятка единой таблицы ленты (фасад `lib/ui/table.ts`). */
let activityTable: TableHandle<ActivityRow> | null = null;
/** id строки, чья сущность открыта в редакторе (подсветка строки); `null` — нет. */
let currentEntityRowId: string | null = null;
/** Ширина из ПРЕЖНЕГО пер-экранного снимка `activity_state` (задача 2ebe4206):
 *  миграционное значение для каркаса панели; размером владеет каркас. */
let panelWidth: number | null = null;
/** Рукоятка общего каркаса панели отбора (скрытость/положение/размер). */
let activityFrame: FilterPanelFrameHandle | null = null;
/**
 * Применённый отбор ленты задан (волна 24, требование 7bc5c36d): пустой
 * фильтр условием не считается; индикатор кнопки панели отборов включается
 * только при скрытой панели.
 */
let appliedHasCriteria = false;

/** Индикатор кнопки панели отборов: применён отбор, панель скрыта. */
function syncActivityFilterIndicator(): void {
  const frame = activityFrame;
  if (frame === null) return;
  frame.setIndicator(appliedHasCriteria && frame.isHidden());
}
/**
 * Условия прежнего плоского пресета, отброшенные профилем «события» при
 * миграции (`parseActivityState` → `dropped`). Показываются жёлтой диагностикой
 * футера, пока пользователь не тронул отбор: потеря видна, а не молчит.
 */
let migrationDropped: readonly string[] = [];
/**
 * Красная диагностика ядра последнего запроса ленты (`VALIDATION_ERROR` →
 * `details.diagnostics`): битая сущность условия — строка подсвечена,
 * применение запрещено (требования 44d61c8a, 0fd1dc5d). Тот же путь, что у
 * «Структур»/«Дневника»: лента отдаёт отбор одним деревом `GET /activity?ast=`,
 * сервер отвечает структурированной диагностикой.
 */
let serverIssues: readonly FilterIssue[] = [];
/** Границы ширины панели (px), как в Структурах мыслей. */
const PANEL_W_MIN = 260;
const PANEL_W_MAX = 480;

/** UI refs (populated while mounted). */
let tableWrap: HTMLElement | null = null;
let pagerLabel: HTMLElement | null = null;

/**
 * Кэш имён для подстановки в `entity_title` и колонку «Слой»
 * (замечание пользователя: «в представлении все id заменялись именами»).
 *
 *  - `typeNames` — имена типов мыслей и связей из `store.state` (там уже есть);
 *  - `layerTitles` — `id → title` (подтягивается из `etn.layers.list`);
 *  - `thoughtTitles` — `id → title` (резолвится пачкой через
 *    `etn.thoughts.resolve` при появлении в ленте).
 *
 * Кэш живёт между запросами — после первой отрисовки имена известны.
 */
const typeNames = new Map<string, string>();
const layerTitles = new Map<string, string>();
const thoughtTitles = new Map<string, string>();
/** Set of thought ids we've already requested — avoid request storms. */
const thoughtResolvePending = new Set<string>();

// ---------------------------------------------------------------------------
// Mount / init
// ---------------------------------------------------------------------------

/** Switches to the activity view and lazily loads persisted state (L4). */
export async function ensureActivityInitialised(): Promise<void> {
  const networkId = store.state.networkId;
  const tabId = store.state.activeTabId;
  if (networkId === null || host === null) return;
  const key = `${networkId}:${tabId ?? ''}`;
  if (networkIdSeen === key) return;
  networkIdSeen = key;
  // Пара принадлежит этому запуску: любой await ниже может пережить смену
  // сети/вкладки (окно openNetwork), и его результат тогда устаревший.
  const pair: ScreenPair = { networkId, tabId };

  rows = [];
  total = 0;
  offset = 0;
  filter = createDefaultActivityFilter();
  appliedHasCriteria = false;
  syncActivityFilterIndicator();
  migrationDropped = [];
  serverIssues = [];
  panelWidth = null;
  // Смена сети/вкладки сбрасывает идентичность сохранённого отбора: имя и
  // baseline принадлежат конкретному L4-снимку вкладки (0.13.3, задача c0c7b834).
  savedFilterId = null;
  filterName = '';
  savedFilterName = null;
  savedDefinition = null;

  try {
    // Снимок вкладки ЧУЖОЙ сети не применяется (ошибка 58c55bb9).
    let raw = readTabScreenState(networkId, tabId, 'activity_state');
    if (raw === null && tabId !== null) {
      // Legacy migration: views persisted to the network-level `ui_state`
      // before per-tab snapshots (Q4) keep working until the user saves
      // again — at which point `persistState` writes to the tab.
      raw = await etn.ui.getState(networkId, UI_STATE_KEY.ACTIVITY_STATE);
      if (!isCurrentScreenPair(pair)) return;
    }
    if (raw !== null && raw !== '') {
      const parsed = parseActivityState(raw);
      filter = parsed.filter;
      offset = parsed.offset;
      panelWidth = parsed.panelWidth;
      savedFilterId = parsed.savedFilterId;
      // Потеря миграции (например, автор «не заполнено») видна жёлтой
      // диагностикой футера — до первого касания отбора пользователем.
      migrationDropped = parsed.dropped;
    }
  } catch {
    // Fall back to the empty filter.
  }
  // Панель обязана соответствовать ФАКТИЧЕСКОЙ модели, а не прошлой: при
  // null-снимке (новая сеть/вкладка) модель уже сброшена выше, но без явной
  // перерисовки DOM остаётся от прежней пары — «Сущность = <мысль A>» в сети B
  // при пустом AST запроса (ошибка 58c55bb9). Перерисовка — ВНЕ ветки снимка.
  filterEditor?.refresh();
  // Миграционное значение прежнего снимка подхватывает каркас панели.
  activityFrame?.apply();
  // Идентичность сохранённого отбора восстанавливается ПО id: список личных
  // отборов перечитывается, имя и baseline берутся из найденной строки. Отбор
  // исчез (удалён другим клиентом) — идентичность снимается, условия остаются.
  await resolveSavedFilterIdentity(pair);
  // Пара могла смениться, пока читался список отборов: отложенный переход и
  // лента принадлежат паре на старте (ошибка 58c55bb9).
  if (!isCurrentScreenPair(pair)) return;
  // Переход из меню мысли сильнее сохранённого снимка: лента открывается
  // отбором «Сущность = id» (сценарий 7a1a354b, шаг 3).
  applyPendingEntityFilter(pair);
  // `EnsureLoaded` triggers an async `users` fetch; rows rendered before it
  // resolves fall back to raw ids (`resolve` returns `null` then).
  ensureLoaded();
  if (!isCurrentScreenPair(pair)) return;
  await applyQuery();
}

/**
 * Восстановить идентичность применённого сохранённого отбора по `savedFilterId`
 * (0.13.3, задача c0c7b834): перечитать список личных отборов «Событий» и взять
 * из найденной строки имя и baseline (маркер ●). Отбор не найден — идентичность
 * очищается, условия снимка остаются как есть.
 */
async function resolveSavedFilterIdentity(pair: ScreenPair): Promise<void> {
  if (savedFilterId === null || savedFilters === null) return;
  await savedFilters.reload();
  // Список перечитан, но пара могла смениться: имя/baseline прежней пары в
  // новую не переносятся (ошибка 58c55bb9).
  if (!isCurrentScreenPair(pair)) return;
  const row = savedFilters.rows().find((entry) => entry.id === savedFilterId);
  if (row === undefined) {
    savedFilterId = null;
    filterName = '';
    savedFilterName = null;
    savedDefinition = null;
    return;
  }
  filterName = row.name;
  savedFilterName = row.name;
  savedDefinition = row.definition;
  filterEditor?.refresh();
}

/**
 * Единый путь «что происходило с этой сущностью» (сценарий 7a1a354b, шаг 3):
 * лента «События» с условием `entity_id = id`. Вызывающий переключает вид
 * (lazy import active-view), а фильтр ждёт инициализации в `pendingEntity`.
 */
export function showActivityForEntity(entityId: string, title?: string): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  pendingEntity = { id: entityId, title: title ?? null, networkId };
  const tabId = store.state.activeTabId;
  if (host !== null && networkIdSeen === `${networkId}:${tabId ?? ''}`) {
    applyPendingEntityFilter({ networkId, tabId });
    persistState();
    void applyQuery();
  }
}

/** Применить отложенный переход к сущности к модели отбора (до запроса). */
function applyPendingEntityFilter(pair: ScreenPair): void {
  if (pendingEntity === null) return;
  // Переход запрошен в другой сети — к этой паре он не относится (ошибка
  // 58c55bb9); ждёт своей сети, чтобы примениться при возврате в неё.
  if (pendingEntity.networkId !== pair.networkId) return;
  if (!isCurrentScreenPair(pair)) return;
  const { id, title } = pendingEntity;
  pendingEntity = null;
  const ast = {
    version: FILTER_AST_VERSION,
    filter: {
      op: 'and' as const,
      children: [
        {
          entity: { kind: 'entity_id' as const },
          operator: 'eq' as const,
          value: id,
          ...(title !== null && title !== '' ? { labels: { value: title } } : {}),
        },
      ],
    },
  };
  const parsed = parseActivityCriteriaTreeDetailed(ast);
  filter = parsed.state;
  offset = 0;
  migrationDropped = [];
  // Переход к сущности — собственный отбор, не сохранённый: идентичность и
  // маркер ● прежнего отбора к нему не относятся.
  savedFilterId = null;
  filterName = '';
  savedFilterName = null;
  savedDefinition = null;
  filterEditor?.refresh();
  activityFrame?.apply();
}

/** Persists filter + page to L4 (per-tab snapshot, Q4). В снимок уходит
 *  AST-определение единого конструктора: его читает `parseActivityCriteriaTree`.
 *  Запись адресуется паре «сеть + вкладка»: снимок экрана текущей сети не
 *  ложится в строку вкладки чужой сети (ошибка 58c55bb9). */
function persistState(): void {
  const tabId = store.state.activeTabId;
  const networkId = store.state.networkId;
  if (tabId === null || networkId === null) return;
  if (!tabBelongsToNetwork(networkId, tabId)) return;
  void etn.tabs
    .updateState(tabId, {
      activity_state: JSON.stringify({
        filter: buildFilterAst(filter, { profile: 'events', sort: false }),
        offset,
        savedFilterId,
      }),
    })
    .catch(() => undefined);
}

/** Mounts the view into the host element; called once from workspace.ts.
 *  Returns a teardown handle that releases the store subscription (ошибка 37b713de). */
export function mountActivity(hostEl: HTMLElement): () => void {
  host = hostEl;
  host.replaceChildren();

  // Layout: панель отбора + таблица. Размер и скрытость панели ведёт общий
  // каркас (задача 2ebe4206): положение по ширине полотна (слева/вверху) и
  // перетаскивание границы; состояние — `ui_state.activity_filter_panel`.
  const panel = div('activity-filter');
  const splitter = splitterElement('activity-splitter');
  const results = div('activity-results');
  hostEl.append(panel, splitter, results);
  activityFrame = mountFilterPanelFrame({
    container: hostEl,
    panel,
    splitter,
    stateKey: UI_STATE_KEY.ACTIVITY_FILTER_PANEL,
    minSize: PANEL_W_MIN,
    maxSize: PANEL_W_MAX,
    minSizeTop: 80,
    maxSizeTop: 600,
    legacySize: () => panelWidth,
    onHiddenChange: () => {
      syncActivityFilterIndicator();
    },
  });
  syncActivityFilterIndicator();
  // Панель отборов — экранная панель (af1b8485 п. 6, задача 49c66a95): есть на
  // экранах, где смонтирован каркас. Скрытие каркасом (`fp-hidden`) убирает
  // панель с экрана целиком (display:none), оставляя плавающую кнопку
  // разворачивания, — поэтому скрытая панель из обхода выпадает: рамку F6 на
  // невидимом узле не рисуем. Вход в развёрнутую панель — общее правило
  // двухуровневой модели (первый фокусируемый элемент тела).
  const filtersPanel = declarePanel({
    id: 'screen.activity.filters',
    labelKey: 'panel.filters',
    root: panel,
    caretContainerId: null,
    isHidden: () => hostEl.classList.contains('fp-hidden'),
  });
  // Ctrl+Shift+O — прыжок в панель отборов (требование 0c1e12f6, задача
  // b2238b7c): каркас показывает скрытую панель, вход исполняет `jumpToPanel`.
  const releaseFiltersControl = registerFilterPanelsControl({
    isAvailable: () => store.state.activeView === 'activity',
    show: () => {
      activityFrame?.setHidden(false);
      return true;
    },
    panelId: () => 'screen.activity.filters',
  });

  firstDayOfWeekSeen = resolveFirstDayOfWeek(store.state.network?.first_day_of_week);
  // Контроллер личных отборов создаётся ДО панели: футер обращается к нему
  // сразу при сборке (кнопки «Сохранить»/«Отборы…»).
  savedFilters = createSavedFilterController({ ...savedFilterControllerOptions() });
  wireSavedFiltersToLayer();
  mountFilterPanel(panel);
  registerFilterPanelCommands('activity', {
    apply: () => void applyQuery(),
    clear: () => clearActivityFilter(),
    save: () => void savedFilters?.save(filterSaveRequest(filterName, savedFilterName)),
    openSaved: () => void savedFilters?.openPicker(),
  });
  // Maintenance commands + pager live inside the results column so destructive
  // actions stay visibly apart from the table.
  const toolbar = div('activity-toolbar');
  toolbar.append(
    uiButton({
      label: t('activity.toolbar.rollup'),
      role: 'secondary',
      size: 's',
      onClick: () => void rollupDialog(),
    }),
    uiButton({
      label: t('activity.toolbar.truncate'),
      role: 'danger',
      size: 's',
      onClick: () => void truncateDialog(),
    }),
  );
  results.append(toolbar);

  const tableWrapEl = div('admin-table-wrap activity-table-wrap');
  tableWrap = tableWrapEl;
  const pager = div('activity-pager');
  pagerLabel = span('', 'muted');
  pager.append(
    uiButton({
      label: '≪',
      role: 'secondary',
      size: 's',
      onClick: () => void gotoPage(0),
    }),
    uiButton({
      label: '‹',
      role: 'secondary',
      size: 's',
      onClick: () => void gotoPage(offset - PAGE_SIZE),
    }),
    pagerLabel,
    uiButton({
      label: '›',
      role: 'secondary',
      size: 's',
      onClick: () => void gotoPage(offset + PAGE_SIZE),
    }),
    uiButton({
      label: '≫',
      role: 'secondary',
      size: 's',
      onClick: () => void gotoPage(Math.floor(Math.max(0, total - 1) / PAGE_SIZE) * PAGE_SIZE),
    }),
  );
  results.append(tableWrapEl, pager);
  // Центральная область «Событий» — лента журнала — экранная панель (задача
  // d0b7f292, элемент af1b8485). Цель входа — таблица событий (её
  // `tabIndex=0`-обёртка `lib/ui/table.ts`), а не кнопки служебной панели над
  // ней; пока таблица не построена, общее правило панели берёт первый
  // фокусируемый. Панель отбора — отдельная задача 49c66a95. На других экранах
  // хост скрыт классом `.hidden` — панель выпадает из обхода (dbd411e1).
  const screenPanel = declarePanel({
    id: 'screen.activity',
    labelKey: 'panel.activity',
    root: results,
    caretContainerId: null,
    firstFocusable: () => activityTable?.element ?? null,
  });


  // Restore the view when the network opens with `active_view = 'activity'`.
  const unsubscribe = store.subscribe(() => {
    if (host === null || !host.isConnected) return;
    // Выход из сети (`resetNetwork`) синхронно рассылает `networkId: null`:
    // пересобирать панель не из чего — `mountFilterPanel()` зовёт
    // `requireNetworkId()` и бросил бы, оборвав `resetNetwork` до перехода на
    // экран списка сетей (ошибка b5278f9a). Сбрасываем отметку инициализации:
    // при повторном открытии той же сети/вкладки `ensureActivityInitialised`
    // обязан перечитать снимок.
    if (store.state.networkId === null) {
      firstDayOfWeekSeen = resolveFirstDayOfWeek(store.state.network?.first_day_of_week);
      networkIdSeen = null;
      return;
    }
    // Смена первого дня недели в «Все настройки» перестраивает открытую панель:
    // календарь точной даты читает настройку заново (ошибка b5278f9a).
    const firstDayOfWeek = resolveFirstDayOfWeek(store.state.network?.first_day_of_week);
    if (firstDayOfWeek !== firstDayOfWeekSeen) {
      firstDayOfWeekSeen = firstDayOfWeek;
      mountFilterPanel(panel);
    }
    const networkId = store.state.networkId;
    const tabId = store.state.activeTabId;
    if (
      networkId !== null &&
      networkIdSeen !== `${networkId}:${tabId ?? ''}` &&
      store.state.activeView === 'activity'
    ) {
      void ensureActivityInitialised();
      return;
    }
    if (store.state.activeView !== 'activity') return;
    // Re-render names if the user cache fills in after the first paint.
    repaintNames();
    // Подсветка строки, чья сущность открыта в редакторе, реагирует на смену
    // editorTarget (источник — массив, потому перерисовку заказываем сами).
    syncOpenEntityHighlight();
    // Фон списка меняется автоматически через CSS-переменную --layer-bg,
    // которую выставляет глобальный initLayerTheme() (см. lib/layer-colors.ts).
  });
  // The names may resolve after the first paint — subscribe and re-render
  // author cells when the user cache changes.
  const unsubscribeUsers = subscribeUsers(() => repaintNames());

  return () => {
    unregisterFilterPanelCommands('activity');
    releaseFiltersControl();
    filtersPanel.remove();
    screenPanel.remove();
    filterEditor?.destroy();
    filterEditor = null;
    unsubscribe();
    unsubscribeUsers();
    activityFrame = null;
    appliedHasCriteria = false;
    host = null;
  };
}

// ---------------------------------------------------------------------------
// Filter panel — единый редактор отбора (профиль «события», задача 16899243)
// ---------------------------------------------------------------------------

/** Рукоятка единого редактора отбора (дерево + футер и диагностика). */
let filterEditor: FilterEditorHandle | null = null;

/**
 * Собирает панель отбора единым редактором (профиль «события»): спец-поля
 * «Событий» — строки дерева (время события, тип действия, вид сущности,
 * сущность с под-выборкой, автор события), словари — enum-ячейки с флажками
 * (`enumOptions`). Футер — СТАНДАРТНЫЙ набор «Сохранить/Применить/Очистить» и
 * секция имени (0.13.3, задача c0c7b834): у ленты есть личные сохранённые
 * отборы места «События» (`?view=events`). Определение сохраняется и
 * сравнивается с baseline БЕЗ сортировки (`sort: false`) — иначе маркер ● горел
 * бы всегда. Сортировку не показываем: порядок ленты задаёт сервер
 * (`occurred_at_ms DESC`).
 */
function mountFilterPanel(area: HTMLElement): void {
  // Пересборка не должна выбрасывать каретку из панели (ошибка 81b328ce).
  const restoreFocus = captureFocusWithin(area);
  const data: FilterTreeData = {
    registry: new Map(),
    linkTypes: store.state.linkTypes,
    thoughtTypes: store.state.thoughtTypes,
    // Контекстные операнды первыми: время, действие, вид сущности, заголовок
    // сущности, автор, сущность.
    contextual: ['occurred_at', 'action', 'entity_type', 'entity_title', 'user', 'entity_id'],
  };
  // Пересборка панели заменяет редактор — прежний размонтируем.
  filterEditor?.destroy();
  filterEditor = null;
  const editor = buildFilterEditor({
    profile: 'events',
    networkId: requireNetworkId(),
    // Функция, а не снимок: календарь точной даты читает настройку в момент
    // открытия (ошибка b5278f9a).
    firstDayOfWeek: () => store.state.network?.first_day_of_week,
    data,
    getState: () => filter,
    touch: () => {
      // Первое касание отбора пользователем — прежний пресет пересобран:
      // диагностика потери миграции своё отработала; серверная диагностика
      // прежнего запроса тоже относится к прежнему отбору.
      migrationDropped = [];
      serverIssues = [];
      editor.refresh();
    },
    // Набор текста в поле значения (ошибка 7d36f439): состояние чистится, но
    // редактор НЕ пересобирается — поле ввода не теряет фокус и каретку.
    touchValue: () => {
      migrationDropped = [];
      serverIssues = [];
    },
    sort: false,
    enumOptions: (leaf) => {
      if (leaf.entity.kind === 'action') return actionEnumOptions();
      if (leaf.entity.kind === 'entity_type') return entityTypeEnumOptions();
      // Остальные операнды профиля выбирают ячейку значения сами
      // (дата/время, выбор сущности, текстовый ввод).
      return [];
    },
    // Стандартный набор кнопок + «Отборы…» в секции имени: личные сохранённые
    // отборы места «События» (0.13.3, задача c0c7b834).
    buttons: {
      extra: [
        {
          id: 'saved',
          label: t('activity.label.views'),
          title: t('savedFilters.title.selectSohranennyyView'),
          place: 'name',
          onClick: () => void savedFilters?.openPicker(),
        },
      ],
    },
    host: {
      apply: () => void applyQuery(),
      save: (request) => void savedFilters?.save(request),
      reset: () => clearActivityFilter(),
      getName: () => filterName,
      setName: (name) => {
        filterName = name;
      },
      savedName: () => savedFilterName,
      baseline: () => savedDefinition,
      // Определение без сортировки: порядок ленты задаёт сервер, а baseline
      // сохранённого отбора тоже без `sort` — маркер ● не горит зря.
      current: () => buildFilterAst(filter, { profile: 'events', sort: false }),
      // Диагностика строк (требования 44d61c8a, 0fd1dc5d): красное ядро
      // (битая сущность условия — применение запрещено) плюс конструкторское
      // жёлтое без адреса (потеря миграции прежнего пресета — в тултипе
      // фразы-превью): условие отброшено, отбор исполняется.
      issues: (): readonly FilterIssue[] =>
        mergeFilterIssues(
          serverIssues,
          migrationDropped.map((condition) => ({
            severity: 'warning' as const,
            source: 'constructor' as const,
            code: 'build_warning' as const,
            path: '',
            message: t('activity.conditionPrezhnegoViewNotVyrazhaetsyaProfilem', condition),
          })),
        ),
    },
  });
  filterEditor = editor;
  area.replaceChildren(editor.root);
  restoreFocus?.();
}

/**
 * «Очистить» стандартного футера: снять условия, идентичность сохранённого
 * отбора и диагностику, затем выполнить запрос (0.13.3, задача c0c7b834).
 */
function clearActivityFilter(): void {
  filter = createDefaultActivityFilter();
  migrationDropped = [];
  serverIssues = [];
  savedFilterId = null;
  filterName = '';
  savedFilterName = null;
  savedDefinition = null;
  filterEditor?.refresh();
  persistState();
  void applyQuery();
}

// ---------------------------------------------------------------------------
// Личные сохранённые отборы «Событий» (0.13.3, задача c0c7b834)
// ---------------------------------------------------------------------------

/** REST-хранилище отборов места «События» (`/saved-filters?view=events`). */
function savedFilterControllerOptions(): Parameters<typeof createSavedFilterController>[0] {
  return {
    store: {
      list: async () => etn.activityFilters.list(requireNetworkId()),
      create: (name, definition) =>
        etn.activityFilters.create(requireNetworkId(), {
          name,
          definition: definition as FilterAst,
        }),
      update: (id, patch) =>
        etn.activityFilters.update(requireNetworkId(), id, {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.definition !== undefined
            ? { definition: patch.definition as FilterAst }
            : {}),
        }),
      remove: (id) => etn.activityFilters.remove(requireNetworkId(), id),
    },
    getName: () => filterName,
    setName: (name) => {
      filterName = name;
    },
    buildDefinition: () => buildFilterAst(filter, { profile: 'events', sort: false }),
    applyEntry: (entry) => applySavedFilter(entry),
    getSelectedId: () => savedFilterId,
    setSelectedId: (id) => {
      savedFilterId = id;
    },
    onSaved: ({ name, definition }) => {
      filterName = name;
      savedFilterName = name;
      savedDefinition = definition;
    },
    onRenamed: (id, name) => {
      if (savedFilterId === id) {
        filterName = name;
        savedFilterName = name;
      }
    },
    // Удаление текущего (в т.ч. другим клиентом) снимает идентичность, а
    // условия на экране остаются как есть (критерий 5).
    onUnselected: () => {
      filterName = '';
      savedFilterName = null;
      savedDefinition = null;
    },
    onPersist: () => persistState(),
    onRefresh: () => filterEditor?.refresh(),
  };
}

/**
 * Применить личный сохранённый отбор: условия из определения, сброс смещения,
 * идентичность/baseline, обновление таблицы (динамические даты переоцениваются
 * при выполнении запроса).
 */
function applySavedFilter(entry: SavedFilterRow): void {
  const parsed = parseActivityCriteriaTreeDetailed(entry.definition);
  filter = parsed.state;
  migrationDropped = [];
  serverIssues = [];
  savedFilterId = entry.id;
  filterName = entry.name;
  savedFilterName = entry.name;
  savedDefinition = entry.definition;
  offset = 0;
  filterEditor?.refresh();
  persistState();
  void applyQuery();
}

/** Слой (G6): `saved-filter.*` — перечитать список; исчезнувший текущий снять. */
function wireSavedFiltersToLayer(): void {
  if (savedFiltersWired) return;
  savedFiltersWired = true;
  onQueryInvalidated((prefix) => {
    if (matchesKeyPrefix(prefix, queryKeys.savedFiltersAll())) {
      void savedFilters?.syncRealtime();
    }
  });
}

// ---------------------------------------------------------------------------
// Query + table rendering
// ---------------------------------------------------------------------------

/** Local date string in `YYYY-MM-DD` → `Date.parse`-friendly ISO at midnight
 *  local time. Used to build `from_ms`/`to_ms` query params. */
function dateToMs(value: string, endOfDay: boolean): number | null {
  if (value === '') return null;
  const d = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`);
  const ms = d.getTime();
  return Number.isNaN(ms) ? null : ms;
}

async function applyQuery(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || tableWrap === null) return;
  // Волна 24 (требование 7bc5c36d): применённый отбор ленты задаёт индикатор
  // кнопки панели отборов; пустой фильтр («вся лента») не считается.
  appliedHasCriteria = filterTreeHasAnyCriteria(filter.tree ?? null);
  syncActivityFilterIndicator();
  // Ответ адресуется паре на старте: после смены сети/вкладки запись строк
  // перетёрла бы состояние новой пары (ошибка 58c55bb9). Запрос ушёл в СВОЮ
  // сеть, поэтому 422 не даёт, но события чужой сети до перезапроса
  // показывались бы как лента текущей.
  const pair: ScreenPair = { networkId, tabId: store.state.activeTabId };
  persistState();
  const seq = ++querySeq;
  renderLoading();
  try {
    // Отбор ленты уходит на сервер единым деревом (профиль «события»):
    // трансляция в WHERE и диагностика неполных/недопустимых условий —
    // серверные (`GET /activity?ast=`, требование db5e1063), поэтому клиентской
    // дофильтровки и размножения запросов по типам сущностей/авторам больше
    // нет — одно обращение на страницу. Порядок ленты («occurred_at_ms DESC»)
    // задаёт сервер. Не строгий режим: о нарушениях профиля сообщает сервер
    // (его диагностика), а не исключение в отрисовке.
    const ast = buildFilterAst(filter, { profile: 'events', sort: false });
    const result = await etn.activity.list(networkId, { ast, limit: PAGE_SIZE, offset });
    if (seq !== querySeq) return;
    // Пара сменилась, а новая инициализация ещё ждёт чтений: ответ прежней
    // пары в кэши экрана не пишем (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pair)) return;
    // Успешный запрос снимает красную диагностику прежнего (битого) отбора
    // (требование 44d61c8a): строки редактора очищаются вместе с ошибкой.
    // Тот же путь сравнивает наборы: ответ без изменений не пересобирает
    // редактор и не обрывает ввод в живом поиске (2cf05666).
    if (!sameFilterIssues(serverIssues, [])) {
      serverIssues = [];
      filterEditor?.refreshDiagnostics();
    }
    const page = result.rows;
    rows = page;
    total = result.total;
    // Подтягиваем имена типов (уже в store), слоёв (однократно) и мыслей
    // (пачками по мере появления в ленте). После получения имён таблица
    // перерисовывается — UUIDы в снимках заменяются именами.
    refreshTypeNames();
    void refreshLayerTitles(networkId).then(() => {
      if (seq !== querySeq) return;
      if (!isCurrentScreenPair(pair)) return;
      renderTable();
    });
    void resolveMissingThoughtTitles(page, networkId, seq);
    renderTable();
  } catch (err) {
    if (seq !== querySeq) return;
    // Ошибка запроса прежней пары не относится к текущей сети/вкладке
    // (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pair)) return;
    // Красная диагностика ядра (`VALIDATION_ERROR` → `details.diagnostics`) —
    // в строки редактора: битая строка подсвечена, применение запрещено
    // (требования 44d61c8a, 0fd1dc5d). Таблицу заменяет сообщение об ошибке.
    // Повтор той же ошибки не пересобирает редактор (2cf05666).
    const nextIssues = filterIssuesFromError(err);
    if (!sameFilterIssues(serverIssues, nextIssues)) {
      serverIssues = nextIssues;
      filterEditor?.refreshDiagnostics();
    }
    renderError(err);
  }
}

async function gotoPage(next: number): Promise<void> {
  const last = Math.max(0, Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE);
  const clamped = Math.max(0, Math.min(next, last));
  if (clamped === offset && rows.length > 0) return;
  offset = clamped;
  await applyQuery();
}

function renderLoading(): void {
  if (tableWrap === null) return;
  dropTable();
  tableWrap.replaceChildren(loadingState());
}

function renderError(err: unknown): void {
  if (tableWrap === null) return;
  dropTable();
  tableWrap.replaceChildren(operationError(err));
  repaintPager();
}

/** Снимает таблицу перед показом загрузки/ошибки (источник пересоздаст её). */
function dropTable(): void {
  activityTable?.destroy();
  activityTable = null;
  currentEntityRowId = null;
}

function repaintPager(): void {
  if (pagerLabel === null) return;
  if (total === 0) {
    pagerLabel.textContent = t('activity.pager.empty');
    return;
  }
  const from = offset + 1;
  const to = Math.min(offset + rows.length, total);
  pagerLabel.textContent = t('activity.pager.range', [from, to, total]);
}

/** Строит единую таблицу ленты (фасад `lib/ui/table.ts`). */
function buildActivityTable(): TableHandle<ActivityRow> {
  return createTable<ActivityRow>({
    ariaLabel: t('activity.aria'),
    columns: [
      {
        key: 'time',
        header: t('activity.col.time'),
        width: '160px',
        sortable: true,
        sortValue: (row) => row.occurred_at_ms,
        text: (row) => formatDateTime(row.occurred_at_ms),
        render: (row) => cellBox(row, span(formatDateTime(row.occurred_at_ms), 'activity-time')),
      },
      {
        key: 'author',
        header: t('activity.col.author'),
        width: '180px',
        sortable: true,
        sortValue: (row) => row.user_name ?? row.user_id,
        text: (row) => row.user_name ?? row.user_id,
        render: (row) => cellBox(row, renderAuthor(row)),
      },
      {
        key: 'action',
        header: t('activity.col.action'),
        sortable: true,
        sortValue: (row) => actionLabel(row.action),
        text: (row) => actionLabel(row.action),
        render: (row) => cellBox(row, span(actionLabel(row.action), 'activity-action-label')),
      },
      {
        key: 'entity',
        header: t('activity.col.entity'),
        width: '360px',
        sortable: true,
        sortValue: (row) =>
          `${entityTypeLabel(row.entity_type)} ${resolveEntityTitle(row.entity_type, row.entity_title)}`,
        text: (row) =>
          `${entityTypeLabel(row.entity_type)}: ${resolveEntityTitle(row.entity_type, row.entity_title) || '—'}`,
        render: (row) => cellBox(row, buildEntityContent(row)),
      },
      {
        key: 'layer',
        header: t('activity.col.layer'),
        width: '90px',
        sortable: true,
        sortValue: (row) => (row.layer_id === null ? '' : layerDisplayName(row.layer_id)),
        text: (row) => (row.layer_id === null ? '—' : layerDisplayName(row.layer_id)),
        render: (row) =>
          cellBox(
            row,
            row.layer_id === null
              ? span('—', 'muted')
              : span(layerDisplayName(row.layer_id), 'activity-layer'),
          ),
      },
    ],
    rows: [],
    rowKey: (row) => row.id,
    emptyText: t('activity.empty'),
    emptyHint: t('activity.emptyHint'),
    // Клик/Enter открывают сущность строки (удалённая — снимок), §18.
    // Текущую строку фасад ставит сам до вызова обработчика.
    onRowClick: (row) => void openEntity(row),
    onActivate: (row) => void openEntity(row),
    onCurrentChange: (_key, row) => {
      currentRowId = row?.id ?? null;
    },
  });
}

/**
 * Обёртка ячейки: обрезка многоточием; у строки, чья сущность открыта в
 * редакторе, — рамка (верх/низ) и фон тинтом. Классы на узле внутри теневого
 * DOM сетки документным CSS не стилизуются, поэтому подсветку задаём инлайном.
 */
function cellBox(row: ActivityRow, content: Node): HTMLElement {
  const box = div('activity-cell');
  box.style.overflow = 'hidden';
  box.style.textOverflow = 'ellipsis';
  box.style.whiteSpace = 'nowrap';
  if (row.id === currentEntityRowId) {
    box.style.background = 'var(--accent-soft)';
    box.style.borderTop = '2px solid var(--accent)';
    box.style.borderBottom = '2px solid var(--accent)';
  }
  box.append(content);
  return box;
}

/** Содержимое колонки «сущность»: «тип: снимок» с резолвом UUID в имена. */
function buildEntityContent(row: ActivityRow): Node {
  const cell = span('');
  cell.append(
    span(`${entityTypeLabel(row.entity_type)}: `, 'muted'),
    span(resolveEntityTitle(row.entity_type, row.entity_title) || '—'),
  );
  if (row.entity_title === '') cell.classList.add('muted');
  return cell;
}

function renderTable(): void {
  if (tableWrap === null || pagerLabel === null) return;
  if (activityTable === null) {
    activityTable = buildActivityTable();
    tableWrap.replaceChildren(activityTable.element);
  }
  // Текущую строку держим по id: после подгрузки слоёв/имён таблица
  // перерисовывается, а курсор не должен перескочить (замечание к индексам).
  if (currentRowId === null && rows.length > 0) currentRowId = rows[0]?.id ?? null;
  if (currentRowId !== null && !rows.some((row) => row.id === currentRowId)) {
    currentRowId = rows[0]?.id ?? null;
  }
  activityTable.setRows(rows);
  activityTable.setCurrent(currentRowId);
  repaintPager();
  // Фон .activity-results задан через var(--layer-bg) на CSS-стороне
  // (см. .activity-results в styles.css) — нет нужды красить вручную.
}

/**
 * Подсвечивает строку, чья сущность открыта в редакторе (замечание
 * пользователя — «нет выделения рамкой открытой сущности»). Перерисовываем
 * только при смене открытой сущности: экран обновляется по store-событиям.
 */
function syncOpenEntityHighlight(): void {
  if (activityTable === null) return;
  const id = openEntityRowId();
  if (id === currentEntityRowId) return;
  currentEntityRowId = id;
  activityTable.refresh();
}

/** id строки ленты, чья сущность открыта в редакторе; `null` — нет. */
function openEntityRowId(): string | null {
  const target = currentEntityIdForRow();
  return target === null ? null : rowIdForEntity(target);
}

/** Id сущности, открытой в редакторе (для подсветки строки). */
function currentEntityIdForRow(): { kind: 'thought' | 'link'; id: string } | null {
  const target = store.state.editorTarget;
  if (target === null) return null;
  if (target.kind === 'thought' || target.kind === 'link') return target;
  return null;
}

/** Сравнивает row.entity_id с текущей открытой сущностью. */
function rowIdForEntity(entity: { kind: 'thought' | 'link'; id: string }): string | null {
  // Возвращаем строку для сравнения c `tr.dataset['id']` (id строки, не сущности).
  // Здесь нужен именно row.id — ассоциация строится по нему, поэтому
  // ищем row с подходящим entity_id/entity_type и возвращаем его id.
  const match = rows.find(
    (r) =>
      (entity.kind === 'thought' && r.entity_type === 'thought' && r.entity_id === entity.id) ||
      (entity.kind === 'link' && r.entity_type === 'link' && r.entity_id === entity.id),
  );
  return match?.id ?? null;
}

/** Renders the author cell — cached when the user cache fills in later. */
function renderAuthor(row: ActivityRow): HTMLElement {
  const name = row.user_name ?? resolve(row.user_id) ?? row.user_id;
  const cell = el('span', undefined, name);
  if (name === row.user_id) cell.classList.add('muted');
  return cell;
}

/** Освежает имена авторов (кэш пользователей наполнился позже) перерисовкой
 *  таблицы: источник — массив, точечно патчить ячейки вендорской сетки нельзя. */
function repaintNames(): void {
  activityTable?.refresh();
}

/** Compact id label (first 8 hex chars) for the «слой» column. */
function shortId(id: string): string {
  return id.length <= 8 ? id : `${id.slice(0, 8)}…`;
}

/** UUID-префикс для regex-подстановки (8-4-4-4-12 hex, lower-case). */
const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Подставляет имена из кэша вместо UUIDов в `entity_title`. Не найденные в
 * кэше id остаются как есть — пользователь увидит их короткий вид до тех
 * пор, пока кэш не наполнится (после чего строка перерисуется).
 */
function resolveEntityTitle(entityType: string, title: string): string {
  if (!title) return title;
  return title.replace(UUID_RE, (match) => {
    const lower = match.toLowerCase();
    const name = resolveIdName(entityType, lower);
    return name ?? match;
  });
}

/**
 * Контекстно-зависимый поиск имени по id. В снимках разных сущностей
 * встречаются id типов мыслей, типов связей и самих мыслей — для каждого
 * контекста нужен свой источник.
 */
function resolveIdName(entityType: string, id: string): string | null {
  // Снимок связи содержит source_id → target_id и (опц.) тип связи.
  if (entityType === 'link') {
    return thoughtTitles.get(id) ?? typeNames.get(id) ?? null;
  }
  // Снимок мысли: `thought of type <id>, …`.
  if (entityType === 'thought') {
    return typeNames.get(id) ?? null;
  }
  if (entityType === 'thought_type' || entityType === 'link_type' || entityType === 'property') {
    return typeNames.get(id) ?? null;
  }
  return null;
}

/**
 * Собирает все id, которые нужно подтянуть из сети для текущего набора строк.
 * Возвращает массив thought ids (для типов имён берёмся прямо из store).
 */
function collectMissingThoughtIds(rs: ActivityRow[]): string[] {
  const missing: string[] = [];
  for (const r of rs) {
    for (const m of r.entity_title.matchAll(UUID_RE)) {
      const id = m[0].toLowerCase();
      if (thoughtTitles.has(id) || thoughtResolvePending.has(id)) continue;
      // Запрашиваем только для id, которые могут быть id мысли (link,
      // thought): подтип.typeClause/«→» всегда id мысли либо id типа.
      if (r.entity_type === 'link' || r.entity_type === 'thought') {
        missing.push(id);
        thoughtResolvePending.add(id);
      }
    }
  }
  return missing;
}

/** Подтягивает имена типов мыслей/связей/свойств из `store.state`. */
function refreshTypeNames(): void {
  typeNames.clear();
  for (const t of store.state.thoughtTypes) typeNames.set(t.id, t.name);
  for (const t of store.state.linkTypes) {
    // В снимках используется прямое имя forward для типа связи.
    typeNames.set(t.id, t.name_forward);
  }
}

/**
 * Резолвит пачку UUIDов из снимков в имена мыслей (для снимков `link` и
 * `thought`, где id может быть id источника/назначения/типа). После
 * получения имён таблица перерисовывается — UUIDы заменяются заголовками.
 */
async function resolveMissingThoughtTitles(
  page: ActivityRow[],
  networkId: string,
  seq: number,
): Promise<void> {
  const ids = collectMissingThoughtIds(page);
  if (ids.length === 0) return;
  try {
    // Снимки страницы могут дать больше id, чем серверный лимит resolve
    // (100 за вызов) — батчер отправляет их чанками.
    const refs = await resolveThoughtRefs(networkId, ids);
    for (const ref of refs) thoughtTitles.set(ref.id, ref.title);
    if (seq !== querySeq) return;
    renderTable();
  } catch {
    // Оставляем id в снимках — пользователь увидит короткие обозначения.
  } finally {
    for (const id of ids) thoughtResolvePending.delete(id);
  }
}

/** Подтягивает имена слоёв сети (однократно). */
async function refreshLayerTitles(networkId: string): Promise<void> {
  try {
    const layers = await etn.layers.list(networkId);
    layerTitles.clear();
    for (const l of layers) layerTitles.set(l.id, l.title);
  } catch {
    // Не критично — оставляем пустой кэш, ячейки покажут короткие id.
  }
}

/**
 * Возвращает человеко-читаемое имя слоя (если уже в кэше) либо короткий id.
 * Используется и в ячейке «Слой», и в диалоге снимка.
 */
export function layerDisplayName(id: string): string {
  return layerTitles.get(id) ?? shortId(id);
}

// ---------------------------------------------------------------------------
// Open entity from a row click
// ---------------------------------------------------------------------------

/** Opens the row's entity in the editor (or the link editor for links) when
 *  it still exists; otherwise shows a read-only dialog with the snapshot. */
async function openEntity(row: ActivityRow): Promise<void> {
  const networkId = requireNetworkId();
  // Не переключаем активный слой: событие может относиться к другому слою,
  // а пользователь ожидает продолжить работу в текущем (фон таблицы
  // событий не должен слетать на белый/чёрный). Конкретный слой события
  // передаётся через `at_layer_id` в GET-запросе — сущность открывается
  // в нужном слое без смены сессии (задача 59119797).
  const atLayer = row.layer_id ?? undefined;
  try {
    switch (row.entity_type) {
      case 'thought': {
        const thought = await etn.thoughts.get(networkId, row.entity_id, atLayer);
        await setThoughtEditorTarget(thought);
        return;
      }
      case 'link': {
        const link = await etn.links.get(networkId, row.entity_id, atLayer);
        store.update({
          editorTarget: { kind: 'link', id: link.id, link },
          selectedLinkId: link.id,
        });
        return;
      }
      // Комментарий/вложение: открываем владельца (мысль или связь) — это
      // то, что просил пользователь («событие по комментарию → мысль/связь,
      // к которой он привязан»).
      case 'comment': {
        const comment = await etn.comments.get(networkId, row.entity_id);
        await openCommentOrAttachmentOwner(comment.targets[0], atLayer);
        return;
      }
      case 'attachment': {
        const attachment = await etn.attachments.get(networkId, row.entity_id);
        await openCommentOrAttachmentOwner(
          {
            owner_type: attachment.owner_type,
            owner_id: attachment.owner_id,
          },
          atLayer,
        );
        return;
      }
      case 'thought_type': {
        // Сначала пробуем кэш — избегаем лишнего round-trip.
        const cached = store.state.thoughtTypes.find((t) => t.id === row.entity_id);
        const type = cached ?? (await etn.types.getThoughtType(networkId, row.entity_id));
        void showThoughtTypeEditor(type, () => undefined);
        return;
      }
      case 'link_type': {
        // Редактор типа связи упразднён (требование 09f692ff, задача
        // 09201bd4): единственная точка редактирования типа связи —
        // свойство-связь через единый диалог. Ищем связанное свойство по
        // `link_type_id` в реестре; если его нет — сообщаем пользователю
        // (тип связи без свойства бесполезен в 0.8.1).
        try {
          const rows = await etn.propertyRegistry.list(networkId);
          const prop = rows.find((r) => r.value_type === 'link' && r.config?.link_type_id === row.entity_id);
          if (prop === undefined) {
            notice(t('activity.forThisTypeLinkMoreNo'));
            return;
          }
          openPropertyManagerEditor(prop, () => undefined);
        } catch (err) {
          errorDialog(t('activity.openPropertyLink'), err);
        }
        return;
      }
      // Слой: диалог свойств слоя (название/комментарий/цвета). Работает
      // по id слоя — даже если он удалён/скрыт, диалог сам покажет снимок
      // через свой fallback (замечание пользователя: «ожидаю диалог свойств»).
      case 'layer': {
        openLayerPropsDialog(networkId, row.entity_id);
        return;
      }
      case 'property':
        // Для свойств клиентского редактора нет — оставляем снимок.
        showSnapshotDialog(row);
        return;
      default:
        showSnapshotDialog(row);
    }
  } catch {
    // The entity is gone (or otherwise unreadable) — fall back to the snapshot.
    showSnapshotDialog(row);
  }
}

/**
 * Открывает владельца комментария/вложения (мысль, связь или публикация) в
 * редакторе. Если у комментария нет ни одного target (например, он был удалён
 * вместе с владельцем), показывается снимок из activity_log.
 * `atLayer` пробрасывается в GET — иначе для события из чужого слоя
 * запрос провалится (задача 59119797).
 *
 * Публикация (0.11.1, задача f37b468d: обложка/вложения публикации) пока не
 * имеет клиентского редактора — экран публикаций реализуется отдельной задачей.
 * Пока редактора нет, владелец-публикация возвращает ошибку, и вызывающий
 * показывает снимок из журнала (как для недоступной сущности).
 */
async function openCommentOrAttachmentOwner(
  target: { owner_type: AttachmentOwnerType; owner_id: string } | undefined,
  atLayer?: string,
): Promise<void> {
  if (target === undefined) return; // вызывающий обработает снимок
  const networkId = requireNetworkId();
  if (target.owner_type === 'thought') {
    const thought = await etn.thoughts.get(networkId, target.owner_id, atLayer);
    await setThoughtEditorTarget(thought);
    return;
  }
  if (target.owner_type === 'publication') {
    // Редактор публикации появится вместе с экраном «Публикации» (задача
    // a3cfc018) — до тех пор показываем снимок из журнала.
    throw new Error('редактор публикации недоступен'); // i18n: technical — ошибка программиста, не пользовательская строка
  }
  const link = await etn.links.get(networkId, target.owner_id, atLayer);
  store.update({
    editorTarget: { kind: 'link', id: link.id, link },
    selectedLinkId: link.id,
  });
}

/** Read-only dialog for an entity that no longer exists or lacks a client
 *  editor. Shows the snapshot title + the action context. */
function showSnapshotDialog(row: ActivityRow): void {
  const body = div('form-stack');
  body.append(el('p', 'muted', t('activity.suschnostDeletedUnavailableSnapshotLog')));
  // Снимок — двухколоночная таблица «поле → значение»; собирается тем же
  // фасадом (ручной `<table>` в модуле запрещён сторожем guard-ui-tables).
  const meta: Array<{ name: string; value: string }> = [
    { name: t('attachments.label.type'), value: entityTypeLabel(row.entity_type) },
    { name: t('activity.name.action'), value: actionLabel(row.action) },
    {
      name: t('activity.name.title'),
      value:
        row.entity_title === ''
          ? '—'
          : resolveEntityTitle(row.entity_type, row.entity_title),
    },
    { name: t('filter.author.avtor'), value: row.user_name ?? row.user_id },
    { name: t('activity.name.kogda'), value: formatDateTime(row.occurred_at_ms) },
    { name: t('activity.name.layer'), value: row.layer_id === null ? '—' : layerDisplayName(row.layer_id) },
    { name: t('activity.name.idSuschnosti'), value: row.entity_id },
  ];
  const table = createTable<{ name: string; value: string }>({
    columns: [
      {
        key: 'name',
        header: '',
        width: '140px',
        text: (entry) => entry.name,
        render: (entry) => span(entry.name),
      },
      {
        key: 'value',
        header: '',
        text: (entry) => entry.value,
        render: (entry) => span(entry.value),
      },
    ],
    rows: meta,
    rowKey: (entry) => entry.name,
    copy: false,
  });
  // Небольшая фиксированная высота — сетке нужен ограниченный контейнер.
  table.element.style.height = '260px';
  body.append(table.element);
  showDialog({
    title: t('activity.title.snapshotEvents'),
    body,
    size: 'm',
    buttons: [{ label: t('actions.close'), primary: true }],
  });
}

// ---------------------------------------------------------------------------
// Maintenance commands — «Свернуть до даты…» / «Обрезать до даты…»
// ---------------------------------------------------------------------------

/**
 * «Свернуть до даты…» из палитры команд на панели «События»: тот же путь, что
 * у кнопки тулбара (задача `d08bb4b0`).
 */
export function rollupActivityJournal(): void {
  void rollupDialog();
}

/**
 * «Обрезать до даты…» из палитры команд: диалог подтверждения — прежний
 * (деструктивное действие без подтверждения не выполняется).
 */
export function truncateActivityJournal(): void {
  void truncateDialog();
}

/** Shows a date picker dialog and, after confirmation, sends the destructive
 *  request. Toasts the resulting `{ removed, kept }` counts. */
async function rollupDialog(): Promise<void> {
  await runMaintenance({
    title: t('activity.title.collapseLogDates'),
    buttonLabel: t('listActions.collapse'),
    danger: false,
    verb: t('listActions.collapse'),
    success(removed: number, kept: number | undefined): string {
      return kept === undefined
        ? t('activity.deletedRecords', removed)
        : t('activity.deletedOstavleno', [removed, kept]);
    },
    run: (untilMs) => etn.activity.rollup(requireNetworkId(), untilMs),
  });
}

async function truncateDialog(): Promise<void> {
  await runMaintenance({
    title: t('activity.title.obrezatLogDates'),
    buttonLabel: t('activity.buttonLabel.obrezat'),
    danger: true,
    verb: t('activity.buttonLabel.obrezat'),
    success(removed: number): string {
      return t('activity.deletedRecords', removed);
    },
    run: (untilMs) => etn.activity.truncate(requireNetworkId(), untilMs),
  });
}

interface MaintenanceOpts {
  title: string;
  buttonLabel: string;
  danger: boolean;
  verb: string;
  success: (removed: number, kept: number | undefined) => string;
  run: (untilMs: number) => Promise<{ removed: number; kept?: number }>;
}

async function runMaintenance(opts: MaintenanceOpts): Promise<void> {
  const input = fieldInput({ extraClass: 'activity-date' }) as HTMLInputElement;
  input.type = 'date';
  setTooltip(input, t('activity.allRecordsLogDatesWillZatronuty'));
  const dateField = fieldRow({ label: t('activity.label.dateVklyuchitelno'), control: input });
  const body = div('form-stack');
  body.append(
    dateField,
    el('p', 'muted activity-maintenance-hint', t('activity.operationNeobratimaRecordsWillDeletedWithout')),
  );
  const ok = await new Promise<number | null>((resolve) => {
    showDialog({
      title: opts.title,
      body,
      size: 's',
      buttons: [
        { label: t('actions.cancel'), onClick: () => resolve(null) },
        {
          label: opts.buttonLabel,
          primary: !opts.danger,
          danger: opts.danger,
          onClick: () => {
            const value = input.value;
            if (value === '') return resolve(null);
            const ms = dateToMs(value, true);
            if (ms === null) return resolve(null);
            resolve(ms);
          },
        },
      ],
    });
  });
  if (ok === null) return;
  const confirmed = await confirmDialog(
    opts.title,
    t('activity.allRecordsLogAktivnostiVybrannoyDates', opts.verb),
    opts.danger,
  );
  if (!confirmed) return;
  try {
    const result = await opts.run(ok);
    notice(opts.success(result.removed, result.kept), 'info');
    await applyQuery();
  } catch (err) {
    errorDialog(opts.title, err);
  }
}

// Re-export so the test suite (and any future consumer) can name the filter
// shape without reaching into the state module.
export type { ActivityFilterState };
