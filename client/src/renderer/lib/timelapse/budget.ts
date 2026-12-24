/**
 * Метрики производительности таймлапса (волна 4 ТП aa432b2b, задача ff013396;
 * требования b08948d0, 97be1611; ревизия 24.12.2026 по приёмке заказчика,
 * ошибка 24bd993c).
 *
 * Пользовательских предупреждений о медленности нет: замеры открытия вида и
 * среднего fps воспроизведения остаются внутренними метриками (стенд,
 * `metrics()`, data-атрибуты) — предупреждение «медленнее бюджета» и кнопка
 * «Сузить отбор» убраны из UI решением заказчика. Ориентиры ниже — пороги
 * внутреннего контроля, а не сообщение пользователю; пересмотрены по факту
 * замера стенда (ревизия b08948d0).
 *
 * Единственное пользовательское уведомление в области движка — отсутствие
 * WebGL2 (`detectWebGL2`): без него вида нет, поэтому холст показывает
 * сообщение и остаётся пустым (97be1611, уточнено 24.12.2026).
 */

/** Ориентир времени открытия до первого кадра, мс (b08948d0, ревизия 24.12.2026). */
export const TIMELAPSE_OPEN_BUDGET_MS = 2000;

/** Окно замера среднего fps воспроизведения, мс (b08948d0). */
export const TIMELAPSE_FPS_WINDOW_MS = 5000;

/** Ориентир минимального среднего fps воспроизведения (b08948d0, ревизия 24.12.2026). */
export const TIMELAPSE_MIN_FPS = 24;

/** Средний fps по числу кадров и длительности окна, мс. */
export function averageFps(frameCount: number, elapsedMs: number): number | null {
  if (!(elapsedMs > 0) || frameCount <= 0) return null;
  return frameCount / (elapsedMs / 1000);
}

/** Проверка наличия WebGL2 в среде рендерера (без исключений наружу). */
export function detectWebGL2(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');
    return context !== null;
  } catch {
    return false;
  }
}

/** Трекер окна замера fps первых 5 секунд воспроизведения. */
export interface FpsWindow {
  startedAtMs: number;
  lastFrameMs: number;
  frames: number;
  elapsedMs: number;
  complete: boolean;
}

/** Начать окно замера fps с момента `nowMs` (старт воспроизведения). */
export function startFpsWindow(nowMs: number): FpsWindow {
  return { startedAtMs: nowMs, lastFrameMs: nowMs, frames: 0, elapsedMs: 0, complete: false };
}

/** Учесть кадр в момент `nowMs`; окно закрывается по достижении 5 с. */
export function recordFpsFrame(window: FpsWindow, nowMs: number): FpsWindow {
  if (window.complete) return window;
  const delta = Math.max(0, nowMs - window.lastFrameMs);
  const elapsedMs = window.elapsedMs + delta;
  const frames = window.frames + 1;
  const complete = elapsedMs >= TIMELAPSE_FPS_WINDOW_MS;
  return { ...window, lastFrameMs: nowMs, frames, elapsedMs, complete };
}

/** Итоговый средний fps окна (∞/большое — окно полное, малый интервал). */
export function fpsWindowAverage(window: FpsWindow): number | null {
  if (!window.complete) return null;
  return averageFps(window.frames, window.elapsedMs);
}
