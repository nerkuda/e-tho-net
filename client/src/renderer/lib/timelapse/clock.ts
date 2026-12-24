/**
 * Часы воспроизведения таймлапса (волна 4 ТП aa432b2b, задача ff013396;
 * требования d5e7d388, 61c6cce2, a1f8ad49).
 *
 * Чистая модель без таймеров и DOM: на каждом шаге `advancePlaybackClock`
 * двигает позицию на `speedDaysPerSec` дней за секунду реального времени,
 * прижимает к границе «сегодня» (остановка — `done`) и проматывает пустые
 * промежутки: если до следующего события картинки на выбранной скорости
 * больше `GAP_SKIP_SECONDS` (5 с), позиция прыгает к ближайшему событию
 * (или к «сегодня») с признаком `skipped` — экран показывает плашку
 * «Перемотка…» (`SKIP_PLATE_MS`).
 *
 * Позиция всегда — начало периода масштаба (как у ползунка полосы времени);
 * дробный остаток копится в `residualMs`, чтобы скорость меньше периода за
 * кадр не терялась.
 */

import {
  clampPosition,
  DAY_MS,
  GAP_SKIP_SECONDS,
  gapPlaybackSeconds,
  type TimeRange,
  type TimelapseScale,
} from './time-strip.js';

/** Состояние часов воспроизведения. */
export interface PlaybackClockState {
  /** Текущая позиция — начало периода масштаба. */
  positionMs: number;
  /** Накопленный дробный остаток продвижения (мс шкалы). */
  residualMs: number;
  /** Достигнута позиция «сегодня» — воспроизведение остановлено. */
  done: boolean;
}

/** Параметры шага часов. */
export interface PlaybackClockConfig {
  range: TimeRange;
  scale: TimelapseScale;
  firstDayOfWeek: number;
  speedDaysPerSec: number;
  /** Отсортированные начала периодов событий истории (см. `eventPeriods`). */
  eventPeriods: readonly number[];
}

/** Результат шага часов. */
export interface PlaybackClockStep {
  state: PlaybackClockState;
  /** Промежуток был проматован за один шаг: от и до (мс шкалы). */
  skippedFromMs: number | null;
  skippedToMs: number | null;
}

/** Создать часы в позиции `positionMs` (обычно — текущая позиция ползунка). */
export function createPlaybackClock(positionMs: number, done = false): PlaybackClockState {
  return { positionMs, residualMs: 0, done };
}

/**
 * Ближайшее событие строго после `positionMs` (или `null`).
 * Локальная копия бинарного поиска, чтобы часы не зависели от проекции.
 */
function nextEventAfter(eventPeriods: readonly number[], positionMs: number): number | null {
  let lo = 0;
  let hi = eventPeriods.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (eventPeriods[mid]! <= positionMs) lo = mid + 1;
    else hi = mid;
  }
  return lo < eventPeriods.length ? eventPeriods[lo]! : null;
}

/**
 * Один шаг часов на `elapsedMs` реального времени (мс). Возвращает новое
 * состояние и сведения о проматывании промежутка для плашки «Перемотка…».
 */
export function advancePlaybackClock(
  state: PlaybackClockState,
  elapsedMs: number,
  config: PlaybackClockConfig,
): PlaybackClockStep {
  const { range, scale, firstDayOfWeek: fdw, speedDaysPerSec, eventPeriods } = config;
  if (state.done || state.positionMs >= range.endMs) {
    return {
      state: { ...state, positionMs: range.endMs, residualMs: 0, done: true },
      skippedFromMs: null,
      skippedToMs: null,
    };
  }
  if (!(speedDaysPerSec > 0) || !(elapsedMs > 0)) {
    return { state: { ...state }, skippedFromMs: null, skippedToMs: null };
  }

  // Пустой промежуток: до следующего события (или до «сегодня») дольше
  // порога на выбранной скорости — проматываем его целиком (d5e7d388).
  const nextEvent = nextEventAfter(eventPeriods, state.positionMs);
  const gapTarget =
    nextEvent !== null && nextEvent < range.endMs ? nextEvent : range.endMs;
  const gapMs = Math.max(0, gapTarget - state.positionMs);
  if (gapMs > 0 && shouldSkipGapSafe(gapMs, speedDaysPerSec)) {
    const target = nextEvent !== null && nextEvent < range.endMs ? nextEvent : range.endMs;
    const done = target >= range.endMs;
    return {
      state: { positionMs: target, residualMs: 0, done },
      skippedFromMs: state.positionMs,
      skippedToMs: target,
    };
  }

  const deltaMs = elapsedMs * (speedDaysPerSec * DAY_MS) / 1000;
  const rawNext = state.positionMs + state.residualMs + deltaMs;
  if (rawNext >= range.endMs) {
    return {
      state: { positionMs: range.endMs, residualMs: 0, done: true },
      skippedFromMs: null,
      skippedToMs: null,
    };
  }
  const snapped = clampPosition(rawNext, range, scale, fdw);
  return {
    state: { positionMs: snapped, residualMs: rawNext - snapped, done: snapped >= range.endMs },
    skippedFromMs: null,
    skippedToMs: null,
  };
}

/** Обёртка `shouldSkipGap` с явным порогом (без дублирования константы). */
function shouldSkipGapSafe(gapMs: number, speedDaysPerSec: number): boolean {
  return gapPlaybackSeconds(gapMs, speedDaysPerSec) > GAP_SKIP_SECONDS;
}

/**
 * Позиция после ручного перехода во время воспроизведения: ручной переход
 * останавливает воспроизведение (экран), поэтому часы продолжают с новой
 * позиции при следующем «Старте».
 */
export function restartPlaybackClock(positionMs: number, range: TimeRange): PlaybackClockState {
  return { positionMs, residualMs: 0, done: positionMs >= range.endMs };
}
