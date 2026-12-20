/**
 * Чистая раскладка вкладки «Упоминания» (ошибка e47ed4f3, ревизия 0.17.3
 * спецификации df62421a).
 *
 * Три сворачиваемые группы делят высоту вкладки (за вычетом заголовков и
 * видимых разделителей) пропорционально настроенным весам; весов нет — равные
 * доли; одна развёрнутая группа занимает всё место; все свёрнуты — тел и
 * разделителей нет. Минимум тела — 50 px с перераспределением остатка, при
 * нехватке места — пропорциональное сжатие.
 *
 * Разделитель существует только между двумя соседними развёрнутыми группами
 * (`splitterVisibility`). Перетаскивание пары меняет только её веса, сумма пары
 * постоянна; в начале перетаскивания веса развёрнутых групп — их фактические
 * высоты, группе без веса назначается среднее настроенных.
 *
 * Модуль не знает о DOM: на вход идут измеренные пиксели и флаги, на выходе —
 * веса, высоты тел и видимость разделителей. Его держат юнит-тесты
 * `client/tests/links-layout.test.ts`; DOM-обвязка — в `links-tab.ts` и
 * `splitter.ts`.
 */

/** Минимальная высота тела развёрнутой группы, px (ревизия 0.17.3). */
export const LINKS_MIN_BODY_PX = 50;

/** Спецификация одной группы для расчёта раскладки. */
export interface LinksGroupSpec {
  /** Стабильный id/ключ группы. */
  id: string;
  /** Развёрнута ли группа (тело построено и показано). */
  expanded: boolean;
  /** Настроенный вес (px-шкала) или `null` — веса нет. */
  weight: number | null | undefined;
  /** Высота заголовка с рамкой группы без тела, px. */
  overheadPx: number;
}

/** Вход чистой раскладки. */
export interface LinksDistributeInput {
  /** Полная высота вкладки (корня `.links-tab`), px. */
  containerPx: number;
  /** Группы в порядке следования. */
  groups: readonly LinksGroupSpec[];
  /** Высота одной видимой полосы-разделителя, px. */
  splitterPx: number;
  /** Минимальная высота тела развёрнутой группы, px. */
  minBodyPx: number;
}

/** Результат чистой раскладки. */
export interface LinksDistributeResult {
  /** Разрешённые веса каждой группы (положительные числа). */
  weights: number[];
  /** Высота тела группы, px; `null` для свёрнутой группы. */
  bodies: Array<number | null>;
  /** Видимость разделителя `i` — между группами `i` и `i + 1`. */
  splitters: boolean[];
}

/** Положительный конечный вес или `null`. */
export function normalizeWeight(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Веса групп с подстановкой среднего: группа без веса (или с нечисловым/
 * неположительным) получает среднее настроенных весов; если настроенных нет
 * вовсе — все веса равны единице (равные доли после нормализации).
 */
export function resolveGroupWeights(
  rawWeights: readonly (number | null | undefined)[],
): number[] {
  const normalized = rawWeights.map(normalizeWeight);
  const configured = normalized.filter((weight): weight is number => weight !== null);
  const fallback =
    configured.length === 0
      ? 1
      : configured.reduce((sum, weight) => sum + weight, 0) / configured.length;
  return normalized.map((weight) => weight ?? fallback);
}

/**
 * Видимость разделителей: полоса `i` есть только между двумя соседними
 * развёрнутыми группами (`expanded[i] && expanded[i + 1]`).
 */
export function splitterVisibility(expanded: readonly boolean[]): boolean[] {
  const visible: boolean[] = [];
  for (let index = 0; index + 1 < expanded.length; index += 1) {
    visible.push(Boolean(expanded[index] && expanded[index + 1]));
  }
  return visible;
}

/** Делит available между активными группами по весам с минимумом тела. */
function distributeWithMinimum(
  active: readonly number[],
  weights: readonly number[],
  available: number,
  minBodyPx: number,
  bodies: Array<number | null>,
): void {
  const minBody = Number.isFinite(minBodyPx) && minBodyPx > 0 ? minBodyPx : 0;
  if (available < active.length * minBody) {
    // Места меньше, чем групп × минимум — пропорциональное сжатие по весам.
    const totalWeight = active.reduce((sum, index) => sum + (weights[index] ?? 0), 0);
    for (const index of active) {
      bodies[index] =
        totalWeight > 0
          ? (available * (weights[index] ?? 0)) / totalWeight
          : available / active.length;
    }
    return;
  }
  let remaining = available;
  let pending = [...active];
  while (pending.length > 0) {
    const totalWeight = pending.reduce((sum, index) => sum + (weights[index] ?? 0), 0);
    const below: number[] = [];
    for (const index of pending) {
      const height = (remaining * (weights[index] ?? 0)) / totalWeight;
      if (height < minBody) below.push(index);
    }
    if (below.length === 0) {
      for (const index of pending) {
        bodies[index] = (remaining * (weights[index] ?? 0)) / totalWeight;
      }
      pending = [];
      break;
    }
    for (const index of below) {
      bodies[index] = minBody;
      remaining -= minBody;
    }
    const fixed = new Set(below);
    pending = pending.filter((index) => !fixed.has(index));
  }
}

/**
 * Раскладывает высоту вкладки между группами: заголовки всех групп (включая
 * свёрнутые) и видимые разделители вычитаются из контейнера, затем
 * развёрнутые группы получают пропорцию по весам (минимум 50 px с
 * перераспределением; при нехватке — сжатие). Свёрнутые группы тел не имеют.
 */
export function distributeGroupHeights(input: LinksDistributeInput): LinksDistributeResult {
  const groups = input.groups;
  const weights = resolveGroupWeights(groups.map((group) => group.weight));
  const expanded = groups.map((group) => group.expanded);
  const splitters = splitterVisibility(expanded);
  const bodies: Array<number | null> = groups.map(() => null);

  const containerPx = Number.isFinite(input.containerPx) ? Math.max(0, input.containerPx) : 0;
  const overhead = groups.reduce(
    (sum, group) =>
      sum + (Number.isFinite(group.overheadPx) ? Math.max(0, group.overheadPx) : 0),
    0,
  );
  const visibleSplitters = splitters.filter(Boolean).length;
  const splitterPx = Number.isFinite(input.splitterPx) ? Math.max(0, input.splitterPx) : 0;
  const available = Math.max(0, containerPx - overhead - visibleSplitters * splitterPx);

  const active: number[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    if (expanded[index]) active.push(index);
  }
  if (active.length === 1) {
    bodies[active[0]!] = available;
    return { weights, bodies, splitters };
  }
  distributeWithMinimum(active, weights, available, input.minBodyPx, bodies);
  return { weights, bodies, splitters };
}

/**
 * Веса на старте перетаскивания: развёрнутые группы получают фактические
 * высоты тел, свёрнутые сохраняют настроенный вес, а группа без веса —
 * среднее уже определённых весов (если весов нет вовсе — 1). Сумма весов
 * развёрнутых групп равна их фактической сумме высот, поэтому изменение пары
 * на 1 px меняет её высоты ровно на 1 px.
 */
export function startDragWeights(
  storedWeights: readonly (number | null | undefined)[],
  expanded: readonly boolean[],
  actualHeights: readonly (number | null | undefined)[],
): number[] {
  const weights: Array<number | null> = storedWeights.map(normalizeWeight);
  for (let index = 0; index < weights.length; index += 1) {
    if (!expanded[index]) continue;
    const actual = actualHeights[index];
    const normalized = normalizeWeight(actual);
    if (normalized !== null) weights[index] = normalized;
  }
  const configured = weights.filter((weight): weight is number => weight !== null);
  const mean =
    configured.length === 0
      ? 1
      : configured.reduce((sum, weight) => sum + weight, 0) / configured.length;
  return weights.map((weight) => weight ?? mean);
}

/**
 * Границы перетаскивания пары с суммой `pairTotal`: каждая группа пары не
 * ниже минимума (50 px), а если сумма пары меньше двух минимумов — границы
 * 0…pairTotal (сжатие неизбежно). Диапазон не зависит от содержимого.
 */
export function pairDragLimits(
  pairTotal: number,
  minBodyPx: number,
): { min: number; max: number } {
  const total = Number.isFinite(pairTotal) && pairTotal > 0 ? pairTotal : 0;
  const minBody = Number.isFinite(minBodyPx) && minBodyPx > 0 ? minBodyPx : 0;
  if (total >= 2 * minBody) return { min: minBody, max: total - minBody };
  return { min: 0, max: total };
}

/**
 * Перетаскивание одной пары соседних групп: меняет только веса `index` и
 * `index + 1` с постоянной суммой пары; остальные веса не трогаются. Значение
 * прижимается к границам пары.
 */
export function applyPairDrag(
  weights: readonly number[],
  index: number,
  upperValue: number,
  minBodyPx: number = LINKS_MIN_BODY_PX,
): number[] {
  const next = [...weights];
  const upper = weights[index];
  const lower = weights[index + 1];
  if (upper === undefined || lower === undefined) return next;
  const pairTotal = upper + lower;
  const limits = pairDragLimits(pairTotal, minBodyPx);
  const raw = Number.isFinite(upperValue) ? upperValue : limits.min;
  const clamped = Math.min(limits.max, Math.max(limits.min, raw));
  next[index] = clamped;
  next[index + 1] = pairTotal - clamped;
  return next;
}
