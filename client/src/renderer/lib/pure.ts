/**
 * Pure (DOM-free) renderer helpers — unit-testable in Node without a browser.
 *
 * Everything here is deterministic string/number logic used by the UI:
 * title/synonym parsing for the add dialog (08-ui-spec.md §4), cloud geometry
 * (11-settings-and-state.md §2.4), ui_state parsing and realtime-event
 * narrowing/description.
 */

import {
  CANVAS_CHILDREN_SHARE_DEFAULT,
  CANVAS_SHARE_MAX,
  CANVAS_SHARE_MIN,
  CANVAS_TOP_SPLIT_DEFAULT,
  CANVAS_ZOOM_DEFAULT,
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  CANVAS_ZOOM_STEP,
  CLOUD_GAP_DEFAULT,
  CLOUD_GAP_MAX,
  CLOUD_GAP_MIN,
  CLOUD_WIDTH_DEFAULT,
  CLOUD_WIDTH_MAX,
  CLOUD_WIDTH_MIN,
  EDITOR_H_DEFAULT,
  EDITOR_H_MAX,
  EDITOR_H_MIN,
  EDITOR_W_DEFAULT,
  EDITOR_W_MAX,
  EDITOR_W_MIN,
  EVENT_AREA_W_DEFAULT_PX,
  EVENT_AREA_W_DEFAULT_RATIO,
  EVENT_AREA_W_MAX_RATIO,
  EVENT_AREA_W_MIN,
  parseFilterKeywords,
  REALTIME_EVENT_TYPES,
  SELECTION_W_DEFAULT,
  SELECTION_W_MAX,
  SELECTION_W_MIN,
  USAGE_W_DEFAULT,
  USAGE_W_MAX,
  USAGE_W_MIN,
  splitCompoundTitle,
  type AnyRealtimeEvent,
  type PropertyConfig,
  type RealtimeEventType,
} from '@etn/shared';

import { mixColors, parseCssColor, relativeLuminance } from './css-color.js';
import { t } from './i18n.js';

// ---------------------------------------------------------------------------
// Cloud geometry (11-settings-and-state.md §2.4)
// ---------------------------------------------------------------------------

/** Minimum number of title lines in a cloud (short titles stay compact). */
export const CLOUD_TITLE_LINES_MIN = 1;
/** Maximum number of title lines in a cloud (long titles clamp with `…`). */
export const CLOUD_TITLE_LINES = 3;

/** Reference font sizes the cloud font scales between (px). */
const CLOUD_FONT_MIN = 12;
const CLOUD_FONT_MAX = 16;

/** Vertical padding of the cloud main column, px (top and bottom). */
export const CLOUD_PAD = 3;
/** Full height of a single ellipse thickening, px. */
export const ELLIPSE_HEIGHT = 4;
/** Portion of the ellipse inside the card — half of it lies on the frame. */
export const ELLIPSE_INSIDE = 2;
/** Cloud border width, px. */
export const CLOUD_BORDER = 1;
/** Title line-height factor relative to the font size. */
const TITLE_LINE_FACTOR = 1.35;
/** Indicators line-height factor relative to the font size (incl. 1px gap). */
const IND_LINE_FACTOR = 1.1;

/**
 * Расхождение черновика формы с загруженным снимком (требование b58f6aad
 * «Закрытие диалога-редактора с изменениями требует подтверждения»): `true`,
 * если текущее значение отличается от исходного хотя бы в одном поле.
 *
 * Сравнение структурное (примитивы, массивы, простые объекты) — черновики
 * диалогов-редакторов плоские. Годится только для сериализуемых значений
 * полей: черновик, хранящий DOM-узлы или функции, таким снимком не покрыть
 * (сравнивать нужно отдельно взятые значения полей, а не объект целиком).
 */
export function formDirty(initial: unknown, current: unknown): boolean {
  return !sameField(initial, current);
}

/** Структурное равенство значений черновика (см. {@link formDirty}). */
function sameField(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameField(item, b[index]));
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) && sameField(left[key], right[key]),
    );
  }
  return false;
}

/** Clamps a number into `[min, max]`. */
export function clip(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Font size of a simple cloud, linearly interpolated between the reference
 * sizes across `CLOUD_WIDTH_MIN..CLOUD_WIDTH_MAX` (11-settings-and-state.md
 * §2.4: fixed scaling rule; the exact formula is left to the implementation)
 * and multiplied by the canvas zoom (L9).
 */
export function cloudFontSize(width: number, zoom = 1): number {
  const t = clip((width - CLOUD_WIDTH_MIN) / (CLOUD_WIDTH_MAX - CLOUD_WIDTH_MIN), 0, 1);
  return Math.round((CLOUD_FONT_MIN + t * (CLOUD_FONT_MAX - CLOUD_FONT_MIN)) * zoom * 10) / 10;
}

/**
 * Height of a simple cloud in px for `lines` title lines (default: the
 * maximum) — the minimum (1 line) estimates not-yet-measured grid rows, the
 * maximum sizes a fully expanded cloud: title lines + indicators line +
 * main-column paddings + the inside halves of the two on-frame ellipses +
 * borders. Not user-editable (11-settings-and-state.md §2.4). The font,
 * paddings and ellipses scale with the canvas zoom; the 1 px borders stay
 * constant (they are constant in CSS too). Stays ~1–3 px above the natural
 * DOM content height — a grid row is never shorter than the rendered cloud.
 */
export function cloudHeight(width: number, zoom = 1, lines = CLOUD_TITLE_LINES): number {
  const font = cloudFontSize(width, zoom);
  const title = font * TITLE_LINE_FACTOR * lines;
  const ind = font * IND_LINE_FACTOR;
  const pad = CLOUD_PAD * zoom;
  const ellipseInside = ELLIPSE_INSIDE * zoom;
  return Math.round(title + ind + pad * 2 + ellipseInside * 2 + CLOUD_BORDER * 2);
}

/** Near-black readable text colour for {@link contrastText} (L12). */
const CONTRAST_DARK = '#1f242d';

/** Порог переключения «тёмный/светлый текст» по относительной яркости (L12). */
const CONTRAST_LUMINANCE_THRESHOLD = 0.35;

/** Порог контраста WCAG AA для крупного текста; счётчик крупный и полужирный. */
export const ZONE_COUNT_CONTRAST_MIN = 7;

/**
 * Доля непрозрачности плашки счётчика зоны в основе: `color-mix(--surface 78%,
 * transparent)` в `styles/canvas.css`. При активной картинке плашка становится
 * непрозрачным `--surface`, поэтому константа действует только без картинки.
 * Дублируется в CSS — сверяется сторожем `guard-canvas-overlay-layers`.
 */
export const ZONE_COUNT_PLATE_SURFACE_SHARE = 0.78;

/**
 * Picks a readable text colour for an arbitrary user-picked cloud background
 * (08-ui-spec.md §2.2): white on dark backgrounds, near-black on light ones.
 * Relative luminance with sRGB linearisation (WCAG). Цвет разбирается общим
 * хелпером `lib/css-color.ts`, поэтому понимаются `#rgb`, `#rrggbb`,
 * `rgb()/rgba()` и `hsl()/hsla()` (темы задают фон и в hsl-форме —
 * blue-topaz light). Unparseable input falls back to white (dark custom
 * backgrounds are the more common case).
 */
export function contrastText(bg: string): string {
  const rgb = parseCssColor(bg);
  if (rgb === null) return '#ffffff';
  const luminance = relativeLuminance(rgb[0], rgb[1], rgb[2]);
  return luminance > CONTRAST_LUMINANCE_THRESHOLD ? CONTRAST_DARK : '#ffffff';
}

/**
 * Цвет текста счётчика зоны (задача c8fa74ba; вердикт проверки 80324150, круг
 * 2): считается от ФАКТИЧЕСКОГО фона плашки под цифрой, а не от фона темы —
 * иначе на светлой теме (blue-topaz light, `--bg: hsla(204, 45%, 97%, 1)`)
 * получался белый текст на белой плашке `--surface` (1.00 : 1).
 *
 *  • картинка активна (`data-canvas-wallpaper='on'`): плашка — непрозрачный
 *    `--surface` (правило в `canvas.css`);
 *  • картинки нет: плашка — `--surface` с альфой
 *    {@link ZONE_COUNT_PLATE_SURFACE_SHARE} над фоном канвы `--bg`.
 *
 * Неразборчивый `--surface` — штатный fallback `contrastText` по фону темы.
 */
export function zoneCountTextColor(surface: string, themeBg: string, wallpaperOn: boolean): string {
  const plate = parseCssColor(surface);
  if (plate === null) return contrastText(themeBg);
  let under = plate;
  if (!wallpaperOn) {
    const bg = parseCssColor(themeBg);
    if (bg !== null) under = mixColors(plate, bg, ZONE_COUNT_PLATE_SURFACE_SHARE);
  }
  const luminance = relativeLuminance(under[0], under[1], under[2]);
  return luminance > CONTRAST_LUMINANCE_THRESHOLD ? CONTRAST_DARK : '#ffffff';
}

/** Effective cloud sizes applied by the renderer (zoom-multiplied, px-rounded). */
export interface CloudGeom {
  /** Effective cloud width, px. */
  width: number;
  /** Effective gap between clouds, px. */
  gap: number;
  /** Effective title font size, px. */
  font: number;
  /** Effective cloud height at the maximum title lines, px. */
  height: number;
}

/**
 * Effective cloud geometry for the zone grids and CSS variables: L4
 * `cloud_width`/`cloud_gap` multiplied by the canvas zoom (L9). The same
 * numbers feed the CSS (`--cloud-*`) and the virtualized grid math, so the
 * grid rows never diverge from the rendered DOM heights.
 */
export function cloudGeom(width: number, gap: number, zoom = 1): CloudGeom {
  return {
    width: Math.round(width * zoom),
    gap: Math.round(gap * zoom),
    font: cloudFontSize(width, zoom),
    height: cloudHeight(width, zoom),
  };
}

// ---------------------------------------------------------------------------
// Anchoring of a zone's cloud grid to the focus thought (task f45ffc8a)
// ---------------------------------------------------------------------------

/**
 * Anchor of a canvas zone's cloud grid inside the zone box. The zones are
 * absolute JS grids (`renderZoneContent` in `canvas/canvas.ts`), so the whole
 * grid is shifted by `(zone size − content size) × anchor fraction` on each
 * axis. The user order of the clouds (row-major) never changes — only the
 * grid's origin moves.
 */
export type ZoneAnchor = 'right-bottom' | 'left-bottom' | 'center-top';

/** An anchor as fractions of the free space: 0 — start, 0.5 — centre, 1 — end. */
export interface ZoneAnchorFractions {
  x: number;
  y: number;
}

/** Fractions of an anchor, per axis. */
export function anchorFractions(anchor: ZoneAnchor): ZoneAnchorFractions {
  switch (anchor) {
    case 'right-bottom':
      return { x: 1, y: 1 };
    case 'left-bottom':
      return { x: 0, y: 1 };
    case 'center-top':
      return { x: 0.5, y: 0 };
  }
}

/**
 * Per-zone anchor (task f45ffc8a): the zones pull towards the focus row so the
 * map reads as one cluster instead of scattered corners.
 * - top-left (`parents`, above the focus on the left) — right-bottom: its last
 *   row hugs the bottom edge (the focus row) and the rows right-align towards
 *   the canvas centre;
 * - top-right (`siblings`) — left-bottom: bottom edge to the focus row, rows
 *   left-align towards the canvas centre;
 * - bottom (`children`, below the focus) — center-top: its first row starts at
 *   the top edge (the focus row), rows centred.
 */
export const ZONE_ANCHOR_BY_DIR: Record<'parents' | 'siblings' | 'children', ZoneAnchor> = {
  parents: 'right-bottom',
  siblings: 'left-bottom',
  children: 'center-top',
};

/**
 * Width of a zone grid's VISIBLE content: the widest row of clouds. The grid
 * box cannot be used — `gridTemplateColumns` pins all `cols` columns, so a row
 * with fewer clouds leaves the trailing columns empty while the box still
 * spans almost the whole zone; anchoring by the box makes the horizontal
 * offset vanish (приёмочный дефект f45ffc8a: the children zone's single
 * partial row stayed left instead of centring). Row-major fill means only the
 * last row can be partial, so the widest row holds `min(cols, count)` clouds.
 * `count ≤ 0` (defensive) yields 0.
 */
export function zoneContentWidth(
  cols: number,
  count: number,
  cloudWidth: number,
  gap: number,
): number {
  const filled = Math.max(0, Math.min(Math.max(0, cols), count));
  if (filled === 0) return 0;
  return filled * cloudWidth + (filled - 1) * gap;
}

/**
 * Grid origin inside its zone box: `(container − content) × anchor fractions`
 * on each axis, never negative (content larger than the container is anchored
 * to the start — the rest is reached by scrolling, never by a negative
 * offset). Pure so the renderer and its tests share one formula.
 */
export function anchorOffset(
  container: { width: number; height: number },
  content: { width: number; height: number },
  anchor: ZoneAnchor,
): { x: number; y: number } {
  const fractions = anchorFractions(anchor);
  return {
    x: Math.max(0, container.width - content.width) * fractions.x,
    y: Math.max(0, container.height - content.height) * fractions.y,
  };
}

/** Parses an L4 `cloud_width` value, clipped to the system constants. */
export function parseCloudWidth(raw: string | null): number {
  const num = raw === null ? Number.NaN : Number(raw);
  if (!Number.isFinite(num)) return CLOUD_WIDTH_DEFAULT;
  return clip(Math.round(num), CLOUD_WIDTH_MIN, CLOUD_WIDTH_MAX);
}

/** Parses an L4 `cloud_gap` value, clipped to the system constants. */
export function parseCloudGap(raw: string | null): number {
  const num = raw === null ? Number.NaN : Number(raw);
  if (!Number.isFinite(num)) return CLOUD_GAP_DEFAULT;
  return clip(Math.round(num), CLOUD_GAP_MIN, CLOUD_GAP_MAX);
}

/** Result of parsing the L4 `window_layout` value: panel sizes. */
export interface ParsedEditorSize {
  /** Editor width when docked left/right, px. */
  w: number;
  /** Editor height when docked top/bottom, px. */
  h: number;
  /** Selection panel width (left of the canvas), px. */
  s: number;
  /** Usage panel width (left of the canvas, правое панели выделения), px. */
  u: number;
  /** Status-bar event area width in pixels — the right-most fixed-width
   *  region of the status bar (08-ui-spec §11). `null` when the stored
   *  payload has no `e` key yet (older clients), so the renderer can pick the
   *  default for the current window width instead of a stale value. */
  e: number | null;
}

/** Computes the default event-area width for a given client window width
 *  (08-ui-spec §11: `max(200px, 18%)`). The function lives in the pure module
 *  so the test harness can pin the formula without a DOM. */
export function defaultEventAreaW(windowWidth: number): number {
  const ratioBased = Math.round(windowWidth * EVENT_AREA_W_DEFAULT_RATIO);
  return Math.max(EVENT_AREA_W_DEFAULT_PX, ratioBased);
}

/** Clamps `value` to the event-area range `[MIN, floor(windowWidth *
 *  EVENT_AREA_W_MAX_RATIO)]`. The upper bound is window-relative (08-ui-spec
 *  §11: 30 % of the client window width) so the area cannot eat the whole
 *  bottom row on a narrow window. A non-positive window width yields the
 *  floor so a zero measurement does not produce a zero-width clamp. */
export function clampEventAreaW(value: number, windowWidth: number): number {
  const ratioCap = Math.max(EVENT_AREA_W_MIN, Math.floor(windowWidth * EVENT_AREA_W_MAX_RATIO));
  return clip(Math.round(value), EVENT_AREA_W_MIN, ratioCap);
}

// ---------------------------------------------------------------------------
// History-bar chip layout (08-ui-spec.md §11.1, history-bar.ts)
// ---------------------------------------------------------------------------

/** Inter-chip gap of the history strip in px (CSS `.history-bar { gap }`). */
export const HISTORY_BAR_CHIP_GAP = 6;
/**
 * Reserved free width for the `▾ N` button. Matches `MORE_BUTTON_RESERVE`
 * in `history-bar.ts`; the strip leaves this much free space before peeling
 * chips into the dropdown.
 */
export const HISTORY_BAR_MORE_RESERVE = 44;

/** Plan returned by {@link planHistoryChips}. */
export interface HistoryChipPlan {
  /** Number of chips that fit on the strip (0..total). */
  shownCount: number;
  /** Number of chips that move into the dropdown. */
  restCount: number;
  /**
   * Whether the renderer should show the `▾ N` dropdown button. False when
   * the button would crowd every chip out — keeping the button in that case
   * leaves the user with `▾ N` and no chips beside it (regression
   * a1c7c8dc-…). The renderer then hides the button and lets the chips
   * overflow the strip.
   */
  moreFits: boolean;
}

/** Total width of the first `count` chips with the inter-chip gap. */
function historyStripWidth(chipWidths: readonly number[], count: number): number {
  if (count <= 0) return 0;
  let w = chipWidths[0] ?? 0;
  for (let i = 1; i < count; i++) w += (chipWidths[i] ?? 0) + HISTORY_BAR_CHIP_GAP;
  return w;
}

/**
 * Computes how many history chips fit on the strip with the `▾ N` button
 * accounted for. Pure: takes pre-measured chip widths, the strip width,
 * the button reserve and the actual button width.
 *
 * Used by `history-bar.ts` instead of an ad-hoc one-shot peel after adding
 * the button to the DOM (regression a1c7c8dc-…: «Регресс 3ccacc1c: облачка
 * истории снова уходят в ▾ N после рестарта клиента» — the previous code
 * peeled at most one chip; if more were needed or `shown` was already
 * empty, the button stayed alone and `▾ N` was the only thing visible).
 */
export function planHistoryChips(
  chipWidths: readonly number[],
  hostWidth: number,
  moreReserve: number,
  moreWidth: number,
): HistoryChipPlan {
  const n = chipWidths.length;
  if (n === 0) return { shownCount: 0, restCount: 0, moreFits: true };
  // A zero / negative host width means the strip has not been laid out yet —
  // return every chip as "shown" and let the next ResizeObserver tick redo
  // the math (mirrors the layoutChips() escape hatch in history-bar.ts).
  if (hostWidth <= 0) return { shownCount: n, restCount: 0, moreFits: false };

  // Step 1: peel from the tail until the strip fits with the button reserve.
  let shown = n;
  while (shown > 0 && historyStripWidth(chipWidths, shown) + moreReserve > hostWidth) {
    shown--;
  }
  let moreFits = true;
  if (shown < n) {
    // Step 2: there are hidden chips — the button takes its real width.
    // Re-peel until the button fits, or until no chips are left.
    while (shown > 0 && historyStripWidth(chipWidths, shown) + moreWidth > hostWidth) {
      shown--;
    }
    // `moreFits` flips to false only when the dropdown would crowd every
    // chip out: the button does not leave room for even the smallest chip
    // in the list. Keeping the button in that case would put `▾ N` on
    // screen with zero chips beside it — exactly the regression we are
    // fixing. The renderer then hides the button.
    const smallest = chipWidths.reduce((m, w) => (w < m ? w : m), Number.POSITIVE_INFINITY);
    if (moreWidth + smallest > hostWidth) {
      moreFits = false;
    }
  }
  return { shownCount: shown, restCount: n - shown, moreFits };
}

/**
 * Parses the L4 `window_layout` value (JSON
 * `{"w":<px>,"h":<px>,"s":<px>,"e":<px>}`), clipped to the editor/selection
 * size constants. Missing/invalid fields fall back to the defaults, so a
 * partially-stored value or an older single-number format still loads.
 *
 * The `e` field is the status-bar event-area width. It is returned as `null`
 * when absent or invalid — older payloads (pre-event-area) have no key, and
 * the renderer must compute the default from the current window width.
 */
export function parseWindowLayout(raw: string | null): ParsedEditorSize {
  const fallback: ParsedEditorSize = {
    w: EDITOR_W_DEFAULT,
    h: EDITOR_H_DEFAULT,
    s: SELECTION_W_DEFAULT,
    u: USAGE_W_DEFAULT,
    e: null,
  };
  if (raw === null || raw === '') return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null) {
      const obj = parsed as Record<string, unknown>;
      const wNum = Number(obj['w']);
      const hNum = Number(obj['h']);
      const sNum = Number(obj['s']);
      const uNum = Number(obj['u']);
      const eRaw = obj['e'];
      const eNum = typeof eRaw === 'number' ? eRaw : Number(eRaw);
      // The window-width-relative cap (30 %) cannot be applied here because
      // the window width is unknown at parse time; `clampEventAreaW` is run
      // by the renderer right after the value lands in the store. A finite
      // saved width BELOW the new minimum (legacy profiles defaulted to
      // 150–200 px) is clamped UP to `EVENT_AREA_W_MIN` — resetting it to the
      // default would throw the user's setting away (verifier remark,
      // defect de34b35b). Missing/garbage values yield `null` → default.
      const e =
        typeof eRaw !== 'undefined' &&
        eRaw !== null &&
        eRaw !== '' &&
        Number.isFinite(eNum) &&
        eNum > 0
          ? Math.max(EVENT_AREA_W_MIN, Math.round(eNum))
          : null;
      return {
        w: Number.isFinite(wNum) ? clip(Math.round(wNum), EDITOR_W_MIN, EDITOR_W_MAX) : fallback.w,
        h: Number.isFinite(hNum) ? clip(Math.round(hNum), EDITOR_H_MIN, EDITOR_H_MAX) : fallback.h,
        s: Number.isFinite(sNum)
          ? clip(Math.round(sNum), SELECTION_W_MIN, SELECTION_W_MAX)
          : fallback.s,
        u: Number.isFinite(uNum)
          ? clip(Math.round(uNum), USAGE_W_MIN, USAGE_W_MAX)
          : fallback.u,
        e,
      };
    }
    // Legacy single-number form: treat as width.
    const single = Number(parsed);
    if (Number.isFinite(single)) {
      return {
        w: clip(Math.round(single), EDITOR_W_MIN, EDITOR_W_MAX),
        h: fallback.h,
        s: fallback.s,
        u: fallback.u,
        e: null,
      };
    }
  } catch {
    /* fall through to fallback */
  }
  return fallback;
}

/** Result of parsing the L4 `canvas_layout` value: zone splitter shares. */
export interface ParsedCanvasLayout {
  /** Share of the top strip width given to the parents zone, 0..1. */
  topSplit: number;
  /** Share of the canvas height given to the children zone, 0..1. */
  childrenShare: number;
}

/** Clips a zone share into the stored range, rounding to 3 decimals. */
function clipShare(value: number): number {
  return Math.round(clip(value, CANVAS_SHARE_MIN, CANVAS_SHARE_MAX) * 1000) / 1000;
}

/**
 * Parses the L4 `canvas_layout` value (JSON
 * `{"topSplit":<0..1>,"childrenShare":<0..1>}`), clipped to the share range.
 * Missing/invalid fields fall back to the defaults, so a partially stored
 * value still loads (08-ui-spec.md §2.1).
 */
export function parseCanvasLayout(raw: string | null): ParsedCanvasLayout {
  const fallback: ParsedCanvasLayout = {
    topSplit: CANVAS_TOP_SPLIT_DEFAULT,
    childrenShare: CANVAS_CHILDREN_SHARE_DEFAULT,
  };
  if (raw === null || raw === '') return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return fallback;
    const obj = parsed as Record<string, unknown>;
    const top = Number(obj['topSplit']);
    const children = Number(obj['childrenShare']);
    return {
      topSplit: Number.isFinite(top) ? clipShare(top) : fallback.topSplit,
      childrenShare: Number.isFinite(children) ? clipShare(children) : fallback.childrenShare,
    };
  } catch {
    return fallback;
  }
}

/** Rounds a zoom value to 2 decimals (the step grid is 0.05). */
function roundZoom(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Parses an L4 `canvas_zoom` value, clipped to the zoom constants. */
export function parseCanvasZoom(raw: string | null): number {
  const num = raw === null ? Number.NaN : Number(raw);
  if (!Number.isFinite(num)) return CANVAS_ZOOM_DEFAULT;
  return roundZoom(clip(num, CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX));
}

/**
 * One keyboard step of the canvas zoom (L9): moves along the grid of
 * `CANVAS_ZOOM_STEP` increments (100 → 105 → 110 …, not multiplicative),
 * clipped to the zoom range. `direction` is +1 (zoom in) or −1 (zoom out).
 */
export function zoomStep(zoom: number, direction: 1 | -1): number {
  const base = clip(zoom, CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX);
  const steps = Math.round((base + direction * CANVAS_ZOOM_STEP) / CANVAS_ZOOM_STEP);
  return roundZoom(clip(steps * CANVAS_ZOOM_STEP, CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX));
}

// ---------------------------------------------------------------------------
// Title / synonym parsing (08-ui-spec.md §4.3, §4.4)
// ---------------------------------------------------------------------------

/** Parsed "title | syn1, syn2" input of the add dialog. */
export interface ParsedTitle {
  /** Title before the first `|`. */
  title: string;
  /** Synonyms after the `|`, split by comma. */
  synonyms: string[];
}

/**
 * Parses the add-dialog input: text after the first `|` is treated as a
 * comma-separated synonym list (08-ui-spec.md §4.3).
 */
export function parseTitleWithSynonyms(raw: string): ParsedTitle {
  const pipe = raw.indexOf('|');
  const title = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim();
  const synRaw = pipe >= 0 ? raw.slice(pipe + 1) : '';
  const synonyms = synRaw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  return { title, synonyms };
}

/** One parsed line of a pasted multi-line buffer (08-ui-spec.md §4.3). */
export interface AddLine extends ParsedTitle {
  /** Original trimmed line, kept for display. */
  raw: string;
}

/**
 * Parses a multi-line clipboard buffer into add-dialog lines; every line is
 * parsed for `|` synonyms, empty lines are dropped (08-ui-spec.md §4.3).
 */
export function parseAddLines(text: string): AddLine[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => ({ raw: line, ...parseTitleWithSynonyms(line) }));
}

// ---------------------------------------------------------------------------
// Legacy wiki-link replacement (task «Создание отсутствующих мыслей по
// legacy-ссылкам», карточка ETN 34ffbd75)
// ---------------------------------------------------------------------------

/** Result of {@link replaceLegacyWikiLinks}. */
export interface ReplacedWikiLinks {
  /** The rewritten markdown (the input unchanged when `count` is 0). */
  md: string;
  /** How many links were replaced. */
  count: number;
}

/**
 * Replaces every legacy name-based wiki-link `[[имя|текст]]` / `[[имя]]` whose
 * target name matches `targetName` EXACTLY (after the renderer's trimming:
 * `[[  имя  | текст ]]` targets `имя`) with the ID form `[[#<thoughtId>|текст]]`
 * / `[[#<thoughtId>]]`. Works on the markdown source (body_md), never on HTML.
 *
 * Matching mirrors `@etn/markdown`'s wiki-link parser: the content runs from
 * `[[` to the FIRST `]]`, no newlines inside, the target is the part before
 * the first `|` (trimmed). The alias part is preserved verbatim («текст после
 * `|` остаётся прежним»); a whitespace-only alias is dropped (the renderer
 * treats it as absent, so the plain `[[#<id>]]` form is used). Links whose
 * trimmed target differs in even one character — `[[имя с продолжением]]`,
 * `[[#<uuid>]]`, `[[n:<net>#<id>]]` — are left untouched.
 *
 * Pure string scan (no regex over the user text): names with regex
 * metacharacters (`(`, `+`, `*`, `?`, `|`…) need no escaping and cannot
 * produce false prefix matches — equality of the trimmed target is the only
 * predicate.
 */
export function replaceLegacyWikiLinks(
  md: string,
  targetName: string,
  thoughtId: string,
): ReplacedWikiLinks {
  const name = targetName.trim();
  if (name === '') return { md, count: 0 };

  let out = '';
  /** How much of `md` is already copied into `out`. */
  let copied = 0;
  /** Scan cursor (may run ahead of `copied` past skipped blocks). */
  let pos = 0;
  let count = 0;
  for (;;) {
    const open = md.indexOf('[[', pos);
    if (open === -1) break;
    const close = md.indexOf(']]', open + 2);
    if (close === -1) break;
    const content = md.slice(open + 2, close);
    const pipe = content.indexOf('|');
    const target = (pipe === -1 ? content : content.slice(0, pipe)).trim();
    // An empty/multiline target is not a link for the renderer — it resumes
    // the inline scan one char further (mirrors markdown-it), so a valid
    // `[[имя]]` may still start inside such a fragment.
    if (target === '' || content.includes('\n') || content.includes('\r')) {
      pos = open + 1;
      continue;
    }
    // A valid link with another target: skip PAST it — the renderer consumes
    // the whole `[[…]]` as one link, no nested links inside.
    if (target !== name) {
      pos = close + 2;
      continue;
    }
    const aliasRaw = pipe === -1 ? '' : content.slice(pipe + 1);
    const replacement =
      aliasRaw.trim() === '' ? `[[#${thoughtId}]]` : `[[#${thoughtId}|${aliasRaw}]]`;
    out += md.slice(copied, open) + replacement;
    copied = close + 2;
    pos = close + 2;
    count++;
  }
  if (count === 0) return { md, count: 0 };
  out += md.slice(copied);
  return { md: out, count };
}

// ---------------------------------------------------------------------------
// Search query helpers (08-ui-spec.md §3.1, §4.1)
// ---------------------------------------------------------------------------

/** Canonical UUID shape of ETN entity ids (any version, case-insensitive). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns the thought id when the whole query is a UUID (search by id,
 * 08-ui-spec.md §3.1), otherwise `null`. Ids are stored lowercase, so the match
 * is normalised.
 */
export function parseThoughtIdQuery(q: string): string | null {
  const trimmed = q.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

/**
 * Short id form: a hex prefix of a full UUID without dashes (ошибка d8893a1f).
 * Минимум 8 символов — короткий фрагмент слишком легко совпадает с обычным
 * словом, а агент/пользователь пишет именно 8-символьный префикс.
 */
const UUID_PREFIX_RE = /^[0-9a-f]{8,32}$/i;

/**
 * Id для прямого lookup, когда запрос целиком — полный UUID **или** его
 * короткий hex-префикс (ошибка d8893a1f): сервер резолвит префикс в
 * единственную мысль, поэтому и строка поиска, и диалог подбора находят ту же
 * мысль по 8-символьному id, что и по полному. Неоднозначный/отсутствующий
 * префикс диагностирует сервер. Не-id запрос → `null` (поиск по названию).
 */
export function parseThoughtIdLookupQuery(q: string): string | null {
  const trimmed = q.trim();
  if (UUID_RE.test(trimmed)) return trimmed.toLowerCase();
  return UUID_PREFIX_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

/**
 * Whether `err` means "no entity with this id". The cause is read from the
 * machine-readable `code` only (ADR daab6ac4 §4): the server `message` is
 * English and is never parsed. `reviveIpcError` restores `code` in the
 * renderer (`lib/etn.ts`), so the IPC boundary no longer loses it.
 */
export function isNotFoundError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'NOT_FOUND';
}

// ---------------------------------------------------------------------------
// Session restore (bug be430215: reconnect must reuse the saved tabs)
// ---------------------------------------------------------------------------

/**
 * Picks the tab to restore after a (re)connect: the one with the newest
 * `last_active_at` (ISO-8601, lexicographically comparable). `null` when there
 * is nothing to restore — a first-time connect that should show the network
 * list instead of the workspace.
 */
export function pickMostRecentTab<T extends { last_active_at: string }>(
  tabs: readonly T[],
): T | null {
  let best: T | null = null;
  for (const tab of tabs) {
    if (best === null || tab.last_active_at.localeCompare(best.last_active_at) > 0) {
      best = tab;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Compound thought names (08-ui-spec.md §2.2.3)
// ---------------------------------------------------------------------------

/**
 * Splits a compound thought name into parts (08-ui-spec.md §2.2.3). Thin
 * re-export of the shared parser (`@etn/shared`'s `splitCompoundTitle`) so
 * server and client stay on a single implementation.
 */
export const splitCompoundName = splitCompoundTitle;

/**
 * Display name of a compound-named thought outside the focus (08-ui-spec.md
 * §2.2.3): parts equal to the title of a visible related thought — or to any
 * part of that title — are hidden, the kept parts are re-joined with ". ".
 * Comparison is case-insensitive on trimmed strings. When nothing matches or
 * every part is hidden, the full name is returned unchanged.
 */
export function shortenCompoundName(title: string, relatedTitles: readonly string[]): string {
  if (relatedTitles.length === 0) return title;
  const parts = splitCompoundName(title);
  if (parts.length === 1) return title;
  const related = new Set<string>();
  for (const relatedTitle of relatedTitles) {
    related.add(relatedTitle.trim().toLowerCase());
    for (const part of splitCompoundName(relatedTitle)) related.add(part.trim().toLowerCase());
  }
  const kept = parts.filter((p) => !related.has(p.trim().toLowerCase()));
  if (kept.length === parts.length) return title; // nothing hidden — keep the original formatting
  return kept.length === 0 ? title : kept.join('. ');
}

// ---------------------------------------------------------------------------
// ui_state parsing (L4)
// ---------------------------------------------------------------------------

/**
 * Parses `editor_collapsed_groups` ui_state JSON, tolerating garbage.
 *
 * Flat `{ groupId: boolean }` (ee745368: the collapse state is global for the
 * editor, not per entity). The legacy per-entity shape `{ [entityId]: {...} }`
 * has object values and is dropped by the boolean filter — clients start from
 * the defaults once and then store the flat map.
 */
export function parseCollapsedGroups(raw: string | null): Record<string, boolean> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Parses `editor_list_heights` ui_state JSON (bug ee745368), tolerating
 * garbage. Keeps finite pixel numbers in a sane range only (a corrupted or
 * hand-edited value must not blank a list or blow up the layout).
 */
export function parseListHeights(raw: string | null): Record<string, number> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      if (value < 20 || value > 10_000) continue;
      out[key] = Math.round(value);
    }
    return out;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Type-editor property split (ошибка 58807d03)
// ---------------------------------------------------------------------------

/**
 * Стандартная доля верхней («унаследованные свойства») таблицы редактора типа
 * — ровно половина свободной высоты вкладки «Свойства». Применяется, когда
 * пользователь ещё не двигал сплиттер (нет сохранённого значения).
 */
export const TYPE_EDITOR_SPLIT_DEFAULT = 0.5;

/** Нижняя граница доли: верхняя таблица не схлопывается до заголовка. */
export const TYPE_EDITOR_SPLIT_MIN = 0.15;

/** Верхняя граница доли: нижняя таблица не схлопывается до заголовка. */
export const TYPE_EDITOR_SPLIT_MAX = 0.85;

/**
 * Прижимает долю сплиттера к допустимому диапазону. Мусор (NaN, ∞, доля вне
 * диапазона) заменяется стандартной пропорцией — битое значение не должно
 * обнулять или вырождать раскладку.
 */
export function clampTypeEditorSplit(value: number): number {
  if (!Number.isFinite(value)) return TYPE_EDITOR_SPLIT_DEFAULT;
  return clip(value, TYPE_EDITOR_SPLIT_MIN, TYPE_EDITOR_SPLIT_MAX);
}

/**
 * Разбирает сохранённую в L4 долю сплиттера (обычная десятичная строка).
 * Отсутствие значения (`null`/пусто) и нечисловой мусор дают стандартную
 * пропорцию.
 */
export function parseTypeEditorSplit(raw: string | null): number {
  if (raw === null || raw.trim() === '') return TYPE_EDITOR_SPLIT_DEFAULT;
  return clampTypeEditorSplit(Number(raw));
}

/**
 * Доля верхней таблицы по её пиксельной высоте и доступной высоте контейнера
 * (пишется на отпускании сплиттера). Вырожденные входы (нет места, битый
 * замер) дают стандартную пропорцию.
 */
export function splitRatioFromPx(topPx: number, availablePx: number): number {
  if (!Number.isFinite(availablePx) || availablePx <= 0) return TYPE_EDITOR_SPLIT_DEFAULT;
  if (!Number.isFinite(topPx)) return TYPE_EDITOR_SPLIT_DEFAULT;
  return clampTypeEditorSplit(topPx / availablePx);
}

/** Parses `last_used_link_type_id` ui_state value (uuid or null). */
export function parseLinkTypeId(raw: string | null): string | null {
  if (raw === null || raw.trim() === '') return null;
  return raw;
}

// ---------------------------------------------------------------------------
// Realtime events
// ---------------------------------------------------------------------------

/**
 * Structural guard for realtime events coming over IPC: the renderer receives
 * `unknown` and must verify the shape before use (no `any`, no blind casts).
 */
export function isRealtimeEvent(value: unknown): value is AnyRealtimeEvent {
  if (typeof value !== 'object' || value === null) return false;
  const obj = value as Record<string, unknown>;
  const type = obj['type'];
  const seq = obj['seq'];
  const networkId = obj['network_id'];
  return (
    typeof type === 'string' &&
    (REALTIME_EVENT_TYPES as readonly string[]).includes(type) &&
    typeof seq === 'number' &&
    typeof networkId === 'string'
  );
}

/** Russian one-word descriptions of realtime event types (status bar). */
const EVENT_ACTIONS: Record<RealtimeEventType, string> = {
  get 'thought.created'() { return t('events.createdThought'); },
  get 'thought.updated'() { return t('events.changedThought'); },
  get 'thought.deleted'() { return t('events.deletedThought'); },
  get 'thought.reordered'() { return t('events.changedOrderThoughts'); },
  get 'thought.properties.reordered'() { return t('events.changedOrderProperties'); },
  get 'link.created'() { return t('events.createdLink'); },
  get 'link.updated'() { return t('events.changedLink'); },
  get 'link.deleted'() { return t('events.deletedLink'); },
  get 'thought-type.created'() { return t('events.createdTypeThoughts'); },
  get 'thought-type.updated'() { return t('events.changedTypeThoughts'); },
  get 'thought-type.deleted'() { return t('events.deletedTypeThoughts'); },
  get 'link-type.created'() { return t('events.createdTypeLinks'); },
  get 'link-type.updated'() { return t('events.changedTypeLinks'); },
  get 'link-type.deleted'() { return t('events.deletedTypeLinks'); },
  get 'property-definition.created'() { return t('events.addedPropertyType'); },
  get 'property-definition.updated'() { return t('events.changedPropertyType'); },
  get 'property-definition.deleted'() { return t('events.deletedPropertyType'); },
  get 'property-registry.created'() { return t('events.addedProperty'); },
  get 'property-registry.updated'() { return t('events.changedProperty'); },
  get 'property-registry.deleted'() { return t('events.deletedProperty'); },
  get 'comment.created'() { return t('events.addedKommentariy'); },
  get 'comment.updated'() { return t('events.changedKommentariy'); },
  get 'comment.deleted'() { return t('events.deletedKommentariy'); },
  get 'attachment.created'() { return t('events.addedAttachment'); },
  get 'attachment.updated'() { return t('events.changedAttachment'); },
  get 'attachment.deleted'() { return t('events.deletedAttachment'); },
  get 'attachment.owner.added'() { return t('events.uAttachmentsAddedOwner'); },
  get 'attachment.owner.removed'() { return t('events.uAttachmentsUnsetOwner'); },
  get 'property-value.set'() { return t('events.changedProperty'); },
  get 'property-value.deleted'() { return t('events.deletedProperty'); },
  get 'network.updated'() { return t('events.changedNetwork'); },
  get 'network.deleted'() { return t('events.networkDeleted'); },
  get 'member.added'() { return t('events.addedMemberNetwork'); },
  get 'member.removed'() { return t('events.memberPokinulNetwork'); },
  get 'member.role_changed'() { return t('events.changedRolMember'); },
  get 'presence.joined'() { return t('events.memberPodklyuchilsya'); },
  get 'presence.left'() { return t('events.memberOtklyuchilsya'); },
  get 'presence.focus_changed'() { return t('events.memberSmenilFocus'); },
  get 'user-preference.updated'() { return t('events.obnovlenySettings'); },
  get 'user-focus-preferences.updated'() { return t('events.obnovlenaSortZon'); },
  get 'user-focus-order.updated'() { return t('events.obnovlenOrderZony'); },
  get 'thought-view.updated'() { return t('events.obnovlenProsmotr'); },
  get 'saved-filter.created'() { return t('events.savedView'); },
  get 'saved-filter.updated'() { return t('events.changedView'); },
  get 'saved-filter.deleted'() { return t('events.deletedView'); },
  get 'pinned-thoughts.updated'() { return t('events.obnovlenyZakreplennye'); },
  get 'layer.merged'() { return t('events.mergedLayer'); },
  // Object-lock indicators (task 2031df5e). Title is not used; clients show
  // holder's name in the card overlay, not in the status bar.
  get 'edit.acquired'() { return t('events.zahvachenObekt'); },
  get 'edit.released'() { return t('events.unsetZahvat'); },
  get 'edit.cleared'() { return t('events.sbroshenZahvat'); },
  // Thought-type views (задача 65de7eaa) — отборы типов мыслей.
  // В статус-баре показываем только `run` (факт чтения/исполнения);
  // created/updated/deleted — это синхронизация набора кнопок на холсте,
  // отдельного уведомления не требуется.
  get 'thought-type-view.created'() { return t('events.addedViewType'); },
  get 'thought-type-view.updated'() { return t('events.changedViewType'); },
  get 'thought-type-view.deleted'() { return t('events.deletedViewType'); },
  get 'thought-type-view.run'() { return t('events.ispolnenView'); },
  // Внетиповые отборы мысли (0.14.1, задача a28d444b) — те же правила.
  get 'thought-custom-view.created'() { return t('events.addedViewThought'); },
  get 'thought-custom-view.updated'() { return t('events.changedViewThought'); },
  get 'thought-custom-view.deleted'() { return t('events.deletedViewThought'); },
  get 'thought-custom-view.run'() { return t('events.ispolnenView'); },
  // Публикации и полки (0.11.1, задача c59ce742) — только строки статус-бара.
  get 'publication.updated'() { return t('events.changedPublication'); },
  get 'publication.order.reordered'() { return t('events.changedOrderPublication'); },
  get 'publication.exclusions.changed'() { return t('events.changedIsklyucheniyaPublication'); },
  get 'publication.rebuilt'() { return t('events.publicationPeresobrana'); },
  get 'publication.trashed'() { return t('events.publicationTrash'); },
  get 'publication.restored'() { return t('events.publicationRestored'); },
  get 'publication.purged'() { return t('events.publicationDeleted'); },
  get 'shelf.updated'() { return t('events.changedShelf'); },
  get 'shelf.deleted'() { return t('events.shelfDeleted'); },
  // Напоминания (0.16.1, задача b47f1fd2) — строка статус-бара.
  get 'reminders.changed'() { return t('events.reminderChanged'); },
};

/**
 * Human-readable status-bar line for an event (08-ui-spec.md §11). Thought
 * events use the current title from the cache when available.
 */
export function describeEvent(evt: AnyRealtimeEvent, title?: string): string {
  const action = EVENT_ACTIONS[evt.type];
  if (title !== undefined && evt.type.startsWith('thought.')) {
    return `${action}: «${title}»`;
  }
  return action;
}

// ---------------------------------------------------------------------------
// Cloud ellipse Ctrl-hover neighbours preview (task «Распространить
// предпросмотр с зажатым Ctrl на эллипсы облачков мыслей»,
// canvas/canvas.ts's `resolveNeighborsPreview`).
// ---------------------------------------------------------------------------

/** Top ellipse → incoming links (parents); bottom ellipse → outgoing (children). */
export function neighborsDirForEllipse(kind: 'top' | 'bottom'): 'parents' | 'children' {
  return kind === 'top' ? 'parents' : 'children';
}

/** Popup head text for the neighbours preview, direction-prefixed so the
 *  same thought's two ellipses read as two distinct lists. */
export function neighborsPreviewHeading(dir: 'parents' | 'children', thoughtTitle: string): string {
  return `${dir === 'parents' ? t('events.incomingLink') : t('events.outgoingLink')}: ${thoughtTitle}`;
}

/**
 * Size cap of the neighbours preview popup (task requirement): at most 70% of
 * the canvas viewport's height and 25% of its width, rounded to whole pixels.
 * `canvasRect` is the canvas host's own bounding rect — not the app window.
 */
export function neighborsPreviewBounds(canvasRect: { width: number; height: number }): {
  maxWidthPx: number;
  maxHeightPx: number;
} {
  return {
    maxWidthPx: Math.round(canvasRect.width * 0.25),
    maxHeightPx: Math.round(canvasRect.height * 0.7),
  };
}

/** Sorts thought refs alphabetically by title (ascending, locale-aware) —
 *  the neighbours-preview list order (task requirement). */
export function sortRefsByTitle<T extends { title: string }>(refs: readonly T[]): T[] {
  return [...refs].sort((a, b) => a.title.localeCompare(b.title));
}

// ---------------------------------------------------------------------------
// Строка поиска карты: политика закрытия выпадающей панели
// (08-ui-spec.md §3; ошибка 72a06e01)
// ---------------------------------------------------------------------------

/**
 * Куда пришлось нажатие относительно выпадающей панели поиска.
 *
 * `insidePanel` — сама панель (оболочка, кнопка-переключатель настроек)
 * либо строка поиска;
 * `insideSuggest` — открытая общая выпадашка подсказок (живёт в
 * `document.body`, см. `lib/suggest-dropdown.ts`); `insideDialog` — открытый
 * модальный диалог (`lib/dialog.ts`).
 */
export interface SearchPanelTapLayers {
  insidePanel: boolean;
  insideSuggest: boolean;
  insideDialog: boolean;
  /**
   * Клик внутри всплывающей панели `lib/ui` (`.ui-popover`) — списки выбора
   * редактора отбора, датовые меню и прочие слои, порталящиеся в `document.body`
   * (ошибка 50d9bf4e п. B1). Без этого клик по любому списку выбора закрывал
   * строку поиска. Не задано — слой не учитывается (прежнее поведение).
   */
  insideFloating?: boolean;
  /**
   * Клик внутри МЕНЮ `lib/menu.ts` — подменю «Добавить отбор…» и прочие меню,
   * открытые ИЗ панели (слой порталится в `document.body`). Без этого настоящее
   * нажатие на строку меню (`pointerdown`) закрывало панель вместе с условиями и
   * результатами, а команда применялась «вслепую» (задача 4b1cc3d4, ошибка
   * ddff7ca7). Не задано — слой не учитывается (прежнее поведение).
   */
  insideMenu?: boolean;
}

/**
 * Закрывать ли панель поиска по нажатию. Панель скрывается только кликом
 * вне себя — вне самой панели и вне всплывающих слоёв, открытых ИЗ неё
 * (выпадашка подсказок, модальный диалог, всплывающая панель `lib/ui`, меню).
 * Клик по подсказке, диалогу, списку выбора или строке меню панель не закрывает:
 * иначе поле теряет фокус, список исчезает до `click`, и выбранное значение не
 * доезжает до отбора (ошибка 72a06e01; списки выбора редактора — ошибка 50d9bf4e
 * п. B1; меню команд — задача 4b1cc3d4). `Escape` — отдельный путь закрытия,
 * политика его не касается.
 */
export function searchPanelClosesOnTap(layers: SearchPanelTapLayers): boolean {
  return (
    !layers.insidePanel &&
    !layers.insideSuggest &&
    !layers.insideDialog &&
    !layers.insideFloating &&
    !layers.insideMenu
  );
}

// ---------------------------------------------------------------------------
// Строка поиска карты: зона «Настройки поиска» (задача a3247f84, 0.8.2)
// ---------------------------------------------------------------------------

/**
 * Минимальная ширина окна, при которой зона «Настройки поиска» размещается
 * справа от результатов. Уже неё (≤ этого значения) настройки встают сверху
 * над результатами — иначе обеим зонам не хватает ширины.
 */
export const SEARCH_SETTINGS_SIDE_MIN_WIDTH = 1000;

/** Положение зоны настроек в выпадающей панели поиска. */
export type SearchSettingsPlacement = 'side' | 'top';

/**
 * Куда класть «Настройки поиска» при данной ширине окна: шире порога
 * {@link SEARCH_SETTINGS_SIDE_MIN_WIDTH} — справа от результатов (`side`),
 * иначе — сверху (`top`). Чистая функция: клиент вызывает её заново на каждом
 * ресайзе окна, поэтому переключение положения не требует перезапуска.
 */
export function searchSettingsPlacement(windowWidth: number): SearchSettingsPlacement {
  return windowWidth > SEARCH_SETTINGS_SIDE_MIN_WIDTH ? 'side' : 'top';
}

/**
 * Читает сохранённую нажатость переключателя «Настройки поиска» из L4
 * `ui_state`. По умолчанию (нет записи, мусор) — отжат (`false`): впервые
 * открытая панель показывает только результаты.
 */
export function isSearchSettingsOpenStored(raw: string | null): boolean {
  return raw === '1' || raw === 'true';
}

// ---------------------------------------------------------------------------
// Подсветка совпадений в заголовках результатов поиска (задача a1766c7d, 0.8.2)
// ---------------------------------------------------------------------------

/** Отрезок заголовка: подсвеченное совпадение (`hit`) либо обычный текст. */
export interface HighlightRun {
  text: string;
  /** true — отрезок попал в один из термов подсветки. */
  hit: boolean;
}

/**
 * Термы подсветки заголовков по запросу строки поиска. Правило — то же, что у
 * серверного сниппета (`server/src/domain/search-service.ts`): берутся только
 * include-слова мини-синтаксиса (исключения `-слово` не подсвечиваются),
 * `*` разворачивается в разделитель, слова чистятся от кавычек и пробелов и
 * повторно не берутся.
 *
 * Сниппеты приходят от сервера уже с `<mark>`, а название мысли — нет: клиент
 * подсвечивает в нём ровно те же вхождения, что сервер подсветил бы в тексте.
 */
export function searchHighlightTerms(query: string): string[] {
  const terms: string[] = [];
  for (const word of parseFilterKeywords(query).include) {
    for (const raw of word.replace(/\*/g, ' ').split(/\s+/)) {
      const term = raw.replace(/"/g, '').trim();
      if (term === '') continue;
      const key = term.toLowerCase();
      if (terms.some((t) => t.toLowerCase() === key)) continue;
      terms.push(term);
    }
  }
  return terms;
}

/**
 * Режет текст на отрезки по всем вхождениям любого терма без учёта регистра
 * (все вхождения, каждое — один отрезок `hit`). Пересекающиеся совпадения
 * сливаются в один отрезок; пустые термы игнорируются. Совпадений нет —
 * один отрезок `hit: false` с исходным текстом.
 *
 * Чистая функция: DOM-обёртка — {@link renderHighlightedText} в `lib/dom.ts`.
 */
export function splitHighlightRuns(text: string, terms: readonly string[]): HighlightRun[] {
  const lower = text.toLowerCase();
  const spans: Array<{ start: number; end: number }> = [];
  for (const term of terms) {
    const needle = term.toLowerCase();
    if (needle === '') continue;
    let idx = lower.indexOf(needle);
    while (idx >= 0) {
      spans.push({ start: idx, end: idx + needle.length });
      idx = lower.indexOf(needle, idx + needle.length);
    }
  }
  if (spans.length === 0) return [{ text, hit: false }];
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      continue;
    }
    merged.push({ start: span.start, end: span.end });
  }
  const runs: HighlightRun[] = [];
  let pos = 0;
  for (const span of merged) {
    if (span.start > pos) runs.push({ text: text.slice(pos, span.start), hit: false });
    runs.push({ text: text.slice(span.start, span.end), hit: true });
    pos = span.end;
  }
  if (pos < text.length) runs.push({ text: text.slice(pos), hit: false });
  return runs;
}

// ---------------------------------------------------------------------------
// Общий каркас панелей отбора: скрываемость, положение, размер
// (задача 2ebe4206, 0.8.2)
// ---------------------------------------------------------------------------

/**
 * Минимальная ширина ПОЛОТНА вида (окно приложения минус панель редактора), при
 * которой панель отбора размещается слева от результатов. Уже неё панель встаёт
 * сверху: слева ей и результатам не хватит ширины вместе.
 *
 * Порог задан пользователем: «если ширина меньше 1000 пикселей, размещать панель
 * отбора вверху, иначе — слева». Ровно 1000 px — уже «слева» (меньше порога только
 * строго меньшая ширина).
 */
export const FILTER_PANEL_SIDE_MIN_WIDTH = 1000;

/** Положение панели отбора на полотне вида. */
export type FilterPanelPlacement = 'side' | 'top';

/**
 * Куда класть панель отбора при данной ширине полотна: меньше порога
 * {@link FILTER_PANEL_SIDE_MIN_WIDTH} — сверху (`top`), иначе — слева (`side`).
 * Чистая функция: экран вызывает её заново на каждом ресайзе, поэтому смена
 * положения не требует перезапуска.
 */
export function filterPanelPlacement(canvasWidth: number): FilterPanelPlacement {
  return canvasWidth < FILTER_PANEL_SIDE_MIN_WIDTH ? 'top' : 'side';
}

/**
 * Предел ширины панели отбора в боковом положении (требование заказчика
 * 2026-10-13, уточнено 2026-10-14 по живой проверке — ошибка 4258e694 п.11):
 * не больше ПОЛОВИНЫ ПОЛОТНА вида, то есть половины (ширины окна минус ширина
 * панели редактора, когда он пришвартован слева/справа). Редактор сверху/снизу
 * (или скрыт) в расчёт не входит — вычитать нечего (передаётся 0).
 *
 * Прежняя формула «половина ширины окна минус редактор» давала ~1/3 полотна
 * (52% от полотна при пустом редакторе и ~37% при боковом) — заказчик видел
 * ровно это и требовал половину ХОЛСТА. Живой замер: окно 1704, редактор 340,
 * полотно 1364 — старая формула давала 512 (37.5% полотна), новая даёт 682
 * (50.0%). Чистая функция.
 */
export function filterPanelWidthLimit(windowWidth: number, editorSideWidth: number): number {
  const editor = Number.isFinite(editorSideWidth) && editorSideWidth > 0 ? editorSideWidth : 0;
  const canvas = Math.max(0, windowWidth - editor);
  return canvas * 0.5;
}

/** Сохранённое локально (L4 `ui_state`) состояние панели отбора. */
export interface FilterPanelState {
  /** Панель скрыта плавающей кнопкой. */
  hidden: boolean;
  /** Ширина панели в боковом положении, px (null — пользователь ещё не тянул). */
  width: number | null;
  /** Высота панели в верхнем положении, px (null — не тянул). */
  height: number | null;
}

/** Пустое состояние панели: видна, размер по умолчанию (CSS). */
export const DEFAULT_FILTER_PANEL_STATE: FilterPanelState = {
  hidden: false,
  width: null,
  height: null,
};

/** Положительное конечное число пикселей или null. */
function positivePxOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/**
 * Читает сохранённое состояние панели из L4 `ui_state`. Устойчив к мусору:
 * нет записи, не JSON, чужие поля — видимая панель без заданного размера.
 */
export function parseFilterPanelState(raw: string | null): FilterPanelState {
  if (raw === null || raw === '') return { ...DEFAULT_FILTER_PANEL_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_FILTER_PANEL_STATE };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ...DEFAULT_FILTER_PANEL_STATE };
  }
  const record = parsed as Record<string, unknown>;
  return {
    hidden: record['hidden'] === true,
    width: positivePxOrNull(record['width']),
    height: positivePxOrNull(record['height']),
  };
}

/** Сериализует состояние панели для L4 `ui_state` (обратен парсеру). */
export function serializeFilterPanelState(state: FilterPanelState): string {
  return JSON.stringify({
    hidden: state.hidden,
    width: state.width,
    height: state.height,
  });
}

/**
 * Потолок высоты панели отбора в ВЕРХНЕМ положении: полотно минус резерв
 * результатов. Резерв — не только видимые результаты экрана, а всё, что
 * обязано остаться ниже панели (панель добавления, минимум панели задач, швы,
 * минимум ленты) — на «Дневнике» его считает `tasks-panel-geometry.ts`
 * (замечание Н1 репроверки `4b755c93` по задаче `cfb8cb72`).
 *
 * Чистая функция: каркас панели отбора спрашивает её и в `limitsOf()` (границы
 * перетаскивания), и при подстановке CSS-переменной `--fp-results-min`, по
 * которой CSS ограничивает панель до первого перетаскивания.
 */
export function filterPanelTopLimit(canvasHeight: number, resultsMinSize: number): number {
  const canvas = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 0;
  const reserve = Number.isFinite(resultsMinSize) && resultsMinSize > 0 ? resultsMinSize : 0;
  return Math.max(0, canvas - reserve);
}

/** Ограничивает размер панели диапазоном перетаскивания (px). */
export function clampFilterPanelSize(value: number, min: number, max: number): number {
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return Math.round(min);
  return Math.min(max, Math.max(min, rounded));
}

/**
 * Ширина overlay-панели отбора по умолчанию (px) — фолбэк CSS
 * `--fp-panel-size` у `.fp-host.fp-overlay > .fp-panel` в `filter-panel.css`.
 */
export const OVERLAY_FILTER_PANEL_DEFAULT_WIDTH = 300;

/**
 * Ширина overlay-панели отбора в полотне вида (волна 24, замечание 2 приёмки
 * a1b2ea26): панель не шире самого вида. В узком окне (окно 626px, вид 286px
 * при открытом доке редактора) 300-пиксельная панель выходила за правый край
 * вида на 14px, а шов (`left: calc(var(--fp-panel-size) - 2px)`) оказывался под
 * соседней панелью редактора — ресайз был недоступен. `size = null` — свой
 * размер ещё не задан: берётся фолбэк CSS 300px, но и он зажимается шириной
 * вида. Неизмеренное полотно (0/NaN) не зажимает. Чистая функция.
 */
export function clampOverlayPanelWidth(size: number | null, containerWidth: number): number {
  const requested =
    size !== null && Number.isFinite(size) && size > 0
      ? Math.round(size)
      : OVERLAY_FILTER_PANEL_DEFAULT_WIDTH;
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return requested;
  const room = Math.floor(containerWidth);
  return Math.max(1, Math.min(requested, room));
}

// ---------------------------------------------------------------------------
// Сохранённые отборы: поиск по именам, копия, навигация (задача 2ebe4206)
// ---------------------------------------------------------------------------

/**
 * Фильтрует сохранённые отборы по подстроке имени (регистр не важен). Пустой
 * запрос возвращает весь список — строка поиска в диалоге выбора отбора.
 */
export function filterSavedByName<T extends { name: string }>(
  entries: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...entries];
  return entries.filter((entry) => entry.name.toLowerCase().includes(needle));
}

/**
 * Имя копии сохранённого отбора: к исходному имени добавляется « (копия)».
 * Если такое имя уже занято, добавляется числовой суффикс — имена уникальны
 * (сервер отвергает дубль), поэтому копия обязана получить свободное имя.
 */
export function duplicateFilterName(name: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const base = t('events.copy', name);
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = t('events.copy2', [name, i]);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

/**
 * Сдвиг курсора в списке диалога выбора отбора на `delta` строк (↑/↓) с
 * зажимом в границы. Пустой список — курсор -1.
 */
export function moveSavedFilterCursor(index: number, count: number, delta: number): number {
  if (count <= 0) return -1;
  return Math.min(count - 1, Math.max(0, index + delta));
}

/**
 * Число «Свойств мыслей» для счётчика меню «Мыслесеть»: строки реестра
 * свойств без системных структурных «Родители»/«Потомки» (у них
 * `config.structural === true`, заводит миграция 039 — они не пользовательские
 * свойства и в счётчик не входят). Реестр не хранится в store, поэтому счётчик
 * считается из ответа `GET /networks/{nid}/properties` при открытии меню.
 */
export function countVisibleProperties(
  rows: readonly { config: PropertyConfig | null }[],
): number {
  return rows.filter((row) => row.config?.structural !== true).length;
}

// ---------------------------------------------------------------------------
// Focus-change animation plan (спека «FLIP-анимация холста», задача e9f0af94)
// ---------------------------------------------------------------------------

/** Rect subset used by {@link flipTransform} (viewport coordinates, px). */
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * FLIP delta: the `translate` a cloud must START from so that, animating to
 * `transform: none`, it lands exactly at `after` (viewport coordinates).
 *
 * Масштаб НЕ вычисляется вовсе (ошибка 9e1b87c9, уточнение спеки 0.11.2):
 * переезжающие облачка с первого кадра имеют размер и вид своего НОВОГО слота,
 * анимируется только положение. Прежний `scale()` искажал глифы, когда
 * пропорции исходного и целевого слотов разные (фокус широкий и низкий, облачко
 * зоны узкое и высокое — в 2–3 строки); любой единый коэффициент всё равно
 * оставлял скачок на старте полёта. Поэтому функция отдаёт только сдвиг
 * `dx/dy` — ровно то, чем ограничивается хореография (`canvas/transition.ts`).
 * Ширина/высота входа не используются, но остаются в {@link RectLike}: дельта
 * считается по прямоугольникам целиком, а нулевые размеры безопасны.
 */
export function flipTransform(before: RectLike, after: RectLike): { dx: number; dy: number } {
  return {
    dx: before.left - after.left,
    dy: before.top - after.top,
  };
}

/** Zone a rendered cloud belongs to in the animation plan (`focus` — the focus row). */
export type TransitionZone = 'focus' | 'parents' | 'siblings' | 'children';

/** One node of a rendered layout, reduced to what the animation plan needs. */
export interface TransitionNode {
  id: string;
  zone: TransitionZone;
}

/**
 * Pure choreography plan for a focus change (спека «FLIP-анимация холста»):
 * given the clouds rendered before and after the re-render, it classifies every
 * id into the phase that must play it. The DOM orchestrator
 * (`canvas/transition.ts`) owns the actual measurements, clones and timings —
 * this function is the truth table behind them, unit-tested without a browser.
 *
 * Roles (хореография 2026-10-04, задача 380cc1e2 — две последовательные фазы):
 *  * `flyingId` — the selected thought: a clone of its new focus cloud flies
 *    from its old zone slot into the centre (null when the focus did not change);
 *  * `releasedFocus` — the former focus: it leaves the centre SIMULTANEOUSLY
 *    with the flyer (не дожидаясь приземления) — its held clone glides into the
 *    new zone or dissolves when the thought is no longer visible; всего лишь
 *    своп содержимого центра происходит в момент приземления выбранной;
 *  * `leaving` — gone with the new focus, fade out during phase 1;
 *  * `entering` — new with the focus, fly out of their source clouds in phase 2
 *    (строго после завершения фазы 1) — see {@link planEnteringSources};
 *  * `moving` — survivors that changed zone, glide to the new zone in phase 1;
 *  * `settling` — survivors that only change slot inside their zone: they glide
 *    into the new order in phase 1 too (одновременно с остальными видимыми).
 */
export interface TransitionPlan {
  focusBefore: string | null;
  focusAfter: string | null;
  focusChanged: boolean;
  flyingId: string | null;
  releasedFocus: string | null;
  leaving: string[];
  entering: string[];
  moving: string[];
  settling: string[];
  /** Anything worth animating at all (empty layouts and no-op re-renders are not). */
  hasChanges: boolean;
}

/** Empty plan — nothing rendered on one of the sides, so nothing to animate. */
function emptyTransitionPlan(
  focusBefore: string | null,
  focusAfter: string | null,
): TransitionPlan {
  return {
    focusBefore,
    focusAfter,
    focusChanged: false,
    flyingId: null,
    releasedFocus: null,
    leaving: [],
    entering: [],
    moving: [],
    settling: [],
    hasChanges: false,
  };
}

/** Zone of a node by id, or null. */
function zoneOf(nodes: readonly TransitionNode[], id: string): TransitionZone | null {
  return nodes.find((node) => node.id === id)?.zone ?? null;
}

/**
 * Builds the {@link TransitionPlan} for the pair of rendered layouts. First
 * mounts (either side empty) plan nothing — there is no old layout to glide
 * from.
 */
export function planFocusTransition(
  before: readonly TransitionNode[],
  after: readonly TransitionNode[],
): TransitionPlan {
  const focusBefore = before.find((node) => node.zone === 'focus')?.id ?? null;
  const focusAfter = after.find((node) => node.zone === 'focus')?.id ?? null;
  if (before.length === 0 || after.length === 0) {
    return emptyTransitionPlan(focusBefore, focusAfter);
  }

  const focusChanged = focusBefore !== null && focusAfter !== null && focusBefore !== focusAfter;
  const flyingId = focusChanged ? focusAfter : null;
  // The old focus is handled by the held-content overlay; the new focus by the
  // flyer. Their ids must not double as generic leavers/movers/settlers.
  const special = new Set<string>();
  if (focusChanged) {
    special.add(focusBefore as string);
    special.add(focusAfter as string);
  }

  const beforeIds = new Set(before.map((node) => node.id));
  const afterById = new Map(after.map((node) => [node.id, node]));

  const leaving: string[] = [];
  for (const node of before) {
    if (special.has(node.id)) continue;
    if (!afterById.has(node.id)) leaving.push(node.id);
  }

  const entering: string[] = [];
  for (const node of after) {
    if (special.has(node.id)) continue;
    if (!beforeIds.has(node.id)) entering.push(node.id);
  }

  const moving: string[] = [];
  const settling: string[] = [];
  for (const node of after) {
    if (special.has(node.id)) continue;
    if (!beforeIds.has(node.id)) continue;
    if (zoneOf(before, node.id) !== node.zone) moving.push(node.id);
    else settling.push(node.id);
  }

  // `settling` alone is NOT a change: the plan sees zones, not rects, so an
  // untouched survivor is indistinguishable from one reordered inside its zone.
  // The orchestrator compares real rects and decides whether such a slot move
  // is visible (manual reorder, link change) — here only the unambiguous
  // structural differences count.
  const hasChanges =
    focusChanged || leaving.length > 0 || entering.length > 0 || moving.length > 0;

  return {
    focusBefore,
    focusAfter,
    focusChanged,
    flyingId,
    releasedFocus: focusChanged ? focusBefore : null,
    leaving,
    entering,
    moving,
    settling,
    hasChanges,
  };
}

/** Минимальная форма видимого ребра (подмножество `FocusEdge`) для выбора
 *  источника вылета entering-облачка. */
export interface VisibleEdgeLike {
  source_id: string;
  target_id: string;
}

/** Облачко, впервые появляющееся в новой раскладке, вместе со своей зоной. */
export interface EnteringNode {
  id: string;
  zone: TransitionZone;
}

/** Топология фокуса, нужная для выбора источников вылета: сам фокус, видимые
 *  предки и рёбра между видимыми мыслями (из ответа `POST /thoughts/{id}/focus`). */
export interface FocusSourceTopology {
  focusId: string | null;
  parentIds: readonly string[];
  edges: readonly VisibleEdgeLike[];
}

/**
 * Источник вылета каждого entering-облачка (спека «FLIP-анимация холста»,
 * хореография 2026-10-04, задача 380cc1e2): предки и потомки нового фокуса
 * вылетают из облачка самого фокуса, мысли-родственники — из облачка одного из
 * своих видимых предков (ребро `parent → sibling` из топологии), с откатом на
 * фокус, когда видимого предка нет. Возвращает `id → id источника`; мысли без
 * разрешимого источника в карту не попадают — оркестратор проявляет их на месте.
 */
export function planEnteringSources(
  entering: readonly EnteringNode[],
  topo: FocusSourceTopology,
): Map<string, string> {
  const parents = new Set(topo.parentIds);
  const out = new Map<string, string>();
  for (const node of entering) {
    if (node.zone === 'focus') continue;
    const source =
      node.zone === 'siblings'
        ? topo.edges.find((e) => e.target_id === node.id && parents.has(e.source_id))?.source_id
        : undefined;
    const resolved = source ?? topo.focusId;
    if (resolved !== null) out.set(node.id, resolved);
  }
  return out;
}

/** Пригоден ли прямоугольник как стартовая точка полёта (ненулевой размер). */
function isUsableFlightRect(rect: RectLike | null): rect is RectLike {
  return (
    rect !== null &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/**
 * Стартовый прямоугольник клона выбранной мысли (первый кейфрейм полёта).
 *
 * `externalOrigin` — экранные координаты кликнутого элемента ВНЕ карты
 * (облачко панели закреплённых/истории, строка поиска): при смене фокуса
 * оттуда клон обязан вылетать «со стороны клика», даже если эта мысль уже
 * стоит где-то на карте, поэтому внешний источник имеет приоритет над
 * старым слотом облачка. Пригодный внешний прямоугольник отсутствует — берём
 * слот выбранного облачка на карте (`canvasOrigin`). Оба непригодны — `null`,
 * и вызывающий мягко деградирует до мгновенного свопа без полёта.
 */
export function resolveFocusFlightOrigin(
  canvasOrigin: RectLike | null,
  externalOrigin: RectLike | null,
): RectLike | null {
  if (isUsableFlightRect(externalOrigin)) return externalOrigin;
  return isUsableFlightRect(canvasOrigin) ? canvasOrigin : null;
}

// ---------------------------------------------------------------------------
// Размер файла в человекочитаемом виде (задача c69b078d, 0.9.1)
// ---------------------------------------------------------------------------

/** Единицы размера по возрастанию (байты → терабайты); текст — в момент вызова. */
function fileSizeUnits(): readonly string[] {
  return [t('events.b'), t('events.kb'), t('events.mb'), t('events.gb'), t('events.tb')];
}

/**
 * Форматирует размер в байтах как «<число> <единица>» с авто-выбором
 * КБ/МБ/ГБ (и ТБ как естественный предел): `0 → «0 Б»`, `1024 → «1 КБ»`,
 * `1536 → «1,5 КБ»`. Дробная часть — до одного знака, разделитель — запятая
 * (русская запись), целое — без дробной части. Некорректное или отрицательное
 * значение трактуется как 0. Чистая функция — покрыта юнит-тестами.
 */
export function formatFileSize(bytes: number): string {
  const units = fileSizeUnits();
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0;
  if (safe < 1024) return `${safe} ${units[0]}`;
  let value = safe / 1024;
  let unit = 1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
  return `${text} ${units[unit]}`;
}

// ---------------------------------------------------------------------------
// Заголовок меню слоёв: обрезка метки и полное имя в тултипе (задача 4388305f)
// ---------------------------------------------------------------------------

/**
 * Предел длины метки-заголовка меню слоёв в кодпоинтах (задача 4388305f,
 * решение пользователя 2026-09-26). Осознанное исключение из ADR 31e43436
 * («Обрезка текста в интерфейсе — раскладкой, а не подсчётом символов»):
 * ширина этого индикатора — часть контракта компоновки строки меню, поэтому
 * показ ограничен числом кодпоинтов; полный текст всегда несёт тултип.
 */
export const LAYER_MENU_LABEL_MAX = 32;

/**
 * Метка заголовка меню слоёв, когда слой сессии не выбран (основа).
 * Функция: текст берётся в момент рендера (ошибка ebed42d3).
 */
export function layerMenuLabelFallback(): string {
  return t('events.base');
}

/**
 * Полное имя слоя для тултипа кнопки-заголовка: имя слоя, а для основы —
 * «Основа». Тултип несёт полное имя всегда, независимо от того, обрезана ли
 * метка (требование задачи 4388305f).
 */
export function layerMenuTooltip(title: string | null | undefined): string {
  return title ?? layerMenuLabelFallback();
}

/**
 * Метка кнопки-заголовка меню слоёв: имя текущего слоя, не длиннее
 * {@link LAYER_MENU_LABEL_MAX} кодпоинтов — при переполнении последние
 * влезающие символы заменяются видимым «…» (33-й кодпоинт уже не влезает);
 * слой не выбран — «Основа». Режем по кодпоинтам (не по UTF-16-единицам),
 * чтобы не разрывать суррогатную пару (эмодзи). Чистая — юнит-тест.
 */
export function truncateLayerMenuLabel(title: string | null | undefined): string {
  const full = layerMenuTooltip(title);
  const points = Array.from(full);
  if (points.length <= LAYER_MENU_LABEL_MAX) return full;
  return `${points.slice(0, LAYER_MENU_LABEL_MAX - 1).join('')}…`;
}

// ---------------------------------------------------------------------------
// Панель выделенных: точечное обновление строк (ошибка 3a64e680)
// ---------------------------------------------------------------------------

/**
 * План разницы состава выделения для точечного обновления строк панели.
 *
 * Панель обязана перерисовываться ТОЛЬКО при изменении состава выделения, а
 * строки — обновляться по разнице: полная пересборка списка на каждое событие
 * магазина заставляла панель мигать и терять позицию прокрутки, а на время
 * асинхронного resolve имена подменялись id (ошибка 3a64e680).
 */
export interface SelectionRowsPlan {
  /** id, чьи строки надо убрать из списка (их больше нет в выделении). */
  removed: string[];
  /** Итоговый порядок строк — по нему существующие узлы переставляются. */
  order: string[];
}

/**
 * Считает разницу между прежним и новым составом выделения: какие строки
 * убрать и в каком порядке расположить оставшиеся/новые. Порядок берётся из
 * `next` (выделение — упорядоченный список): существующие строки лишь
 * переставляются, повторно не создаются.
 */
export function planSelectionRows(
  previous: readonly string[],
  next: readonly string[],
): SelectionRowsPlan {
  const nextSet = new Set(next);
  const removed = previous.filter((id) => !nextSet.has(id));
  return { removed, order: [...next] };
}

/** Ключ словаря для подписи подтверждённо отсутствующей мысли. */
export const SELECTION_UNAVAILABLE_TITLE_KEY = 'selection.unavailable';

/**
 * Подпись строки панели выделенных для подтверждённо отсутствующей мысли.
 * Функция: в отрисовке берётся `t(SELECTION_UNAVAILABLE_TITLE_KEY)`, чтобы
 * смена языка подхватывалась следующей перерисовкой (ошибка ebed42d3); тесты
 * сравнивают с тем же вызовом. Текст — из словаря, не литерал (требование
 * 0e5ff1c6, замечание верификатора к b213cf60).
 */
export function selectionUnavailableTitle(): string {
  return t(SELECTION_UNAVAILABLE_TITLE_KEY);
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

/**
 * Подписи строк панели выделенных: имя разрешённой мысли, для подтверждённо
 * отсутствующей — «недоступна», для ещё не разрешённой — ПРЕЖНЯЯ подпись, а
 * при её отсутствии пустая строка. Идентификатор мысли в интерфейсе не
 * показывается никогда (ошибка 3a64e680: пока ref-кэш переразрешался, панель
 * на несколько секунд подменяла имена их id).
 *
 * `unavailable` — id, по которым успешный `thoughts.resolve` не вернул ref
 * (удалена, не видна в текущем слое): такой id не переспрашивается, а строка
 * честно говорит «недоступна» (ошибка b213cf60). Необязательный параметр:
 * существующие вызовы и тесты сохраняют прежнюю семантику.
 */
export function selectionRowTitles(
  ids: readonly string[],
  resolved: ReadonlyMap<string, { title: string }>,
  previous: ReadonlyMap<string, string>,
  unavailable: ReadonlySet<string> = EMPTY_IDS,
): Map<string, string> {
  const titles = new Map<string, string>();
  for (const id of ids) {
    const found = resolved.get(id)?.title;
    if (found !== undefined) {
      titles.set(id, found);
    } else if (unavailable.has(id)) {
      titles.set(id, t(SELECTION_UNAVAILABLE_TITLE_KEY));
    } else {
      titles.set(id, previous.get(id) ?? '');
    }
  }
  return titles;
}
