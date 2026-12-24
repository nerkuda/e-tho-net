/**
 * Бюджет производительности таймлапса (волна 4 ТП aa432b2b, задача ff013396;
 * требования b08948d0, 97be1611).
 *
 * Порог «сверх бюджета»: время открытия вида до первого воспроизводимого
 * кадра больше 1 с ИЛИ средний fps воспроизведения за первые 5 с ниже 30.
 * Отсутствие WebGL2 идёт тем же путём предупреждения (сеть показывается
 * целиком — движок в этом случае недоступен, холст остаётся с подсказкой).
 * Предупреждение сопровождается предложением сузить отбор.
 */

/** Предел времени открытия до первого кадра, мс (b08948d0). */
export const TIMELAPSE_OPEN_BUDGET_MS = 1000;

/** Окно замера среднего fps воспроизведения, мс (b08948d0). */
export const TIMELAPSE_FPS_WINDOW_MS = 5000;

/** Минимальный средний fps воспроизведения (b08948d0). */
export const TIMELAPSE_MIN_FPS = 30;

/** Причина предупреждения «сверх бюджета»/`null` — в бюджете. */
export type OverBudgetReason = 'no-webgl2' | 'open' | 'fps' | null;

/** Замер для решения о предупреждении. */
export interface BudgetSample {
  /** Есть ли WebGL2 (движок cosmos.gl требует WebGL2). */
  webgl2: boolean;
  /** Время открытия до первого воспроизводимого кадра, мс. */
  openMs: number;
  /** Средний fps за окно замера; `null` — окно ещё не набрано. */
  avgFps: number | null;
}

/** Средний fps по числу кадров и длительности окна, мс. */
export function averageFps(frameCount: number, elapsedMs: number): number | null {
  if (!(elapsedMs > 0) || frameCount <= 0) return null;
  return frameCount / (elapsedMs / 1000);
}

/**
 * Решение о предупреждении: отсутствие WebGL2 → `no-webgl2`; открытие дольше
 * 1 с → `open`; средний fps за первые 5 с ниже 30 → `fps`; иначе `null`.
 */
export function overBudgetReason(sample: BudgetSample): OverBudgetReason {
  if (!sample.webgl2) return 'no-webgl2';
  if (sample.openMs > TIMELAPSE_OPEN_BUDGET_MS) return 'open';
  if (sample.avgFps !== null && sample.avgFps < TIMELAPSE_MIN_FPS) return 'fps';
  return null;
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
