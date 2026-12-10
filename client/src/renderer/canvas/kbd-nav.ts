/**
 * Keyboard navigation over the thought map (08-ui-spec.md §2.9): while the
 * keyboard focus is inside the canvas host,
 *
 * - arrow keys move a dashed cursor frame from cloud to cloud (spatial
 *   nearest-in-direction over the rendered clouds, including the focus cloud);
 *   when the frame's zone can scroll further in the arrow direction, the zone
 *   scrolls and the step retries against the freshly virtualized window;
 * - `Home`/`End` jump to the first/last cloud of the cursor's zone (from the
 *   focus cloud — of the first/last non-empty zone of the map), scrolling the
 *   virtualized zone to its edge;
 * - `Enter` acts as a single click (open in the editor + halo),
 *   `Ctrl+Enter` focuses the cursor thought;
 * - `Alt+Left`/`Right` move the cursor thought one slot back/forward inside its
 *   zone — only while that zone is sorted `manual` (same action as the
 *   Ctrl+Shift cloud drag, drag-cloud.ts `reorderZone`);
 * - `Space` — мысль курсорной рамки в выделение (toggle), тот же список, что
 *   собирает Ctrl+клик; постраничные переходы выделение не сбрасывают
 *   (требование 1008cd8f, задача e564bbf4);
 * - `PageUp`/`PageDown` turn to the previous/next non-empty zone in traversal
 *   order (`parents → siblings → children`), putting the cursor on its first
 *   cloud — «постраничный» переход по зонам (requirement 1008cd8f);
 * - `Escape` drops the cursor frame.
 *
 * The cursor is a module-local id; the frame class is re-applied by
 * {@link syncCanvasCursor} after every canvas/zone re-render (virtualization
 * rebuilds the clouds), and the cursor resets when the focus changes.
 */

import { focusFromUi } from '../app.js';
import { openThoughtInEditor } from '../editor/editor.js';
import { currentThoughtId } from '../history.js';
import { caretFocusAllowed } from '../lib/caret-focus.js';
import { binding, defineKeyContext, pushKeyContext } from '../lib/keymap.js';
import { notice } from '../lib/notice.js';
import { pickSpatialTarget, shouldDrawCurrentFrame } from '../lib/ui/nav-core.js';
import { onPanelEnter, onPanelLevelChange } from '../lib/ui/panel-nav.js';
import { store } from '../state.js';
import { toggleSelection } from '../selection/selection.js';
import { reorderZone } from './drag-cloud.js';
import { t } from '../lib/i18n.js';
import { openCloudContextMenu } from '../lib/thought-cloud.js';

/** Frame class applied to the cloud under the keyboard cursor. */
const CURSOR_CLS = 'kbd-cursor';

/** Share of the zone viewport scrolled when the arrow runs past the window. */
const ZONE_SCROLL_SHARE = 0.8;

/** Axis-aligned cloud rectangle (viewport coordinates) with its thought id. */
export interface CloudBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Picks the best cloud to move to from `current` in the unit direction
 * `(dx, dy)` (one of the four arrows). Алгоритм — общий для всех 2D-навигаций
 * (ядро `lib/ui/nav-core.ts::pickSpatialTarget`, задача 432ab7ba п.2): среди
 * облачков, спроецированных вперёд, счёт штрафует боковое смещение — облачко на
 * одной оси с текущим выигрывает у более близкого, но смещённого вбок. `null` —
 * в направлении ничего нет.
 */
export function pickSpatialCandidate(
  boxes: CloudBox[],
  current: CloudBox,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
): CloudBox | null {
  return pickSpatialTarget<CloudBox>(boxes, current, dx, dy, (box) => box.id, current.id);
}

let hostEl: HTMLElement | null = null;
/** Thought id under the keyboard cursor; null — no cursor (starts at focus). */
let cursorId: string | null = null;
/** Счётчик установок навигации: уникальный id контекста (переустановка хоста). */
let kbdNavContextSeq = 0;
/**
 * Панельный уровень F6: пунктир курсора снят, `syncCanvasCursor` не рисует его и
 * не возвращает фокус на холст. Позиция `cursorId` при этом цела — при входе в
 * панель курсор возвращается на прежнее место (требование 7cf92fd8).
 */
let panelLevelSuspended = false;
/**
 * Признак АКТИВНОЙ каретки (ошибка 6267e254, круг доработки 1): ставится только
 * явной активацией — стрелкой/Tab/Home/End/PgUp/PgDn (`setCursor`), кликом по
 * облачку, входом в холст через F6+Enter; снимается панельным уровнем и сбросом
 * каретки. Наличие класса `.kbd-cursor` в DOM признаком не является: продукт не
 * снимает пунктир при уходе фокуса в поле, а `syncCanvasCursor` восстанавливает
 * рамку после панельного уровня — такая рамка адресатом команд мысли быть не
 * должна. Текущий элемент окна (поле, иной элемент вне холста) проверяется при
 * чтении адресата (`caretFocusAllowed`).
 */
let caretActive = false;
/** Подписка на панельный уровень ставится один раз (host переустанавливается). */
let levelWatch: (() => void) | null = null;
/** Подписка на вход в панель: F6+Enter возвращает каретку в текущий элемент. */
let enterWatch: (() => void) | null = null;

/** Текущий элемент окна (документ может отсутствовать в тестах без DOM). */
function activeElementLike(): Element | null {
  const doc = (globalThis as { document?: Document }).document ?? null;
  return doc?.activeElement ?? null;
}

/**
 * Оснастка поиска, вмонтированная в контейнер холста (задача 4c1d1fa6, ADR
 * d5430278), НЕ принадлежит карте: строка поиска и панель результатов —
 * обычные элементы управления. Клик и фокус в них не снимают фокус на холст,
 * не кладут контекст карты поверх контекста поля и не активируют каретку
 * карты — иначе набор в поле поиска уводил бы фокус на облачко, а стрелки
 * двигали бы каретку карты вместо каретки поля.
 */
const SEARCH_CHROME_SELECTOR = '.search-row, .search-panel';

/** Принадлежит ли узел оснастке поиска внутри хоста холста. */
function insideSearchChrome(node: EventTarget | Element | null | undefined): boolean {
  if (node == null) return false;
  const el = node as Element & { closest?: (selector: string) => Element | null };
  if (typeof el.closest !== 'function') return false;
  return el.closest(SEARCH_CHROME_SELECTOR) !== null;
}

/** Клавиатурная команда карты; `true` — событие обработано (см. диспетчер). */
function handleHostKey(event: KeyboardEvent): boolean {
  if (store.state.activeView !== 'map') return false;
  // Tab walks the same cursor as the arrows (DOM tab order would highlight
  // a different cloud — the virtualization's slot order, not the visual one).
  if (event.key === 'Tab') {
    void step(event.shiftKey ? -1 : 1, 0, true);
    return true;
  }
  // Shift+F10/клавиша ContextMenu — контекст-меню текущего облачка карты
  // (требование 07ab244c): фокус стоит на хосте, поэтому меню открывает общий
  // путь облачка — тот же, что у правого клика. Текущее — облачко каретки, без
  // каретки — мысль в фокусе.
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true)) {
    const id = cursorId ?? currentThoughtId();
    const el = id === null ? null : cloudEl(id);
    return el === null ? false : openCloudContextMenu(el);
  }
  if (event.ctrlKey || event.metaKey) {
    if (event.key === 'Enter') {
      focusCursor();
      return true;
    }
    return false; // other Ctrl-combos (zoom, search) keep their global handlers
  }
  switch (event.key) {
    case 'ArrowUp':
      void step(0, -1, true);
      return true;
    case 'ArrowDown':
      void step(0, 1, true);
      return true;
    case 'ArrowLeft':
      void step(-1, 0, true);
      return true;
    case 'ArrowRight':
      void step(1, 0, true);
      return true;
    case 'Home':
      void jumpToEdge(true);
      return true;
    case 'End':
      void jumpToEdge(false);
      return true;
    case 'Enter':
      openCursorInEditor();
      return true;
    case 'Escape':
      setCursor(null);
      return true;
    default:
      return false;
  }
}

/** Wires the keyboard navigation onto the canvas host. */
export function initKbdNav(host: HTMLElement): void {
  hostEl = host;
  // Панельный уровень: пунктир курсора снимается, пока текущий объект — панель
  // (требование 7cf92fd8). Подписка переставляется на каждый монтаж холста:
  // `panelNavInternals.reset` (тесты, смена сети) чистит слушателей уровня.
  levelWatch?.();
  levelWatch = onPanelLevelChange((active) => {
    panelLevelSuspended = active;
    if (active) {
      // Каретка ушла на панельный уровень: адресатом команд мысли она больше
      // не является. Восстановление рамки при выходе (`syncCanvasCursor`)
      // признак не включает (ошибка 6267e254, круг доработки 1).
      caretActive = false;
      clearCursorFrame();
    } else {
      syncCanvasCursor();
    }
  });
  // Вход в панель клавиатурой (F6+Enter, прыжок): фокус встал внутри холста —
  // каретка снова текущий элемент (требование 7cf92fd8). Другие панели фокус в
  // холст не ставят, поэтому их вход признак не трогает.
  enterWatch?.();
  enterWatch = onPanelEnter(() => {
    const active = activeElementLike();
    // Вход F6 в строку поиска/панель результатов не активирует каретку карты
    // (задача 4c1d1fa6, ADR d5430278).
    if (insideSearchChrome(active)) return;
    if (cursorId !== null && active !== null && hostEl !== null && hostEl.contains(active)) {
      caretActive = true;
    }
  });
  // The keyboard navigation is active while the focus is inside the host.
  // Plain mouse presses keep the focus on the host itself: without
  // preventDefault the browser would move it onto the pressed cloud (its
  // tabIndex), and the next zone re-render destroys that element — the focus
  // fell out of the canvas and the arrows stopped working.
  host.tabIndex = 0;
  host.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    // Оснастка поиска живёт в контейнере холста, но не на карте: клик по ней
    // не переводит фокус на холст (задача 4c1d1fa6, ADR d5430278).
    if (insideSearchChrome(event.target)) return;
    event.preventDefault();
    host.focus({ preventScroll: true });
  });
  // Клавиатура карты — через общеклиентский диспетчер: пока фокус внутри хоста,
  // его контекст на вершине стека (ADR b420b08c, задача fd3d84f4).
  const contextId = `canvas-kbd-nav-${(kbdNavContextSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('canvas.tab', handleHostKey),
      binding('canvas.tab.prev', handleHostKey),
      // Enter: прежний обработчик на Ctrl/Meta+Enter фокусировал курсор, на любом
      // прочем Enter (в т.ч. Shift/Alt) — открывал мысль. Набор модификаторов
      // выражен умолчаниями записей реестра, различение — в handleHostKey.
      binding('canvas.focusCursor', handleHostKey),
      binding('canvas.open', handleHostKey),
      // Перестановка в зоне — Alt+←/→ из реестра (требование b6d8edc7, решение
      // заказчика 2026-12-10, задача 921ddb1c): свой обработчик, как у
      // Space/PgUp/PgDn, — перестановка не разбирает event.key, а Alt+↑/↓ и
      // Alt+Shift+←/→ не привязаны и порядка не меняют. Прежнее Ctrl+Shift+↑/↓
      // убрано без алиаса.
      binding('canvas.reorderPrev', () => {
        void reorderCursor(-1);
        return true;
      }),
      binding('canvas.reorderNext', () => {
        void reorderCursor(1);
        return true;
      }),
      binding('canvas.up', handleHostKey),
      binding('canvas.down', handleHostKey),
      binding('canvas.left', handleHostKey),
      binding('canvas.right', handleHostKey),
      binding('canvas.home', handleHostKey),
      binding('canvas.end', handleHostKey),
      binding('canvas.escape', handleHostKey),
      // Space и PgUp/PgDn — собственные обработчики, а не разбор `event.key` в
      // handleHostKey: переназначенное сочетание тоже продолжает работать.
      binding('canvas.toggleSelection', toggleCursorSelection),
      binding('canvas.pagePrev', () => {
        void pageZone(-1);
        return true;
      }),
      binding('canvas.pageNext', () => {
        void pageZone(1);
        return true;
      }),
      // Shift+F10/клавиша ContextMenu — контекст-меню облачка каретки
      // (требование 07ab244c): ветка `handleHostKey` без этой привязки была
      // мёртвой — диспетчер не вызывал обработчик, и клавиша на карте не
      // открывала меню (обнаружено GUI-сценарием ошибки 2029119a).
      binding('canvas.menu', handleHostKey),
    ],
  });
  let releaseContext: (() => void) | null = null;
  const onFocusIn = (event: FocusEvent): void => {
    // Фокус в строке поиска или панели результатов — это фокус ПОЛЯ, а не
    // карты: контекст карты поверх него не кладём (задача 4c1d1fa6).
    if (insideSearchChrome(event.target)) return;
    releaseContext ??= pushKeyContext(contextId);
  };
  const onFocusOut = (): void => {
    releaseContext?.();
    releaseContext = null;
  };
  host.addEventListener('focusin', onFocusIn as EventListener);
  host.addEventListener('focusout', onFocusOut as EventListener);
}

/** Drops the cursor (focus change, network reset — the old cloud may be gone). */
export function resetCanvasCursor(): void {
  setCursor(null);
}

/**
 * Returns the thought id under the dashed cursor frame on the canvas, or null
 * when no cursor is active. Read by the global Ctrl+C/V handlers
 * (`app.ts:globalCopy`/`globalPaste`) so they target the cloud the user
 * actually clicked, not the editor focus — clicking a cloud moves the cursor
 * synchronously but the focus state only catches up when `setFocus` runs,
 * so `store.state.focus.focused.id` is stale by the time Ctrl+C/V fires.
 */
export function getCanvasCursor(): string | null {
  return cursorId;
}

/**
 * Мысль под каретой карты — адресат команд мысли (ошибка 6267e254, решение
 * заказчика 2026-12-05, круг доработки 1). Адресатом считается только АКТИВНАЯ
 * каретка: признак `caretActive` (ставит явная активация), карта — текущий вид,
 * панельный уровень не активен, текущий элемент окна — холст/облачко/диалог.
 * Пунктирная рамка в DOM адресатом не является: она остаётся после ухода фокуса
 * в поле, а `syncCanvasCursor()` возвращает её после панельного уровня.
 * `getCanvasCursor()` хранит id и после ухода каретки — такой id тоже не
 * считается, текущей тогда остаётся мысль, открытая в редакторе.
 */
export function getCanvasCaretThought(): string | null {
  if (store.state.activeView !== 'map' || panelLevelSuspended || hostEl === null) return null;
  if (!caretActive || !caretFocusAllowed(hostEl)) return null;
  const el = hostEl.querySelector<HTMLElement>(`.cloud.${CURSOR_CLS}`);
  if (el === null || el.closest('.cloud-ghosts') !== null) return null;
  return el.dataset['id'] ?? null;
}

/**
 * Снять пунктир курсора, сохранив `cursorId`: панельный уровень F6 показывает
 * одну рамку (панели), курсор вернётся на прежнюю мысль при входе в панель.
 */
function clearCursorFrame(): void {
  if (hostEl === null) return;
  for (const el of hostEl.querySelectorAll<HTMLElement>(`.${CURSOR_CLS}`)) {
    el.classList.remove(CURSOR_CLS);
  }
}

/**
 * Re-applies the cursor frame after a re-render (the canvas rebuilds clouds on
 * every store change; virtualized zones rebuild them on scroll). A cursor
 * thought scrolled out of the virtualization window simply loses the frame
 * until it is visible again — the id stays, and a later step restarts from the
 * focus cloud when its cloud is gone from the DOM.
 */
export function syncCanvasCursor(): void {
  if (hostEl === null) return;
  // Панельный уровень: рамку панели не дублируем пунктиром, фокус не отбираем.
  if (panelLevelSuspended) return;
  for (const el of hostEl.querySelectorAll<HTMLElement>(`.${CURSOR_CLS}`)) {
    el.classList.remove(CURSOR_CLS);
  }
  if (cursorId === null) return;
  // Двухрамочная навигация (ADR e6d48e09): текущая мысль совпала с открытой в
  // редакторе — пунктир не рисуется, остаётся только сплошная рамка. Открытая
  // мысль — единое определение `currentThoughtId()` (цель редактора, иначе мысль
  // в фокусе): при `editorTarget=null` редактор следует за фокусом, поэтому и
  // Enter на фокусной, и клик по свободному месту открывают ИМЕННО фокусную
  // мысль — её пунктир обязан гаснуть (задача e80da89f п.2).
  if (!shouldDrawCurrentFrame(cursorId, currentThoughtId())) return;
  hostEl
    .querySelector<HTMLElement>(`.cloud[data-id="${CSS.escape(cursorId)}"]`)
    ?.classList.add(CURSOR_CLS);
  // A re-render may have destroyed the focused element (e.g. the browser had
  // focused a cloud that the virtualization rebuilt) — the focus fell onto
  // <body> and the keys stopped reaching the canvas. While the cursor is
  // active, pull the focus back to the host. An open menu/dialog/input keeps
  // its own focus (activeElement is not <body> there), so it is not touched.
  if (document.activeElement === null || document.activeElement === document.body) {
    hostEl.focus({ preventScroll: true });
  }
}

/** Live cloud of a thought (null when it is outside the virtualization window
 *  or not on the map). Ghosts of the focus transition are skipped. */
function cloudEl(id: string): HTMLElement | null {
  if (hostEl === null) return null;
  const el = hostEl.querySelector<HTMLElement>(`.cloud[data-id="${CSS.escape(id)}"]`);
  if (el === null) return null;
  return el.closest('.cloud-ghosts') !== null ? null : el;
}

/** All rendered clouds of the map (focus + zone windows), ghosts excluded. */
function visibleClouds(): HTMLElement[] {
  if (hostEl === null) return [];
  const out: HTMLElement[] = [];
  for (const el of hostEl.querySelectorAll<HTMLElement>('.cloud')) {
    if (el.closest('.cloud-ghosts') !== null) continue;
    out.push(el);
  }
  return out;
}

function boxOf(el: HTMLElement): CloudBox {
  const r = el.getBoundingClientRect();
  const id = el.dataset['id'];
  return { id: id === undefined ? '' : id, x: r.left, y: r.top, w: r.width, h: r.height };
}

/**
 * Stores the cursor id and repaints the frame. Exported so cloud clicks can
 * set the cursor on the clicked thought (the halo and the cursor are two
 * independent visual states; both follow the click — see 08-ui-spec.md §2.2.4
 * and §2.9).
 */
export function setCursor(id: string | null): void {
  cursorId = id;
  // Явная активация каретки (стрелки, Home/End, PgUp/PgDn, клик по облачку)
  // ставит признак активной каретки; сброс каретки его снимает. Внутренние
  // перерисовки зовут `syncCanvasCursor`, а не `setCursor` — рамка сама по себе
  // признак не включает (ошибка 6267e254, круг доработки 1).
  caretActive = id !== null;
  syncCanvasCursor();
}

/** Resolves the step origin: the cursor cloud or, without a cursor / with the
 *  cursor cloud outside the DOM, the focus cloud (always rendered). */
function originBox(): CloudBox | null {
  const focusId = store.state.focus?.focused.id ?? null;
  if (cursorId !== null) {
    const el = cloudEl(cursorId);
    if (el !== null) return boxOf(el);
  }
  if (focusId === null) return null;
  const el = cloudEl(focusId);
  if (el === null) return null;
  if (cursorId !== null && cursorId !== focusId) {
    // The cursor thought left the DOM (scrolled out of the window, focus
    // changed under it) — restart from the focus cloud.
    cursorId = focusId;
    syncCanvasCursor();
  }
  return boxOf(el);
}

/** One arrow step: nearest cloud in the direction; past the zone's window the
 *  zone scrolls and the step retries once against the fresh DOM. */
async function step(dx: -1 | 0 | 1, dy: -1 | 0 | 1, retry: boolean): Promise<void> {
  const origin = originBox();
  if (origin === null) return;
  const clouds = visibleClouds();
  const next = pickSpatialCandidate(clouds.map(boxOf), origin, dx, dy);
  if (next !== null) {
    const el = cloudEl(next.id);
    if (el === null) return;
    setCursor(next.id);
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return;
  }
  if (!retry || dy === 0) return; // zones scroll vertically only
  // No cloud in the direction: maybe the cursor's zone has more rows past the
  // virtualization window — scroll it and retry once after the re-render.
  const originEl = cloudEl(origin.id);
  const zone = originEl?.closest<HTMLElement>('.zone') ?? null;
  if (zone === null || zone.dataset['dir'] === 'siblings') return;
  const delta = Math.round(zone.clientHeight * ZONE_SCROLL_SHARE) * dy;
  const before = zone.scrollTop;
  zone.scrollTop += delta;
  if (zone.scrollTop === before) return; // already at the edge
  await nextRender();
  await step(dx, dy, false);
}

/** Home/End: first/last cloud of the cursor's zone; from the focus cloud — of
 *  the first/last non-empty zone of the map. */
async function jumpToEdge(toStart: boolean): Promise<void> {
  const cursorEl = cursorId !== null ? cloudEl(cursorId) : null;
  const zone = cursorEl?.closest<HTMLElement>('.zone') ?? null;
  if (zone !== null) {
    await scrollZoneToEdge(zone, toStart);
    return;
  }
  const order: readonly MapZoneDir[] = toStart ? MAP_ZONE_ORDER : [...MAP_ZONE_ORDER].reverse();
  for (const dir of order) {
    const zoneEl = hostEl?.querySelector<HTMLElement>(`.zone-${dir}`) ?? null;
    if (zoneEl === null) continue;
    if (await scrollZoneToEdge(zoneEl, toStart)) return;
  }
}

/** Scrolls a zone to its edge and puts the cursor on its first/last rendered
 *  cloud. Returns false when the zone has no clouds at all. */
async function scrollZoneToEdge(zone: HTMLElement, toStart: boolean): Promise<boolean> {
  const before = zone.scrollTop;
  zone.scrollTop = toStart ? 0 : zone.scrollHeight;
  // Зона уже стояла у этого края — окно виртуализации не перерисовывается,
  // ждать кадр нечего (иначе переход ждал бы rAF, заторможенный в скрытом окне).
  if (zone.scrollTop !== before) await nextRender();
  const clouds = [...zone.querySelectorAll<HTMLElement>('.cloud')].filter(
    (el) => el.closest('.cloud-ghosts') === null,
  );
  const el = toStart ? clouds[0] : clouds[clouds.length - 1];
  const id = el?.dataset['id'];
  if (el === undefined || id === undefined) return false;
  setCursor(id);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

/** Порядок обхода зон карты — он же порядок Home/End (`jumpToEdge`). */
export const MAP_ZONE_ORDER = ['parents', 'siblings', 'children'] as const;

/** Зона карты в порядке обхода. */
export type MapZoneDir = (typeof MAP_ZONE_ORDER)[number];

/**
 * Кандидаты постраничного перехода между зонами (PgUp/PgDn): соседние зоны от
 * текущей в направлении `delta` в порядке обхода, без закольцовки. Без якоря
 * (`current === null`) отсчёт идёт от края: PgDn — с первой зоны, PgUp — с
 * последней. Якорь вне зон (фокусное облачко) — тоже край по направлению.
 * Правило чистое, чтобы порядок обхода проверялся без DOM (требование 1008cd8f,
 * задача e564bbf4).
 */
export function pageZoneCandidates(current: string | null, delta: -1 | 1): MapZoneDir[] {
  const known = (MAP_ZONE_ORDER as readonly string[]).indexOf(current ?? '');
  const from = known !== -1 ? known : delta === 1 ? -1 : MAP_ZONE_ORDER.length;
  const out: MapZoneDir[] = [];
  for (let idx = from + delta; idx >= 0 && idx < MAP_ZONE_ORDER.length; idx += delta) {
    const dir = MAP_ZONE_ORDER[idx];
    if (dir !== undefined) out.push(dir);
  }
  return out;
}

/**
 * Space: мысль курсорной рамки — добавить/убрать в выделении (требование
 * 1008cd8f, задача e564bbf4). Без рамки действует текущая мысль (цель редактора,
 * иначе фокусная) — как правый клик по карте. Путь тот же, что у Ctrl+клика:
 * `selection.toggleSelection`; своего хранилища выделения карта не заводит.
 */
function toggleCursorSelection(): boolean {
  if (store.state.activeView !== 'map') return false;
  const id = cursorId ?? currentThoughtId();
  if (id === null) return false;
  toggleSelection([id]);
  return true;
}

/**
 * PgUp/PgDn: постраничный переход по зонам в порядке обхода — зона сама служит
 * «страницей» карты (требование 1008cd8f, задача e564bbf4). Переход — в соседнюю
 * НЕПУСТУЮ зону, каретка встаёт на её первую мысль (прокрутка зоны к началу),
 * выделение при этом не меняется. Без каретки: PgDn — с первой непустой зоны,
 * PgUp — с последней; за краем списка зон переход молчит (без закольцовки).
 */
async function pageZone(delta: -1 | 1): Promise<void> {
  if (store.state.activeView !== 'map') return;
  const focusId = store.state.focus?.focused.id ?? null;
  const anchorEl =
    (cursorId !== null ? cloudEl(cursorId) : null) ?? (focusId !== null ? cloudEl(focusId) : null);
  const currentDir = anchorEl?.closest<HTMLElement>('.zone')?.dataset['dir'] ?? null;
  for (const dir of pageZoneCandidates(currentDir, delta)) {
    const zoneEl = hostEl?.querySelector<HTMLElement>(`.zone-${dir}`) ?? null;
    if (zoneEl === null) continue;
    if (await scrollZoneToEdge(zoneEl, true)) return;
  }
}

/** Enter: same as a single click — open the cursor thought in the editor with
 *  its halo (editor.ts loads the entity); on the focus cloud this returns the
 *  editor to the focused thought. */
function openCursorInEditor(): void {
  const id = cursorId;
  if (id === null) return;
  openThoughtInEditor(id);
  // Цель редактора могла НЕ измениться (Enter на фокусной: `editorTarget=null` →
  // редактор следует за фокусом, `openThoughtInEditor` выходит рано) — тогда
  // перерисовки от store не будет, и пунктир остался бы. Пересчитываем рамки
  // принудительно: открытая = текущая → пунктир гаснет (ADR e6d48e09, e80da89f п.2б).
  syncCanvasCursor();
}

/** Ctrl+Enter: focus the cursor thought (same as a double click). */
function focusCursor(): void {
  const id = cursorId;
  if (id === null || id === store.state.focus?.focused.id) return;
  focusFromUi(id);
}

/** Очередь клавиатурных перестановок: шаг не читает порядок, пока
 *  предыдущая запись не подтверждена (автоповтор, круг 2 задачи 921ddb1c). */
let reorderQueue: Promise<void> = Promise.resolve();

/** Alt+Left/Right: move the cursor thought one slot inside its zone —
 *  only in the parents/children zones and only while sorted `manual`.
 *
 *  `runStep` — точка подмены для юнит-теста очереди (круг 3 задачи 921ddb1c):
 *  прод-вызовы идут без него, тест проверяет сериализацию и путь сбоя, не
 *  завязываясь на DOM и сеть. */
export function reorderCursor(
  delta: -1 | 1,
  runStep: (delta: -1 | 1) => Promise<void> = reorderStep,
): Promise<void> {
  const step = reorderQueue.then(() => runStep(delta));
  // Сбой одного шага не заклинивает очередь: следующий считает порядок заново.
  reorderQueue = step.catch(() => undefined);
  return step;
}

/** Один шаг перестановки; выполняется в хвосте {@link reorderQueue}. */
async function reorderStep(delta: -1 | 1): Promise<void> {
  const id = cursorId;
  if (id === null) return;
  const zone = cloudEl(id)?.closest<HTMLElement>('.zone') ?? null;
  const dir = zone?.dataset['dir'];
  if (dir !== 'parents' && dir !== 'children') return;
  if (store.state.zoneSorts[dir].sort !== 'manual') {
    notice(t('dragCloud.uporyadochivanieRabotaetSortirovkeZonyRuchnoyPravyy'));
    return;
  }
  const order = store.state.zoneOrder[dir];
  const idx = order.indexOf(id);
  if (idx === -1) return;
  const target = idx + delta;
  if (target < 0 || target >= order.length) return;
  // The cursor stays on the thought: the frame re-applies after the refresh.
  await reorderZone(id, dir, target);
}

/** Waits until a scroll-triggered zone re-render (rAF of the scroll handler)
 *  has painted the fresh virtualization window. */
function nextRender(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });
}
