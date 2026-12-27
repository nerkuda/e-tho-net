/**
 * Проекция истории таймлапса на выбранный момент (волна 4 ТП aa432b2b,
 * задача ff013396; ключевое решение 4 ТП, требования ad53b39c, 05974c66,
 * ef637382, ec317023, ae851a5f, 18633eec, 0426f177, 3381d940, 03d2d10e,
 * 9594a788, a5290d1c, 6696dff3, 851c65e6, 2996b7d6).
 *
 * Чистый модуль без DOM и движка: получает снимок метаданных
 * (`TimelapseHistory`, контракт 31f2bcdc), масштаб и первый день недели,
 * строит индекс (`buildTimelapseIndex`) и отдаёт кадр (`frameAt`) —
 * состояния всех мыслей и связей на выбранный момент позиции.
 *
 * Правила (таблица «Событие → Момент» решения 4):
 *  - появление мысли — `min(created_at, начало самой ранней дневниковой
 *    записи)` в периоде позиции (ad53b39c); для HOME правило то же;
 *  - связь появляется в дате создания (05974c66), если оба конца видны;
 *  - смена актуальности/корзины (в обе стороны) вступает в силу со СЛЕДУЮЩЕЙ
 *    границы периода (`actuality_changed_at` → `nextPeriodStart(periodStart)`);
 *    до этой границы действует приближение «активна и не в корзине с момента
 *    создания» (ef637382, ec317023, 9594a788 — едино для всех периодов и
 *    живого «сегодня»);
 *  - неактуальные остаются блёклыми (faded), помеченные в корзину исчезают
 *    только на границе периода (0426f177); помеченная и восстановленная в
 *    одном периоде картинку не меняет (3381d940);
 *  - волна 13 (решение 20 ТП): опция `hideInactive` — неактуальная мысль и её
 *    связи скрываются со схемы на границе периода после изменения актуальности
 *    (то же правило, что у корзины); внутри периода картинка прежняя, закрытие и
 *    восстановление в одном периоде ничего не меняют;
 *  - мысль, исчезнувшая (корзина/до появления), уносит свои связи (03d2d10e);
 *  - дневниковая запись действует весь свой период; момент внесения не
 *    учитывается; запись с единственной целью HOME ничего не делает
 *    (ae851a5f); запись будущего не двигает шкалу, но подсветит цель в свой
 *    срок (6696dff3);
 *  - legacy-записи на связях подсвечивают линию этой связи (a5290d1c);
 *  - давность мысли — `max(content_changed_at, конец периода её записи)`
 *    (18633eec); давность участвует в физике (fd469055);
 *  - размер мысли растёт с числом видимых связей; подсвеченная мысль +25 %
 *    (851c65e6); все связи равны, весов нет (2996b7d6).
 */

import type { LinkStyle, TimelapseHistory, TimelapseThoughtRow } from '@etn/shared';

import { appearanceByThoughtId, nextPeriodStart, periodStart, type TimelapseScale } from './time-strip.js';

/** Период записи дневника, привязанной к цели индекса. */
export interface IndexedDiaryEntry {
  /** Идентификатор хронологической записи. */
  id: string;
  /** Начало периода записи (UTC, мс). */
  validFromMs: number;
  /** Конец периода записи (UTC, мс); равен `validFromMs` у записи-момента. */
  validToMs: number;
  /** Начало периода масштаба, содержащего `validFromMs`. */
  startPeriodMs: number;
}

/** Мысль в индексе истории. */
export interface IndexedThought {
  index: number;
  id: string;
  appearanceMs: number;
  appearancePeriodMs: number;
  contentChangedAtMs: number;
  actualityEffectiveMs: number;
  /** Состояние из снимка (применяется с `actualityEffectiveMs`). */
  active: boolean;
  marked: boolean;
  isHome: boolean;
  /** Дневниковые записи цели-мысли (без HOME — для подсветки и давности). */
  diary: IndexedDiaryEntry[];
}

/** Связь в индексе истории. */
export interface IndexedLink {
  index: number;
  id: string;
  source: number;
  target: number;
  createdMs: number;
  appearancePeriodMs: number;
  actualityEffectiveMs: number;
  active: boolean;
  marked: boolean;
  /** Тип связи — для резолва цвета/стиля/толщины по цепочке типов (ревизия 24.12.2026). */
  typeId: string | null;
  /** Собственное переопределение цвета линии; `null` — от типа. */
  color: string | null;
  /** Собственное переопределение стиля линии; `null` — от типа. */
  style: LinkStyle | null;
  /** Собственное переопределение толщины линии; `null` — от типа. */
  width: number | null;
  diary: IndexedDiaryEntry[];
}

/** Индекс истории: неподвижные данные снимка, разложенные по индексам. */
export interface TimelapseIndex {
  scale: TimelapseScale;
  firstDayOfWeek: number;
  thoughts: IndexedThought[];
  thoughtIndexById: Map<string, number>;
  links: IndexedLink[];
  linkIndexById: Map<string, number>;
  /**
   * Опция «Скрывать неактуальные мысли» (волна 13, решение 20 ТП): неактуальные
   * мысли и связи скрываются после границы периода, а не остаются блёклыми.
   */
  hideInactive: boolean;
  /**
   * Отсортированные начала периодов, в которых меняется картинка (появление
   * мысли/связи, граница смены актуальности, начало записи дневника).
   * Используются часами воспроизведения для проматывания пустых промежутков.
   */
  eventPeriods: number[];
}

/** Опции построения индекса. */
export interface BuildTimelapseIndexOptions {
  scale: TimelapseScale;
  firstDayOfWeek?: number;
  /** Идентификатор HOME сети (`null`/не задано — HOME неизвестен). */
  homeId?: string | null;
  /** Скрывать неактуальные мысли и связи после границы периода (волна 13). */
  hideInactive?: boolean;
}

/** Состояние узла кадра: 0 — отсутствует, 1 — активен, 2 — неактуален (блёклый). */
export const NODE_ABSENT = 0;
export const NODE_ACTIVE = 1;
export const NODE_INACTIVE = 2;

/** Состояние связи кадра: 0 — отсутствует, 1 — активна, 2 — блёклая. */
export const LINK_ABSENT = 0;
export const LINK_ACTIVE = 1;
export const LINK_INACTIVE = 2;

/** Кадр проекции истории на момент `positionMs`. */
export interface TimelapseFrame {
  positionMs: number;
  /** Состояние мысли по индексу `thoughts[i]`. */
  nodeState: Uint8Array;
  /** Мысль подсвечена дневниковой записью своего периода. */
  nodeHighlighted: Uint8Array;
  /** Давность мысли (мс) на момент кадра. */
  nodeFreshness: Float64Array;
  /** Число видимых связей мысли (размер растёт с ним). */
  nodeDegree: Uint32Array;
  /** Состояние связи по индексу `links[i]`. */
  linkState: Uint8Array;
  /** Связь подсвечена legacy-записью дневника. */
  linkHighlighted: Uint8Array;
  visibleNodeCount: number;
  visibleLinkCount: number;
  highlightedNodeCount: number;
  highlightedLinkCount: number;
}

/**
 * Момент вступления в силу смены актуальности: следующая граница периода
 * после периода, содержащего `actualityChangedMs` (решение 4; едино для
 * мыслей, связей, включая «сегодня» — 9594a788).
 */
export function effectiveActualityMs(
  actualityChangedMs: number,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): number {
  if (!Number.isFinite(actualityChangedMs)) return Number.POSITIVE_INFINITY;
  const period = periodStart(actualityChangedMs, scale, firstDayOfWeek);
  return nextPeriodStart(period, scale, firstDayOfWeek);
}

/**
 * Действует ли дневниковая запись в периоде, начинающемся в `positionMs`
 * (ae851a5f): запись действует весь свой период. Запись-момент
 * (`validFrom === validTo`, как у записи с датой без времени) действует в
 * периоде, содержащем этот момент; интервальная запись пересекает период
 * полуоткрытым пересечением `[validFrom, validTo)`.
 */
export function diaryActiveInPeriodRange(
  entry: Pick<IndexedDiaryEntry, 'validFromMs' | 'validToMs'>,
  positionMs: number,
  nextPeriodMs: number,
): boolean {
  const end = Math.max(entry.validToMs, entry.validFromMs);
  if (end === entry.validFromMs) {
    return entry.validFromMs >= positionMs && entry.validFromMs < nextPeriodMs;
  }
  return entry.validFromMs < nextPeriodMs && end > positionMs;
}

export function diaryActiveInPeriod(
  entry: Pick<IndexedDiaryEntry, 'validFromMs' | 'validToMs'>,
  positionMs: number,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): boolean {
  return diaryActiveInPeriodRange(
    entry,
    positionMs,
    nextPeriodStart(positionMs, scale, firstDayOfWeek),
  );
}

/** Появление мысли на момент позиции (период появления не позже позиции). */
export function thoughtPresentAt(positionMs: number, appearancePeriodMs: number): boolean {
  return appearancePeriodMs <= positionMs;
}

/** Семейство записей дневника цели-мысли: без HOME (ae851a5f — HOME ничего не делает). */
function diaryEntries(
  id: string,
  diaryById: Map<string, Array<{ id: string; validFromMs: number; validToMs: number }>>,
  scale: TimelapseScale,
  firstDayOfWeek: number,
): IndexedDiaryEntry[] {
  const rows = diaryById.get(id);
  if (rows === undefined) return [];
  return rows.map((row) => ({
    id: row.id,
    validFromMs: row.validFromMs,
    validToMs: row.validToMs,
    startPeriodMs: periodStart(row.validFromMs, scale, firstDayOfWeek),
  }));
}

/**
 * Строит индекс истории для заданного масштаба и отбора (история уже
 * пересечена `filterTimelapseHistory`). Записи, чьи цели не попали в снимок
 * (или отфильтрованы), отбрасываются.
 */
export function buildTimelapseIndex(
  history: TimelapseHistory,
  options: BuildTimelapseIndexOptions,
): TimelapseIndex {
  const scale = options.scale;
  const fdw = options.firstDayOfWeek ?? 1;
  const homeId = options.homeId ?? null;
  const hideInactive = options.hideInactive === true;
  const appearance = appearanceByThoughtId(history);

  const diaryByTarget = new Map<string, Array<{ id: string; validFromMs: number; validToMs: number }>>();
  for (const row of history.diary) {
    const list = diaryByTarget.get(row[1]);
    const entry = { id: row[0], validFromMs: row[2], validToMs: row[3] };
    if (list === undefined) diaryByTarget.set(row[1], [entry]);
    else list.push(entry);
  }

  const thoughts: IndexedThought[] = [];
  const thoughtIndexById = new Map<string, number>();
  for (const row of history.thoughts) {
    const index = thoughts.length;
    thoughtIndexById.set(row[0], index);
    const appearanceMs = appearance.get(row[0]) ?? row[1];
    const isHome = homeId !== null && row[0] === homeId;
    thoughts.push({
      index,
      id: row[0],
      appearanceMs,
      appearancePeriodMs: periodStart(appearanceMs, scale, fdw),
      contentChangedAtMs: row[2],
      actualityEffectiveMs: effectiveActualityMs(row[3], scale, fdw),
      active: row[4],
      marked: row[5],
      isHome,
      diary: isHome ? [] : diaryEntries(row[0], diaryByTarget, scale, fdw),
    });
  }

  const links: IndexedLink[] = [];
  const linkIndexById = new Map<string, number>();
  for (const row of history.links) {
    const source = thoughtIndexById.get(row[1]);
    const target = thoughtIndexById.get(row[2]);
    if (source === undefined || target === undefined) continue;
    const index = links.length;
    linkIndexById.set(row[0], index);
    links.push({
      index,
      id: row[0],
      source,
      target,
      createdMs: row[3],
      appearancePeriodMs: periodStart(row[3], scale, fdw),
      actualityEffectiveMs: effectiveActualityMs(row[4], scale, fdw),
      active: row[5],
      marked: row[6],
      typeId: row[7] ?? null,
      color: row[8] ?? null,
      style: row[9] ?? null,
      width: typeof row[10] === 'number' && Number.isFinite(row[10]) ? row[10] : null,
      diary: diaryEntries(row[0], diaryByTarget, scale, fdw),
    });
  }

  const events = new Set<number>();
  for (const thought of thoughts) {
    events.add(thought.appearancePeriodMs);
    // Граница актуальности меняет картинку, только если снимок отличается от
    // приближения «активна и не в корзине» (иначе события нет).
    if (
      Number.isFinite(thought.actualityEffectiveMs) &&
      (!thought.active || thought.marked)
    ) {
      events.add(thought.actualityEffectiveMs);
    }
    for (const entry of thought.diary) events.add(entry.startPeriodMs);
  }
  for (const link of links) {
    events.add(link.appearancePeriodMs);
    if (
      Number.isFinite(link.actualityEffectiveMs) &&
      (!link.active || link.marked)
    ) {
      events.add(link.actualityEffectiveMs);
    }
    for (const entry of link.diary) events.add(entry.startPeriodMs);
  }
  const eventPeriods = [...events].filter((ms) => Number.isFinite(ms)).sort((a, b) => a - b);

  return {
    scale,
    firstDayOfWeek: fdw,
    hideInactive,
    thoughts,
    thoughtIndexById,
    links,
    linkIndexById,
    eventPeriods,
  };
}

/**
 * Давность мысли на момент `positionMs` (18633eec): `content_changed_at` или
 * конец периода её записи, что позднее. Учитываются только записи, начавшиеся
 * не позже позиции (будущая запись давность не меняет — 6696dff3).
 */
export function freshnessAt(
  thought: IndexedThought,
  positionMs: number,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): number {
  let fresh = thought.contentChangedAtMs;
  for (const entry of thought.diary) {
    if (entry.startPeriodMs > positionMs) continue;
    const spanEnd =
      entry.validToMs > entry.validFromMs
        ? entry.validToMs
        : nextPeriodStart(entry.startPeriodMs, scale, firstDayOfWeek);
    if (spanEnd > fresh) fresh = spanEnd;
  }
  return fresh;
}

/** Опции кадра проекции. */
export interface FrameAtOptions {
  /**
   * Позиция — «сегодня» (живой срез): актуальность/корзина мыслей и связей
   * применяются СРАЗУ, не дожидаясь следующей границы периода (ревизия 6,
   * правки редактора видны на схеме сразу). Для исторических позиций правило
   * границы периода остаётся прежним.
   */
  liveSnapshot?: boolean;
  /**
   * Переопределить опцию «Скрывать неактуальные мысли» индекса (волна 13);
   * не задано — действует `index.hideInactive`.
   */
  hideInactive?: boolean;
}

/**
 * Кадр истории на момент `positionMs` (начало периода масштаба). Считает
 * видимость мыслей и связей, блёклость, подсветку дневником, давность и
 * степени для размера точек.
 */
export function frameAt(
  index: TimelapseIndex,
  positionMs: number,
  options: FrameAtOptions = {},
): TimelapseFrame {
  const liveSnapshot = options.liveSnapshot === true;
  const hideInactive = options.hideInactive ?? index.hideInactive;
  const { scale, firstDayOfWeek: fdw, thoughts, links } = index;
  const nodeCount = thoughts.length;
  const linkCount = links.length;
  const nodeState = new Uint8Array(nodeCount);
  const nodeHighlighted = new Uint8Array(nodeCount);
  const nodeFreshness = new Float64Array(nodeCount);
  const nodeDegree = new Uint32Array(nodeCount);
  const linkState = new Uint8Array(linkCount);
  const linkHighlighted = new Uint8Array(linkCount);
  let visibleNodeCount = 0;
  let highlightedNodeCount = 0;
  let visibleLinkCount = 0;
  let highlightedLinkCount = 0;

  for (let i = 0; i < nodeCount; i += 1) {
    const thought = thoughts[i]!;
    if (!thoughtPresentAt(positionMs, thought.appearancePeriodMs)) continue;
    const snapshotApplies = liveSnapshot || positionMs >= thought.actualityEffectiveMs;
    const marked = snapshotApplies && thought.marked;
    if (marked) continue; // корзина на границе периода — мысль исчезает (0426f177)
    const active = snapshotApplies ? thought.active : true;
    // Волна 13 (решение 20 ТП): при включённой опции неактуальная мысль
    // скрывается на границе периода — тем же правилом, что и корзина выше;
    // до границы snapshotApplies=false и действует приближение «активна».
    if (hideInactive && !active) continue;
    nodeState[i] = active ? NODE_ACTIVE : NODE_INACTIVE;
    visibleNodeCount += 1;
    nodeFreshness[i] = freshnessAt(thought, positionMs, scale, fdw);
    if (thought.diary.length > 0) {
      let highlighted = false;
      for (const entry of thought.diary) {
        if (diaryActiveInPeriod(entry, positionMs, scale, fdw)) {
          highlighted = true;
          break;
        }
      }
      if (highlighted) {
        nodeHighlighted[i] = 1;
        highlightedNodeCount += 1;
      }
    }
  }

  for (let i = 0; i < linkCount; i += 1) {
    const link = links[i]!;
    if (!thoughtPresentAt(positionMs, link.appearancePeriodMs)) continue;
    if (nodeState[link.source] === NODE_ABSENT || nodeState[link.target] === NODE_ABSENT) continue;
    const snapshotApplies = liveSnapshot || positionMs >= link.actualityEffectiveMs;
    if (snapshotApplies && link.marked) continue;
    const active = snapshotApplies ? link.active : true;
    // Волна 13: связь скрывается и по собственной неактуальности (вместе с
    // мыслью она исчезает выше — при отсутствии конца).
    if (hideInactive && !active) continue;
    const endpointsActive =
      nodeState[link.source] === NODE_ACTIVE && nodeState[link.target] === NODE_ACTIVE;
    linkState[i] = active && endpointsActive ? LINK_ACTIVE : LINK_INACTIVE;
    visibleLinkCount += 1;
    nodeDegree[link.source]! += 1;
    nodeDegree[link.target]! += 1;
    if (link.diary.length > 0) {
      let highlighted = false;
      for (const entry of link.diary) {
        if (diaryActiveInPeriod(entry, positionMs, scale, fdw)) {
          highlighted = true;
          break;
        }
      }
      if (highlighted) {
        linkHighlighted[i] = 1;
        highlightedLinkCount += 1;
      }
    }
  }

  return {
    positionMs,
    nodeState,
    nodeHighlighted,
    nodeFreshness,
    nodeDegree,
    linkState,
    linkHighlighted,
    visibleNodeCount,
    visibleLinkCount,
    highlightedNodeCount,
    highlightedLinkCount,
  };
}

/** Мысль снимка, которая есть на момент `positionMs` (для поиска и клика). */
export function thoughtRowVisibleAt(
  index: TimelapseIndex,
  thoughtId: string,
  positionMs: number,
  options: FrameAtOptions = {},
): boolean {
  const i = index.thoughtIndexById.get(thoughtId);
  if (i === undefined) return false;
  return thoughtVisibleForFrame(index, index.thoughts[i]!, positionMs, options);
}

/** Видимость мысли в кадре (общее правило облачков и полосы дневниковых записей). */
function thoughtVisibleForFrame(
  index: TimelapseIndex,
  thought: IndexedThought,
  positionMs: number,
  options: FrameAtOptions,
): boolean {
  if (!thoughtPresentAt(positionMs, thought.appearancePeriodMs)) return false;
  const snapshotApplies = options.liveSnapshot === true || positionMs >= thought.actualityEffectiveMs;
  if (snapshotApplies && thought.marked) return false;
  const hideInactive = options.hideInactive ?? index.hideInactive;
  if (hideInactive && snapshotApplies && !thought.active) return false;
  return true;
}

/**
 * Множество видимых на схеме мыслей на момент позиции (волна 19, Д9): одно
 * правило `thoughtRowVisibleAt`, построенное за один проход по индексу, — для
 * моделей, которым видимость нужна для многих целей (полоса дневниковых
 * записей).
 */
export function visibleThoughtIdsAt(
  index: TimelapseIndex,
  positionMs: number,
  options: FrameAtOptions = {},
): Set<string> {
  const visible = new Set<string>();
  for (const thought of index.thoughts) {
    if (thoughtVisibleForFrame(index, thought, positionMs, options)) visible.add(thought.id);
  }
  return visible;
}

/** Следующее событие после `positionMs` (начало периода) или `null`. */
export function nextEventPeriod(eventPeriods: readonly number[], positionMs: number): number | null {
  let lo = 0;
  let hi = eventPeriods.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (eventPeriods[mid]! <= positionMs) lo = mid + 1;
    else hi = mid;
  }
  return lo < eventPeriods.length ? eventPeriods[lo]! : null;
}

/** Типы строк снимка (реэкспорт для потребителей проекции). */
export type { TimelapseThoughtRow };
