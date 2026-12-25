/**
 * Юнит-тесты общего источника «сегодня» (`lib/today.ts`, задача 8c67e1ef,
 * волна 8 ТП «Таймлапс сети» aa432b2b): пересчёт при смене календарных суток
 * по локальному времени, таймер до полуночи и сверка при чтении (страховка от
 * сна), уведомление подписчиков, отписка и очистка.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createDayClock,
  localDayAt,
  msUntilNextLocalMidnight,
} from '../src/renderer/lib/today.js';

/** Локальный момент в поясе наблюдателя. */
function localMs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

interface FakeTimer {
  at: number;
  handler: () => void;
  cancelled: boolean;
}

/** Подменное окружение: управляемое «сейчас» и управляемые таймеры. */
function fakeEnv(startMs: number): {
  now: () => number;
  setNow: (ms: number) => void;
  setTimer: (handler: () => void, delayMs: number) => unknown;
  clearTimer: (timer: unknown) => void;
  timers: FakeTimer[];
  fireDue: () => number;
} {
  let current = startMs;
  const timers: FakeTimer[] = [];
  return {
    now: () => current,
    setNow: (ms: number): void => {
      current = ms;
    },
    setTimer: (handler, delayMs): unknown => {
      const timer: FakeTimer = { at: current + delayMs, handler, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer: unknown): void => {
      const entry = timer as FakeTimer;
      if (entry !== undefined && entry !== null) entry.cancelled = true;
    },
    timers,
    fireDue: (): number => {
      let fired = 0;
      for (const timer of [...timers]) {
        if (!timer.cancelled && timer.at <= current) {
          timer.cancelled = true;
          timer.handler();
          fired += 1;
        }
      }
      return fired;
    },
  };
}

describe('today: msUntilNextLocalMidnight / localDayAt', () => {
  it('считает миллисекунды до ближайшей локальной полуночи', () => {
    assert.equal(msUntilNextLocalMidnight(localMs(2026, 12, 25, 23, 59, 0)), 60_000);
    assert.equal(msUntilNextLocalMidnight(localMs(2026, 12, 25, 23, 59, 59)), 1000);
    assert.equal(msUntilNextLocalMidnight(localMs(2026, 12, 25, 0, 0, 0)), 86_400_000);
  });

  it('локальная дата момента — YYYY-MM-DD (невалидный момент — пусто)', () => {
    assert.equal(localDayAt(localMs(2026, 12, 25, 23, 59, 59)), '2026-12-25');
    assert.equal(localDayAt(localMs(2026, 12, 26, 0, 0, 0)), '2026-12-26');
    assert.equal(localDayAt(Number.NaN), '');
  });
});

describe('today: пересчёт при смене суток', () => {
  it('таймер до полуночи двигает «сегодня» и уведомляет подписчика', () => {
    const env = fakeEnv(localMs(2026, 12, 25, 23, 59, 0));
    const clock = createDayClock({
      now: env.now,
      setTimer: env.setTimer,
      clearTimer: env.clearTimer,
    });
    const seen: Array<{ today: string; nowMs: number }> = [];
    const unsubscribe = clock.subscribe((today, nowMs) => {
      seen.push({ today, nowMs });
    });
    assert.equal(clock.today(), '2026-12-25');
    assert.equal(env.timers.length, 1, 'подписка планирует таймер до полуночи');
    assert.equal(env.timers[0]!.at - localMs(2026, 12, 25, 23, 59, 0) > 60_000, true);

    // До полуночи таймер ещё не срабатывает, день прежний.
    env.setNow(localMs(2026, 12, 25, 23, 59, 59));
    assert.equal(env.fireDue(), 0);
    assert.equal(clock.today(), '2026-12-25');
    assert.equal(seen.length, 0);

    // Полночь: срабатывает таймер, «сегодня» — новый день, подписчик уведомлён
    // один раз, таймер перепланирован на следующие сутки.
    env.setNow(localMs(2026, 12, 26, 0, 0, 1));
    assert.equal(env.fireDue(), 1);
    assert.equal(clock.today(), '2026-12-26');
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.today, '2026-12-26');
    assert.equal(seen[0]!.nowMs, localMs(2026, 12, 26, 0, 0, 1));
    assert.equal(env.timers.length, 2, 'после срабатывания таймер перепланирован');
    assert.equal(env.timers[1]!.cancelled, false);
    assert.equal(env.timers[1]!.at, localMs(2026, 12, 27, 0, 0, 0) + 25);

    unsubscribe();
    assert.equal(clock.hasTimer(), false, 'без подписчиков таймер снят');
    env.setNow(localMs(2026, 12, 27, 12, 0, 0));
    clock.nowMs();
    assert.equal(seen.length, 1, 'отписанный подписчик не получает уведомлений');
  });

  it('сверка при чтении ловит смену суток после сна (таймер не успел)', () => {
    const env = fakeEnv(localMs(2026, 12, 25, 22, 0, 0));
    const clock = createDayClock({
      now: env.now,
      setTimer: env.setTimer,
      clearTimer: env.clearTimer,
    });
    const days: string[] = [];
    clock.subscribe((today) => {
      days.push(today);
    });
    assert.equal(clock.today(), '2026-12-25');

    // Система «спала» 4 часа: таймер не сработал, острые часы показывают 26-е.
    env.setNow(localMs(2026, 12, 26, 2, 0, 0));
    assert.equal(clock.nowMs(), localMs(2026, 12, 26, 2, 0, 0));
    assert.deepEqual(days, ['2026-12-26'], 'чтение nowMs() пересчитало день и уведомило');
    assert.equal(clock.today(), '2026-12-26');

    // Повторное чтение в те же сутки уведомлений не плодит.
    assert.equal(clock.sync(), false);
    assert.equal(clock.nowMs(), localMs(2026, 12, 26, 2, 0, 0));
    assert.deepEqual(days, ['2026-12-26']);
  });

  it('sync() возвращает true только на фактической смене дня', () => {
    const env = fakeEnv(localMs(2026, 12, 25, 12, 0, 0));
    const clock = createDayClock({
      now: env.now,
      setTimer: env.setTimer,
      clearTimer: env.clearTimer,
    });
    assert.equal(clock.sync(), false);
    env.setNow(localMs(2026, 12, 26, 0, 0, 0));
    assert.equal(clock.sync(), true);
    assert.equal(clock.sync(), false);
    assert.equal(clock.today(), '2026-12-26');
  });

  it('dispose() снимает таймер и подписчиков', () => {
    const env = fakeEnv(localMs(2026, 12, 25, 23, 59, 0));
    const clock = createDayClock({
      now: env.now,
      setTimer: env.setTimer,
      clearTimer: env.clearTimer,
    });
    const days: string[] = [];
    clock.subscribe((today) => {
      days.push(today);
    });
    assert.equal(clock.hasTimer(), true);
    clock.dispose();
    assert.equal(clock.hasTimer(), false);
    env.setNow(localMs(2026, 12, 26, 0, 5, 0));
    clock.nowMs();
    assert.deepEqual(days, []);
  });
});
