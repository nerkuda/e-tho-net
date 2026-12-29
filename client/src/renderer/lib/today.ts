/**
 * Общий источник «сегодня» клиента (задача 8c67e1ef, волна 8 ТП «Таймлапс
 * сети» aa432b2b, решение 5).
 *
 * **Зачем.** «Текущая дата» и «сегодня» в таймлапсе — динамические: вид может
 * остаться открытым через полночь, и при смене календарного дня по локальному
 * времени граница «текущая дата», диапазон полосы, поле даты и живой режим
 * обязаны пересчитаться за новым днём. Поэтому «сегодня» — не снимок на момент
 * открытия, а один общий источник на клиент: все потребители читают день и
 * момент отсюда и подписываются на смену локальных суток.
 *
 * **Как следит за сменой суток.** Два механизма вместе:
 *  * таймер до ближайшей локальной полуночи (`msUntilNextLocalMidnight`,
 *    перепланируется после каждого срабатывания) — реакция во время работы
 *    без внешних событий;
 *  * сверка при каждом чтении (`nowMs()`/`today()`/`sync()`) — страховка от
 *    сна/приостановки системы, когда таймер мог прийти позже: если локальный
 *    день уже сменился, значение обновляется и подписчики уведомляются.
 *
 * Таймер живёт, пока есть хотя бы один подписчик (при закрытом виде не висит).
 * Границы суток — локальный пояс наблюдателя (`todayLocal` из `lib/dates.ts`).
 *
 * Юнит-тест смены суток — `client/tests/lib-today.test.ts` (обязателен по
 * постановке задачи 8c67e1ef).
 */

import { todayLocal } from './dates.js';

/** Длительность суток в миллисекундах (номинальная; границы считаются календарём). */
const DAY_MS = 86_400_000;

/** Запас таймера после полуночи, чтобы гарантированно оказаться в новых сутках. */
const MIDNIGHT_SLACK_MS = 25;

/** Зависимости {@link createDayClock} (подменяются в тестах). */
export interface DayClockDeps {
  /** Текущий момент в миллисекундах (по умолчанию `Date.now`). */
  now?: () => number;
  /** Планировщик таймера (по умолчанию `setTimeout`). */
  setTimer?: (handler: () => void, delayMs: number) => unknown;
  /** Отмена таймера (по умолчанию `clearTimeout`). */
  clearTimer?: (timer: unknown) => void;
}

/** Слушатель смены локальных суток: новый день `YYYY-MM-DD` и момент смены (мс). */
export type DayChangeListener = (today: string, nowMs: number) => void;

/** Рукоятка источника «сегодня». */
export interface DayClock {
  /** Текущий момент (мс); при смене локальных суток уведомляет подписчиков. */
  nowMs(): number;
  /** Локальная дата «сегодня» `YYYY-MM-DD`; при смене суток уведомляет подписчиков. */
  today(): string;
  /**
   * Сверить «сегодня» с реальным временем; `true` — локальный день сменился
   * (подписчики уведомлены).
   */
  sync(): boolean;
  /** Подписка на смену локальных суток; возвращает отписку. */
  subscribe(listener: DayChangeListener): () => void;
  /** Снять таймер и всех подписчиков (teardown/тесты). */
  dispose(): void;
  /** Запланирован ли таймер до полуночи (для тестов). */
  hasTimer(): boolean;
}

/** Миллисекунд до ближайшей локальной полуночи (не меньше 1). */
export function msUntilNextLocalMidnight(nowMs: number): number {
  const d = new Date(nowMs);
  if (Number.isNaN(d.getTime())) return DAY_MS;
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  const delta = next.getTime() - nowMs;
  return Number.isFinite(delta) && delta > 0 ? delta : 1;
}

/** Локальная дата `YYYY-MM-DD` момента `nowMs` (пустая строка — невалидный момент). */
export function localDayAt(nowMs: number): string {
  const d = new Date(nowMs);
  if (Number.isNaN(d.getTime())) return '';
  return todayLocal(d);
}

/** Создаёт независимый источник «сегодня» (обычно нужен общий {@link dayClock}). */
export function createDayClock(deps: DayClockDeps = {}): DayClock {
  const now = deps.now ?? ((): number => Date.now());
  const setTimer =
    deps.setTimer ??
    ((handler: () => void, delayMs: number): unknown => setTimeout(handler, delayMs));
  const clearTimer =
    deps.clearTimer ??
    ((timer: unknown): void => {
      clearTimeout(timer as ReturnType<typeof setTimeout>);
    });

  let current = localDayAt(now());
  let timer: unknown = null;
  const listeners = new Set<DayChangeListener>();

  function cancelTimer(): void {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  }

  function schedule(): void {
    cancelTimer();
    if (listeners.size === 0) return;
    const delayMs = msUntilNextLocalMidnight(now()) + MIDNIGHT_SLACK_MS;
    timer = setTimer(() => {
      timer = null;
      sync();
      schedule();
    }, delayMs);
  }

  function sync(): boolean {
    const nowValue = now();
    const day = localDayAt(nowValue);
    if (day === '' || day === current) return false;
    current = day;
    for (const listener of [...listeners]) listener(day, nowValue);
    return true;
  }

  return {
    nowMs: () => {
      sync();
      return now();
    },
    today: () => {
      sync();
      return current;
    },
    sync,
    subscribe(listener: DayChangeListener): () => void {
      listeners.add(listener);
      if (listeners.size === 1) schedule();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) cancelTimer();
      };
    },
    dispose(): void {
      cancelTimer();
      listeners.clear();
    },
    hasTimer: () => timer !== null,
  };
}

/** Общий для клиента источник «сегодня» (все потребители — от него). */
export const dayClock: DayClock = createDayClock();
