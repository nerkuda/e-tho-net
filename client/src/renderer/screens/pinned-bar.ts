/**
 * Pinned-thoughts panel in the top toolbar (L18, 08-ui-spec.md §16).
 *
 * `[ 📌 облачко₁ … облачкоₙ  ▾ N ]` — visible in both workspace views, right
 * after the view switcher. The pinned list itself lives on the server
 * (L3, per-user × network); this module renders it and owns the panel
 * interactions:
 *
 * - chips: icon + ≤64-char title, thought/type colours, dimmed when inactive;
 *   inactive pins are hidden while `show_inactive` is off, marked-for-deletion
 *   pins while `show_trash` is off (задача 77923b49) — like the history;
 * - overflow: chips that don't fit on the row move into a dropdown («▾ N»)
 *   like the history dropdown; rows drag onto the canvas as well;
 * - click: the map view focuses the thought (the editor follows), the
 *   structures view opens it in the editor and highlights it in the tree;
 * - right-click: the same thought context menu as on the canvas;
 * - drag-n-drop: chips drag onto the canvas/selection/history by the standard
 *   rules (the pin survives); dropping a thought onto the panel pins it at the
 *   drop position — re-pinning a pinned thought reorders it.
 *
 * The re-render signature covers EVERY input of the read and of the paint —
 * the pin order, both visibility settings and the connection status. It is
 * stored BEFORE the metadata read and reset if that read fails, so the
 * signature counts as «отработанная» only after a successful read: a
 * `thoughts.resolve` that failed during an outage is retried on the next store
 * tick (first of all the `connected` transition), and chips never stay raw ids
 * until the client restarts (ошибка 76282fbc — тот же класс, что полоса
 * истории). The pinned list itself is per user × network (no tab), so the
 * active tab is NOT an input of this read and is deliberately absent from the
 * signature.
 */

import type { ThoughtRef } from '@etn/shared';

// Мини-облачка закреплённых и строки их дропдауна собирает общая фабрика:
// значок, цвета, начертание, бледность и метка корзины — из одного
// представления мысли (стандарт «представление мысли — только через фабрику»).
import { createThoughtCloud, doubleClickFocusOnMap } from '../lib/thought-cloud.js';
import {
  showOutOfCanvasThoughtMenu,
  type ThoughtMenuOptions,
} from '../canvas/context-menu.js';
import { registerDropActions, wireExternalDragSource } from '../canvas/drag-cloud.js';
import { button, clear, div, span } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { markThoughtCommentPreview } from '../lib/hover-preview.js';
import { svgIcon } from '../lib/ui/icon.js';
import { showMenuAt, type MenuItem } from '../lib/menu.js';
import {
  commitEntity,
  getEntity,
  getQueryState,
  queryKeys,
  subscribeQuery,
} from '../lib/live/index.js';
import { pinAt } from '../pinned/pins.js';
import { getRtStatus, store } from '../state.js';
import { openStructuresThought } from './structures/structures.js';
import { openChronicleThought } from './chronicle/chronicle.js';
import { t } from '../lib/i18n.js';

let host: HTMLElement | null = null;
/** Signature of the inputs the panel depends on — avoids redundant re-renders. */
let lastSignature = '';
/**
 * Sequence of the latest render. A render awaits the metadata read; an older
 * one must not paint over a newer one (a pin list / network / status change
 * while the resolve is in flight is a real race).
 */
let renderSeq = 0;
/** Drop-position indicator shown while a drag hovers the panel. */
let insertMarker: HTMLElement | null = null;

/**
 * Порядок закреплённых — срез слоя `pins` (G5 техпроекта 269016e2). Список
 * ведёт сервер; роутер кладёт его на `pinned-thoughts.updated`, свои мутации —
 * `setPins` (`setQueryData`), при открытии сети — `app.ts`. Метаданные чипа
 * (заголовок/оформление/актуальность) читаются из нормализованного кэша слоя
 * (`entity:@thought:@id`) — отдельного кэша ссылок у панели больше нет.
 *
 * G6: срез САМ читает сервер (перезапрос по инвалидации `pins`), а не берёт
 * значение из легаси-зеркала `store.state.pins` — у панели один источник.
 */
function pinsFetcher(): Promise<string[]> {
  const networkId = store.state.networkId;
  if (networkId === null) return Promise.resolve([]);
  return etn.pins.list(networkId).then((rows) => rows.map((r) => r.thought_id));
}


/** Mounts the panel into the toolbar host (called from the workspace builder).
 *  Returns a teardown handle that releases the store subscription and the
 *  ResizeObserver (ошибка 37b713de). */
export function mountPinnedBar(pinnedHost: HTMLElement): () => void {
  host = pinnedHost;
  registerDropActions({
    pinThought: (id, dropIndex) => void pinAt(id, dropIndex),
    resolvePinTarget,
    onDragEnd: hideInsertMarker,
  });
  // Общий store-тик: настройки видимости (`showInactive`/`showTrash`) входят в
  // подпись рендера панели.
  const unsubscribe = store.subscribe(() => {
    if (host?.isConnected === true) void render();
  });
  // Слой: срез `pins` (порядок) и метаданные чипов. Подписка на запрос
  // перерисовывает панель и на смену данных, и на инвалидацию ключа (роутер на
  // `thought.updated/deleted`, `pinned-thoughts.updated`; своя мутация кладёт
  // список в кэш через `setPins`). Заголовок/оформление чипа — из
  // нормализованного кэша.
  const unsubscribeInvalidation = subscribeQuery<string[]>(
    queryKeys.pins(),
    pinsFetcher,
    () => {
      lastSignature = '';
      if (host?.isConnected === true) void render();
    },
  );
  // The toolbar width changes with the window — re-fit the chip row.
  const resizeObserver = new ResizeObserver(() => {
    lastSignature = '';
    if (host?.isConnected === true) void render();
  });
  resizeObserver.observe(pinnedHost);
  void render();

  return () => {
    unsubscribe();
    unsubscribeInvalidation();
    resizeObserver.disconnect();
    host = null;
    lastSignature = '';
  };
}

/** Текущий порядок закреплённых — единственный источник, срез слоя `pins`. */
function currentPins(): string[] {
  return getQueryState<string[]>(queryKeys.pins()).data ?? [];
}

/**
 * Opens a pinned thought the way the active view implies (08-ui-spec.md §16).
 * На экране «Карта мыслей» и одиночный, и двойной клик переводят мысль в фокус
 * — исключение из общего правила (задача 8cbdb6fc). Одиночному нужен тот же
 * жест фабрики облачка `doubleClickFocusOnMap` («открыть + фокус + карта»); на
 * самой карте активация вида внутри него — no-op. На остальных экранах правило
 * прежнее (элемент 1bd47ca3 v3, задача ef085714): одиночный клик — экранный
 * вход открытия («Структуры»/«Дневник») или только редактор, без смены фокуса;
 * фокус и активацию «Карты мыслей» даёт двойной клик — жест той же фабрики.
 */
function openPinnedEntry(id: string): void {
  if (store.state.activeView === 'map') {
    // Карта: одиночный клик повторяет двойной. Набор действий не дублируем —
    // «открыть + фокус + карта» живёт в одном месте, в фабрике облачка.
    doubleClickFocusOnMap(id);
    return;
  }
  if (store.state.activeView === 'structures') {
    void openStructuresThought(id);
  } else if (store.state.activeView === 'chronicle') {
    void openChronicleThought(id);
  } else {
    // Ленивый импорт: статический `editor/*` мог бы замкнуть граф импортов
    // панели (editor → … → pinned-bar).
    void import('../editor/editor.js').then(({ openThoughtInEditor }) => {
      openThoughtInEditor(id);
    });
  }
}

/** Re-renders the panel from the store pin list + server metadata. */
async function render(): Promise<void> {
  if (host === null) return;
  const networkId = store.state.networkId;
  // Порядок — из среза слоя `pins` (единственный источник панели; G6).
  const pins = getQueryState<string[]>(queryKeys.pins()).data ?? [];
  // Подпись покрывает все входы чтения и отрисовки:
  // - список закреплённых — порядок чипов;
  // - настройки видимости — фильтр неактуальных/корзинных чипов;
  // - статус соединения: после обрыва метаданные чипов ОБЯЗАНЫ перечитаться,
  //   иначе на панели остаются сырые id (ошибка 76282fbc — класс полосы
  //   истории). Смена статуса — тот самый store-тик, который гарантирует
  //   повтор чтения.
  // Список закреплённых ведётся на пользователя × сеть, без вкладки, поэтому
  // activeTabId в подпись не входит — он не вход этого чтения.
  const signature = `${networkId ?? ''}|${pins.join(',')}|${String(store.state.showInactive)}|${String(store.state.showTrash)}|${getRtStatus(store.state)}`;
  if (signature === lastSignature) return;
  lastSignature = signature;
  const seq = ++renderSeq;

  if (networkId === null) {
    clear(host);
    return;
  }
  const resolution = await resolveRefs(networkId, pins);
  // A newer render may have started while we fetched — don't paint stale data.
  if (seq !== renderSeq) return;
  if (host === null || !host.isConnected) return;
  if (!resolution.readOk) {
    // Metadata unavailable: the chips are painted with raw ids below, but the
    // signature must NOT count as worked out — the next store tick (first of
    // all the `connected` transition after an outage) retries the resolve,
    // instead of the raw ids staying until a client restart (76282fbc). The
    // seq guard above already returned for a newer render, so this reset only
    // ever clears the signature of THIS render.
    lastSignature = '';
  }
  const refs = resolution.refs;

  // Inactive pins follow the «Показывать неактуальное» setting (§16), marked-
  // for-deletion ones — «Показывать содержимое корзины» (задача 77923b49):
  // обе настройки видимости прячут облачко целиком.
  const visible = pins.filter((id) => {
    const ref = refs.get(id);
    if (ref === undefined) return true;
    return (store.state.showInactive || ref.active) &&
      (store.state.showTrash || ref.marked_for_deletion !== true);
  });

  clear(host);
  insertMarker = null;
  if (visible.length === 0) {
    const empty = div('pinned-empty');
    empty.append(
      span('📌', 'pinned-empty-icon'),
      span(pins.length === 0 ? t('pinned.zakrepiteThought') : t('pinned.zakreplennyeSkryty'), 'pinned-empty-label'),
    );
    host.append(empty);
    return;
  }

  // Chips in a row; those that don't fit move into the dropdown (§16).
  const chips = visible.map((id) => buildChip(id, refs.get(id)));
  const restIds: string[] = [];
  const more = button('', () => openOverflowMenu(restIds, refs), 'pinned-more', t('pinned.ostalnyeZakreplennye'));
  more.append(svgIcon('chevron-down', 11));
  for (const chip of chips) host.append(chip);
  host.append(more);
  while (chips.length > 1 && host.scrollWidth > host.clientWidth) {
    const removed = chips.pop();
    removed?.remove();
    restIds.unshift(visible[chips.length] ?? '');
    more.replaceChildren(svgIcon('chevron-down', 11), span(` ${restIds.length}`));
  }
  if (restIds.length === 0) more.remove();
}

/** The dropdown with the overflowing pins; rows drag like the chips (§16). */
function openOverflowMenu(restIds: string[], refs: Map<string, ThoughtRef>): void {
  const items: MenuItem[] = restIds.map((id) => {
    const ref = refs.get(id);
    return {
      // Строка-мысль — готовое облачко фабрики (профиль `chip`, ширина по
      // строке меню): значок, цвета, начертание, бледность неактуальной и
      // метка корзины; полное имя — в `label`/подсказке облачка.
      content: createThoughtCloud(ref ?? { id, title: id }, {
        profile: 'chip',
        width: 'container',
      }),
      label: ref?.title ?? id,
      onClick: () => openPinnedEntry(id),
      dragId: id,
    };
  });
  const buttonRect = host?.querySelector<HTMLElement>('.pinned-more')?.getBoundingClientRect();
  const x = buttonRect?.left ?? 8;
  const y = (buttonRect?.bottom ?? 56) + 4;
  const root = showMenuAt(x, y, items);
  root.classList.add('pinned-menu');
  for (const row of root.querySelectorAll<HTMLElement>('.menu-item')) {
    const rowId = row.dataset['dragId'];
    if (rowId !== undefined) {
      wireExternalDragSource(row, rowId, 'pinned', { fromMenu: true });
      // Same Ctrl-hover preview as the chips themselves — the overflow menu
      // rows are the same thoughts, just hidden from the bar.
      markThoughtCommentPreview(row, rowId, refs.get(rowId)?.title ?? rowId);
      // Строка дропдауна — та же мысль, что и чип полосы: правый клик даёт
      // общее меню мысли, как у чипов и строк истории (ошибка ffc173c9).
      // `showMenuAt` внутри закроет сам дропдаун.
      wirePinnedContextMenu(row, rowId, refs.get(rowId)?.title ?? rowId);
    }
  }
}

/**
 * Вешает общее меню мысли на строку дропдауна закреплённых (её строит
 * `showMenuAt`, а не фабрика облачка, поэтому жест подключается здесь) — прямой
 * аналог `wireHistoryContextMenu` полосы истории. `preventDefault` +
 * `stopPropagation`: правый клик не должен «протечь» на панель/холст.
 */
function wirePinnedContextMenu(el: HTMLElement, id: string, title: string): void {
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void openPinnedThoughtMenu(event, id, title, {
      openHandler: (openId) => openPinnedEntry(openId),
    });
  });
}

/**
 * Общее меню мысли для чипа/строки закреплённых (вне холста) — тонкая обёртка
 * фасада: цель меню в контексте закреплённых одна, а сеть, резолв родителя
 * «налево» и сверка после ответа живут в `showOutOfCanvasThoughtMenu`
 * (ошибка 2baa78fb, задача d8941b76).
 */
async function openPinnedThoughtMenu(
  event: MouseEvent,
  id: string,
  title: string,
  opts: ThoughtMenuOptions = {},
): Promise<void> {
  await showOutOfCanvasThoughtMenu({ event }, { id, title, dir: 'siblings' }, opts);
}

/**
 * Drop-target resolution for the drag gesture: a drop on the panel (or its
 * dropdown) pins at the drop position — between the chips, at the start or at
 * the end. Returns the insertion index in the FULL ordered list (hidden pins
 * included), or `null` when the point is not over the panel. While the cursor
 * is over the panel the insertion marker follows the resolved position; it is
 * hidden as soon as the drag leaves (or ends).
 *
 * Coordinate fallback: when the panel is empty its only child is `.pinned-empty`,
 * a small inline-flex chip — and `elementFromPoint` may return the surrounding
 * `.toolbar`/`.pinned-bar` background or some overlay above it instead of a
 * panel descendant (L18 fix). If the cursor is inside the panel rect we still
 * treat it as a drop on the panel so the empty panel is a valid target.
 */
function resolvePinTarget(
  el: HTMLElement,
  x: number,
  y: number,
): { dropIndex: number; highlightEl: HTMLElement } | null {
  const bar = el.closest<HTMLElement>('.pinned-bar');
  if (bar !== null && host !== null) {
    const pins = currentPins();
    const chips = Array.from(host.querySelectorAll<HTMLElement>('.pinned-chip[data-id]'));
    const barLeft = host.getBoundingClientRect().left;
    // Walk left → right: the drop lands before the first chip whose midpoint
    // is right of the cursor, after the last chip, or at the very end.
    let index = pins.length;
    let markerX = 10;
    for (const chip of chips) {
      const chipId = chip.dataset['id'];
      if (chipId === undefined) continue;
      const fullIndex = pins.indexOf(chipId);
      const rect = chip.getBoundingClientRect();
      if (x < rect.left + rect.width / 2) {
        index = fullIndex;
        markerX = rect.left - barLeft - 5;
        break;
      }
      index = fullIndex + 1;
      markerX = rect.right - barLeft + 5;
    }
    showInsertMarker(markerX);
    return { dropIndex: index, highlightEl: bar };
  }
  // Coordinate fallback: cursor is over the panel but elementFromPoint did not
  // land on a panel descendant — typical when the panel is empty (only
  // `.pinned-empty` is a small inline chip) or when an overlay covers it.
  if (host !== null) {
    const rect = host.getBoundingClientRect();
    if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
      const pins = currentPins();
      showInsertMarker(10);
      return { dropIndex: pins.length, highlightEl: host };
    }
  }
  const row = el.closest<HTMLElement>('.pinned-menu .menu-item[data-drag-id]');
  if (row !== null && row.parentElement !== null) {
    hideInsertMarker();
    const rows = Array.from(
      row.parentElement.querySelectorAll<HTMLElement>('.menu-item[data-drag-id]'),
    );
    const rowIndex = rows.indexOf(row);
    const chipCount = host?.querySelectorAll('.pinned-chip[data-id]').length ?? 0;
    return { dropIndex: chipCount + rowIndex, highlightEl: row };
  }
  hideInsertMarker();
  return null;
}

/** Shows the drop-position marker at the bar-relative x coordinate. */
function showInsertMarker(x: number): void {
  if (host === null) return;
  if (insertMarker === null) {
    insertMarker = div('pin-insert-marker');
    host.append(insertMarker);
  }
  insertMarker.style.left = `${Math.max(6, x)}px`;
}

/** Removes the drop-position marker. */
function hideInsertMarker(): void {
  insertMarker?.remove();
  insertMarker = null;
}

/**
 * Resolves metadata for pin ids (normalized layer cache; missing ids fetched).
 * `readOk === false` means the server round-trip failed — the caller paints the
 * ids as-is but must not keep its render signature, so the next tick retries.
 */
async function resolveRefs(
  networkId: string,
  ids: string[],
): Promise<{ refs: Map<string, ThoughtRef>; readOk: boolean }> {
  const missing = ids.filter((id) => getEntity<ThoughtRef>('thought', id) === undefined);
  let readOk = true;
  if (missing.length > 0) {
    try {
      const resolved = await etn.thoughts.resolve(networkId, missing);
      // Метаданные идут в нормализованный кэш слоя — следующий рендер (и
      // реалтайм-патч мысли роутером) увидит свежие заголовок/оформление.
      for (const ref of resolved) commitEntity('thought', ref.id, ref);
    } catch {
      // Metadata unavailable — render the ids as-is; the caller resets its
      // signature so the retry happens on the next store tick (76282fbc).
      readOk = false;
    }
  }
  const out = new Map<string, ThoughtRef>();
  for (const id of ids) {
    const ref = getEntity<ThoughtRef>('thought', id);
    if (ref !== undefined && ref !== null) out.set(id, ref);
  }
  return { refs: out, readOk };
}

/** Builds a pinned chip (icon + title, thought styles, menus, drag). */
function buildChip(id: string, ref: ThoughtRef | undefined): HTMLElement {
  // Мини-облачко собирает общая фабрика (профиль `chip`): значок, цвета,
  // начертание, бледность, метка корзины и обрезка названия раскладкой с
  // подсказкой. Класс `pinned-chip` сохраняет раскладку панели (модификатор
  // `.prop-ref-cloud.pinned-chip` в styles.css: несжимаемый чип с пределом
  // 260px) и таргетинг дропа (resolvePinTarget ищет `.pinned-chip[data-id]`).
  const chip = createThoughtCloud(
    ref ?? { id, title: id },
    {
      profile: 'chip',
      actions: {
        onClick: (targetId) => openPinnedEntry(targetId),
        onContextMenu: (event) => {
          event.stopPropagation();
          void openPinnedThoughtMenu(event, id, ref?.title ?? id);
        },
      },
    },
  );
  chip.classList.add('pinned-chip');
  // Stage 3: no per-indicator icons on a pinned chip — Ctrl+hover on the whole
  // chip shows the thought's permanent comment.
  markThoughtCommentPreview(chip, id, ref?.title ?? id);
  wireExternalDragSource(chip, id, 'pinned');
  return chip;
}
