/**
 * Юнит-тесты часов воспроизведения таймлапса (`lib/timelapse/clock.ts`,
 * волна 4 ТП aa432b2b, задача ff013396; требования d5e7d388, 61c6cce2).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  advancePlaybackClock,
  createPlaybackClock,
  restartPlaybackClock,
  type PlaybackClockConfig,
} from '../src/renderer/lib/timelapse/clock.js';

function at(year: number, month: number, day: number, hour = 0): number {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
}

const JAN1 = at(2026, 1, 1);
const JAN5 = at(2026, 1, 5);
const JAN10 = at(2026, 1, 10);

function config(overrides: Partial<PlaybackClockConfig> = {}): PlaybackClockConfig {
  return {
    range: { startMs: JAN1, endMs: JAN5 },
    scale: 'day',
    firstDayOfWeek: 1,
    speedDaysPerSec: 1,
    eventPeriods: [JAN1, JAN5],
    ...overrides,
  };
}

describe('advancePlaybackClock', () => {
  it('накапливает дробный остаток и прижимает позицию к сетке периодов', () => {
    const cfg = config({ eventPeriods: [JAN1, at(2026, 1, 2), at(2026, 1, 3), at(2026, 1, 4), JAN5] });
    let state = createPlaybackClock(JAN1);
    const step1 = advancePlaybackClock(state, 500, cfg);
    assert.equal(step1.state.positionMs, JAN1);
    assert.equal(step1.state.done, false);
    assert.equal(step1.skippedFromMs, null);
    state = step1.state;
    const step2 = advancePlaybackClock(state, 500, cfg);
    assert.equal(step2.state.positionMs, at(2026, 1, 2));
    assert.equal(step2.state.residualMs, 0);
  });

  it('скорость задаёт дни в секунду и доходит до «сегодня» с признаком done', () => {
    const cfg = config({ speedDaysPerSec: 2, eventPeriods: [] });
    const step = advancePlaybackClock(createPlaybackClock(JAN1), 1000, cfg);
    assert.equal(step.state.positionMs, at(2026, 1, 3));
    assert.equal(step.state.done, false);

    const finish = advancePlaybackClock(step.state, 2000, cfg);
    assert.equal(finish.state.positionMs, JAN5);
    assert.equal(finish.state.done, true);
    // Повторный шаг после done ничего не двигает.
    const again = advancePlaybackClock(finish.state, 500, cfg);
    assert.equal(again.state.positionMs, JAN5);
    assert.equal(again.state.done, true);
  });

  it('часы в конце диапазона сразу done', () => {
    const step = advancePlaybackClock(createPlaybackClock(JAN5), 1000, config());
    assert.equal(step.state.done, true);
    assert.equal(step.state.positionMs, JAN5);
  });

  it('нулевое/отрицательное время и скорость ничего не меняют', () => {
    const state = createPlaybackClock(JAN1);
    const zero = advancePlaybackClock(state, 0, config());
    assert.equal(zero.state.positionMs, JAN1);
    assert.equal(zero.state.done, false);
    const negative = advancePlaybackClock(state, 100, config({ speedDaysPerSec: 0 }));
    assert.equal(negative.state.positionMs, JAN1);
  });

  it('пустой промежуток больше 5 секунд на выбранной скорости проматывается к событию', () => {
    // JAN1 → JAN8: 7 дней при 1 дне/с = 7 секунд > 5 — перемотка.
    const cfg = config({
      range: { startMs: JAN1, endMs: JAN10 },
      eventPeriods: [JAN1, at(2026, 1, 8), JAN10],
    });
    const step = advancePlaybackClock(createPlaybackClock(JAN1), 16, cfg);
    assert.equal(step.state.positionMs, at(2026, 1, 8));
    assert.equal(step.state.done, false);
    assert.equal(step.skippedFromMs, JAN1);
    assert.equal(step.skippedToMs, at(2026, 1, 8));
  });

  it('промежуток ровно 5 секунд не проматывается; при меньшей скорости тот же промежуток — проматывается', () => {
    const events = [JAN1, at(2026, 1, 6), JAN10];
    // 5 дней при 1 дне/с = 5 секунд — не больше порога.
    const noSkip = advancePlaybackClock(createPlaybackClock(JAN1), 100, {
      range: { startMs: JAN1, endMs: JAN10 },
      scale: 'day',
      firstDayOfWeek: 1,
      speedDaysPerSec: 1,
      eventPeriods: events,
    });
    assert.equal(noSkip.skippedFromMs, null);
    assert.equal(noSkip.state.positionMs, JAN1);

    // 5 дней при 0.5 дне/с = 10 секунд > 5 — перемотка.
    const skipped = advancePlaybackClock(createPlaybackClock(JAN1), 100, {
      range: { startMs: JAN1, endMs: JAN10 },
      scale: 'day',
      firstDayOfWeek: 1,
      speedDaysPerSec: 0.5,
      eventPeriods: events,
    });
    assert.equal(skipped.skippedFromMs, JAN1);
    assert.equal(skipped.skippedToMs, at(2026, 1, 6));
  });

  it('промежуток до «сегодня» без следующих событий тоже проматывается', () => {
    const cfg = config({
      range: { startMs: JAN1, endMs: JAN10 },
      speedDaysPerSec: 1,
      eventPeriods: [JAN1],
    });
    const step = advancePlaybackClock(createPlaybackClock(JAN1), 16, cfg);
    assert.equal(step.state.positionMs, JAN10);
    assert.equal(step.state.done, true);
    assert.equal(step.skippedToMs, JAN10);
  });
});

describe('restartPlaybackClock', () => {
  it('ставит часы на позицию и помечает done на конце диапазона', () => {
    assert.deepEqual(restartPlaybackClock(JAN1, { startMs: JAN1, endMs: JAN5 }), {
      positionMs: JAN1,
      residualMs: 0,
      done: false,
    });
    assert.deepEqual(restartPlaybackClock(JAN5, { startMs: JAN1, endMs: JAN5 }), {
      positionMs: JAN5,
      residualMs: 0,
      done: true,
    });
  });
});
