/**
 * Canvas engine (H4/H5): virtualized grid zones, thought clouds, the focus
 * cloud, ellipses and drag gestures (08-ui-spec.md §2.1–2.3, 09-scenarios.md
 * B1/C4).
 *
 * - Four areas: parents (top-left), siblings (top-right), focus row (center),
 *   children (bottom, full width). Grid zones are virtualized (visible window +
 *   overscan inside a CSS grid over a full-height spacer, §2.1.1, §2.5).
 * - A cloud is: icon square + clamped title (1–3 lines, `…`, full text in the
 *   tooltip) + indicators row (📝/📅/📎) + top/bottom ellipses (§2.2).
 * - The focus cloud has a variable width and up to 3 title lines (§2.2.2).
 * - Cloud colors/styles come from the thought (own values win) falling back to
 *   the thought type catalogue; inactive thoughts are dimmed (§2.2).
 * - Single click on a thought cloud opens it in the editor and lights its halo
 *   (§2.2.4); double click focuses it (B1). Keyboard navigation over the map —
 *   arrows/Home/End cursor frame, Enter/Ctrl+Enter, Alt+Left/Right manual
 *   reorder (§2.9, kbd-nav.ts). Dragging from an ellipse: dropped on
 *   another thought → direct link (C4); otherwise → add-thought dialog (H14
 *   registers the opener via {@link setAddDialogOpener}).
 * - Indicator counts load lazily per visible cloud and are cached; realtime
 *   comment/attachment events invalidate the cache.
 */

import { THOUGHT_RESOLVE_MAX_IDS } from '@etn/shared';
import type { FocusEdge, FocusNeighbor, FocusResponse, ThoughtRef } from '@etn/shared';

import { focusFromUi, scheduleRefresh } from '../app.js';
import { openThoughtInEditor } from '../editor/editor.js';
import { currentThoughtId } from '../history.js';
import { clear, div, el, errText, setTooltip, span } from '../lib/dom.js';
import { errorState, loadingState } from '../lib/ui/empty-state.js';
import { t } from '../lib/i18n.js';
import { resolveEffectiveCanvasLinkFilter } from '../lib/effective-link-filter.js';
import { takeFocusOrigin } from '../lib/focus-origin.js';
import { etn } from '../lib/etn.js';
import { ensureLink, throwOnFailures } from '../lib/link-ops.js';
import { holderNameByUserId as resolveLockHolderName } from '../lib/lock-cache.js';
import {
  closeHoverPreview,
  markAttachmentsPreview,
  markChronoPreview,
  markCommentPreview,
  markNeighborsPreview,
  markThoughtCommentPreview,
  registerHoverPreviewResolver,
  type HoverPreviewContent,
} from '../lib/hover-preview.js';
import { svgIcon } from '../lib/ui/icon.js';
import { notice } from '../lib/notice.js';
import { measureSegment, segmentStart } from '../lib/slow-segment.js';
// Канон стиля/значка облачка и отложенный одиночный клик живут в общей
// фабрике (задача b28ab6d6): облачка холста собирает `createThoughtCloud`,
// `deferSingleClick`/`SINGLE_CLICK_DELAY_MS` реэкспортируются для
// совместимости.
import {
  createThoughtCloud,
  deferSingleClick,
  SINGLE_CLICK_DELAY_MS,
} from '../lib/thought-cloud.js';
import {
  anchorOffset,
  CLOUD_TITLE_LINES_MIN,
  cloudGeom,
  cloudHeight,
  neighborsDirForEllipse,
  neighborsPreviewBounds,
  neighborsPreviewHeading,
  shortenCompoundName,
  sortRefsByTitle,
  ZONE_ANCHOR_BY_DIR,
  zoneContentWidth,
  zoneCountTextColor,
} from '../lib/pure.js';
import {
  createZonePaging,
  isNearBottom,
  planZoneReconcile,
  shouldLoadMore,
  zoneCountLabel,
  ZONE_PAGE_SIZE,
  type ZonePagingCounters,
} from '../lib/zone-paging.js';
import {
  collectZonePages,
  EMPTY_ZONE_BULK,
  type ZoneBulkMode,
  type ZoneBulkSnapshot,
} from './zone-bulk.js';
import { notifyPropertyValuesRefreshed } from '../lib/property-values-refresh.js';
import {
  LABEL_OPACITY,
  currentLayerColors,
  effectiveLayerStripe,
  layerLabelView,
} from '../lib/layer-colors.js';
import { subscribeWallpaper } from '../lib/wallpaper-state.js';
import { CANVAS_COLOR_ATTR, WALLPAPER_ATTR } from './wallpaper.js';
import { logUiEvent } from '../lib/ui-log.js';
import { store } from '../state.js';
import {
  releaseCloudIndicatorInterest,
  setCloudIndicatorInterest,
} from '../lib/cloud-indicators.js';
import { refreshReminderIndicators } from '../lib/reminder-indicators.js';
import {
  initLinksOverlay,
  drawLinksNow,
  setEllipseHover,
  setDragLinkLine,
  setSupplementalEdges,
  hasSupplementalEdges,
  LINK_LABEL_FONT_BASE,
} from './links.js';
import {
  captureClouds,
  finishFocusTransition,
  playFocusTransition,
  playNetworkReveal,
  prefersReducedMotion,
} from './transition.js';
import { mountAddDialog, wireZoneExternalDrops } from './add-dialog.js';
import {
  showOutOfCanvasThoughtMenu,
  showThoughtContextMenu,
  showZoneContextMenu,
} from './context-menu.js';
import { wireCloudDrag } from './drag-cloud.js';
import { initKbdNav, resetCanvasCursor, setCursor, syncCanvasCursor } from './kbd-nav.js';
import { mountZoneSplitters } from './zone-splitters.js';
import { splitterElement } from '../lib/ui/splitter.js';
import {
  activeViewUsesKeywords,
  getActiveMode as getStripActiveMode,
  getViewRunError,
  getViewRunStatus,
  hasMoreViewResult,
  invalidateViewResultForRealtime,
  isThoughtInViewResult,
  loadMoreViewResult,
  loadPersistedStrip,
  mountFilterStrip,
  onModeChange as onStripModeChange,
  onViewResultUpdated,
  renderStrip as renderFilterStrip,
  runActiveViewIfNeeded,
  setViewVisibleOffset,
  takeViewLocateTarget,
  takeViewResult,
  VIEW_PAGE_SIZE,
  type ViewResult,
} from './focus-filter-strip.js';
import { queryKeys } from '../lib/live/query-keys.js';
import { asRealtimeCause, onQueryInvalidated } from '../lib/live/query-registry.js';
import { resolveThoughtRefs } from '../lib/thought-ref-batch.js';
import { openThoughtDeleteDialog } from '../trash.js';
import {
  currentScreenPair,
  isCurrentScreenPair,
  type ScreenPair,
} from '../screens/tabs/tab-state.js';

// Канон облачка перенесён в lib/thought-cloud.ts (задача b28ab6d6): облачка
// холста (фокус и зоны) собирает `createThoughtCloud`; здесь остаётся только
// реэкспорт отложенного одиночного клика для совместимости (тесты и
// соседние модули холста).
export { deferSingleClick, SINGLE_CLICK_DELAY_MS };

/** Zone directions of the canvas (parents/siblings/children). */
export type ZoneDir = 'parents' | 'siblings' | 'children';

/** Neighbours grouped by thought id (several links may point at one thought). */
export interface ZoneEntry {
  id: string;
  links: FocusNeighbor[];
  ref: ThoughtRef | null;
  /**
   * Related titles the cloud shortens its compound name against, when the
   * entry comes from a view run result rather than a real focus neighbour
   * (08-ui-spec.md §2.2.3). The lower zone under a view shows the focus's
   * view result "with the same clouds as children" (spec 9984aa98), but its
   * thoughts may have no link to the focus at all — so they cannot be found
   * in {@link relatedTitles} (built from focus edges) and must carry the
   * focus title explicitly. Undefined for real neighbours, which keep the
   * edge-based map (regression cbb91b62).
   */
  viewResultRelated?: readonly string[];
}

/** Overlap rows rendered beyond the visible window (virtualization). */
const OVERSCAN_ROWS = 2;
/** Padding of a `.zone` in px (matches the CSS `padding: 12px`); the grid is
 *  anchored inside the zone's CONTENT box, so the padding is discounted on both
 *  axes when the anchor offset is computed. */
const ZONE_PADDING_PX = 12;
/** Minimum mouse travel before a press becomes a drag, px. */
export const DRAG_THRESHOLD_PX = 4;
/** `etn.thoughts.neighbors` limit for the Ctrl-hover ellipse preview list —
 *  same figure `selection.ts`'s `collectNeighbors` uses for the equivalent
 *  gesture (Ctrl+click an ellipse to select all neighbours). */
const NEIGHBORS_PREVIEW_LIMIT = 200;

/** Add-thought dialog context produced by an ellipse drag (H14 registers). */
export interface AddDialogContext {
  /** The thought the dragged ellipse belongs to (link anchor). */
  anchorId: string;
  /**
   * Title of the anchor itself. The «вверх/вниз к …» suffix of the dialog names
   * the CALL OWNER (08-ui-spec.md §4.1–4.2) — for an ellipse drag that is the
   * thought whose ellipse was dragged, never the focused thought (ошибка
   * c8bd4676). Supplied by the drag source; the dialog falls back to the
   * focused thought for legacy callers that do not know the anchor's name.
   */
  anchorTitle?: string;
  /** Top ellipse → new parent; bottom ellipse → new child. */
  direction: 'parent' | 'child';
}

/** Pending ellipse drag state. */
interface DragState {
  anchorId: string;
  /** Anchor's own title — carried into the add dialog (see {@link AddDialogContext}). */
  anchorTitle: string;
  direction: 'parent' | 'child';
  startX: number;
  startY: number;
  active: boolean;
  hovered: HTMLElement | null;
  /** The pressed ellipse — lights up as the drag source (`.drag-source`). */
  sourceEl: HTMLElement;
}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let host: HTMLElement | null = null;
let zones: Record<'parents' | 'siblings' | 'children', HTMLElement> | null = null;
let focusRow: HTMLElement | null = null;
let emptyEl: HTMLElement | null = null;
let focusCloudEl: HTMLElement | null = null;
/** Layer-name stripe at the left edge of the focus zone (0.6.4 §2.2a). */
let layerLabelEl: HTMLElement | null = null;
let layerLabelText: HTMLElement | null = null;
/** Change-detection key of the last painted label (skips no-op writes). */
let lastLabelKey = '';
let drag: DragState | null = null;
let suppressNextClick = false;
let addDialogOpener: ((ctx: AddDialogContext) => void) | null = null;
let redrawLinks: (() => void) | null = null;

/** Marks the next canvas click as a drag aftermath (consumed by the cloud
 *  click handler) — set by the cloud drag gesture (drag-cloud.ts). */
export function suppressNextCanvasClick(): void {
  suppressNextClick = true;
}

/** Selection click hooks (H16): Ctrl+click on clouds and ellipses. */
export interface SelectionClickHooks {
  onCloudClick(id: string): void;
  onEllipseClick(id: string, direction: 'parent' | 'child'): void;
}

let selectionHooks: SelectionClickHooks | null = null;

/** Registers the selection Ctrl+click hooks (selection module, H16). */
export function setSelectionClickHooks(next: SelectionClickHooks | null): void {
  selectionHooks = next;
}

/** Resolved metadata cache (id → ThoughtRef), persistent across focuses. */
const refCache = new Map<string, ThoughtRef>();
/**
 * Counter of evicted rendered refs. `invalidateRef`/`invalidateAllRefs` bump
 * it when they drop an entry the canvas may be showing, so a content-identical
 * focus re-fetch still triggers a repaint ({@link canvasRenderKey}); without it
 * a neighbour's new icon never reached its cloud (ошибка 1ea2d05a).
 */
let refEpoch = 0;
/**
 * Видимый набор индикаторов холста (ошибка 46bda0e8): id фокус-облачка и
 * мысли, чьи облачка СЕЙЧАС в окнах зон (виртуализация). Набор объявляется
 * общему модулю `lib/cloud-indicators.ts` — «подписка = видимость»: ушедшие
 * из окна мысли отписываются, и волна `indicatorsAll` не перечитывает историю
 * прокрутки. Данные живут в реестре запросов слоя (G5 техпроекта 269016e2).
 */
let focusIndicatorId: string | null = null;
const zoneVisibleThoughtIds = new Map<'parents' | 'siblings' | 'children', readonly string[]>();
/**
 * Вид, на котором холст объявлял набор индикаторов последним (ошибка
 * 1ae1f9b8): смена вида — событие видимости, см. store-подписчик монтирования.
 */
let lastCanvasActiveView: string | null = null;

/** Пересчитать видимый набор индикаторов холста (фокус-ряд + окна зон). */
function syncCanvasIndicatorInterest(): void {
  // Скрытый холст подписок не держит (ошибка 1ae1f9b8): «подписка = видимость»
  // — облачка не на экране («Структуры», «Хроника», «События», публикации),
  // и волна `indicatorsAll` не должна перечитывать их счётчики.
  if (store.state.activeView !== 'map') {
    releaseCloudIndicatorInterest('canvas');
    return;
  }
  const ids = new Set<string>();
  if (focusIndicatorId !== null) ids.add(focusIndicatorId);
  for (const visible of zoneVisibleThoughtIds.values()) for (const id of visible) ids.add(id);
  setCloudIndicatorInterest('canvas', ids);
}

/** Снять видимый набор холста и забыть отслеживание (teardown/пустой фокус). */
function clearCanvasIndicatorInterest(): void {
  focusIndicatorId = null;
  zoneVisibleThoughtIds.clear();
  releaseCloudIndicatorInterest('canvas');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Отписки глобальных подписок канваса (режим полосы отборов, store, lock-бейджи)
 * и `ResizeObserver` хоста. Собираются на монтировании и снимаются возвращённым
 * teardown-хендлом: без этого каждое перемонтирование рабочего пространства
 * добавляло живого слушателя, и клик по кнопке отбора запускал `render()` по
 * ВСЕМ прошлым монтированиям — N параллельных POST `views/run` (ошибка 37b713de).
 */
let stripModeUnsubscribe: (() => void) | null = null;
let storeUnsubscribe: (() => void) | null = null;
let lockBadgeUnsubscribe: (() => void) | null = null;

/**
 * Mounts the canvas into the workspace canvas host. Called by the workspace
 * builder; the canvas re-renders on every store change (focus/width/gap).
 *
 * Returns a teardown handle that releases every global subscription/observer
 * registered here. The workspace builder MUST call it before rebuilding the
 * canvas (см. `teardownWorkspace`), otherwise listeners accumulate across
 * mount cycles (ошибка 37b713de).
 */
export function mountCanvas(canvasHost: HTMLElement): () => void {
  host = canvasHost;
  // Вид на момент монтирования — стартовая точка отслеживания видимости
  // набора индикаторов (ошибка 1ae1f9b8): первый же уход с карты снимет набор.
  lastCanvasActiveView = store.state.activeView;
  // A remount (layer/view switch) may find a transition still running against
  // the previous host — drop its layers/timers before the DOM is wiped.
  finishFocusTransition();
  host.replaceChildren();
  clear(host);
  // Wire the lock-badge refresh once — `store.subscribe` is a cheap
  // pointer per render frame, and the body is gated on `lockCacheTick`
  // so unrelated store updates are O(1).
  wireLockBadgeRefresh();

  const top = div('canvas-top');
  const zoneParents = buildZone('parents');
  const zoneSiblings = buildZone('siblings');
  const zoneSplitterV = splitterElement('zone-splitter zone-splitter-v');
  top.append(zoneParents, zoneSplitterV, zoneSiblings);

  focusRow = div('canvas-focus-row');

  const zoneChildren = buildZone('children');
  // Draggable zone splitters (08-ui-spec.md §2.1): vertical inside the top
  // strip, horizontal between the focus row and the children zone.
  const zoneSplitterH = splitterElement('zone-splitter zone-splitter-h');

  const empty = div('canvas-empty');
  empty.textContent = t('canvas.noOtkrytoyNetwork');

  // Layer-name stripe (0.6.4, §2.2a): vertical text at the left edge of the
  // focus zone, non-interactive — painted over the focus band, under the
  // link overlays. Hidden on the base layer (see updateLayerLabel).
  layerLabelEl = div('layer-label');
  layerLabelText = el('span', 'layer-label-text');
  layerLabelEl.append(layerLabelText);
  layerLabelEl.setAttribute('aria-hidden', 'true');

  host.append(top, focusRow, zoneSplitterH, zoneChildren, empty, layerLabelEl);
  zones = { parents: zoneParents, siblings: zoneSiblings, children: zoneChildren };
  emptyEl = empty;
  const linksOverlay = initLinksOverlay(host);
  redrawLinks = linksOverlay.redraw;
  applyCanvasScaleVars(host);

  // Focus filter strip (task 02ba2ae7, spec 9984aa98) — sits between the
  // focus row and the children zone. It owns its own DOM and L4 state,
  // but renders the lower zone's content together with the canvas render
  // path via `getActiveMode()` + `takeViewResult()`.
  mountFilterStrip(host);
  // Wire the strip mode as a render trigger: every button click invalidates
  // the lower zone, so the canvas must repaint. The strip fires the
  // listener synchronously after persisting the new mode.
  // Keep the unsubscribe handle — the listener must not survive a remount
  // (ошибка 37b713de).
  stripModeUnsubscribe = onStripModeChange(() => {
    // Смена режима нижней зоны делает собранный полный состав негодным (блокер
    // 1 круга 2 проверки 10f61d81): пока зона показывала соседей, отбор мог
    // пересобраться, а `focusId/mode/viewId/total` такую смену не видят. Меню
    // обязано собрать состав заново.
    zoneBulkComplete.delete('children');
    // Смена отбора — полная перерисовка содержимого нижней зоны: применяем ту
    // же FLIP-технику, что и для карты (ошибка adb00b04). Снимок старой
    // раскладки снимет сам render().
    requestZoneAnimation();
    scheduleRender();
  });
  // Load the persisted strip map once per tab mount (the strip module owns
  // it). Errors are swallowed — L4 is best-effort.
  void loadPersistedStrip();
  const disposeZoneSplitters = mountZoneSplitters({
    host,
    top,
    focusRow,
    vertical: zoneSplitterV,
    horizontal: zoneSplitterH,
    onLayoutChange: updateFocusBand,
  });

  // Add-thought dialog (H14) and external file/URL drops (08-ui-spec.md §7).
  // Все три зоны проходят через ОДНУ проводку (ошибка 86939577): соседи —
  // запрещённая цель, а не «зона без обработчиков».
  mountAddDialog();
  wireZoneExternalDrops({
    parents: zoneParents,
    siblings: zoneSiblings,
    children: zoneChildren,
  });
  // Internal cloud drag-n-drop (move / link / reorder / copy) — one delegation
  // point on the canvas host; siblings are handled there as a non-target.
  wireCloudDrag(host, {
    getZoneOrder: (dir) => store.state.zoneOrder[dir],
  });
  // Keyboard navigation over the map (§2.9): arrows/Home/End/Enter — active
  // while the keyboard focus is inside the canvas host.
  initKbdNav(host);
  // A click on neither a link line nor a cloud clears the sticky link
  // selection and returns the editor to the focused thought (editorTarget=null
  // → editor follows the focus). Clicks on clouds keep their own handling —
  // a cloud click opens that thought in the editor (§2.2.4), a link-line click
  // selects the link.
  host.addEventListener('click', (event) => {
    const t = event.target as HTMLElement | null;
    const onLine = t?.closest('.link-hit, .link-line') ?? null;
    const onCloud = t?.closest('.cloud') ?? null;
    // Пустое место карты — фон зоны (сетка/пустое поле/промежуток), полоса
    // фокуса или заглушка «нет сети». Клик по этим местам (и только по ним)
    // считается ВЫБОРОМ фокусной мысли; клики по ползункам зон, строке
    // отбора и прочей оснастке холста — нет.
    //
    // Полоса фокуса (`.canvas-focus-row`) и часть промежутков карты имеют
    // `pointer-events: none` (canvas.css) — клик по ним проходит НА ХОСТ
    // `.canvas`, поэтому `event.target` равен самому хосту, а не потомку.
    // Такой клик — тоже пустое место; оснастка (кнопки `.canvas-filter-strip`,
    // ползунки `.zone-splitter`) — отдельные цели, не равные хосту, и под это
    // правило не попадает (блокер верификации 3af98e31; регресс a01e71f3 —
    // прежний обработчик сбрасывал `editorTarget` по любому клику не по
    // линии/облачку).
    const onEmptyPlace =
      t === host ||
      (t !== null &&
        (t.closest('.zone') !== null ||
          t.closest('.canvas-focus-row') !== null ||
          t.closest('.canvas-empty') !== null));
    if (onLine !== null || onCloud !== null || !onEmptyPlace) return;
    if (store.state.selectedLinkId !== null || store.state.editorTarget !== null) {
      store.update({ selectedLinkId: null, editorTarget: null });
    }
    // Клик по пустому месту = выбор фокусной мысли: курсор навигации ставится на
    // неё — как клик/Enter по облачку (§2.2.4, §2.9). Тогда открытая в редакторе
    // (фокус) и текущая совпадают, пунктир гасится (`shouldDrawCurrentFrame`),
    // остаётся одна сплошная рамка, а стрелки продолжают ход с фокуса
    // (замечание волны 6, задача 3af98e31; ADR e6d48e09).
    setCursor(store.state.focus?.focused.id ?? null);
  });

  storeUnsubscribe = store.subscribe(() => {
    if (host?.isConnected !== true) return;
    // Смена вида — событие видимости набора индикаторов (ошибка 1ae1f9b8):
    // ушли с карты — набор снимается, вернулись — объявляется заново по уже
    // отрисованным облачкам (кэш слоя патчит их синхронно). Без этого
    // скрытый холст делил подписки с «Структурами» и получал их волну.
    if (store.state.activeView !== lastCanvasActiveView) {
      lastCanvasActiveView = store.state.activeView;
      syncCanvasIndicatorInterest();
    }
    // The label follows layer/theme changes even when the canvas data itself
    // is unchanged (the fast path below skips the full rebuild).
    updateLayerLabel();
    // Счётчики зон перекрашиваются при смене темы/режима/слоя (ошибка
    // f245c5ac). Их inline-цвет считается из ЖИВЫХ токенов (`--surface` +
    // фактический фон зоны), но `positionZoneIndicators` звался только из
    // `updateFocusBand` (рендер/ресайз): после переключения светлый↔тёмный
    // плашка перекрашивалась CSS, а цвет цифр оставался от прежней темы до
    // ближайшего рендера. Тема/режим/слой в `canvasRenderKey` НЕ входят
    // намеренно — полный рендер канвы на каждый переключатель дорог и ломает
    // прокрутку зон; здесь пересчёт точечный (getComputedStyle + позиции трёх
    // индикаторов). Ключ строится по ФАКТИЧЕСКОМУ фону (`--layer-bg` либо
    // `--bg`), а не по id слоя: правка цвета активного слоя меняет фон, не
    // меняя id (блокер проверки fef9350f).
    const chromeKey = zoneChromeKey();
    if (chromeKey !== lastZoneChromeKey) {
      refreshZoneCounterChrome();
    }
    // Свежий ответ фокуса мог не изменить ничего рисуемого: мысль, добавленная
    // за уже загруженной порцией сектора, в ответе не видна, а индикатор-число
    // и порция обязаны обновиться сразу (ошибка ec5ba58c). Поэтому сверка
    // секторов идёт ДО fast-path, который на таком ответе пропускает `render()`.
    syncZoneTotalsWithFreshFocus();
    const key = canvasRenderKey();
    if (key === lastRenderKey) {
      // The canvas data is unchanged — only the selection may differ
      // (Ctrl+click on clouds/ellipses, clear, context-menu toggle, 08-ui-spec
      // §2.8: selection changes are not animated). Repaint the `.selected`
      // classes in place: a full rebuild reshuffles the virtualized zones and
      // loses the scroll position of the visible area (2e418bc3).
      const selKey = selectionKey();
      if (selKey !== lastSelectionKey) {
        lastSelectionKey = selKey;
        paintSelection();
      }
      // `editorTarget` is intentionally NOT part of `canvasRenderKey`
      // (task ff82809a): a click on a parent/sibling only changes which
      // thought is open in the editor. Update the single `.halo` cloud in
      // place instead of rebuilding every zone. Открытая мысль — единое
      // определение `currentThoughtId()` (цель редактора, иначе фокус):
      // клик по свободному месту (editorTarget=null) открывает фокусную
      // мысль, и её гало обязано появиться (задача e80da89f п.2а).
      const haloId = currentThoughtId();
      if (haloId !== lastHaloId) {
        lastHaloId = haloId;
        paintHalo();
      }
      return;
    }
    lastRenderKey = key;
    lastSelectionKey = selectionKey();
    lastHaloId = currentThoughtId();
    scheduleRender();
  });
  // Слой данных (G2): нижняя зона в режиме отбора не входит в
  // {@link canvasRenderKey}, поэтому её перерисовывает подписка на инвалидации
  // слоя — когда роутер событий или локальная мутация гасят `focus`-ключи
  // (ошибка 4fca95c9). В режиме «Потомки» `invalidateViewResultForRealtime`
  // вернёт `false` — там изменения ловит ключ перерисовки.
  //
  // Сужение (замечание G2 65286909) + блокер G3: отбор переисполняется, когда
  // инвалидация касается холста:
  //  - широкая `focus` (`focusAll`) — состав/порядок мог измениться целиком;
  //  - свой ключ `focus:@<текущий фокус>` — правка фокусной мысли;
  //  - ключ мысли, УЖЕ видимой строкой отбора, — её строка могла измениться;
  //  - сигнал `view-composition` — правка могла ВВЕСТИ мысль в отбор
  //    (тип/актуальность/корзина), независимо от видимости старого результата;
  //  - сигнал `view-composition-keywords` — поля keywords-критерия (заголовок/
  //    синонимы), но только если активный отбор реально использует `keywords`.
  // Правка мысли вне окрестности, вне отбора и без этих полей лишний
  // `views.run` не запускает.
  const invalidationUnsubscribe = onQueryInvalidated((prefix, _keys, cause) => {
    if (host?.isConnected !== true) return;
    const ownFocusId = store.state.focus?.focused.id;
    const touchesCanvas =
      prefix === 'focus' ||
      prefix === queryKeys.viewComposition() ||
      (prefix === queryKeys.viewCompositionKeywords() && activeViewUsesKeywords()) ||
      (ownFocusId !== undefined && prefix === queryKeys.focus(ownFocusId)) ||
      (prefix.startsWith('focus:@') && isThoughtInViewResult(prefix.slice('focus:@'.length)));
    if (!touchesCanvas) return;
    // Любое событие, способное поменять состав зоны/отбора, снимает кэш
    // полного состава ДО фонового перечитывания:
    //  • отбор — прогон может не дойти до `onViewResultUpdated`:
    //    `refreshViewResultInBackground` сравнивает только сигнатуру
    //    загруженных страниц, и замена мысли на недогруженной странице её не
    //    меняет (блокер круга 3 проверки 10f61d81);
    //  • зона «Потомки» — `reconcileZoneTotals` сверяет ТОЛЬКО первые порции
    //    ответа `focus` (`ZONE_PAGE_SIZE`): атомарная замена ребра за префиксом
    //    при неизменном total сигнатуру не меняет и кэш переживал смену состава
    //    (проба круга 5 той же проверки — меню оставалось с погашенным пунктом).
    // Кэш направлений снимается целиком: изменение ребра меняет окрестность
    // обоих концов (у одного — потомки, у другого — родители). Сброс
    // консервативный: лишний раз открытый пункт безопасен — повторная команда
    // просто заново соберёт состав.
    const realtimeCause = asRealtimeCause(cause);
    if (realtimeCause === null || realtimeCause.type.startsWith('link.')) {
      zoneBulkComplete.clear();
    } else if (getStripActiveMode().kind === 'view') {
      zoneBulkComplete.delete('children');
    }
    // Режим отбора: результат обновляется В ФОНЕ, холст перерисует его готовым
    // ответом — одним FLIP-переходом, без очистки и «Загрузки…» (ошибка
    // adb00b04). Немедленная перерисовка нужна только когда держать на экране
    // нечего (первого результата ещё нет).
    if (invalidateViewResultForRealtime(cause)) requestCanvasRepaint();
  });
  // Фоновое обновление результата отбора готово: одна перерисовка с
  // FLIP-переходом — оставшиеся облачка плавно переезжают, лишние исчезают,
  // новые появляются (ошибка adb00b04).
  const viewResultUnsubscribe = onViewResultUpdated(() => {
    // Состав отбора изменился (фоновое обновление дало новый набор строк):
    // собранный ранее полный состав зоны больше не соответствует зоне, хотя
    // `total` может остаться прежним (блокер 1 круга 2 проверки 10f61d81).
    // Снимаем кэш всегда — до проверки живой подложки: меню зоны читает его и
    // без перерисовки.
    zoneBulkComplete.delete('children');
    if (host?.isConnected !== true) return;
    requestZoneAnimation();
    scheduleRender();
  });
  // The focus band follows the focus row, whose position depends on the zone
  // shares and the host size — re-anchor it on resizes too (L12).
  const resizeObserver = new ResizeObserver(() => {
    if (host?.isConnected === true) updateFocusBand();
  });
  // Асинхронная смена картинки меняет плашку под счётчиком (композиция 78 %
  // `--surface` над фоном → непрозрачный `--surface`) без тика store: цифры
  // перекрашиваются сразу, не дожидаясь рендера/ресайза.
  const wallpaperUnsubscribe = subscribeWallpaper(() => {
    if (host?.isConnected === true) refreshZoneCounterChrome();
  });
  resizeObserver.observe(host);
  // Индикаторы напоминаний (⏰, 0.16.1): список владельца на сеть читается
  // один раз на монтирование и дальше обновляется событием `reminders.changed`;
  // ячейки строятся из кэша, поэтому запрос идёт параллельно с раскладкой.
  void refreshReminderIndicators();
  scheduleRender();

  // Teardown handle: releases every global subscription/observer wired above.
  // Idempotent — a second call is a no-op (handles are cleared).
  return () => {
    stripModeUnsubscribe?.();
    stripModeUnsubscribe = null;
    storeUnsubscribe?.();
    storeUnsubscribe = null;
    invalidationUnsubscribe();
    viewResultUnsubscribe();
    wallpaperUnsubscribe();
    lockBadgeUnsubscribe?.();
    lockBadgeUnsubscribe = null;
    lockBadgeRefreshWired = false;
    resizeObserver.disconnect();
    linksOverlay.dispose();
    disposeZoneSplitters();
    // Индикаторы: видимый набор холста снимается, подписки «Структур»
    // (если дерево ещё смонтировано) остаются за своим владельцем.
    clearCanvasIndicatorInterest();
    // Detach the DOM handles so no late async render paints into a dead host.
    host = null;
    zones = null;
    focusRow = null;
    emptyEl = null;
    focusCloudEl = null;
    layerLabelEl = null;
    layerLabelText = null;
    redrawLinks = null;
  };
}

/** Returns the cached metadata for a thought id, or null. */
export function getRef(id: string): ThoughtRef | null {
  return refCache.get(id) ?? null;
}

/**
 * Drops the cached metadata for a thought so the next render re-resolves it
 * (icon/type/colors). Called on realtime `thought.updated`/`thought.deleted`
 * and by local producers (`reflectThoughtUpdate`) for an immediate repaint.
 *
 * Evicting a ref that IS rendered bumps {@link refEpoch}: the focus response
 * carries no icon/colors of a neighbour, so a re-fetch of the same focus is
 * content-identical and the content-addressed {@link canvasRenderKey} would
 * otherwise skip the repaint — the stale icon of the thought while it is not
 * the focus persisted until the next focus switch (ошибка 1ea2d05a).
 */
export function invalidateRef(id: string, realtime = false): void {
  if (refCache.delete(id)) refEpoch++;
  notifyRefInvalidated(id, realtime);
}

/**
 * Drops every cached thought ref — used on layer switches (13-layers.md §12):
 * refs resolved in the previous layer's context carry that layer's flags
 * (trash mark, active, colors), and a stale trash badge would otherwise
 * survive the switch until the thought is re-read by some other path.
 */
export function invalidateAllRefs(): void {
  if (refCache.size > 0) refEpoch++;
  refCache.clear();
  notifyRefInvalidated(null, false);
}

/**
 * Подписчики на сброс кэша метаданных мыслей. Панели со СВОИМ кэшем ref-ов
 * (панель выделенных) обновляют по этому сигналу свои строки точечно, не
 * подписываясь на весь store: иначе панель перерисовывалась на каждое событие
 * магазина — в т.ч. на догрузку длинных списков — и мигала (ошибка 3a64e680).
 * `id` — конкретная мысль, `null` — сброшен весь кэш.
 */
const refInvalidationListeners = new Set<(id: string | null, realtime?: boolean) => void>();

/** Регистрирует подписчика на сброс ref-кэша; возвращает отписку. */
export function onThoughtRefInvalidated(
  cb: (id: string | null, realtime?: boolean) => void,
): () => void {
  refInvalidationListeners.add(cb);
  return () => {
    refInvalidationListeners.delete(cb);
  };
}

/**
 * Оповещает подписчиков о сбросе ref-кэша (см. {@link onThoughtRefInvalidated}).
 * `realtime` — причина-событие шины: потребитель вправе собрать затронутые id
 * в окно (батчер `thoughts.resolve`), не задерживая действия пользователя.
 */
function notifyRefInvalidated(id: string | null, realtime = false): void {
  for (const cb of [...refInvalidationListeners]) cb(id, realtime);
}

/** Returns the currently rendered focus cloud (H6 line anchoring). */
export function getFocusCloudEl(): HTMLElement | null {
  return focusCloudEl;
}

/** Returns the rendered cloud of a thought inside a zone (visible window only). */
export function findZoneCloud(id: string, dir: ZoneDir): HTMLElement | null {
  if (host === null) return null;
  return host.querySelector<HTMLElement>(`.zone-${dir} .cloud[data-id="${CSS.escape(id)}"]`);
}

/** Returns the rendered cloud of a thought anywhere on the canvas (focus or any
 *  zone, visible window only) — used by the link overlay to find both endpoints. */
export function findCloudAnywhere(id: string): HTMLElement | null {
  if (focusCloudEl !== null && focusCloudEl.dataset['id'] === id) return focusCloudEl;
  if (host === null) return null;
  return host.querySelector<HTMLElement>(`.cloud[data-id="${CSS.escape(id)}"]`);
}

/** Returns the grouped neighbours currently rendered in a zone (H6 pairing). */
export function getZoneEntries(dir: ZoneDir): ZoneEntry[] {
  return zoneData.get(dir) ?? [];
}

/**
 * Registers the add-thought dialog opener (H14). Called at the end of an
 * ellipse drag that did not land on another thought.
 */
export function setAddDialogOpener(opener: ((ctx: AddDialogContext) => void) | null): void {
  addDialogOpener = opener;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Writes the zoom-aware cloud sizing CSS variables onto a host (L9). On the
 * canvas host they cascade to the zones AND the focus row — before L9 the
 * focus cloud inherited the static `:root` fallbacks instead of the stored
 * L4 `cloud_width`. The same `cloudGeom` numbers drive the zone grid math, so
 * CSS and virtualization never diverge. The structures view (L15) applies the
 * same variables to its own host so its clouds match the canvas scale.
 */
export function applyCanvasScaleVars(h: HTMLElement): void {
  const zoom = store.state.canvasZoom;
  const geom = cloudGeom(store.state.cloudWidth, store.state.cloudGap, zoom);
  h.style.setProperty('--cloud-width', `${geom.width}px`);
  h.style.setProperty('--cloud-gap', `${geom.gap}px`);
  h.style.setProperty('--cloud-font', `${geom.font}px`);
  h.style.setProperty('--cloud-zoom', String(zoom));
  h.style.setProperty('--link-label-font', `${Math.round(LINK_LABEL_FONT_BASE * zoom)}px`);
}

/**
 * Content signature of everything the canvas renders from. A store change
 * whose signature is unchanged — only the selection list differs — repaints
 * cloud classes instead of rebuilding the zones (see the mountCanvas
 * subscriber). `zoneAnimationPending` is part of the signature so a requested
 * FLIP transition is never skipped by the unchanged-data fast path.
 *
 * `editorTarget` / `selectedLinkId` are deliberately excluded: they only
 * affect the editor and the `.halo` class on a single cloud, and would
 * otherwise force a full zone rebuild on every click in the upper zones
 * (task ff82809a). Their updates are handled in the subscriber's
 * fast path (`paintHalo` + `links.ts`'s own subscription).
 */
function canvasRenderKey(): string {
  const s = store.state;
  return JSON.stringify({
    focus: s.focus,
    cloudWidth: s.cloudWidth,
    cloudGap: s.cloudGap,
    canvasZoom: s.canvasZoom,
    zoneSorts: s.zoneSorts,
    zoneOrder: s.zoneOrder,
    linkTypes: s.linkTypes,
    thoughtTypes: s.thoughtTypes,
    // Live override marking (08-ui-spec.md §2.2): the badge/dashed outline is
    // painted by a full render — without this field a post-mutation override
    // refresh hit the selection-only fast path and the badge only appeared
    // after the next focus/layer change repainted the canvas.
    layerOverrides: s.layerOverrides,
    // Evicted rendered refs (ошибка 1ea2d05a): a neighbour's icon/colors live
    // only in `refCache` (the focus response does not carry them), so an
    // invalidation of a shown ref must break the content-addressed fast path
    // and force `render()` to re-resolve it — otherwise the cloud kept the
    // stale icon until the next focus switch.
    refEpoch,
    zoneAnimationPending,
  });
}

/** Signature of the ordered selection list. */
function selectionKey(): string {
  return store.state.selection.join('\u0000');
}

/** Repaints the `.selected` cloud classes from the store selection in place. */
function paintSelection(): void {
  if (host === null) return;
  const selected = new Set(store.state.selection);
  for (const cloud of host.querySelectorAll<HTMLElement>('.cloud')) {
    const id = cloud.dataset['id'];
    if (id === undefined) continue;
    cloud.classList.toggle('selected', selected.has(id));
  }
}

/** Repaints the `.halo` cloud class — the single thought open in the editor
 *  (§2.2.4). Called from the store subscriber when `editorTarget` changes;
 *  cheap (one DOM pass) and keeps clicks in the upper zones from rebuilding
 *  the lower zone (task ff82809a). */
function paintHalo(): void {
  if (host === null) return;
  const haloId = currentThoughtId();
  for (const cloud of host.querySelectorAll<HTMLElement>('.cloud')) {
    const id = cloud.dataset['id'];
    cloud.classList.toggle('halo', id !== undefined && id === haloId);
  }
  // Двухрамочная навигация (ADR e6d48e09): смена цели редактора меняет гало —
  // пунктир текущего обязан появиться/исчезнуть на совпавшем облачке.
  syncCanvasCursor();
}

/**
 * Счётчик фактических входов в `render()` (после гварда хозяина). Тестовый шов
 * сторожа коалессирования: N синхронных триггеров → один рендер (см.
 * {@link canvasInternals}.renderCount).
 */
let renderCount = 0;

/**
 * Счётчик ФАКТИЧЕСКИХ входов в `render()` — до гварда хозяина. Отличает
 * «микротаск отложенного рендера дошёл, но render() стал no-op по `host === null`»
 * от «микротаск потерян»: {@link renderCount} растёт лишь после гварда, поэтому
 * после teardown он не двигается в обоих случаях (тестовый шов сторожа
 * коалессирования, {@link canvasInternals}.renderEnterCount).
 */
let renderEnterCount = 0;

/**
 * Счётчики раскладки зон (ошибка dc723634): число серий `renderZoneContent` и
 * число фактически построенных облачков (`buildCloud`). Тестовые швы гейта
 * «осцилляция раскладки»: серия, перезапускаемая внешним триггером, взлетает в
 * первом счётчике, пересборка DOM на каждом проходе — во втором
 * ({@link canvasInternals}.zoneLayoutRuns / .zoneCloudBuilds).
 */
let zoneLayoutRunCount = 0;
let zoneCloudBuildCount = 0;

/** Отметка «рендер уже запланирован на текущий тик» — схлопывает все
 *  синхронные триггеры в один `render()` (см. {@link scheduleRender}). */
let renderScheduled = false;

/**
 * Планирует рендер на конец текущего тика, схлопывая любое число синхронных
 * триггеров — уведомления стора, смену режима полосы отборов, монтирование — в
 * ОДИН `render()`, который читает финальное состояние стора: последний триггер
 * выигрывает по построению. Защита в глубину после ошибки 37b713de — пачка
 * уведомлений (или утёкший подписчик) больше не запускает серию полных
 * отрисовок, каждая из которых тянет `renderStrip` + `thoughts.get` + `list` +
 * `views/run`.
 *
 * Именно МИКРОТАСКА, а не `requestAnimationFrame`: она выполняется до отрисовки
 * кадра, поэтому хореография смены фокуса по-прежнему укладывает свой первый
 * нарисованный кадр со СТАРЫМ содержимым — задержка до rAF позволила бы браузеру
 * нарисовать НОВЫЙ фокус в центре раньше, чем `playFocusTransition` успеет его
 * спрятать (дефект 1 задачи e9f0af94, сторож `guard-focus-animation`). Та же
 * идиома, что у коалессированной перерисовки строк в `selection.ts`.
 */
function scheduleRender(): void {
  if (renderScheduled) return;
  renderScheduled = true;
  queueMicrotask(() => {
    renderScheduled = false;
    void render().catch((error) => {
      // Отказ render() НЕ должен теряться (ошибка 1656ef58): прежде `void
      // render()` оставлял исключение необработанным отказом, и сбой выглядел
      // как «зависание» без реакции. Логируем и повторяем расклад целиком.
      console.error('[canvas] рендер прерван — повтор на следующем тике', error); // i18n: technical — диагностика для разработчика
      // Переполнение стека детерминировано: повтор целиком прогонит ту же
      // раскладку и снова упрётся в тот же предел стека (ошибка dc723634).
      // Оставляем расклад до следующего внешнего триггера.
      if (error instanceof RangeError) return;
      rebuildFailures += 1;
      scheduleRebuildRetry();
    });
  });
}

/**
 * Полная пересборка DOM расклада — одна синхронная задача (дефект 1 задачи
 * e9f0af94). Если она бросила исключение на середине, карта осталась
 * полуразобранной: фокус уже новый, а зоны — прежние (или наоборот). Это и
 * есть «неверное дерево» ошибки 1656ef58, поэтому такая пересборка не
 * считается применённой: следующий тик повторяет render() ЦЕЛИКОМ.
 *
 * Число повторов ограничено: постоянный сбой (например, недоступный DOM)
 * не должен крутить микротаски бесконечно — следующий внешний триггер
 * (уведомление стора, resize, realtime) снова попробует расклад.
 * `REBUILD_RETRY_LIMIT = 3` — это число ПОВТОРОВ после первой неудачной
 * пересборки: итого до 4 входов в render() — сама попытка + 3 повтора.
 */
export const REBUILD_RETRY_LIMIT = 3;
/** Сколько подряд пересборок упало — сбрасывается успешной. */
let rebuildFailures = 0;
/** Повтор уже стоит в очереди — не плодим таймеры одной пачки триггеров. */
let rebuildRetryScheduled = false;

function scheduleRebuildRetry(): void {
  if (rebuildRetryScheduled || rebuildFailures > REBUILD_RETRY_LIMIT) return;
  rebuildRetryScheduled = true;
  // Следующий тик, а не микротаска: источник сбоя (гонка с пересборкой
  // разметки редактора) получает шанс завершиться, а не спорить в той же
  // задаче. `scheduleRender` сам коалессирует повтор с прочими триггерами.
  window.setTimeout(() => {
    rebuildRetryScheduled = false;
    scheduleRender();
  }, 0);
}

/**
 * Полный пересчёт холста по внешнему требованию (realtime-путь, ошибка
 * 4fca95c9). Нужен, когда изменение видно ТОЛЬКО в нижней зоне в режиме отбора:
 * результат отбора не входит в {@link canvasRenderKey}, поэтому уведомление
 * стора проходит fast-path и `render()` (а с ним и повторное исполнение отбора,
 * `runActiveViewIfNeeded`) не запускается. Дешёвый идемпотентный вход —
 * коалессируется микротаской, как и обычные триггеры рендера.
 */
export function requestCanvasRepaint(): void {
  scheduleRender();
}

/** Renders everything from the current store state. */
async function render(): Promise<void> {
  renderEnterCount++;
  if (host === null || zones === null || focusRow === null) return;
  renderCount++;
  const generation = ++renderGeneration;
  // A real data update arriving mid-flight wins: snap any running transition to
  // its final state (release the held focus, drop the clones/layers) BEFORE the
  // old layout is captured and rebuilt. The rebuild below then starts from the
  // settled positions, so animations never run against dead coordinates.
  finishFocusTransition();
  applyCanvasScaleVars(host);
  const focus = store.state.focus;
  // Пара «сеть + вкладка» снимается ВМЕСТЕ с фокусом (один синхронный тик):
  // ниже идут ожидания (`enrichRefs`, запросы полосы), за время которых сеть
  // может смениться, а `focus` останется от прежней (ошибка ff5efa1a).
  const pair = currentScreenPair();
  // Смена мыслесети (спека «Проявление карты при смене мыслесети», задача
  // 70a99f09): прежнее содержимое убирается одномоментно, а новый расклад
  // проявляется одним общим fade-in — не хореографией смены фокуса.
  const networkChanged = store.state.networkId !== lastNetworkId;
  if (focus === null) {
    emptyEl?.classList.remove('hidden');
    resetFocusBand(host);
    resetCanvasCursor();
    // Облачков нет — видимый набор индикаторов пуст (облачка прежнего
    // расклада удаляются ниже либо уже удалены).
    clearCanvasIndicatorInterest();
    // Смена сети без фокуса: облачка и линии прежней сети просто удаляются —
    // без анимаций и перелётов. `lastNetworkId` здесь намеренно НЕ трогаем:
    // первый рендер расклада новой сети обязан увидеть смену и проявиться.
    if (networkChanged) clearRenderedContent();
    // The strip hides itself when there is no focus; nothing to do here.
    void renderFilterStrip(null);
    return;
  }
  emptyEl?.classList.add('hidden');

  // Focus-change choreography (08-ui-spec.md §2.8): snapshot the old clouds
  // before the rebuild, then FLIP/ghost them after it. Other re-renders
  // (edits, selection, realtime refresh of the same focus) are not animated —
  // except when a link-affecting change requested the zone transition so a
  // thought that changed zones visibly flows there (§2.1 exclusivity).
  const focusChanged = focus.focused.id !== lastFocusId;
  // The keyboard cursor does not survive a focus change: the cursor cloud may
  // have become the focus cloud, moved between zones or left the map (§2.9).
  if (focusChanged) resetCanvasCursor();
  // A new neighbourhood invalidates the paged sectors (задача c8fa74ba):
  // appended pages belong to the previous focus, and in-flight page requests
  // must not land on the new one.
  if (focusChanged) resetZonePaging(focus);
  // Смена сети НЕ играет фокус-хореографию (её расклад раскрывается общим
  // проявлением ниже): сравнивать старую и новую раскладки бессмысленно, а
  // промежуточные состояния загрузки сети не должны мелькать.
  const animate = !networkChanged && (focusChanged || zoneAnimationPending) && !prefersReducedMotion();
  // Одноразовый запрос перехода НЕ расходуется здесь (ошибка 4b14b468): рендер
  // может быть прерван более свежим (поколение ниже) или прийти без новых
  // данных (уведомление `stale`/`loading` реестра повторно проецирует тот же
  // ответ фокуса). Расход — ниже, после УСПЕШНОЙ пересборки расклада и только
  // этим рендером, если он принёс новые данные; иначе рендер с новым порядком
  // зоны остаётся без FLIP-перехода и облачка «прыгают» мгновенно.
  if (networkChanged) zoneAnimationPending = false;
  const renderedViewResultBefore = lastRenderedViewResult;
  const snapshot = animate ? captureClouds(host) : null;
  // Source of the flight when the focus was picked OUTSIDE the map (pinned /
  // history / search chip, `lib/focus-origin.ts`). Consumed on every focus
  // change — even when this render turns out not to animate — so a stale click
  // box never leaks into a later focus change.
  const externalOrigin = focusChanged ? takeFocusOrigin(focus.focused.id) : null;

  // The focused thought is always fresh in the focus response — refresh the
  // neighbour cache so its (possibly just-edited) style, icon and title show
  // correctly when it later appears in a zone instead of the focus row.
  refCache.set(focus.focused.id, focus.focused);

  // Enrich neighbour metadata (colors/fonts/icon_kind are not in FocusNeighbor).
  await enrichRefs(focus, pair);
  relatedTitles = visibleRelatedTitles(focus);
  // Resolve the filter strip and any active view result BEFORE rebuilding the
  // DOM. The rebuild and the focus transition MUST share one synchronous task
  // (дефект 1 задачи e9f0af94): otherwise the browser paints a frame with the
  // NEW focus content in the centre after `renderFocusRow` and before
  // `playFocusTransition` hides it — the new thought flashes in place, then the
  // old focus "returns" as the held overlay. Hoisting every await above the
  // rebuild means the first painted frame of the new state already holds the
  // old content. `guard-focus-animation` guards the invariant.
  await renderFilterStrip(focus, { pair });
  // Пока шёл запрос набора отборов, более свежий рендер мог выиграть гонку:
  // дорисовка устаревшего не должна ни красить загрузку, ни запускать прогон.
  if (generation !== renderGeneration) return;
  const stripMode = getStripActiveMode();
  let viewResult: ViewResult | null = null;
  if (stripMode.kind !== 'children') {
    // Нижняя зона при активном прогоне показывает загрузку, а не содержимое
    // прежнего вида и не ложное «Подчинённых мыслей нет» (ошибка 6d78ccab).
    // Свежий результат этого фокуса/отбора красится без перерисовки загрузки.
    const cached = takeViewResult();
    const cachedFresh =
      cached !== null && cached.focusId === focus.focused.id && cached.viewId === stripMode.viewId;
    // Прежний результат ДРУГОГО отбора того же фокуса — подложка: пока идёт
    // прогон нового, зона не очищается и не мигает «Загрузкой…» (adb00b04).
    const cachedPlaceholder = cached !== null && cached.focusId === focus.focused.id;
    if (!cachedFresh && !cachedPlaceholder) paintChildrenZonePhase('loading');
    // Run the view against the focused thought (no-op if already cached).
    // The mode change listener also calls `render()`; this call may execute
    // repeatedly during a mode toggle, and the strip's run de-duplication and
    // cancellation keep stale responses from overwriting fresh ones.
    viewResult = await runActiveViewIfNeeded(focus.focused.id, pair);
    // Прогон отменён/устарел, а подложка есть — оставляем её на экране, чтобы
    // зона не мигнула пустотой. Ошибку прогона показываем отдельной фазой.
    if (viewResult === null && cachedPlaceholder && getViewRunStatus() !== 'error') {
      viewResult = cached;
    }
  }

  // --- Rebuild + transition: one synchronous task, one paint --------------
  // Проиграл гонку — уступил более свежему рендеру: DOM не трогаем вовсе
  // (иначе две дорисовки пересобирали бы расклад по очереди и облачка мелькали).
  if (generation !== renderGeneration) return;
  // Замер синхронной пересборки расклада (ошибка dc723634): дольше порога
  // пишется отдельной меткой журнала. Смена фокуса пересобирает зоны одним
  // синхронным проходом — единственное место холста, способное долго держать
  // главный поток.
  const rebuildAt = segmentStart();
  try {
    // Смена фокуса: прежняя позиция прокрутки принадлежит прежнему набору
    // соседей. Без сброса окно виртуализации считается по старому `scrollTop`
    // (`renderZoneContent`) и показывает не тот участок нового дерева —
    // «неверный рендер дерева фокуса» ошибки 1656ef58.
    if (focusChanged) resetZoneScroll();
    renderFocusRow(focus);
    updateFocusBand();
    renderZone('parents', groupByThought(zoneNeighbors('parents', focus)));
    renderZone('siblings', groupByThought(zoneNeighbors('siblings', focus)));
    // Lower zone: the strip's active mode decides whether it shows real children
    // or a view's run result. View results share the children-zone DOM (same
    // virtualization, same cloud shape) but the gestures that imply a
    // parent/child link to the focus (manual order, double-click-to-add) are
    // gated on `viewResultActive`.
    if (stripMode.kind === 'children') {
      childrenZonePhase = 'idle';
      // Dataset снимается ДО отрисовки зоны: иначе пустая зона потомков
      // показала бы «Ничего не найдено» от прошлого результата отбора.
      setZoneAsViewResult(false, null);
      renderZone('children', groupByThought(zoneNeighbors('children', focus)));
    } else {
      // Ошибка прогона — отдельная фаза; `null` без ошибки значит «ещё не
      // пришёл свежий результат» (прогон отменён/идёт следующий).
      childrenZonePhase =
        viewResult !== null ? 'idle' : getViewRunStatus() === 'error' ? 'error' : 'loading';
      setZoneAsViewResult(true, viewResult);
      renderZone('children', viewResultToZoneEntries(viewResult, focus));
      // Автопереход к странице только что созданной мысли (ошибка adb00b04):
      // полоса нашла её страницу пагинации — прокручиваем нижнюю зону к строке.
      const locateId = takeViewLocateTarget();
      if (locateId !== null) revealViewResultEntry(locateId);
    }
    lastFocusId = focus.focused.id;
    lastNetworkId = store.state.networkId;
    // The response is now on screen: a further store notification with the SAME
    // object is a layout/selection re-render, not fresh neighbourhood data.
    lastFocusResponse = focus;
    lastRenderedViewResult = viewResult;
    // Одноразовый запрос FLIP-перехода исполнен ТОЛЬКО здесь — рендером,
    // который принёс новые данные в расклад (свежий ответ фокуса или свежий
    // результат отбора) и достроил его целиком. Прерванный рендер (поколение)
    // до этой точки не доходит, а рендер без новых данных (уведомление
    // `stale`/`loading` реестра или повторный ответ с тем же содержимым) не
    // расходует запрос: иначе рендер с новым порядком зоны остаётся без
    // анимации, и облачка «прыгают» мгновенно (ошибка 4b14b468).
    //
    // Признак нового расклада — ПОДПИСЬ применённого расклада, а не идентичность
    // объекта ответа: свежий ответ фокуса подписчик стора сверяет
    // (`syncZoneTotalsWithFreshFocus`) и поглощает его идентичность ДО рендера,
    // поэтому на штатном пути «ответ пришёл → рендер» сравнение объектов не
    // срабатывало, и запрос оставался взведённым — следующее постороннее
    // изменение расклада играло лишний переход (замечание проверки 4b14b468).
    // Идентичность результата отбора оставлена вспомогательным признаком: её
    // рендер запоминает сам (`lastRenderedViewResult`), подписчик её не
    // перезаписывает, а подпись порядка не видит смену содержимого при том же
    // составе строк.
    const layoutSignature = appliedZoneOrderSignature(focus);
    if (
      zoneAnimationPending &&
      (renderedViewResultBefore !== viewResult ||
        renderedZoneOrderSignature !== layoutSignature)
    ) {
      zoneAnimationPending = false;
    }
    renderedZoneOrderSignature = layoutSignature;
    // Расклад применён целиком — счётчик сбоев подряд обнуляется.
    rebuildFailures = 0;
  } catch (error) {
    // Исключение на середине пересборки оставило карту полуразобранной:
    // «применённым» этот расклад не считаем (lastFocusId/lastFocusResponse не
    // двигаем), следующий тик повторяет render() целиком. Без этого фокус
    // оставался новым, а зоны — прежними до следующего внешнего триггера.
    console.error('[canvas] пересборка расклада прервана — повтор целиком', error); // i18n: technical — диагностика для разработчика
    // Переполнение стека — ДЕТЕРМИНИРОВАННЫЙ сбой входа (ошибка dc723634): та
    // же раскладка на тех же данных упрётся в тот же предел стека, и «повтор
    // целиком» лишь умножит фриз на число повторов. Оставляем расклад до
    // следующего внешнего триггера (уведомление стора, resize, realtime).
    if (error instanceof RangeError) return;
    // Число повторов ограничено REBUILD_RETRY_LIMIT (scheduleRebuildRetry),
    // так что и общий сбой посередине пересборки не крутит микротаски вечно.
    rebuildFailures += 1;
    scheduleRebuildRetry();
    return;
  }
  measureSegment('canvas.rebuild', rebuildAt, { focus: focus.focused.id });
  // Totals for the count indicators (async) — a fresh focus seeds every
  // sector's counters; a fresh response for the SAME focus is reconciled by
  // `syncZoneTotalsWithFreshFocus` from the store subscriber.
  if (focusChanged) void ensureZoneTotals(focus);
  paintZoneIndicators();
  if (networkChanged) {
    // Первый рендер расклада новой сети: одно ОБЩЕЕ проявление всех облачек
    // (фокус + зоны) на своих местах — без промежуточных мельканий загрузки
    // (спека «Проявление карты при смене мыслесети», задача 70a99f09).
    playNetworkReveal(host, drawLinksNow);
  } else if (snapshot !== null) {
    // Topology of the new focus (focus id, visible parents, visible edges) lets
    // the transition's phase 2 pick each new cloud's fly-out source (спека
    // «FLIP-анимация холста», задача 380cc1e2). `edges` may be absent on an old
    // server — `planEnteringSources` then falls back to the focus cloud.
    playFocusTransition(host, snapshot, drawLinksNow, externalOrigin, {
      focusId: focus.focused.id,
      parentIds: focus.parents.map((p) => p.id),
      edges: focus.edges ?? [],
    });
  } else {
    redrawLinks?.();
  }
  syncCanvasCursor();
}

/** Marks the children zone as carrying a view result so the gestures that
 *  imply a parent/child link to the focus (manual order, double-click-to-add)
 *  short-circuit (task 02ba2ae7, requirement «Исключительность зон»). */
function setZoneAsViewResult(active: boolean, result: ViewResult | null): void {
  if (zones === null) return;
  const zone = zones['children'];
  zone.classList.toggle('zone-children-view-result', active);
  // The empty-state copy is owned by the zone renderer; here we only flip
  // the body class so other modules (cloud drag, manual order, dblclick)
  // can short-circuit. When `result` is non-null we also store it on the
  // dataset so the empty-state text can switch between "Ничего не найдено"
  // and the unresolved-token explanation.
  if (result !== null) {
    zone.dataset['viewResult'] = result.empty ? 'empty' : 'normal';
    if (result.unresolved !== null) {
      zone.dataset['viewResult'] = 'unresolved';
      zone.dataset['unresolved'] = JSON.stringify(result.unresolved);
    } else {
      delete zone.dataset['unresolved'];
    }
  } else {
    delete zone.dataset['viewResult'];
    delete zone.dataset['unresolved'];
  }
}

/**
 * Немедленно красит нижнюю зону состоянием прогона отбора (ошибка 6d78ccab)
 * ДО ожидания ответа: пока прогон в полёте, пользователь видит «Загрузка…»
 * (или состояние ошибки), а не содержимое прежнего вида и не ложное
 * «Подчинённых мыслей нет. Двойной клик для добавления».
 *
 * Зона очищается от прежних облачков: они описывают другой отбор/детей фокуса
 * и были бы неверной картинкой происходящего. Полная пересборка расклада
 * после ответа заменит фазу обычным содержимым.
 */
function paintChildrenZonePhase(phase: 'loading' | 'error'): void {
  if (zones === null) return;
  childrenZonePhase = phase;
  // Нижняя зона показывает именно прогон отбора: жесты «только для потомков»
  // и счётчик зоны обязаны вести себя как в режиме отбора.
  zones['children'].classList.add('zone-children-view-result');
  zoneData.set('children', []);
  renderZoneContent('children');
  // Облачка нижней зоны убраны — у линий к ним больше нет целей.
  redrawLinks?.();
  paintZoneIndicators();
}

/** Builds ZoneEntry rows for the children zone from a view run result. The
 *  canvas's virtualization expects `FocusNeighbor`-shaped entries (it uses
 *  `id` for keys and the link count for ellipses), so we synthesise the
 *  minimum surface and fill the metadata from the ref cache when known. */
function viewResultToZoneEntries(
  result: ViewResult | null,
  focus: FocusResponse,
): ZoneEntry[] {
  if (result === null) return [];
  const focusId = focus.focused.id;
  // Exclude the focused thought itself — the server already filters it out,
  // but a stale cached result may still contain it; guard explicitly so the
  // user never sees the focus duplicated in its own view result.
  return result.items
    .filter((ref) => ref.id !== focusId)
    .map((ref) => {
      const flags = result.directions[ref.id] ?? { has_incoming: false, has_outgoing: false };
      // The `FocusNeighbor` shape is wider than what the canvas actually
      // reads for view results; we cast to satisfy the type. The fields
      // below are the only ones the canvas touches for a non-focus cloud
      // (id, type_id for line colour, has_incoming/has_outgoing for the
      // ellipse fill, source_id/target_id for line geometry).
      const neighbor = {
        id: ref.id,
        type_id: null,
        link_id: `view-result:${ref.id}`,
        source_id: focusId,
        target_id: ref.id,
        title: ref.title,
        icon: ref.icon,
        icon_kind: ref.icon_kind,
        active: ref.active,
        marked_for_deletion: ref.marked_for_deletion,
        has_incoming: flags.has_incoming,
        has_outgoing: flags.has_outgoing,
      } as unknown as FocusNeighbor;
      return {
        id: ref.id,
        links: [neighbor],
        ref,
        // A view result is shown with the same clouds as a child, but its
        // thought may have no link to the focus — shorten compound parts
        // against the focused thought explicitly (08-ui-spec.md §2.2.3,
        // ошибка ace5e73b). Real neighbours keep the edge-based map.
        viewResultRelated: [focus.focused.title],
      };
    });
}

/** Focus id of the last render — gates the transition choreography (§2.8). */
let lastFocusId: string | null = null;

/**
 * Id мыслесети, чей расклад уже нарисован на холсте. Отличает ПЕРВЫЙ рендер
 * новой сети (мгновенная очистка прежнего содержимого + одно общее проявление
 * расклада, спека «Проявление карты при смене мыслесети», задача 70a99f09) от
 * внутрисетевой смены фокуса (двухфазная хореография). Обновляется только
 * рендером, который реально перерисовал DOM.
 */
let lastNetworkId: string | null = null;

/**
 * Поколение рендера. `render()` асинхронна (резолв метаданных, полоса отборов,
 * отбор нижней зоны), и пока она ждёт данные, новый триггер может запустить
 * следующую дорисовку. Право перерисовать DOM получает только САМЫЙ СВЕЖИЙ
 * рендер: устаревший выходит после `await`-ов, не трогая карту. Без этого обе
 * дорисовки пересобирали расклад по очереди и облачка мелькали (та же природа,
 * что у «дёрганой смены содержимого» при загрузке сети, задача 70a99f09).
 */
let renderGeneration = 0;

/**
 * Ответ фокуса, по которому рисовался холст. Свежий ответ (пусть и тот же
 * фокус) — сигнал сверить количества секторов: своя запись связи не поднимает
 * версию мысли, других признаков изменений у ответа нет (ошибка ec5ba58c).
 */
let lastFocusResponse: FocusResponse | null = null;

/**
 * Результат отбора нижней зоны, по которому рисовался холст. Смена результата
 * (новый прогон/фон-обновление) — тоже «новые данные» для одноразового запроса
 * FLIP-перехода: переход обязан сыграть на рендере, который принёс его в расклад
 * (ошибка 4b14b468).
 */
let lastRenderedViewResult: ViewResult | null = null;

/** Last canvas content signature handled by the store subscriber — gates the
 *  selection-only fast path (2e418bc3). */
let lastRenderKey: string | null = null;
let lastSelectionKey = '';
/** Подпись «внешнего вида» счётчиков (тема/режим/слой/картинка) — гейт
 *  точечной перекраски в подписке на store (ошибка f245c5ac). */
let lastZoneChromeKey = '';
/** Id of the cloud currently carrying the `.halo` class (task ff82809a).
 *  Used to repaint the halo in the selection-only fast path without
 *  rebuilding any zone. */
let lastHaloId: string | null = null;

/**
 * Positions the focus band gradient (L12, 08-ui-spec.md §2.1): writes the
 * focus-row top/bottom (relative to the canvas host) into the
 * `--focus-band-*` CSS variables consumed by the host `::before` layer.
 * Called on every render and on host resizes.
 */
function updateFocusBand(): void {
  if (host === null || focusRow === null) return;
  const hostRect = host.getBoundingClientRect();
  const rowRect = focusRow.getBoundingClientRect();
  host.style.setProperty('--focus-band-top', `${Math.round(rowRect.top - hostRect.top)}px`);
  host.style.setProperty('--focus-band-bottom', `${Math.round(rowRect.bottom - hostRect.top)}px`);
  updateLayerLabel();
  positionZoneIndicators();
}

/**
 * Paints the layer-name stripe (0.6.4, §2.2a): visible only while a non-base
 * layer is current; horizontal text at the left edge of the focus zone, up to
 * 30% of the zone height (fixed by the zone geometry, never shrunk for the
 * name), auto-contrast black/white against the effective focus-stripe colour.
 * The stripe never exceeds 10% of the canvas width and clips what does not
 * fit (`overflow: hidden` in CSS). Semi-transparent ({@link LABEL_OPACITY})
 * and non-interactive (`pointer-events: none` in CSS).
 */
function updateLayerLabel(): void {
  if (host === null || focusRow === null || layerLabelEl === null || layerLabelText === null) {
    return;
  }
  const s = store.state;
  const view = layerLabelView(
    s.currentLayer,
    currentLayerColors(s.layers, s.currentLayer),
    s.theme,
    Math.round(focusRow.getBoundingClientRect().height),
    Math.round(host.getBoundingClientRect().width),
    effectiveLayerStripe(),
  );
  const key = `${view.visible}|${view.title}|${view.color}|${view.fontPx}`;
  if (key !== lastLabelKey) {
    lastLabelKey = key;
    if (!view.visible) {
      layerLabelEl.style.display = 'none';
      return;
    }
    layerLabelText.textContent = view.title;
    layerLabelEl.style.color = view.color;
    layerLabelEl.style.fontSize = `${view.fontPx}px`;
    layerLabelEl.style.opacity = String(LABEL_OPACITY);
    layerLabelEl.style.display = 'flex';
  }
  // Geometry follows the focus row on every layout change (render, resizes,
  // splitter drags) — anchor unconditionally, the key only gates the restyle.
  if (!view.visible) return;
  const hostRect = host.getBoundingClientRect();
  const rowRect = focusRow.getBoundingClientRect();
  const top = Math.round(rowRect.top - hostRect.top);
  layerLabelEl.style.top = `${top}px`;
  layerLabelEl.style.height = `${Math.round(rowRect.height)}px`;
}

/** Clears the focus band (no focus → no band; the CSS defaults render it off-screen). */
function resetFocusBand(h: HTMLElement): void {
  h.style.removeProperty('--focus-band-top');
  h.style.removeProperty('--focus-band-bottom');
  if (layerLabelEl !== null) {
    lastLabelKey = '';
    layerLabelEl.style.display = 'none';
  }
  for (const dir of ZONE_DIRS) setZoneIndicator(dir, null);
}

/**
 * Мгновенно убирает расклад с карты — облачка фокуса и зон вместе с линиями
 * (смена мыслесети, спека «Проявление карты при смене мыслесети», задача
 * 70a99f09). Никаких анимаций, клонов и перелётов: прежнее содержимое просто
 * удаляется, чтобы облачка прошлой сети не оставались и не мелькали, пока
 * грузится новая.
 */
function clearRenderedContent(): void {
  if (focusRow !== null) clear(focusRow);
  focusCloudEl = null;
  if (zones !== null) {
    for (const dir of ZONE_DIRS) {
      const zone = zones[dir];
      const grid = zone.querySelector<HTMLElement>('.zone-grid');
      if (grid !== null) clear(grid);
      // Пустая зона не должна сохранять высоту прошлого расклада — иначе
      // появляется лишняя прокрутка до прихода данных новой сети.
      const spacer = zone.querySelector<HTMLElement>('.zone-spacer');
      if (spacer !== null) spacer.style.height = '0px';
    }
  }
  zoneData.clear();
  redrawLinks?.();
}

/** Set by {@link requestZoneAnimation}; consumed by the next render. */
let zoneAnimationPending = false;
/**
 * Подпись расклада, который применил последний УСПЕШНЫЙ рендер (см.
 * {@link appliedZoneOrderSignature}). `null` — расклад ещё не применялся.
 * Сверка с ней в рендере отличает «применил новый расклад» от «перерисовал
 * тот же» — по ней расходуется одноразовый запрос FLIP-перехода.
 */
let renderedZoneOrderSignature: string | null = null;

/**
 * Requests the FLIP transition choreography for the next render that brings NEW
 * data into the layout, even though the focused thought stays the same — called
 * after link-affecting changes (ellipse drop, cloud link/move) and manual zone
 * reorders so a thought that changed zones/slots glides to its new place instead
 * of teleporting. A render without new data (a `stale`/`loading` notification of
 * the query registry re-projecting the same focus response, or a superseded
 * render) does NOT consume the request — otherwise the render carrying the new
 * zone order stayed instant (ошибка 4b14b468).
 */
export function requestZoneAnimation(): void {
  zoneAnimationPending = true;
}

/**
 * Object-lock badge: a small 🔒 rendered on top of the cloud when another
 * user (or this user — soft highlight) holds the lock (task 4f141756, UI
 * element 8e3703ee). Tooltip is «редактирует <имя>» / «вы редактируете».
 * The badge is read-only: the click-through is suppressed so the cloud keeps
 * its normal click/dblclick behaviour.
 *
 * Returns `null` when nobody holds the lock — callers MUST then remove any
 * stale `.cloud-lock-badge` from the cloud.
 */
function buildLockBadge(row: { user_id: string }, meId: string | null): HTMLElement | null {
  const isOwn = meId !== null && row.user_id === meId;
  const name = isOwn
    ? t('canvas.youRedaktiruete')
    : resolveLockHolderName(row.user_id) ?? row.user_id;
  const badge = span('🔒', 'cloud-lock-badge' + (isOwn ? ' own' : ''));
  setTooltip(badge, isOwn ? t('canvas.youRedaktirueteEtuThought') : t('canvas.redaktiruet', name));
  // Suppress click/dblclick so the cloud keeps its normal navigation.
  for (const evt of ['click', 'dblclick', 'contextmenu'] as const) {
    badge.addEventListener(evt, (e) => {
      e.stopPropagation();
    });
  }
  return badge;
}

/**
 * Sync the lock badge on a single cloud (or any element) to the current
 * cache state. Removes a stale badge if the lock has been released, adds a
 * fresh one if acquired. Called once on build (above) and again on every
 * `lockCacheTick` bump via {@link scheduleLockBadgeRefresh}.
 */
function refreshCloudLockBadges(
  host: HTMLElement,
  entityType: string,
  entityId: string,
): void {
  // Wipe any stale badge first so we don't end up with duplicates when the
  // holder changes mid-session.
  for (const old of Array.from(host.querySelectorAll('.cloud-lock-badge'))) {
    old.remove();
  }
  const row = store.state.lockCache[`${entityType}:${entityId}`];
  if (row === undefined) {
    host.classList.remove('locked-by-other', 'locked-by-self');
    return;
  }
  const meId = store.state.me?.id ?? null;
  const isOwn = meId !== null && row.user_id === meId;
  host.classList.toggle('locked-by-other', !isOwn);
  host.classList.toggle('locked-by-self', isOwn);
  const badge = buildLockBadge(row, meId);
  if (badge !== null) host.append(badge);
}

/**
 * Re-paint every cloud's lock badge. Cheap (queries only `.cloud` elements
 * inside the canvas host) and called from `store.subscribe` on every
 * `lockCacheTick` bump. The subscribers are wired once from `boot()` via
 * {@link wireLockBadgeRefresh}.
 */
let lockBadgeRefreshWired = false;
function wireLockBadgeRefresh(): void {
  if (lockBadgeRefreshWired) return;
  lockBadgeRefreshWired = true;
  lockBadgeUnsubscribe = store.subscribe(() => {
    // `lockCacheTick` is bumped on every cache transition; use it as the
    // signal so unrelated store updates do not re-paint badges.
    void store.state.lockCacheTick;
    // Use the canvas's own module-level host (set by `mountCanvas`), NOT a
    // global `document.querySelector('.canvas-host')` — the real workspace
    // host element is `div('canvas view-host')` (screens/workspace.ts), so
    // the selector never matched and the subscriber silently bailed: the
    // badge only appeared on a full cloud rebuild (ошибка cdffbf6c).
    const root = host;
    if (root === null) return;
    for (const cloud of root.querySelectorAll<HTMLElement>('.cloud')) {
      const id = cloud.dataset['id'];
      if (id === undefined) continue;
      refreshCloudLockBadges(cloud, 'thought', id);
    }
  });
}

/** Ids physically overridden by the session's current layer (S11, §10.3) —
 * rebuilt per render; the lists are small (the layer's own shadow rows). */
function overriddenThoughtIds(): Set<string> {
  return new Set(store.state.layerOverrides.thought_ids);
}

/**
 * Marks a cloud whose thought is overridden by the current layer (S11):
 * a dashed outline plus a small layer badge in the top-right corner — the
 * canvas always shows the RESOLVED state (§4.1), the badge tells the user
 * this particular card carries a layer version and will travel with a merge.
 */
function markOverriddenCloud(cloud: HTMLElement, id: string): void {
  if (!overriddenThoughtIds().has(id)) return;
  cloud.classList.add('overridden');
  const badge = span('', 'cloud-layer-badge');
  badge.append(svgIcon('layers', 15));
  setTooltip(badge, t('canvas.thoughtChangedTekuschemLayerItsEdit'));
  cloud.append(badge);
}

/**
 * Renders the focus cloud (08-ui-spec.md §2.2.2): variable width, up to 3
 * title lines, ellipses filled when incoming/outgoing links exist. The base
 * cloud (icon, colours, font, dim/trash state, gestures) comes from the shared
 * factory; the canvas adds its domain pieces — ellipses, indicators, layer and
 * lock badges.
 */
function renderFocusRow(focus: FocusResponse): void {
  if (focusRow === null) return;
  clear(focusRow);
  const thought = focus.focused;
  focusCloudEl = null;

  const cloud = createThoughtCloud(thought, {
    profile: 'canvas',
    actions: {
      onClick: (id) => {
        // The cloud drag gesture suppresses the click that follows a real drag
        // (suppressNextCanvasClick, drag-cloud.ts) — same guard the hand-rolled
        // handler had.
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        // Click sets the keyboard cursor on this cloud so subsequent arrows
        // (and Alt+←/→ in manual mode) move from the just-clicked
        // cloud, not from wherever the cursor happened to be. The editor halo
        // and the cursor frame are independent — both follow this click.
        setCursor(id);
        openThoughtInEditor(id);
      },
      // A click on the focus cloud returns the editor to the focused thought
      // (same as a click on empty canvas space); a double-click would refocus
      // the same thought — a no-op. The factory's deferred single click lets a
      // quick second click cancel it instead of triggering two editor
      // navigations back-to-back (the "editor shaking" the bug reports
      // describe) — the dblclick action is intentionally absent.
      onCtrlClick: (id) => selectionHooks?.onCloudClick(id),
      onContextMenu: (event, id) => {
        // Правый клик делает мысль под меню текущей кареткой карты (ошибка
        // 2029119a, требование 3cc99fb8): пункт меню и его сочетание — одна мысль.
        setCursor(id);
        showThoughtContextMenu(event, { id, title: thought.title, dir: 'siblings' });
      },
      onTrashBadgeClick: (id) => {
        const networkId = store.state.networkId;
        if (networkId === null) return;
        void openThoughtDeleteDialog(networkId, { id, title: thought.title });
      },
    },
  });
  cloud.classList.add('focus-cloud');
  // Halo of the open-in-editor thought (§2.2.4): when the editor follows the
  // focus (`editorTarget=null`), the FOCUS cloud is exactly the thought open in
  // the editor — it carries the solid frame (единое определение
  // `currentThoughtId()`, задача e80da89f п.2а). Fast-path repaint of the halo
  // is handled by the store subscriber; this covers the full rebuild.
  if (currentThoughtId() === thought.id) cloud.classList.add('halo');

  const parents = groupByThought(focus.parents).length;
  const children = groupByThought(focus.children).length;

  const topEllipse = div('ellipse ellipse-top');
  const bottomEllipse = div('ellipse ellipse-bottom');
  if (parents > 0) topEllipse.classList.add('filled');
  if (children > 0) bottomEllipse.classList.add('filled');
  setTooltip(topEllipse, t('canvas.incomingLink', parents));
  setTooltip(bottomEllipse, t('canvas.outgoingLink', children));
  wireEllipseDrag(topEllipse, thought.id, thought.title, 'parent');
  wireEllipseDrag(bottomEllipse, thought.id, thought.title, 'child');
  markNeighborsPreview(topEllipse, thought.id, neighborsDirForEllipse('top'), thought.title);
  markNeighborsPreview(bottomEllipse, thought.id, neighborsDirForEllipse('bottom'), thought.title);

  // Indicator row identical to the zone clouds: ⏰/📝/📅/📎 under the title.
  // Ряд строит общая фабрика облачка, ⏰ (напоминания, элемент ba827eb6) уже
  // стоит в нём первой; холст дописывает счётчики.
  const ind = cloud.querySelector<HTMLElement>(':scope > .cloud-main > .cloud-ind');
  const focusPerm = span('📝', 'ind ind-comment dim');
  const focusChrono = span('📅', 'ind ind-chrono dim');
  const focusAtt = span('📎', 'ind ind-att dim');
  markCommentPreview(focusPerm, 'thought', thought.id, thought.title);
  markChronoPreview(focusChrono, 'thought', thought.id, thought.title);
  markAttachmentsPreview(focusAtt, 'thought', thought.id, thought.title);
  ind?.append(focusPerm, focusChrono, focusAtt);

  cloud.prepend(topEllipse);
  cloud.append(bottomEllipse);
  markOverriddenCloud(cloud, thought.id);
  refreshCloudLockBadges(cloud, 'thought', thought.id);
  focusRow.append(cloud);
  focusCloudEl = cloud;
  // Фокус-облачко — часть видимого набора индикаторов; набор применяется
  // после того, как узел попал в DOM (кэш патчит существующие ячейки).
  focusIndicatorId = thought.id;
  syncCanvasIndicatorInterest();
}

/** Groups neighbour rows by thought id, attaching cached refs. */
function groupByThought(neighbors: FocusNeighbor[]): ZoneEntry[] {
  const byId = new Map<string, ZoneEntry>();
  for (const neighbor of neighbors) {
    let entry = byId.get(neighbor.id);
    if (entry === undefined) {
      entry = { id: neighbor.id, links: [], ref: refCache.get(neighbor.id) ?? null };
      byId.set(neighbor.id, entry);
    }
    entry.links.push(neighbor);
  }
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// Sector pagination (задача c8fa74ba)
// ---------------------------------------------------------------------------

/** Neighbours of a zone for the current focus: first page from the focus
 *  response plus every page appended by scrolling the sector. */
function zoneNeighbors(
  dir: 'parents' | 'siblings' | 'children',
  focus: FocusResponse,
): FocusNeighbor[] {
  const appended = zoneAppended.get(dir);
  return appended === undefined ? focus[dir] : focus[dir].concat(appended);
}

/** Is the children zone currently showing a view run result (not real children)? */
function isChildrenViewResult(): boolean {
  const zone = zones?.['children'];
  return zone !== undefined && zone.classList.contains('zone-children-view-result');
}

/**
 * Resets the paged sectors for a freshly focused thought: appended pages and
 * counters are dropped, the exclusivity set is seeded from the focus response
 * (its zones are already exclusive server-side), in-flight page requests are
 * invalidated by the bumped token, and the supplemental edge set is cleared so
 * the overlay falls back to `focus.edges`.
 */
function resetZonePaging(focus: FocusResponse): void {
  zoneAppended.clear();
  zonePaging.clear();
  // Полный состав зон прежнего фокуса не годится для меню нового (задача
  // 10f61d81): «всё уже добавлено» обязано считаться от нового состава.
  zoneBulkComplete.clear();
  // The next reconcile has nothing to compare a freshly focused neighbourhood
  // against (see `reconcileZoneTotals`).
  zoneNeighbourhoodSignature = null;
  zonePagingToken++;
  setSupplementalEdges(null);
  zoneVisibleIds = new Set<string>([
    focus.focused.id,
    ...focus.parents.map((n) => n.id),
    ...focus.children.map((n) => n.id),
    ...focus.siblings.map((n) => n.id),
  ]);
}

/**
 * Fetches the total neighbour count of every zone (in the background) so the
 * count indicators can show it. `limit: 1` keeps the payload tiny — the focus
 * response already delivered the first page; only `meta.total` is needed here.
 * The first-page offset is therefore the server page size clamped to the total
 * (the focus response was fetched with the same default page size).
 */
async function ensureZoneTotals(focus: FocusResponse): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const token = zonePagingToken;
  for (const dir of ZONE_DIRS) {
    void loadZoneTotal(networkId, focus, dir, token);
  }
}

/** Loads one zone's total count and enables pagination for it. */
async function loadZoneTotal(
  networkId: string,
  focus: FocusResponse,
  dir: 'parents' | 'siblings' | 'children',
  token: number,
): Promise<void> {
  const total = await readZoneTotal(networkId, focus, dir, token);
  if (total === null) return;
  const counters = createZonePaging();
  const plan = planZoneReconcile(counters, total);
  counters.total = plan.counters.total;
  counters.loaded = plan.counters.loaded;
  zonePaging.set(dir, counters);
  paintZoneIndicators();
  // A tall window / tiny zone may already sit at the bottom — try once.
  void maybeLoadMoreZone(dir);
}

/**
 * Общее количество мыслей сектора по серверу; `null` — запрос не удался или
 * окрестность успела смениться (в полёте ответ уже не нужен).
 *
 * `limit: 1` держит ответ крошечным: ответ фокуса уже принёс первую порцию,
 * здесь читается только `meta.total`.
 */
async function readZoneTotal(
  networkId: string,
  focus: FocusResponse,
  dir: 'parents' | 'siblings' | 'children',
  token: number,
): Promise<number | null> {
  try {
    const linkFilter = await resolveEffectiveCanvasLinkFilter(networkId).catch(() => undefined);
    const { sort, order } = focus.sorts[dir];
    const page = await etn.thoughts.neighborsPage(
      networkId,
      focus.focused.id,
      dir,
      1,
      0,
      sort,
      order,
      linkFilter,
    );
    if (token !== zonePagingToken || store.state.focus?.focused.id !== focus.focused.id) return null;
    return page.total;
  } catch {
    // Best effort: the indicator keeps its previous number and scrolling retries.
    return null;
  }
}

/**
 * Сверка секторов по свежему ответу фокуса на ТОМ ЖЕ фокусе — зовётся из
 * подписчика до fast-path: смена количества или состава окрестности может не
 * менять ничего рисуемого (новая мысль за загруженной порцией), и обычная
 * ветка перерисовки её бы пропустила (ошибка ec5ba58c). Смену фокуса
 * отрабатывает `render()` (сброс порций + чтение количеств).
 */
function syncZoneTotalsWithFreshFocus(): void {
  const focus = store.state.focus;
  // Пара снимается ВМЕСТЕ с focus — до первого await: поздний ответ
  // `reconcileZoneTotals` не должен перечитывать рёбра сети, которую уже
  // сменили (принцип фикса ff5efa1a, замечание верификатора).
  const pair = currentScreenPair();
  if (focus === null || focus === lastFocusResponse) return;
  if (focus.focused.id !== lastFocusId) return;
  lastFocusResponse = focus;
  // Подгруженные рёбра — снимок `POST /thoughts/edges` по видимым мыслям,
  // обновляется только при догрузке порции или здесь. Удаление связи между
  // ДВУМЯ подгруженными соседями (её нет и не будет в `focus.edges`) снимок не
  // трогает — линия висела бы до смены фокуса. Перечитываем снимок на свежем
  // ответе ТОГО ЖЕ фокуса после сверки секторов (её догрузка успевает
  // пополнить видимый набор, и запрос идёт по устоявшемуся составу мыслей;
  // ошибка c02ff7dc). Общие рёбра фокуса чинятся самим `edgeSource` — снимок их
  // не хранит.
  void reconcileZoneTotals(focus).then(() => {
    if (hasSupplementalEdges()) void refreshZoneEdges(focus, pair);
  });
}

/**
 * Сверяет сектора со свежим ответом фокуса, когда фокус НЕ менялся (ошибка
 * ec5ba58c). Своя запись ребра не поднимает версию мысли, а собственное событие
 * приходит асинхронно (B1) — без этой сверки индикатор-число показывал старое
 * количество, а мысль, добавленная за уже загруженный префикс, не появлялась в
 * секторе до смены фокуса.
 *
 * Что делает:
 *  - перечитывает `meta.total` каждого сектора и переносит его в счётчики, не
 *    теряя показанные облачка ({@link planZoneReconcile});
 *  - если количество выросло — дотягивает ОДНУ порцию: при порядке `created`
 *    (по умолчанию) и `manual` новая мысль встаёт в хвост списка, то есть за
 *    первой порцией. Сектор на тысячи мыслей сознательно остаётся за скроллом —
 *    дотягивать его целиком из-за одной новой мысли нельзя (ради этого и
 *    вводилась пагинация, задача c8fa74ba);
 *  - если окрестность (наборы первой порции, рёбра, количества) изменилась —
 *    уведомляет открытую карточку, что значения свойств надо перечитать:
 *    таблица свойств читает снимок значений при построении и о правке ребра
 *    иначе не узнает (её полная пересборка гейтится версией мысли, а версия от
 *    ребра не меняется).
 */
async function reconcileZoneTotals(focus: FocusResponse): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const token = zonePagingToken;
  const signature = zoneNeighbourhoodSignatureOf(focus);
  // Первая сверка после смены фокуса сравнивать не с чем: карточка к этому
  // моменту уже перестроена сменой фокуса.
  let neighbourhoodChanged = zoneNeighbourhoodSignature !== null
    && zoneNeighbourhoodSignature !== signature;
  zoneNeighbourhoodSignature = signature;
  // Свежий ответ ТОГО ЖЕ фокуса обновляет состав первой порции секторов, а
  // `zoneVisibleIds` был посеян только при смене фокуса. Синхронизируем набор
  // (вместе с уже подгруженными порциями), иначе догрузка может повторно
  // принять мысль, уже показанную ответом фокуса (ошибка 31ed1d43).
  zoneVisibleIds = new Set<string>([
    focus.focused.id,
    ...focus.parents.map((n) => n.id),
    ...focus.children.map((n) => n.id),
    ...focus.siblings.map((n) => n.id),
    ...[...zoneAppended.values()].flatMap((list) => list.map((n) => n.id)),
  ]);
  // Количества читаются параллельно: сверка едет на каждом свежем ответе
  // фокуса, три последовательных запроса вместо одного круга — лишняя задержка.
  const totals = await Promise.all(
    ZONE_DIRS.map((dir) => readZoneTotal(networkId, focus, dir, token)),
  );
  const toTopUp: Array<'parents' | 'siblings' | 'children'> = [];
  ZONE_DIRS.forEach((dir, index) => {
    const total = totals[index];
    if (total === null || total === undefined) return;
    const counters = zonePaging.get(dir);
    // Длина свежей первой порции ответа фокуса — строки уже показаны, префикс
    // «израсходованного» не может быть меньше (ошибка 31ed1d43).
    const plan = planZoneReconcile(counters ?? createZonePaging(), total, undefined, focus[dir].length);
    if (counters !== undefined && plan.counters.total !== counters.total) {
      neighbourhoodChanged = true;
    }
    const next = counters ?? createZonePaging();
    next.loaded = plan.counters.loaded;
    next.total = plan.counters.total;
    zonePaging.set(dir, next);
    if (plan.grew) toTopUp.push(dir);
  });
  paintZoneIndicators();
  for (const dir of toTopUp) await appendNextZonePage(dir);
  // Состав окрестности изменился — собранный ранее полный состав зоны больше
  // не является полным (задача 10f61d81): меню обязано собрать заново.
  if (neighbourhoodChanged) zoneBulkComplete.clear();
  if (neighbourhoodChanged) notifyPropertyValuesRefreshed();
}

/**
 * Подпись окрестности фокуса: составы первых порций секторов и рёбра видимых
 * мыслей. Первых порций достаточно вместе с количествами: мысль за префиксом
 * подписи не меняет, но её видно по росту `meta.total` (см.
 * {@link reconcileZoneTotals}). Рёбра сверяются без учёта порядка — он не
 * определён контрактом ответа фокуса.
 */
function zoneNeighbourhoodSignatureOf(focus: FocusResponse): string {
  const zones = ZONE_DIRS.map((dir) => `${dir}:${focus[dir].map((n) => n.id).join(',')}`);
  const edges = focus.edges.map((e) => e.id).sort().join(',');
  return [...zones, `edges:${edges}`].join('|');
}

/**
 * Appends the next page of a zone when the sector is scrolled near its bottom.
 */
async function maybeLoadMoreZone(
  dir: 'parents' | 'siblings' | 'children',
): Promise<void> {
  const zone = zones?.[dir];
  if (zone === null || zone === undefined) return;
  // Нижняя зона в режиме отбора: динамическая пагинация идёт по `views.run`
  // с offset, а не по соседям фокуса (ошибка 4493811f).
  if (dir === 'children' && isChildrenViewResult()) {
    await maybeLoadMoreViewResult(zone);
    return;
  }
  const counters = zonePaging.get(dir);
  if (counters === undefined) return;
  if (
    !shouldLoadMore(counters, {
      scrollTop: zone.scrollTop,
      clientHeight: zone.clientHeight,
      scrollHeight: zone.scrollHeight,
    })
  ) {
    return;
  }
  await appendNextZonePage(dir);
}

/**
 * Показать строку результата отбора, пришедшую в фоне (ошибка adb00b04):
 * прокручивает нижнюю зону к строке, чтобы автоматически открылась страница
 * пагинации с только что созданной мыслью. Высоты ещё не измеренных строк —
 * оценка; следующий проход раскладки уточнит позицию.
 */
function revealViewResultEntry(id: string): void {
  const zone = zones?.['children'];
  if (zone === undefined) return;
  const entries = zoneData.get('children') ?? [];
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  const grid = zoneGridOf('children');
  if (grid === null) return;
  const geom = cloudGeom(store.state.cloudWidth, store.state.cloudGap, store.state.canvasZoom);
  const estimate = cloudHeight(
    store.state.cloudWidth,
    store.state.canvasZoom,
    CLOUD_TITLE_LINES_MIN,
  );
  const heights = rowHeights.get('children') ?? [];
  const row = Math.floor(index / grid.cols);
  let top = 0;
  for (let i = 0; i < row; i += 1) top += (heights[i] ?? estimate) + geom.gap;
  zone.scrollTop = Math.max(0, top);
  renderZoneContent('children');
}

/**
 * Догружает следующую порцию результата активного отбора, когда нижняя зона
 * подошла к нижней границе прокрутки (ошибка 4493811f, требование
 * «динамическая пагинация»). Строки дописываются инкрементально; счётчик
 * индикатора берётся из `meta.total` и от подгрузки не меняется.
 */
async function maybeLoadMoreViewResult(zone: HTMLElement): Promise<void> {
  if (!hasMoreViewResult()) return;
  if (
    !isNearBottom({
      scrollTop: zone.scrollTop,
      clientHeight: zone.clientHeight,
      scrollHeight: zone.scrollHeight,
    })
  ) {
    return;
  }
  const focus = store.state.focus;
  if (focus === null) return;
  // Пара — вместе с фокусом: догрузка не должна уйти в сеть, которая уже
  // сменилась, пока нижняя зона листалась (ошибка ff5efa1a).
  const pair = currentScreenPair();
  const result = await loadMoreViewResult(focus.focused.id, pair);
  if (result === null) return;
  renderZone('children', viewResultToZoneEntries(result, focus));
  paintZoneIndicators();
}

/**
 * Дотягивает ОДНУ следующую порцию сектора и перерисовывает его. Дубликаты
 * фильтруются по {@link zoneVisibleIds}, поэтому исключительность секторов
 * ответа фокуса сохраняется и между порциями; принятые строки добавляются к
 * сектору инкрементально — карта целиком не пересобирается, облачко фокуса не
 * двигается.
 */
async function appendNextZonePage(
  dir: 'parents' | 'siblings' | 'children',
): Promise<void> {
  const counters = zonePaging.get(dir);
  if (counters === undefined) return;
  if (dir === 'children' && isChildrenViewResult()) return;
  const focus = store.state.focus;
  const networkId = store.state.networkId;
  if (focus === null || networkId === null) return;
  // Пара — вместе с фокусом: догрузка сектора не должна адресовать сменившуюся
  // сеть (запросы идут снятой сетью, ответ отбрасывает zonePagingToken).
  const pair = currentScreenPair();
  const token = zonePagingToken;
  counters.loading = true;
  try {
    const linkFilter = await resolveEffectiveCanvasLinkFilter(networkId).catch(() => undefined);
    const { sort, order } = focus.sorts[dir];
    let appendedAny = false;
    const acceptedIds: string[] = [];
    // Bounded loop: a page fully consumed by the exclusivity filter (all rows
    // already shown elsewhere) must not stall the sector — fetch the next one.
    for (let guard = 0; guard < 20 && counters.loaded < counters.total; guard++) {
      const page = await etn.thoughts.neighborsPage(
        networkId,
        focus.focused.id,
        dir,
        ZONE_PAGE_SIZE,
        counters.loaded,
        sort,
        order,
        linkFilter,
      );
      if (token !== zonePagingToken) return;
      counters.total = page.total;
      if (page.items.length === 0) {
        counters.loaded = counters.total;
        break;
      }
      counters.loaded += page.items.length;
      const accepted: FocusNeighbor[] = [];
      for (const neighbor of page.items) {
        if (zoneVisibleIds.has(neighbor.id)) continue;
        zoneVisibleIds.add(neighbor.id);
        accepted.push(neighbor);
      }
      if (accepted.length > 0) {
        const list = zoneAppended.get(dir) ?? [];
        list.push(...accepted);
        zoneAppended.set(dir, list);
        for (const neighbor of accepted) acceptedIds.push(neighbor.id);
        appendedAny = true;
        break;
      }
    }
    if (appendedAny) {
      renderZone(dir, groupByThought(zoneNeighbors(dir, focus)));
      paintZoneIndicators();
      // Colours/icon of the appended clouds come from the ref cache, which
      // the focus response only seeded for the first page — resolve the new
      // ids and repaint the zone when they arrive (best effort).
      void resolveZoneRefs(networkId, acceptedIds).then(() => {
        if (token !== zonePagingToken) return;
        renderZone(dir, groupByThought(zoneNeighbors(dir, focus)));
      });
      void refreshZoneEdges(focus, pair);
    }
  } catch {
    // Best effort: the next scroll of the sector retries.
  } finally {
    counters.loading = false;
  }
}

/** Отмена сбора полного состава: фокус/сеть/режим сменились в полёте. */
const ZONE_BULK_CANCELLED = Symbol('zone-bulk-cancelled');

/**
 * Снимок состава зоны для массовых команд её контекстного меню
 * (задача 10f61d81): размер, загруженные id, полный состав из кэша, идёт ли
 * сбор и доступен ли результат отбора. Меню зоны читает только этот снимок —
 * внутренние карты пагинации остаются приватными холста.
 */
export function getZoneBulkSnapshot(
  dir: 'parents' | 'siblings' | 'children',
): ZoneBulkSnapshot {
  const focus = store.state.focus;
  if (focus === null) return EMPTY_ZONE_BULK;
  const collecting = zoneBulkCollecting.get(dir) === true;
  const mode = getStripActiveMode();
  if (dir === 'children' && mode.kind === 'view') {
    const result = takeViewResult();
    const usable =
      getViewRunStatus() === 'ready' &&
      result !== null &&
      result.focusId === focus.focused.id &&
      result.viewId === mode.viewId &&
      result.unresolved === null;
    const total = usable ? result.total : -1;
    const knownIds = usable
      ? [...new Set(result.items.map((item) => item.id))]
      : [];
    const cache = zoneBulkComplete.get(dir);
    const completeIds =
      usable &&
      cache !== undefined &&
      cache.focusId === focus.focused.id &&
      cache.mode === 'view' &&
      cache.viewId === mode.viewId &&
      cache.total === total
        ? cache.ids
        : null;
    return {
      total,
      mode: 'view',
      collecting,
      viewUnavailable: !usable,
      knownIds,
      completeIds,
    };
  }
  const counters = zonePaging.get(dir);
  const total = counters?.total ?? -1;
  const knownIds = [
    ...new Set([
      ...focus[dir].map((neighbor) => neighbor.id),
      ...(zoneAppended.get(dir)?.map((neighbor) => neighbor.id) ?? []),
    ]),
  ];
  const cache = zoneBulkComplete.get(dir);
  const completeIds =
    cache !== undefined &&
    cache.focusId === focus.focused.id &&
    cache.mode === 'neighbors' &&
    cache.total === total
      ? cache.ids
      : null;
  return {
    total,
    mode: 'neighbors',
    collecting,
    viewUnavailable: false,
    knownIds,
    completeIds,
  };
}

/**
 * Полный состав зоны для «Добавить все к выделению» / «Удалить все из
 * выделения» (задача 10f61d81). Страницы собираются последовательно
 * (all-or-nothing): ошибка любой страницы пробрасывается, поэтому вызывающий
 * не меняет выделение и показывает уведомление с повтором.
 *
 * `null` — сбор отменён: фокус/сеть/режим нижней зоны сменились, пока шли
 * запросы (сценарий `4e226f47`: смена фокуса во время догрузки отменяет её и
 * выделение не меняется). Успешный сбор запоминается как полный состав зоны —
 * по нему меню гасит повторный пункт.
 */
export async function collectZoneFull(
  dir: 'parents' | 'siblings' | 'children',
  expectedFocusId?: string,
): Promise<string[] | null> {
  if (zoneBulkCollecting.get(dir) === true) return null;
  const networkId = store.state.networkId;
  const focus = store.state.focus;
  if (networkId === null || focus === null) return null;
  // Команда меню адресует зону, открытую в момент его показа: сменившийся
  // фокус — уже другая зона, выделение не меняется (требование 8).
  if (expectedFocusId !== undefined && focus.focused.id !== expectedFocusId) return null;
  const focusId = focus.focused.id;
  const mode = getStripActiveMode();
  const viewMode = dir === 'children' && mode.kind === 'view';
  const viewId = mode.kind === 'view' ? mode.viewId : null;
  const viewName = mode.kind === 'view' ? mode.viewName : null;
  if (viewMode && (viewId === null || viewName === null)) return null;
  const pair = currentScreenPair();
  /** Ответ прежнего фокуса/сети/режима не должен попасть в выделение. */
  const stale = (): boolean => {
    if (store.state.networkId !== networkId) return true;
    if (store.state.focus?.focused.id !== focusId) return true;
    if (pair === null || !isCurrentScreenPair(pair)) return true;
    const current = getStripActiveMode();
    if (viewMode) return current.kind !== 'view' || current.viewId !== viewId;
    return dir === 'children' && current.kind === 'view';
  };
  zoneBulkCollecting.set(dir, true);
  try {
    let ids: string[];
    let total: number;
    if (viewMode && viewName !== null) {
      const collected = await collectZonePages(
        async (offset, limit) => {
          const page = await etn.thoughtTypeViews.run(networkId, focusId, viewName, {
            limit,
            offset,
          });
          if (stale()) throw ZONE_BULK_CANCELLED;
          return { items: page.data, total: page.meta.total };
        },
        VIEW_PAGE_SIZE,
        focusId,
      );
      ids = collected.ids;
      total = collected.total;
    } else {
      const linkFilter = await resolveEffectiveCanvasLinkFilter(networkId).catch(() => undefined);
      if (stale()) return null;
      const { sort, order } = focus.sorts[dir];
      const collected = await collectZonePages(
        async (offset, limit) => {
          const page = await etn.thoughts.neighborsPage(
            networkId,
            focusId,
            dir,
            limit,
            offset,
            sort,
            order,
            linkFilter,
          );
          if (stale()) throw ZONE_BULK_CANCELLED;
          return { items: page.items, total: page.total };
        },
        ZONE_PAGE_SIZE,
        focusId,
      );
      ids = collected.ids;
      total = collected.total;
    }
    if (stale()) return null;
    zoneBulkComplete.set(dir, {
      focusId,
      mode: viewMode ? 'view' : 'neighbors',
      viewId,
      total,
      ids,
    });
    return ids;
  } catch (err) {
    if (err === ZONE_BULK_CANCELLED) return null;
    throw err;
  } finally {
    zoneBulkCollecting.delete(dir);
  }
}

/**
 * Re-fetches every active link among the currently VISIBLE thoughts (focus +
 * all appended pages) and hands them to the link overlay. Beyond the first
 * page the focus response's `edges` no longer covers the neighbourhood, so the
 * overlay is fed the authoritative set from `POST /thoughts/edges`; the edges
 * already in `focus.edges` are dropped from the snapshot so the overlay renders
 * shared edges from the live focus response (ошибка c02ff7dc).
 */
async function refreshZoneEdges(
  focus: FocusResponse,
  pair: ScreenPair | null,
): Promise<void> {
  // Сеть — из пары, снятой вместе с фокусом; устаревший вызов не адресует
  // мысли прежней сети в новой (ошибка ff5efa1a).
  if (pair === null || !isCurrentScreenPair(pair)) return;
  const networkId = pair.networkId;
  const token = zonePagingToken;
  const ids = [...zoneVisibleIds];
  try {
    // Снимок обязан уважать активный фильтр типов связей — тот же, что уходит
    // фокусу и порциям секторов (ошибка a617b4c6); иначе на холст вернутся
    // рёбра отфильтрованных типов.
    const linkFilter = await resolveEffectiveCanvasLinkFilter(networkId).catch(() => undefined);
    if (!isCurrentScreenPair(pair)) return;
    const edges = await etn.structures.edges(
      networkId,
      ids,
      store.state.showInactive,
      linkFilter,
    );
    if (token !== zonePagingToken || !isCurrentScreenPair(pair)) return;
    setSupplementalEdges(edges, focus.edges ?? []);
    redrawLinks?.();
  } catch {
    // Best effort: the overlay keeps drawing the focus response's edges.
  }
}

/** Writes one sector's floating count overlay; `null` hides it. */
function setZoneIndicator(
  dir: 'parents' | 'siblings' | 'children',
  label: string | null,
): void {
  const el = zoneCountEls[dir];
  if (el === null) return;
  if (label === null) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  if (el.textContent !== label) el.textContent = label;
  el.classList.remove('hidden');
}

/**
 * Refreshes every sector's count overlay from the current state: parents and
 * siblings show their server total; the children zone shows the view-result
 * size while a view is active, otherwise the same server total.
 */
function paintZoneIndicators(): void {
  setZoneIndicator('parents', zoneCountLabel(zonePaging.get('parents')?.total ?? -1));
  setZoneIndicator('siblings', zoneCountLabel(zonePaging.get('siblings')?.total ?? -1));
  if (isChildrenViewResult()) {
    // Нижняя зона в режиме отбора показывает РЕАЛЬНОЕ общее число мыслей
    // отбора (`meta.total`), а не длину загруженной порции (ошибка 4493811f).
    setZoneIndicator('children', zoneCountLabel(takeViewResult()?.total ?? -1));
  } else {
    setZoneIndicator('children', zoneCountLabel(zonePaging.get('children')?.total ?? -1));
  }
}

/**
 * Подпись внешнего вида счётчиков: тема, режим, активный слой, картинка и
 * ФАКТИЧЕСКИЙ фон под плашкой. Всё, от чего зависит цвет цифры, но что НЕ
 * входит в {@link canvasRenderKey} — смена любой части требует пересчёта
 * inline-цвета немедленно (ошибка f245c5ac).
 *
 * Фон читается из живых CSS-переменных (`--layer-bg` слоя, иначе `--bg`
 * темы), а не выводится из id слоя: правка цвета активного слоя («Свойства
 * слоя» → «Фон холста» → Сохранить) перезаписывает `--layer-bg`, оставляя id
 * прежним (блокер проверки fef9350f), поэтому ключ по id такую правку не
 * видел. Ключ вычисляется ТОЛЬКО внутри подписки на store: смена фона без
 * тика store (hot-reload CSS/темы, прямая правка переменной) подхватывается
 * ближайшим тиком store, а не отдельным слушателем.
 * Одно чтение стиля на тик store — как в `refreshWallpaperBackdrop`.
 */
function zoneChromeKey(): string {
  const s = store.state;
  const rootStyle = getComputedStyle(document.documentElement);
  const layerBg = rootStyle.getPropertyValue('--layer-bg').trim();
  const background = layerBg !== '' ? layerBg : rootStyle.getPropertyValue('--bg').trim();
  const wallpaper = document.documentElement.getAttribute?.(WALLPAPER_ATTR) ?? '';
  // Фоновый цвет карты (задача ad682693): плашка счётчика над ним тоже
  // непрозрачная `--surface`, как у картинки, — смена атрибута обязана
  // перекрасить цифры немедленно.
  const canvasColor = document.documentElement.getAttribute?.(CANVAS_COLOR_ATTR) ?? '';
  return `${s.uiTheme}|${s.theme}|${s.currentLayer?.id ?? ''}|${wallpaper}|${canvasColor}|${background}`;
}

/**
 * Немедленная перекраска счётчиков зон: запоминает текущую подпись внешнего
 * вида и пересчитывает inline-цвет/позиции всех индикаторов. Точка входа для
 * событий, которые меняют плашку под цифрой без полного рендера канвы —
 * смена темы/режима/слоя (store) и асинхронная смена картинки.
 */
function refreshZoneCounterChrome(): void {
  lastZoneChromeKey = zoneChromeKey();
  positionZoneIndicators();
}

/**
 * Pins each count overlay to the top-right corner of its zone (canvas-space) and
 * picks the number colour from the ACTUAL plate under it (вердикт проверки
 * 80324150, круг 2): with a wallpaper the plate is opaque `--surface`, without
 * one — `--surface` mixed 78 % over the effective zone background. The
 * background is the LAYER's own colour when the active layer carries one
 * (`--layer-bg`, 13-layers.md §2.2a) and the theme `--bg` otherwise: reading
 * `--bg` alone gave white text on the white plate in blue-topaz light
 * (1.00 : 1) and a colour picked against a background the counter does not sit
 * on in a coloured layer.
 * Called from {@link updateFocusBand} on every render, host resize and splitter
 * drag, and from the store subscription on theme/mode/layer changes.
 */
function positionZoneIndicators(): void {
  if (host === null) return;
  const hostRect = host.getBoundingClientRect();
  const rootStyle = getComputedStyle(document.documentElement);
  const surface = rootStyle.getPropertyValue('--surface').trim();
  const layerBg = rootStyle.getPropertyValue('--layer-bg').trim();
  const themeBg = layerBg !== '' ? layerBg : rootStyle.getPropertyValue('--bg').trim();
  // DOM-заглушки тестов могут не иметь getAttribute — состояние подложки тогда
  // считается выключенным (плашка в основе); рабочая ветка с картинкой или
  // фоновым цветом карты — ниже. Фоновый цвет даёт ту же непрозрачную плашку
  // `--surface`, что и картинка, поэтому цвет цифр считается от неё.
  const wallpaperOn =
    document.documentElement.getAttribute?.(WALLPAPER_ATTR) === 'on' ||
    document.documentElement.getAttribute?.(CANVAS_COLOR_ATTR) === 'on';
  const color = zoneCountTextColor(surface, themeBg, wallpaperOn);
  for (const dir of ZONE_DIRS) {
    const el = zoneCountEls[dir];
    const zone = zones?.[dir];
    if (el === null || zone === undefined) continue;
    const rect = zone.getBoundingClientRect();
    el.style.top = `${Math.round(rect.top - hostRect.top + 6)}px`;
    el.style.left = `${Math.round(rect.right - hostRect.left - 6)}px`;
    el.style.color = color;
  }
}

/**
 * Titles of the visible parents/children of every displayed thought — the
 * endpoint titles of the focus response's `edges` (08-ui-spec.md §2.2.3).
 * Kept for the current focus; the zone clouds shorten compound names against
 * them. The focused thought itself always shows its full name (the focus row).
 */
let relatedTitles = new Map<string, string[]>();

/**
 * Maps each displayed thought to the titles of its visible (displayed) related
 * thoughts — **only the focused thought** is the source of related titles for
 * the zone clouds (08-ui-spec.md §2.2.3, requirement cf9601fa): outside the
 * focus, compound names hide parts equal to the title (or any part of the
 * title) of the thought in focus, never of any other visible thought.
 *
 * `focus.edges` carries every active link among the visible set (focus +
 * parents + siblings + children, 03-server-api.md §6.2), so it also contains
 * neighbour↔neighbour links that have nothing to do with the focused thought.
 * Including those would let a sibling named «Ошибки» make a child named
 * «Проект А.Ошибки» render as «Проект А» even when the focus is unrelated —
 * a regression reported in error cbb91b62. Only edges incident to the
 * focused thought contribute to the map; neighbour↔neighbour edges are
 * ignored so a thought's display name depends solely on the focus.
 */
export function visibleRelatedTitles(focus: {
  focused: { id: string; title: string };
  parents: FocusNeighbor[];
  siblings: FocusNeighbor[];
  children: FocusNeighbor[];
  edges: FocusEdge[];
}): Map<string, string[]> {
  const titleOf = new Map<string, string>();
  titleOf.set(focus.focused.id, focus.focused.title);
  for (const neighbor of [...focus.parents, ...focus.siblings, ...focus.children]) {
    titleOf.set(neighbor.id, neighbor.title);
  }
  const related = new Map<string, Set<string>>();
  const add = (id: string, title: string): void => {
    const set = related.get(id) ?? new Set<string>();
    set.add(title);
    related.set(id, set);
  };
  const focusedId = focus.focused.id;
  for (const edge of focus.edges) {
    if (edge.source_id === edge.target_id) continue;
    // Requirement cf9601fa — relatedTitles is built from the focus only:
    // neighbour↔neighbour edges must not pollute the cloud of a thought
    // whose only link to the focus is via a third party (regression cbb91b62).
    if (edge.source_id !== focusedId && edge.target_id !== focusedId) continue;
    const sourceTitle = titleOf.get(edge.source_id);
    const targetTitle = titleOf.get(edge.target_id);
    if (sourceTitle === undefined || targetTitle === undefined) continue;
    add(edge.source_id, targetTitle);
    add(edge.target_id, sourceTitle);
  }
  return new Map([...related].map(([id, titles]) => [id, [...titles]]));
}

/** Fetches missing refs for all neighbours of a focus response. */
async function enrichRefs(
  focus: FocusResponse,
  pair: ScreenPair | null,
): Promise<void> {
  // Сеть — из пары, снятой вместе с фокусом: рендер, начавшийся до смены сети,
  // не должен резолвить мысли прежней сети в новой (ошибка ff5efa1a).
  if (pair === null || !isCurrentScreenPair(pair)) return;
  const networkId = pair.networkId;
  const ids = [...focus.parents, ...focus.children, ...focus.siblings]
    .map((n) => n.id)
    .filter((id) => !refCache.has(id));
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  try {
    const resolved = await resolveThoughtRefs(networkId, unique);
    if (!isCurrentScreenPair(pair)) return;
    for (const ref of resolved) refCache.set(ref.id, ref);
  } catch {
    // Enrichment is best-effort: clouds render with default styling.
  }
}

/** Resolves the metadata of freshly appended sector clouds (colours/icon) into
 *  the ref cache — the focus response only enriched the first page. Best
 *  effort: failures leave those clouds with default styling. */
async function resolveZoneRefs(networkId: string, ids: string[]): Promise<void> {
  const missing = [...new Set(ids.filter((id) => !refCache.has(id)))];
  if (missing.length === 0) return;
  try {
    const resolved = await resolveThoughtRefs(networkId, missing);
    for (const ref of resolved) refCache.set(ref.id, ref);
  } catch {
    // Best effort.
  }
}

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

/**
 * Empty-zone hints; the double-click hint only where the gesture works (L19).
 * Геттеры: текст берётся в момент рендера — иначе константа зафиксировала бы
 * язык импорта модуля (ошибка ebed42d3).
 */
const ZONE_EMPTY_LABELS: Record<'parents' | 'siblings' | 'children', string> = {
  get parents() {
    return t('canvas.vliyayuschihThoughtsNoDvoynoyKlikAdd');
  },
  get siblings() {
    return t('canvas.siblings.rodstvennyhThoughtsNo');
  },
  get children() {
    return t('canvas.podchinennyhThoughtsNoDvoynoyKlikAdd');
  },
};

/**
 * Фаза нижней зоны в режиме отбора (ошибка 6d78ccab): `loading` — прогон
 * отбора в полёте, `error` — прогон отказал, `idle` — показывать обычное
 * содержимое (пусто/неразрешённый токен/строки результата). Ложное
 * «Подчинённых мыслей нет» при активном прогоне — дефект, который эта фаза
 * закрывает: «результата нет» больше не означает «отбор пуст».
 */
let childrenZonePhase: 'idle' | 'loading' | 'error' = 'idle';

/** Builds a grid zone with scroll → virtualization wiring. */
function buildZone(dir: 'parents' | 'siblings' | 'children'): HTMLElement {
  const zone = div(`zone zone-${dir}`);
  zone.dataset['dir'] = dir;

  const spacer = div('zone-spacer');
  const grid = div('zone-grid');
  const empty = div('zone-empty');
  empty.textContent = ZONE_EMPTY_LABELS[dir];
  // Floating per-zone count (задача c8fa74ba) — overlay above the grid,
  // positioned by `positionZoneIndicators()` on the canvas host.
  const count = div('zone-count hidden');
  count.setAttribute('aria-hidden', 'true');
  // Сектор счётчика: overlay живёт на хосте холста, а не в зоне, поэтому без
  // явного `data-dir` его нельзя адресовать ни стилям, ни GUI-проверкам.
  count.dataset['dir'] = dir;
  zoneCountEls[dir] = count;
  spacer.append(grid);
  zone.append(spacer, empty);
  // Overlay on the canvas host (not inside the scroller): the count must stay
  // pinned to the zone's top-right corner while its content scrolls.
  host?.append(count);

  let renderQueued = false;
  zone.addEventListener('scroll', () => {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(() => {
      renderQueued = false;
      if (host?.isConnected === true) {
        void renderZoneContent(dir);
        // Порционная подгрузка: порция запрашивается, когда окно сектора
        // подходит к нижней границе (задача c8fa74ba).
        void maybeLoadMoreZone(dir);
      }
    });
  });

  // A host resize — editor dock switch, panel/window splitter drag, plain
  // window resize — changes the zone box: recompute the column count and
  // re-anchor the grid right away, otherwise the clouds keep the previous
  // width's layout and a bottom/right-anchored zone grows a horizontal
  // scrollbar (ошибка 1deced69). Deliberately re-laid out in place instead of
  // through `render()`: `render()` starts with `finishFocusTransition()`, so a
  // resize mid-flight would snap a running focus animation.
  //
  // Наблюдается `border-box`, а не content-box: переключение полосы прокрутки
  // (spacer вырос/уменьшился) меняет ТОЛЬКО content-box, а раскладка зоны зависит
  // именно от него (`zone.clientWidth` → число колонок → окно виртуализации).
  // Наблюдение content-box замыкало контур «измерили высоты → вырос spacer →
  // появилась полоса → сузился content-box → новый renderZoneContent сам собой»:
  // сотни серий проходов и мерцание облачков (ошибка dc723634). Ширину держит и
  // `scrollbar-gutter: stable` у `.zone` — жёлоб полосы зарезервирован всегда.
  new ResizeObserver(() => {
    if (host?.isConnected === true) void renderZoneContent(dir);
  }).observe(zone, { box: 'border-box' });

  // Zone context menu (sorting, H15). Cloud drag-n-drop is wired once on the
  // canvas host in mountCanvas.
  zone.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showZoneContextMenu(event, dir);
  });

  // A double click on the zone's empty space opens the add-thought dialog
  // (L19): top-left adds a parent, bottom — a child (anchor: the focused
  // thought). A single click stays free of side effects (a plain click on the
  // canvas only clears the sticky link selection). The siblings zone gets no
  // gesture — the focus may have several parents, so there is no unambiguous
  // anchor. Double clicks on clouds keep their own handling; double clicks
  // with held modifiers are ignored.
  //
  // Жест работает и при активном отборе (ошибка 119b314f): «Добавить мысль»
  // подвешивает новую мысль к фокусу, отбор на это не влияет; блокировать
  // жест из-за временно отображаемого результата отбора — лишать
  // пользователя быстрого способа добавить ребёнка в фокус.
  zone.addEventListener('dblclick', (event) => {
    if (dir === 'siblings') return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target !== null && target.closest('.cloud') !== null) return;
    const focusId = store.state.focus?.focused.id;
    const focusTitle = store.state.focus?.focused.title;
    if (focusId === undefined) return;
    if (addDialogOpener !== null) {
      addDialogOpener({
        anchorId: focusId,
        anchorTitle: focusTitle,
        direction: dir === 'parents' ? 'parent' : 'child',
      });
    }
  });

  return zone;
}

/** Renders a zone from the current focus data. */
function renderZone(dir: 'parents' | 'siblings' | 'children', entries: ZoneEntry[]): void {
  const previous = zoneData.get(dir);
  // Тот же состав строк (перерисовка от инвалидации ref/индикаторов) сохраняет
  // измеренные высоты: сброс к оценкам в каждом полном рендере заново двигал
  // `.zone-spacer`, переключал полосу прокрутки и — через content-box — число
  // колонок; вместе с зонным `ResizeObserver` это держало самоподдерживающийся
  // цикл перестроек (ошибка dc723634). Смена СОСТАВА делает высоты неверными
  // здесь; смена ГЕОМЕТРИИ (масштаб, ширина облачка, число колонок) — тоже, но
  // видна и без полного рендера, поэтому проверяется на старте серии
  // ({@link rowHeightsGeometry}).
  const sameEntries =
    previous !== undefined &&
    previous.length === entries.length &&
    previous.every((entry, i) => entry.id === entries[i]?.id);
  zoneData.set(dir, entries);
  if (!sameEntries) rowHeights.delete(dir);
  renderZoneContent(dir);
}

/** Per-zone entry lists, kept between scroll-triggered re-renders. */
const zoneData = new Map<'parents' | 'siblings' | 'children', ZoneEntry[]>();

/** Directions of the paged map zones (the focus row is never counted). */
const ZONE_DIRS: readonly ('parents' | 'siblings' | 'children')[] = [
  'parents',
  'siblings',
  'children',
];

/**
 * Подпись ПРИМЕНЁННОГО расклада: id фокуса и id-порядок каждого сектора.
 * Успешная пересборка сверяет её с подписью прошлой — так рендер отличает
 * «применил новый расклад» от «перерисовал тот же». По смене подписи
 * расходуется одноразовый запрос FLIP-перехода (ошибка 4b14b468): идентичность
 * объекта ответа фокуса для этого не годится — подписчик стора
 * (`syncZoneTotalsWithFreshFocus`) поглощает её до рендера.
 */
function appliedZoneOrderSignature(focus: FocusResponse): string {
  return [
    focus.focused.id,
    ...ZONE_DIRS.map((dir) => (zoneData.get(dir) ?? []).map((entry) => entry.id).join(',')),
  ].join('|');
}

/**
 * Сбрасывает прокрутку зон к началу при смене фокуса (ошибка 1656ef58).
 *
 * Позиция прокрутки принадлежит прежнему набору соседей: окно виртуализации
 * `renderZoneContent` считается по `scrollTop` ДО обновления высоты spacer'а,
 * поэтому новый (меньший) набор рисовался бы со «сдвинутого» окна — пустые
 * места и не те мысли на экране.
 */
function resetZoneScroll(): void {
  if (zones === null) return;
  for (const dir of ZONE_DIRS) {
    const zone = zones[dir];
    if (zone.scrollTop !== 0) zone.scrollTop = 0;
  }
}

/**
 * Порционная подгрузка секторов (задача c8fa74ba). Серверный ответ фокуса
 * отдаёт первые {@link ZONE_PAGE_SIZE} мыслей каждого сектора; при скролле
 * сектора следующие порции догружаются в фоне через
 * `GET /thoughts/{id}/neighbors` с `limit`/`offset`, а плавающий индикатор
 * показывает общее количество (`meta.total`).
 */
const zoneAppended = new Map<'parents' | 'siblings' | 'children', FocusNeighbor[]>();
/** Счётчики порции каждого сектора (offset, total, идёт ли запрос). */
const zonePaging = new Map<'parents' | 'siblings' | 'children', ZonePagingCounters>();
/**
 * Кэш полного состава зоны после успешного «Добавить все к выделению»
 * (задача 10f61d81). По нему меню точно знает, что вся зона уже выделена, и
 * гасит повторный пункт; сбрасывается при смене фокуса, изменении окрестности,
 * смене режима нижней зоны, обновлении результата отбора и при любом событии,
 * способном поменять состав отбора (режим `view`). Ключ кэша
 * (`focusId/mode/viewId/total`) НЕ видит смену состава отбора при том же
 * `total` — поэтому событийный сброс идёт ДО фонового прогона: прогон может
 * не дойти до `onViewResultUpdated`, если сигнатура загруженных страниц
 * неизменна, а замена мысли на недогруженной странице именно так и выглядит
 * (блокер круга 3 проверки `b9752fca`; ранее — блокер 1 круга 2 `b11a32cf`).
 */
interface ZoneBulkCache {
  focusId: string;
  mode: ZoneBulkMode;
  /** Отбор, чей результат показывала нижняя зона (`null` — соседи). */
  viewId: string | null;
  /** Серверный размер зоны на момент сбора (изменение делает кэш негодным). */
  total: number;
  ids: readonly string[];
}
const zoneBulkComplete = new Map<'parents' | 'siblings' | 'children', ZoneBulkCache>();
/** Идёт сбор полного состава зоны — обе массовые команды недоступны. */
const zoneBulkCollecting = new Map<'parents' | 'siblings' | 'children', boolean>();
/**
 * Подпись окрестности последнего сверенного ответа фокуса (ошибка ec5ba58c).
 * Смена подписи или количества при том же фокусе означает, что состав
 * окрестности изменился, — открытой карточке надо перечитать значения свойств.
 * `null` — сверки ещё не было (фокус только что сменился).
 */
let zoneNeighbourhoodSignature: string | null = null;
/** Идентификаторы мыслей, уже показанных в каком-либо секторе (исключительность). */
let zoneVisibleIds = new Set<string>();
/** Версия окрестности: смена фокуса инвалидирует ответы подгрузки в полёте. */
let zonePagingToken = 0;
/** Плавающие индикаторы-числа секторов (DOM-оверлей поверх холста). */
const zoneCountEls: Record<'parents' | 'siblings' | 'children', HTMLElement | null> = {
  parents: null,
  siblings: null,
  children: null,
};

/** Column-major grid geometry of a zone (cols × rows, 08-ui-spec.md §2.1.1). */
function zoneGridOf(dir: 'parents' | 'siblings' | 'children'): {
  cols: number;
  rows: number;
  /** Width of the zone's content box (padding discounted) — the container the
   *  grid is anchored in (task f45ffc8a). */
  avail: number;
} | null {
  const zone = zones?.[dir];
  if (zone === null || zone === undefined) return null;
  const entries = zoneData.get(dir) ?? [];
  const geom = cloudGeom(store.state.cloudWidth, store.state.cloudGap, store.state.canvasZoom);
  const cellW = geom.width + geom.gap;
  const avail = Math.max(80, zone.clientWidth - 2 * ZONE_PADDING_PX);
  const cols = Math.max(1, Math.floor(avail / cellW));
  return { cols, rows: Math.ceil(entries.length / cols), avail };
}

/**
 * Measured heights of a zone's grid rows (px, gap excluded). Rows that were
 * never rendered fall back to the one-line estimate; every render re-measures
 * its visible rows and re-runs the layout while anything changed, so the
 * virtualization never diverges from the DOM. A row's height is NOT
 * deterministic, though: the measured heights set the spacer's height, which
 * toggles the zone's scrollbar and changes its content box — that feeds back
 * into the column count, the virtualization window and the very rows being
 * measured (ошибка dc723634). The re-run is therefore capped at
 * {@link ZONE_MEASURE_PASS_LIMIT} passes; a non-converging (oscillating)
 * layout keeps its last built result instead of recursing until the stack
 * overflows.
 */
const rowHeights = new Map<'parents' | 'siblings' | 'children', number[]>();

/**
 * Геометрия, для которой измерены высоты строк зоны: масштаб канвы, ширина
 * облачка и число колонок. Первые две меняют размер и перенос заголовка, третья
 * — состав строки; при любом изменении измеренные высоты устаревают
 * (замечание проверки 835815ac). Без этого после смены `canvasZoom` невидимые
 * строки оставались с высотами прежнего масштаба: `.zone-spacer` был занижен, и
 * первая прокрутка «досчитывала» строки прыжком.
 */
const rowHeightsGeometry = new Map<'parents' | 'siblings' | 'children', string>();

/** Текущий ключ геометрии зоны — входы, от которых зависят высоты строк. */
function zoneMeasuredGeometry(dir: 'parents' | 'siblings' | 'children'): string {
  const cols = zoneGridOf(dir)?.cols ?? 0;
  return `${store.state.canvasZoom}|${store.state.cloudWidth}|${cols}`;
}

/**
 * Подпись окна, построенного ПРЕДЫДУЩИМ проходом текущей серии (id видимых
 * мыслей по порядку). Проход перестраивает облачка только при смене состава
 * окна: измерение высот само по себе DOM не трогает (мерцание дефекта
 * dc723634 — облачка, пересозданные в каждом проходе). На старте серии подпись
 * сбрасывается.
 */
const zoneBuiltIds = new Map<'parents' | 'siblings' | 'children', string>();

/**
 * Сколько проходов измерения высот допускает одна перерисовка зоны (ошибка
 * dc723634). Высоты строк не обязаны сходиться (см. {@link rowHeights}), а
 * прежний самовызов из каждого прохода на такой осцилляции уходил в
 * переполнение стека (`RangeError`), которое внешний catch встречал повтором
 * всей пересборки — до многосекундного фриза. Лимит делает проходы конечными:
 * последний построенный расклад остаётся на экране, а следующий внешний
 * триггер (уведомление стора, resize, realtime) пробует расклад заново.
 */
export const ZONE_MEASURE_PASS_LIMIT = 5;

/**
 * Renders the visible window of one zone (virtualized grid, auto rows).
 *
 * Один вызов — до {@link ZONE_MEASURE_PASS_LIMIT} ИТЕРАТИВНЫХ проходов: проход
 * измеряет высоты видимых строк и просит следующий, если они изменились.
 * Итерация, а не рекурсия: осциллирующие высоты не могут исчерпать стек.
 *
 * Постработка (набор видимых мыслей и подписка индикаторов, курсор, линии)
 * выполняется РОВНО ОДИН раз после цикла и при ЛЮБОМ исходе — расклад сошёлся
 * или серия прервана. Внутри прохода она стояла после раннего «нужен ещё
 * проход», поэтому на осцилляции не выполнялась вовсе (замечание проверки).
 *
 * Серия обрывается не только по лимиту проходов, но и по ПОВТОРУ состояния
 * прохода: раскладка, вернувшаяся в уже виденное состояние, будет повторять
 * цикл до конца лимита (ошибка dc723634: «высоты ↔ полоса прокрутки ↔ число
 * колонок ↔ окно» — мерцание вместо фриза).
 */
function renderZoneContent(dir: 'parents' | 'siblings' | 'children'): void {
  zoneLayoutRunCount += 1;
  // Смена геометрии зоны (масштаб/ширина облачка/число колонок) устаревает
  // измеренные высоты, даже когда состав строк тот же. Проверка на старте серии
  // покрывает оба входа: полный рендер и ресайз зоны (только RO), — иначе
  // spacer остаётся заниженным, а первая прокрутка «досчитывает» строки
  // прыжком (замечание проверки 835815ac).
  const geometry = zoneMeasuredGeometry(dir);
  if (rowHeightsGeometry.get(dir) !== geometry) {
    rowHeights.delete(dir);
    rowHeightsGeometry.set(dir, geometry);
  }
  // Переиспользование облачков действует ТОЛЬКО внутри серии: между сериями
  // DOM строится заново. За серию проходы меняют лишь измеренные высоты, а
  // между сериями мог измениться любой вход облачка (инвалидация ref, бейдж
  // удаления, сортировка, сокращение имён) — устаревшее облачко показало бы
  // старые данные.
  zoneBuiltIds.delete(dir);
  let visibleIds: string[] = [];
  /** Почему серия не сошлась: исчерпан лимит проходов или состояние повторилось. */
  let exhausted: 'passes' | 'cycle' | null = 'passes';
  let passes = 0;
  /** Состояния проходов этой серии: повтор означает цикл (см. `cycleKey`). */
  const seen = new Set<string>();
  for (let pass = 0; pass < ZONE_MEASURE_PASS_LIMIT; pass++) {
    const result = renderZonePass(dir);
    // Рисовать нечего (нет зон, разметки или геометрии) — DOM и набор
    // индикаторов не трогаем, как и прежде.
    if (result === null) return;
    passes = pass + 1;
    visibleIds = result.visibleIds;
    if (!result.again) {
      exhausted = null;
      break;
    }
    if (seen.has(result.cycleKey)) {
      exhausted = 'cycle';
      break;
    }
    seen.add(result.cycleKey);
  }
  if (exhausted !== null) {
    // Серия не сошлась: на экране остался расклад последнего прохода — не
    // бросаем и не повторяем пересборку целиком (дефект dc723634 превращал
    // это в многосекундный фриз). След в ФАЙЛОВОМ журнале клиента (§9.7):
    // console.warn туда не попадает.
    logUiEvent('ui.zone_measure_exhausted', { dir, passes, reason: exhausted });
  }
  // Request indicators only AFTER the clouds are in the DOM: a cached value is
  // applied synchronously and would otherwise patch nothing (the focus row
  // loads it after mounting for the same reason). Видимый набор зоны заменяет
  // прежний окно-набор целиком: мысли, ушедшие из окна прокруткой, отпишутся
  // (ошибка 46bda0e8).
  zoneVisibleThoughtIds.set(dir, visibleIds);
  syncCanvasIndicatorInterest();
  // The rebuilt clouds lost the keyboard cursor frame — repaint it (§2.9).
  syncCanvasCursor();
  redrawLinks?.();
}

/** Исход одного прохода раскладки зоны. */
interface ZonePassResult {
  /** `true` — измеренные высоты строк изменились, нужен ещё проход. */
  again: boolean;
  /** Мысли, реально попавшие в окно виртуализации (набор подписки индикаторов). */
  visibleIds: string[];
  /**
   * Состояние, из которого проход построил расклад: колонки, прокрутка, состав
   * окна и измеренные высоты строк. Повтор ключа в одной серии означает, что
   * следующий проход даст ровно тот же расклад, — серия зациклилась.
   */
  cycleKey: string;
}

/** Проход, после которого повтор не нужен и в окне нет ни одной мысли. */
const ZONE_PASS_DONE: ZonePassResult = { again: false, visibleIds: [], cycleKey: '' };

/**
 * Один проход раскладки зоны. `null` — рисовать нечего (нет зон, разметки или
 * геометрии): DOM и набор индикаторов не тронуты.
 */
function renderZonePass(dir: 'parents' | 'siblings' | 'children'): ZonePassResult | null {
  if (zones === null) return null;
  const zone = zones[dir];
  const entries = zoneData.get(dir) ?? [];
  const spacer = zone.querySelector<HTMLElement>('.zone-spacer');
  const grid = zone.querySelector<HTMLElement>('.zone-grid');
  const empty = zone.querySelector<HTMLElement>('.zone-empty');
  if (spacer === null || grid === null || empty === null) return null;

  // Effective (zoom-multiplied) sizes; the --cloud-* CSS variables with the
  // same numbers live on the canvas host (applyCanvasScaleVars).
  const geom = cloudGeom(store.state.cloudWidth, store.state.cloudGap, store.state.canvasZoom);
  // Estimate for not-yet-measured rows: the minimum cloud height (1 title
  // line) — most clouds render at it, so scrolling stays stable.
  const estimate = cloudHeight(
    store.state.cloudWidth,
    store.state.canvasZoom,
    CLOUD_TITLE_LINES_MIN,
  );

  if (entries.length === 0) {
    // Зона пуста — её прежние облачка уходят из DOM: мысли отписываются от
    // счётчиков (ошибка 46bda0e8) постработой цикла (пустой набор видимых id).
    spacer.style.height = '0px';
    empty.classList.remove('hidden');
    clear(grid);
    // Drop the previous render's content width: a leftover box would keep the
    // empty zone horizontally scrollable (ошибка 1deced69).
    grid.style.width = '';
    // The children zone carries a view-result state when the active strip mode
    // is a view (spec 9984aa98). Distinguish four cases:
    //   * "loading" — прогон отбора ещё в полёте: единое состояние загрузки
    //     lib/ui (`loadingState`), а НЕ ложное «Подчинённых мыслей нет»
    //     (ошибка 6d78ccab);
    //   * "error" — прогон отказал: `errorState` с текстом отказа;
    //   * "unresolved" — the filter referenced a token that did not bind;
    //     surface the reason instead of the generic «Ничего не найдено».
    //   * "empty" — the filter ran and returned nothing.
    //   * otherwise — render the children zone's default hint.
    if (dir === 'children') {
      if (childrenZonePhase === 'loading') {
        empty.replaceChildren(loadingState());
        return ZONE_PASS_DONE;
      }
      if (childrenZonePhase === 'error') {
        empty.replaceChildren(errorState(getViewRunError() ?? t('strip.runFailed')));
        return ZONE_PASS_DONE;
      }
      const viewResult = zone.dataset['viewResult'];
      if (viewResult === 'unresolved') {
        const raw = zone.dataset['unresolved'];
        let text = t('canvas.notSucceededVypolnitViewTokenNot');
        if (raw !== undefined) {
          try {
            const issues = JSON.parse(raw) as Array<{ token?: string; reason?: string }>;
            if (issues.length > 0) {
              const first = issues[0];
              const token = typeof first?.token === 'string' ? first.token : '?';
              const reason = typeof first?.reason === 'string' ? first.reason : t('canvas.prichinaNotUkazana');
              text = t('canvas.viewVernulEmptyRezultatTokenNot', [token, reason]);
            }
          } catch {
            // Fall back to the generic message.
          }
        }
        empty.textContent = text;
      } else if (viewResult === 'empty') {
        empty.textContent = t('list.emptySearch');
      } else {
        empty.textContent = ZONE_EMPTY_LABELS[dir];
      }
    } else {
      empty.textContent = ZONE_EMPTY_LABELS[dir];
    }
    return ZONE_PASS_DONE;
  }
  empty.classList.add('hidden');
  // Скрытое пустое состояние не должно хранить разметку прежнего состояния
  // (например, `loadingState`): при следующем показе его содержание задаётся
  // заново — текстом или заменой узлов.
  empty.replaceChildren();

  const gridInfo = zoneGridOf(dir);
  if (gridInfo === null) return null;
  const { cols, rows } = gridInfo;
  const heights = rowHeights.get(dir) ?? [];
  while (heights.length < rows) heights.push(estimate);

  grid.style.gridTemplateColumns = `repeat(${cols}, ${geom.width}px)`;
  grid.style.gridAutoRows = 'auto'; // each row is as tall as its tallest cloud
  grid.style.gridAutoFlow = 'row'; // row-major: DOM order = entries order; default, fixed for safety
  grid.style.columnGap = `${geom.gap}px`;
  grid.style.rowGap = `${geom.gap}px`;

  // Row tops as prefix sums; the gap follows every row (incl. the last — the
  // spacer keeps the same gap-sized overshoot as the old `rows * cellH`).
  const prefix = new Array<number>(rows + 1);
  let top = 0;
  prefix[0] = 0;
  for (let i = 0; i < rows; i++) {
    top += (heights[i] ?? estimate) + geom.gap;
    prefix[i + 1] = top;
  }

  // Высоту spacer'а обновляем ДО чтения scrollTop: набор соседей мог
  // уменьшиться, и старый scrollTop уже за пределами нового содержимого —
  // окно виртуализации нарисовало бы пустоту вместо последних строк
  // (ошибка 1656ef58). Браузер клампит scrollTop только после смены высоты,
  // поэтому клампим сами и считаем окно от фактической позиции.
  spacer.style.height = `${prefix[rows]!}px`;
  const maxScrollTop = Math.max(0, prefix[rows]! - zone.clientHeight);
  if (zone.scrollTop > maxScrollTop) zone.scrollTop = maxScrollTop;
  let startRow = 0;
  while (startRow + 1 < rows && prefix[startRow + 1]! <= zone.scrollTop) startRow++;
  let endRow = startRow;
  const windowBottom = zone.scrollTop + zone.clientHeight;
  while (endRow < rows && prefix[endRow]! < windowBottom) endRow++;
  // Видимая страница пагинации результата отбора: фоновое обновление
  // перезапрашивает именно её, не сбрасывая список к началу (ошибка adb00b04).
  // Строка результата — одна мысль, поэтому индекс видимой строки, умноженный
  // на число колонок, и есть первый видимый элемент плоского `items`.
  if (dir === 'children' && isChildrenViewResult()) {
    setViewVisibleOffset(Math.floor((startRow * cols) / VIEW_PAGE_SIZE) * VIEW_PAGE_SIZE);
  }
  startRow = Math.max(0, startRow - OVERSCAN_ROWS);
  endRow = Math.min(rows, endRow + OVERSCAN_ROWS);

  // Anchor the grid inside the zone's content box (task f45ffc8a): the zones
  // pull towards the focus row (parents/siblings — bottom edge, children — top
  // edge), so the clouds read as one cluster instead of scattered corners. The
  // offset moves ONLY the grid's origin: the row-major order, gaps,
  // virtualization window and (hence) all hit-testing/index math stay exactly
  // as before.
  //
  // The anchor container is the zone's content box; the CONTENT width is the
  // widest ROW of clouds, not the grid BOX. `gridTemplateColumns` pins all
  // `cols` columns, so a row with fewer clouds leaves the trailing columns
  // EMPTY and the box still spans almost the whole zone — anchoring by the box
  // made `(avail − content) ≈ 0`, so the horizontal offset vanished and the
  // children zone's single partial row stayed left instead of centring
  // (приёмочный дефект f45ffc8a). Row-major fill means only the LAST row can
  // be partial, and only when `entries.length < cols` is the grid a single
  // partial row; otherwise the widest row holds all `cols` clouds.
  const contentWidth = zoneContentWidth(cols, entries.length, geom.width, geom.gap);
  const contentHeight = Math.max(0, prefix[rows]! - geom.gap);
  const origin = anchorOffset(
    { width: gridInfo.avail, height: Math.max(0, zone.clientHeight - 2 * ZONE_PADDING_PX) },
    { width: contentWidth, height: contentHeight },
    ZONE_ANCHOR_BY_DIR[dir],
  );
  // The grid BOX must be no wider than the visible content (ошибка 1deced69).
  // `gridTemplateColumns` pins all `cols` columns, so the box spans almost the
  // whole zone even when the only row uses a fraction of them. Anchoring such a
  // box by `origin.x` pushed its EMPTY trailing columns past the zone's right
  // edge — a horizontal scrollbar appeared in a zone holding a single thought
  // (bottom/right-anchored zones), and the scrollbar only disappeared once the
  // rows happened to fill all columns. Narrowing the box to the widest ROW
  // removes the phantom scroll WITHOUT moving a cloud: the trailing columns
  // hold no items, and a full grid (`contentWidth` = every column) is unchanged.
  // The box still overflows — and the scrollbar is legitimate — when a single
  // cloud is genuinely wider than the zone (`cols === 1`).
  grid.style.width = `${contentWidth}px`;
  grid.style.transform = `translate(${origin.x}px, ${origin.y + prefix[startRow]!}px)`;

  // Окно виртуализации — состав, который обязан быть в DOM. Собираем его
  // подписью (id по порядку): если проход не изменил состав окна, облачка
  // ПЕРЕИСПОЛЬЗУЮТСЯ. Измерение высот — не повод пересобирать DOM: облачка,
  // пересозданные в каждом проходе, и есть видимое мерцание дефекта dc723634
  // (серия проходов перезапускалась внешним триггером сотни раз).
  const first = startRow * cols;
  const last = Math.min(entries.length, endRow * cols);
  const visibleIds: string[] = [];
  for (let i = first; i < last; i++) {
    const entry = entries[i];
    if (entry !== undefined) visibleIds.push(entry.id);
  }
  const windowSignature = visibleIds.join('\u0001');
  let built: HTMLElement[];
  if (zoneBuiltIds.get(dir) === windowSignature && grid.childElementCount === visibleIds.length) {
    built = Array.from(grid.children as unknown as HTMLElement[]);
  } else {
    // Row-major fill (08-ui-spec.md §2.1.1): DOM order = entries order
    // (`entries[i]`); CSS Grid `grid-auto-flow: row` (fixed above) lays them
    // out left-to-right within a row, then advances to the next row. Visual
    // slot `(col = i % cols, row = floor(i / cols))` therefore contains the
    // entry with row-major index i — i.e. the same position it occupies in
    // the server-returned neighbours array (zoneOrder). This matches the
    // keyboard cursor model (↑/↓/←/→ step by row-major index) and
    // `Alt+←/→` (which moves by one position in zoneOrder).
    const showPosition = dir !== 'siblings' && store.state.zoneSorts[dir].sort === 'manual';
    clear(grid);
    built = [];
    for (let i = first; i < last; i++) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const position = showPosition ? (entry.links[0]?.manual_position ?? null) : null;
      const cloud = buildCloud(entry, dir, position);
      built.push(cloud);
      grid.append(cloud);
    }
    zoneBuiltIds.set(dir, windowSignature);
  }
  // Строка → её облачка. Индекс в DOM-окне отсчитывается от `first`
  // (startRow * cols), поэтому строка = startRow + floor(индекс / cols).
  const rowClouds = new Map<number, HTMLElement[]>();
  for (let i = 0; i < built.length; i++) {
    const r = startRow + Math.floor(i / cols);
    const cloud = built[i]!;
    const clouds = rowClouds.get(r);
    if (clouds === undefined) rowClouds.set(r, [cloud]);
    else clouds.push(cloud);
  }

  // Measure the rendered rows and ask for another pass when any height
  // changed. The wrapper caps the passes: measured heights CAN oscillate (see
  // rowHeights), and a self-call here recursed until the stack overflowed —
  // the freeze of ошибка dc723634.
  let measured = false;
  for (let r = startRow; r < endRow; r++) {
    const clouds = rowClouds.get(r);
    if (clouds === undefined) continue;
    let h = estimate;
    for (const cloud of clouds) h = Math.max(h, cloud.offsetHeight);
    // Высота облачка целочисленная (`offsetHeight`), `Math.round` — страховка
    // от дробных источников (масштаб канвы, тестовый шим): любое отличие от
    // прежнего значения требует ещё одного прохода.
    const next = Math.round(h);
    if ((heights[r] ?? estimate) === next) continue;
    heights[r] = next;
    measured = true;
  }
  rowHeights.set(dir, heights);
  // Ключ состояния: геометрия + окно + измеренные высоты строк. Повтор в одной
  // серии = цикл, следующий проход ничего не изменит (см. renderZoneContent).
  const cycleKey = `${cols}|${zone.scrollTop}|${windowSignature}|${heights.slice(0, rows).join(',')}`;
  return { again: measured, visibleIds, cycleKey };
}

// ---------------------------------------------------------------------------
// Clouds
// ---------------------------------------------------------------------------

/** Builds one zone cloud element. */
function buildCloud(
  entry: ZoneEntry,
  dir: 'parents' | 'siblings' | 'children',
  position: number | null,
): HTMLElement {
  zoneCloudBuildCount += 1;
  const ref = entry.ref;
  // The live neighbour carries a fresh `active` flag in every focus response —
  // prefer it over the cached ref, which can lag after a local toggle until the
  // ref is re-resolved (B1: its own event also arrives, but asynchronously).
  // `marked_for_deletion` lives only on the ref (FocusNeighbor does not carry
  // it) — the factory reads it from the ref and paints the trash badge itself.
  const isInactive = (entry.links[0]?.active ?? ref?.active) === false;
  // Prefer the live neighbour title (fresh from the focus response) over the
  // cached ref, which can lag behind after a rename until re-resolved.
  const cloudTitleFull = entry.links[0]?.title ?? ref?.title ?? '—';
  // Outside the focus, compound names hide the parts matching visible related
  // thoughts (08-ui-spec.md §2.2.3); the tooltip keeps the full name. A view
  // result in the lower zone carries the focus title explicitly (its thoughts
  // need no link to the focus, ошибка ace5e73b); real neighbours use the
  // edge-based map built from the focus response.
  const cloudTitle = shortenCompoundName(
    cloudTitleFull,
    entry.viewResultRelated ?? relatedTitles.get(entry.id) ?? [],
  );

  // The base cloud (icon, colours, font, dim/trash states, deferred click,
  // Ctrl+click, context menu) comes from the shared factory; the canvas adds
  // its domain pieces — ellipses, indicators, position badge, drag, cursor.
  const cloud = createThoughtCloud(
    {
      ...(ref ?? { icon: null, icon_kind: 'emoji' as const, type_id: null }),
      id: entry.id,
      title: cloudTitle,
      active: isInactive ? false : (ref?.active ?? true),
    },
    {
      profile: 'canvas',
      actions: {
        onClick: (id) => {
          if (suppressNextClick) {
            suppressNextClick = false;
            return;
          }
          // Click selects the cloud as the keyboard cursor so subsequent arrows
          // (and Alt+←/→ in manual mode) move from the just-clicked
          // cloud, not from whichever cloud the cursor happened to be on. The
          // editor halo and the cursor frame are independent — both follow this
          // click.
          setCursor(id);
          openThoughtInEditor(id);
        },
        onDoubleClick: (id) => focusFromUi(id),
        onCtrlClick: (id) => selectionHooks?.onCloudClick(id),
        onContextMenu: (event, id) => {
          event.stopPropagation();
          // Та же каретка, что у Shift+F10 и правого клика по фокусному
          // облачку (ошибка 2029119a, требование 3cc99fb8).
          setCursor(id);
          showThoughtContextMenu(event, {
            id,
            title: entry.ref?.title ?? entry.id,
            dir,
          });
        },
        onTrashBadgeClick: (id) => {
          const networkId = store.state.networkId;
          if (networkId === null) return;
          void openThoughtDeleteDialog(networkId, { id, title: cloudTitleFull });
        },
      },
    },
  );
  cloud.dataset['dir'] = dir;
  if (store.state.selection.includes(entry.id)) cloud.classList.add('selected');
  // Halo: the thought is open in the editor (§2.2.4) — a single click, Enter
  // or a pick from the structures/chronicle view. Открытая мысль — единое
  // определение `currentThoughtId()`: при `editorTarget=null` редактор следует
  // за фокусом, поэтому фокусная мысль тоже несёт сплошную рамку (e80da89f п.2а).
  if (currentThoughtId() === entry.id) {
    cloud.classList.add('halo');
  }
  // Полное имя — подсказкой на названии (фабрика ставит сокращённое).
  const titleEl = cloud.querySelector<HTMLElement>(':scope > .cloud-main > .cloud-title');
  if (titleEl !== null) setTooltip(titleEl, cloudTitleFull);

  // Ellipses are filled by whether the thought has ANY incoming/outgoing link
  // (so a chain continues off-screen), not by which zone it sits in.
  const neighbor = entry.links[0];
  const topEllipse = div('ellipse ellipse-top');
  const bottomEllipse = div('ellipse ellipse-bottom');
  const hasIn = neighbor?.has_incoming === true;
  const hasOut = neighbor?.has_outgoing === true;
  if (hasIn) topEllipse.classList.add('filled');
  if (hasOut) bottomEllipse.classList.add('filled');
  setTooltip(topEllipse, hasIn ? t('canvas.hasIncomingLink') : t('canvas.incomingLinksNo'));
  setTooltip(bottomEllipse, hasOut ? t('canvas.hasOutgoingLink') : t('canvas.outgoingLinksNo'));
  wireEllipseDrag(topEllipse, entry.id, cloudTitleFull, 'parent');
  wireEllipseDrag(bottomEllipse, entry.id, cloudTitleFull, 'child');
  markNeighborsPreview(topEllipse, entry.id, neighborsDirForEllipse('top'), cloudTitleFull);
  markNeighborsPreview(bottomEllipse, entry.id, neighborsDirForEllipse('bottom'), cloudTitleFull);

  // Ряд индикаторов: ⏰/📝/📅/📎. Ячейку напоминаний (элемент ba827eb6)
  // создаёт общая фабрика облачка — первой в готовом ряду; холст дописывает
  // счётчики. Клик по ⏰ остаётся кликом облачка (карточка мысли).
  const ind = cloud.querySelector<HTMLElement>(':scope > .cloud-main > .cloud-ind');
  const perm = span('📝', 'ind ind-comment dim');
  const chrono = span('📅', 'ind ind-chrono dim');
  const att = span('📎', 'ind ind-att dim');
  markCommentPreview(perm, 'thought', entry.id, cloudTitleFull);
  markChronoPreview(chrono, 'thought', entry.id, cloudTitleFull);
  markAttachmentsPreview(att, 'thought', entry.id, cloudTitleFull);
  ind?.append(perm, chrono, att);

  // Manual-order position indicator (08-ui-spec.md §2.2): small black badge
  // in the right-bottom corner, number = position+1 (1-based). Shown only when
  // the zone is sorted `manual` AND the thought has an actual entry in
  // `user_focus_order`. For newly added thoughts in a `manual`-sorted zone
  // there is no entry yet — the indicator stays hidden until the user gives
  // it a position via Alt+←/→ or a drag.
  const posBadge = div('cloud-pos');
  if (position === null) {
    posBadge.hidden = true;
  } else {
    posBadge.textContent = String(position + 1);
    posBadge.title = t('canvas.poziciyaZone', position + 1);
  }

  cloud.prepend(topEllipse);
  cloud.append(bottomEllipse, posBadge);
  // Object-lock badge (task 4f141756, UI element 8e3703ee): mounted once on
  // build, then re-painted by `refreshCloudLockBadges()` on every store
  // tick — see the `lockCacheTick` bump in `lib/lock-cache.ts`.
  refreshCloudLockBadges(cloud, 'thought', entry.id);
  markOverriddenCloud(cloud, entry.id);

  return cloud;
}

// ---------------------------------------------------------------------------
// Ctrl-hover ellipse neighbours preview (task «Распространить предпросмотр с
// зажатым Ctrl на эллипсы облачков мыслей») — registers a `neighbors` content
// resolver with the shared `lib/hover-preview.ts` engine. Lives here (not in
// hover-preview.ts itself) because canvas.ts already imports hover-preview.ts
// for the mark* trigger helpers, so importing back would close a cycle.
// ---------------------------------------------------------------------------

/** Resolves a batch of thought ids into full `ThoughtRef`s, chunked at the
 *  server's `thoughts.resolve` cap (same pattern as `selection.ts`). */
async function resolveNeighborRefs(networkId: string, ids: string[]): Promise<ThoughtRef[]> {
  const refs: ThoughtRef[] = [];
  for (let i = 0; i < ids.length; i += THOUGHT_RESOLVE_MAX_IDS) {
    const chunk = await etn.thoughts.resolve(networkId, ids.slice(i, i + THOUGHT_RESOLVE_MAX_IDS));
    refs.push(...chunk);
  }
  return refs;
}

/** One row of the neighbours-preview list — same visual pattern as
 *  `editor/links-tab.ts`'s `endpointRow`/`linkRow`: a factory-built mini-cloud
 *  (icon + own/type style, dimmed when inactive, no indicators of its own),
 *  nested Ctrl-hover shows the row's own permanent comment. A click/double-
 *  click navigates AND closes this popup (a lingering popup over content that
 *  just changed reads as a bug — no existing precedent does this
 *  navigate-from-inside-a-popup gesture, so the close is explicit here). */
function neighborPreviewRow(ref: ThoughtRef): HTMLElement {
  const row = createThoughtCloud(ref, {
    profile: 'chip',
    actions: {
      // Same single/double-click interplay as the clouds themselves: the first
      // click defers the "open in editor" action so a quick second click
      // cancels it and the dblclick focus action runs instead.
      onClick: (id) => {
        closeHoverPreview();
        openThoughtInEditor(id);
      },
      onDoubleClick: (id) => {
        closeHoverPreview();
        focusFromUi(id);
      },
      // Правый клик по строке соседа — то же общее меню мысли, что у облачков
      // холста (ошибка ffc173c9): строка рисуется фабрикой вне зоны, поэтому
      // жест подключается здесь. «Открыть редактор» повторяет клик по строке
      // (открыть в редакторе и закрыть превью), а не двигает фокус холста.
      onContextMenu: (event, id) => {
        event.stopPropagation();
        void openNeighborPreviewThoughtMenu(event, id, ref.title);
      },
    },
  });
  row.classList.add('link-group-item');
  markThoughtCommentPreview(row, ref.id, ref.title);
  return row;
}

/**
 * Общее меню мысли для строки соседа в Ctrl-hover попапе (вне зон холста) —
 * тонкая обёртка фасада меню вне холста: попап живёт вне холста, поэтому
 * родителя «налево» резолвит фасад (ошибка 2baa78fb), а открытие закрывает
 * превью и не двигает фокус карты.
 */
async function openNeighborPreviewThoughtMenu(
  event: MouseEvent,
  id: string,
  title: string,
): Promise<void> {
  await showOutOfCanvasThoughtMenu(
    { event },
    { id, title, dir: 'siblings' },
    {
      openHandler: (openId) => {
        closeHoverPreview();
        openThoughtInEditor(openId);
      },
    },
  );
}

/** Builds the `neighbors` popup content: incoming/outgoing links of the
 *  triggering ellipse's thought, alphabetical, scrollable, capped at 70%
 *  height / 25% width of the canvas viewport. Empty list → `null` (no popup),
 *  per spec — mirrors the built-in resolvers' "nothing to show" convention.
 *
 *  Ошибка e5cee08e: список ограничивается фильтром типов связей карты — тем
 *  же набором `type_ids` + `include_structural`, которым сервер рисует саму
 *  карту, иначе Ctrl-наведение показывало и отфильтрованные типы.
 *
 *  Задача 7e9ec8bf: фильтр не читается из `store.state.canvasLinkFilter`
 *  напрямую, а резолвится целиком ({@link resolveEffectiveCanvasLinkFilter}) —
 *  явное предпочтение, иначе живой дефолт из `show_on_map`. Иначе при
 *  незаданном предпочтении карта (её фильтрует сервер) рисовала по
 *  `show_on_map`, а превью показывало все связи. */
async function resolveNeighborsPreview(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const thoughtId = trigger.dataset['hpOwnerId'];
  const dir = trigger.dataset['hpDir'];
  const networkId = store.state.networkId;
  if (
    thoughtId === undefined ||
    thoughtId === '' ||
    (dir !== 'parents' && dir !== 'children') ||
    networkId === null
  ) {
    return null;
  }
  let neighbors: FocusNeighbor[];
  try {
    const linkFilter = await resolveEffectiveCanvasLinkFilter(networkId);
    neighbors = await etn.thoughts.neighbors(
      networkId,
      thoughtId,
      dir,
      NEIGHBORS_PREVIEW_LIMIT,
      undefined,
      linkFilter,
    );
  } catch {
    return null;
  }
  const ids = [...new Set(neighbors.map((n) => n.id))];
  if (ids.length === 0) return null;
  let refs: ThoughtRef[];
  try {
    refs = await resolveNeighborRefs(networkId, ids);
  } catch {
    return null;
  }
  if (refs.length === 0) return null;
  const body = div('link-group-rows');
  for (const ref of sortRefsByTitle(refs)) body.append(neighborPreviewRow(ref));
  const bounds = host !== null ? neighborsPreviewBounds(host.getBoundingClientRect()) : null;
  return {
    title: neighborsPreviewHeading(dir, trigger.dataset['hpTitle'] ?? '—'),
    body,
    maxWidthPx: bounds?.maxWidthPx,
    maxHeightPx: bounds?.maxHeightPx,
  };
}

registerHoverPreviewResolver('neighbors', resolveNeighborsPreview);

/** Test seam for unit tests. */
export const canvasInternals = {
  groupByThought,
  viewResultToZoneEntries,
  refCache,
  canvasRenderKey,
  selectionKey,
  deferSingleClick,
  SINGLE_CLICK_DELAY_MS,
  /** Число фактических `render()` (после гварда хозяина) — тестовый шов сторожа коалессирования. */
  renderCount: () => renderCount,
  /** Число ВХОДОВ в `render()` (до гварда хозяина) — отличает no-op по `host === null` от потерянного микротаска. */
  renderEnterCount: () => renderEnterCount,
  /** Видимые мысли зоны (набор подписки индикаторов) — тестовый шов ошибки dc723634. */
  zoneVisibleIds: (dir: ZoneDir): string[] => [...(zoneVisibleThoughtIds.get(dir) ?? [])],
  /** Число серий раскладки зон (вызовов `renderZoneContent`) — шов гейта осцилляции. */
  zoneLayoutRuns: () => zoneLayoutRunCount,
  /** Число фактически построенных облачков (`buildCloud`) — шов гейта осцилляции. */
  zoneCloudBuilds: () => zoneCloudBuildCount,
};

// ---------------------------------------------------------------------------
// Ellipse drag (08-ui-spec.md §2.3, 09-scenarios.md C4)
// ---------------------------------------------------------------------------

/**
 * Wires a mouse-drag gesture on an ellipse. On release:
 *  - over another thought cloud → direct link creation;
 *  - anywhere else → the registered add-thought dialog opener.
 *
 * The gesture belongs to the ellipse's OWN thought: `anchorId`/`anchorTitle`
 * come from the cloud that renders the ellipse, so a drag started on a
 * non-focus cloud links (or opens the dialog) for THAT thought — the focused
 * thought plays no part here (ошибка c8bd4676).
 *
 * Hovering an ellipse highlights it and every visible link of its direction
 * (the link overlay's {@link setEllipseHover}).
 */
function wireEllipseDrag(
  ellipse: HTMLElement,
  anchorId: string,
  anchorTitle: string,
  direction: 'parent' | 'child',
): void {
  ellipse.addEventListener('mouseenter', (event) => {
    // Ctrl+Shift is the zone reorder drag — hovering an ellipse must not
    // highlight it or its links: only the clouds matter for the insertion
    // preview.
    if ((event.ctrlKey || event.metaKey) && event.shiftKey) return;
    setEllipseHover({ thoughtId: anchorId, direction });
  });
  ellipse.addEventListener('mouseleave', () => {
    setEllipseHover(null);
  });
  ellipse.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    // Ctrl+click on an ellipse adds all parents/children to the selection (H16);
    // Ctrl+Shift is the zone reorder drag (drag-cloud.ts) — that press must
    // reach the cloud gesture, so let it bubble untouched.
    if (event.ctrlKey || event.metaKey) {
      if (event.shiftKey) return;
      event.preventDefault();
      selectionHooks?.onEllipseClick(anchorId, direction);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    drag = {
      anchorId,
      anchorTitle,
      direction,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      hovered: null,
      sourceEl: ellipse,
    };
    window.addEventListener('mousemove', onDragMove);
    window.addEventListener('mouseup', onDragEnd);
  });
}

/**
 * Elements the ellipse drag can land on for a direct link: a zone cloud, a
 * pinned chip, a history mini-cloud (toolbar or dropdown) or a pinned/history
 * dropdown row — every place a single thought is rendered as more than plain
 * text (08-ui-spec.md §2.3.1). A drop anywhere else falls through to the
 * add-thought dialog. Cloud-drag (drag-cloud.ts) treats the list panels
 * differently (open/pin/select) because dragging a *whole* cloud there reads
 * as "do something with this thought here"; dragging just an *ellipse* is an
 * explicit link gesture, so every thought representation is a valid target
 * regardless of where it lives (bug: dropping onto a pinned chip used to miss
 * the `.cloud` check and open the add dialog instead of linking).
 */
const ELLIPSE_DROP_TARGET_SELECTOR =
  '.cloud[data-id], .pinned-chip[data-id], .history-cloud[data-id], .menu-item[data-drag-id]';

/** Reads the thought id off a resolved ellipse-drop target element. */
function ellipseDropId(dropEl: HTMLElement): string | null {
  return dropEl.dataset['id'] ?? dropEl.dataset['dragId'] ?? null;
}

/** Tracks the drag, highlighting the thought (cloud or list chip) under the cursor. */
function onDragMove(event: MouseEvent): void {
  if (drag === null) return;
  if (!drag.active) {
    const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (dist < DRAG_THRESHOLD_PX) return;
    drag.active = true;
    drag.sourceEl.classList.add('drag-source');
    document.body.classList.add('dragging');
    suppressNextClick = true;
  }
  // The pending-link line follows the cursor from the dragged ellipse's centre.
  const rect = drag.sourceEl.getBoundingClientRect();
  setDragLinkLine({
    from: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    to: { x: event.clientX, y: event.clientY },
  });
  const target = document.elementFromPoint(event.clientX, event.clientY);
  const dropEl =
    target instanceof HTMLElement
      ? target.closest<HTMLElement>(ELLIPSE_DROP_TARGET_SELECTOR)
      : null;
  if (drag.hovered !== null && drag.hovered !== dropEl) {
    drag.hovered.classList.remove('drop-target');
  }
  drag.hovered = dropEl;
  if (dropEl !== null && ellipseDropId(dropEl) !== drag.anchorId) {
    dropEl.classList.add('drop-target');
  } else if (dropEl !== null) {
    drag.hovered = null;
  }
}

/**
 * What an ellipse drag resolves to on release — a link to the thought under
 * the cursor, or the add-thought dialog for the drag's own anchor. Pure: the
 * DOM hit-testing lives in {@link onDragMove}; this only decides the outcome.
 *
 * The anchor and the direction come from the DRAGGED ellipse (`top` → the new
 * thought becomes the anchor's parent, `bottom` → its child); the focused
 * thought is not consulted at all (ошибка c8bd4676).
 */
export function resolveEllipseDrop(
  drag: { anchorId: string; anchorTitle: string; direction: 'parent' | 'child' },
  hoveredId: string | null,
): EllipseDropOutcome {
  if (hoveredId !== null && hoveredId !== drag.anchorId) {
    return {
      kind: 'link',
      anchorId: drag.anchorId,
      direction: drag.direction,
      droppedId: hoveredId,
    };
  }
  return {
    kind: 'add',
    anchorId: drag.anchorId,
    anchorTitle: drag.anchorTitle,
    direction: drag.direction,
  };
}

/** Outcome of an ellipse drag release (see {@link resolveEllipseDrop}). */
export type EllipseDropOutcome =
  /** Dropped on another thought — a direct link from/to the drag's anchor. */
  | { kind: 'link'; anchorId: string; direction: 'parent' | 'child'; droppedId: string }
  /** Dropped on empty space — the add-thought dialog for the drag's anchor. */
  | { kind: 'add'; anchorId: string; anchorTitle: string; direction: 'parent' | 'child' };

/** Ends the drag: creates a link or opens the add dialog. */
function onDragEnd(_event: MouseEvent): void {
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
  if (drag === null) return;
  const wasActive = drag.active;
  const hoveredId = drag.hovered !== null ? ellipseDropId(drag.hovered) : null;
  const outcome = resolveEllipseDrop(
    { anchorId: drag.anchorId, anchorTitle: drag.anchorTitle, direction: drag.direction },
    hoveredId,
  );
  if (drag.hovered !== null) drag.hovered.classList.remove('drop-target');
  drag.sourceEl.classList.remove('drag-source');
  setDragLinkLine(null);
  drag = null;
  document.body.classList.remove('dragging');

  if (!wasActive) return;

  if (outcome.kind === 'link') {
    void createLinkFromDrop(outcome.direction, outcome.anchorId, outcome.droppedId);
    return;
  }
  if (addDialogOpener !== null) {
    addDialogOpener({
      anchorId: outcome.anchorId,
      anchorTitle: outcome.anchorTitle,
      direction: outcome.direction,
    });
  } else {
    notice(t('canvas.dialogAddThoughtsMoreNotGotov'));
  }
}

/**
 * Creates a link between two thoughts after a successful drop (C4).
 *
 * 0.8.1 (6dcd6db7): `POST /links` is removed — the untyped edge is created by
 * the batch `link_parents` operation; an already linked pair is reported up
 * front (the batch itself is idempotent and would skip it silently).
 */
async function createLinkFromDrop(
  direction: 'parent' | 'child',
  anchorId: string,
  droppedId: string,
): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const sourceId = direction === 'child' ? anchorId : droppedId;
  const targetId = direction === 'child' ? droppedId : anchorId;
  try {
    const grouped = await etn.links.listByThought(networkId, targetId);
    const linked = [
      ...grouped.by_type.flatMap((g) => g.items.map((i) => i.link)),
      ...grouped.untyped_parents.map((u) => u.link),
      ...grouped.untyped_children.map((u) => u.link),
    ];
    if (linked.some((l) => l.source_id === sourceId && l.target_id === targetId)) {
      notice(t('canvas.takayaLinkAlreadySuschestvuet'));
      return;
    }
    throwOnFailures(await ensureLink(networkId, sourceId, targetId));
    // The acting client's own event arrives asynchronously (B1) — refresh
    // explicitly so the new edge, the zone move and the editor's «Связи»
    // update, and animate the thought flowing into its new zone.
    requestZoneAnimation();
    scheduleRefresh();
    notice(t('canvas.linkCreated'), 'success');
  } catch (err) {
    notice(t('canvas.notSucceededCreateLink', errText(err)), 'error');
  }
}
