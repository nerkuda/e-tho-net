/**
 * Keyboard navigation over the «Структуры мыслей» results tree (L15,
 * 08-ui-spec.md §15.10).
 *
 * The tree behaves like a folder tree in Explorer (every node may have
 * several parents), so the cursor walks the rows **sequentially** — the flat
 * visual order of the rendered tree — instead of spatially:
 *
 * - `ArrowUp`/`ArrowDown` (and `Tab`/`Shift+Tab`) move to the previous/next
 *   visible row, following the tree order exactly like Explorer;
 * - `ArrowRight` expands the children of the cursor row (when it has any and
 *   they are collapsed); otherwise it steps to the next row;
 * - `ArrowLeft` collapses the children, else the parents, of the cursor row;
 *   otherwise it steps to the previous row;
 * - `Ctrl+ArrowUp`/`Ctrl+ArrowDown` toggle the parents/children expansion of
 *   the cursor row (same as clicking its top/bottom ellipse);
 * - `Home`/`End` jump to the first/last visible row;
 * - `Enter` opens the cursor thought in the editor (same as a click);
 * - `Escape` drops the cursor frame.
 *
 * There is no manual order and no separate "focus" thought in this view, so
 * `Alt+Left/Right` and `Ctrl+Enter` (canvas-only) are not wired here.
 */

import { currentThoughtId } from '../../history.js';
import { caretFocusAllowed } from '../../lib/caret-focus.js';
import { binding, defineKeyContext, pushKeyContext } from '../../lib/keymap.js';
import { openCloudContextMenu } from '../../lib/thought-cloud.js';
import { shouldDrawCurrentFrame } from '../../lib/ui/nav-core.js';
import { onPanelEnter, onPanelLevelChange } from '../../lib/ui/panel-nav.js';
import { store } from '../../state.js';

/** Frame class applied to the cloud under the keyboard cursor (shared with the canvas). */
const CURSOR_CLS = 'kbd-cursor';

let hostEl: HTMLElement | null = null;
/** Счётчик установок навигации: уникальный id контекста (переустановка хоста). */
let structuresKbdNavSeq = 0;
/**
 * KEY rendered row under the keyboard cursor (unique per row: path key
 * `root/child`, `root^parent`); null — no cursor (starts on the first arrow
 * press). Именно KEY, а не id мысли: одна и та же мысль может быть видна
 * НЕСКОЛЬКИМИ строками (корень отбора одной ветви и раскрытый родитель/потомок
 * другой), и поиск строки по id направлял курсор на первое вхождение — ход
 * «застревал» на строках отбора и не заходил в раскрытый блок (задача e80da89f п.3).
 */
let cursorKey: string | null = null;
/**
 * Признак АКТИВНОЙ каретки дерева (ошибка 6267e254, круг доработки 1):
 * ставится только явной активацией — стрелкой/Tab/Home/End (`setCursor`),
 * кликом по строке, входом в дерево через F6+Enter; снимается панельным
 * уровнем и сбросом каретки. Наличие класса `.kbd-cursor` в DOM признаком не
 * является: продукт не снимает пунктир при уходе фокуса в поле отбора, поэтому
 * устаревшая рамка адресатом команд мысли быть не должна. Текущий элемент окна
 * (поле, иной элемент вне дерева) проверяется при чтении адресата
 * (`caretFocusAllowed`).
 */
let caretActive = false;
/** Подписка на панельный уровень ставится один раз (host переустанавливается). */
let levelWatch: (() => void) | null = null;
/** Подписка на вход в панель дерева: F6+Enter возвращает каретку в дерево. */
let enterWatch: (() => void) | null = null;

/** Текущий элемент окна (документ может отсутствовать в тестах без DOM). */
function activeElementLike(): Element | null {
  const doc = (globalThis as { document?: Document }).document ?? null;
  return doc?.activeElement ?? null;
}

/** Callbacks into the host module (structures.ts). */
export interface StructuresKbdNavCallbacks {
  openThought(id: string): void;
  toggleExpand(key: string, thoughtId: string, rootId: string, dir: 'parents' | 'children'): void;
}

let callbacks: StructuresKbdNavCallbacks | null = null;

/** One navigable tree row. */
interface NavRow {
  rowEl: HTMLElement;
  cloud: HTMLElement;
  id: string;
  key: string;
  rootId: string;
}

/** Клавиатурная команда дерева; `true` — событие обработано (см. диспетчер). */
function handleHostKey(event: KeyboardEvent): boolean {
  if (store.state.activeView !== 'structures') return false;
  // Shift+F10/клавиша ContextMenu — контекст-меню текущего узла дерева
  // (требование 07ab244c, сценарий b628914f): меню открывает общий путь
  // облачка — состав пунктов тот же, что у правого клика по узлу.
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true)) {
    const row = cursorKey === null ? null : navRowOf(cursorKey);
    return row === null ? false : openCloudContextMenu(row.cloud);
  }
  if (event.key === 'Tab') {
    step(event.shiftKey ? -1 : 1);
    return true;
  }
  if (event.ctrlKey || event.metaKey) {
    if (event.key === 'ArrowUp') {
      toggleCursorExpansion('parents');
      return true;
    }
    if (event.key === 'ArrowDown') {
      toggleCursorExpansion('children');
      return true;
    }
    return false; // other Ctrl-combos keep their global handlers
  }
  switch (event.key) {
    case 'ArrowUp':
      step(-1);
      return true;
    case 'ArrowDown':
      step(1);
      return true;
    case 'ArrowRight':
      stepRight();
      return true;
    case 'ArrowLeft':
      stepLeft();
      return true;
    case 'Home':
      jumpToEdge(true);
      return true;
    case 'End':
      jumpToEdge(false);
      return true;
    case 'Enter': {
      // Enter открывает мысль строки под курсором; если фокус стоит на клике
      // внутри строки (её фокусируемом потомке) — мысль ИМЕННО этой строки
      // (прежний element-слушатель облачка, задача fd3d84f4).
      let row = cursorKey === null ? null : navRowOf(cursorKey);
      const target = event.target;
      if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
        const key = target.closest<HTMLElement>('.st-row')?.dataset['key'];
        if (key !== undefined) row = navRowOf(key) ?? row;
      }
      if (row !== null) callbacks?.openThought(row.id);
      return true;
    }
    case 'Escape':
      setCursor(null);
      return true;
    default:
      return false;
  }
}

/** Wires the keyboard navigation onto the results host. */
export function initStructuresKbdNav(host: HTMLElement, cb: StructuresKbdNavCallbacks): void {
  hostEl = host;
  callbacks = cb;
  host.tabIndex = 0;

  // Панельный уровень (требование 7cf92fd8): каретка дерева — текущий элемент
  // только на элементном уровне. Пунктир при этом визуально не снимается
  // (прежнее поведение экрана не меняется) — снимается только адресат
  // (ошибка 6267e254, круг доработки 1).
  levelWatch?.();
  levelWatch = onPanelLevelChange((active) => {
    if (active) caretActive = false;
  });
  // Вход в панель клавиатурой (F6+Enter, прыжок): фокус встал в дерево —
  // каретка снова текущий элемент. Другие панели фокус в дерево не ставят.
  enterWatch?.();
  enterWatch = onPanelEnter(() => {
    const active = activeElementLike();
    if (cursorKey !== null && active !== null && hostEl !== null && hostEl.contains(active)) {
      caretActive = true;
    }
  });

  host.addEventListener('click', (event) => {
    const rowEl = (event.target as HTMLElement).closest<HTMLElement>('.st-row');
    const key = rowEl?.dataset['key'];
    if (key !== undefined) setCursor(key);
  });

  // Клавиатура дерева — через общеклиентский диспетчер: пока фокус внутри хоста,
  // его контекст на вершине стека (ADR b420b08c, задача fd3d84f4).
  const contextId = `structures-kbd-nav-${(structuresKbdNavSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('structures.tab', handleHostKey),
      binding('structures.tab.prev', handleHostKey),
      binding('structures.parents', handleHostKey),
      binding('structures.parents.meta', handleHostKey),
      binding('structures.children', handleHostKey),
      binding('structures.children.meta', handleHostKey),
      binding('structures.up', handleHostKey),
      binding('structures.down', handleHostKey),
      binding('structures.right', handleHostKey),
      binding('structures.left', handleHostKey),
      binding('structures.home', handleHostKey),
      binding('structures.end', handleHostKey),
      // Прежний обработчик открывал мысль на любом Enter без Ctrl/Meta (в т.ч.
      // Shift/Alt); с Ctrl/Meta Enter уходил глобальным обработчикам. Набор
      // модификаторов выражен привязками, различение — в handleHostKey
      // (`lib/keymap-chords.ts`).
      binding('structures.open', handleHostKey),
      binding('structures.escape', handleHostKey),
      binding('structures.menu', handleHostKey),
    ],
  });
  let releaseContext: (() => void) | null = null;
  const onFocusIn = (): void => {
    releaseContext ??= pushKeyContext(contextId);
  };
  const onFocusOut = (): void => {
    releaseContext?.();
    releaseContext = null;
  };
  host.addEventListener('focusin', onFocusIn as EventListener);
  host.addEventListener('focusout', onFocusOut as EventListener);
}

/** Drops the cursor (new query, network switch — the old cloud may be gone). */
export function resetStructuresCursor(): void {
  setCursor(null);
}

/**
 * Поставить каретку дерева на мысль — правый клик по её облачку делает её
 * текущей (ошибка 2029119a, требование `3cc99fb8`): адресат пункта меню и его
 * сочетания — одна мысль. Ставится первая видимая строка этой мысли (одна мысль
 * может быть видна несколькими строками); `false` — строки нет в дереве.
 */
export function setStructuresCaretThought(id: string): boolean {
  const row = navRows().find((candidate) => candidate.id === id);
  if (row === undefined) return false;
  setCursor(row.key);
  return true;
}

/**
 * Мысль под каретой дерева — адресат команд мысли на «Структурах» (ошибка
 * 6267e254, решение заказчика 2026-12-05, круг доработки 1). Адресатом
 * считается только АКТИВНАЯ каретка: признак `caretActive` (ставит явная
 * активация), вид — «Структуры», текущий элемент окна — дерево/диалог. Ключ
 * `cursorKey` устаревает после смены отбора/перерисовки, а снятая или
 * оставшаяся после ухода фокуса рамка (продукт её не снимает) адресатом не
 * является — текущей тогда остаётся мысль, открытая в редакторе.
 */
export function getStructuresCaretThought(): string | null {
  if (hostEl === null || store.state.activeView !== 'structures') return null;
  if (!caretActive || !caretFocusAllowed(hostEl)) return null;
  const cloud = hostEl.querySelector<HTMLElement>(`.st-cloud.${CURSOR_CLS}`);
  return cloud?.dataset['id'] ?? null;
}

/** Re-applies the cursor frame after a full tree rebuild (renderTree() clears the DOM).
 *  Двухрамочная семантика (ADR e6d48e09): если текущая мысль совпадает с
 *  открытой в редакторе (гало, `currentThoughtId()`), пунктир НЕ рисуется —
 *  остаётся только сплошная рамка. */
export function syncStructuresCursor(): void {
  if (hostEl === null) return;
  for (const el of hostEl.querySelectorAll<HTMLElement>(`.${CURSOR_CLS}`)) {
    el.classList.remove(CURSOR_CLS);
  }
  if (cursorKey === null) return;
  const row = navRowOf(cursorKey);
  if (row === null) return;
  if (!shouldDrawCurrentFrame(row.id, currentThoughtId())) return;
  row.cloud.classList.add(CURSOR_CLS);
}

/** All rows in the flat visual (DOM) order — the sequential walk order. */
function navRows(): NavRow[] {
  if (hostEl === null) return [];
  const out: NavRow[] = [];
  for (const rowEl of hostEl.querySelectorAll<HTMLElement>('.st-row')) {
    const cloud = rowEl.querySelector<HTMLElement>('.st-cloud.cloud');
    const id = cloud?.dataset['id'];
    const key = rowEl.dataset['key'];
    const rootId = rowEl.dataset['root'];
    if (cloud === null || id === undefined || key === undefined || rootId === undefined) continue;
    out.push({ rowEl, cloud, id, key, rootId });
  }
  return out;
}

/** Rendered row by its unique path key (null — row gone / never rendered). */
function navRowOf(key: string): NavRow | null {
  return navRows().find((r) => r.key === key) ?? null;
}

function setCursor(key: string | null): void {
  cursorKey = key;
  // Явная активация каретки (шаг по строкам, Home/End, клик по строке) ставит
  // признак; сброс каретки его снимает. Перерисовка дерева зовёт
  // `syncStructuresCursor` — рамка сама по себе признак не включает
  // (ошибка 6267e254, круг доработки 1).
  caretActive = key !== null;
  syncStructuresCursor();
}

/** Up/Down (and Tab/Shift+Tab): one row back/forward in the flat tree order.
 *  The first press with no cursor lands on the first row. */
function step(delta: -1 | 1): void {
  const rows = navRows();
  if (rows.length === 0) return;
  if (cursorKey === null) {
    const first = rows[0];
    if (first === undefined) return;
    setCursor(first.key);
    first.cloud.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return;
  }
  const index = rows.findIndex((r) => r.key === cursorKey);
  if (index === -1) {
    setCursor(null);
    return;
  }
  const target = rows[index + delta];
  if (target === undefined) return;
  setCursor(target.key);
  target.cloud.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Explorer ArrowRight: expand children when possible, else step forward. */
function stepRight(): void {
  const rows = navRows();
  if (rows.length === 0) return;
  if (cursorKey === null) {
    const first = rows[0];
    if (first !== undefined) {
      setCursor(first.key);
      first.cloud.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return;
  }
  const current = navRowOf(cursorKey);
  if (current !== null && canExpand(current, 'children')) {
    callbacks?.toggleExpand(current.key, current.id, current.rootId, 'children');
    return;
  }
  step(1);
}

/** Explorer ArrowLeft: collapse children, then parents; else step backward. */
function stepLeft(): void {
  const current = cursorKey === null ? null : navRowOf(cursorKey);
  if (current !== null && isExpanded(current, 'children')) {
    callbacks?.toggleExpand(current.key, current.id, current.rootId, 'children');
    return;
  }
  if (current !== null && isExpanded(current, 'parents')) {
    callbacks?.toggleExpand(current.key, current.id, current.rootId, 'parents');
    return;
  }
  step(-1);
}

/** Home/End: first/last row of the flat tree order. */
function jumpToEdge(toStart: boolean): void {
  if (!toStart) {
    jumpStructuresToLastRow();
    return;
  }
  const rows = navRows();
  const target = rows[0];
  if (target === undefined) return;
  setCursor(target.key);
  target.cloud.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * Перейти к последней строке дерева (кнопка «Вниз», задача 62ad518e):
 * последний `.st-row` в DOM-порядке (`navRows().at(-1)`), включая раскрытые
 * ветви; `.st-more` не нажимается и данные не догружаются. Курсор ставится
 * на ключ строки (`data-key`, не id мысли), прокрутка подводит облачко в
 * видимую область. `false` — строк нет (кнопка недоступна). Мысль не
 * открывается — это забота Enter/клика, а не перехода.
 */
export function jumpStructuresToLastRow(): boolean {
  const target = navRows().at(-1);
  if (target === undefined) return false;
  setCursor(target.key);
  target.cloud.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

/** Ctrl+Up/Down: toggle the cursor thought's parents/children expansion. */
function toggleCursorExpansion(dir: 'parents' | 'children'): void {
  if (cursorKey === null || callbacks === null) return;
  const current = navRowOf(cursorKey);
  if (current === null) return;
  callbacks.toggleExpand(current.key, current.id, current.rootId, dir);
}

/** True when the direction's ellipse is filled (neighbors exist) — `filled`. */
function canExpand(row: NavRow, dir: 'parents' | 'children'): boolean {
  const ellipse =
    dir === 'children'
      ? row.cloud.querySelector<HTMLElement>('.ellipse-bottom')
      : row.cloud.querySelector<HTMLElement>('.ellipse-top');
  return ellipse?.classList.contains('filled') === true && !isExpanded(row, dir);
}

/** True when the direction is currently expanded (`.st-expanded` on the ellipse). */
function isExpanded(row: NavRow, dir: 'parents' | 'children'): boolean {
  const ellipse =
    dir === 'children'
      ? row.cloud.querySelector<HTMLElement>('.ellipse-bottom')
      : row.cloud.querySelector<HTMLElement>('.ellipse-top');
  return ellipse?.classList.contains('st-expanded') === true;
}
