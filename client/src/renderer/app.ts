/**
 * Application controller: boot, connection, network opening, focus switching.
 *
 * Owns the top-level flows that span modules:
 *  - boot: pick the active profile → networks screen, or onboarding;
 *  - `openNetwork` (H3): network meta + L3/L4 state + initial focus;
 *  - `setFocus`/`refreshFocus` (H5): focus switching with history rotation;
 *  - `disconnect` (H18): back to onboarding.
 *
 * The canvas/editor/statusbar render from the store and subscribe to changes;
 * this module only mutates the store.
 */

import type { Thought } from '@etn/shared';

import type { TabDto } from '../main/ipc/contract.js';
import {
  GLOBAL_ACTION_SCOPE,
  defineActions,
  registerMechanismActions,
  type ActionDef,
} from './lib/action-registry.js';
import { currentThoughtIdForView, initPanelCommands } from './lib/panel-commands.js';
import { errorDialog, hasOpenDialog } from './lib/dialog.js';
import { flushLiveEdits } from './lib/field-exit.js';
import { openShortcutEditor } from './lib/shortcut-editor.js';
import { screenshotCommandAvailable, takeWindowScreenshot } from './lib/screenshot.js';
import { errText, hasTextSelection } from './lib/dom.js';
import { openResultFailure } from './lib/main-failure.js';
import { describeConnectFailure } from './lib/connect-failure.js';
import { etn } from './lib/etn.js';
import {
  activateFocusQuery,
  beginFocusOp,
  deactivateFocusQuery,
  findRootThought,
  isFocusOpCurrent,
  refreshFocusOrNull,
  resetFocusToHome,
  publishFocusResponse,
} from './lib/layer-resync.js';
import {
  GLOBAL_CONTEXT_ID,
  binding,
  defineKeyContext,
  hasOpenKeyOverlay,
  installKeymap,
  isPrintableKeyEvent,
  predicateBinding,
  setGlobalBlockPredicate,
  type KeyBindingDef,
} from './lib/keymap.js';
import {
  PANEL_ACTION_DEFS,
  activePanel,
  canJumpToPanel,
  filterPanelsJumpAvailable,
  hasPanels,
  jumpToFilterPanels,
  jumpToPanel,
  nextPanel,
  prevPanel,
  resetPanelLevel,
} from './lib/ui/panel-nav.js';
import type { PanelId } from './lib/ui/panel-nav.js';
import { isCommentFieldEditing } from './editor/comment-source.js';
import {
  revealThoughtCommentInEditor,
  revealThoughtDiaryInEditor,
} from './editor/editor.js';
import {
  TAB_CONTAINER_CONTEXT_ID,
  TAB_CONTAINER_SLOTS,
  hasFocusedTabContainerWithTabs,
} from './lib/tab-containers.js';
import { queryKeys } from './lib/live/query-keys.js';
import {
  LOCAL_CAUSE,
  REALTIME_CONTROL_CAUSE,
  REALTIME_REFETCH_MAX_WAIT_MS,
  REALTIME_REFETCH_WINDOW_MS,
  invalidateQueries,
  isRealtimeCause,
  setQueryData,
  type InvalidationCause,
} from './lib/live/query-registry.js';
import { notice } from './lib/notice.js';
import { logUiEvent } from './lib/ui-log.js';
import { measureSegment, segmentStart } from './lib/slow-segment.js';
import {
  UI_STATE_KEY,
  PREF_KEY,
  parseStoredCanvasBackground,
  parseStoredCanvasLinkFilter,
} from '@etn/shared';
import { applyCanvasZoom } from './canvas/canvas-zoom.js';
import { getCanvasCursor, resetCanvasCursor } from './canvas/kbd-nav.js';
import { resolveThoughtCopyTarget, screenThoughtSource } from './lib/screen-thought-source.js';
import {
  defaultEventAreaW,
  parseCanvasLayout,
  parseCanvasZoom,
  parseCollapsedGroups,
  parseCloudGap,
  parseCloudWidth,
  parseLinkTypeId,
  parseListHeights,
  parseWindowLayout,
  pickMostRecentTab,
} from './lib/pure.js';
import { initListClamps } from './editor/list-heights.js';
import { noteThoughtRemoved, noteThoughtWillOpen } from './history.js';
import {
  initRealtime,
  refreshRealtimeStatuses,
  refreshServerMaintenance,
  setRealtimeEffects,
} from './realtime.js';
import { applyDerivedRealtime } from './realtime-effects.js';
import { initTheme } from './lib/theme.js';
import { initLang } from './lib/lang.js';
import {
  initAppLanguage,
  resetAppLanguageState,
  syncLanguageForNetwork,
} from './lib/app-language.js';
import { initUiTheme, resetUiThemeState } from './lib/ui-theme.js';
import { initWallpaperBackdrop } from './canvas/wallpaper.js';
import { refreshWallpaper, resetWallpaperState } from './lib/wallpaper-state.js';
import { loadUserSettings, resetUserSettings } from './lib/user-settings.js';
import { initLayerTheme } from './lib/layer-colors.js';
import { loadClientPlatform } from './lib/chord-label.js';
import { initLockCache, refresh as refreshLockCache } from './lib/lock-cache.js';
import { initCompatibilityDialog } from './lib/compatibility-dialog.js';
import { openServerUpdateDialog } from './lib/server-update-dialog.js';
import { initLockReconnect } from './lib/lock-guard.js';
import { requireNetworkId } from './lib/network-id.js';
import { ensureLoaded as ensureUserNamesLoaded } from './lib/users.js';
import { initTransclusionSourceCache } from './editor/transclusion.js';
import { invalidateAllRefs, invalidateRef } from './canvas/canvas.js';
import { invalidateStripContextCaches } from './canvas/focus-filter-strip.js';
import { invalidateHistoryBar } from './screens/history-bar.js';
import { refreshTabAccessibility } from './screens/tabs/tab-accessibility.js';
import { cycleNetworkTab, requestCloseActiveTab } from './screens/tabs/tabs.js';
import { refreshSearchIfVisible, typeIntoSearch } from './search/search.js';
import { focusTimelapseSearch, typeIntoTimelapseSearch } from './screens/timelapse/timelapse.js';
import {
  invalidateStructuresThought,
  scheduleStructuresRefresh,
} from './screens/structures/structures.js';
import { showScreen } from './screens/screens.js';
import { openCommandPalette } from './lib/command-palette.js';
import { paletteSurfaceFor } from './lib/palette-surface.js';
import { setActiveView } from './screens/active-view.js';
import { showSettingsDialog } from './screens/settings.js';
import {
  applyPendingWorkspaceView,
  beginWorkspaceTransition,
  endWorkspaceTransition,
  markWorkspaceGenerationPublished,
} from './screens/workspace-transition.js';
import {
  currentScreenPair,
  findOpenTargetTab,
  isCurrentScreenPair,
} from './screens/tabs/tab-state.js';
import { dropDeletedEditorTarget, serverLabelOf, resolveWorkspaceView, store, type WorkspaceView } from './state.js';
import { syncLayersForTab } from './screens/layers.js';
import { t } from './lib/i18n.js';

/** Debounce for coalescing realtime-triggered refreshes, ms. */
const REFRESH_DEBOUNCE_MS = 200;

let refreshTimer: number | null = null;
/** Жёсткий срок realtime-волны fallback-перечитывания (не продлевается). */
let refreshMaxWaitTimer: number | null = null;

/** Снять оба таймера fallback-перечитывания окрестности. */
function clearRefreshTimers(): void {
  if (refreshTimer !== null) {
    window.clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (refreshMaxWaitTimer !== null) {
    window.clearTimeout(refreshMaxWaitTimer);
    refreshMaxWaitTimer = null;
  }
}

/** Принудительный/финальный проход fallback-перечитывания. */
function runFallbackRefresh(): void {
  clearRefreshTimers();
  void refreshFocus().catch(() => undefined);
}

/**
 * Re-exported from `lib/layer-resync.ts` for callers that already import
 * `findRootThought` from here (chronicle.ts, others). The implementation
 * lives there to keep the focus-side helpers canvas-free and individually
 * testable.
 */
export { findRootThought } from './lib/layer-resync.js';

/**
 * Номер последнего запуска `openNetwork` (ошибка 58c55bb9).
 *
 * `openNetwork` — длинная цепочка ожиданий (сеть, предпочтения, L4, вкладки,
 * слой, фокус). Если пользователь за это время открыл другую сеть/вкладку,
 * запоздавший ответ прежнего запуска не должен публиковать СВОЁ состояние
 * поверх уже открытого: иначе последний клик проигрывает медленному ответу, и
 * экран/активная вкладка откатываются к прежней сети. Каждый запуск снимает
 * номер на входе и сверяет его перед каждой публикацией/побочным шагом.
 */
let openNetworkSeq = 0;

/** Актуален ли ещё запуск `openNetwork` с этим номером. */
function isCurrentOpenNetwork(seq: number): boolean {
  return seq === openNetworkSeq;
}

/**
 * Opens a network (H3): loads L2 meta, L3 preferences and L4 ui_state, picks
 * the initial focus (stored focus → HOME) and mounts the workspace.
 *
 * When called with `tabId`, the per-tab snapshot (focus_id, view_mode)
 * takes priority over the legacy network-level L4 keys — duplicates of the
 * same network each get their own snapshot, and switching tabs inside the
 * workspace restores the right focus / view.
 */
export async function openNetwork(networkId: string, tabId?: string): Promise<void> {
  // Живые правки уходящего поколения записываются ДО публикации новой сети/
  // вкладки (ошибка b48d4737, класс ceb98de2): blur-коммиты читают адрес и
  // сеть в момент записи и с новым контекстом уходят не туда либо теряются.
  // Под модальным диалогом правило молчит — его поля правятся явными кнопками.
  if (!hasOpenDialog()) flushLiveEdits();
  const seq = ++openNetworkSeq;
  // Окно смены поколения workspace (ошибка f1febdfc): пока новая сеть/вкладка
  // не опубликована, в DOM живёт прежнее пространство. Клик по закладке вида в
  // нём запоминается (`screens/workspace-transition.ts`) и применяется к новому
  // поколению сразу после `showScreen`. Входы пикера/ленты вкладок открывают
  // это окно раньше — на время собственного await до вызова `openNetwork`.
  const transition = beginWorkspaceTransition();
  try {
    await openNetworkBody(seq, networkId, tabId);
  } finally {
    endWorkspaceTransition(transition);
  }
}

async function openNetworkBody(
  seq: number,
  networkId: string,
  tabId: string | undefined,
): Promise<void> {
  // The cursor lives on a cloud from the previously open network — drop it
  // before anything else, otherwise a quick Ctrl+V in the new network would
  // target an id that no longer exists on the map.
  resetCanvasCursor();
  // Слой данных (G2): снимаем подписку прошлой окрестности — иначе её
  // слушатель писал бы фокус закрытой сети в store.
  deactivateFocusQuery();
  // Открытие сети — уничтожение прежнего контекста фокуса (ошибка 1656ef58):
  // запоздавший ответ прежней установки фокуса не публикует свою мысль в
  // уже открытую сеть. Свою загрузку фокуса этот запуск проводит под этим же
  // номером — любая более новая пользовательская операция его отменяет.
  const focusSeq = beginFocusOp();
  const network = await etn.networks.open(networkId);
  if (!isCurrentOpenNetwork(seq)) return;
  // The pool was created lazily by `networks.open`; refresh the per-network
  // status snapshot so the indicator does not wait for the next broadcast
  // (defect de34b35b, verify remark 4).
  void refreshRealtimeStatuses();
  // Обслуживание сервера (задача 479e37ed): перечитываем и его состояние —
  // редкий случай, когда оно уже активно к моменту открытия сети.
  void refreshServerMaintenance();
  const prefs = await etn.networks.getPreferences(networkId);
  if (!isCurrentOpenNetwork(seq)) return;
  const showInactivePref = prefs.find((p) => p.key === PREF_KEY.SHOW_INACTIVE);
  const showInactive =
    typeof showInactivePref?.value === 'boolean' ? showInactivePref.value : false;
  // «Показывать содержимое корзины» (задача 77923b49): по умолчанию `true` —
  // помеченные на удаление элементы видны с признаком корзины (355319d4).
  const showTrashPref = prefs.find((p) => p.key === PREF_KEY.SHOW_TRASH);
  const showTrash = typeof showTrashPref?.value === 'boolean' ? showTrashPref.value : true;
  // Requirement «Дефолт и хранение фильтра типов связей на карте» (0.8.1):
  // `null` — no explicit preference, the server (and the filter dialog)
  // fall back to the live `show_on_map` default.
  const canvasLinkFilterPref = prefs.find((p) => p.key === PREF_KEY.CANVAS_LINK_FILTER);
  const canvasLinkFilter = parseStoredCanvasLinkFilter(canvasLinkFilterPref?.value);
  // Фон карты (задача ad682693, 0.17.3): отсутствие настройки — `absent`,
  // действует legacy-совместимость (картинка, если она есть, иначе `none`).
  const canvasBackgroundPref = prefs.find((p) => p.key === PREF_KEY.CANVAS_BACKGROUND);
  const canvasBackground = parseStoredCanvasBackground(canvasBackgroundPref?.value);

  const [
    cloudWidthRaw,
    cloudGapRaw,
    posRaw,
    collapsedRaw,
    focusRaw,
    linkTypeRaw,
    layoutRaw,
    canvasLayoutRaw,
    canvasZoomRaw,
    activeViewRaw,
    pinsRaw,
    heightsRaw,
    chronicleHeightsRaw,
  ] = await Promise.all([
    etn.ui.getState(networkId, UI_STATE_KEY.CLOUD_WIDTH),
    etn.ui.getState(networkId, UI_STATE_KEY.CLOUD_GAP),
    etn.ui.getState(networkId, UI_STATE_KEY.EDITOR_POSITION),
    etn.ui.getState(networkId, UI_STATE_KEY.EDITOR_COLLAPSED_GROUPS),
    etn.ui.getState(networkId, UI_STATE_KEY.CURRENT_FOCUS_THOUGHT_ID),
    etn.ui.getState(networkId, UI_STATE_KEY.LAST_USED_LINK_TYPE_ID),
    etn.ui.getState(networkId, UI_STATE_KEY.WINDOW_LAYOUT),
    etn.ui.getState(networkId, UI_STATE_KEY.CANVAS_LAYOUT),
    etn.ui.getState(networkId, UI_STATE_KEY.CANVAS_ZOOM),
    etn.ui.getState(networkId, UI_STATE_KEY.ACTIVE_VIEW),
    etn.pins.list(networkId),
    etn.ui.getState(networkId, UI_STATE_KEY.EDITOR_LIST_HEIGHTS),
    etn.ui.getState(networkId, UI_STATE_KEY.CHRONICLE_LIST_HEIGHTS),
  ]);
  if (!isCurrentOpenNetwork(seq)) return;

  const editorPosition = (
    ['left', 'right', 'top', 'bottom', 'hidden'].includes(posRaw ?? '') ? posRaw : 'right'
  ) as 'left' | 'right' | 'top' | 'bottom' | 'hidden';

  const editorSize = parseWindowLayout(layoutRaw);
  // Status-bar event-area width: older payloads have no `e` key (the field
  // was introduced to fix the bottom-bar jitter — see bug de07e690-…). In
  // that case we fall back to the current window's default so the area lands
  // at `max(200px, 18%)` without waiting for the first drag.
  const eventAreaW = editorSize.e ?? defaultEventAreaW(window.innerWidth);
  const canvasLayout = parseCanvasLayout(canvasLayoutRaw);
  // Saved list max-heights (ee745368): both L4 blobs merge into one map —
  // the editor applies its keys as --clamp-* variables on the scroll box,
  // the chronicle screen clamps its areas inline on mount (persistKeys are
  // namespaced: `chronicle.*` vs the editor keys).
  initListClamps({
    ...parseListHeights(heightsRaw),
    ...parseListHeights(chronicleHeightsRaw),
  });

  const [linkTypes, thoughtTypes] = await Promise.all([
    etn.types.listLinkTypes(networkId),
    etn.types.listThoughtTypes(networkId),
  ]);
  if (!isCurrentOpenNetwork(seq)) return;

  // Q3: целевая вкладка разрешается ДО публикации новой сети. Стор обязан
  // переключиться на «новая сеть + её вкладка» ОДНИМ обновлением: между
  // отдельными обновлениями тик стора показывал новую сеть со старым
  // `activeTabId`, и экран «Структур» применял снимок вкладки прежней сети к
  // новой — отбор уходил запросом в чужую сеть и получал 422 «Тип … удалён из
  // сети» (ошибка 58c55bb9, гонка в логах: query и 422 разошлись на 1 мс).
  //
  // Вкладка принадлежит своей сети: `tabId` чужой сети не переиспользуется
  // (иначе её пер-вкладочные снимки и подпись относились бы к чужой сети) —
  // открывается новая вкладка. `tabId` своей сети wins, как и раньше.
  let tabs: TabDto[] = store.state.tabs;
  let activeTabId: string | null = null;
  let activeTabView: WorkspaceView | null = null;
  let activeTabFocusId: string | null = null;
  let activeTabLayerId: string | null = null;
  try {
    tabs = await etn.tabs.list();
    if (!isCurrentOpenNetwork(seq)) return;
    let target = findOpenTargetTab(tabs, tabId, networkId);
    // No matching tab of THIS network? The networks screen entry opens without
    // a tab — create one so the strip populates. Duplicates are explicit and
    // re-openings of the same network still create a fresh tab.
    if (target === null) {
      const fresh = await etn.tabs.open(networkId);
      if (!isCurrentOpenNetwork(seq)) return;
      tabs = await etn.tabs.list();
      if (!isCurrentOpenNetwork(seq)) return;
      target = tabs.find((t) => t.tab_id === fresh.tab_id) ?? null;
    }
    activeTabId = target?.tab_id ?? null;
    activeTabView = target?.view_mode ?? null;
    activeTabFocusId = target?.focus_id ?? null;
    activeTabLayerId = target?.layer_id ?? null;
  } catch {
    // ignore — workspace still usable without tab strip state; сеть всё равно
    // публикуется без активной вкладки, поэтому чужой снимок не прочитается.
  }

  // Q-bugfix: per-tab view_mode takes priority over the legacy L4 key, so
  // switching tabs inside a network actually swaps the view (not just the
  // highlighted tab). Known views come from the canonical list (`state.ts`) —
  // a local whitelist forgot «События» and dropped its snapshot (ошибка 29894765).
  const resolvedView: WorkspaceView = resolveWorkspaceView(activeTabView, activeViewRaw);

  // Публикация сети/вкладки/экрана — только если этот запуск ещё актуален:
  // запоздавший ответ прежней сети не откатывает уже открытую (ошибка
  // 58c55bb9, поздний ответ openNetwork).
  if (!isCurrentOpenNetwork(seq)) return;

  store.update({
    network,
    networkId,
    showInactive,
    showTrash,
    canvasLinkFilter,
    canvasBackground,
    cloudWidth: parseCloudWidth(cloudWidthRaw),
    cloudGap: parseCloudGap(cloudGapRaw),
    canvasZoom: parseCanvasZoom(canvasZoomRaw),
    editorPosition,
    editorW: editorSize.w,
    editorH: editorSize.h,
    selectionW: editorSize.s,
    usageW: editorSize.u,
    eventAreaW,
    zoneTopSplit: canvasLayout.topSplit,
    zoneChildrenShare: canvasLayout.childrenShare,
    collapsedGroups: parseCollapsedGroups(collapsedRaw),
    linkTypes,
    thoughtTypes,
    lastUsedLinkTypeId: parseLinkTypeId(linkTypeRaw),
    focus: null,
    selection: [],
    editorTarget: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    pins: (pinsRaw ?? []).map((p) => p.thought_id),
    // Сеть, вкладка и экран публикуются вместе — переход атомарен для подписок
    // экранов (ошибка 58c55bb9).
    tabs,
    activeTabId,
    activeView: resolvedView,
  });
  // Эффективный язык новой активной сети (ADR daab6ac4 §2, задача 222666db
  // п. 4): у сети может быть свой язык — пересчитываем без перезапуска. Ответ
  // применяется, только если сеть всё ещё активна (проверка внутри модуля).
  void syncLanguageForNetwork(networkId);
  // Срез слоя `pins` (G5): порядок закреплённых для панели — из ответа сети.
  setQueryData(
    queryKeys.pins(),
    (pinsRaw ?? []).map((p) => p.thought_id),
  );

  // Холодная синхронизация захватов (0.12.2, задача 8e4e3dc5): клик по
  // легаси-ссылке проверяет, не захвачена ли цель другим пользователем, а
  // `refresh()` до этого не вызывал никто — захват, взятый до подключения,
  // оставался невидимым. Best-effort, ошибку глотает сам `refresh`.
  void refreshLockCache();
  // Кэш имён участников — для показа держателя захвата именем, а не UUID
  // (ошибка cb9b466f): читается один раз на сеть/пользователя, best-effort.
  ensureUserNamesLoaded();

  // S11 (13-layers.md §10.3): the layer is a property of the TAB. Align the
  // server-side session to the tab's layer BEFORE the focus loads — the focus
  // (and every later read/write) must resolve in this tab's layer, not in
  // whatever layer the previous tab left behind. Failures keep the base layer
  // and an empty layer list; the menu recovers on the next open.
  try {
    await syncLayersForTab(networkId, activeTabLayerId, () => isCurrentOpenNetwork(seq));
  } catch {
    // offline / layer deleted elsewhere — the workspace stays usable
  }
  if (!isCurrentOpenNetwork(seq)) return;

  showScreen('workspace');
  // Новое поколение в DOM, сеть/вкладка/вид опубликованы: намерение клика,
  // нажатого в уходящем workspace, применяется здесь — до загрузки фокуса,
  // чтобы пользователь сразу увидел выбранный экран (ошибка f1febdfc).
  // Публикация же снимает и запрет на немедленное применение: окно внешнего
  // входа (пикер/лента вкладок) может быть ещё открыто, но кликать пользователь
  // уже может только по НОВОМУ поколению — откладывать такой клик до конца
  // загрузки фокуса нельзя, иначе первый клик по закладке вида выглядит
  // потерянным и срабатывает только со второго раза (ошибка 29894765).
  markWorkspaceGenerationPublished();
  applyPendingWorkspaceView();

  // Q-bugfix: per-tab focus_id takes priority over the legacy L4 key. The
  // tab's focus was already persisted by the previous `setFocus` call (or by
  // a previous session), so we just LOAD it — `loadFocusForTab` does not
  // rotate the per-tab history and does not re-persist.
  let initial: Thought | null = null;
  const preferredFocusId = activeTabFocusId ?? focusRaw;
  if (preferredFocusId !== null && preferredFocusId !== '') {
    try {
      initial = await etn.thoughts.get(networkId, preferredFocusId);
    } catch {
      initial = null; // stored focus vanished — fall through to HOME
    }
    if (!isCurrentOpenNetwork(seq)) return;
  }
  if (initial !== null) {
    await loadFocusForTab(
      initial.id,
      networkId,
      activeTabId,
      () => isCurrentOpenNetwork(seq),
      focusSeq,
    );
  } else {
    const root = await findRootThought(networkId);
    if (!isCurrentOpenNetwork(seq)) return;
    await loadFocusForTab(
      root.id,
      networkId,
      activeTabId,
      () => isCurrentOpenNetwork(seq),
      focusSeq,
    );
  }
  if (!isCurrentOpenNetwork(seq)) return;

  // 8efd5cf8 (Q5): `store.tabs` is only populated HERE — the accessibility
  // pass fired right after `server.connect` (boot / restoreSession) runs
  // against an empty tab list and marks nothing, so a tab whose network died
  // while the client was away stays unmarked until the «+» picker happens to
  // open. Re-running the pass at the end of every open covers every path that
  // fills the store (session restore, the networks screen, the picker, tab
  // activation) and also clears stale marks when a network becomes visible
  // again.
  void refreshTabAccessibility();
}

/**
 * Loads the focus response for `thoughtId` into the store WITHOUT rotating
 * the per-tab history and WITHOUT re-persisting `focus_id` (it was already
 * saved when the user originally navigated there). Used on tab activation
 * and on `openNetwork`'s initial-focus path so the history of one tab does
 * not get polluted with another tab's previous focus.
 */
export async function loadFocusForTab(
  thoughtId: string,
  networkId: string,
  tabId: string | null,
  isCurrent?: () => boolean,
  focusSeq?: number,
): Promise<void> {
  try {
    const response = await etn.thoughts.focus(networkId, thoughtId);
    // Запуск перекрыт более новым открытием сети/вкладки — ответ не публикуем
    // (ошибка 58c55bb9, поздний ответ openNetwork).
    if (isCurrent !== undefined && !isCurrent()) return;
    // Пока грузился фокус, пользователь начал собственную установку фокуса —
    // его выбор новее, поздний ответ этого запуска не публикуем (1656ef58).
    if (focusSeq !== undefined && !isFocusOpCurrent(focusSeq)) return;
    // Слой данных (G2): свежий ответ идёт в кэш `focus:@id`, активная
    // окрестность подписывается на него — холст рисует из кэша.
    publishFocusResponse(response, focusSeq);
    activateFocusQuery(networkId, thoughtId);
    store.update({ editorTarget: null, selectedLinkId: null });
  } catch {
    // The persisted thought vanished (deleted, no access) — fall back to a
    // blank focus so the workspace isn't stuck showing the previous network's
    // neighbourhood. The HOME recovery happens via `findRootThought` in
    // `openNetwork` when this returns no focus at all.
    return;
  }
  if (isCurrent !== undefined && !isCurrent()) return;
  if (focusSeq !== undefined && !isFocusOpCurrent(focusSeq)) return;
  // Defensive: if the persisted focus_id on the tab row got lost somehow,
  // restore it now — better than a workspace that opens on a stale HOME
  // after every restart.
  if (tabId !== null) {
    const current = store.state.tabs.find((t) => t.tab_id === tabId);
    if (current !== undefined && current.focus_id !== thoughtId) {
      void etn.tabs.updateState(tabId, { focus_id: thoughtId }).catch(() => undefined);
      const updated = store.state.tabs.map((t) =>
        t.tab_id === tabId ? { ...t, focus_id: thoughtId } : t,
      );
      store.update({ tabs: updated });
    }
  }
}

/**
 * Derives the per-zone sort and display order from a focus response, so the
 * cloud drag module can decide reorder-vs-bounce-back and rebuild an order.
 *
 * (`zoneStateFromFocus` and `ensureManualPositionsInitialized` live in
 * `lib/layer-resync.ts` — imported above — so the focus-reset path is
 * canvas-free and individually testable.)
 */

/**
 * Установка фокуса, которая УЖЕ идёт (ошибка dc723634).
 *
 * Двойной клик по облачку может позвать `focusFromUi` дважды подряд: в журнале
 * клиента перед фризом — два `ui.cloud.click` через 1–2 мс и ДВА запроса
 * `thoughts/focus` одной и той же мысли. Две параллельные цепочки одновременно
 * тянут сеть, историю и перерисовку карты — конвейер сталкивается сам с собой, и
 * на большой сети это выливалось в фриз рендерера ~15 с (`ui.focus.applied
 * ms:15808` при ответе сервера 4 мс). Второй клик по ТОЙ ЖЕ мысли не заводит
 * свою цепочку, а ждёт уже идущую: результат у него ровно тот же.
 */
let inFlightFocus: { id: string; promise: Promise<void> } | null = null;

/**
 * Focuses a thought (H5): fetches the focus response, rotates local history
 * (H7) and persists the L4 current-focus key.
 *
 * Повторный вызов для мысли, установка которой ещё в полёте, игнорируется (см.
 * {@link inFlightFocus}). Номер операции `beginFocusOp` берёт только ПЕРВЫЙ
 * запуск: иначе дедуплицированный клик отменил бы собственную же цепочку как
 * «устаревшую» и фокус не применился бы вовсе.
 */
export async function setFocus(id: string): Promise<void> {
  if (inFlightFocus !== null && inFlightFocus.id === id) {
    // Метка нужна журналу: без неё второй клик выглядел как «клик без
    // реакции» — неотличимо от зависания (та же логика, что у `ui.focus.noop`).
    logUiEvent('ui.focus.noop', { id, reason: 'focus_in_flight' });
    // Отказ уже идущей цепочки обработает её собственный вызывающий
    // (`focusFromUi` показывает тост один раз) — второй тост не нужен.
    await inFlightFocus.promise.catch(() => undefined);
    return;
  }
  const promise = runFocusPipeline(id);
  inFlightFocus = { id, promise };
  try {
    await promise;
  } finally {
    if (inFlightFocus?.promise === promise) inFlightFocus = null;
  }
}

/**
 * Цепочка установки фокуса: `thoughts.focus` → история → публикация ответа →
 * подписчики стора.
 *
 * Сегментные замеры (ошибка dc723634): итоговая метка `ui.focus.applied` несёт
 * длительность каждой ноги, а нога дольше порога пишется отдельной меткой
 * `ui.slow_segment`. Так следующий фриз называет виновника — ожидание IPC,
 * запись истории, публикацию ответа или синхронную работу подписчиков стора, —
 * вместо «где-то между ответом сервера и применением фокуса».
 */
async function runFocusPipeline(id: string): Promise<void> {
  const startedAt = Date.now();
  const networkId = requireNetworkId();
  const tabId = store.state.activeTabId;
  // Поколение пользовательской операции + пара «сеть + вкладка» — на момент
  // клика. Поздний ответ этой установки не имеет права ни публиковать фокус,
  // ни писать историю, если пользователь уже выбрал другую мысль, сменил
  // сеть/вкладку (ошибка 1656ef58: поздний ответ A перезаписывал более новый B
  // и дерево фокуса показывало прежнюю мысль с её детьми).
  const focusSeq = beginFocusOp();
  const pair = currentScreenPair();
  const requestAt = segmentStart();
  const response = await etn.thoughts.focus(networkId, id);
  const requestMs = measureSegment('focus.request', requestAt, { id });
  // Проверка ДО истории: иначе запоздавший клик писал бы поворот истории в
  // чужую (более новую) вкладку/сеть.
  if (!isFocusOpCurrent(focusSeq)) return;
  if (pair === null || !isCurrentScreenPair(pair)) return;
  // Unified visit history (0.5.5): records whatever thought was current a
  // moment ago (the previous focus, or a thought/link open in the editor
  // without moving the focus) — not necessarily the old focus. Must run
  // before the store update below (same reasoning as before: the history bar
  // re-renders from store changes, so this needs to land first).
  const historyAt = segmentStart();
  await noteThoughtWillOpen(id);
  const historyMs = measureSegment('focus.history', historyAt, { id });
  // `noteThoughtWillOpen` тоже ждёт сеть/запись — за это время операция могла
  // устареть. Повторная сверка перед публикацией.
  if (!isFocusOpCurrent(focusSeq)) return;
  if (pair === null || !isCurrentScreenPair(pair)) return;
  // Слой данных (G2): ответ фокуса кладётся в кэш `focus:@id` (мутатор-путь),
  // активная окрестность подписывается на ключ. Ручного перечитывания
  // окрестности нет — холст перерисовывается из кэша.
  const publishAt = segmentStart();
  publishFocusResponse(response, focusSeq);
  activateFocusQuery(networkId, id);
  const publishMs = measureSegment('focus.publish', publishAt, { id });
  const storeAt = segmentStart();
  store.update({
    editorTarget: null,
    selectedLinkId: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
  });
  const storeMs = measureSegment('focus.store', storeAt, { id });
  // Milestone journal mark (task 92b89e6f): the focus response has landed and
  // the canvas/store now render it — the closing bracket of the
  // `ui.cloud.click` → `ui.focus.applied` pipeline. Сегменты (ошибка
  // dc723634) — чтобы итоговая строка сама называла съеденное время: фриз
  // часто укладывается целиком в одну ногу.
  logUiEvent('ui.focus.applied', {
    id,
    ms: Date.now() - startedAt,
    seg: { request: requestMs, history: historyMs, publish: publishMs, store: storeMs },
  });
  // Q4: persist focus_id on the tab row so it survives restarts and tab
  // switches. Falls back to the legacy ui_state key when no tab is active
  // (shouldn't happen post-Q3, but defensible).
  if (tabId !== null) {
    void etn.tabs.updateState(tabId, { focus_id: id }).catch(() => undefined);
  } else {
    void etn.ui
      .setState(networkId, UI_STATE_KEY.CURRENT_FOCUS_THOUGHT_ID, id)
      .catch(() => undefined);
  }
}

/**
 * UI-вход установки фокуса (клик/двойной клик, клавиатура, панели, ссылки).
 *
 * Единственная точка обратной связи для установки фокуса: отказ
 * `thoughts.focus` не теряется (необработанный отказ выглядел как «зависший
 * интерфейс» — ошибка 1656ef58), а показывается тостом по правилам `notice`.
 *
 * Промис НЕ отклоняется никогда: синхронные обработчики зовут без ожидания,
 * async-пути (deep-link, wiki-ссылки, «В фокус») могут `await` — чтобы
 * сохранить порядок успешного пути (ожидание прежнего фокуса), не получая
 * unhandled rejection и не дублируя тост.
 */
export async function focusFromUi(id: string): Promise<void> {
  try {
    await setFocus(id);
  } catch (error) {
    notice(errText(error), 'error');
  }
}

/**
 * Refetches the current focus without touching the focus history (used for
 * realtime refreshes and `resume.stale`).
 *
 * Returns when the focus was either re-read or silently kept (no thought to
 * refresh, or the focused thought is not present in the current layer — that
 * is `refreshFocusOrNull`'s job and its `null` is treated as "nothing to
 * do" here; layer switches handle the 404 case separately, in
 * `resyncAfterLayerSwitch`).
 */
export async function refreshFocus(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  await refreshFocusOrNull(networkId);
}

/**
 * Coalesces consecutive focus-refresh requests into one call.
 *
 * Слой данных (G2): вместо прямого перечитывания `thoughts.focus()` гасим
 * `focus`-ключи реестра — активная окрестность (подписана, пока холст
 * смонтирован) перезапросится роутером/слоем.
 *
 * `cause` — причина инвалидации. Realtime-событие отдаётся реестру как есть:
 * он сам коалесирует волну в окне {@link REALTIME_REFETCH_WINDOW_MS} с жёстким
 * сроком {@link REALTIME_REFETCH_MAX_WAIT_MS} от первого события, поэтому
 * второй дебаунс здесь не нужен (иначе задержка складывалась бы). Локальные
 * вызовы сохраняют прежнее окно {@link REFRESH_DEBOUNCE_MS} и микротаску —
 * действия пользователя не задерживаются.
 */
export function scheduleRefresh(cause?: InvalidationCause): void {
  if (isRealtimeCause(cause)) {
    const touched = invalidateQueries(queryKeys.focusAll(), cause);
    // Переходный fallback: экрана на слое ещё нет (или запрос не подписан) —
    // окрестность перечитываем напрямую, но тоже по закрытию окна волны.
    if (touched.length === 0) {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(runFallbackRefresh, REALTIME_REFETCH_WINDOW_MS);
      // Жёсткий срок волны — от первого события, поток его не продлевает
      // (иначе fallback так же голодал бы, как реестр до блокера 96d7f05d).
      if (refreshMaxWaitTimer === null) {
        refreshMaxWaitTimer = window.setTimeout(runFallbackRefresh, REALTIME_REFETCH_MAX_WAIT_MS);
      }
    }
    return;
  }
  // Локальная причина: прежнее окно дебаунса и микротаска, без realtime-срока.
  clearRefreshTimers();
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    const touched = invalidateQueries(queryKeys.focusAll(), LOCAL_CAUSE);
    // Переходный fallback: экрана на слое ещё нет (или запрос не подписан) —
    // окрестность перечитываем напрямую, как раньше. Как только холст
    // подпишется на `focus:@id`, перезапрос пойдёт через слой.
    if (touched.length === 0) void refreshFocus().catch(() => undefined);
  }, REFRESH_DEBOUNCE_MS);
}

/**
 * Full resync of the visible state after the session's layer changed
 * (13-layers.md §12: the layer switch invalidates the client cache as a
 * whole). `refreshFocus` alone is not enough: the editor and the
 * structures/chronicle views carry their own cached snapshots (a thought
 * loaded into `editorTarget`, the active structures thought) that were read
 * in the previous layer's context — drop them and re-read everything the
 * new layer resolves. Called on the local layer switch (`selectLayerForTab`)
 * and on the server-side `layer.switched`/`layer.deleted` control frames.
 *
 * If the previously focused thought is not present in the new layer (it was
 * created in a non-base layer that the tab just left), the focus refresh
 * 404s — fall back to HOME so the editor/canvas have a valid row to render
 * instead of pinning the stale entity from the previous layer's context
 * (ETN error dc4e0c07).
 */
export async function resyncAfterLayerSwitch(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  // Полоса отборов фокуса прочитала эффективный набор и результат прогона в
  // ПРЕЖНЕМ слое: `thought_custom_views.layer_id` ветвит отборы по слоям, а
  // типовой результат мог ссылаться на мысли, которых в новом слое нет.
  // Гасим кэши полосы до перечитывания фокуса (замечание верификатора круга 2
  // к ошибке 6d78ccab).
  invalidateStripContextCaches();
  // Cloud metadata (trash mark, active, colors) and the indicator counts were
  // resolved in the previous layer's context — drop them so the re-read below
  // re-resolves everything through the new layer chain (13-layers.md §12).
  // A stale trash badge here is exactly bug 0.5.4: a mark lifted in a layer
  // kept hiding on the base cloud after switching back.
  invalidateAllRefs();
  invalidateQueries(queryKeys.indicatorsAll(), LOCAL_CAUSE);
  // Re-read the focus FIRST: the editor follows it once the cached snapshots
  // are dropped below, and this way it renders straight into the new layer's
  // data instead of flashing the old layer's focus for a frame.
  //
  // If the focused thought is not present in the new layer (it was created in
  // a non-base layer that the tab just left), `refreshFocusOrNull` returns
  // `null` — fall back to HOME so the editor/canvas have a valid row in the
  // new layer instead of pinning the stale entity from the previous layer's
  // context. Without this, the editor would keep rendering the cached header
  // and every property fetch would 404 with a raw server string in the UI
  // (ETN error dc4e0c07).
  const focusOk = await refreshFocusOrNull(networkId);
  if (focusOk === null) {
    await resetFocusToHome(networkId);
  }
  store.update({
    editorTarget: null,
    selectedLinkId: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
  });
  scheduleStructuresRefresh();
  // «Дневник» (G3) — тем же слоем: гасим ключ ленты, экран перечитает её сам.
  invalidateQueries(queryKeys.chronicleFeedAll(), LOCAL_CAUSE);
}

/** Returns to the network list (e.g. after `network-lost`). */
export function backToNetworks(): void {
  // Выход из сети — уничтожение контекста: эпоха сдвигается синхронно, чтобы
  // поздний ответ `openNetwork` не опубликовал сеть/рабочую область поверх
  // списка сетей (ошибка 50fe8807 — тот же класс, что разрыв соединения).
  openNetworkSeq += 1;
  // Смена сети — уничтожение контекста: отложенные fallback-перечитывания
  // окрестности старой сети не должны сработать после перехода.
  clearRefreshTimers();
  deactivateFocusQuery();
  // Поздний ответ установки фокуса прежней сети не публикуется в список
  // сетей (ошибка 1656ef58 — тот же класс, что поздний openNetwork).
  beginFocusOp();
  store.resetNetwork();
  showScreen('networks');
}

/**
 * Restores the saved session after a successful connect: when the profile has
 * locally saved tabs (open networks, per-tab focus / view — the settings of a
 * previous run), drop the user straight into the most recently active one —
 * exactly like a client restart (Q-bugfix). Without saved tabs (first-time
 * connect, cleared cache) the network list offers the choice (H3).
 *
 * Shared by `boot()` and by the onboarding reconnect paths, so reconnecting to
 * a previously used server no longer forces a network re-pick (bug
 * be430215: every re-pick opened a duplicate tab of an already open network).
 */
export async function restoreSession(): Promise<void> {
  // Серверные настройки пользователя (уровень «пользователь × сервер», ADR
  // 3a829d25, задача d534eb35): сочетания клавиш комментария. Общая точка
  // после успешного подключения — boot() и оба пути онбординга зовут
  // restoreSession(). Недоступные настройки не блокируют вход: при сбое
  // остаются умолчания.
  await loadUserSettings().catch(() => undefined);
  // Язык приложения из профиля пользователя (ADR daab6ac4 §5, задача
  // faba9ff4): серверное значение побеждает кэш, разовая миграция
  // `client_meta.lang` → профиль. Недоступный/старый сервер не блокирует вход —
  // интерфейс остаётся на кэше/ОС.
  await initAppLanguage().catch(() => undefined);
  // Тема и режим интерфейса (требование 219d030c, задача 0e4a52cd): кэш уже
  // применён в boot() до первого экрана; здесь серверные значения побеждают,
  // кэш чужого пользователя не применяется, отложенная запись повторяется.
  await initUiTheme(store.state.me?.id ?? null).catch(() => undefined);
  // Фоновая картинка карты (задача 80324150): серверная копия побеждает
  // локальный кэш; сбой чтения не блокирует вход (остаётся кэш или фон темы).
  await refreshWallpaper().catch(() => undefined);
  // Q5: warm the `networkList` cache early so the first tab-strip render has
  // display_names. The accessibility marking itself re-runs at the end of
  // `openNetwork`, once `store.tabs` is populated — marking here raced an
  // empty tab list and never fired (defect 8efd5cf8).
  void refreshTabAccessibility();
  const tabs = await etn.tabs.list().catch(() => []);
  const mostRecent = pickMostRecentTab(tabs);
  if (mostRecent !== null) {
    const opened = await openNetwork(mostRecent.network_id, mostRecent.tab_id)
      .then(() => true)
      .catch(() => false);
    if (opened) return;
    // The saved tab's network can't be opened (deleted server-side, access
    // revoked) — the network list is the sane fallback, not a blank window.
  }
  showScreen('networks');
}

/** Disconnects the profile and returns to onboarding (H18 user menu). */
export async function disconnect(): Promise<void> {
  // Разрыв соединения — такое же основание отменить поздний ответ openNetwork,
  // как смена сети (ошибка 50fe8807). Эпоха двигается ДО первого await:
  // иначе континуация в полёте успеет опубликовать сеть/вкладку/экран уже
  // после ухода на онбординг.
  openNetworkSeq += 1;
  // Разрыв соединения — тоже уничтожение контекста фокуса: поколение
  // двигается ДО первого await, чтобы ответ установки фокуса, ждавший сеть,
  // не опубликовался на онбординг (ошибка 1656ef58).
  beginFocusOp();
  await etn.server.disconnect();
  clearRefreshTimers();
  deactivateFocusQuery();
  // Сочетания клавиш принадлежат пользователю сервера (L3s): при отключении
  // возвращаем умолчания, чтобы их не унаследовал следующий пользователь.
  resetUserSettings();
  // Серверный слой языка — тоже принадлежность пользователя: снимок профиля
  // сбрасывается (кэш `client_meta.lang` остаётся установочным).
  resetAppLanguageState();
  // Серверный слой темы/режима — тоже принадлежность пользователя: снимок
  // сбрасывается, установочный кэш `client_meta` остаётся (тема не мигает).
  resetUiThemeState();
  // Картинка — принадлежность пользователя сервера: чужую на холсте не
  // показываем (установочный кэш остаётся в главном процессе).
  resetWallpaperState();
  store.resetNetwork();
  store.update({ me: null, profileId: null });
  showScreen('onboarding');
}

/**
 * Идентификатор текущей сети — реэкспорт низкоуровневого источника
 * (`lib/network-id.ts`): тело переехало туда в 0.16.1 (задача `7446eb25`),
 * чтобы единая компонента списка задач не замыкала цикл на `app.ts`. Публичная
 * точка импорта остаётся здесь — потребители не меняются.
 */
export { requireNetworkId };

/**
 * Actor-side cleanup after deleting a thought (workplan L4). B1 техпроекта
 * 269016e2: the server delivers `thought.deleted` to the acting client too
 * (asynchronously), so this local mirror only makes the effect immediate — the
 * arriving event is idempotent afterwards.
 *
 *   * the thought leaves the local focus history (after the rotation that
 *     `setFocus` performs), caches and the selection;
 *   * when the deleted thought was the focus, the focus moves to the freshest
 *     surviving history entry (the "previous" thought) or, failing that, to
 *     the protected root thought (HOME);
 *   * otherwise the canvas just refreshes (the thought leaves its zone).
 */
export async function onThoughtDeleted(deletedId: string, realtime = false): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  // Открытая в редакторе мысль, если удалена именно она, сбрасывается тем же
  // помощником, что и внешнее событие (ошибка 095cbb6b); повторный вызов из
  // `invalidateStructuresThought`/эха идемпотентен.
  dropDeletedEditorTarget('thought', deletedId);
  // Причина дальнейших инвалидаций: realtime-канал (focus-lost от сервера)
  // или локальное действие (удаление из корзины/контекстного меню).
  const cause = realtime ? REALTIME_CONTROL_CAUSE : LOCAL_CAUSE;
  const wasFocus = store.state.focus?.focused.id === deletedId;
  if (store.state.selection.includes(deletedId)) {
    store.update({ selection: store.state.selection.filter((id) => id !== deletedId) });
  }
  // The server cascades the pin row (FK ON DELETE CASCADE) without an event —
  // drop it from the local panel here (L18).
  if (store.state.pins.includes(deletedId)) {
    store.update({ pins: store.state.pins.filter((id) => id !== deletedId) });
  }
  if (wasFocus) {
    const nextId = await pickFocusAfterDeletion(networkId, deletedId);
    if (nextId !== null) {
      try {
        await setFocus(nextId);
      } catch {
        // The picked thought vanished between validation and focus — HOME is
        // undeletable, fall back to it.
        try {
          await setFocus((await findRootThought(networkId)).id);
        } catch {
          // Nothing focusable — leave the UI as is (server will reconcile).
        }
      }
    }
  } else {
    scheduleRefresh(cause);
  }
  // setFocus's rotation may have just pushed the deleted id (as the old
  // focus) into the unified history — prune it afterwards so it never
  // lingers in «последние», and drop it from the in-memory tracker too so it
  // is never resurrected as "the previous thought" on the next transition.
  noteThoughtRemoved(deletedId);
  await etn.history.remove(deletedId, store.state.activeTabId).catch(() => undefined);
  invalidateQueries(queryKeys.indicators(deletedId), cause);
  invalidateRef(deletedId, realtime);
  invalidateHistoryBar();
  invalidateStructuresThought(deletedId);
  refreshSearchIfVisible();
}

/**
 * Picks the next focus after the focused thought was deleted: the freshest
 * history entry that still exists, else the protected root (HOME).
 */
async function pickFocusAfterDeletion(
  networkId: string,
  deletedId: string,
): Promise<string | null> {
  const profileId = store.state.profileId;
  if (profileId !== null) {
    try {
      const entries = await etn.history.list(profileId, networkId, store.state.activeTabId, 10);
      for (const entry of entries) {
        if (entry.thoughtId === deletedId) continue;
        try {
          await etn.thoughts.get(networkId, entry.thoughtId);
          return entry.thoughtId;
        } catch {
          // Stale history entry — try the next one.
        }
      }
    } catch {
      // History unavailable — fall back to HOME.
    }
  }
  try {
    return (await findRootThought(networkId)).id;
  } catch {
    return null;
  }
}

/**
 * Сообщение о неудаче автоподключения при запуске (ошибка 390e9746). Экран
 * подключения забирает его один раз и показывает у списка сохранённых
 * серверов: раньше отказ молча переключал на онбординг.
 */
let bootConnectFailure: string | null = null;

/**
 * Забрать (и погасить) сообщение об отказе автоподключения при запуске.
 * `null` — отказа не было.
 */
export function takeBootConnectFailure(): string | null {
  const message = bootConnectFailure;
  bootConnectFailure = null;
  return message;
}

/**
 * Вердикт проверки совместимости в store (сущность 89aad200, задача 12fd5b0e).
 *
 * main публикует его каналом `compatibility:status` при подключении,
 * переподключении, `426` в середине сессии и отключении (`null`); чтение при
 * старте закрывает разрыв «проверка уже была — подписки ещё нет» (перезагрузка
 * окна). Показ блокирующего диалога и баннера — задачи 0afec967/b57910b5;
 * здесь только состояние, из которого они рисуются.
 */
export async function initCompatibilityState(): Promise<void> {
  etn.server.onCompatibilityChange((result) => store.update({ compatibility: result }));
  try {
    store.update({ compatibility: await etn.server.getCompatibility() });
  } catch {
    // Текущий вердикт — best-effort: подписка доставит следующие изменения.
  }
}

/** Тестовая сборка (`--mode test`): ветки GUI-стенда, вырезанные из production.
 *  В node-тестах `import.meta.env` нет — `typeof` держит проверку безопасной. */
function isTestBuild(): boolean {
  return typeof import.meta.env !== 'undefined' && import.meta.env.MODE === 'test';
}

/**
 * Boot: initialise realtime plumbing, then route to onboarding (no active
 * profile) or to the last-active tab (Q-bugfix) — when the user has
 * previously opened tabs, drop them straight into the workspace; otherwise
 * (first-time / cleared cache) show the network list.
 */
export async function boot(): Promise<void> {
  // Theme first (L10): the attribute must be on the root before any screen
  // mounts, otherwise the first paint flashes in the light theme.
  await initTheme();
  // Язык интерфейса (L5 `client_meta.lang`, задача 57f09136): словарь должен
  // быть выбран до монтажа первого экрана, иначе тексты придут на исходном ru.
  // В тестовой сборке (--mode test) до первого экрана регистрируется локаль
  // GUI-стенда (задача e6374cd1): живая смена языка проверяется пользовательским
  // путём «настройки → язык», пока каталогов en/zh нет. В production-сборке
  // ветка статически ложна и фикстура в бандл не попадает.
  if (isTestBuild()) {
    const { registerTestLocale } = await import('./lib/locales/test.js');
    registerTestLocale();
    // Счётчик разбора markdown для GUI-стенда (ошибка 83785f1e): гейт «ввод
    // текста не переразбирает неизменённые блоки» читает `parses`/`hits` кеша из
    // страницы — рендерер не отдаёт модульные экспорты наружу, а мерить разбор
    // по DOM нельзя. Тестовая сборка и есть место таких швов (`--mode test`),
    // в production-сборке ветка вырезана статически.
    const { mdRenderCacheInternals } = await import('./editor/md-render-cache.js');
    (window as unknown as { __etnMdRenderCache?: unknown }).__etnMdRenderCache =
      mdRenderCacheInternals;
  }
  await initLang();
  // Layer colour indication (0.6.4 §2.2a): one store subscription writing
  // the --layer-* overrides (or clearing them) whenever the current layer,
  // its colours or the theme change.
  initLayerTheme();
  // Подложка холста карты из пользовательской картинки (0.16.1, задача
  // 80324150): подписки на тему/слой/картинку + первое чтение. Офлайн-старт
  // берёт последнюю известную картинку из локального кэша главного процесса.
  initWallpaperBackdrop();
  initLockCache();
  // Захваты живут только вместе с realtime-сессией: после переподключения
  // кэш перечитывается с сервера, а захваты открытых редакторов берутся
  // заново (ошибка 0702efb6).
  initLockReconnect();
  // Центральная инвалидация кэша источников трансклюзий по событиям `comment.*`
  // (задача a4f4113d): правка постоянного комментария-источника любой веткой —
  // своя или чужая — сбрасывает закэшированное тело, чтобы отрисовка блока не
  // показывала устаревший текст.
  initTransclusionSourceCache();
  initRealtime();
  // Вердикт совместимости — до первого `server.connect`: проверка в main
  // публикует его раньше, чем renderer получит `me` (задача 12fd5b0e).
  void initCompatibilityState();
  // Блокирующий диалог несовместимости (элемент 8623b9ff, задача 0afec967):
  // показывается только после аутентификации; «Повторить» переподключается к
  // активному профилю, совместимый вердикт закрывает диалог сам.
  initCompatibilityDialog({
    getState: () => ({
      compatibility: store.state.compatibility,
      authenticated: store.state.me !== null,
      profileId: store.state.profileId,
    }),
    subscribe: (listener) => store.subscribe(listener),
    // Страница релиза клиента — только через `client-update.ts` (задача 61cec451).
    openExternal: async (url) => {
      const failure = openResultFailure(await etn.system.openClientUpdatePage(url));
      return failure ?? '';
    },
    // «Обновить сервер» из блокирующего диалога — реальный диалог обновления
    // (элемент c9c96e5c, задача ca26c59d); роль администратора проверяет сам.
    openServerUpdate: () => openServerUpdateDialog(),
    copyText: async (text) => {
      await navigator.clipboard.writeText(text);
    },
    loadProfiles: () => etn.server.listProfiles(),
    retry: async (profileId) => {
      const me = await etn.server.connect(profileId);
      store.update({ me });
      await restoreSession();
    },
  });
  setRealtimeEffects({
    // Full visible resync, not just a focus refresh (defect de34b35b):
    // `resume.stale` means the event window was exceeded — the editor and the
    // structures/chronicle snapshots are just as stale as the focus.
    onStale: () => {
      void resyncAfterLayerSwitch();
    },
    onFocusLost: () => {
      // Another user deleted our focused thought — same recovery as the
      // local delete: previous from the history, else HOME.
      const deletedId = store.state.focus?.focused.id;
      if (deletedId !== undefined) void onThoughtDeleted(deletedId, true);
    },
    onNetworkLost: () => backToNetworks(),
    onLayerControl: (payload) => {
      // S11: the session's layer changed server-side — re-sync layers +
      // overrides and fully re-read the visible state (13-layers.md §12),
      // dropping the cached editor/structures snapshots of the old layer.
      if (payload.networkId !== store.state.networkId) return;
      void syncLayersForTab(store.state.networkId, payload.layer.id).then(() =>
        resyncAfterLayerSwitch(),
      );
    },
    // G6: единственная точка производных эффектов события (store-срезы,
    // бесхитростные кэши UI, каталоги типов). Прежний мост `onRealtimeEvent`
    // снесён вместе со старым switch — прямых подписок на шину нет.
    onEventApplied: (evt) => applyDerivedRealtime(evt),
  });

  const profiles = await etn.server.listProfiles();
  const active = profiles.find((p) => p.isActive);
  if (active !== undefined) {
    // The status tooltip names the server; resolve it before the first
    // connect attempt so even «Подключение…» has a name (de34b35b, GUI review).
    const serverLabel = serverLabelOf(active);
    try {
      const me = await etn.server.connect(active.id);
      store.update({ profileId: active.id, serverLabel, me });
      // The realtime pool now exists: pull the per-network status snapshot
      // (defect de34b35b, verify remark 4) and the maintenance state
      // (задача 479e37ed).
      void refreshRealtimeStatuses();
      void refreshServerMaintenance();
      // Q-bugfix: restore the previous session — saved tabs go straight to
      // the most recently active one, no forced re-pick from the network list.
      await restoreSession();
      return;
    } catch (err) {
      // Connection failed (server down, key revoked) — onboarding offers a retry
      // and names the actual cause with the server address (ошибка 390e9746).
      store.update({ profileId: active.id, serverLabel, me: null });
      bootConnectFailure = describeConnectFailure(err, {
        label: active.label,
        baseUrl: active.baseUrl,
      });
      showScreen('onboarding');
      return;
    }
  }
  store.update({ profileId: null, serverLabel: null, me: null });
  showScreen('onboarding');
}

/** Global keyboard shortcuts (08-ui-spec.md §13): Ctrl+Shift+F, Escape,
 *  Ctrl+±/0, and the copy/paste bindings of workplan L26 (Ctrl+C, Ctrl+V).
 *
 *  Все команды регистрируются в общеклиентском диспетчере контекстов
 *  (`lib/keymap.ts`, ADR `b420b08c`): он владеет единственной точкой перехвата
 *  `keydown` на уровне приложения. Локальный `window.addEventListener` здесь
 *  больше не заводится — это запрет ADR. Экраны и поля вместо собственных
 *  слушателей регистрируют свои контексты (`defineKeyContext` +
 *  `pushKeyContext`). */
export function initKeyboard(): void {
  // Полный реестр — к первому кадру (замечание приёмки к b2425b36): наборы
  // диалога/меню/полос/подсказок/жестов иначе регистрируются только при первом
  // открытии своего механизма, и палитра команд показывает неполный состав.
  // Повторные вызовы на местах использования остаются — регистрация идемпотентна.
  registerMechanismActions();
  // Команды экранных панелей (задача d08bb4b0): записи реестра и контексты
  // `panel-<вид>` в стеке — сочетания исполнимы, палитра видит состав панели.
  initPanelCommands();
  // Native text copies (the CM6 editor, inputs, text selections outside
  // editables) must supersede the internal thought clipboard — the same
  // "every copy displaces the previous one" rule as the system clipboard
  // (bug 731a9d16). Thought copies never fire a native copy event, so they
  // keep the snapshot.
  void import('./canvas/clipboard.js').then((m) => m.initNativeCopyTracking());
  registerGlobalActions();
  // Модальность — правило диспетчера (требование 4cf6e0b3): пока открыт
  // модальный диалог, глобальная область молчит целиком, и новой глобальной
  // команде собственная проверка `hasOpenDialog` не нужна.
  setGlobalBlockPredicate(hasOpenDialog);
  defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: globalKeyBindings() });
  installKeymap();
  // Платформа для подписей сочетаний: один запрос до первого меню/палитры,
  // чтобы на macOS сразу был `Cmd`, а не Ctrl-форма (ошибка 2029119a).
  void loadClientPlatform();
}

/**
 * Записи реестра для глобальных команд приложения (требования f806ea75,
 * 9fbc6041, c00c0439): сочетания объявлены ОДИН раз здесь, контекст их не
 * повторяет. Класс `text` — копирование/вставка мысли (в поле ввода уступают
 * нативной операции), `navigation` — поиск карты и масштаб холста (работают и
 * при фокусе в поле).
 *
 * Условия СОСТОЯНИЯ (экран, вид, поддержка копирования, текстовое выделение,
 * видимость холста) живут в `enabled` записи (требование c066e494): их видят и
 * диспетчер до `run`, и палитра для пометки «неактивно», и программный вызов
 * `runAction`. В `when` привязки остаются только условия СОБЫТИЯ — у глобальных
 * команд таких нет, поэтому `when` не задаётся.
 *
 * `Ctrl+Alt++`/`Alt+Meta++` не дублируют `Ctrl+Alt+=`/`Alt+Meta+=`: на US/RU
 * это одно физическое нажатие (`Equal`), эквивалентные сочетания в наборе реестр
 * отвергает. На раскладках с отдельной клавишей `+` (DE — `BracketRight`)
 * событие даёт `event.key === '+'`, и `keyVariants('+')` включает кандидат
 * `Equal`, поэтому `Ctrl+Alt+=` срабатывает и там — потери функциональности нет.
 * Настоящий `+` верхнего ряда приходит как `Ctrl+Alt+Shift+=`/`Alt+Shift+Meta+=`.
 * Отдельные `Add`/`Subtract` в наборе не нужны: событие NumpadAdd/NumpadSubtract
 * несёт `event.key === '+'`/`'-'`, а `keyVariants('+')` включает `Equal` —
 * `Ctrl+Alt+=`/`Ctrl+Alt+-` исполняются и с numpad (4-й круг c81342e0; раньше
 * эти формы стояли рядом и стали дублем нажатия).
 *
 * **Почему `Ctrl+Alt+…` (ошибка 029452f3).** Прежние умолчания масштаба
 * (`Ctrl+=`/`Ctrl+-`/`Ctrl+0`) совпадали с акселераторами меню Electron по
 * умолчанию (`zoomIn`/`zoomOut`/`resetZoom`): нажатие масштабировало окно, а не
 * холст. Команды Electron остаются как есть, действия клиента уведены на
 * `Ctrl+Alt+…`, а `Ctrl+=`/`Ctrl+-`/`Ctrl+0` освобождены платформе целиком —
 * алиасов у клиента нет.
 */
const GLOBAL_ACTIONS: readonly ActionDef[] = [
  {
    id: 'app.copyThought',
    titleKey: 'listActions.copy',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: ['Ctrl+C', 'Meta+C'],
    // На Дневнике/Событиях/Публикациях копирование мысли не поддерживается —
    // работает нативное копирование текста (ошибка 00275531). Видимое
    // текстовое выделение (b6690109) тоже отдаёт нажатие нативной копии.
    enabled: () =>
      workspaceWithNetwork() && supportsThoughtCopy() && !hasTextSelection(document.getSelection()),
  },
  {
    id: 'app.pasteThought',
    titleKey: 'action.app.pasteThought',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: ['Ctrl+V', 'Meta+V'],
    enabled: () => workspaceWithNetwork() && supportsThoughtCopy(),
  },
  // Прямые прыжки на экранные панели (требование 0c1e12f6, задача b2238b7c):
  // эквивалент F6 до панели + Enter, без промежуточной рамки; работают из любого
  // места, включая поля ввода (класс `navigation`), экран не переключают.
  // Клавиши зафиксированы решением заказчика 2026-11-28. Доступность — «панель
  // объявлена и не скрыта»: зоны нет на экране — нажатие не перехватывается.
  {
    id: 'panel.jump.editor',
    titleKey: 'action.panel.jump.editor',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+E', 'Shift+Meta+E'],
    enabled: () => canJumpToPanel('workspace.editor'),
  },
  {
    id: 'panel.jump.plex',
    titleKey: 'action.panel.jump.plex',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+P', 'Shift+Meta+P'],
    // «Плекс» — центральная область АКТИВНОГО экрана (своя панель у каждого).
    enabled: () => plexPanelCandidates().some(canJumpToPanel),
  },
  {
    id: 'panel.jump.feed',
    titleKey: 'action.panel.jump.feed',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+L', 'Shift+Meta+L'],
    // Лента записей — центральная панель «Дневника»; на других экранах молчит.
    enabled: () => canJumpToPanel('screen.chronicle'),
    // В палитре — только на «Дневнике»: на остальных экранах панели ленты нет
    // (решение заказчика 2026-12-05, ошибка a2163636).
    paletteScreens: ['chronicle'],
  },
  {
    id: 'panel.jump.search',
    titleKey: 'action.panel.jump.search',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+F', 'Shift+Meta+F'],
    // Прежняя клавиша поиска, доработанная до прыжка: строка поиска есть на
    // «Карте» (§15.1) и на «Таймлапсе» (волна 22, ошибка 9270fbc6); скрытие
    // зоны карты видит `canJumpToPanel`. Обработчик ветвится по активному виду.
    enabled: searchRowAvailable,
    // Строка поиска есть на «Карте» и «Таймлапсе»; на остальных экранах
    // команды в палитре нет (решение оркестратора 2026-12-05, ошибка a2163636;
    // «Таймлапс» добавлен волной 22). Сочетание не меняется.
    paletteScreens: ['map', 'timelapse'],
  },
  {
    // Свободный ввод на карте (задача 06c04fd7, требование b2ac6837, ADR
    // eb39f13f): печатное нажатие вне полей ввода и открытых слоёв открывает
    // строку поиска и начинает новый запрос. Сочетания у действия нет —
    // совпадение решает предикат события (привязка `predicateBinding`), поэтому
    // `defaultChords: []` (ADR fc1f92c9). В палитру не входит (`palette: false`)
    // и в редактор сочетаний не входит (не объявлено в `EDITOR_GROUP_DEFS`):
    // это клавиатурный механизм, а не команда с назначаемой клавишей.
    // Класс `text`: при фокусе в поле ввода действие уступает нативному вводу —
    // единственная точка проверки цели (`isEditableTarget`) в диспетчере.
    id: 'map.freeInput',
    titleKey: 'action.map.freeInput',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: [],
    palette: false,
    enabled: mapSearchRowAvailable,
  },
  {
    // Свободный ввод на таймлапсе (волна 22, ошибка 9270fbc6): та же форма
    // клавиатурного механизма, что у `map.freeInput`, отдельная запись реестра
    // (арбитраж волны 22: `map.freeInput` не переиспользуется). Печатное
    // нажатие на активном виде «Таймлапс» вне полей и открытых слоёв заменяет
    // текст строки поиска нажатым символом; воспроизведение ввод не блокирует.
    // Класс `text` — в поле ввода печать остаётся нативной.
    id: 'timelapse.freeInput',
    titleKey: 'action.timelapse.freeInput',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: [],
    palette: false,
    enabled: timelapseSearchRowAvailable,
  },
  {
    id: 'panel.jump.filters',
    titleKey: 'action.panel.jump.filters',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+O'],
    // Прежняя клавиша отборов: теперь ПРЫЖОК (скрытую панель показать и войти),
    // toggle-свёртка снята решением заказчика 2026-11-28.
    enabled: filterPanelsJumpAvailable,
    // Панели отборов есть на «Структурах», «Дневнике» и «Событиях»; на карте и
    // «Публикациях» команды в палитре нет (решение заказчика 2026-12-05,
    // ошибка a2163636).
    paletteScreens: ['structures', 'chronicle', 'activity'],
  },
  // Переходы к комментарию и дневнику ТЕКУЩЕЙ мысли (задача fd1ed139, решение
  // заказчика 2026-12-06): частые операции редактора, работают с любой экранной
  // панели и из полей ввода — как `panel.jump.*` (класс `navigation`).
  // `paletteScreens` не задаётся: адресат есть на любом экране. Сочетания
  // зафиксированы решением заказчика, буквы проверены предполётом.
  {
    id: 'thought.jumpToComment',
    titleKey: 'action.thought.jumpToComment',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+M', 'Shift+Meta+M'],
    // Адресат — текущая мысль вида (единый резолвер команд мысли, fd1ed139 п. 2).
    enabled: () => currentThoughtIdForView() !== null,
    unavailableHintKey: 'commandPalette.needsThought',
  },
  {
    id: 'thought.jumpToDiary',
    titleKey: 'action.thought.jumpToDiary',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+D', 'Shift+Meta+D'],
    enabled: () => currentThoughtIdForView() !== null,
    unavailableHintKey: 'commandPalette.needsThought',
  },
  {
    id: 'canvas.zoomIn',
    titleKey: 'action.canvas.zoomIn',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: [
      'Ctrl+Alt+=',
      'Ctrl+Alt+Shift+=',
      'Alt+Meta+=',
      'Alt+Shift+Meta+=',
    ],
    // Только при РЕАЛЬНО ВИДИМОМ холсте (ошибка 63967c21).
    enabled: canvasZoomAvailable,
  },
  {
    id: 'canvas.zoomOut',
    titleKey: 'action.canvas.zoomOut',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Alt+-', 'Alt+Meta+-'],
    enabled: canvasZoomAvailable,
  },
  {
    id: 'canvas.zoomReset',
    titleKey: 'action.canvas.zoomReset',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Alt+0', 'Alt+Meta+0'],
    enabled: canvasZoomAvailable,
  },
  // Панельное дерево рабочего стола (ТП 5, ADR 5480424c, требование b69d1740):
  // F6/Shift+F6 — действия навигационного класса, работают и в поле ввода.
  // Сочетания — из пакета конвенций (ТП ea469a22), не из привязки; переход
  // исполняет `panel-nav.ts`, панели объявляет экран.
  {
    id: 'panel.next',
    titleKey: 'action.panel.next',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['F6'],
    // На экране без объявленных панелей F6 не перехватывается (и палитра
    // показывает действие неактивным), требование dbd411e1. В режиме правки
    // комментария F6 молчит — собственные назначения поля (требование
    // b8a8420f, задача 155b521c): предикат по корню поля-комментария, не по
    // `.cm-content` (строка задачи и вложенные редакторы сохраняют F6).
    enabled: () => hasPanels() && !isCommentFieldEditing(),
  },
  {
    id: 'panel.prev',
    titleKey: 'action.panel.prev',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Shift+F6'],
    enabled: () => hasPanels() && !isCommentFieldEditing(),
  },
  // Закрытие активной вкладки сети (требование 837badde, задача 1dce11fd):
  // Ctrl+W — глобальное действие, всегда с подтверждением (модальный диалог,
  // Enter — да, Escape — нет). Класс `navigation`: закрытие вкладки не текстовая
  // операция и срабатывает в любом поле (в Electron нативного Ctrl+W нет).
  {
    id: 'tabs.closeCurrent',
    titleKey: 'action.tabs.closeCurrent',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+W', 'Meta+W'],
    enabled: () => store.state.screen === 'workspace' && store.state.activeTabId !== null,
  },
  // Цикл табов открытых сетей (требование d62078ac, задача 7cf99a14):
  // Ctrl+Tab/Ctrl+Shift+Tab — глобальные навигационные действия, работают в
  // любой панели и в поле ввода. Сети «главнее» локальных контейнеров
  // (прежняя конвенция «Ctrl+Tab — вкладки редактора» отменена решением
  // заказчика 2026-11-28). Табов меньше двух — не перехватывается (`enabled`).
  {
    id: 'tabs.network.next',
    titleKey: 'action.tabs.networkNext',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Tab'],
    enabled: networkTabsCyclingAvailable,
  },
  {
    id: 'tabs.network.prev',
    titleKey: 'action.tabs.networkPrev',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Shift+Tab'],
    enabled: networkTabsCyclingAvailable,
  },
  // Редактор сочетаний клавиш (требование e7ff92ad, задача 23dc28a6): умолчание
  // `Ctrl+F2` из пакета конвенций (ТП ea469a22), класс `navigation` — работает и
  // при фокусе в поле ввода. Доступно с любого экрана, поэтому `enabled` не
  // задаётся; модальность (при открытом диалоге действие молчит) — правило
  // диспетчера глобальной области (требование 4cf6e0b3).
  {
    id: 'app.shortcutEditor',
    titleKey: 'action.app.shortcutEditor',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+F2'],
  },
  // Переходы по экранам рабочего стола и настройки (задача 70d8105d): умолчания
  // пакета конвенций `ad2229fd` — виды workspace `Alt+Shift+1..5` (как в пакете),
  // «Таймлапс» — `Alt+Shift+6` (задача f94af44b: новые виды продолжают ряд,
  // умолчания видов 1..5 не переименовываются), настройки
  // `Ctrl+,`. Класс `navigation` — работают и при фокусе в поле ввода. Названия —
  // собственные ключи `action.screen.*` («Открыть …», задача ff5ce798): голое имя
  // экрана в палитре не говорит, что команда его открывает; подписи закладок
  // видов (`workspace.view.*`) от этого не меняются.
  {
    id: 'screen.map',
    titleKey: 'action.screen.map',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+1'],
    enabled: () => store.state.screen === 'workspace',
  },
  {
    id: 'screen.structures',
    titleKey: 'action.screen.structures',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+2'],
    enabled: () => store.state.screen === 'workspace',
  },
  {
    id: 'screen.chronicle',
    titleKey: 'action.screen.chronicle',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+3'],
    enabled: () => store.state.screen === 'workspace',
  },
  {
    id: 'screen.publications',
    titleKey: 'action.screen.publications',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+4'],
    enabled: () => store.state.screen === 'workspace',
  },
  {
    id: 'screen.activity',
    titleKey: 'action.screen.activity',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+5'],
    enabled: () => store.state.screen === 'workspace',
  },
  // «Таймлапс» (задача f94af44b, требование 7c98ebca): новый вид рабочего стола,
  // умолчание — продолжение ряда `Alt+Shift+6` (пакет конвенций `ad2229fd` не
  // меняет умолчания видов 1..5 — они уже розданы пользователям).
  {
    id: 'screen.timelapse',
    titleKey: 'action.screen.timelapse',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Alt+Shift+6'],
    enabled: () => store.state.screen === 'workspace',
  },
  {
    id: 'app.settings',
    titleKey: 'userMenu.settings',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+,', 'Meta+,'],
    enabled: () => store.state.networkId !== null,
  },
  // Палитра команд (ТП 1f6dd64f, задача b2425b36): умолчание пакета конвенций
  // `ad2229fd`, класс `navigation` — работает и при фокусе в поле ввода
  // (требование c00c0439); под модальным диалогом молчит по общему правилу
  // диспетчера (требование 4cf6e0b3), своей проверки у действия нет.
  {
    id: 'app.commandPalette',
    titleKey: 'action.app.commandPalette',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+F1'],
  },
  // Скриншот окна (волна 26, задача 9ad1ea8d; решение заказчика 28.12.2026):
  // умолчание Ctrl+F3 продолжает ряд глобальных F-клавиш (Ctrl+F1 палитра,
  // Ctrl+F2 редактор сочетаний). Класс `navigation` — работает и при фокусе в
  // поле ввода; доступно на любом экране и без открытой сети, пока не идёт
  // снимок и таймлапс не пишет/не сохраняет ролик. Модальность — общее правило
  // диспетчера (4cf6e0b3), своей проверки у действия нет.
  {
    id: 'app.screenshot',
    titleKey: 'action.app.screenshot',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+F3'],
    enabled: () => screenshotCommandAvailable(),
  },
];

/**
 * Alt+цифры: вкладка активного контейнера по фокусу (требование 31980c9d,
 * задача 7cf99a14). Область — контекст контейнеров (`lib/tab-containers.ts`):
 * привязки живут там и работают, только пока фокус внутри зарегистрированного
 * контейнера. Класса нет (он только у глобальных); `enabled` — «в контейнере
 * под фокусом больше одной вкладки»: палитра и диспетчер видят одно правило.
 * `Alt+9` — последняя вкладка набора (синоним номера при наборе меньше девяти).
 */
const TAB_CONTAINER_ACTIONS: readonly ActionDef[] = Array.from(
  { length: TAB_CONTAINER_SLOTS },
  (_, slot): ActionDef => ({
    id: `tabs.container.${slot + 1}`,
    titleKey:
      slot === TAB_CONTAINER_SLOTS - 1
        ? 'action.tabs.containerLast'
        : `action.tabs.container${slot + 1}`,
    scopeTitleKey: 'action.scope.tabContainer',
    scope: TAB_CONTAINER_CONTEXT_ID,
    defaultChords: [`Alt+${slot + 1}`],
    enabled: hasFocusedTabContainerWithTabs,
  }),
);

/** Есть ли что переключать: две и более вкладок сети на рабочем столе. */
function networkTabsCyclingAvailable(): boolean {
  return store.state.screen === 'workspace' && store.state.tabs.length >= 2;
}

/**
 * Переключение вида рабочего стола действием реестра (задача 70d8105d).
 * `false` — не рабочий стол: нажатие остаётся свободным, как у закладок в
 * недоступном экране.
 */
function switchWorkspaceView(view: WorkspaceView): boolean {
  if (store.state.screen !== 'workspace') return false;
  setActiveView(view);
  return true;
}

/** Рабочий стол с открытой сетью — общая часть условий копирования/вставки. */
function workspaceWithNetwork(): boolean {
  return store.state.screen === 'workspace' && store.state.networkId !== null;
}

/**
 * Строка поиска вида «Карта мыслей» доступна: активный экран — «Карта», зона
 * объявлена и не скрыта. Одно условие для прыжка `Ctrl+Shift+F` и свободного
 * ввода (задача 06c04fd7): обе команды адресуют одну и ту же строку.
 */
function mapSearchRowAvailable(): boolean {
  return (
    store.state.screen === 'workspace' &&
    store.state.activeView === 'map' &&
    canJumpToPanel('workspace.search')
  );
}

/**
 * Строка поиска вида «Таймлапс» доступна: активный рабочий стол и вид
 * «Таймлапс» (волна 22, ошибка 9270fbc6). Своей F6-панели у строки пока нет —
 * фокус ставит действие `panel.jump.search`.
 */
function timelapseSearchRowAvailable(): boolean {
  return store.state.screen === 'workspace' && store.state.activeView === 'timelapse';
}

/**
 * Строка поиска активного вида: «Карта» или «Таймлапс» — условие доступности
 * прыжка `Ctrl+Shift+F` (волна 22). Свободный ввод по-прежнему ветвится по
 * виду своими записями (`map.freeInput` / `timelapse.freeInput`).
 */
function searchRowAvailable(): boolean {
  return mapSearchRowAvailable() || timelapseSearchRowAvailable();
}

/** Регистрирует глобальные действия в реестре (идемпотентно). */
function registerGlobalActions(): void {
  defineActions(GLOBAL_ACTIONS);
  // Вкладки активного контейнера (Alt+цифры): записи регистрируются вместе с
  // глобальными — модель, локали и занятость проверяет общий реестр.
  defineActions(TAB_CONTAINER_ACTIONS);
  // Панельный уровень: действия объявлены рядом с модулем панелей (там же их
  // привязки), но регистрируются вместе с остальными глобальными действиями —
  // модальность, класс `navigation` и локали проверяет общая модель реестра.
  defineActions(PANEL_ACTION_DEFS);
}

/** Привязки глобального контекста: команды уровня приложения. Сочетания берутся
 *  из реестра (`binding`), поэтому один обработчик обслуживает все варианты
 *  действия. Условия состояния записи проверяет диспетчер через `enabled` ДО
 *  `run` (требование c066e494), правила модальности и классов
 *  (`text`/`navigation`) — тоже он (4cf6e0b3, c00c0439); в обработчиках этих
 *  проверок нет. `when` у глобальных команд не задаётся: условий события нет. */
function globalKeyBindings(): KeyBindingDef[] {
  return [
    // Copy / paste of thoughts (workplan L26). В полях ввода и CM6 действует
    // нативная операция — класс `text` отдаёт её диспетчер; доступность по
    // состоянию (экран, поддержка копирования, текстовое выделение) — в
    // `enabled` записей.
    binding('app.copyThought', () => {
      void globalCopy(currentThoughtCopyTarget());
      return true;
    }),
    binding('app.pasteThought', () => {
      void globalPaste(currentThoughtPasteTarget());
      return true;
    }),
    // Прямые прыжки на экранные панели (требование 0c1e12f6, задача b2238b7c):
    // вход — `jumpToPanel` тем же путём, что F6+Enter; `false` — панели нет
    // (нажатие не съедено), доступность дублирует `enabled` записей.
    binding('panel.jump.editor', () => jumpToPanel('workspace.editor')),
    binding('panel.jump.plex', () => jumpToPlex()),
    binding('panel.jump.feed', () => jumpToPanel('screen.chronicle')),
    // Ctrl+Shift+F — прыжок в строку поиска активного вида (волна 22, ошибка
    // 9270fbc6): на карте прежний вход в панель `workspace.search` с фокуса в
    // поле (`tabFirst` → `firstFocusable`; текст сохраняется; закрытие — Esc/клик
    // вне, задача 4c1d1fa6); на таймлапсе — фокус строки и переоткрытие
    // подсказок при непустом запросе (своей F6-панели у строки нет, панельный
    // уровень снимаем сами).
    binding('panel.jump.search', () => {
      if (store.state.activeView === 'timelapse') {
        resetPanelLevel();
        return focusTimelapseSearch();
      }
      return jumpToPanel('workspace.search', 'tabFirst');
    }),
    // Прежний Ctrl+Shift+O — прыжок в отборы: скрытую панель показать и войти.
    binding('panel.jump.filters', () => jumpToFilterPanels()),
    // Переходы к комментарию/дневнику ТЕКУЩЕЙ мысли (задача fd1ed139, п. 1–5
    // DoD): панельный уровень F6 снимается тем же путём, что в `jumpToPanel`
    // (иначе рамка панели перехватывает Enter); `false` — текущей мысли нет,
    // нажатие не съедено (доступность дублирует `enabled` записей).
    binding('thought.jumpToComment', () => {
      const id = currentThoughtIdForView();
      if (id === null) return false;
      resetPanelLevel();
      revealThoughtCommentInEditor(id);
      return true;
    }),
    binding('thought.jumpToDiary', () => {
      const id = currentThoughtIdForView();
      if (id === null) return false;
      resetPanelLevel();
      revealThoughtDiaryInEditor(id);
      return true;
    }),
    // Canvas zoom (L9): '='/'+' (both main-row layouts), numpad 'Add';
    // '-'/'Subtract'; '0' resets. Доступность «холст реально виден» — в
    // `enabled` записей (`canvasZoomAvailable`, ошибка 63967c21).
    binding('canvas.zoomIn', () => {
      applyCanvasZoom('in');
      return true;
    }),
    binding('canvas.zoomOut', () => {
      applyCanvasZoom('out');
      return true;
    }),
    binding('canvas.zoomReset', () => {
      applyCanvasZoom('reset');
      return true;
    }),
    // Панельное дерево (требование b69d1740): переход по панелям. `false` —
    // панелей нет, нажатие не обработано; предикат доступности — `enabled`.
    binding('panel.next', () => nextPanel()),
    binding('panel.prev', () => prevPanel()),
    // Ctrl+W — закрытие активной вкладки с подтверждением (требование 837badde).
    // `false` — вкладки нет, нажатие не обработано; доступность — в `enabled`.
    binding('tabs.closeCurrent', () => requestCloseActiveTab()),
    // Ctrl+Tab/Ctrl+Shift+Tab — цикл табов открытых сетей (требование d62078ac).
    // `false` — табов меньше двух, нажатие не перехвачено (дублирует `enabled`
    // для программного вызова; обработчик не проверяет модальность — её даёт
    // диспетчер глобальной области).
    binding('tabs.network.next', () => cycleNetworkTab(1)),
    binding('tabs.network.prev', () => cycleNetworkTab(-1)),
    // Ctrl+F2 — редактор сочетаний клавиш (требование e7ff92ad, задача
    // 23dc28a6): единственный путь открытия по клавише — действие реестра.
    // `openShortcutEditor` — публичный вход модуля, здесь вызывается без id.
    binding('app.shortcutEditor', () => {
      openShortcutEditor();
      return true;
    }),
    // Переходы по экранам (задача 70d8105d): тот же вход, что у закладок вида
    // (`setActiveView`), `false` вне рабочего стола — нажатие не съедено.
    binding('screen.map', () => switchWorkspaceView('map')),
    binding('screen.structures', () => switchWorkspaceView('structures')),
    binding('screen.chronicle', () => switchWorkspaceView('chronicle')),
    binding('screen.timelapse', () => switchWorkspaceView('timelapse')),
    binding('screen.publications', () => switchWorkspaceView('publications')),
    binding('screen.activity', () => switchWorkspaceView('activity')),
    // Ctrl+, — «Все настройки» (раздел «Пользователь»), тот же вход, что у меню
    // пользователя; без открытой сети диалог бессмысленен (все разделы — сетевые).
    binding('app.settings', () => {
      if (store.state.networkId === null) return false;
      showSettingsDialog('user');
      return true;
    }),
    // Ctrl+F1 — палитра команд (задача b2425b36): действие по id исполняет
    // диспетчер (`runAction`), своего исполнения у палитры нет.
    binding('app.commandPalette', () => {
      // Состав палитры — поверхность навигационного ядра, владелец каретки
      // (ревизия 2026-12-03, карточка b2425b36, ошибка 908ab828): видимость и
      // монтаж поверхностей (редактор на плексе, вкладка «Основное») состав не
      // задают, иначе чужие команды снова утекают в палитру.
      openCommandPalette({
        panel: paletteSurfaceFor(
          activePanel(),
          store.state.activeView,
          store.state.screen === 'workspace',
        ),
      });
      return true;
    }),
    // Ctrl+F3 — скриншот окна (волна 26, задача 9ad1ea8d): один вход для
    // сочетания, палитры и меню «Мыслесеть» (`takeWindowScreenshot`). Доступность
    // (single-flight и запись ролика) — `enabled` записи, модальность — диспетчер.
    binding('app.screenshot', () => takeWindowScreenshot()),
    // Свободный ввод на карте (задача 06c04fd7, требование b2ac6837, ADR
    // eb39f13f): совпадение — предикат печатного нажатия, сочетания у действия
    // нет. Стоит последним: настоящие сочетания глобальных команд выигрывают у
    // символа. `when` — только условия события: открытый всплывающий слой
    // (меню, поповер, подсказка, лупа, диалог) забирает нажатие себе; модальность,
    // `enabled` (карта + строка поиска) и класс `text` проверяет диспетчер.
    // Видимая панель поиска нажатие НЕ забирает (подпункт требования b2ac6837
    // «панель открыта, фокус вне поля — новый запрос», блокер 2026-12-10):
    // печать в поле или поле-выбор панели уступает нативному вводу по классу
    // `text` (`isEditableTarget`), всё остальное — новый запрос.
    predicateBinding(
      'map.freeInput',
      isPrintableKeyEvent,
      (event) => typeIntoSearch(event.key),
      () => !hasOpenKeyOverlay(),
    ),
    // Свободный ввод на таймлапсе (волна 22, ошибка 9270fbc6): та же форма
    // предикатной привязки, что у `map.freeInput`; `enabled` записи разводит
    // виды (карта/таймлапс), `when` отсекает открытые всплывающие слои,
    // модальность и класс `text` проверяет диспетчер.
    predicateBinding(
      'timelapse.freeInput',
      isPrintableKeyEvent,
      (event) => typeIntoTimelapseSearch(event.key),
      () => !hasOpenKeyOverlay(),
    ),
    // Тестовый шов GUI-стенда (задача c81342e0): обработчик действия без
    // сочетания. Привязка без набора — это ровно то, что проверяет сценарий:
    // клавиатура молчит, `runAction` из палитры исполняет. В production-сборке
    // ветка статически ложна (как и регистрация записи в `main.ts`).
    ...(isTestBuild()
      ? [
          binding('app.probeChordless', () => {
            openShortcutEditor();
            return true;
          }),
        ]
      : []),
  ];
}

/** Виды, где вообще поддерживается копирование/вставка МЫСЛИ (ошибка
 *  00275531): карта и структуры. На Дневнике, Событиях и Публикациях мысль не
 *  копируется — Ctrl+C/V отдаются нативному копированию текста. */
function supportsThoughtCopy(): boolean {
  const view = store.state.activeView;
  return view === 'map' || view === 'structures';
}

/** Масштаб рабочей области реально доступен для взаимодействия (ошибки
 *  63967c21, 1a3a476e, e1336b58): рабочий стол, вид с масштабируемым полотном
 *  («Карта» или «Структуры» — обе поверхности рисуются от одного `canvasZoom`)
 *  и ни одного перекрытия поверх него. Перекрытия — ровно те, что накрывают
 *  полотно в `screens/workspace.ts`: сеть без доступа
 *  (`.workspace-placeholder`, `inaccessibleTabIds`) и панель выбора сети
 *  (`.workspace-picker`, `pickerOpen`); оба — `position: absolute; inset: 0`
 *  с непрозрачным фоном, то есть полотно под ними не видно. Плюс открытый
 *  модальный диалог (`hasOpenDialog`): его подложка `.dialog-backdrop`
 *  полупрозрачна — полотно «видно», но взаимодействие модально заблокировано,
 *  поэтому команды масштаба обязаны молчать (ошибка 1a3a476e). Раскладка
 *  полотно не скрывает: позиция редактора его только сужает, доли зон
 *  (`canvas_layout`) — внутренние границы. Команды масштаба не должны
 *  срабатывать «невидимо» — тот же класс, что ошибка 00275531 (команда по
 *  состоянию чужого вида). */
function canvasZoomAvailable(): boolean {
  const st = store.state;
  if (st.screen !== 'workspace') return false;
  if (st.activeView !== 'map' && st.activeView !== 'structures') return false;
  if (st.pickerOpen) return false;
  if (hasOpenDialog()) return false;
  const tabId = st.activeTabId;
  return !(tabId !== null && st.inaccessibleTabIds.has(tabId));
}

/**
 * Кандидаты «плекса» — центральной области активного экрана (требование
 * 0c1e12f6, задача b2238b7c). У каждого экрана своя панель, у «Публикаций»
 * центральных областей две: открытый документ и библиотека под ним.
 */
function plexPanelCandidates(): readonly PanelId[] {
  switch (store.state.activeView) {
    case 'map':
      return ['workspace.canvas'];
    case 'structures':
      return ['screen.structures'];
    case 'chronicle':
      return ['screen.chronicle'];
    case 'timelapse':
      return ['screen.timelapse'];
    case 'activity':
      return ['screen.activity'];
    case 'publications':
      return ['screen.publications.reader', 'screen.publications'];
    default:
      return [];
  }
}

/** Прыжок в центральную область активного экрана; `false` — зоны на экране нет. */
function jumpToPlex(): boolean {
  for (const id of plexPanelCandidates()) {
    if (jumpToPanel(id)) return true;
  }
  return false;
}

/** Цель Ctrl+C: на карте — курсор/фокус холста, в структурах — выделенная на
 *  экране мысль (источник вида {@link screenThoughtSource}), иначе `null`. */
function currentThoughtCopyTarget(): string | null {
  const view = store.state.activeView;
  return resolveThoughtCopyTarget({
    view,
    screenId: screenThoughtSource(view)?.() ?? null,
    cursorId: getCanvasCursor(),
    focusId: store.state.focus?.focused.id ?? null,
  });
}

/** Цель Ctrl+V: на карте — прежнее правило (одноэлементное выделение → курсор →
 *  фокус), в структурах — выделенная на экране мысль, иначе `null`. */
function currentThoughtPasteTarget(): string | null {
  const view = store.state.activeView;
  if (view !== 'map') return screenThoughtSource(view)?.() ?? null;
  const selection = store.state.selection;
  if (selection.length === 1 && selection[0] !== undefined) return selection[0];
  if (selection.length === 0) return getCanvasCursor() ?? store.state.focus?.focused.id ?? null;
  return store.state.focus?.focused.id ?? null;
}

/** Ctrl+C: copy the thought under the dashed cursor frame on the canvas, or —
 *  when no cursor is active — the focused thought. The cursor is updated
 *  synchronously by the cloud click handler, while `store.state.focus.focused`
 *  is only refreshed when `setFocus` runs (single-click only sets
 *  `editorTarget`), so the cursor is the reliable "what the user actually
 *  clicked" signal.
 *
 *  The selection panel is NEVER a source for Ctrl+C (bug 627a0822: with a
 *  non-empty panel the shortcut used to copy the whole panel instead of the
 *  clicked thought, and a later Ctrl+V in a comment editor pasted references
 *  to every panel thought). Copying the panel's thoughts is available only
 *  through the «Скопировать мысли» command of the panel's «Действия» menu —
 *  deliberately without a hotkey. Every thought copy also mirrors the copied
 *  thoughts' wiki-links into the system clipboard (bug 290a50c0). Always
 *  returns a visible notice — silent failures (no focus, fetch error) were
 *  reported as "Ctrl+C does nothing at all" and the user had no way to tell
 *  whether the handler even fired. */
async function globalCopy(targetId: string | null): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  if (targetId === null) {
    notice(t('app.notSelectedThoughtKopirovaniyaSelectThought'));
    return;
  }
  const { buildSingleThoughtSnapshot } = await import('./canvas/clipboard.js');
  try {
    const thought = await etn.thoughts.get(networkId, targetId);
    const { makeSelectionSnapshotDeps } = await import('./selection/selection.js');
    await buildSingleThoughtSnapshot(thought, makeSelectionSnapshotDeps(networkId));
    notice(t('app.skopirovano', thought.title));
  } catch (err) {
    errorDialog(t('listActions.copy'), err);
  }
}

/** Ctrl+V: paste the clipboard under the cloud with the dashed cursor frame
 *  on the canvas, or read the system clipboard's text and apply the "paste
 *  text into cloud" rules. Same cursor-over-focus rule as `globalCopy`: the
 *  cursor is the click-synchronous "where does the new content go" signal,
 *  while the editor focus may still point at a previously focused thought.
 *  With multiple thoughts selected we fall back to the canvas focus. */
async function globalPaste(targetId: string | null): Promise<void> {
  if (targetId === null) {
    notice(t('app.notSelectedThoughtPasteKlikniteThought'));
    return;
  }
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { pasteThoughtsTo, hasClipboard, pasteTextToCloud, systemClipboardHasThoughts } =
    await import('./canvas/clipboard.js');
  // Bug 290a50c0: the internal snapshot is only valid while the system
  // clipboard still holds the wiki-links our copy wrote there. When another
  // program (or a native text copy) has overwritten the buffer since, the
  // snapshot is stale — paste the system text by the §4.3.4 rules instead,
  // exactly as when there is no snapshot at all.
  if (hasClipboard() && (await systemClipboardHasThoughts())) {
    await pasteThoughtsTo(targetId);
    scheduleRefresh(LOCAL_CAUSE);
    return;
  }
  // Snapshot absent or stale — the system clipboard text wins (paste into
  // cloud by the §4.3.4 text rules).
  try {
    const text = await navigator.clipboard.readText();
    if (text.trim() === '') return;
    await pasteTextToCloud(text, targetId);
    scheduleRefresh(LOCAL_CAUSE);
  } catch (err) {
    // Clipboard read denied or unavailable — surface the error so the user
    // isn't left wondering why nothing happened.
    notice(t('app.notSucceededReadSistemnyyBufer', errText(err)), 'error');
  }
}

/** Test seam: the global Ctrl+C handler and its target resolver. Guards the
 *  regression of bug 627a0822 — Ctrl+C must copy the cursor/focus thought even
 *  while the selection panel holds thoughts, never the panel's contents — and
 *  of bug 00275531 — on the structures screen it copies the screen selection.
 *  `globalKeyBindings` + `canvasZoomAvailable` guard bug 63967c21 — the canvas zoom
 *  commands must not fire while the canvas is hidden (another view or an
 *  opaque overlay). */
export const appInternals = {
  globalCopy,
  currentThoughtCopyTarget,
  canvasZoomAvailable,
  globalKeyBindings,
  registerGlobalActions,
  /** Окно локального дебаунса `scheduleRefresh` (read-only для тестов). */
  refreshDebounceMs: REFRESH_DEBOUNCE_MS,
};
