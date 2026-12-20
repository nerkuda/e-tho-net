/**
 * Horizontal splitter between stacked panels inside an editor tab or a
 * screen (08-ui-spec.md §6.3): a thin grab strip that changes the visible
 * height of the area above it.
 *
 * The pointer-drag lifecycle and the grip live in the shared `lib/ui/splitter`
 * component (задача 50f57b82); this module keeps only the editor-specific
 * policy: the always-fixed drag range and the L4 persistence of the height.
 *
 * Always-fixed policy (bugs 6b757336, ee745368, 4cc6248c; требование «Высота
 * областей и таблиц не зависит от содержимого»): the dragged height is the
 * area's **fixed** height. It never depends on the current content — fewer
 * rows leave empty space, more rows scroll inside — so the layout cannot
 * jump when the data refreshes or the entity changes. The value is saved via
 * `saveListClamp` (list-heights.ts, L4 ui_state) and re-applied on every
 * rebuild — inline via `applyGroupClamp` for tab/screen groups, or through a
 * `--clamp-*` CSS variable for the editor tables — so it survives entity
 * switches and restarts. Until the user drags, the area keeps its CSS
 * default (a fixed five-row height for the tables, flex-fill for groups) —
 * never a content-derived size.
 *
 * The drag range is content-unbounded up to {@link FIXED_MAX_PX} (bug
 * 4cc6248c): the user must be able to grow the area past the current rows —
 * pre-reserving space for future content — and to shrink it below them. The
 * `max-height` set while the pointer is down is a live preview only; the
 * drag end commits the exact `height` through `applyGroupClamp` right away,
 * so the area cannot relayout between the drag and the next rebuild.
 *
 * The resize target is resolved lazily on drag start because some areas
 * (group bodies) are built asynchronously or are absent while their group is
 * collapsed — a splitter next to a collapsed group is inert.
 */

import { uiSplitter, type SplitterPlan } from '../lib/ui/splitter.js';
import { t } from '../lib/i18n.js';
import {
  applyPairDrag,
  LINKS_MIN_BODY_PX,
  pairDragLimits,
  startDragWeights,
} from './links-layout.js';
import { applyGroupClamp, saveListClamp } from './list-heights.js';

/**
 * Upper bound of the drag range, px (bug 4cc6248c): large enough for a dozen
 * table rows and well inside any reasonable editor pane, but never derived
 * from the current content — the user may grow the area past the rows of the
 * entity on screen to pre-reserve space for the next one.
 */
const FIXED_MAX_PX = 800;

/** Options for {@link rowSplitter}. */
export interface RowSplitterOptions {
  /** Minimum height of the resized area, px (default 34 — one table row). */
  min?: number;
  /**
   * Resolves the maximum height at drag start, px. Default
   * {@link FIXED_MAX_PX} — the range never depends on the area's current
   * content (требование «Высота областей и таблиц не зависит от
   * содержимого»); pass an explicit resolver only for genuinely bounded
   * areas, never the natural content height of the resized element.
   */
  max?: () => number;
  /**
   * Persistence key (list-heights.ts): the dragged height is saved and
   * re-applied after re-renders — inline via `applyGroupClamp` for tab and
   * screen groups, and as a fixed CSS `height` for the editor tables
   * (`props`/`chrono`/`attachments`) through their `--clamp-*` variable.
   * When set, the drag end also stops the area from flex-filling
   * (`flex-grow: 0`).
   */
  persistKey?: string;
}

/**
 * Builds a splitter strip. Dragging sets `style.maxHeight` on the element the
 * resolver returns (no-op while it resolves to null); releasing the pointer
 * commits the exact fixed height and persists it.
 */
export function rowSplitter(
  getResizeEl: () => HTMLElement | null,
  options: RowSplitterOptions = {},
): HTMLElement {
  const min = options.min ?? 34;
  // The target is resolved at drag start; the drag callbacks below close over
  // this binding so `commit` sees the same element the drag measured.
  let resizeEl: HTMLElement | null = null;

  return uiSplitter({
    extraClass: 'row-splitter',
    title: t('splitter.resizeHint'),
    ariaLabel: t('splitter.resizeAriaVertical'),
    plan: () => {
      resizeEl = getResizeEl();
      if (resizeEl === null) return null;
      return {
        axis: 'y',
        start: resizeEl.getBoundingClientRect().height,
        min,
        max: () => options.max?.() ?? FIXED_MAX_PX,
      };
    },
    apply: (value) => {
      if (resizeEl !== null) resizeEl.style.maxHeight = `${value}px`;
    },
    commit: (value, _plan, moved) => {
      // Remember the drag as the area's exact fixed height and apply it at
      // once (inline `height` + no flex-fill, stale preview cap cleared) so
      // the size holds through content refreshes until the next rebuild,
      // where `applyGroupClamp` / the `--clamp-*` variable re-applies it.
      // A click without a move does not count as a drag.
      if (resizeEl !== null && options.persistKey !== undefined && moved) {
        saveListClamp(options.persistKey, value);
        applyGroupClamp(resizeEl, options.persistKey);
      }
    },
  });
}

/** Снимок одной группы для пропорционального разделителя вкладки «Упоминания». */
export interface WeightedGroupSnapshot {
  /** Ключ группы (он же ключ веса в L4 `editor_list_heights`). */
  key: string;
  /** Группа развёрнута (тело построено). */
  expanded: boolean;
  /** Тело развёрнутой группы — источник фактической высоты; `null` у свёрнутой. */
  body: HTMLElement | null;
  /** Сохранённый вес группы или `null`. */
  weight: number | null;
}

/** Карта весов групп: ключ группы → вес или `null` (вес не настроен). */
export type GroupWeightMap = Record<string, number | null>;

/** Опции {@link groupWeightSplitter}. */
export interface GroupWeightSplitterOptions {
  /** Индексы пары соседних групп в снимке: `[верхняя, нижняя]`. */
  pair: readonly [number, number];
  /** Снимок групп вкладки в порядке DOM. */
  groups: () => readonly WeightedGroupSnapshot[];
  /** Живое применение весов (во время перетаскивания и клавиатуры). */
  apply: (weights: GroupWeightMap) => void;
  /** Фиксация весов; `moved=false` — клик/отмена, веса возвращены к исходным. */
  commit?: (weights: GroupWeightMap, moved: boolean) => void;
  /** Минимум тела группы, px (по умолчанию {@link LINKS_MIN_BODY_PX}). */
  min?: number;
}

interface GroupDragState {
  /** Индексы пары. */
  pair: readonly [number, number];
  /** Ключи групп в порядке снимка. */
  keys: string[];
  /** Исходные веса до старта перетаскивания (для отмены/клика). */
  original: GroupWeightMap;
  /** Веса на старте: развёрнутые — фактические высоты, отсутствующие — среднее. */
  startWeights: number[];
}

/**
 * Разделитель соседней пары групп с пропорциональной моделью (ошибка
 * e47ed4f3): полоса существует только пока обе соседние группы развёрнуты
 * (`plan()` возвращает `null` для скрытой полосы — бездействует для мыши и
 * клавиатуры). В начале перетаскивания веса развёрнутых групп — их фактические
 * высоты, перетаскивание меняет только веса пары при постоянной сумме
 * (курсор идёт 1:1), веса свёрнутых групп не трогаются. Превью живое:
 * владелец пересчитывает раскладку на каждом применении, поэтому высоты
 * следуют за курсором уже во время движения, а при отпускании скачка нет.
 */
export function groupWeightSplitter(options: GroupWeightSplitterOptions): HTMLElement {
  const min = options.min ?? LINKS_MIN_BODY_PX;
  const [upperIndex, lowerIndex] = options.pair;
  const states = new WeakMap<SplitterPlan, GroupDragState>();

  const mapOf = (keys: readonly string[], weights: readonly number[]): GroupWeightMap => {
    const out: GroupWeightMap = {};
    for (let index = 0; index < keys.length; index += 1) {
      out[keys[index]!] = weights[index] ?? null;
    }
    return out;
  };

  return uiSplitter({
    extraClass: 'row-splitter',
    title: t('splitter.resizeHint'),
    ariaLabel: t('splitter.resizeAriaVertical'),
    plan: () => {
      const snapshot = options.groups();
      const upper = snapshot[upperIndex];
      const lower = snapshot[lowerIndex];
      if (
        upper === undefined ||
        lower === undefined ||
        !upper.expanded ||
        !lower.expanded ||
        upper.body === null ||
        lower.body === null
      ) {
        return null;
      }
      const expanded = snapshot.map((group) => group.expanded && group.body !== null);
      const actual = snapshot.map((group, index) =>
        expanded[index] && group.body !== null
          ? group.body.getBoundingClientRect().height
          : null,
      );
      const startWeights = startDragWeights(
        snapshot.map((group) => group.weight),
        expanded,
        actual,
      );
      const keys = snapshot.map((group) => group.key);
      const original: GroupWeightMap = {};
      for (const group of snapshot) original[group.key] = group.weight;
      const pairTotal = (startWeights[upperIndex] ?? 0) + (startWeights[lowerIndex] ?? 0);
      const limits = pairDragLimits(pairTotal, min);
      const plan: SplitterPlan = {
        axis: 'y',
        start: startWeights[upperIndex] ?? 0,
        min: limits.min,
        max: limits.max,
      };
      states.set(plan, {
        pair: options.pair,
        keys,
        original,
        startWeights,
      });
      return plan;
    },
    apply: (value, plan) => {
      const state = states.get(plan);
      if (state === undefined) return;
      const next = applyPairDrag(state.startWeights, state.pair[0], value, min);
      options.apply(mapOf(state.keys, next));
    },
    commit: (value, plan, moved) => {
      const state = states.get(plan);
      if (state === undefined) return;
      if (!moved) {
        // Клик без движения или отмена (Esc/потеря фокуса без сдвига):
        // возвращаем исходные веса, в том числе группе без веса.
        options.apply({ ...state.original });
        options.commit?.({ ...state.original }, false);
        return;
      }
      const next = applyPairDrag(state.startWeights, state.pair[0], value, min);
      options.commit?.(mapOf(state.keys, next), true);
    },
  });
}
