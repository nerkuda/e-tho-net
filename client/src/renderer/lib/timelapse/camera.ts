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
