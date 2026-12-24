/**
 * Политика камеры таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 53d4c2d1, fc340a40, 094c58ee; ревизия 24.12.2026 по приёмке заказчика,
 * ошибка 24bd993c — движок force-graph, вписывание через centerAt/zoom).
 *
 * Правила:
 *  - во время воспроизведения камера сама вписывает всю отображаемую сеть
 *    (53d4c2d1);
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
  /** Целевой масштаб приближения (множитель зума force-graph). */
  zoomScale?: number;
}

/** Масштаб приближения к найденной мысли по умолчанию. */
export const SEARCH_ZOOM_SCALE = 3;

/** Длительность плавного «дота» камеры при воспроизведении, мс. */
export const FIT_DOT_MS = 220;

/** Доля поля зрения, которую занимает вписанная сеть (запас по краям). */
export const FIT_VIEW_PADDING = 0.9;

/**
 * Минимальный размах рамки вписывания в графовых единицах (ревизия 24.12.2026,
 * ошибка 24bd993c): одна мысль (облачко ~56 ед.) не даёт экстремального зума,
 * а большая сеть вписывается по фактическому bbox — камера подстраивается под
 * количество объектов.
 */
export const MIN_FIT_SPAN = 420;

/** Прямоугольник видимых мыслей в графовых координатах. */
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
 * координат `[x0, y0, x1, y1, …]`; `isVisible(i)` — участвует ли мысль `i` в
 * кадре. `null` — нет ни одной видимой.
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

/** Вход вписывания сети в поле зрения движка. */
export interface FitViewOptions {
  /** Ширина поля зрения, CSS px. */
  width: number;
  /** Высота поля зрения, CSS px. */
  height: number;
  /** Минимальный размах рамки, графовые единицы (по умолчанию {@link MIN_FIT_SPAN}). */
  minSpan?: number;
  /** Доля поля, занятая сетью (по умолчанию {@link FIT_VIEW_PADDING}). */
  padding?: number;
  /** Нижняя граница масштаба. */
  minZoom?: number;
  /** Верхняя граница масштаба вписывания. */
  maxZoom?: number;
}

/** Команда камеры движка: центр в графовых координатах и масштаб. */
export interface FitView {
  cx: number;
  cy: number;
  zoom: number;
}

/**
 * Вписать bbox видимых мыслей в поле зрения (движок force-graph: `centerAt` +
 * `zoom`): центр рамки — центр bbox, масштаб — по меньшей стороне с полем,
 * размах не меньше `minSpan` (одна мысль не даёт безграничного зума), масштаб
 * ограничен `minZoom..maxZoom`. `null` — вписывать нечего.
 */
export function fitViewFor(bounds: VisibleBounds, options: FitViewOptions): FitView | null {
  if (bounds.count <= 0) return null;
  const { width, height } = options;
  if (!(width > 0) || !(height > 0)) return null;
  const minSpan = options.minSpan ?? MIN_FIT_SPAN;
  const padding = options.padding ?? FIT_VIEW_PADDING;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const spanX = Math.max(bounds.maxX - bounds.minX, minSpan);
  const spanY = Math.max(bounds.maxY - bounds.minY, minSpan);
  let zoom = Math.min((width * padding) / spanX, (height * padding) / spanY);
  if (!Number.isFinite(zoom) || zoom <= 0) return null;
  const minZoom = options.minZoom ?? 0.02;
  const maxZoom = options.maxZoom ?? 4;
  zoom = Math.min(maxZoom, Math.max(minZoom, zoom));
  return { cx, cy, zoom };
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
