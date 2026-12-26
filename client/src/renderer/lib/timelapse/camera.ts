/**
 * Политика камеры таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 53d4c2d1, fc340a40, 094c58ee; ревизия 24.12.2026 по приёмке заказчика,
 * ошибка 24bd993c — движок force-graph, вписывание через centerAt/zoom).
 *
 * Правила:
 *  - во время воспроизведения камера сама вписывает всю отображаемую сеть
 *    при изменении её состава (53d4c2d1); статичные кадры камеру не дёргают;
 *  - плавный дот вписывания не перезапускается поверх предыдущего: новый
 *    запрос во время идущего дота откладывается до его окончания и сливается
 *    в один отложенный дот (ревизия 8, 26.12.2026, ошибка 24bd993c);
 *  - на паузе масштаб свободный — камера не двигается (fc340a40);
 *  - после ручного перехода (ползунок, дата, поиск-перенос) камера остаётся
 *    как была; вписывание — только если в поле зрения не осталось ни одной
 *    мысли (fc340a40);
 *  - выбор мысли в поиске на наличном моменте — камера плавно наводится на
 *    мысль: она в центре, а масштаб вмещает мысль и её непосредственно
 *    связанных соседей (094c58ee; ревизия 9, ошибка 24bd993c).
 *
 * Модуль чистый: решения — функции над числами/флагами, адаптер движка лишь
 * исполняет их.
 */

import { CLOUD_FULL_MIN_PX } from './layout.js';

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
  /**
   * Изменился ли состав/видимость мыслей или связей кадра (по умолчанию true —
   * событие считается значимым, как раньше). `false` на `play-frame` —
   * статичный кадр воспроизведения, камеру не дёргаем (ревизия 8).
   */
  contentChanged?: boolean;
}

/**
 * Решение камеры: вписать ли всю видимую сеть (`fit`) или оставить вид (`keep`).
 */
export function cameraActionFor(input: CameraPolicyInput): CameraAction {
  if (input.kind === 'play-frame') {
    // Статичный кадр воспроизведения не повод трогать камеру: вписываем при
    // изменении состава/видимости (ревизия 8, 26.12.2026, ошибка 24bd993c).
    return input.contentChanged === false ? 'keep' : 'fit';
  }
  if (input.playing) return 'fit';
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
  /** Длительность плавного перелёта, мс (по умолчанию {@link FOCUS_FLIGHT_MS}). */
  durationMs?: number;
  /** Верхняя граница масштаба приближения к найденной мысли. */
  zoomScale?: number;
}

/** Масштаб приближения к найденной мысли по умолчанию (верхняя граница). */
export const SEARCH_ZOOM_SCALE = 3;

/** Длительность плавного перелёта камеры к найденной мысли из поиска, мс. */
export const FOCUS_FLIGHT_MS = 450;

/** Длительность плавного «дота» камеры при воспроизведении, мс. */
export const FIT_DOT_MS = 220;

/** Состояние плавного «дота» камеры (однократное наведение без наложений). */
export interface FitDotState {
  /** Момент окончания идущего дота (performance.now), 0 — дот не идёт. */
  untilMs: number;
  /** Есть отложенный запрос вписать сеть — стартует после идущего дота. */
  pending: boolean;
}

/** Исходное состояние дота: камера свободна. */
export const IDLE_FIT_DOT: FitDotState = { untilMs: 0, pending: false };

/** Решение по запросу вписывания: стартовать дот, отложить или вписать сразу. */
export type FitDotDecision = 'start' | 'queue' | 'immediate' | 'idle';

/** Переход состояния дота при запросе вписывания. */
export interface FitDotTransition {
  state: FitDotState;
  decision: FitDotDecision;
}

/**
 * Запрос вписать сеть. Идёт дот (`untilMs > nowMs`) — запрос копится в
 * `pending` и НЕ перезапускает текущий дот; камера свободна — стартует новый
 * дот `durationMs`; анимация не нужна (пауза/ручной переход) — вписываем сразу
 * и состояние сбрасываем. Чистая функция (ревизия 8, ошибка 24bd993c).
 */
export function fitDotRequest(
  state: FitDotState,
  nowMs: number,
  animated: boolean,
  durationMs = FIT_DOT_MS,
): FitDotTransition {
  if (!animated || durationMs <= 0) {
    return { state: IDLE_FIT_DOT, decision: 'immediate' };
  }
  if (state.untilMs > nowMs) {
    return { state: { untilMs: state.untilMs, pending: true }, decision: 'queue' };
  }
  return { state: { untilMs: nowMs + durationMs, pending: false }, decision: 'start' };
}

/**
 * Тик цикла кадров: если дот истёк и есть отложенный запрос — стартует один
 * дот до текущего bbox; иначе состояние не меняется. Чистая функция
 * (ревизия 8, ошибка 24bd993c).
 */
export function fitDotDue(
  state: FitDotState,
  nowMs: number,
  durationMs = FIT_DOT_MS,
): FitDotTransition {
  if (!state.pending || state.untilMs > nowMs) {
    return { state, decision: 'idle' };
  }
  return { state: { untilMs: nowMs + durationMs, pending: false }, decision: 'start' };
}

/** Доля поля зрения, которую занимает вписанная сеть (запас по краям). */
export const FIT_VIEW_PADDING = 0.9;

/**
 * Порог отслеживания вида при активной демо-пачке (волна 12, замечание
 * заказчика, ff013396): относительное расхождение масштаба, при котором
 * камера ещё не трогается. Ниже порога изменение незаметно.
 */
export const FIT_TRACK_ZOOM_EPSILON = 0.002;

/** Порог сдвига центра при отслеживании демо-пачки, CSS px. */
export const FIT_TRACK_SHIFT_PX = 0.5;

/**
 * Постоянная времени плавного приближения камеры при ведении за демо-пачкой,
 * мс (волна 12, ff013396): отдаление (bbox расширился) применяется сразу — мысли
 * не выходят за кадр; приближение (укладка сжалась) — плавно, чтобы камера не
 * дёргалась резким скачком масштаба.
 */
export const FIT_TRACK_ZOOM_IN_MS = 240;

/** Текущий вид камеры: центр в графовых координатах и масштаб. */
export interface CameraViewState {
  cx: number;
  cy: number;
  zoom: number;
}

/** Необязательные пороги {@link fitTrackNeeded}. */
export interface FitTrackOptions {
  /** Относительное расхождение масштаба (по умолчанию {@link FIT_TRACK_ZOOM_EPSILON}). */
  zoomEpsilon?: number;
  /** Сдвиг центра на экране, CSS px (по умолчанию {@link FIT_TRACK_SHIFT_PX}). */
  shiftPx?: number;
}

/**
 * Нужно ли обновить камеру под целевой вид вписывания (ведение за демо-пачкой,
 * волна 12, ff013396): масштаб расходится больше `zoomEpsilon` или центр bbox
 * сместился на экране больше `shiftPx`. Некорректные числа — не трогаем
 * камеру. Чистая функция.
 */
export function fitTrackNeeded(
  current: CameraViewState,
  target: FitView,
  options: FitTrackOptions = {},
): boolean {
  const values = [current.cx, current.cy, current.zoom, target.cx, target.cy, target.zoom];
  if (!values.every((value) => Number.isFinite(value))) return false;
  if (!(current.zoom > 0) || !(target.zoom > 0)) return false;
  const zoomEpsilon = options.zoomEpsilon ?? FIT_TRACK_ZOOM_EPSILON;
  const shiftPx = options.shiftPx ?? FIT_TRACK_SHIFT_PX;
  const zoomRel = Math.abs(target.zoom - current.zoom) / Math.max(current.zoom, target.zoom);
  if (zoomRel > zoomEpsilon) return true;
  const shift = Math.hypot(
    (target.cx - current.cx) * current.zoom,
    (target.cy - current.cy) * current.zoom,
  );
  return shift > shiftPx;
}

/** Параметры шага масштаба при ведении камеры за демо-пачкой. */
export interface FitTrackZoomOptions {
  /**
   * Разрешено ли приближение (идёт показ пачки): `false` — камера только
   * отдаляется (перелёт: кадр остаётся не уже bbox, мысли не выходят за край).
   */
  allowZoomIn?: boolean;
  /** Шаг времени кадра, мс; без него приближение не применяется. */
  dtMs?: number;
  /** Постоянная времени приближения, мс (по умолчанию {@link FIT_TRACK_ZOOM_IN_MS}). */
  zoomInMs?: number;
}

/**
 * Следующий масштаб при ведении камеры за демо-пачкой (волна 12, ff013396):
 * цель шире текущего кадра (`targetZoom <= currentZoom`) — отдаляемся сразу,
 * чтобы мысли пачки не вышли за край; цель уже — приближаемся плавно
 * (экспонента с постоянной `zoomInMs`) и только если `allowZoomIn` (показ
 * пачки); на перелёте масштаб не уменьшаем. Некорректные числа — текущий
 * масштаб. Чистая функция.
 */
export function fitTrackZoom(
  currentZoom: number,
  targetZoom: number,
  options: FitTrackZoomOptions = {},
): number {
  if (!Number.isFinite(currentZoom) || !Number.isFinite(targetZoom)) return currentZoom;
  if (!(currentZoom > 0) || !(targetZoom > 0)) return currentZoom;
  if (targetZoom <= currentZoom) return targetZoom;
  if (options.allowZoomIn !== true) return currentZoom;
  const tau = options.zoomInMs ?? FIT_TRACK_ZOOM_IN_MS;
  const dt = options.dtMs ?? 0;
  if (!(tau > 0) || !(dt > 0)) return currentZoom;
  return currentZoom + (targetZoom - currentZoom) * (1 - Math.exp(-dt / tau));
}

/**
 * Минимальный размах рамки вписывания в графовых единицах (ревизия 24.12.2026,
 * ошибка 24bd993c): одна мысль (облачко ~56 ед.) не даёт экстремального зума,
 * а большая сеть вписывается по фактическому bbox — камера подстраивается под
 * количество объектов.
 */
export const MIN_FIT_SPAN = 420;

/**
 * Минимальный размах рамки при наведении на мысль из поиска: одна мысль без
 * соседей не должна давать экстремального приближения, а её облачко целиком
 * помещается в кадр (волна 9).
 */
export const FOCUS_MIN_SPAN = 220;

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

/** Вход наведения камеры на мысль из поиска (центр — выбранная мысль). */
export interface FocusViewOptions extends FitViewOptions {
  /** X выбранной мысли — центр поля зрения (графовые единицы). */
  centerX: number;
  /** Y выбранной мысли — центр поля зрения (графовые единицы). */
  centerY: number;
  /**
   * Ширина выбранной мысли в графовых единицах. Нижняя граница масштаба
   * поднимается до `CLOUD_FULL_MIN_PX / focusWidth`, чтобы облачко найденной
   * мысли было в полном профиле детализации (волна 9, ошибка 24bd993c).
   */
  focusWidth?: number;
}

/**
 * Навести камеру на мысль: центр — сама мысль (`centerX`/`centerY`), масштаб
 * вмещает bbox мысли и её непосредственных соседей; размах не меньше
 * `minSpan` (по умолчанию {@link FOCUS_MIN_SPAN}), масштаб ограничен
 * `minZoom..maxZoom` и нижней границей полного профиля облачка выбранной
 * мысли (`focusWidth`). `null` — наводить не на что.
 */
export function focusViewFor(bounds: VisibleBounds, options: FocusViewOptions): FitView | null {
  if (bounds.count <= 0) return null;
  const { width, height, centerX, centerY } = options;
  if (!Number.isFinite(centerX) || !Number.isFinite(centerY)) return null;
  if (!(width > 0) || !(height > 0)) return null;
  const minSpan = options.minSpan ?? FOCUS_MIN_SPAN;
  const padding = options.padding ?? FIT_VIEW_PADDING;
  const halfX = Math.max(centerX - bounds.minX, bounds.maxX - centerX);
  const halfY = Math.max(centerY - bounds.minY, bounds.maxY - centerY);
  const spanX = Math.max(2 * halfX, minSpan);
  const spanY = Math.max(2 * halfY, minSpan);
  let zoom = Math.min((width * padding) / spanX, (height * padding) / spanY);
  if (!Number.isFinite(zoom) || zoom <= 0) return null;
  const minZoom = options.minZoom ?? 0.02;
  const maxZoom = options.maxZoom ?? 4;
  const detailMinZoom =
    options.focusWidth !== undefined && options.focusWidth > 0
      ? CLOUD_FULL_MIN_PX / options.focusWidth
      : 0;
  zoom = Math.min(maxZoom, Math.max(minZoom, detailMinZoom, zoom));
  return { cx: centerX, cy: centerY, zoom };
}

/**
 * Параметры наведения камеры на мысль: плавный перелёт (волна 9, ошибка
 * 24bd993c); при необходимости `durationMs: 0` — без анимации.
 */
export function focusCameraOptions(
  overrides: FocusCameraOptions = {},
): Required<FocusCameraOptions> {
  return {
    durationMs: overrides.durationMs ?? FOCUS_FLIGHT_MS,
    zoomScale: overrides.zoomScale ?? SEARCH_ZOOM_SCALE,
  };
}
