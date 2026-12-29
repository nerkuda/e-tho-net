/**
 * Global renderer state (phase H).
 *
 * A minimal typed store: all UI modules read/write the shared snapshot and
 * subscribe to changes. Realtime events, IPC results and user actions funnel
 * through {@link store.update} so the canvas, editor and status bar stay in
 * sync without a framework.
 */

import {
  CANVAS_CHILDREN_SHARE_DEFAULT,
  CANVAS_TOP_SPLIT_DEFAULT,
  CANVAS_ZOOM_DEFAULT,
  CLOUD_GAP_DEFAULT,
  CLOUD_WIDTH_DEFAULT,
  EDITOR_H_DEFAULT,
  EDITOR_W_DEFAULT,
  EVENT_AREA_W_DEFAULT_PX,
  SELECTION_W_DEFAULT,
  USAGE_W_DEFAULT,
  type CurrentUser,
  type StoredCanvasBackground,
  type UiModeName,
  type UiThemeName,
  type FocusEdge,
  type FocusResponse,
  type Layer,
  type LayerEcho,
  type Link,
  type LinkType,
  type LinkTypeFilterInput,
  type Network,
  type NetworkListItem,
  type Publication,
  type SortKind,
  type SortOrder,
  type Thought,
  type ThoughtType,
} from '@etn/shared';
import type { CompatibilityResult, ServerMaintenanceDto, TabDto } from '../main/ipc/contract.js';
import { t } from './lib/i18n.js';
import { queryKeys } from './lib/live/query-keys.js';
import { setQueryData } from './lib/live/query-registry.js';

/** Top-level screens of the application. */
export type Screen = 'onboarding' | 'networks' | 'workspace';

/**
 * Виды рабочего стола (L15/L20, 08-ui-spec.md §15.1, §17): карта, «Структуры»,
 * «Дневник», «Таймлапс» (задача f94af44b), «Публикации» (0.11.1), «События»
 * (задача f27809d0).
 *
 * Список — ЕДИНСТВЕННЫЙ источник состава видов: тип выводится из него, а
 * `isWorkspaceView` распознаёт сохранённый `view_mode` вкладки и legacy-ключ L4.
 * Второй перечень в предикате запрещён: расхождение списка и предиката теряло
 * вид «События» при возврате на вкладку (ошибка 29894765). Порядок — порядок
 * закладок видов (требование 7c98ebca): «Таймлапс» между «Дневником» и
 * «Публикациями».
 */
export const WORKSPACE_VIEWS = [
  'map',
  'structures',
  'chronicle',
  'timelapse',
  'publications',
  'activity',
] as const;
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

/** Сохранённое значение — вид рабочего стола? (`null`/чужое значение — нет.) */
export function isWorkspaceView(value: string | null | undefined): value is WorkspaceView {
  return typeof value === 'string' && (WORKSPACE_VIEWS as readonly string[]).includes(value);
}

/**
 * Вид, который обязан показать открывающийся workspace: снимок вкладки сильнее
 * прежнего сетевого L4-ключа (Q-bugfix), неизвестные значения — карта. Единая
 * точка правила для `openNetwork` (ошибка 29894765: вид «События» отбрасывался
 * локальным предикатом, и экран откатывался к карте).
 */
export function resolveWorkspaceView(
  viewFromTab: string | null,
  legacyView: string | null,
): WorkspaceView {
  if (isWorkspaceView(viewFromTab)) return viewFromTab;
  if (isWorkspaceView(legacyView)) return legacyView;
  return 'map';
}

/** Editor dock position (L4 `editor_position`, 08-ui-spec.md §6.1). */
export type EditorPosition = 'left' | 'right' | 'top' | 'bottom' | 'hidden';

/** What the editor currently shows: a picked thought/link/publication or the
 *  focused thought. A picked thought may carry its full entity (`thought`) —
 *  the canvas click loads it right away (`openThoughtInEditor`); the
 *  structures/chronicle views deliver it via `structuresActiveThought`
 *  instead. Третий вариант `publication` (0.11.1, ADR eb687eea) — карточка
 *  публикации, отдельный модуль `editor/publication-card.ts`. */
export type EditorTarget =
  | { kind: 'thought'; id: string; thought?: Thought }
  | { kind: 'link'; id: string; link: Link }
  | { kind: 'publication'; id: string; publication?: Publication };

/** Realtime connection status as reported by the main process (de34b35b). */
export type RtStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'suspect';

/**
 * Visual qualifier of a realtime status (de34b35b; 12fd5b0e):
 * `server-restart` → «Сервер перезапускается…», `server-maintenance` →
 * обслуживание сервера. Текст для обслуживания добавляет задача 479e37ed; до
 * него показывается обычный текст статуса, но уточнение уже хранится в сторе.
 */
export type RtStatusDetail = 'server-restart' | 'server-maintenance';

/**
 * Режим интерфейса (тёмный/светлый; L10). Выбор пользователя живёт в
 * профиле (`ui_mode`, требование 219d030c), кэш офлайн-старта —
 * `client_meta.ui_mode`.
 */
export type Theme = UiModeName;

/**
 * Имя темы интерфейса (набор значений токенов, L10; требование 7cc0cdad):
 * совпадает с именем файла `lib/ui/themes/<тема>.css`. Реестр загрузки —
 * `lib/theme.ts` (`THEME_NAMES`).
 */
export type UiTheme = UiThemeName;

/** Shared renderer state snapshot. */
export interface AppState {
  screen: Screen;
  /** Active server profile id (L5), null before onboarding finishes. */
  profileId: string | null;
  /** Human name of the active server for the status tooltip (замечания
   *  заказчика после проверки GUI): the profile label, falling back to the
   *  host of its `baseUrl`. Filled on every successful profile connect and
   *  kept across network/tab switches (the server does not change). */
  serverLabel: string | null;
  /** Current user (`GET /me`). */
  me: CurrentUser | null;
  /** Opened network meta (L2). */
  network: Network | null;
  /** Opened network id (L4 `current_network_id`). */
  networkId: string | null;
  /** Last focus response — the canvas/editor/statusbar render from it. */
  focus: FocusResponse | null;
  /** L3 `show_inactive` preference of the open network. */
  showInactive: boolean;
  /**
   * L3 `show_trash` preference of the open network (задача 77923b49):
   * `false` — помеченные на удаление мысли/связи скрыты на карте, локальном
   * графе и в структурах. Default `true` (пометка видна, как после 355319d4).
   */
  showTrash: boolean;
  /**
   * L3 `canvas_link_filter` preference of the open network — the user's
   * explicit canvas link-type filter, or `null` when unset (the effective
   * filter is then the live `show_on_map`-derived default). See module
   * `canvas/canvas-link-filter.ts` and requirement «Дефолт и хранение
   * фильтра типов связей на карте».
   */
  canvasLinkFilter: LinkTypeFilterInput | null;
  /**
   * L3 `canvas_background` preference of the open network (задача ad682693,
   * 0.17.3): вариант оформления фона карты (`none | image | color`), цвета
   * трёх секторов и угол наклона. Разобранное состояние: `absent` — настройки
   * нет (legacy-совместимость: картинка, если она есть, иначе `none`);
   * `invalid` — повреждённое значение (эффективно `none`); `ok` — значение.
   */
  canvasBackground: StoredCanvasBackground;
  /** L4 `cloud_width`, px. */
  cloudWidth: number;
  /** L4 `cloud_gap`, px. */
  cloudGap: number;
  /** L4 `canvas_zoom` multiplier applied to clouds and link labels (L9). */
  canvasZoom: number;
  /** L4 `editor_position`. */
  editorPosition: EditorPosition;
  /** Last visible editor dock (restored when the editor is un-hidden). */
  lastEditorPosition: Exclude<EditorPosition, 'hidden'>;
  /** L4 `window_layout` editor width (left/right dock), px. */
  editorW: number;
  /** L4 `window_layout` editor height (top/bottom dock), px. */
  editorH: number;
  /** L4 `window_layout` selection panel width (left of the canvas), px. */
  selectionW: number;
  /** L4 `window_layout` usage panel width (спека f7623077), px. */
  usageW: number;
  /** Status-bar event-area width (08-ui-spec §11), px. The right-most region
   *  of the status bar holds counts + last realtime event text and is bounded
   *  by a drag-resize splitter. The window-width-relative upper bound
   *  (`30 %`) is applied by the renderer on every apply, so the stored
   *  pixel value is always safe to write into the CSS variable. */
  eventAreaW: number;
  /** L4 `canvas_layout` share of the top strip width for the parents zone. */
  zoneTopSplit: number;
  /** L4 `canvas_layout` share of the canvas height for the children zone. */
  zoneChildrenShare: number;
  /** L4 `editor_collapsed_groups`: collapsed flag per group id (ee745368 —
   *  global for the editor, NOT per entity: the state survives entity
   *  changes, so a collapsed group does not re-expand on another thought). */
  collapsedGroups: Record<string, boolean>;
  /** Selection panel contents (ordered ids). */
  selection: string[];
  /** Link id highlighted on the canvas (sticky until a click elsewhere). */
  selectedLinkId: string | null;
  /** Link type catalogue of the open network (H6 line labels). */
  linkTypes: LinkType[];
  /** Thought type catalogue of the open network (editor header). */
  thoughtTypes: ThoughtType[];
  /** Realtime status (🟢/🟡/🔴 indicator, H19 offline blocking).
   *  С фазой Q — derived (см. {@link getRtStatus}); для UI используется хелпер. */
  rtStatus: RtStatus;
  /** Realtime status per network id (07-client-electron.md §2, Q2). Ключ —
   *  `networkId` открытой сети. Активный статус берётся по
   *  {@link AppState.networkId}; fallback — {@link AppState.rtStatus}. */
  rtStatusByNetwork: Record<string, RtStatus>;
  /** Visual qualifiers per network (de34b35b): e.g. `server-restart` while a
   *  planned restart is in progress. Absent key = plain status. */
  rtStatusDetailByNetwork: Record<string, RtStatusDetail>;
  /** Режим, применённый к корню документа (`data-mode`, L10). */
  theme: Theme;
  /** Название применённой темы интерфейса (`data-theme`, L10). */
  uiTheme: UiTheme;
  /** Last realtime event description for the status bar (auto-hides). */
  lastEvent: string | null;
  /** Editor target; `null` means "follow the focused thought". */
  editorTarget: EditorTarget | null;
  /** Per-zone sort of the open focus (drag-reorder is only allowed on
   *  `manual`, so siblings only ever holds alpha/created/viewed). The full
   *  `{ sort, order }` is kept so the zone context menu can highlight the
   *  active entry (08-ui-spec.md §2.7). */
  zoneSorts: {
    parents: { sort: SortKind; order: SortOrder };
    children: { sort: SortKind; order: SortOrder };
    siblings: { sort: SortKind; order: SortOrder };
  };
  /** Display order of orderable zones (deduped neighbour ids of the open focus). */
  zoneOrder: { parents: string[]; children: string[] };
  /** L4 `last_used_link_type_id` (add dialog default). */
  lastUsedLinkTypeId: string | null;
  /** Active workspace view (L4 `active_view`, 08-ui-spec.md §15.1). */
  activeView: WorkspaceView;
  /** The thought opened in the editor from the structures (L15) or chronicle
   *  (L20) view — the editor shows it instead of the focused thought. */
  structuresActiveThoughtId: string | null;
  /** Full entity of {@link AppState.structuresActiveThoughtId} (editor header). */
  structuresActiveThought: Thought | null;
  /** Pinned thoughts of the open network (L18): ordered thought ids (L3). */
  pins: string[];
  /** Open tabs (Q3, 08-ui-spec.md §1.1). */
  tabs: TabDto[];
  /** Currently active tab id (Q3/Q4). `null` when no tab is active. */
  activeTabId: string | null;
  /** Tab ids with unacknowledged realtime events (Q4). */
  dirtyTabIds: Set<string>;
  /** Tab ids whose network the user no longer has access to (Q5). */
  inaccessibleTabIds: Set<string>;
  /** Cached `etn.networks.list()` result — the tab strip uses `display_name`
   *  by `network_id`; refreshes piggy-back on `refreshTabAccessibility` and
   *  on the network list screen load. */
  networkList: NetworkListItem[];
  /** Network picker overlay (Q-bugfix): when `true`, the workspace body shows
   *  the «Открыть сеть» panel on top of the canvas while the tab strip stays
   *  visible — clicking any tab or picking a network closes it. */
  pickerOpen: boolean;
  /** Change layers of the open network (S11, 13-layers.md §10.3). */
  layers: Layer[];
  /** Session's current layer — the title of the «Основа» menu. */
  currentLayer: LayerEcho | null;
  /** Ids physically overridden by the current layer — marked on the canvas. */
  layerOverrides: { thought_ids: string[]; link_ids: string[] };
  /**
   * Snapshot of active object-locks for the renderer (task 4f141756,
   * операция 8919b057 «/locks»). Keyed by `${entity_type}:${entity_id}`;
   * the value is the most recent `LockRow` seen over the realtime bus.
   *
   * Kept as a plain object (not a `Map`) so React-free renders can simply
   * iterate it; the canonical cache lives in `lib/lock-cache.ts` and pushes
   * updates here via a thin subscriber.
   */
  lockCache: Record<string, import('@etn/shared').LockRow>;
  /**
   * Monotonic counter that ticks every time the lock cache transitions —
   * pure-render consumers (canvas, editor overlay) bump it in their
   * `useTick`/`memo` keys without subscribing to the whole store.
   */
  lockCacheTick: number;
  /**
   * Вердикт проверки совместимости клиента с сервером (сущность 89aad200,
   * задача 12fd5b0e). `null` — проверки ещё не было или пользователь
   * отключился. Блокирующие статусы (`client-outdated`/`server-outdated`)
   * показываются диалогом 8623b9ff, `recommended-update`/`unknown` — баннером
   * ed068706; сами элементы — задачи 0afec967/b57910b5, здесь только состояние.
   */
  compatibility: CompatibilityResult | null;
  /**
   * Обслуживание сервера (задача 479e37ed, требование 9636b1cc): `null` —
   * сервер работает штатно. Активное состояние приходит каналом
   * `realtime:maintenance` (кадр `maintenance` или `503 SERVER_UPDATING`) и
   * снимается по двум признакам: сокет прожил стабильное окно 10 с
   * (`maintenance-stable`) либо успешный `GET /me` вернул, что публичный
   * `GET /version` показывает ДРУГУЮ версию процесса (или не меньше
   * `target_version`) — один `/me` не выход: в обслуживании он отвечает 200.
   * По состоянию статус-бар и уведомление показывают причину, а не сетевую
   * ошибку.
   */
  serverMaintenance: ServerMaintenanceDto | null;
}

/** Initial snapshot. */
const initial: AppState = {
  screen: 'onboarding',
  profileId: null,
  serverLabel: null,
  me: null,
  network: null,
  networkId: null,
  focus: null,
  showInactive: false,
  showTrash: true,
  canvasLinkFilter: null,
  canvasBackground: { status: 'absent' },
  cloudWidth: CLOUD_WIDTH_DEFAULT,
  cloudGap: CLOUD_GAP_DEFAULT,
  canvasZoom: CANVAS_ZOOM_DEFAULT,
  editorPosition: 'right',
  lastEditorPosition: 'right',
  editorW: EDITOR_W_DEFAULT,
  editorH: EDITOR_H_DEFAULT,
  selectionW: SELECTION_W_DEFAULT,
  usageW: USAGE_W_DEFAULT,
  // Initialised to the px floor; openNetwork overrides with the persisted
  // value (clipped against the current window width) or the default for the
  // window width when the legacy ui_state has no `e` key.
  eventAreaW: EVENT_AREA_W_DEFAULT_PX,
  zoneTopSplit: CANVAS_TOP_SPLIT_DEFAULT,
  zoneChildrenShare: CANVAS_CHILDREN_SHARE_DEFAULT,
  collapsedGroups: {},
  selection: [],
  selectedLinkId: null,
  linkTypes: [],
  thoughtTypes: [],
  rtStatus: 'idle',
  rtStatusByNetwork: {},
  rtStatusDetailByNetwork: {},
  theme: 'light',
  uiTheme: 'current',
  lastEvent: null,
  editorTarget: null,
  zoneSorts: {
    parents: { sort: 'created', order: 'asc' },
    children: { sort: 'created', order: 'asc' },
    siblings: { sort: 'created', order: 'asc' },
  },
  zoneOrder: { parents: [], children: [] },
  lastUsedLinkTypeId: null,
  activeView: 'map',
  structuresActiveThoughtId: null,
  structuresActiveThought: null,
  pins: [],
  tabs: [],
  activeTabId: null,
  dirtyTabIds: new Set<string>(),
  inaccessibleTabIds: new Set<string>(),
  networkList: [],
  pickerOpen: false,
  layers: [],
  currentLayer: null,
  layerOverrides: { thought_ids: [], link_ids: [] },
  lockCache: {},
  lockCacheTick: 0,
  compatibility: null,
  serverMaintenance: null,
};

/**
 * Renderer store. Synchronous `update` + listener fan-out; there is exactly one
 * instance (`store`), imported by every UI module.
 */
class Store {
  private readonly listeners = new Set<() => void>();

  /** Current state snapshot (read-only by convention). */
  public readonly state: AppState = { ...initial };

  /** Patches the snapshot and notifies subscribers. */
  public update(patch: Partial<AppState>): void {
    Object.assign(this.state, patch);
    for (const listener of this.listeners) listener();
  }

  /** Subscribes to changes; returns the unsubscribe function. */
  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Текущее число подписчиков. Тестовый шов жизненного цикла: регресс-тесты
   * проверяют, что смонтированная панель снимает свои подписки при teardown
   * (утечка подписчика = повторная пересборка после переоткрытия вида).
   * Публичный контракт подписки не меняется.
   */
  public get listenerCount(): number {
    return this.listeners.size;
  }

  /** Resets connection-related state (disconnect / network switch). */
  public resetNetwork(): void {
    this.update({
      network: null,
      networkId: null,
      focus: null,
      showInactive: false,
      showTrash: true,
      canvasLinkFilter: null,
      canvasBackground: { status: 'absent' },
      selection: [],
      selectedLinkId: null,
      editorTarget: null,
      linkTypes: [],
      thoughtTypes: [],
      lastEvent: null,
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
      pins: [],
      tabs: [],
      activeTabId: null,
      dirtyTabIds: new Set<string>(),
      inaccessibleTabIds: new Set<string>(),
      networkList: [],
      pickerOpen: false,
      layers: [],
      currentLayer: null,
      layerOverrides: { thought_ids: [], link_ids: [] },
      lockCache: {},
      lockCacheTick: 0,
      // Connection state belongs to the networks that were open; dropping it
      // prevents a stale green/red dot after reconnecting (de34b35b).
      rtStatus: 'idle',
      rtStatusByNetwork: {},
      rtStatusDetailByNetwork: {},
    });
  }
}

/** The single renderer store instance. */
export const store = new Store();

/**
 * Активен ли вид «Карта мыслей» — условие перевода фокуса холста при клике по
 * строке-дневниковой записи (ревизия 2026-11-11, требование ce121e09 v5,
 * задача 7c380088). С другого экрана клик только открывает запись в редакторе:
 * мысль в фокусе карты не меняется. Единственная реализация предиката — им
 * пользуются поиск и вкладка «Упоминания», чтобы правило не разъехалось.
 */
export function isMapViewActive(): boolean {
  return store.state.activeView === 'map';
}

/**
 * Effective realtime status of the ACTIVE network (defect de34b35b). Statuses
 * are per network; switching a tab must show that network's status, not the
 * last event's. Falls back to the flat `rtStatus` for network-less states.
 */
export function getRtStatus(state: AppState): RtStatus {
  const networkId = state.networkId;
  if (networkId !== null) {
    // No per-network entry yet (tab just opened / snapshot not pulled) — show
    // a neutral «Подключение…», never the flat status of another network.
    return state.rtStatusByNetwork[networkId] ?? 'connecting';
  }
  return state.rtStatus;
}

/** Effective visual qualifier of the ACTIVE network's status, or `null`. */
export function getRtStatusDetail(state: AppState): RtStatusDetail | null {
  const networkId = state.networkId;
  if (networkId === null) return null;
  return state.rtStatusDetailByNetwork[networkId] ?? null;
}

/**
 * Subscribes to "the active network is connected again" and calls `retry`
 * once, then unsubscribes (defect de34b35b, GUI review remark: an outage must
 * not leave an editor tab stuck on an error until it is rebuilt).
 *
 * There is deliberately NO DOM-liveness check: the editor keeps only the
 * active pane in the DOM and detaches the others while caching them — a
 * detached pane is still alive and must reload after reconnect (verifier
 * blocker: inactive tabs stayed on the error). Lifecycle is explicit now:
 * the owner disposes the subscription when the pane is really evicted,
 * rebuilt, or the user switches networks (network check below).
 *
 * Returns the unsubscribe function for the caller's own teardown paths.
 */
export function onReconnected(networkId: string | null, retry: () => void): () => void {
  const unsubscribe = store.subscribe(() => {
    if (store.state.networkId !== networkId) {
      unsubscribe();
      return;
    }
    if (getRtStatus(store.state) !== 'connected') return;
    unsubscribe();
    retry();
  });
  return unsubscribe;
}

/**
 * Human server name for the realtime tooltip (замечания заказчика после
 * проверки GUI): the profile label, falling back to the host of `baseUrl`.
 * `null` when neither is usable — the tooltip then uses the generic wording
 * («Подключено к серверу»).
 */
export function serverLabelOf(
  profile: { label?: string | null; baseUrl?: string | null } | null | undefined,
): string | null {
  const label = profile?.label?.trim() ?? '';
  if (label !== '') return label;
  const baseUrl = profile?.baseUrl?.trim() ?? '';
  if (baseUrl === '') return null;
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * Записать локально пропатченный ответ фокуса в store И в кэш `focus:@id`
 * (ошибка c5bfd043).
 *
 * Локальные патчи (`patchFocusEdge`, `reflectThoughtUpdate`) меняют объект
 * фокуса, но кэш слоя запросов остаётся прежним. Тогда уведомления подписчика
 * `stale`/`loading` несут старый кэшевый объект: ссылочный гард
 * `applyFocusResponse` (ошибка 101f8831) его не узнаёт, проецирует обратно — и
 * патч откатывается вместе с лишним рендером холста. Кэш и store обязаны
 * указывать на ОДИН объект.
 *
 * Порядок важен: сначала store, затем кэш. `setQueryData` уведомляет активную
 * подписку синхронно, и её проекция гасится ссылочным гардом (store уже держит
 * этот объект) — второго уведомления store и повторного пересчёта `zoneOrder`
 * нет. Свежий ответ сервера приходит новой ссылкой и по-прежнему проецируется:
 * кэш не «замораживает» устаревшие данные.
 */
export function applyFocusPatch(next: FocusResponse): void {
  store.update({ focus: next });
  setQueryData(queryKeys.focus(next.focused.id), next);
}

/**
 * Applies an updated link to the focus edges so the canvas repaints the line
 * instantly. B1 техпроекта 269016e2: сервер шлёт событие и автору, поэтому
 * правка доедет и realtime-путём — этот локальный патч остаётся ускорителем
 * (мгновенный отклик без ожидания события/REST-круга).
 *
 * The canvas shows the active-only neighbourhood (focus is requested without
 * `show_inactive`): a deactivated link loses its edge, a reactivated one gains
 * it back when both endpoints are visible. A link marked for deletion (or
 * restored from the trash) keeps its edge but repaints as marked/unmarked at
 * once — `link_marked_for_deletion` rides along in the patch (ошибка 355319d4).
 *
 * Патч идёт через `applyFocusPatch`: store и кэш `focus:@id` получают один
 * объект (ошибка c5bfd043).
 */
export function patchFocusEdge(link: Link, previousId?: string): void {
  const focus = store.state.focus;
  if (focus === null) return;
  // Смена концов в рабочем слое возвращает НОВЫЙ id связи (ошибка 92618488):
  // `previousId` — прежний id, чьё ребро в фокусе заменяется новым на месте,
  // без дубля старого и нового id. Без `previousId` поведение прежнее.
  const matches = (id: string): boolean =>
    id === link.id || (previousId !== undefined && id === previousId);
  const has = focus.edges.some((e) => matches(e.id));
  if (!link.active) {
    if (!has) return;
    applyFocusPatch({
      ...focus,
      edges: focus.edges.filter((e) => !matches(e.id)),
    });
    return;
  }
  const edge: FocusEdge = {
    id: link.id,
    source_id: link.source_id,
    target_id: link.target_id,
    type_id: link.type_id,
    link_marked_for_deletion: link.marked_for_deletion,
    color: link.color,
    style: link.style,
    width: link.width,
  };
  if (has) {
    let replaced = false;
    const edges: FocusEdge[] = [];
    for (const e of focus.edges) {
      if (!matches(e.id)) {
        edges.push(e);
        continue;
      }
      // Одно ребро на месте старого (или уже появившегося нового) — дубль,
      // если оба id успели побывать в списке, отбрасываем.
      if (!replaced) {
        edges.push(edge);
        replaced = true;
      }
    }
    applyFocusPatch({ ...focus, edges });
    return;
  }
  const visible = new Set([
    focus.focused.id,
    ...focus.parents.map((n) => n.id),
    ...focus.children.map((n) => n.id),
    ...focus.siblings.map((n) => n.id),
  ]);
  if (visible.has(link.source_id) && visible.has(link.target_id)) {
    applyFocusPatch({ ...focus, edges: [...focus.edges, edge] });
  }
}

/**
 * Локальная смена концов связи в полёте (ошибка 92618488): в рабочем слое
 * сервер публикует `link.deleted` прежнего id ДО HTTP-ответа с новой связью.
 * Пока запрос в полёте, событие удаления этого id не должно сбрасывать цель
 * редактора и выделение — иначе ответу нечего мигрировать. Если запрос не
 * удался, а событие удаления всё же пришло, отложенный сброс выполняет
 * {@link endLinkRepoint}.
 */
const pendingLinkRepoints = new Map<string, { deletedEventSeen: boolean }>();

/** Отметить начало локального PATCH связи со сменой концов (прежний id). */
export function beginLinkRepoint(previousId: string): void {
  pendingLinkRepoints.set(previousId, { deletedEventSeen: false });
}

/** Идёт ли локальный PATCH смены концов этой связи прямо сейчас. */
export function isLinkRepointPending(previousId: string): boolean {
  return pendingLinkRepoints.has(previousId);
}

/** Запомнить, что эхо `link.deleted` прежнего id пришло во время запроса. */
export function noteLinkDeletedDuringRepoint(previousId: string): void {
  const pending = pendingLinkRepoints.get(previousId);
  if (pending !== undefined) pending.deletedEventSeen = true;
}

/**
 * Завершить локальный PATCH смены концов. При успехе миграцию цели уже сделал
 * ответ (или id не менялся — базовый слой); при ошибке, если событие удаления
 * успело прийти, сбрасываем цель/выделение как при обычном удалении.
 */
export function endLinkRepoint(previousId: string, ok: boolean): void {
  const pending = pendingLinkRepoints.get(previousId);
  pendingLinkRepoints.delete(previousId);
  if (!ok && pending?.deletedEventSeen === true) {
    dropDeletedEditorTarget('link', previousId);
  }
}

/**
 * Цель редактора удалена (ошибка 095cbb6b): единый помощник для внешнего
 * события `thought.deleted`/`link.deleted` и локальных путей физического
 * удаления. Сбрасывает цель, если удалена именно она; для связи снимает и её
 * выделение (`selectedLinkId`), для мысли — дублирующий «активную мысль
 * Структур» (`structuresActiveThoughtId`/`structuresActiveThought`).
 * Идемпотентен: эхо-событие после локального удаления, где сброс уже сделан
 * явно (или существующим путём `onThoughtDeleted`), — no-op.
 */
export function dropDeletedEditorTarget(kind: 'thought' | 'link', id: string): void {
  const st = store.state;
  const target = st.editorTarget;
  const dropTarget =
    target !== null &&
    ((kind === 'thought' && target.kind === 'thought' && target.id === id) ||
      (kind === 'link' && target.kind === 'link' && target.id === id));
  const dropSelection = kind === 'link' && st.selectedLinkId === id;
  const dropStructures = kind === 'thought' && st.structuresActiveThoughtId === id;
  if (!dropTarget && !dropSelection && !dropStructures) return;
  store.update({
    ...(dropTarget ? { editorTarget: null } : {}),
    ...(dropSelection ? { selectedLinkId: null } : {}),
    ...(dropStructures
      ? { structuresActiveThoughtId: null, structuresActiveThought: null }
      : {}),
  });
}

/** Helper: current network id, or throws for callers that require an open network. */
export function requireNetworkId(): string {
  const id = store.state.networkId;
  if (id === null) throw new Error(t('app.networkNotOpen'));
  return id;
}

/**
 * Content signature of the visible link set around the focus. Creating,
 * deleting or retyping a link changes it even though the focused thought's
 * own version does not — the editor includes it in its render-signature
 * guard so the «Связи» group rebuilds after link drops and realtime link
 * events (the group body re-fetches links from the server per re-render).
 */
export function focusEdgesSignature(focus: FocusResponse | null): string {
  if (focus === null) return '';
  return focus.edges
    .map((e) => `${e.id}:${e.source_id}>${e.target_id}:${e.type_id ?? '-'}`)
    .sort()
    .join(',');
}
