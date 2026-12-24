/**
 * Политика камеры таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 53d4c2d1, fc340a40, 094c58ee).
 *
 * Правила:
 *  - во время воспроизведения камера сама вписывает всю отображаемую сеть,
 *    даже если облачка превращаются в точки (53d4c2d1);
 *  - на паузе масштаб свободный — камера не двигается (fc340a40);
 *  - после ручного перехода (ползунок, дата, поиск-перенос) камера остаётся
 *    как была; вписывание — только если в поле зрения не осталось ни одной
 *    мысли (fc340a40);
 *  - выбор мысли в поиске на наличном моменте — камера наводится на мысль
 *    (094c58ee).
 *
 * Модуль чистый: решения — функции над числами/флагами, адаптер движка лишь
 * исполняет их.
 */

/** Вид события, меняющего кадр/позицию. */
export type CameraEventKind =
  | 'play-frame'
  | 'pause'
  | 'manual-jump'
  | 'filter-change'
  | 'live-update';

/** Команда камеры, которую исполняет адаптер. */
export type CameraAction = 'fit' | 'keep';

/** Вход политики камеры. */
export interface CameraPolicyInput {
  kind: CameraEventKind;
  /** Идёт ли воспроизведение в момент события. */
  playing: boolean;
  /** Сколько мыслей видно на новом кадре. */
  visibleNodeCount: number;
  /** Сколько мыслей кадра попадает в текущее поле зрения. */
  nodesInViewCount: number;
}

/**
 * Решение камеры: вписать ли всю видимую сеть (`fit`) или оставить вид (`keep`).
 */
export function cameraActionFor(input: CameraPolicyInput): CameraAction {
  if (input.playing || input.kind === 'play-frame') return 'fit';
  if (input.kind === 'manual-jump') {
    // В поле зрения не осталось ни одной мысли — вписываем сеть (fc340a40).
    return input.visibleNodeCount > 0 && input.nodesInViewCount === 0 ? 'fit' : 'keep';
  }
  // Пауза, смена отбора, живое обновление на паузе: вид не трогаем.
  return 'keep';
}

/**
 * Попадает ли точка (в координатах экрана) в прямоугольник поля зрения.
 * Используется адаптером для подсчёта мыслей кадра в поле зрения.
 */
export function pointInView(
  x: number,
  y: number,
  width: number,
  height: number,
  margin = 0,
): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -margin &&
    y >= -margin &&
    x <= width + margin &&
    y <= height + margin
  );
}

/** Параметры камеры при наведении на мысль из поиска. */
export interface FocusCameraOptions {
  /** Длительность перелёта, мс (по умолчанию без анимации — 0). */
  durationMs?: number;
  /** Целевой масштаб приближения (в cosmos — множитель зума). */
  zoomScale?: number;
}

/** Масштаб приближения к найденной мысли по умолчанию. */
export const SEARCH_ZOOM_SCALE = 3;

/**
 * Минимальный размах рамки вписывания — доля стороны пространства cosmos
 * (ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c): вписывание идёт
 * по фактическому bbox видимых мыслей, но рамка не сжимается меньше этой
 * доли — одна мысль не даёт экстремального зума, а тысяча вписывается как
 * тысяча (камера подстраивается под количество объектов).
 */
export const MIN_FIT_SPAN_RATIO = 0.08;

/** Длительность плавного «дота» камеры при воспроизведении, мс. */
export const FIT_DOT_MS = 220;

/** Прямоугольник видимых мыслей в координатах пространства cosmos. */
export interface VisibleBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Число видимых мыслей с конечными координатами. */
  count: number;
}

/**
 * Фактический bbox видимых мыслей кадра: `positions` — плоский массив
 * координат пространства cosmos `[x0, y0, x1, y1, …]`; `isVisible(i)` —
 * участвует ли мысль `i` в кадре. `null` — нет ни одной видимой.
 */
export function visibleBounds(
  positions: ArrayLike<number>,
  isVisible: (index: number) => boolean,
): VisibleBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (let i = 0; i < positions.length / 2; i += 1) {
    if (!isVisible(i)) continue;
    const x = positions[i * 2] ?? Number.NaN;
    const y = positions[i * 2 + 1] ?? Number.NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    count += 1;
  }
  if (count === 0) return null;
  return { minX, minY, maxX, maxY, count };
}

/**
 * Рамка вписывания `[x0, y0, x1, y1]` для `fitViewByPointPositions`: bbox с
 * полем; размах не меньше `spaceSize * minSpanRatio` — для одной мысли и
 * малого облака точка не улетает в экстремальный зум, для тысячи — вся сеть.
 */
export function fitRectFor(
  bounds: VisibleBounds,
  spaceSize: number,
  minSpanRatio = MIN_FIT_SPAN_RATIO,
): [number, number, number, number] {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const minSpan = spaceSize * minSpanRatio;
  const span = Math.max(width, height, minSpan);
  const half = (span / 2) * 1.08;
  return [cx - half, cy - half, cx + half, cy + half];
}

/**
 * Параметры наведения камеры на мысль: без анимации (пауза — переходы без
 * анимации, eaea1293).
 */
export function focusCameraOptions(
  overrides: FocusCameraOptions = {},
): Required<FocusCameraOptions> {
  return {
    durationMs: overrides.durationMs ?? 0,
    zoomScale: overrides.zoomScale ?? SEARCH_ZOOM_SCALE,
  };
}
