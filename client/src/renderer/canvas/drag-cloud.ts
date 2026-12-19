/**
 * Canvas cloud drag-n-drop (08-ui-spec.md §2.3.1, §5.5, §11.1).
 *
 * A pointer gesture (mousedown → move → mouseup) started from any cloud of the
 * parents/children zones, from a siblings-zone cloud or the focus cloud (no
 * zone of origin — they drag like list entries), **or from a thought list
 * entry** (selection panel row, history mini-cloud, history dropdown row,
 * pinned chip — `wireExternalDragSource`); modifier keys are read live while
 * dragging:
 *
 * - **plain drag** — drop on the top ellipse of cloud Б → create A→Б (A becomes
 *   Б's parent); drop on the body (or bottom ellipse) of cloud Б → create Б→A;
 *   drop on a **different** orderable zone (parents↔children) → flip the
 *   dragged thought's link direction to the focused thought (move — a thought
 *   dragged from a list gets the link created); drop inside the same zone, on
 *   the siblings zone or outside any target → nothing (a plain drag never
 *   changes the manual order);
 * - **Ctrl/Cmd drag** — drop on any part of cloud Б → move the dragged thought
 *   into subordination of Б: every existing parent link of the dragged thought
 *   is replaced by a single Б→A link (no copy);
 * - **Ctrl+Shift drag** — reorder inside the dragged thought's zone, only while
 *   the zone is sorted `manual`: a drop on cloud Б puts A right **before** Б.
 *   The target cloud is highlighted (green) live; nothing else moves until the
 *   drop — then the refreshed zone shifts the following clouds and FLIP-animates
 *   them to their final positions (not available to list entries, which have no
 *   zone of origin);
 * - **drop onto the selection panel** — the dragged thought joins the selection
 *   (no-op when it was dragged from the selection itself);
 * - **drop onto the history bar / history dropdown** — the dragged thought is
 *   opened the same way a click on a history entry opens it (no-op when it was
 *   dragged from the history itself).
 *
 * A gesture rather than HTML5 drag-n-drop: Chromium intercepts modifier-key
 * drags in several ways (Alt+drag is link selection, a lone Alt focuses the
 * menu bar), and a gesture reads the modifiers live mid-drag anyway. The
 * per-zone ellipse-drag gesture (canvas.ts, `wireEllipseDrag`) is untouched.
 * Every source suppresses the native default on mousedown (like the ellipse
 * gesture), so the press selects no page text; a focusable source (value chip,
 * cloud — `tabIndex = 0`) gets its mouse focus restored explicitly (ошибка
 * 036bdbe6).
 *
 * Existing links are reused (server 409 → no-op); the reverse link, if any, is
 * removed first and its type carried over to the new link.
 *
 * `Escape` cancels the gesture at any stage (before or after the threshold):
 * ghost, target highlight and the origin's dim are removed, the drop is not
 * applied. While the gesture is in flight it is the topmost `Escape` layer of
 * the keymap dispatcher, so a menu/dialog opened BEFORE the drag is left open
 * (элемент спеки 93644512, ошибка 43eb86a2).
 */

import { type Link, type ThoughtLinksGrouped } from '@etn/shared';

import { etn } from '../lib/etn.js';
import { setZoneOrderExplicit } from '../lib/layer-resync.js';
import { errText } from '../lib/dom.js';
import { closeMenu } from '../lib/menu.js';
import {
  actionEventMatches,
  binding,
  defineKeyContext,
  pushKeyContext,
  pushKeyOverlay,
} from '../lib/keymap.js';
import { notice } from '../lib/notice.js';
import {
  ensureLink,
  setOnlyParents,
  throwOnFailures,
  unlinkChildren,
  unlinkParents,
} from '../lib/link-ops.js';
import { requireNetworkId, scheduleRefresh } from '../app.js';
import { store } from '../state.js';
import { TABLE_ROW_KEY_ATTR } from '../lib/ui/table.js';
import {
  acceptThoughtDrop,
  openLinkPropertyDropDialog,
  resolveFieldDrop,
  resolveThoughtDropField,
} from '../lib/thought-drop.js';
import { DRAG_THRESHOLD_PX, requestZoneAnimation, suppressNextCanvasClick } from './canvas.js';
import { t } from '../lib/i18n.js';

type OrderableDir = 'parents' | 'children';
type ZoneDir = 'parents' | 'children' | 'siblings';
type LinkMode = 'parent' | 'child';
/** Where the drag started: a zone cloud or a thought list (selection/history/pinned/chronicle). */
type DragOrigin = 'cloud' | 'selection' | 'history' | 'pinned' | 'chronicle' | 'field-chip';

interface DraggedCloud {
  id: string;
  /** The zone the cloud came from — absent for list entries (no zone semantics). */
  dir?: OrderableDir;
  origin: DragOrigin;
}

type DropKind =
  | 'link-parent'
  | 'link-child'
  | 'reparent'
  | 'move'
  | 'reorder'
  | 'add-to-selection'
  | 'open-history'
  | 'pin'
  | 'chronicle-attach'
  | 'chronicle-new'
  | 'chronicle-filter'
  | 'field-add'
  | 'link-dialog'
  | 'none';

interface DropTarget {
  kind: DropKind;
  /** Thought the dragged cloud lands on (link/reparent modes). */
  targetThoughtId?: string;
  /** Chronicle row the dragged thought is attached to (chronicle-attach, L20). */
  chronicleRowId?: string;
  /** Zone the drop happens in (move; a no-op drop inside the dragged's own
   *  zone keeps the last target, so the highlight survives pointer passes
   *  over the grid gaps between clouds). */
  zoneDir?: ZoneDir;
  /** Insertion index into the zone's order without the dragged id (reorder). */
  insertIndex?: number;
  /** Field container the drop lands in (field-add) — resolved at drop time. */
  fieldEl?: HTMLElement;
  /** Element to highlight and the class to apply. */
  highlightEl?: HTMLElement;
  highlightCls?: string;
}

/** In-flight pointer drag of a zone cloud or a list entry. */
interface CloudDragGesture {
  id: string;
  dir?: OrderableDir;
  origin: DragOrigin;
  /** True when the gesture started on a dropdown row — the menu must close on drop. */
  fromMenu?: boolean;
  /** Field container the drag started in (origin `field`) — a plain move between
   *  two DIFFERENT fields removes the thought from the source (Shift — copy). */
  sourceField?: HTMLElement;
  /** Removes the thought from the field it was dragged out of (move, no Shift). */
  removeFromSource?: () => void;
  startX: number;
  startY: number;
  active: boolean;
  /** The pressed element — dimmed in place while its ghost follows the cursor. */
  source: HTMLElement;
  /** Clone of the source following the cursor (`pointer-events: none`). */
  ghost: HTMLElement | null;
  /** Drop target resolved by the last mousemove — the drop applies it, so the
   *  preview is always WYSIWYG (a modifier released a tick before the mouse
   *  button cannot silently change the drop). */
  lastTarget: DropTarget | null;
}

/** Accessors into the canvas module (current manual order). */
export interface DragAccessors {
  /** Full ordered thought-id list of an orderable zone (deduped, display order). */
  getZoneOrder: (dir: OrderableDir) => string[];
}

let gesture: CloudDragGesture | null = null;
let highlighted: HTMLElement | null = null;
/** Canvas accessors, captured at wiring; the window gesture handlers need them. */
let accessors: DragAccessors | null = null;
/** Panel actions, registered by the selection/history modules at mount. */
let dropActions: ListDropActions = {};

/**
 * `Escape` во время жеста перетаскивания — через общеклиентский диспетчер
 * (ADR b420b08c, задача fd3d84f4, ошибка 43eb86a2).
 *
 * Механизмов два, обработчик один:
 *  - **слой** `cloud-drag` регистрируется при начале жеста и снимается при его
 *    завершении/отмене. `Escape` разрешается диспетчером СНАЧАЛА по реестру
 *    всплывающих слоёв и только потом по стеку контекстов: слой жеста — верхний,
 *    поэтому нажатие не уходит меню/диалогу, открытому до перетаскивания, и они
 *    тем же нажатием не закрываются (элемент спеки 93644512). Строго по LIFO:
 *    слой, открытый ПОСЛЕ начала жеста (диалог поверх), остаётся выше и забирает
 *    `Escape` себе;
 *  - **контекст** `canvas-cloud-drag` — тот же обработчик для диспетчера
 *    контекстов: нужен, когда слой уже снят, и как совместимость с прежним
 *    путём (плюс `actionEventMatches` уважает переназначение сочетания).
 */
const DRAG_CONTEXT_ID = 'canvas-cloud-drag';
/** Имя слоя `Escape` в реестре диспетчера (слой живёт ровно один жест). */
const DRAG_OVERLAY_ID = 'cloud-drag';
/** Снятие контекста жеста (`null` — контекст не активен). */
let releaseDragContext: (() => void) | null = null;
/** Снятие слоя `Escape` жеста (`null` — слой не зарегистрирован). */
let releaseDragOverlay: (() => void) | null = null;

function acquireDragContext(): void {
  releaseDragContext ??= pushKeyContext(DRAG_CONTEXT_ID);
  releaseDragOverlay ??= pushKeyOverlay({ id: DRAG_OVERLAY_ID, onEscape: cancelDragOnEscape })
    .release;
}

function releaseDragContextOnEnd(): void {
  releaseDragOverlay?.();
  releaseDragOverlay = null;
  releaseDragContext?.();
  releaseDragContext = null;
}

/**
 * Отмена жеста по `Escape` (общий обработчик слоя и контекста). Удерживаемый
 * `Esc` (auto-repeat) игнорируется, чтобы отмена случилась ровно один раз на
 * нажатие; меню, с которого начат жест, НЕ закрывается — его закрыл бы
 * глобальный `Escape`, которого жест не пропускает.
 */
function cancelDragOnEscape(event: KeyboardEvent): boolean {
  if (event.repeat) return false;
  if (gesture === null) return false;
  if (!actionEventMatches('canvas.drag.cancel', event)) return false;
  abortDrag(false);
  return true;
}

defineKeyContext({
  id: DRAG_CONTEXT_ID,
  bindings: [binding('canvas.drag.cancel', cancelDragOnEscape)],
});

/** Drop actions provided by the thought list panels (selection, history, pins). */
export interface ListDropActions {
  addToSelection?: (ids: string[]) => void;
  openEntry?: (id: string) => void;
  /**
   * The pinned panel resolves drops onto its own DOM: `el` under the cursor,
   * `x`/`y` — the cursor coordinates for the between-chips position and for a
   * coordinate-based fallback when `el` is not a descendant of the panel.
   * Returns the insertion index in the FULL pinned list, or `null` when the
   * point is elsewhere.
   */
  resolvePinTarget?: (
    el: HTMLElement,
    x: number,
    y: number,
  ) => { dropIndex: number; highlightEl: HTMLElement } | null;
  /** Pins the thought at the drop index (re-pinning an existing pin reorders). */
  pinThought?: (id: string, dropIndex: number) => void;
  /** Chronicle (L20): attaches the dropped thought to the row's comment. */
  chronicleAttach?: (thoughtId: string, rowId: string) => void;
  /** Chronicle (L20): the drop on the table head/empty space starts a new
   *  chronological comment attached to the dropped thought. */
  chronicleNewEntry?: (thoughtId: string) => void;
  /** Chronicle (L20): the drop on the filter panel adds the thought to the
   *  «мысли» field of the selection. */
  chronicleFilterAdd?: (thoughtId: string) => void;
  /** Called when the drag gesture ends (drop or cancel) — the pinned panel
   *  hides its insertion marker here. */
  onDragEnd?: () => void;
}

/** Registers list-panel drop actions (called by the panels at mount). */
export function registerDropActions(actions: ListDropActions): void {
  dropActions = { ...dropActions, ...actions };
}

/**
 * Wires the cloud drag gesture onto the canvas host: mousedown on a zone cloud
 * starts it; mousemove/mouseup are tracked on the window (like the ellipse
 * gesture) so the drag survives leaving the cloud.
 */
export function wireCloudDrag(host: HTMLElement, acc: DragAccessors): void {
  accessors = acc;
  host.addEventListener('mousedown', (event) => onCloudMouseDown(event));
}

/**
 * Wires a thought list entry (selection panel row, history mini-cloud, history
 * dropdown row) as a drag source of the same gesture. A list entry has no zone
 * of origin: Ctrl+Shift reorder is unavailable, and a drop on the parents/
 * children zones links it to the focused thought instead of flipping a link.
 *
 * The same entry point serves a **link-property value field** (`origin: 'field-chip'`,
 * задача d144ef71): the chip passes its field container (`sourceField`) and the
 * callback that removes the thought from that field (`removeFromSource`), so a
 * plain drop into ANOTHER field moves the value while Shift copies it.
 */
export function wireExternalDragSource(
  el: HTMLElement,
  id: string,
  origin: Exclude<DragOrigin, 'cloud'>,
  opts?: { fromMenu?: boolean; sourceField?: HTMLElement; removeFromSource?: () => void },
): void {
  el.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || gesture !== null) return;
    // Suppress the native default for the whole gesture (mousedown → mouseup).
    // This is a pointer gesture, not HTML5 drag-n-drop, so without it Chromium
    // starts a native text selection that ends where the pointer is released —
    // invisible on the canvas (`user-select: none`), clearly visible in the
    // editor, where the value chip sits among selectable text (ошибка 036bdbe6,
    // регрессия задачи d144ef71). `preventDefault` also drops the mouse focus of
    // a focusable source, so it is restored explicitly (`el` is `tabIndex = 0`
    // with its own keydown handlers). The same idiom guards the ellipse gesture
    // (canvas.ts, `wireEllipseDrag`), but only once the gesture truly starts.
    event.preventDefault();
    el.focus({ preventScroll: true });
    gesture = {
      id,
      dir: undefined,
      origin,
      fromMenu: opts?.fromMenu === true,
      ...(opts?.sourceField !== undefined ? { sourceField: opts.sourceField } : {}),
      ...(opts?.removeFromSource !== undefined ? { removeFromSource: opts.removeFromSource } : {}),
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      source: el,
      ghost: null,
      lastTarget: null,
    };
    window.addEventListener('mousemove', onCloudMouseMove);
    window.addEventListener('mouseup', onCloudMouseUp);
    window.addEventListener('blur', cancelCloudDrag);
    acquireDragContext();
  });
}

function onCloudMouseDown(event: MouseEvent): void {
  if (event.button !== 0 || gesture !== null) return;
  const target = event.target as HTMLElement | null;
  if (target === null) return;
  // Ellipse presses usually run their own gesture (canvas.ts wireEllipseDrag)
  // — it stops propagation, so this listener never sees them. Ctrl+Shift is
  // the zone reorder, and the ellipse handler lets exactly that press through.
  const cloud = target.closest<HTMLElement>('.cloud');
  const id = cloud?.dataset['id'];
  if (cloud === null || id === undefined) return;
  // Zone clouds of the parents/children zones keep their zone semantics
  // (move/reorder between zones); the focus cloud and the siblings zone have
  // no zone of origin and drag like list entries — e.g. to pin them onto the
  // pinned panel or to link them onto another thought (L18).
  const rawDir = cloud.dataset['dir'];
  const dir: OrderableDir | undefined =
    rawDir === 'parents' || rawDir === 'children' ? rawDir : undefined;
  // Suppress the native default for the whole gesture (mousedown → mouseup) —
  // a pointer drag is not HTML5 DnD, so Chromium would otherwise start a native
  // text selection (ошибка 036bdbe6, регрессия задачи d144ef71); the cloud keeps
  // its mouse focus (same idiom as the ellipse gesture). Only after the checks
  // above — an unrelated press inside the host stays untouched.
  event.preventDefault();
  cloud.focus({ preventScroll: true });
  gesture = {
    id,
    dir,
    origin: 'cloud',
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    source: cloud,
    ghost: null,
    lastTarget: null,
  };
  window.addEventListener('mousemove', onCloudMouseMove);
  window.addEventListener('mouseup', onCloudMouseUp);
  window.addEventListener('blur', cancelCloudDrag);
  acquireDragContext();
}

function onCloudMouseMove(event: MouseEvent): void {
  if (gesture === null || accessors === null) return;
  if (!gesture.active) {
    const dist = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
    if (dist < DRAG_THRESHOLD_PX) return;
    gesture.active = true;
    document.body.classList.add('cloud-dragging');
    suppressNextCanvasClick();
    gesture.ghost = makeGhost(gesture.source, event.clientX, event.clientY);
    gesture.source.classList.add('drag-source');
  }
  moveGhost(event.clientX, event.clientY);
  const dragged: DraggedCloud = { id: gesture.id, dir: gesture.dir, origin: gesture.origin };
  const target = computeTarget(event, dragged, accessors);
  // A no-op drop inside the dragged's own zone keeps the last target, so the
  // highlight survives pointer passes over the grid gaps between clouds.
  if (!(target.kind === 'none' && target.zoneDir === dragged.dir)) {
    gesture.lastTarget = target;
  }
  highlight(target);
}

function onCloudMouseUp(event: MouseEvent): void {
  const g = gesture;
  if (g === null) return;
  gesture = null;
  window.removeEventListener('mousemove', onCloudMouseMove);
  window.removeEventListener('mouseup', onCloudMouseUp);
  window.removeEventListener('blur', cancelCloudDrag);
  releaseDragContextOnEnd();
  if (!g.active) return; // a plain click — the cloud's own click handler runs
  document.body.classList.remove('cloud-dragging');
  g.source.classList.remove('drag-source');
  g.ghost?.remove();
  const dragged: DraggedCloud = { id: g.id, dir: g.dir, origin: g.origin };
  // The drop applies what the preview showed (the last mousemove target); the
  // fallback covers a drop without any mousemove. Recomputing from the mouseup
  // alone would silently change the drop when a modifier is released a tick
  // before the mouse button.
  const target = g.lastTarget ?? computeTarget(event, dragged, accessors!);
  clearHighlight();
  dropActions.onDragEnd?.();
  // A gesture started on a dropdown row leaves the menu behind — close it now
  // that the drag is over (the row's own click would have done it, but a drop
  // elsewhere produces no click).
  if (g.fromMenu === true) closeMenu();
  switch (target.kind) {
    case 'link-parent':
      void linkToThought(g.id, target.targetThoughtId!, 'parent');
      break;
    case 'link-child':
      void linkToThought(g.id, target.targetThoughtId!, 'child');
      break;
    case 'reparent':
      void reparentThought(g.id, target.targetThoughtId!);
      break;
    case 'move': {
      const dir = target.zoneDir as OrderableDir;
      void moveFocusDirection(g.id, dir);
      break;
    }
    case 'reorder': {
      const dir = target.zoneDir as OrderableDir;
      void reorderZone(g.id, dir, target.insertIndex ?? -1);
      break;
    }
    case 'add-to-selection':
      dropActions.addToSelection?.([g.id]);
      break;
    case 'open-history':
      dropActions.openEntry?.(g.id);
      break;
    case 'pin':
      dropActions.pinThought?.(g.id, target.insertIndex ?? -1);
      break;
    case 'chronicle-attach':
      dropActions.chronicleAttach?.(g.id, target.chronicleRowId!);
      break;
    case 'chronicle-new':
      dropActions.chronicleNewEntry?.(g.id);
      break;
    case 'chronicle-filter':
      dropActions.chronicleFilterAdd?.(g.id);
      break;
    case 'field-add': {
      // Add to the field under the cursor. A plain move out of a DIFFERENT
      // LINK-VALUE field then removes the thought from its source (Shift —
      // copy); a drop into a filter field (parent thoughts / filter panel) only
      // adds — the property value in the editor must not be lost (d144ef71).
      const fieldEl = target.fieldEl!;
      const field = resolveThoughtDropField(fieldEl);
      // Типизированный контракт (этап 3 задачи 31b228f0): облачко — payload
      // `thought`; поле без `acceptPayload` получает id через исторический
      // `accept`. Несовместимый вид приёмник отклоняет сам — в приёмник панели
      // бросок не проваливается.
      const accepted =
        field !== null && acceptThoughtDrop(field.handlers, { kind: 'thought', id: g.id });
      const plan = resolveFieldDrop({
        accepted,
        originIsField: g.origin === 'field-chip',
        sameField: g.sourceField !== undefined && g.sourceField === fieldEl,
        copy: event.shiftKey,
        targetMovable: field?.handlers.kind === 'link-value',
      });
      if (plan.removeFromSource) g.removeFromSource?.();
      break;
    }
    case 'link-dialog':
      void openLinkPropertyDropDialog({ draggedId: g.id, targetId: target.targetThoughtId! });
      break;
    default:
      // A Ctrl+Shift drop that ends in a no-op usually means the zone is not
      // sorted `manual` — say so instead of silently bouncing back. List
      // entries have no zone of origin, so the message never applies to them.
      if (
        g.dir !== undefined &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        store.state.zoneSorts[g.dir].sort !== 'manual'
      ) {
        notice(t('dragCloud.uporyadochivanieRabotaetSortirovkeZonyRuchnoyPravyy'));
      }
      break;
  }
}

/** Aborts an in-flight drag (e.g. the window lost focus mid-drag). */
function cancelCloudDrag(): void {
  abortDrag(true);
}

/**
 * Общая отмена жеста. `closeOriginMenu` — закрыть меню, с которого началось
 * перетаскивание строки дропдауна. Уход фокуса окна меню закрывает, а `Escape`
 * — нет: слои, открытые до перетаскивания, не должны закрываться тем же
 * нажатием, которым отменяется жест (элемент спеки 93644512, ошибка 43eb86a2).
 */
function abortDrag(closeOriginMenu: boolean): void {
  const g = gesture;
  if (g === null) return;
  gesture = null;
  window.removeEventListener('mousemove', onCloudMouseMove);
  window.removeEventListener('mouseup', onCloudMouseUp);
  window.removeEventListener('blur', cancelCloudDrag);
  releaseDragContextOnEnd();
  if (closeOriginMenu && g.fromMenu === true) closeMenu();
  if (g.active) {
    document.body.classList.remove('cloud-dragging');
    g.source.classList.remove('drag-source');
    g.ghost?.remove();
    clearHighlight();
    dropActions.onDragEnd?.();
  }
}

/** A clone of the source cloud, fixed to the viewport, following the cursor. */
function makeGhost(source: HTMLElement, x: number, y: number): HTMLElement {
  const ghost = source.cloneNode(true) as HTMLElement;
  ghost.classList.add('drag-ghost');
  const rect = source.getBoundingClientRect();
  ghost.style.position = 'fixed';
  // A fixed element without top/left sits at its static (in-flow) position —
  // appended to <body> that is the end of the whole workspace, i.e. below the
  // viewport — and the translate would count from there. Pin the origin to the
  // viewport corner instead, so the transform is cursor-anchored.
  ghost.style.top = '0';
  ghost.style.left = '0';
  ghost.style.width = `${rect.width}px`;
  ghost.style.pointerEvents = 'none';
  ghost.style.zIndex = '1000';
  ghost.style.transform = `translate(${x - rect.width / 2}px, ${y - rect.height / 2}px)`;
  // The cloud sizes come from CSS variables living on the canvas host; the
  // ghost sits on <body>, so copy the resolved values onto it.
  for (const v of ['--cloud-width', '--cloud-gap', '--cloud-font', '--cloud-zoom']) {
    const value = getComputedStyle(source).getPropertyValue(v);
    if (value !== '') ghost.style.setProperty(v, value);
  }
  document.body.append(ghost);
  return ghost;
}

function moveGhost(x: number, y: number): void {
  if (gesture === null || gesture.ghost === null) return;
  const rect = gesture.ghost.getBoundingClientRect();
  gesture.ghost.style.transform = `translate(${x - rect.width / 2}px, ${y - rect.height / 2}px)`;
}

/** Resolves what a drop at the cursor would do (pure DOM read, no side effects). */
function computeTarget(event: MouseEvent, dragged: DraggedCloud, acc: DragAccessors): DropTarget {
  const el = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
  if (el === null) return { kind: 'none' };

  // The pinned panel (L18): a drop pins the dragged thought at the position —
  // between the chips, at the start or at the end. Re-pinning a pinned thought
  // reorders it. Checked first: the pinned dropdown rows share the
  // `.menu-item[data-drag-id]` shape with the history dropdown.
  const pinTarget = dropActions.resolvePinTarget?.(el, event.clientX, event.clientY);
  if (pinTarget !== undefined && pinTarget !== null) {
    return {
      kind: 'pin',
      insertIndex: pinTarget.dropIndex,
      highlightEl: pinTarget.highlightEl,
      highlightCls: 'drop-target-add',
    };
  }

  // Link-property value fields (editor) and the «Родительские мысли» fields of
  // the filter panels register themselves as thought drop fields (задача
  // d144ef71). Checked before the cloud/zone branches so a drop onto a CHIP
  // inside such a field means "add to this field", not "link to this cloud".
  const fieldTarget = resolveThoughtDropField(el);
  if (fieldTarget !== null) {
    return {
      kind: 'field-add',
      fieldEl: fieldTarget.el,
      highlightEl: fieldTarget.el,
      highlightCls: 'drop-target-add',
    };
  }

  // The chronicle view (L20): drops inside its own DOM. A row attaches the
  // dragged thought to that row's comment; the table head/empty space starts a
  // new comment; the filter panel adds the thought to the «мысли» field.
  // The chronicle table is the unit facade `lib/ui/table.ts` in cell mode: its
  // cell wrapper carries the row key in `data-row-key` (TABLE_ROW_KEY_ATTR).
  const chronicleRow = el.closest<HTMLElement>(`[${TABLE_ROW_KEY_ATTR}]`);
  if (chronicleRow !== null) {
    const rowId = chronicleRow.dataset['rowKey'];
    if (rowId !== undefined) {
      return {
        kind: 'chronicle-attach',
        chronicleRowId: rowId,
        highlightEl: chronicleRow,
        highlightCls: 'drop-target-add',
      };
    }
  }
  const chronicleTable = el.closest<HTMLElement>('.chron-table-wrap');
  if (chronicleTable !== null) {
    return {
      kind: 'chronicle-new',
      highlightEl: chronicleTable,
      highlightCls: 'drop-target-add',
    };
  }
  const chronicleFilter = el.closest<HTMLElement>('.chron-filter');
  if (chronicleFilter !== null) {
    return {
      kind: 'chronicle-filter',
      highlightEl: chronicleFilter,
      highlightCls: 'drop-target-add',
    };
  }

  // Thought list panels are drop targets of their own: the selection panel
  // takes the dragged thought into the selection, the history bar opens it
  // (history dropdown rows are `.menu-item[data-drag-id]` and belong here too).
  // A drop back onto the panel the drag started from is a no-op.
  const selectionList = el.closest<HTMLElement>('.selection-list');
  if (selectionList !== null) {
    if (dragged.origin === 'selection') return { kind: 'none' };
    return { kind: 'add-to-selection', highlightEl: selectionList, highlightCls: 'drop-target-add' };
  }
  const historyBar = el.closest<HTMLElement>('.history-bar, .menu-item[data-drag-id]');
  if (historyBar !== null) {
    if (dragged.origin === 'history') return { kind: 'none' };
    return { kind: 'open-history', highlightEl: historyBar, highlightCls: 'drop-target-add' };
  }

  // A thought dragged OUT of a link-property field dropped on ANY cloud opens
  // the link-property chooser instead of the zone semantics below: the user
  // picks the property (and thus the edge direction) explicitly (d144ef71).
  // Chips inside a REGISTERED field are caught by the field check above; here we
  // cover the remaining thought representations — map/zones/lists (`.cloud`) and
  // chips outside link fields (`.prop-ref-cloud`, e.g. entity combos).
  if (dragged.origin === 'field-chip') {
    const dropCloud = el.closest<HTMLElement>('.cloud[data-id], .prop-ref-cloud[data-id]');
    if (dropCloud !== null && dropCloud.dataset['id'] !== dragged.id) {
      return {
        kind: 'link-dialog',
        targetThoughtId: dropCloud.dataset['id'],
        highlightEl: dropCloud,
        highlightCls: 'drop-target-link',
      };
    }
  }

  const cloud = el.closest<HTMLElement>('.cloud');
  if (cloud !== null && cloud.dataset['id'] !== undefined && cloud.dataset['id'] !== dragged.id) {
    const targetThoughtId = cloud.dataset['id'];
    // Ctrl+Shift: manual reorder — insert right before the hovered cloud.
    // Only inside the dragged thought's own zone, and only while it is sorted
    // `manual`; a list entry has no zone, so reorder is unavailable to it.
    if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
      if (dragged.dir === undefined) return { kind: 'none' };
      return reorderTarget(
        targetThoughtId,
        cloud.closest<HTMLElement>('.zone')?.dataset['dir'],
        dragged,
        acc,
        cloud,
      );
    }
    // Ctrl: move the dragged thought into subordination of the target — any
    // part of the cloud works, the top ellipse included.
    if (event.ctrlKey || event.metaKey) {
      return {
        kind: 'reparent',
        targetThoughtId,
        highlightEl: cloud,
        highlightCls: 'drop-target-link',
      };
    }
    const topEllipse = cloud.querySelector<HTMLElement>('.ellipse-top');
    const overEllipse = el.closest<HTMLElement>('.ellipse');
    if (topEllipse !== null && overEllipse === topEllipse) {
      return {
        kind: 'link-parent',
        targetThoughtId,
        highlightEl: topEllipse,
        highlightCls: 'drop-target-link',
      };
    }
    return { kind: 'link-child', targetThoughtId, highlightEl: cloud, highlightCls: 'drop-target-link' };
  }

  const zone = el.closest<HTMLElement>('.zone');
  if (zone !== null) {
    const zdir = zone.dataset['dir'];
    if (zdir === 'siblings') return { kind: 'none' };
    // A thought dragged from a link-property field has no zone of origin: the
    // move/reorder semantics below would flip a link to the focused thought,
    // which reads as an accidental edit — the field drag only targets fields,
    // panels and clouds (d144ef71).
    if (dragged.origin === 'field-chip') return { kind: 'none' };
    if (zdir === 'parents' || zdir === 'children') {
      // A plain (or Ctrl) drag never reorders: a drop inside the dragged's own
      // zone is a no-op; a drop on the other zone flips the link direction.
      // A list entry has no zone of its own — the drop links it to the focused
      // thought in the zone's direction (never to itself).
      if (zdir === dragged.dir) return { kind: 'none', zoneDir: zdir };
      if (dragged.id === store.state.focus?.focused.id) return { kind: 'none' };
      return { kind: 'move', zoneDir: zdir, highlightEl: zone, highlightCls: 'drop-target-move' };
    }
  }
  return { kind: 'none' };
}

/** Ctrl+Shift-drop on a thought: insert the dragged thought right before it
 *  (only inside the dragged's own zone and while it is sorted `manual`). */
function reorderTarget(
  targetThoughtId: string,
  zoneDir: string | undefined,
  dragged: DraggedCloud,
  acc: DragAccessors,
  highlightEl: HTMLElement,
): DropTarget {
  const dir = dragged.dir;
  if (dir === undefined) return { kind: 'none' }; // list entries have no zone
  if (zoneDir !== dir) return { kind: 'none' };
  if (store.state.zoneSorts[dir].sort !== 'manual') return { kind: 'none' };
  return {
    kind: 'reorder',
    zoneDir: dir,
    insertIndex: reorderBeforeIndex(dir, dragged.id, targetThoughtId, acc),
    highlightEl,
    highlightCls: 'drop-target-move',
  };
}

/** Ctrl+Shift-drop on a cloud: insert the dragged thought right before it. */
function reorderBeforeIndex(
  dir: OrderableDir,
  draggedId: string,
  targetId: string,
  acc: DragAccessors,
): number {
  const order = acc.getZoneOrder(dir).filter((x) => x !== draggedId);
  const idx = order.indexOf(targetId);
  return idx >= 0 ? idx : order.length;
}

/** Applies the highlight for the next target, clearing any previous one. */
function highlight(target: DropTarget): void {
  const el = target.highlightEl ?? null;
  if (el === highlighted) return;
  clearHighlight();
  if (el !== null && target.highlightCls !== undefined) {
    el.classList.add(target.highlightCls);
    highlighted = el;
  }
}

function clearHighlight(): void {
  if (highlighted !== null) {
    // `drop-target-add` included: panel targets (selection/history/pinned bar)
    // must release their frame when the drag ends or moves elsewhere — a
    // stuck frame reads as a permanent highlight (L18 fix).
    highlighted.classList.remove('drop-target-link', 'drop-target-move', 'drop-target-add');
    highlighted = null;
  }
}

// ---------------------------------------------------------------------------
// Drop actions
// ---------------------------------------------------------------------------

/** All link entities returned in a grouped view (flattened, deduped by id). */
export function flattenLinks(grouped: ThoughtLinksGrouped): Link[] {
  const out: Link[] = [];
  const seen = new Set<string>();
  const push = (link: Link): void => {
    if (!seen.has(link.id)) {
      seen.add(link.id);
      out.push(link);
    }
  };
  for (const group of grouped.by_type) for (const item of group.items) push(item.link);
  for (const item of grouped.untyped_parents) push(item.link);
  for (const item of grouped.untyped_children) push(item.link);
  return out;
}

/** Finds a directed link source→target in a grouped view. */
export function findDirectedLink(
  grouped: ThoughtLinksGrouped,
  sourceId: string,
  targetId: string,
): Link | undefined {
  return flattenLinks(grouped).find((l) => l.source_id === sourceId && l.target_id === targetId);
}

/**
 * Creates a link from the dragged thought onto `targetId` (mode `parent` → dragged
 * is the source; `child` → targetId is the source). Reuses an existing link; if a
 * reverse link exists it is removed and its type carried over (08-ui-spec §2.3.1).
 *
 * 0.8.1 (6dcd6db7): `POST/DELETE /links` are removed — the flip is composed
 * of batch operations on the destination: `unlink_children` drops the reverse
 * edge dest→source, `link_parents` creates source→dest with the carried type.
 */
async function linkToThought(draggedId: string, targetId: string, mode: LinkMode): Promise<void> {
  const networkId = requireNetworkId();
  const sourceId = mode === 'parent' ? draggedId : targetId;
  const destId = mode === 'parent' ? targetId : draggedId;
  try {
    const grouped = await etn.links.listByThought(networkId, destId);
    const reverse = findDirectedLink(grouped, destId, sourceId);
    if (reverse === undefined && findDirectedLink(grouped, sourceId, destId) !== undefined) {
      return; // already linked in the drop direction
    }
    const typeId = reverse?.type_id ?? null;
    if (reverse !== undefined) {
      throwOnFailures(await unlinkChildren(networkId, destId, [sourceId]));
    }
    throwOnFailures(await ensureLink(networkId, sourceId, destId, typeId));
    requestZoneAnimation();
    scheduleRefresh();
  } catch (err) {
    noticeErr(t('dragCloud.createLink'), err);
  }
}

/**
 * Moves the dragged thought between parents/children by flipping every link it
 * has with the focused thought, preserving each link's type (08-ui-spec §2.3.1).
 * A thought dragged from a list panel may have no link with the focus at all —
 * the drop then creates one in the zone's direction.
 *
 * 0.8.1 (6dcd6db7): both directions to the focus are cleared with batch
 * `unlink_parents`/`unlink_children`, then one link per carried type is
 * created in the new direction via `link_parents`/`link_children`.
 */
async function moveFocusDirection(draggedId: string, toDir: OrderableDir): Promise<void> {
  const networkId = requireNetworkId();
  const focus = store.state.focus;
  if (focus === null) return;
  const focusId = focus.focused.id;
  if (draggedId === focusId) return;
  const both: Array<{ linkId: string; typeId: string | null }> = [
    ...focus.parents.filter((n) => n.id === draggedId),
    ...focus.children.filter((n) => n.id === draggedId),
  ].map((n) => ({ linkId: n.link_id, typeId: n.link_type_id }));
  // New direction: parents → dragged is the source (dragged→focus); children → focus is.
  const [sourceId, targetId] =
    toDir === 'parents' ? [draggedId, focusId] : [focusId, draggedId];
  // No link with the focus yet → a single untyped link in the drop direction;
  // otherwise every existing type is carried over into the new direction.
  const types = both.length === 0 ? [null] : [...new Set(both.map((b) => b.typeId))];
  try {
    throwOnFailures(await unlinkParents(networkId, draggedId, [focusId]));
    throwOnFailures(await unlinkChildren(networkId, draggedId, [focusId]));
    for (const typeId of types) {
      throwOnFailures(await ensureLink(networkId, sourceId, targetId, typeId));
    }
  } catch (err) {
    noticeErr(t('dragCloud.peremestitThought'), err);
  }
  requestZoneAnimation();
  scheduleRefresh();
}

/**
 * Moves the dragged thought into subordination of `targetId` (Ctrl-drag): every
 * existing parent link of the dragged thought is removed and replaced by a
 * single target→dragged link. The reverse link (dragged→target), if any, is
 * removed first and its type carried over, mirroring {@link linkToThought}.
 *
 * 0.8.1 (6dcd6db7): reverse removal — batch `unlink_children`; the rest is one
 * `set_only_parents` call (drops foreign parents, creates the missing link).
 */
async function reparentThought(draggedId: string, targetId: string): Promise<void> {
  const networkId = requireNetworkId();
  try {
    const grouped = await etn.links.listByThought(networkId, draggedId);
    const links = flattenLinks(grouped);
    const reverse = links.find((l) => l.source_id === draggedId && l.target_id === targetId);
    const typeId = reverse?.type_id ?? null;
    if (reverse !== undefined) {
      throwOnFailures(await unlinkChildren(networkId, draggedId, [targetId]));
    }
    throwOnFailures(await setOnlyParents(networkId, draggedId, [targetId], typeId));
    requestZoneAnimation();
    scheduleRefresh();
  } catch (err) {
    noticeErr(t('dragCloud.peremestitPodchinenie'), err);
  }
}

/**
 * Reorders the dragged thought inside its zone — only when the zone is
 * `manual`. The next render shifts the following clouds down one slot and
 * FLIP-animates them to their new positions. Also the backend of the keyboard
 * reorder Alt+Left/Right (kbd-nav.ts, §2.9): `insertIndex` is the slot in the
 * zone order without the dragged thought.
 */
export async function reorderZone(draggedId: string, dir: OrderableDir, insertIndex: number): Promise<void> {
  if (store.state.zoneSorts[dir].sort !== 'manual') return; // bounce back, no change
  const networkId = requireNetworkId();
  const focus = store.state.focus;
  if (focus === null) return;
  // Build a "clean" order from the actual zone members: drop ids that no
  // longer appear in the neighbours list (e.g. after a `link.deleted` that
  // hasn't been reordered yet), then insert the dragged thought at the
  // requested slot. The server's `setFocusOrder` is a full replace
  // (03-server-api.md §6.8) — any orphan rows left over from previous
  // reorders get wiped, and the surviving positions become a contiguous
  // 0..N-1 (02-data-model.md §3.10.4).
  const neighbourIds = new Set(
    (dir === 'parents' ? focus.parents : focus.children).map((n) => n.id),
  );
  const baseOrder = store.state.zoneOrder[dir].filter((id) => neighbourIds.has(id));
  const order = baseOrder.filter((x) => x !== draggedId);
  const at = Math.max(0, Math.min(order.length, insertIndex));
  order.splice(at, 0, draggedId);
  try {
    // Запись идёт через точку согласования `lib/layer-resync.ts`: порядок зоны
    // не должен гоняться с отложенной инициализацией ручного порядка
    // (ошибка 9f2bbf95).
    await setZoneOrderExplicit(networkId, focus.focused.id, dir, order);
    // Применённый порядок фиксируем локально сразу: следующее нажатие
    // удержанной Alt+←/→ (`reorderCursor`, очередь шагов) обязано увидеть его,
    // не дожидаясь дебаунс-перечитывания окрестности (200 мс) — иначе шаг
    // автоповтора теряется (круг 2 задачи 921ddb1c).
    store.update({ zoneOrder: { ...store.state.zoneOrder, [dir]: order } });
    requestZoneAnimation();
    scheduleRefresh();
  } catch (err) {
    // Запись не удалась — локальный порядок остался на последней успешной
    // записи; перечитываем окрестность, чтобы сойтись с сервером (921ddb1c).
    scheduleRefresh();
    noticeErr(t('contextMenu.editOrder'), err);
  }
}

/** Surfaces a failure as a transient notice. */
function noticeErr(prefix: string, err: unknown): void {
  notice(`${prefix}: ${errText(err)}`, 'error');
}
