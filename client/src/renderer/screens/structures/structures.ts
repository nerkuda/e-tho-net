/**
 * «Структуры мыслей» view (L15, 08-ui-spec.md §15): filter panel on the left,
 * the results tree on the right.
 *
 *  - The tree flattens the filter results plus the user's expansions (parents
 *    up / children down) via the pure helpers in `layout.ts`;
 *  - each expansion fetches one hierarchy level with `exclude_ids` = every
 *    thought already shown in the same root branch (per-branch dedup, §15.5);
 *  - a cloud click opens the thought in the editor WITHOUT switching the canvas
 *    focus and lights its halo; a connector click opens the link and drops
 *    the halo (§15.6–15.7);
 *  - Ctrl+click on clouds/ellipses feeds the shared selection (§15.8);
 *  - an opened thought lands in the unified visit history (0.5.5) shared by
 *    every screen.
 */

import {
  STRUCTURES_PAGE_SIZE,
  UI_STATE_KEY,
  type FocusEdge,
  type HierarchyResponse,
  type StructureFilter,
  type ThoughtRef,
} from '@etn/shared';

import { applyCanvasScaleVars } from '../../canvas/canvas.js';
// Облачка дерева собирает общая фабрика (профиль `tree`): значок, цвета,
// начертание, бледность и метка корзины; эллипсы и индикаторы дерево
// добавляет само (домен структур — те же, что на холсте).
import { createThoughtCloud } from '../../lib/thought-cloud.js';
import {
  releaseCloudIndicatorInterest,
  setCloudIndicatorInterest,
} from '../../lib/cloud-indicators.js';
import { showLinkContextMenu, showOutOfCanvasThoughtMenu } from '../../canvas/context-menu.js';
import { edgeGeometry } from '../../canvas/links.js';
import { setThoughtEditorTarget } from '../../editor/editor.js';
import { currentThoughtId } from '../../history.js';
import { ELLIPSE_INSIDE } from '../../lib/pure.js';
import { resolveLinkTypeVisual } from '../../lib/type-tree.js';
import { addNeighborsOf, toggleSelection } from '../../selection/selection.js';
import { setScreenThoughtSource, setScreenThoughtTitle } from '../../lib/screen-thought-source.js';
import { focusThoughtOnMap } from '../active-view.js';
import { div, el, setTooltip, span } from '../../lib/dom.js';
import { etn } from '../../lib/etn.js';
import {
  markAttachmentsPreview,
  markChronoPreview,
  markCommentPreview,
} from '../../lib/hover-preview.js';
import { showMenuAt, type MenuItem } from '../../lib/menu.js';
import { notice } from '../../lib/notice.js';
import { badge, setBadgeText } from '../../lib/ui/badge.js';
import { iconButton } from '../../lib/ui/button.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { reconcileKeyed } from '../../lib/ui/keyed-list.js';
import { setZoomIndicator, zoomIndicator } from '../../lib/ui/zoom-indicator.js';
import { createRealtimeBatch } from '../../lib/realtime-batch.js';
import { matchesKeyPrefix, queryKeys } from '../../lib/live/query-keys.js';
import {
  invalidateQueries,
  onQueryInvalidated,
  registerQuery,
  setQueryData,
} from '../../lib/live/query-registry.js';
import { preserveScroll } from '../../lib/ui/scroll-anchor.js';
import { splitterElement } from '../../lib/ui/splitter.js';
import { declarePanel, registerFilterPanelsControl } from '../../lib/ui/panel-nav.js';
import { deepEqual } from '../../lib/ui/state.js';
import { errText } from '../../lib/dom.js';
import { getRtStatus, store } from '../../state.js';
import {
  branchThoughtIds,
  flattenStructuresTree,
  subtreeExpansionKeys,
  type ExpansionMap,
  type HierarchyDir,
  type MoreMarker,
  type TreeRow,
} from './layout.js';
import {
  getStructuresCaretThought,
  initStructuresKbdNav,
  jumpStructuresToLastRow,
  resetStructuresCursor,
  setStructuresCaretThought,
  syncStructuresCursor,
} from './kbd-nav.js';
import { patchCloudVisualStates, ST_CLOUD_CLASS, type CloudVisualState } from './visual-states.js';
import { openFilterCommandsMenu } from './commands.js';
import { StructuresPager } from './pagination.js';
import {
  buildQueryFilter,
  FILTER_W_MAX,
  FILTER_W_MIN,
  filterIssuesFromQueryError,
  filterIssuesFromQueryResult,
  getFilterState,
  mountFilterPanel,
  parseFilterState,
  preloadFilterRegistry,
  resetFilterState,
  setFilterServerIssues,
  setFilterState,
  treeHasConditions,
  unmountFilterPanel,
  type FilterState,
} from './filter-panel.js';
import {
  isCurrentScreenPair,
  readTabScreenState,
  tabBelongsToNetwork,
  type ScreenPair,
} from '../tabs/tab-state.js';
import { mountFilterPanelFrame, type FilterPanelFrameHandle } from '../../lib/filter-panel-frame.js';
import { t } from '../../lib/i18n.js';

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let host: HTMLElement | null = null;
/** Рукоятка общего каркаса панели отбора (скрытость/положение/размер). */
let structuresFrame: FilterPanelFrameHandle | null = null;
let resultsHost: HTMLElement | null = null;
/** Элементы приклеенной строки итогов над деревом (задача 62ad518e). */
let summaryCounter: HTMLElement | null = null;
let summaryDown: HTMLButtonElement | null = null;
let summaryZoom: HTMLElement | null = null;
/** Последнее значение масштаба, показанное в строке итогов. */
let lastZoomShown: number | null = null;

/** Filter-result roots in sort order (the visible page, grows with «Показать ещё»). */
let resultIds: string[] = [];
/** Unrestricted match count of the current filter. */
let total = 0;
/**
 * Листание списка результатов (требование 3f2fdc41): продолжение читается по
 * `next_cursor` предыдущего ответа, `offset` не растёт; смена
 * фильтра/сортировки сбрасывает пейджер на первую страницу без курсора.
 */
const resultPager = new StructuresPager();

/** Known thought metadata: roots + every expanded neighbour. */
const refs = new Map<string, ThoughtRef>();
/**
 * Accumulated neighbor pages per expanded node direction, `${nodeKey}|${dir}`
 * (§15.5 per-node pagination): `neighbors` grows with every «Показать ещё»,
 * `hasMore` reflects the last fetched page's `has_more`.
 */
const hierarchy = new Map<string, { neighbors: ThoughtRef[]; hasMore: boolean }>();
/** Ellipse-fill flags accumulated from hierarchy responses. */
const directions = new Map<string, { has_incoming: boolean; has_outgoing: boolean }>();
/** Every active link among the visible thoughts, deduped by id (§15.6/§6.12). */
const edges = new Map<string, FocusEdge>();
/** Signature of the visible-id set the edges cache was fetched for. */
let edgesSignature = '';
/** Sequence of the latest edges read — an older response must not win. */
let edgesSeq = 0;
/** Which nodes have parents/children expanded. */
let expansion: ExpansionMap = new Map();

/** Composite cache key of the last init: `${networkId}:${tabId}` so the
 *  view re-initialises when EITHER the network or the active tab changes
 *  (per-tab filter snapshot, Q4). `null` until the first call. */
let networkIdSeen: string | null = null;
/** Loading guard so the tree does not flicker with stale data. */
let querySeq = 0;
/**
 * Отмена последнего запроса выборки (требование ebed4980, ADR b32aa57f):
 * быстрая смена фильтра гасит предыдущий запрос, а не оставляет его висеть
 * конкурентом за состояние. Серийный сторож `querySeq` остаётся — он ловит
 * уже доставленный, но устаревший ответ.
 */
let inflightQuery: AbortController | null = null;
/**
 * The last APPLIED filter (criteria + sort/order) — what the results tree
 * shows. The bulk «Команды» menu (L22, §15.3) runs against this, not against
 * the panel draft: a command must touch exactly what the user applied.
 *
 * Сортировку несёт сам отбор (`filter.sort`/`filter.order` — плоская форма,
 * `filter.ast.sort` — дерево): второго источника порядка в экране нет, иначе
 * чип панели перебивался бы легаси-полем модели (ошибка 32fd6125).
 */
let appliedQuery: {
  filter: StructureFilter;
} | null = null;
/**
 * Применённый запрос несёт непустые критерии (волна 24, требование 7bc5c36d,
 * единая кнопка панели отборов): индикатор на скрытой панели зажигается только
 * по критериям, не по сортировке и не по дефолту видимости.
 */
let appliedHasCriteria = false;

/** Индикатор кнопки панели отборов: критерии применены, а панель скрыта. */
function syncStructuresFilterIndicator(): void {
  const frame = structuresFrame;
  if (frame === null) return;
  frame.setIndicator(appliedHasCriteria && frame.isHidden());
}

// ---------------------------------------------------------------------------
// Привязка снимка «Структур» к слою данных (G2 тех.проекта 269016e2)
// ---------------------------------------------------------------------------
//
// Снимок экрана живёт под ключом слоя `structures-page:@<filter>`. Роутер
// событий гасит ключ на чужие изменения, локальные мутации — через
// `scheduleStructuresRefresh` (тоже инвалидация). Решение «когда обновлять»
// принято СЛОЕМ; экран применяет один путь — отложенный полный перезапрос
// активной страницы (окно дебаунса 400 мс сохранено). Bеspoke-инкремент
// (`realtime-apply.ts`) снесён: классификация события вне слоя запрещена.

/** Ключ запроса-снимка по текущему отбору. */
function structuresFilterKey(): string {
  const state = getFilterState();
  // Отбор выражается деревом и ключами сортировки (плоских полей панель не
  // ведёт) — подпись считается по ним.
  const tree = JSON.stringify(state.tree ?? null);
  const sortKeys = JSON.stringify(state.sortKeys ?? []);
  return `${tree.length}:${tree}:${sortKeys}:${appliedQuery === null ? 'draft' : 'applied'}`;
}

let structuresQueryKey: string | null = null;
let structuresInvalidationUnsub: (() => void) | null = null;
let snapshotSeq = 0;

/** Зарегистрировать ключ снимка в реестре (инвалидации его видят). */
function retargetStructuresQuery(): void {
  const key = queryKeys.structuresPage(structuresFilterKey());
  if (key === structuresQueryKey) return;
  structuresQueryKey = key;
  registerQuery(key, null);
}

/** Подписать экран на инвалидации `structures-page` (один раз). */
function bindStructuresQuery(): void {
  retargetStructuresQuery();
  if (structuresInvalidationUnsub !== null) return;
  structuresInvalidationUnsub = onQueryInvalidated((prefix) => {
    if (!matchesKeyPrefix(prefix, 'structures-page')) return;
    // Скрытый вид не гоняет сетевые перезагрузки вхолостую (ошибка 8e702d8c):
    // помечаем снимок грязным, перезагрузка — при показе вида.
    if (store.state.activeView === 'structures') realtimeBatch.markFull();
    else fullRefreshPending = true;
  });
}

/** Опубликовать снимок страницы в кэш слоя (диагностика/наблюдатели). */
function publishStructuresSnapshot(): void {
  if (structuresQueryKey === null) return;
  retargetStructuresQuery();
  setQueryData(structuresQueryKey, {
    seq: ++snapshotSeq,
    resultIds: [...resultIds],
    total,
    applied: appliedQuery,
  });
}

// ---------------------------------------------------------------------------
// View switching (L4 active_view)
// ---------------------------------------------------------------------------

/** Loads the persisted filter state and runs the first query (idempotent).
 *  Called by the shared view switcher (../active-view.js, L20). */
export async function ensureStructuresInitialised(): Promise<void> {
  const networkId = store.state.networkId;
  const tabId = store.state.activeTabId;
  if (networkId === null || host === null) return;
  // Q-bugfix: cache key includes the active tab so switching tabs (same
  // network, different snapshot) re-reads `tab.structures_state` instead of
  // serving the previous tab's filter.
  const key = `${networkId}:${tabId ?? ''}`;
  if (networkIdSeen === key) return;
  networkIdSeen = key;
  // Пара принадлежит этому запуску: любой await ниже может пережить смену
  // сети/вкладки (окно openNetwork), и тогда его результат — устаревший.
  const pair: ScreenPair = { networkId, tabId };

  // Новый снимок грузится целиком — отложенный полный путь больше не нужен.
  fullRefreshPending = false;

  // Reset per-network state (a previous network may still be loaded).
  resultIds = [];
  total = 0;
  refs.clear();
  hierarchy.clear();
  directions.clear();
  edges.clear();
  edgesSignature = '';
  expansion = new Map();
  appliedQuery = null;
  appliedHasCriteria = false;
  syncStructuresFilterIndicator();
  resultPager.reset();
  resetStructuresCursor();
  // Снимок прежней сети/вкладки отбора больше не касается: ожидание переразбора
  // снимается вместе с остальным состоянием. САМА панель — модульный синглтон
  // и переживает перемонтирование, поэтому её отбор сбрасывается ДО чтения
  // нового снимка: иначе отбор прежней сети ушёл бы запросом в новую
  // (ошибка 58c55bb9).
  pendingFilterSnapshot = null;
  resetFilterState();

  // Q4: prefer per-tab persisted filter, fall back to legacy ui_state when
  // the active tab has no entry (migration / fresh tab).
  try {
    // Снимок вкладки ЧУЖОЙ сети не применяется: сеть вкладки — часть адреса
    // снимка (ошибка 58c55bb9). Ошибка «Тип … удалён из сети» прилетала ровно
    // из окна, где сеть уже новая, а активна ещё старая вкладка.
    let raw = readTabScreenState(networkId, tabId, 'structures_state');
    if (raw === null) {
      raw = await etn.ui.getState(networkId, UI_STATE_KEY.STRUCTURES_STATE);
      // Пока читали L4, пару могли переключить — экран инициализирует уже
      // другой запуск, этот результат применять нельзя.
      if (!isCurrentScreenPair(pair)) return;
    }
    if (raw !== null && raw !== '') {
      // Реестр свойств сети нужен конвертеру определения: прежний плоский
      // снимок несёт условия по свойствам, и без реестра они бы выпали.
      await loadFilterSnapshot(raw, pair);
      if (!isCurrentScreenPair(pair)) return;
    }
    // Миграционное значение прежней ширины панели (`structures_state`) —
    // каркас читает его геттером, поэтому переприменяем состояние после
    // восстановления снимка (если в `ui_state` своего размера ещё нет).
    structuresFrame?.apply();
  } catch {
    // Fall back to the empty filter (HOME).
  }
  if (!isCurrentScreenPair(pair)) return;
  await applyQuery(true);
}

// ---------------------------------------------------------------------------
// Разбор снимка отбора с реестром свойств (ошибка cdeb62f1)
// ---------------------------------------------------------------------------
//
// Вторая (после `preloadFilterRegistry`) точка класса «чтение реестра без учёта
// отказа»: конвертер определения выбрасывает условия по свойствам, которых нет
// в реестре (`buildConditionsWire`), а перечитывание реестра само по себе уже
// разобранное дерево не пересобирает. Поэтому отказ чтения при разборе снимка
// оставляет снимок в ожидании, а штатный тик store (в т.ч. переход в
// `connected` после обрыва связи) повторяет чтение и ПЕРЕРАЗБИРАЕТ снимок.

/**
 * Снимок отбора, не разобранный из-за отказа чтения реестра свойств. Пара
 * «сеть + вкладка» — часть снимка: отложенный путь обязан применяться только
 * там, где снимок снят (ошибка 58c55bb9), иначе отбор покинутой сети уходит
 * запросом в текущую.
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

/** Подпись состояния панели для решения «снимок ещё не перетёрт пользователем». */
function filterStateSignature(): string {
  return signatureOfFilterState(getFilterState());
}

/** Подпись критериев панели (дерево + ключи сортировки) — без учёта прочего. */
function signatureOfFilterState(state: Pick<FilterState, 'tree' | 'sortKeys'>): string {
  return `${JSON.stringify(state.tree ?? null)}|${JSON.stringify(state.sortKeys ?? [])}`;
}

/**
 * Разобрать снимок отбора с реестром свойств. Отказ чтения реестра — состояние
 * собирается из того, что есть (видимый набор не теряется целиком), а снимок
 * остаётся в ожидании переразбора на следующем тике store.
 */
async function loadFilterSnapshot(raw: string, pair: ScreenPair): Promise<void> {
  pendingFilterSnapshot = null;
  const ok = await preloadFilterRegistry();
  // Пара сменилась, пока читали реестр: снимок принадлежит прежней сети/вкладке
  // и в текущую применяться не должен (ошибка 58c55bb9).
  if (!isCurrentScreenPair(pair)) return;
  setFilterState(parseFilterState(raw));
  if (ok) return;
  pendingFilterSnapshot = { raw, pair, signature: filterStateSignature() };
}

/**
 * Повтор разбора отложенного снимка отбора: снова читает реестр свойств и при
 * успехе ПЕРЕРАЗБИРАЕТ снимок — дерево условий получает свойства, применение
 * отбора перезапрашивает снимок страницы. Отказ оставляет ожидание до
 * следующего тика store (подпись каталога панели при отказе тоже сброшена).
 *
 * Снимок помнит пару «сеть + вкладка» (ошибка 58c55bb9): уход из пары снимает
 * ожидание, даже если повтор уже в полёте — иначе отбор покинутой сети
 * применился бы к текущей.
 */
async function retryPendingFilterSnapshot(): Promise<void> {
  const pending = pendingFilterSnapshot;
  if (pending === null || filterSnapshotRetryInFlight) return;
  // Экран уже в другой паре — ожидание недействительно; инициализация новой
  // пары сбросит и остальное состояние.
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
    // Пара сменилась, ПОКА шло чтение реестра (сеть/вкладка): применять снимок
    // прежней пары к текущей нельзя (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pending.pair)) {
      pendingFilterSnapshot = null;
      return;
    }
    // Пользователь правил отбор, ПОКА шло чтение реестра: его правка приоритетна
    // (ошибка f76a3ef9). Подпись сверена и на входе, но между ней и чтением
    // прошёл IPC-запрос: без повторной сверки снимок перетёр бы правку.
    if (pending.signature !== filterStateSignature()) {
      pendingFilterSnapshot = null;
      return;
    }
    pendingFilterSnapshot = null;
    const next = parseFilterState(pending.raw);
    // Переразбор без изменений (снимок новой модели реестра не требует) —
    // лишний сетевой перезапрос страницы не гоним.
    if (signatureOfFilterState(next) === filterStateSignature()) return;
    setFilterState(next);
    await applyQuery(true);
  } finally {
    filterSnapshotRetryInFlight = false;
  }
}

/** Persists the current filter state to the L4 `structures_state` key.
 *  Запись адресуется паре «сеть + вкладка»: снимок экрана текущей сети не
 *  должен лечь в строку вкладки чужой сети (окно гонки, ошибка 58c55bb9). */
function persistFilterState(): void {
  const tabId = store.state.activeTabId;
  const networkId = store.state.networkId;
  if (tabId === null || networkId === null) return;
  if (!tabBelongsToNetwork(networkId, tabId)) return;
  void etn.tabs
    .updateState(tabId, { structures_state: JSON.stringify(getFilterState()) })
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/**
 * Отбор панели в wire-форме запроса: критерии — дерево AST единого редактора
 * (`buildQueryFilter`), пустое дерево — плоский пустой отбор (HOME + сироты,
 * §15.3). Прежние плоские критерии панели и фасадные `parent_ids`/`link_filter`
 * из запроса ушли: их выражают строки-условия (задача 213bd2d2, ADR fc23f9c1).
 */
function buildFilter(): StructureFilter {
  return buildQueryFilter(getFilterState());
}

/** Runs the filter query; `reset` starts a fresh page, otherwise appends.
 *  `keepScroll` сохраняет позицию прокрутки при пересборке (realtime-перезапрос,
 *  дозагрузка); новый отбор и первый вход показывают список с начала. */
async function applyQuery(reset: boolean, keepScroll = false): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  // Ответ адресуется паре на старте: после смены сети/вкладки запись кэшей
  // экрана перетёрла бы состояние новой пары (ошибка 58c55bb9). Запрос уже
  // ушёл в СВОЮ сеть, поэтому 422 не даёт, но строки чужой сети до перезапроса
  // показывались бы как результат текущей.
  const pair: ScreenPair = { networkId, tabId: store.state.activeTabId };
  const seq = ++querySeq;
  // Быстрая смена фильтра: гасим предыдущий запрос (требование ebed4980) —
  // его fetch в main прерывается, ответа нет вовсе.
  inflightQuery?.abort();
  const controller = new AbortController();
  inflightQuery = controller;
  // A fresh application re-anchors the bulk commands to the new result (L22)
  // and drops the keyset cursor — next page starts from scratch.
  const filter = buildFilter();
  if (reset) {
    appliedQuery = { filter };
    appliedHasCriteria = treeHasConditions(getFilterState().tree ?? null);
    syncStructuresFilterIndicator();
    resultPager.reset();
  }
  const page = resultPager.address(reset);
  // Порядок — ОДИН источник (конвенция задачи cb78315b): его несёт сам отбор —
  // плоская пара `sort`/`order` из чипов панели либо `ast.sort` у дерева.
  // Плоские поля модели рядом с `ast` не передаются (сервер отвергает два
  // источника) и не подменяют чипы (ошибка 32fd6125).
  try {
    const result = await etn.structures.query(
      networkId,
      {
        ...filter,
        limit: STRUCTURES_PAGE_SIZE,
        offset: page.offset,
        ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
      },
      { signal: controller.signal },
    );
    if (seq !== querySeq) return; // a newer query won the race
    // Пара сменилась, а новая инициализация ещё ждёт чтений: ответ прежней пары
    // в кэши экрана не пишем (ошибка 58c55bb9).
    if (!isCurrentScreenPair(pair)) return;
    // Серверная диагностика отбора (неразрешимые токены — требование b7fdab20):
    // строки редактора подсвечиваются, красное запрещает применение (44d61c8a).
    setFilterServerIssues(filterIssuesFromQueryResult(result));
    // Continuation rides the cursor of THIS page (requirement 3f2fdc41).
    resultPager.accept(result.next_cursor);
    if (reset) {
      resultIds = result.items.map((r) => r.id);
      expansion = new Map();
      hierarchy.clear();
      // Stale expansion data must not leak into the fresh tree.
      directions.clear();
      edges.clear();
      edgesSignature = '';
    } else {
      const known = new Set(resultIds);
      resultIds = [...resultIds, ...result.items.map((r) => r.id).filter((id) => !known.has(id))];
    }
    total = result.total;
    for (const ref of result.items) refs.set(ref.id, ref);
    // The page carries its own direction flags — the root ellipses are filled
    // right after the query, without waiting for the first expansion (§15.4).
    for (const [id, flags] of Object.entries(result.directions)) directions.set(id, flags);
    renderTree(keepScroll);
    publishStructuresSnapshot();
  } catch (err) {
    // Отменённый запрос — не ошибка: его сменил более новый (требование
    // ebed4980). Ничего не показываем.
    if (controller.signal.aborted) return;
    // Ошибка запроса прежней пары не относится к текущей сети/вкладке
    // (ошибка 58c55bb9): её диагностика и уведомление перетёрли бы состояние
    // новой пары.
    if (!isCurrentScreenPair(pair)) return;
    // Красная диагностика ядра (`details.diagnostics`) — в строки редактора.
    setFilterServerIssues(filterIssuesFromQueryError(err));
    notice(t('structures.errorView', errText(err)), 'error');
  } finally {
    if (inflightQuery === controller) inflightQuery = null;
  }
}

// ---------------------------------------------------------------------------
// Expansion (§15.5)
// ---------------------------------------------------------------------------

/** Направления связей мысли (наполненность эллипсов дерева). */
interface StructureDirections {
  has_incoming: boolean;
  has_outgoing: boolean;
}

/**
 * Подпись строки дерева для keyed-сверки: то, что видно в строке и НЕ входит в
 * сам `TreeRow` (метаданные мысли, наполненность эллипсов, раскрытость узла).
 * Совпала — строку не трогаем (identity, прокрутка, hover); изменилась —
 * сверка зовёт `update` одной строки.
 *
 * (Перенесена из `realtime-apply.ts`: инкрементальный realtime-путь снесён в
 * G2 65286909, а подпись строки остаётся нужна `reconcileKeyed`.)
 */
function rowRenderSignature(
  ref: ThoughtRef | undefined,
  dir: StructureDirections | undefined,
  expansion: Partial<Record<'parents' | 'children', boolean>> | undefined,
): string {
  const r =
    ref === undefined
      ? '∅'
      : [
          ref.title,
          ref.active ? 1 : 0,
          ref.type_id ?? '',
          ref.icon ?? '',
          ref.icon_kind,
          ref.icon_attachment_id ?? '',
          ref.marked_for_deletion ? 1 : 0,
          ref.fg_color ?? '',
          ref.bg_color ?? '',
          ref.font_bold === null ? '' : ref.font_bold ? 1 : 0,
          ref.font_italic === null ? '' : ref.font_italic ? 1 : 0,
          ref.font_underline === null ? '' : ref.font_underline ? 1 : 0,
          ref.font_strike === null ? '' : ref.font_strike ? 1 : 0,
        ].join('\u0001');
  const d = dir === undefined ? '' : `${dir.has_incoming ? 1 : 0}${dir.has_outgoing ? 1 : 0}`;
  const e =
    expansion === undefined
      ? ''
      : `${expansion.parents === true ? 1 : 0}${expansion.children === true ? 1 : 0}`;
  return `${r}\u0002${d}\u0002${e}`;
}

/** Current flattened rows + per-node «Показать ещё» markers (§15.5). */
function currentTree(): { rows: TreeRow[]; moreMarkers: MoreMarker[] } {
  const tree = flattenStructuresTree(resultIds, expansion, neighborsOf);
  // Подпись видимого содержимого строки: keyed-сверка зовёт `update` только
  // тогда, когда метаданные мысли/эллипсы/раскрытость реально изменились —
  // так чужая правка (realtime) обновляет ОДНУ строку, не трогая соседние.
  for (const row of tree.rows) {
    row.rev = rowRenderSignature(refs.get(row.thoughtId), directions.get(row.thoughtId), expansion.get(row.key));
  }
  return tree;
}

/** Current flattened rows (render + exclude computation share this). */
function currentRows(): TreeRow[] {
  return currentTree().rows;
}

/** Neighbour ids of an expanded node direction, from the hierarchy cache. */
function neighborsOf(nodeKey: string, _thoughtId: string, dir: HierarchyDir): string[] {
  return hierarchy.get(`${nodeKey}|${dir}`)?.neighbors.map((n) => n.id) ?? [];
}

/**
 * Один запрос уровня дерева (раскрытие узла, «Показать ещё», перезапрос после
 * realtime). ЕДИНСТВЕННАЯ точка, откуда уходит `etn.structures.hierarchy(...)`:
 * здесь к запросу добавляется фильтр обхода по связям — ровно применённый к
 * текущему отбору (`appliedQuery.filter.link_filter`, тот же, что у спуска от
 * «Родительских мыслей»). Без этого раскрытая ветвь показывала соседей по
 * нетипизированным связям, которых отбор не включал (ошибка db504c1a).
 */
function fetchHierarchy(
  networkId: string,
  thoughtId: string,
  dir: HierarchyDir,
  opts: { excludeIds?: string[]; offset?: number } = {},
): Promise<HierarchyResponse> {
  return etn.structures.hierarchy(networkId, thoughtId, {
    dir,
    showInactive: store.state.showInactive,
    excludeIds: opts.excludeIds,
    offset: opts.offset,
    linkFilter: appliedQuery?.filter.link_filter,
  });
}

/** Expands or folds one node direction (ellipse click). */
async function toggleExpand(row: TreeRow, dir: HierarchyDir): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const flags = expansion.get(row.key) ?? {};
  if (flags[dir] === true) {
    // Fold: drop the CLICKED direction of this node plus everything nested
    // under that direction only (§15.5) — the other direction (its zone and
    // its subtree) stays untouched.
    const dropped = subtreeExpansionKeys(row.key, expansion, dir);
    for (const key of dropped) {
      if (key === row.key) {
        const f = expansion.get(key);
        if (f !== undefined) {
          delete f[dir];
          if (Object.keys(f).length === 0) expansion.delete(key);
          else expansion.set(key, f);
        }
        hierarchy.delete(`${key}|${dir}`);
        continue;
      }
      // Nested under the folded direction: the whole branch disappears.
      expansion.delete(key);
      hierarchy.delete(`${key}|parents`);
      hierarchy.delete(`${key}|children`);
    }
    renderTree(true);
    return;
  }
  // Expand: fetch one level with the per-branch dedup ids (§15.5).
  const excludeIds = branchThoughtIds(currentRows(), row.rootId);
  try {
    const data = await fetchHierarchy(networkId, row.thoughtId, dir, { excludeIds });
    // Every neighbor is already shown in this branch (per-branch dedup) —
    // nothing to reveal, so nothing changes (no shift, no expansion flag).
    if (data.neighbors.length === 0) return;
    hierarchy.set(`${row.key}|${dir}`, { neighbors: data.neighbors, hasMore: data.has_more });
    for (const ref of data.neighbors) refs.set(ref.id, ref);
    for (const [id, flags] of Object.entries(data.directions)) directions.set(id, flags);
    expansion.set(row.key, { ...flags, [dir]: true });
    renderTree(true);
  } catch (err) {
    notice(t('structures.notSucceededRaskryt', errText(err)), 'error');
  }
}

/**
 * Fetches the next 100-neighbor page of an already-expanded node direction
 * and appends it to the accumulated cache (§15.5 per-node «Показать ещё»).
 */
async function loadMoreNeighbors(nodeKey: string, thoughtId: string, rootId: string, dir: HierarchyDir): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const cacheKey = `${nodeKey}|${dir}`;
  const cached = hierarchy.get(cacheKey);
  const offset = cached?.neighbors.length ?? 0;
  const excludeIds = branchThoughtIds(currentRows(), rootId);
  try {
    const data = await fetchHierarchy(networkId, thoughtId, dir, { excludeIds, offset });
    hierarchy.set(cacheKey, {
      neighbors: [...(cached?.neighbors ?? []), ...data.neighbors],
      hasMore: data.has_more,
    });
    for (const ref of data.neighbors) refs.set(ref.id, ref);
    for (const [id, flags] of Object.entries(data.directions)) directions.set(id, flags);
    renderTree(true);
  } catch (err) {
    notice(t('structures.notSucceededLoadMore', errText(err)), 'error');
  }
}

// ---------------------------------------------------------------------------
// Opening thoughts/links (§15.4, §15.6)
// ---------------------------------------------------------------------------

/**
 * Opens a thought in the editor without switching the canvas focus (§15.7)
 * and records it in the unified visit history (0.5.5).
 */
export async function openStructuresThought(id: string): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  try {
    const thought = await etn.thoughts.get(networkId, id);
    await setThoughtEditorTarget(thought);
  } catch (err) {
    notice(t('deepLink.notSucceededOpenThought', errText(err)), 'error');
  }
}

/** Opens a link in the link editor as the sticky selection (§15.6). */
async function openStructureLink(linkId: string): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  try {
    const link = await etn.links.get(networkId, linkId);
    // Same store shape as the canvas line click: the editor opens the link and
    // the active-thought band fades out while the link is selected.
    store.update({
      editorTarget: { kind: 'link', id: link.id, link },
      selectedLinkId: link.id,
    });
  } catch (err) {
    notice(t('structures.notSucceededOpenLink', errText(err)), 'error');
  }
}

/** Link label read source → target (§15.6): the forward type name. */
function linkLabel(edge: FocusEdge): string {
  if (edge.type_id === null) return '—';
  const type = store.state.linkTypes.find((t) => t.id === edge.type_id);
  return type?.name_forward ?? '—';
}

/** Opens one link, or a picker menu when several links share the pair. */
function onConnectorClick(event: MouseEvent, links: FocusEdge[]): void {
  if (links.length === 1) {
    void openStructureLink(links[0]!.id);
    return;
  }
  const items: MenuItem[] = links.map((edge) => ({
    label: linkLabel(edge),
    onClick: () => void openStructureLink(edge.id),
  }));
  showMenuAt(event.clientX, event.clientY, items);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Mounts the view: filter panel (left) + results tree (right). Returns a
 *  teardown handle that releases the store subscription (ошибка 37b713de). */
/**
 * Текущая мысль экрана «Структуры» (Ctrl+C/V и адресат команд мысли): первым
 * делом общее выделение (Ctrl+клик — явный выбор), затем каретка дерева,
 * затем открытая в редакторе/последняя посещённая мысль. Каретка прежде
 * открытой — то же правило, что на карте (решение заказчика 2026-12-05,
 * ошибка 6267e254). Экспортируется ради юнит-теста без монтирования DOM.
 */
export function structuresThoughtSource(): string | null {
  const selection = store.state.selection;
  if (selection.length > 0 && selection[0] !== undefined) return selection[0];
  const caret = getStructuresCaretThought();
  if (caret !== null) return caret;
  return store.state.structuresActiveThoughtId ?? currentThoughtId();
}

/**
 * Имя мысли из кэша строк дерева «Структур» (ошибка 4c0204f6): подписи
 * диалогов команд мысли и «Событий» обязаны называть мысль её именем, а не
 * идентификатором. Кэш `refs` заполняется загрузкой результатов и раскрытием
 * соседей; экран регистрирует геттер рядом со своим источником мысли — команда
 * панели спрашивает его для ТЕКУЩЕГО вида. Неизвестная мысль — `null`.
 */
export function structuresThoughtTitle(id: string): string | null {
  return refs.get(id)?.title ?? null;
}

export function mountStructures(hostEl: HTMLElement): () => void {
  host = hostEl;
  host.replaceChildren();
  host.classList.add('hidden');

  const panel = div('st-filter');
  const splitter = splitterElement('st-splitter');
  // Обёртка результатов (задача 62ad518e): приклеенная строка итогов —
  // сиблинг прокручиваемого дерева, а не sticky поверх строк результата.
  const resultsArea = div('st-results-wrap');
  const resultsScroll = div('st-results');
  const summary = div('st-summary');
  const counter = badge(t('structures.pokazano', [resultIds.length, total]), {
    kind: 'quiet',
    extraClass: 'st-summary-count',
  });
  const down = iconButton({
    icon: svgIcon('arrow-down', 14),
    title: t('structures.toBottom'),
    role: 'ghost',
    size: 's',
    class: 'st-summary-down',
    disabled: true,
    onClick: () => {
      if (!jumpStructuresToLastRow()) return;
      // Фокус — на хост дерева (Tab-стоп и владелец курсора), чтобы стрелки и
      // Enter сразу работали; мысль не открывается.
      resultsScroll.focus({ preventScroll: true });
    },
  });
  const zoom = zoomIndicator(store.state.canvasZoom, 'st-summary-zoom');
  summary.append(counter, down, zoom);
  resultsArea.append(summary, resultsScroll);
  host.append(panel, splitter, resultsArea);
  resultsHost = resultsScroll;
  summaryCounter = counter;
  summaryDown = down;
  summaryZoom = zoom;
  lastZoomShown = store.state.canvasZoom;
  // Панель отборов — экранная панель (af1b8485 п. 6, задача 49c66a95): есть на
  // экранах, где смонтирован каркас. Скрытие каркасом (`fp-hidden`) убирает
  // панель с экрана целиком (display:none), оставляя плавающую кнопку
  // разворачивания, — поэтому скрытая панель из обхода выпадает: рамку F6 на
  // невидимом узле не рисуем. Вход в развёрнутую панель — общее правило
  // двухуровневой модели (первый фокусируемый элемент тела).
  const filtersPanel = declarePanel({
    id: 'screen.structures.filters',
    labelKey: 'panel.filters',
    root: panel,
    caretContainerId: null,
    isHidden: () => hostEl.classList.contains('fp-hidden'),
  });
  // Центральная область экрана — экранная панель (задача d0b7f292, элемент
  // af1b8485): строка итогов + прокручиваемое дерево (обёртка `resultsArea`,
  // задача 62ad518e). Панель отбора (`.st-filter`) объявляется отдельной
  // задачей 49c66a95 и здесь панелью не является. Цель входа — хост дерева
  // (`resultsScroll`): он же Tab-стоп и владелец клавиатурного курсора
  // (`kbd-nav.ts`), поэтому Enter/F6 возвращают пользователя в дерево, а не в
  // первую кнопку «Показать ещё» или «Вниз». На других экранах хост скрыт
  // классом `.hidden` — панель выпадает из обхода (требование dbd411e1).
  const screenPanel = declarePanel({
    id: 'screen.structures',
    labelKey: 'panel.structures',
    root: resultsArea,
    caretContainerId: null,
    firstFocusable: () => resultsScroll,
  });

  // Общий каркас панели отбора (задача 2ebe4206): скрываемость плавающей
  // кнопкой, положение по ширине полотна (слева/вверху), перетаскивание
  // границы; состояние — локально в `ui_state.structures_filter_panel`.
  structuresFrame = mountFilterPanelFrame({
    container: host,
    panel,
    splitter,
    stateKey: UI_STATE_KEY.STRUCTURES_FILTER_PANEL,
    minSize: FILTER_W_MIN,
    maxSize: FILTER_W_MAX,
    legacySize: () => getFilterState().panelWidth,
    onHiddenChange: () => {
      syncStructuresFilterIndicator();
    },
  });
  syncStructuresFilterIndicator();
  // Ctrl+Shift+O — прыжок в панель отборов (требование 0c1e12f6, задача
  // b2238b7c): каркас показывает скрытую панель, вход исполняет `jumpToPanel`.
  const releaseFiltersControl = registerFilterPanelsControl({
    isAvailable: () => store.state.activeView === 'structures',
    show: () => {
      structuresFrame?.setHidden(false);
      return true;
    },
    panelId: () => 'screen.structures.filters',
  });
  initStructuresKbdNav(resultsScroll, {
    openThought: (id) => void openStructuresThought(id),
    toggleExpand: toggleExpandFor,
  });

  // Источник мысли для Ctrl+C/V на ЭТОМ экране (ошибка 00275531): копируем
  // ВЫДЕЛЕННУЮ здесь мысль (общее выделение → открытая мысль → история визитов),
  // а не мысль в фокусе карты.
  setScreenThoughtSource('structures', structuresThoughtSource);
  // Имена загруженных строк — для подписей диалогов команд мысли (4c0204f6).
  setScreenThoughtTitle('structures', structuresThoughtTitle);

  resultsScroll.addEventListener('click', (event) => {
    // A click on the empty area drops the sticky link selection and returns
    // the editor to the focused thought (same as the canvas, §2.5).
    const target = event.target as HTMLElement;
    if (target.closest('.st-cloud, .st-link-line, .st-more, button') !== null) return;
    store.update({
      selectedLinkId: null,
      editorTarget: null,
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
    });
  });

  mountFilterPanel(panel, {
    onApply: () => {
      persistFilterState();
      void applyQuery(true);
    },
    onStatePersist: () => persistFilterState(),
    onCommands: (anchor) => {
      if (appliedQuery === null) return;
      openFilterCommandsMenu(anchor, {
        filter: appliedQuery.filter,
        refresh: () => scheduleStructuresRefresh(),
      });
    },
  });

  // Статус, на котором вид смонтирован: переход в `connected` — сигнал
  // повторить серверные чтения, оборванные на старте/в обрыве (76282fbc).
  let lastRtStatus = getRtStatus(store.state);
  // Вид, на котором набор индикаторов дерева объявлен: смена вида — событие
  // видимости (ошибка 1ae1f9b8), см. блок в подписчике ниже.
  let lastActiveView = store.state.activeView;
  const unsubscribe = store.subscribe(() => {
    if (host === null || !host.isConnected) return;
    // Индикатор масштаба строки итогов обновляется независимо от дерева и
    // вида (задача 62ad518e): масштаб меняют Ctrl+Alt+=/-/0 и смена сети, а
    // `renderTree` на скрытом виде может не пройти.
    if (summaryZoom !== null && store.state.canvasZoom !== lastZoomShown) {
      lastZoomShown = store.state.canvasZoom;
      setZoomIndicator(summaryZoom, lastZoomShown);
    }
    // Смена вида — событие видимости набора индикаторов (ошибка 1ae1f9b8).
    // Ушли с вида — скрытое дерево подписок не держит; вернулись — набор
    // объявляется заново по уже отрисованным строкам (кэш слоя применяется
    // к их облачкам синхронно). Блок стоит до ранних `return` ниже: иначе
    // показ вида с отложенным полным путём оставил бы дерево без подписок.
    if (store.state.activeView !== lastActiveView) {
      lastActiveView = store.state.activeView;
      syncStructuresIndicatorInterest(currentRows());
    }
    // Статус соединения — не срез данных/визуалки, поэтому `reactToStore` на
    // него не реагирует. Восстановление связи отслеживаем здесь: снимок рёбер и
    // реестр свойств читаются с сервера, и обрыв в момент чтения обязан
    // повториться сам (ошибка 76282fbc — класс «подпись до чтения без
    // rt-статуса»).
    const rtStatus = getRtStatus(store.state);
    const reconnected = rtStatus === 'connected' && rtStatus !== lastRtStatus;
    lastRtStatus = rtStatus;
    const networkId = store.state.networkId;
    const tabId = store.state.activeTabId;
    if (
      networkId !== null &&
      networkIdSeen !== `${networkId}:${tabId ?? ''}` &&
      store.state.activeView === 'structures'
    ) {
      void ensureStructuresInitialised();
      return;
    }
    // Снимок отбора разобран без реестра свойств и ждёт переразбора: тик store —
    // штатный повтор чтения реестра (ошибка cdeb62f1), в том числе переход в
    // `connected` после обрыва связи.
    if (pendingFilterSnapshot !== null && store.state.activeView === 'structures') {
      void retryPendingFilterSnapshot();
    }
    if (store.state.activeView === 'structures' && fullRefreshPending) {
      // Вид снова показан, а на скрытом виде накопился отложенный полный путь:
      // перезагружаем снимок сейчас (ошибка 8e702d8c).
      fullRefreshPending = false;
      void reloadAll();
      return;
    }
    if (store.state.activeView !== 'structures') return;
    reactToStore();
    // Повтор снимка рёбер после восстановления связи: `reactToStore` мог его
    // не заказать (видимый набор не менялся), а недогруженные линии сами не
    // вернутся. Дедуп держит подпись в `refreshEdges`.
    if (reconnected) void refreshEdges();
  });

  if (store.state.activeView === 'structures') void ensureStructuresInitialised();
  // Слой данных (G2): подписка снимка «Структур» на инвалидации ключа
  // `structures-page` — роутер гасит его на чужие события, локальные
  // производители зовут `scheduleStructuresRefresh`.
  bindStructuresQuery();

  return () => {
    releaseFiltersControl();
    filtersPanel.remove();
    screenPanel.remove();
    setScreenThoughtSource('structures', null);
    setScreenThoughtTitle('structures', null);
    unmountFilterPanel();
    unsubscribe();
    structuresInvalidationUnsub?.();
    structuresInvalidationUnsub = null;
    structuresQueryKey = null;
    // Дерево размонтировано — его видимый набор индикаторов снимается
    // (подписки холста остаются за своим владельцем, ошибка 46bda0e8).
    releaseCloudIndicatorInterest('structures');
    lastCanvasZoom = null;
    summaryCounter = null;
    summaryDown = null;
    summaryZoom = null;
    lastZoomShown = null;
    host = null;
  };
}

// ---------------------------------------------------------------------------
// Store reaction: data layer vs visual layer (task 1a0a607d)
// ---------------------------------------------------------------------------

/**
 * Слой ДАННЫХ отрисовки: входные данные, смена которых требует пересборки
 * строк. Слой ВИЗУАЛЬНЫХ состояний (выборка, текущая мысль, цель редактора,
 * фокус холста) меняется дёшево и обрабатывается {@link patchVisualStates} без
 * пересоздания DOM.
 *
 * Почему сигнатуры со структурным сравнением (`deepEqual`), а не селекторы
 * `lib/ui/state.ts`: данные дерева (`resultIds`, `total`, `expansion`) живут в
 * модуле и меняются запросами БЕЗ обновления store, а дерево тогда
 * перерисовывается прямыми вызовами `renderTree`. Селектор запоминает срез
 * только на обновлениях store и после прямого `renderTree` остаётся устаревшим,
 * «вооружая» лишнюю пересборку на следующем постороннем апдейте. Поэтому срез
 * переанкерится самими путями отрисовки — {@link syncRenderSlices}.
 */
type DataSlice = readonly [string | null, number, number, number, number, string[]];
type VisualSlice = readonly [
  readonly string[],
  string | null,
  string | null,
  string,
  string,
];

/** Данные, от которых зависит состав строк дерева. */
function dataSlice(): DataSlice {
  const st = store.state;
  return [
    st.networkId,
    resultIds.length,
    total,
    st.linkTypes.length,
    st.thoughtTypes.length,
    [...expansion.keys()],
  ];
}

/** Визуальные состояния облачков: выборка, выделенная связь, цель редактора,
 *  фокус холста. «Кто текущий» включает `structuresActiveThoughtId` (его
 *  выставляет `setThoughtEditorTarget`) и `focus.focused.id`. */
function visualSlice(): VisualSlice {
  const st = store.state;
  return [
    st.selection,
    st.selectedLinkId,
    st.structuresActiveThoughtId,
    st.editorTarget?.kind ?? '',
    st.focus?.focused.id ?? '',
  ];
}

let lastDataSlice: DataSlice | null = null;
let lastVisualSlice: VisualSlice | null = null;
/** Масштаб, для которого дерево и связи отрисованы (ошибка e1336b58). */
let lastCanvasZoom: number | null = null;

/** Зафиксировать срезы как отработанные — зовут пути отрисовки (полная сборка
 *  и точечный патч), чтобы прямой `renderTree` не «вооружил» лишний rebuild. */
function syncRenderSlices(data: DataSlice, visual: VisualSlice): void {
  lastDataSlice = data;
  lastVisualSlice = visual;
}

/** Реакция на обновление store: данные изменились — пересборка; изменился
 *  только визуальный слой — точечный патч классов. */
function reactToStore(): void {
  const data = dataSlice();
  const visual = visualSlice();
  // Масштаб — не срез состава строк, но от него зависят CSS-переменные облачков
  // и геометрия подписей связей: без перерисовки Ctrl+±/0 на «Структурах»
  // меняли `canvasZoom` молча (ошибка e1336b58). Сравнение с последней
  // отрисовкой, а не с прошлым тиком store, — `renderTree` мог пройти по другой
  // причине и уже применить новый масштаб.
  if (lastCanvasZoom !== null && store.state.canvasZoom !== lastCanvasZoom) {
    syncRenderSlices(data, visual);
    renderTree(true);
    return;
  }
  if (lastDataSlice === null || !deepEqual(lastDataSlice, data)) {
    syncRenderSlices(data, visual);
    // Обновление слоя данных без явного сброса (подгрузка типов/связей, приход
    // имён) не должно уводить список вверх — позиция прокрутки сохраняется.
    renderTree(true);
    return;
  }
  if (lastVisualSlice === null || !deepEqual(lastVisualSlice, visual)) {
    syncRenderSlices(data, visual);
    patchVisualStates();
  }
}

/**
 * Точечно переставить классы облачков после изменения ТОЛЬКО визуального слоя
 * (задача 1a0a607d): DOM строк переиспользуется как есть — прокрутка, hover и
 * клавиатурный курсор (`syncStructuresCursor`) не затрагиваются. Выделенная
 * связь — надстройка верхнего слоя: обновляется `drawTopOverlay()` без строк.
 */
function patchVisualStates(): void {
  if (resultsHost === null) return;
  const selection = new Set(store.state.selection);
  patchCloudVisualStates(resultsHost, (id) => cloudVisualState(id, selection));
  // Двухрамочная навигация (ADR e6d48e09): смена цели редактора меняет гало —
  // пунктир текущего обязан появиться/исчезнуть на совпавшей мысли. Строки и
  // геометрия при этом не перестраиваются, только классы.
  syncStructuresCursor();
  drawTopOverlay();
  syncRenderSlices(dataSlice(), visualSlice());
}

/** Визуальные классы одного облачка — ЕДИНОЕ определение для первичной сборки
 *  (`buildCloud`) и точечного патча. Текущая мысль — `currentThoughtId()`: то
 *  же определение, что у холста и панели истории (0.5.5), иначе гало разъедется. */
function cloudVisualState(thoughtId: string, selection: ReadonlySet<string>): CloudVisualState {
  return { selected: selection.has(thoughtId), halo: currentThoughtId() === thoughtId };
}

/**
 * Rebuilds the results tree from the current state. Инкрементально
 * (уровень 2 тех.проекта `1d48df6d`): внешний ключ — ветвь корня
 * (`.st-branch`, `data-root`), внутренний — строки ветви (`.st-row`, `data-key`)
 * и кнопки «Показать ещё». Неизменные строки НЕ пересоздаются — сохраняются
 * прокрутка, hover и клавиатурный курсор. Пустое состояние и футер листания
 * монтируются после сверки (вне keyed-слоя).
 *
 * An expanding/collapsing layout change plays a FLIP animation (§15.5): the
 * rows keep moving smoothly from their old places, freshly revealed rows
 * fade in, and removed rows dissolve in place — по статистике сверки
 * (`added`/`removed`/`moved`); без изменений кадр анимации не запускается.
 *
 *  `keepScroll` сохраняет позицию прокрутки через {@link preserveScroll}: сверка
 *  держит identity строк, но не сдвигает `scrollTop`, когда узлы выше кромки
 *  меняют высоту (раскрытие/свёртывание, дозагрузка). Новый отбор и первый вход
 *  показывают список с начала. */
function renderTree(keepScroll = false): void {
  if (host === null || resultsHost === null) return;
  if (keepScroll) {
    // Якорь снимается до сборки, позиция восстанавливается после (тот же путь
    // сборки без сохранения — иначе позиция сбросилась бы внутри самого rebuild).
    preserveScroll(resultsHost, () => renderTree(false));
    return;
  }
  const results = resultsHost;
  applyCanvasScaleVars(host);
  lastCanvasZoom = store.state.canvasZoom;
  finalizeTreeAnimation();
  const before = captureTreeLayout();
  const { rows, moreMarkers } = currentTree();
  // Строка итогов живёт вне прокрутки (задача 62ad518e): счётчик — число
  // загруженных результатов отбора (`resultIds`), кнопка «Вниз» недоступна
  // при нуле строк дерева.
  if (summaryCounter !== null) {
    setBadgeText(summaryCounter, t('structures.pokazano', [resultIds.length, total]));
  }
  if (summaryDown !== null) {
    summaryDown.disabled = rows.length === 0;
  }

  // Markers with a fresh «has_more» flag, keyed by the row they trail.
  const markersByAfterKey = new Map<string, MoreMarker>();
  for (const marker of moreMarkers) {
    if (hierarchy.get(`${marker.nodeKey}|${marker.dir}`)?.hasMore === true) {
      markersByAfterKey.set(marker.afterKey, marker);
    }
  }
  const rowByKey = new Map(rows.map((r) => [r.key, r]));
  const selection = new Set(store.state.selection);

  // Every filter-result root opens its own framed branch (§15.5): the root row,
  // its parents and its descendants stay visually together, so deep expansions
  // remain attributable to its root. Ветвь — внешний элемент keyed-сверки,
  // её строки и «Показать ещё» — элементы вложенной сверки.
  const branches: TreeBranch[] = [];
  let currentBranch: TreeBranch | null = null;
  for (const row of rows) {
    if (currentBranch === null || row.rootId !== currentBranch.rootId) {
      currentBranch = { rootId: row.rootId, items: [] };
      branches.push(currentBranch);
    }
    currentBranch.items.push({ key: row.key, row, marker: null, node: null });
    const marker = markersByAfterKey.get(row.key);
    const node = marker !== undefined ? rowByKey.get(marker.nodeKey) : undefined;
    if (marker !== undefined && node !== undefined) {
      currentBranch.items.push({ key: moreMarkerKey(marker), row: null, marker, node });
    }
  }

  let changed = false;
  const branchStats = reconcileKeyed(results, branches, {
    keyAttr: 'data-root',
    key: (branch) => branch.rootId,
    // Ветвь меняется только составом строк — их сверяет вложенный вызов ниже.
    equals: (a, b) => a.rootId === b.rootId,
    build: (branch) => buildBranch(branch.rootId),
    update: () => undefined,
  });
  changed = branchStats.added.length > 0 || branchStats.removed.length > 0 || branchStats.moved;

  for (const branch of branches) {
    const branchEl = results.querySelector<HTMLElement>(`[data-root="${branch.rootId}"]`);
    if (branchEl === null) continue;
    const stats = reconcileKeyed(branchEl, branch.items, {
      keyAttr: 'data-key',
      key: (item) => item.key,
      build: (item) =>
        item.row !== null
          ? buildRow(item.row, selection)
          : buildMoreButton(item.marker as MoreMarker, item.node as TreeRow),
      update: (el, item) => {
        if (item.row !== null) fillRow(el, item.row, selection);
        else applyMoreButton(el as HTMLButtonElement, item.marker as MoreMarker, item.node as TreeRow);
      },
    });
    if (stats.added.length > 0 || stats.removed.length > 0 || stats.moved || stats.updated.length > 0) {
      changed = true;
    }
  }

  // Empty state and pagination footer (§15.4) — вне keyed-слоя: монтируются
  // после сверки и пересобираются целиком. Continuation is signalled by the
  // keyset cursor of the last page (`total` feeds only the counter, 3f2fdc41).
  if (total === 0) {
    const empty = div('st-empty');
    empty.textContent = t('structures.nichegoNotFoundIzmeniteKriteriiView');
    results.append(empty);
  }
  if (resultPager.hasMore) {
    const more = el('button', 'st-more', t('structures.showMore'));
    more.type = 'button';
    more.addEventListener('click', () => void applyQuery(false, true));
    results.append(more);
  }

  syncStructuresCursor();
  const animated = changed && applyTreeFlip(before);
  if (animated) {
    // Lines are drawn at final geometry — wait out the FLIP, then draw.
    flipUntil = performance.now() + FLIP_MS + 40;
    flipTimer = window.setTimeout(() => {
      flipTimer = null;
      flipUntil = 0;
      drawLinks();
    }, FLIP_MS + 50);
  } else {
    drawLinks();
  }
  void refreshEdges();
  syncStructuresIndicatorInterest(rows);
  // Сборка применила и данные, и визуальные классы — фиксируем оба среза,
  // чтобы следующее постороннее обновление store не вызвало пересборку.
  syncRenderSlices(dataSlice(), visualSlice());
}

/**
 * Объявить видимый набор индикаторов дерева. Набор объявляется ТОЛЬКО пока вид
 * «Структуры» активен (ошибка 1ae1f9b8): скрытый экран подписок не держит, иначе
 * волна `indicatorsAll` (смена слоя, `comment.updated`/`attachment.updated`)
 * перечитывает строки невидимого дерева. Вызов из `renderTree` гейтится тем же
 * правилом — дорисовка, завершившаяся уже после ухода с вида, набор не объявит.
 */
function syncStructuresIndicatorInterest(rows: readonly TreeRow[]): void {
  if (store.state.activeView !== 'structures') {
    releaseCloudIndicatorInterest('structures');
    return;
  }
  // Индикаторы облачков — по ВИДИМОМУ набору строк дерева (ошибка 46bda0e8):
  // строки, ушедшие из отбора/свёрнутые, отписываются от счётчиков, а
  // пересобранные облачка получают значения из общего кэша слоя.
  setCloudIndicatorInterest(
    'structures',
    rows.map((row) => row.thoughtId),
  );
}

// ---------------------------------------------------------------------------
// FLIP animation of expand/collapse (§15.5)
// ---------------------------------------------------------------------------

/** Animation duration of one expand/collapse transition, ms. Kept in sync
 *  with the stFadeIn/stGhostDissolve keyframe durations in styles.css. */
const FLIP_MS = 400;
/** Ease-out curve: the move starts promptly and settles smoothly, so the eye
 *  follows the rows shifting to their new places (§15.5). */
const FLIP_EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
/** While set, drawLinks skips (the layout is still animating to it). */
let flipUntil = 0;
let flipTimer: number | null = null;
/** Live FLIP transform cleanups of the current render. */
let flipCleanups: Array<() => void> = [];

/** Layout snapshot before a rebuild: rows keyed by their path key + branches. */
interface TreeLayoutSnapshot {
  rows: Map<string, { left: number; top: number; width: number; html: string }>;
  branches: Map<string, { left: number; top: number }>;
}

/** Captures the current row/branch positions relative to the scrolling host. */
function captureTreeLayout(): TreeLayoutSnapshot {
  const snapshot: TreeLayoutSnapshot = { rows: new Map(), branches: new Map() };
  const host = resultsHost;
  if (host === null) return snapshot;
  const hostRect = host.getBoundingClientRect();
  const x = (r: DOMRect): number => r.left - hostRect.left + host.scrollLeft;
  const y = (r: DOMRect): number => r.top - hostRect.top + host.scrollTop;
  for (const rowEl of host.querySelectorAll<HTMLElement>('.st-row')) {
    const key = rowEl.dataset['key'];
    if (key === undefined) continue;
    const r = rowEl.getBoundingClientRect();
    snapshot.rows.set(key, { left: x(r), top: y(r), width: r.width, html: rowEl.outerHTML });
  }
  for (const branchEl of host.querySelectorAll<HTMLElement>('.st-branch')) {
    const root = branchEl.dataset['root'];
    if (root === undefined) continue;
    const r = branchEl.getBoundingClientRect();
    snapshot.branches.set(root, { left: x(r), top: y(r) });
  }
  return snapshot;
}

/** Snaps any running animation to its end and drops the ghosts (new render). */
function finalizeTreeAnimation(): void {
  if (flipTimer !== null) {
    window.clearTimeout(flipTimer);
    flipTimer = null;
  }
  flipUntil = 0;
  for (const cleanup of flipCleanups) cleanup();
  flipCleanups = [];
  resultsHost?.querySelectorAll('.st-ghost').forEach((g) => g.remove());
}

/** Animates one element from its snapshot position to the current one. */
function flipElement(el: HTMLElement, from: { left: number; top: number }): boolean {
  if (resultsHost === null) return false;
  const hostRect = resultsHost.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const dx = from.left - (r.left - hostRect.left + resultsHost.scrollLeft);
  const dy = from.top - (r.top - hostRect.top + resultsHost.scrollTop);
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return false;
  el.style.transition = 'none';
  el.style.transform = `translate(${dx}px, ${dy}px)`;
  void el.offsetWidth; // commit the start frame before enabling the transition
  el.style.transition = `transform ${FLIP_MS}ms ${FLIP_EASING}`;
  el.style.transform = '';
  const cleanup = (): void => {
    el.style.transition = '';
    el.style.transform = '';
  };
  el.addEventListener('transitionend', cleanup, { once: true });
  flipCleanups.push(cleanup);
  return true;
}

/**
 * Plays the layout change: moved rows/branches FLIP from their old positions,
 * newly appeared rows fade in, removed rows dissolve as positioned ghosts.
 * Returns true when anything actually animated.
 */
function applyTreeFlip(before: TreeLayoutSnapshot): boolean {
  if (resultsHost === null) return false;
  let animated = false;
  const afterKeys = new Set<string>();

  for (const rowEl of resultsHost.querySelectorAll<HTMLElement>('.st-row')) {
    const key = rowEl.dataset['key'];
    if (key === undefined) continue;
    afterKeys.add(key);
    const snap = before.rows.get(key);
    if (snap === undefined) {
      rowEl.classList.add('st-fade-in');
      flipCleanups.push(() => rowEl.classList.remove('st-fade-in'));
      animated = true;
      continue;
    }
    if (flipElement(rowEl, snap)) animated = true;
  }
  for (const branchEl of resultsHost.querySelectorAll<HTMLElement>('.st-branch')) {
    const root = branchEl.dataset['root'];
    const snap = root === undefined ? undefined : before.branches.get(root);
    if (snap !== undefined && flipElement(branchEl, snap)) animated = true;
  }

  // Removed rows dissolve in place (ghosts over the tree, non-interactive).
  for (const [key, snap] of before.rows) {
    if (afterKeys.has(key)) continue;
    const ghost = div('st-ghost');
    ghost.innerHTML = snap.html;
    ghost.style.left = `${snap.left}px`;
    ghost.style.top = `${snap.top}px`;
    ghost.style.width = `${snap.width}px`;
    resultsHost.append(ghost);
    flipCleanups.push(() => ghost.remove());
    animated = true;
  }
  if (animated) {
    // Ghosts self-remove after their dissolve animation regardless of the
    // next render's finalize.
    window.setTimeout(() => {
      resultsHost?.querySelectorAll('.st-ghost').forEach((g) => g.remove());
    }, FLIP_MS + 120);
  }
  return animated;
}

/** Toggles one node's expansion by its DOM-carried identity (§15.10 Ctrl+↑/↓). */
function toggleExpandFor(key: string, thoughtId: string, rootId: string, dir: HierarchyDir): void {
  void toggleExpand({ key, thoughtId, rootId, root: false, ownIndent: 0, indent: 0, via: null }, dir);
}

/** Одна ветвь дерева (обрамление корня отбора) — внешний элемент keyed-сверки. */
interface TreeBranch {
  rootId: string;
  items: TreeBranchItem[];
}

/** Элемент ветви: строка дерева ИЛИ кнопка «Показать ещё» (одно из двух). */
interface TreeBranchItem {
  key: string;
  row: TreeRow | null;
  marker: MoreMarker | null;
  /** Строка, которую завершает маркер (для `loadMoreNeighbors`); у строки — сам себя. */
  node: TreeRow | null;
}

/** Устойчивый ключ кнопки «Показать ещё» в keyed-сверке ветви. */
function moreMarkerKey(marker: MoreMarker): string {
  return `more:${marker.nodeKey}:${marker.dir}`;
}

/** Ветвь-обрамление корня отбора: сверка наполнит её строками. */
function buildBranch(rootId: string): HTMLElement {
  const branch = div('st-branch');
  branch.dataset['root'] = rootId;
  return branch;
}

/** Builds one tree row: the root triangle (for filter results) + a cloud. */
function buildRow(row: TreeRow, selection: Set<string>): HTMLElement {
  const rowEl = div('st-row');
  fillRow(rowEl, row, selection);
  return rowEl;
}

/** Наполнить/обновить строку дерева (общая сборка и keyed-обновление). */
function fillRow(rowEl: HTMLElement, row: TreeRow, selection: Set<string>): void {
  rowEl.dataset['key'] = row.key;
  rowEl.dataset['id'] = row.thoughtId;
  rowEl.dataset['root'] = row.rootId;
  rowEl.style.setProperty('--st-indent', String(row.indent));
  if (row.via !== null) {
    // The link lines are drawn over the tree from these attributes (drawLinks).
    rowEl.dataset['via'] = row.via.otherId;
    rowEl.dataset['role'] = row.via.role;
  } else {
    delete rowEl.dataset['via'];
    delete rowEl.dataset['role'];
  }
  // Содержимое строки пересобирается только при её изменении (keyed-сверка):
  // сам узел строки сохраняется, поэтому прокрутка и позиция не теряются.
  rowEl.replaceChildren();
  if (row.root) rowEl.append(div('st-root-marker'));
  rowEl.append(buildCloud(row, selection));
  // Индикаторы облачка (📝/📅/📎) патчит общий модуль `lib/cloud-indicators`
  // по ВИДИМОМУ набору строк — он объявляется после сборки дерева (ошибка
  // 46bda0e8: по-строчная подписка копила подписки за всю сессию).
}

/** Builds one per-node «Показать ещё» button (§15.5 pagination). */
function buildMoreButton(marker: MoreMarker, node: TreeRow): HTMLElement {
  const btn = el('button', 'st-more', t('structures.showMore'));
  btn.type = 'button';
  applyMoreButton(btn, marker, node);
  return btn;
}

/** Настроить кнопку «Показать ещё»: отступ и обработчик (без наслоения). */
function applyMoreButton(btn: HTMLButtonElement, marker: MoreMarker, node: TreeRow): void {
  btn.style.setProperty('--st-indent', String(marker.indent));
  btn.onclick = () => void loadMoreNeighbors(marker.nodeKey, node.thoughtId, node.rootId, marker.dir);
}

/** Builds one thought cloud: same visual language as the canvas (§15.4). */
function buildCloud(row: TreeRow, selection: Set<string>): HTMLElement {
  const ref = refs.get(row.thoughtId) ?? null;
  // Базовая часть облачка — общая фабрика (профиль `tree`): значок, цвета и
  // начертание мысли, бледность неактуальной/помеченной, метка корзины и
  // единые жесты. Дерево добавляет домен структур: эллипсы, индикаторы,
  // клавиатуру и «открыть в редакторе» контекстом меню.
  const cloud = createThoughtCloud(
    ref ?? { id: row.thoughtId, title: '—' },
    {
      profile: 'tree',
      // Ширина — по колонке дерева: имя обрезается многоточием по ней
      // (раньше это делал контекстный селектор `.st-row .st-cloud.cloud`).
      width: 'container',
      actions: {
        onClick: (id) => void openStructuresThought(id),
        onCtrlClick: (id) => toggleSelection([id]),
        // Метка корзины на облачке узла (ошибка 8bbc9542): сосед-мысль в
        // корзине виден и помечен, как на карте, и клик по метке открывает
        // тот же диалог восстановления/удаления. Импорт ленивый — trash.ts
        // статически тянет этот модуль (scheduleStructuresRefresh), статический
        // импорт замкнул бы цикл.
        onTrashBadgeClick: (id) => {
          const networkId = store.state.networkId;
          if (networkId === null) return;
          void import('../../trash.js').then(({ openThoughtDeleteDialog }) =>
            openThoughtDeleteDialog(networkId, {
              id,
              title: refs.get(id)?.title ?? row.thoughtId,
            }),
          );
        },
        onContextMenu: (event, id) => {
          event.stopPropagation();
          // Мысль под меню становится текущей кареткой дерева (ошибка 2029119a,
          // требование 3cc99fb8): пункт меню и его сочетание — одна мысль.
          setStructuresCaretThought(id);
          // Облачко дерева — вне зон холста: родителя для «налево» резолвит
          // общий помощник меню вне холста ДО открытия и сверяет сеть после
          // ответа (ошибка 2baa78fb), а не конструктор по фокусу карты.
          void showOutOfCanvasThoughtMenu(
            { event },
            { id, title: ref?.title ?? row.thoughtId, dir: 'siblings' },
            {
              openHandler: (targetId) => void openStructuresThought(targetId),
              findOnMapHandler: (targetId) => {
                // «Найти на карте мыслей» (L23, §15.8): единый путь «В фокус» —
                // переключить экран на карту и поставить мысль в фокус
                // (`focusThoughtOnMap`, ошибка 562356a9). Пара
                // `setActiveView + focusFromUi` здесь была копией помощника.
                void focusThoughtOnMap(targetId);
              },
            },
          );
        },
      },
    },
  );
  cloud.classList.add(ST_CLOUD_CLASS);
  // Выборка и гало — из единого определения (то же, что в точечном патче
  // `patchVisualStates`), иначе начальная сборка и патч разъедутся.
  const visual = cloudVisualState(row.thoughtId, selection);
  if (visual.selected) cloud.classList.add('selected');
  // Halo of the active thought (§15.7): the same accent ring around the cloud
  // as the canvas (§2.2.4) instead of the old full-width band. The "current
  // thought" is the thought open in the editor, else the canvas focus — the
  // same definition on every screen (0.5.5, unified visit history), so the
  // frame follows the thought across screen switches. While a link is open in
  // the editor there is no current thought and the halo fades (the link takes
  // the spotlight).
  if (visual.halo) cloud.classList.add('halo');

  // Ellipses (§15.5): filled when the thought has parents/children at all —
  // known from the hierarchy directions accumulated so far.
  const dir = directions.get(row.thoughtId);
  const topEllipse = div('ellipse ellipse-top');
  const bottomEllipse = div('ellipse ellipse-bottom');
  if (dir?.has_incoming === true) topEllipse.classList.add('filled');
  if (dir?.has_outgoing === true) bottomEllipse.classList.add('filled');
  const expanded = expansion.get(row.key);
  if (expanded?.parents === true) topEllipse.classList.add('st-expanded');
  if (expanded?.children === true) bottomEllipse.classList.add('st-expanded');
  // Same wording as the canvas ellipse tooltip (§15.4: the cloud matches the
  // canvas 1-to-1) — connectivity state, not the expand/collapse action.
  setTooltip(topEllipse, dir?.has_incoming === true ? t('canvas.hasIncomingLink') : t('canvas.incomingLinksNo'));
  setTooltip(bottomEllipse, dir?.has_outgoing === true ? t('canvas.hasOutgoingLink') : t('canvas.outgoingLinksNo'));
  // The ellipse click must not reach the cloud handler: the click means
  // "toggle this direction", not "activate the thought" (§15.5).
  topEllipse.addEventListener('click', (event) => {
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey) {
      void addNeighborsOf(row.thoughtId, 'parent');
      return;
    }
    void toggleExpand(row, 'parents');
  });
  bottomEllipse.addEventListener('click', (event) => {
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey) {
      void addNeighborsOf(row.thoughtId, 'child');
      return;
    }
    void toggleExpand(row, 'children');
  });
  // Hovering an ellipse elevates every link of this thought above the clouds
  // (§15.6, same as the canvas endpoint highlight).
  for (const ellipse of [topEllipse, bottomEllipse]) {
    ellipse.addEventListener('mouseenter', () => setLinksHoverThought(row.thoughtId));
    ellipse.addEventListener('mouseleave', () => setLinksHoverThought(null));
  }

  // Indicator row identical to the canvas cloud (§15.4: 📝/📅/📎, patched
  // asynchronously via the shared indicator queue of canvas.ts). Ряд строит
  // общая фабрика облачка, ⏰ (напоминания) уже стоит в нём первой.
  const ind = cloud.querySelector<HTMLElement>(':scope > .cloud-main > .cloud-ind');
  const perm = span('📝', 'ind ind-comment dim');
  const chrono = span('📅', 'ind ind-chrono dim');
  const att = span('📎', 'ind ind-att dim');
  markCommentPreview(perm, 'thought', row.thoughtId, ref?.title ?? '—');
  markChronoPreview(chrono, 'thought', row.thoughtId, ref?.title ?? '—');
  markAttachmentsPreview(att, 'thought', row.thoughtId, ref?.title ?? '—');
  ind?.append(perm, chrono, att);

  // Порядок эллипсов — как на холсте: верхний перед значком, нижний в конце.
  cloud.prepend(topEllipse);
  cloud.append(bottomEllipse);
  return cloud;
}

// ---------------------------------------------------------------------------
// Link drawing (§15.6: like the canvas — Bézier curves from the source's
// bottom ellipse to the target's top ellipse, every active link among the
// visible thoughts, §6.12)
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Base stroke width of a single link, px (mirrors the canvas line style). */
const ST_LINK_BASE = 1.5;
/** Extra width per additional link of a pair, px. */
const ST_LINK_EXTRA = 1.2;
/** Default stroke colour (the CSS link colour variable). */
const ST_LINK_DEFAULT = 'var(--link-default, #9aa3b2)';

/** One directed source→target pair of visible thoughts with its links. */
interface EdgeBundle {
  sourceId: string;
  targetId: string;
  edges: FocusEdge[];
}

/** Groups edges into directed bundles by `source>target` (like the canvas). */
function groupEdgeBundles(edges: FocusEdge[]): EdgeBundle[] {
  const byKey = new Map<string, EdgeBundle>();
  for (const edge of edges) {
    const key = `${edge.source_id}>${edge.target_id}`;
    const bundle = byKey.get(key);
    if (bundle === undefined) {
      byKey.set(key, { sourceId: edge.source_id, targetId: edge.target_id, edges: [edge] });
    } else {
      bundle.edges.push(edge);
    }
  }
  return [...byKey.values()];
}

/**
 * Stroke styling of a bundle, mirroring the canvas line style: a per-link
 * override wins, else the link-type chain default; bundles whose links
 * disagree fall back to the default stroke.
 */
function bundleStroke(bundle: EdgeBundle): { color: string; width: number; dash: string } {
  const resolve = (edge: FocusEdge): { color: string | null; style: string | null; width: number | null } => {
    const type = resolveLinkTypeVisual(store.state.linkTypes, edge.type_id);
    return {
      color: edge.color ?? type.color,
      style: edge.style ?? type.style,
      width: edge.width ?? type.width,
    };
  };
  const first = resolve(bundle.edges[0]!);
  const allAgree = bundle.edges.every((edge) => {
    const s = resolve(edge);
    return s.color === first.color && s.style === first.style && s.width === first.width;
  });
  if (!allAgree) {
    return { color: ST_LINK_DEFAULT, width: ST_LINK_BASE, dash: 'none' };
  }
  const dash = first.style === 'dashed' ? '6 4' : first.style === 'dotted' ? '2 4' : 'none';
  return {
    color: first.color ?? ST_LINK_DEFAULT,
    width: first.width ?? ST_LINK_BASE,
    dash,
  };
}

/** Refetches every active link among the visible thoughts when the visible set
 *  changed (§6.12), then redraws the ellipse-to-ellipse lines. */
async function refreshEdges(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null || resultsHost === null) return;
  const ids = [...new Set(currentRows().map((r) => r.thoughtId))];
  // Фильтр типов связей входит в подпись снимка: его смена тоже требует
  // перечитывания линий (ошибка a617b4c6 — снимок обязан уважать фильтр,
  // как раскрытие ветвей в fetchHierarchy).
  const linkFilter = appliedQuery?.filter.link_filter;
  // Статус соединения — вход этого чтения: снимок рёбер читается с сервера, и
  // после обрыва он ОБЯЗАН перечитаться, иначе линии остаются недогруженными
  // до следующей смены видимого набора (ошибка 76282fbc — класс «подпись
  // рендера, снятая до чтения, без rt-статуса»).
  const signature = `${getRtStatus(store.state)}|${store.state.showInactive ? 1 : 0}|${JSON.stringify(linkFilter ?? null)}|${ids.slice().sort().join(',')}`;
  if (signature === edgesSignature) return;
  edgesSignature = signature;
  const seq = ++edgesSeq;
  if (ids.length === 0) {
    // §6.12 requires a non-empty ids list; an empty tree just drops the lines.
    edges.clear();
    drawLinks();
    return;
  }
  try {
    const list = await etn.structures.edges(
      networkId,
      ids,
      store.state.showInactive,
      linkFilter,
    );
    // Новее чтение уже в полёте (сменился видимый набор/фильтр/статус) — его
    // снимок и должен победить.
    if (seq !== edgesSeq) return;
    edges.clear();
    for (const edge of list) edges.set(edge.id, edge);
    drawLinks();
  } catch {
    // The tree stays usable without the lines. Сброс подписи — чтобы следующая
    // отрисовка (в первую очередь тик восстановления связи) повторила чтение,
    // а не сочла снимок уже отработанным (76282fbc).
    if (seq === edgesSeq) edgesSignature = '';
  }
}

/** One drawn curve: the bundle, its geometry and stroke (for the top layer). */
interface DrawnBundle {
  /** Unique drawn-curve key (`source>target#branch`). */
  key: string;
  bundle: EdgeBundle;
  from: { x: number; y: number };
  to: { x: number; y: number };
  width: number;
  dash: string;
  color: string;
  label: string;
}

/** Curves of the last drawLinks() — input of the hover/selection top layer. */
let drawnBundles: DrawnBundle[] = [];
/** Curve currently under the pointer (top-layer elevation). */
let hoveredBundleKey: string | null = null;
/** Thought whose ellipse is hovered — all its links elevate (§15.6). */
let linksHoverThoughtId: string | null = null;

/** Records/removes the ellipse-hover elevation of a thought's links. */
function setLinksHoverThought(id: string | null): void {
  if (linksHoverThoughtId === id) return;
  linksHoverThoughtId = id;
  drawTopOverlay();
}

/** Redraws the lines after a hover/selection change (cheap, small lists). */
function drawTopOverlay(): void {
  if (resultsHost === null) return;
  resultsHost.querySelectorAll('.st-links-top').forEach((el) => el.remove());
  const selected = store.state.selectedLinkId;
  const elevated = drawnBundles.filter(
    (d) =>
      d.key === hoveredBundleKey ||
      (selected !== null && d.bundle.edges.some((e) => e.id === selected)) ||
      (linksHoverThoughtId !== null &&
        (d.bundle.sourceId === linksHoverThoughtId || d.bundle.targetId === linksHoverThoughtId)),
  );
  if (elevated.length === 0) return;

  const overlay = div('st-links-top');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(resultsHost.scrollWidth));
  svg.setAttribute('height', String(resultsHost.scrollHeight));
  overlay.append(svg);
  const zoom = store.state.canvasZoom;
  for (const d of elevated) {
    const geo = edgeGeometry(d.from, d.to);
    const line = document.createElementNS(SVG_NS, 'path');
    line.setAttribute('d', geo.d);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'var(--warn, #c98a06)');
    line.setAttribute('stroke-width', String(d.width + 2 * zoom));
    if (d.dash !== 'none') line.setAttribute('stroke-dasharray', d.dash);
    svg.append(line);
    const label = document.createElementNS(SVG_NS, 'text');
    label.classList.add('st-link-label');
    label.setAttribute('x', String(geo.mid.x));
    label.setAttribute('y', String(geo.mid.y - 8 * zoom));
    label.setAttribute('text-anchor', 'middle');
    label.textContent = d.label;
    svg.append(label);
  }
  resultsHost.append(overlay);
}

/**
 * Draws the link curves over the tree (§15.6): one Bézier per directed pair
 * INSIDE ONE BRANCH FRAME (links between different result frames are not
 * drawn — the frames are the visual context), from the source cloud's bottom
 * ellipse to the target cloud's top ellipse — the same geometry and line
 * style as the canvas. A wide transparent hit stroke under the rows captures
 * hover/click; the label (type name, or «Тип ×N» for several links) appears
 * on hover and stays for the selected link. Hovering a line or an endpoint
 * ellipse elevates the curve above the clouds (drawTopOverlay).
 */
function drawLinks(): void {
  if (resultsHost === null) return;
  if (performance.now() < flipUntil) return; // layout still animating
  resultsHost.querySelectorAll('.st-links').forEach((el) => el.remove());
  drawnBundles = [];
  const bundles = groupEdgeBundles([...edges.values()]);
  if (bundles.length === 0) {
    drawTopOverlay();
    return;
  }

  const overlay = div('st-links');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(resultsHost.scrollWidth));
  svg.setAttribute('height', String(resultsHost.scrollHeight));
  overlay.append(svg);

  const hostRect = resultsHost.getBoundingClientRect();
  const scrollLeft = resultsHost.scrollLeft;
  const scrollTop = resultsHost.scrollTop;
  const zoom = store.state.canvasZoom;

  for (const branch of resultsHost.querySelectorAll<HTMLElement>('.st-branch')) {
    // First cloud occurrence per id inside THIS branch (a thought may render
    // in several branches; each frame draws its own copy of the link).
    const cloudById = new Map<string, HTMLElement>();
    for (const cloud of branch.querySelectorAll<HTMLElement>('.st-row .st-cloud')) {
      const id = cloud.dataset['id'];
      if (id !== undefined && !cloudById.has(id)) cloudById.set(id, cloud);
    }

    for (const bundle of bundles) {
      const fromCloud = cloudById.get(bundle.sourceId);
      const toCloud = cloudById.get(bundle.targetId);
      if (fromCloud === undefined || toCloud === undefined) continue;
      const fr = fromCloud.getBoundingClientRect();
      const tr = toCloud.getBoundingClientRect();
      const from = {
        x: fr.left - hostRect.left + scrollLeft + fr.width / 2,
        y: fr.bottom - hostRect.top + scrollTop - ELLIPSE_INSIDE * zoom,
      };
      const to = {
        x: tr.left - hostRect.left + scrollLeft + tr.width / 2,
        y: tr.top - hostRect.top + scrollTop + ELLIPSE_INSIDE * zoom,
      };
      if (to.y < from.y) continue; // the target must sit below the source
      const geo = edgeGeometry(from, to);
      const style = bundleStroke(bundle);
      const count = bundle.edges.length;
      const width = (count > 1 ? ST_LINK_BASE + (count - 1) * ST_LINK_EXTRA : style.width) * zoom;

      const group = document.createElementNS(SVG_NS, 'g');
      group.classList.add('st-bundle');

      const visual = document.createElementNS(SVG_NS, 'path');
      visual.classList.add('st-link-visual');
      visual.setAttribute('d', geo.d);
      visual.setAttribute('fill', 'none');
      visual.setAttribute('stroke', style.color);
      visual.setAttribute('stroke-width', String(width));
      if (style.dash !== 'none') visual.setAttribute('stroke-dasharray', style.dash);

      // Wide transparent hit stroke following the same curve.
      const hit = document.createElementNS(SVG_NS, 'path');
      hit.classList.add('st-link-hit');
      hit.setAttribute('d', geo.d);
      hit.setAttribute('fill', 'none');
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', String(Math.max(width + 10, 16)));
      hit.setAttribute('pointer-events', 'stroke');
      hit.setAttribute('cursor', 'pointer');

      const drawnKey = `${bundle.sourceId}>${bundle.targetId}#${branch.dataset['root'] ?? ''}`;
      hit.addEventListener('mouseenter', () => {
        hoveredBundleKey = drawnKey;
        drawTopOverlay();
      });
      hit.addEventListener('mouseleave', () => {
        if (hoveredBundleKey === drawnKey) {
          hoveredBundleKey = null;
          drawTopOverlay();
        }
      });
      hit.addEventListener('click', (event) => {
        event.stopPropagation();
        onConnectorClick(event, bundle.edges);
      });
      hit.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (bundle.edges.length === 1) {
          showLinkContextMenu(event, bundle.edges[0]!.id);
        } else {
          const items: MenuItem[] = bundle.edges.map((edge) => ({
            label: t('structures.link', linkLabel(edge)),
            onClick: () => showLinkContextMenuAt(event, edge.id),
          }));
          showMenuAt(event.clientX, event.clientY, items);
        }
      });

      const label = document.createElementNS(SVG_NS, 'text');
      label.classList.add('st-link-label');
      label.setAttribute('x', String(geo.mid.x));
      label.setAttribute('y', String(geo.mid.y - 8 * zoom));
      label.setAttribute('text-anchor', 'middle');
      label.textContent = connectorLabel(bundle.edges);

      group.append(visual, hit, label);
      svg.append(group);
      drawnBundles.push({
        key: drawnKey,
        bundle,
        from,
        to,
        width,
        dash: style.dash,
        color: style.color,
        label: connectorLabel(bundle.edges),
      });
    }
  }
  resultsHost.append(overlay);
  drawTopOverlay();
}

/** Re-shows the link context menu at remembered coordinates (multi-link pick). */
function showLinkContextMenuAt(event: MouseEvent, linkId: string): void {
  showLinkContextMenu(
    { clientX: event.clientX, clientY: event.clientY } as MouseEvent,
    linkId,
  );
}

/** Label of a connector: the type name (source → target) plus a ×N badge. */
function connectorLabel(links: FocusEdge[]): string {
  const first = links[0]!;
  const base = linkLabel(first);
  return links.length > 1 ? `${base} ×${links.length}` : base;
}

// ---------------------------------------------------------------------------
// Realtime refresh (§15.4)
// ---------------------------------------------------------------------------

/**
 * Realtime-путь «Структур» (G2 тех.проекта 269016e2; прежняя задача afcfb144
 * заменена).
 *
 * Снимок экрана живёт под ключом слоя `structures-page:@<filter>`. Роутер
 * событий гасит этот ключ на чужие изменения (thought/link/property-value/
 * типы/слой), локальные производители — через {@link scheduleStructuresRefresh}
 * (та же инвалидация). Экран применяет ОДИН путь: отложенный полный перезапрос
 * активной страницы и раскрытых уровней ({@link reloadAll}) с окном дебаунса
 * 400 мс. Классификация событий вне слоя (прежний `realtime-apply.ts`) снесена.
 *
 * Скрытый вид не гоняет сетевые перезагрузки вхолостую: инвалидация помечает
 * снимок «грязным» ({@link fullRefreshPending}), а перезагрузка идёт при показе
 * вида (ошибка 8e702d8c).
 */
/**
 * Отложенный полный путь: инвалидация пришла, когда вид «Структур» не показан.
 * Сетевые перезагрузки вхолостую не гоняем — снимок помечается «грязным» и
 * перезагружается при следующем показе вида (ошибка 8e702d8c).
 */
let fullRefreshPending = false;

/**
 * Окно дебаунса полного перезапроса активной страницы (400 мс сохранено из
 * прежнего инкрементального пути). `applyBatch` не используется: решение «когда
 * обновлять» принято слоем, экран применяет один путь — {@link reloadAll}.
 */
const realtimeBatch = createRealtimeBatch<never>({
  windowMs: 400,
  applyBatch: () => undefined,
  applyFull: () => {
    if (store.state.activeView !== 'structures') {
      fullRefreshPending = true;
      return;
    }
    void reloadAll();
  },
});


/**
 * Полный путь: пометить окно дебаунса как требующее перезапроса страницы и
 * всех раскрытых уровней ({@link reloadAll}).
 *
 * Слой данных (G2): вызывается инвалидацией `structures-page` — и роутером
 * (чужие события), и локальными производителями, которые зовут
 * {@link scheduleStructuresRefresh}. Прежний bespoke-инкремент
 * (`realtime-apply.ts`) снесён: решение «когда обновлять» принято слоем.
 */

/**
 * Полный путь (G2): погасить ключ снимка `structures-page` в слое. Активная
 * подписка экрана ({@link bindStructuresQuery}) среагирует отложенным
 * перезапросом, скрытый вид — пометкой «грязный». Зовётся локальными
 * производителями (правка/удаление типа связи, удаление мысли и т.п.).
 */
export function scheduleStructuresRefresh(): void {
  invalidateQueries(queryKeys.structuresPageAll());
}

/** Reloads the page and all expanded hierarchy levels. */
async function reloadAll(): Promise<void> {
  const networkId = store.state.networkId;
  const tabId = store.state.activeTabId;
  if (networkId === null || networkIdSeen !== `${networkId}:${tabId ?? ''}`) return;
  await applyQuery(true, true);
  // The visible set may be unchanged while the links themselves changed
  // (realtime) — force the edges refresh even for the same id signature.
  edgesSignature = '';
  // Refetch every expanded direction, top-down, with fresh per-branch excludes.
  const rows = currentRows();
  const seen = new Set<string>();
  for (const row of rows) {
    const flags = expansion.get(row.key);
    if (flags === undefined) continue;
    for (const dir of ['children', 'parents'] as const) {
      if (flags[dir] !== true) continue;
      const cacheKey = `${row.key}|${dir}`;
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      const excludeIds = branchThoughtIds(currentRows(), row.rootId);
      try {
        const data = await fetchHierarchy(networkId, row.thoughtId, dir, { excludeIds });
        hierarchy.set(cacheKey, { neighbors: data.neighbors, hasMore: data.has_more });
        for (const ref of data.neighbors) refs.set(ref.id, ref);
        for (const [id, flags2] of Object.entries(data.directions)) directions.set(id, flags2);
        for (const edge of data.edges) edges.set(edge.id, edge);
      } catch {
        // Keep the previous data for this node.
      }
    }
  }
  renderTree(true);
  publishStructuresSnapshot();
}

/** Сбросить «текущую мысль» (и цель редактора), если удалена именно она. */
function clearActiveThought(id: string): void {
  if (store.state.structuresActiveThoughtId !== id) return;
  store.update({
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    ...(store.state.editorTarget?.kind === 'thought' ? { editorTarget: null } : {}),
  });
}

/** Drops caches after a thought was deleted locally (also see history prune). */
export function invalidateStructuresThought(id: string): void {
  refs.delete(id);
  clearActiveThought(id);
  scheduleStructuresRefresh();
}

// ---------------------------------------------------------------------------
// Panel bridge (typed value conversion lives in the panel module)
// ---------------------------------------------------------------------------

// Re-export for the history bar / workspace wiring.
export type { FilterState };
