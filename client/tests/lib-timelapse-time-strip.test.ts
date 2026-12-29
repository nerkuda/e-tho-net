/**
 * Юнит-тесты полосы времени таймлапса (`lib/timelapse/time-strip.ts`, волна 3
 * ТП aa432b2b, задача 17938f0d).
 *
 * Чистая модель проверяется без DOM: периоды по календарю (локальный пояс,
 * `first_day_of_week`), дата появления (ad53b39c), диапазон (61c6cce2),
 * масштаб по возрасту (2de6d77d), прижатие позиции (03b5f7fc), зум оси и тики
 * (2c7b1209; ревизия 6 — динамическая разметка года/месяца/дат), паузы и
 * плашка «Перемотка…» (d5e7d388), поиск мысли (094c58ee),
 * кодек состояния в `ui_state`, пересечение с серверным id-набором отбора
 * (0a0e323e). DOM-часть (createTimeStrip) проверяется на общем DOM-шиме:
 * кнопки у полосы (в начало/конец, Старт/Стоп, запись), поле точной даты
 * `dateField` (сегментная маска yyyy-MM-dd, без кнопки очистки — ручная
 * очистка возвращает прежнюю дату, волна 28, ошибка 581f5edb), переключатель
 * записи.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TimelapseHistory } from '@etn/shared';

import {
  appearanceByThoughtId,
  AXIS_ZOOM_FACTOR,
  buildAxisTicks,
  clampAxisWindow,
  clampPosition,
  clampSpeed,
  computeTimeRange,
  createTimeStrip,
  DAY_MS,
  defaultScaleForAge,
  defaultTimelapseSavedState,
  earliestAppearanceMs,
  ensurePositionVisible,
  filterTimelapseHistory,
  findPeriodIndex,
  fullAxisWindow,
  gapPlaybackSeconds,
  isAtLiveEnd,
  isAtToday,
  listPeriods,
  localDayOfMs,
  msOfLocalDay,
  networkAgeDays,
  nextPeriodStart,
  normalizeTimelapsePeriod,
  parseTimelapsePeriod,
  parseTimelapseSavedState,
  periodEnd,
  periodIncludesNow,
  periodStart,
  searchTargetForThought,
  serializeTimelapseSavedState,
  shouldSkipGap,
  thoughtExistsAt,
  TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,
  TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,
  TIMELAPSE_QUALITY_DEFAULT,
  TIMELAPSE_SPEED_DEFAULT,
  TIMELAPSE_SPEED_MAX,
  TIMELAPSE_SPEED_MIN,
  visiblePeriods,
  zoomAxisWindow,
} from '../src/renderer/lib/timelapse/time-strip.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Локальная дата/время в поясе машины (границы периодов — локальные). */
function at(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

/** Снимок истории для тестов. */
function historyOf(parts: Partial<TimelapseHistory> = {}): TimelapseHistory {
  return {
    thoughts: parts.thoughts ?? [],
    links: parts.links ?? [],
    diary: parts.diary ?? [],
  };
}

/** Слушатели документа в шиме: драг подсветки вешает mousemove/mouseup на document. */
const docListeners = new Map<string, Array<(event?: any) => void>>();

/** Вызвать слушателей документа (как доставка события до `document`). */
function fireDoc(type: string, event: any = {}): void {
  for (const listener of [...(docListeners.get(type) ?? [])]) listener(event);
}

/** Минимальный снимок DOM для createTimeStrip (fieldInput + uiSlider). */
function installShim(): void {
  docListeners.clear();
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: (type: string, listener: (event?: any) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(listener);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, listener: (event?: any) => void) => {
      const list = docListeners.get(type);
      if (list === undefined) return;
      docListeners.set(
        type,
        list.filter((entry) => entry !== listener),
      );
    },
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
    body: new ShimElement('body'),
  };
}

describe('timelapse time-strip: периоды и диапазон', () => {
  it('границы периода — локальный пояс и календарь: день, неделя, месяц', () => {
    const day = at(2024, 3, 15, 13, 45);
    assert.equal(periodStart(day, 'day'), at(2024, 3, 15));
    assert.equal(nextPeriodStart(day, 'day'), at(2024, 3, 16));
    assert.equal(periodStart(day, 'month'), at(2024, 3, 1));
    assert.equal(nextPeriodStart(day, 'month'), at(2024, 4, 1));
    // 15.03.2024 — пятница; неделя с понедельника начинается 11.03, с воскресенья — 10.03.
    assert.equal(periodStart(day, 'week', 1), at(2024, 3, 11));
    assert.equal(periodStart(day, 'week', 7), at(2024, 3, 10));
    assert.equal(periodEnd(day, 'week', 1), at(2024, 3, 18));
  });

  it('дата появления — min(created_at, начало самой ранней дневниковой записи) (ad53b39c)', () => {
    const history = historyOf({
      thoughts: [
        ['a', at(2024, 2, 10, 12), at(2024, 2, 11), at(2024, 2, 11), true, false],
        ['home', at(2024, 2, 12), at(2024, 2, 12), at(2024, 2, 12), true, false],
      ],
      links: [['l1', 'a', 'home', at(2024, 2, 12), at(2024, 2, 12), true, false, null, null, null, null]],
      diary: [
        ['d1', 'a', at(2024, 2, 5), at(2024, 2, 6)],
        ['d2', 'a', at(2024, 2, 9), at(2024, 2, 10)],
        ['d3', 'home', at(2024, 2, 7), at(2024, 2, 7)],
        // Legacy-цель на связи: мыслей не порождает.
        ['d4', 'l1', at(2024, 1, 1), at(2024, 1, 2)],
      ],
    });
    const appearance = appearanceByThoughtId(history);
    assert.equal(appearance.get('a'), at(2024, 2, 5));
    assert.equal(appearance.get('home'), at(2024, 2, 7), 'запись HOME привязана к HOME как к мысли');
    assert.equal(appearance.has('l1'), false, 'legacy-запись на связи не создаёт мысль');
    assert.equal(earliestAppearanceMs(history), at(2024, 2, 5));
  });

  it('диапазон — от начала периода самой ранней даты до «сегодня» (61c6cce2)', () => {
    const now = at(2024, 6, 15, 12);
    const history = historyOf({
      thoughts: [['a', at(2024, 1, 20, 12), at(2024, 1, 20), at(2024, 1, 20), true, false]],
    });
    const dayRange = computeTimeRange(history, 'day', 1, now);
    assert.deepEqual(dayRange, { startMs: at(2024, 1, 20), endMs: at(2024, 6, 15) });
    const weekRange = computeTimeRange(history, 'week', 1, now);
    assert.deepEqual(weekRange, { startMs: at(2024, 1, 15), endMs: at(2024, 6, 10) });
    const monthRange = computeTimeRange(history, 'month', 1, now);
    assert.deepEqual(monthRange, { startMs: at(2024, 1, 1), endMs: at(2024, 6, 1) });
    assert.equal(computeTimeRange(historyOf(), 'day', 1, now), null, 'пустая сеть — без диапазона');
  });

  it('будущая дата шкалу не двигает: конец — всегда «сегодня» (61c6cce2)', () => {
    const now = at(2024, 6, 15, 12);
    const history = historyOf({
      thoughts: [['future', at(2030, 1, 1), at(2030, 1, 1), at(2030, 1, 1), true, false]],
    });
    const range = computeTimeRange(history, 'day', 1, now);
    assert.deepEqual(range, { startMs: at(2024, 6, 15), endMs: at(2024, 6, 15) });
  });

  it('вся сеть создана сегодня — диапазон один день, подсветка работает (5425158f)', () => {
    const now = at(2024, 6, 15, 18);
    const history = historyOf({
      thoughts: [
        ['a', at(2024, 6, 15, 9), at(2024, 6, 15, 9), at(2024, 6, 15, 9), true, false],
        ['b', at(2024, 6, 15, 11), at(2024, 6, 15, 11), at(2024, 6, 15, 11), true, false],
      ],
    });
    const range = computeTimeRange(history, 'day', 1, now);
    assert.deepEqual(range, { startMs: at(2024, 6, 15), endMs: at(2024, 6, 15) });
    assert.ok(range);
    const periods = listPeriods(range, 'day', 1);
    assert.deepEqual(periods, [at(2024, 6, 15)]);
    const bounds = fullAxisWindow(range, 'day', 1);
    assert.deepEqual(bounds, { startMs: at(2024, 6, 15), endMs: at(2024, 6, 16) });
    assert.deepEqual(visiblePeriods(range, 'day', 1, bounds), [at(2024, 6, 15)]);
  });

  it('перенесённая сеть с глубокой историей: месяцы и годы в диапазоне (3aee5289)', () => {
    const now = at(2024, 6, 15, 12);
    const history = historyOf({
      thoughts: [['old', at(2015, 2, 3), at(2015, 2, 3), at(2015, 2, 3), true, false]],
    });
    const range = computeTimeRange(history, 'month', 1, now);
    assert.deepEqual(range, { startMs: at(2015, 2, 1), endMs: at(2024, 6, 1) });
    const periods = listPeriods(range, 'month', 1);
    assert.equal(periods.length, (2024 - 2015) * 12 + 5);
    assert.equal(periods[0], at(2015, 2, 1));
    assert.equal(periods.at(-1), at(2024, 6, 1));
  });

  it('масштаб по умолчанию — по возрасту сети (2de6d77d)', () => {
    assert.equal(defaultScaleForAge(null), 'day');
    assert.equal(defaultScaleForAge(0), 'day');
    assert.equal(defaultScaleForAge(29.99), 'day');
    assert.equal(defaultScaleForAge(30), 'week');
    assert.equal(defaultScaleForAge(364.99), 'week');
    assert.equal(defaultScaleForAge(365), 'month');
    const now = at(2024, 6, 15);
    assert.equal(
      networkAgeDays(historyOf({ thoughts: [['a', now - 10 * DAY_MS, now, now, true, false]] }), now),
      10,
    );
    assert.equal(networkAgeDays(historyOf(), now), null);
  });

  it('позиция вне диапазона прижимается к ближайшей границе, внутри — к периоду (03b5f7fc)', () => {
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 18) }; // неделя с пн по пн
    assert.equal(clampPosition(at(2024, 1, 1), range, 'day'), range.startMs);
    assert.equal(clampPosition(at(2024, 9, 1), range, 'day'), range.endMs);
    assert.equal(clampPosition(at(2024, 3, 14, 10), range, 'day'), at(2024, 3, 14));
    assert.equal(clampPosition(at(2024, 3, 14, 10), range, 'week', 1), at(2024, 3, 11));
    assert.equal(isAtToday(range.endMs, range), true);
    assert.equal(isAtToday(range.startMs, range), false);
  });
});

describe('timelapse time-strip: период истории (задача 8c67e1ef)', () => {
  const now = at(2024, 6, 15, 12);
  const history = historyOf({
    thoughts: [['a', at(2024, 1, 20, 12), at(2024, 1, 20), at(2024, 1, 20), true, false]],
  });

  it('«вся история» и границы «без ограничений»/«текущая дата» — прежний диапазон', () => {
    assert.deepEqual(computeTimeRange(history, 'day', 1, now, null), {
      startMs: at(2024, 1, 20),
      endMs: at(2024, 6, 15),
    });
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'unbounded' },
        to: { kind: 'unbounded' },
      }),
      { startMs: at(2024, 1, 20), endMs: at(2024, 6, 15) },
    );
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'today' },
        to: { kind: 'today' },
      }),
      { startMs: at(2024, 6, 15), endMs: at(2024, 6, 15) },
    );
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'unbounded' },
        to: { kind: 'today' },
      }),
      { startMs: at(2024, 1, 20), endMs: at(2024, 6, 15) },
    );
  });

  it('точные даты сужают диапазон: «с» — начало дня, «по» — конец дня включительно', () => {
    const range = computeTimeRange(history, 'day', 1, now, {
      from: { kind: 'date', date: '2024-05-10' },
      to: { kind: 'date', date: '2024-05-20' },
    });
    assert.deepEqual(range, { startMs: at(2024, 5, 10), endMs: at(2024, 5, 20) });
    assert.ok(range);
    // Позиция вне периода прижимается к его границам.
    assert.equal(clampPosition(at(2024, 5, 21), range, 'day', 1), at(2024, 5, 20));
    assert.equal(clampPosition(at(2024, 5, 9), range, 'day', 1), at(2024, 5, 10));
  });

  it('границы выравниваются по сетке периода и не выходят за историю и «сегодня»', () => {
    // Неделя: «с» ср 2024-05-08 → начало недели 2024-05-06; «по» пн 2024-05-20 → неделя с 20-го.
    assert.deepEqual(
      computeTimeRange(history, 'week', 1, now, {
        from: { kind: 'date', date: '2024-05-08' },
        to: { kind: 'date', date: '2024-05-20' },
      }),
      { startMs: at(2024, 5, 6), endMs: at(2024, 5, 20) },
    );
    // Месяц: «с» 2024-05-25 → май; «по» 2024-06-01 → июнь.
    assert.deepEqual(
      computeTimeRange(history, 'month', 1, now, {
        from: { kind: 'date', date: '2024-05-25' },
        to: { kind: 'date', date: '2024-06-01' },
      }),
      { startMs: at(2024, 5, 1), endMs: at(2024, 6, 1) },
    );
    // «с» раньше истории — начало по самой ранней мысли; «по» в будущем — «сегодня».
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'date', date: '2020-01-01' },
        to: { kind: 'date', date: '2030-01-01' },
      }),
      { startMs: at(2024, 1, 20), endMs: at(2024, 6, 15) },
    );
    // Противоречивый период («с» после «по») прижимается к границе «по».
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'date', date: '2024-05-20' },
        to: { kind: 'date', date: '2024-05-10' },
      }),
      { startMs: at(2024, 5, 10), endMs: at(2024, 5, 10) },
    );
    // Будущая «с» прижимается к «сегодня».
    assert.deepEqual(
      computeTimeRange(history, 'day', 1, now, {
        from: { kind: 'date', date: '2024-09-01' },
        to: { kind: 'unbounded' },
      }),
      { startMs: at(2024, 6, 15), endMs: at(2024, 6, 15) },
    );
  });

  it('живой конец: «по» в прошлом замораживает картинку, «сегодня» и будущее — нет', () => {
    const past = {
      from: { kind: 'unbounded' as const },
      to: { kind: 'date' as const, date: '2024-05-20' },
    };
    const todayBound = {
      from: { kind: 'unbounded' as const },
      to: { kind: 'today' as const },
    };
    const future = {
      from: { kind: 'unbounded' as const },
      to: { kind: 'date' as const, date: '2024-07-01' },
    };
    assert.equal(periodIncludesNow(null, now), true);
    assert.equal(periodIncludesNow(todayBound, now), true);
    assert.equal(periodIncludesNow(future, now), true);
    assert.equal(periodIncludesNow(past, now), false);
    // «По» = сегодняшний день — момент ещё внутри дня.
    assert.equal(
      periodIncludesNow(
        { from: { kind: 'unbounded' }, to: { kind: 'date', date: '2024-06-15' } },
        now,
      ),
      true,
    );
    const rangePast = { startMs: at(2024, 1, 20), endMs: at(2024, 5, 20) };
    assert.equal(isAtLiveEnd(rangePast.endMs, rangePast, past, now), false);
    const rangeToday = { startMs: at(2024, 1, 20), endMs: at(2024, 6, 15) };
    assert.equal(isAtLiveEnd(rangeToday.endMs, rangeToday, null, now), true);
    assert.equal(isAtLiveEnd(rangeToday.startMs, rangeToday, null, now), false);
    // Недельный масштаб: «по» = вчера в этой же неделе — конец диапазона
    // совпадает с началом недели, но день «по» уже прошёл — живой режим выключен.
    const weekPast = {
      from: { kind: 'unbounded' as const },
      to: { kind: 'date' as const, date: '2024-06-14' },
    };
    assert.equal(
      isAtLiveEnd(
        at(2024, 6, 10),
        { startMs: at(2024, 1, 15), endMs: at(2024, 6, 10) },
        weekPast,
        now,
      ),
      false,
    );
  });

  it('нормализация и разбор периода: битые значения — «без ограничений» / вся история', () => {
    assert.equal(parseTimelapsePeriod(null), null);
    assert.equal(parseTimelapsePeriod('x'), null);
    assert.deepEqual(
      parseTimelapsePeriod({ from: { kind: 'date', date: 'не дата' }, to: { kind: 'today' } }),
      { from: { kind: 'unbounded' }, to: { kind: 'today' } },
    );
    assert.deepEqual(normalizeTimelapsePeriod(null), null);
    assert.deepEqual(
      normalizeTimelapsePeriod({
        from: { kind: 'date', date: '2024-02-30' },
        to: { kind: 'unbounded' },
      }),
      { from: { kind: 'unbounded' }, to: { kind: 'unbounded' } },
    );
    assert.deepEqual(
      normalizeTimelapsePeriod({
        from: { kind: 'unbounded' },
        to: { kind: 'date', date: '2024-05-01' },
      }),
      { from: { kind: 'unbounded' }, to: { kind: 'date', date: '2024-05-01' } },
    );
  });
});

describe('timelapse time-strip: ось, зум, тики, паузы, поиск', () => {
  it('зум оси: Ctrl+колесо меняет отрезок вокруг якоря, границы не выходят за диапазон', () => {
    const range = { startMs: at(2024, 1, 1), endMs: at(2024, 6, 1) };
    const bounds = fullAxisWindow(range, 'day', 1);
    const win = { startMs: at(2024, 3, 1), endMs: at(2024, 4, 1) };
    const zoomed = zoomAxisWindow(win, 1 / AXIS_ZOOM_FACTOR, 0.5, bounds);
    assert.ok(zoomed.endMs - zoomed.startMs < win.endMs - win.startMs, 'приближение сужает отрезок');
    const center = (zoomed.startMs + zoomed.endMs) / 2;
    assert.ok(Math.abs(center - (win.startMs + win.endMs) / 2) < 2 * DAY_MS, 'якорь остаётся на месте');
    const minSpan = clampAxisWindow(win, bounds, 2 * DAY_MS);
    assert.ok(minSpan.endMs - minSpan.startMs >= 2 * DAY_MS);
    const extended = zoomAxisWindow(win, 100, 0, bounds);
    assert.equal(extended.startMs, bounds.startMs);
    assert.equal(extended.endMs, bounds.endMs);
    const visible = ensurePositionVisible(
      { startMs: at(2024, 1, 1), endMs: at(2024, 2, 1) },
      at(2024, 5, 15),
      bounds,
      'day',
      1,
    );
    assert.ok(visible.startMs <= at(2024, 5, 15) && visible.endMs > at(2024, 5, 15));
  });

  it('тики оси — от годов до дней, не больше 8 подписей (2c7b1209)', () => {
    const yearWin = { startMs: at(2015, 1, 1), endMs: at(2024, 1, 1) };
    const yearTicks = buildAxisTicks(yearWin, 1);
    assert.equal(yearTicks[0]?.unit, 'year');
    assert.ok(yearTicks.length <= 8 && yearTicks.length >= 2);
    assert.match(yearTicks[0]?.label ?? '', /^\d{4}$/);
    const dayWin = { startMs: at(2024, 3, 1), endMs: at(2024, 3, 8) };
    const dayTicks = buildAxisTicks(dayWin, 1);
    assert.equal(dayTicks[0]?.unit, 'day');
    assert.equal(dayTicks[0]?.label, '01.03');
    const weekWin = { startMs: at(2024, 3, 1), endMs: at(2024, 3, 25) };
    assert.equal(buildAxisTicks(weekWin, 1)[0]?.unit, 'week');
    assert.deepEqual(buildAxisTicks({ startMs: 10, endMs: 10 }, 1), []);
  });

  it('ревизия 6: один год — короткими месяцами, один месяц — датами, переход года — с годом', () => {
    // Один год: годовые тики дали бы одну подпись — берутся месяцы с шагом 2.
    const oneYear = buildAxisTicks({ startMs: at(2024, 1, 1), endMs: at(2025, 1, 1) }, 1);
    assert.equal(oneYear.length, 6, 'в году шесть подписей месяцев с шагом 2');
    assert.deepEqual(
      oneYear.map((tick) => tick.unit),
      ['month', 'month', 'month', 'month', 'month', 'month'],
    );
    assert.deepEqual(
      oneYear.map((tick) => tick.label),
      ['янв.', 'мар.', 'май', 'июл.', 'сен.', 'ноя.'],
    );
    // Полгода: месяцы без шага.
    const halfYear = buildAxisTicks({ startMs: at(2024, 1, 1), endMs: at(2024, 7, 1) }, 1);
    assert.equal(halfYear[0]?.unit, 'month');
    assert.equal(halfYear[0]?.label, 'янв.');
    assert.equal(halfYear.length, 6);
    // Один месяц: месячный тик один — подписываются даты (недельный шаг).
    const oneMonth = buildAxisTicks({ startMs: at(2024, 3, 1), endMs: at(2024, 4, 1) }, 1);
    assert.equal(oneMonth[0]?.unit, 'week');
    assert.ok(oneMonth.length >= 2 && oneMonth.length <= 8);
    for (const tick of oneMonth) assert.match(tick.label, /^\d{2}\.\d{2}$/);
    // Окно через границу года: месяц + год.
    const crossYear = buildAxisTicks({ startMs: at(2025, 11, 1), endMs: at(2026, 3, 1) }, 1);
    assert.equal(crossYear[0]?.unit, 'month');
    assert.deepEqual(
      crossYear.map((tick) => tick.label),
      ['ноя. 2025', 'дек. 2025', 'янв. 2026', 'фев. 2026'],
    );
  });

  it('пустой промежуток проматывается, если дольше 5 секунд на скорости (d5e7d388)', () => {
    assert.equal(gapPlaybackSeconds(10 * DAY_MS, 1), 10);
    assert.equal(gapPlaybackSeconds(10 * DAY_MS, 2), 5);
    assert.equal(shouldSkipGap(10 * DAY_MS, 1), true);
    assert.equal(shouldSkipGap(10 * DAY_MS, 2), false, 'ровно 5 секунд — не «дольше»');
    assert.equal(shouldSkipGap(6 * DAY_MS, 1), true);
    assert.equal(shouldSkipGap(5 * DAY_MS, 0.5), true);
    assert.equal(gapPlaybackSeconds(0, 1), 0);
    assert.equal(shouldSkipGap(10 * DAY_MS, 0), true, 'нулевая скорость — как бесконечно долго');
  });

  it('мысль видна весь период появления и гаснет на его границе (74713726)', () => {
    const appearance = at(2024, 3, 14, 15);
    assert.equal(thoughtExistsAt(at(2024, 3, 13, 23), appearance, 'day'), false);
    assert.equal(thoughtExistsAt(at(2024, 3, 14), appearance, 'day'), true, 'весь день появления');
    assert.equal(thoughtExistsAt(at(2024, 3, 15), appearance, 'day'), true);
    assert.equal(thoughtExistsAt(at(2024, 3, 11), appearance, 'week', 1), true, 'неделя появления');
    assert.equal(thoughtExistsAt(at(2024, 3, 10), appearance, 'week', 1), false, 'прошлая неделя');
    assert.equal(thoughtExistsAt(at(2024, 3, 4), appearance, 'week', 1), false);
  });

  it('поиск мысли: есть на момент — камера, нет — ползунок к появлению (094c58ee)', () => {
    const appearance = new Map([['a', at(2024, 3, 14, 15)]]);
    const range = { startMs: at(2024, 3, 10), endMs: at(2024, 3, 20) };
    const present = searchTargetForThought(
      'a',
      appearance,
      at(2024, 3, 15),
      range,
      'day',
      1,
    );
    assert.deepEqual(present, { kind: 'camera', thoughtId: 'a', positionMs: at(2024, 3, 15) });
    const absent = searchTargetForThought('a', appearance, at(2024, 3, 12), range, 'day', 1);
    assert.deepEqual(absent, { kind: 'move', thoughtId: 'a', positionMs: at(2024, 3, 14) });
    assert.deepEqual(
      searchTargetForThought('zzz', appearance, at(2024, 3, 12), range, 'day', 1),
      { kind: 'unknown', thoughtId: 'zzz' },
    );
  });

  it('видимые периоды и индекс позиции согласованы', () => {
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 18) };
    const periods = listPeriods(range, 'day', 1);
    assert.deepEqual(periods, [
      at(2024, 3, 11),
      at(2024, 3, 12),
      at(2024, 3, 13),
      at(2024, 3, 14),
      at(2024, 3, 15),
      at(2024, 3, 16),
      at(2024, 3, 17),
      at(2024, 3, 18),
    ]);
    assert.equal(findPeriodIndex(periods, at(2024, 3, 14)), 3);
    assert.equal(findPeriodIndex(periods, at(2024, 3, 14, 12)), -1);
    const visible = visiblePeriods(range, 'day', 1, {
      startMs: at(2024, 3, 13),
      endMs: at(2024, 3, 16),
    });
    assert.deepEqual(visible, [at(2024, 3, 13), at(2024, 3, 14), at(2024, 3, 15)]);
  });
});

describe('timelapse time-strip: состояние, отбор, DOM', () => {
  it('кодек состояния ui_state: скорость 0,1–30, битые поля — по умолчанию (d32c34cd, 65e4d452)', () => {
    const defaults = defaultTimelapseSavedState();
    assert.deepEqual(defaults, {
      positionMs: null,
      scale: null,
      speedDaysPerSec: TIMELAPSE_SPEED_DEFAULT,
      quality: TIMELAPSE_QUALITY_DEFAULT,
      filter: null,
      filterName: '',
      filterSavedId: null,
      linkFilter: null,
      period: null,
      hideInactive: false,
      showDiary: false,
      previewNew: true,
      searchQuery: '',
      minNameWidthPx: TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,
      maxNameWidthPx: TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,
    });
    assert.equal(defaults.quality, '1080p');
    assert.equal(defaults.hideInactive, false);
    assert.equal(defaults.showDiary, false);
    assert.equal(defaults.previewNew, true);
    assert.equal(defaults.searchQuery, '');
    assert.equal(defaults.minNameWidthPx, 24);
    assert.equal(defaults.maxNameWidthPx, 160);
    assert.equal(clampSpeed(0), TIMELAPSE_SPEED_MIN);
    assert.equal(clampSpeed(100), TIMELAPSE_SPEED_MAX);
    assert.equal(clampSpeed('x'), TIMELAPSE_SPEED_DEFAULT);
    const parsed = parseTimelapseSavedState(
      JSON.stringify({
        positionMs: at(2024, 3, 1),
        scale: 'week',
        speedDaysPerSec: 30,
        quality: '4k',
        filter: { version: 1, filter: { op: 'and', items: [] } },
        filterName: 'Мой отбор',
        filterSavedId: 'sf-1',
        linkFilter: { include_structural: false, type_ids: ['lt-1'] },
        period: { from: { kind: 'date', date: '2024-05-01' }, to: { kind: 'today' } },
        hideInactive: true,
        minNameWidthPx: 40,
        maxNameWidthPx: 200,
      }),
    );
    assert.equal(parsed.positionMs, at(2024, 3, 1));
    assert.equal(parsed.scale, 'week');
    assert.equal(parsed.speedDaysPerSec, 30);
    assert.equal(parsed.quality, '4k');
    assert.notEqual(parsed.filter, null);
    assert.equal(parsed.filterName, 'Мой отбор');
    assert.equal(parsed.filterSavedId, 'sf-1');
    assert.deepEqual(parsed.linkFilter, { include_structural: false, type_ids: ['lt-1'] });
    assert.deepEqual(parsed.period, {
      from: { kind: 'date', date: '2024-05-01' },
      to: { kind: 'today' },
    });
    assert.equal(parsed.hideInactive, true);
    assert.equal(parsed.minNameWidthPx, 40);
    assert.equal(parsed.maxNameWidthPx, 200);
    // Старые записи ui_state без настроек имён читаются с умолчаниями 24/160.
    const legacy = parseTimelapseSavedState(
      JSON.stringify({ positionMs: null, scale: null, speedDaysPerSec: 1 }),
    );
    assert.equal(legacy.minNameWidthPx, 24);
    assert.equal(legacy.maxNameWidthPx, 160);
    assert.deepEqual(parseTimelapseSavedState('not json'), defaults);
    assert.deepEqual(parseTimelapseSavedState(''), defaults);
    assert.deepEqual(
      parseTimelapseSavedState({ scale: 'century', quality: '8k', speedDaysPerSec: 1000 }),
      { ...defaults, speedDaysPerSec: TIMELAPSE_SPEED_MAX },
    );
    const round = parseTimelapseSavedState(
      serializeTimelapseSavedState({
        positionMs: null,
        scale: null,
        speedDaysPerSec: 0.1,
        quality: '720p',
        filter: null,
        filterName: '',
        filterSavedId: null,
        linkFilter: null,
        period: { from: { kind: 'unbounded' }, to: { kind: 'date', date: '2024-06-30' } },
        hideInactive: true,
        showDiary: true,
        previewNew: false,
        searchQuery: 'запрос мысли',
        minNameWidthPx: TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,
        maxNameWidthPx: TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,
      }),
    );
    assert.equal(round.speedDaysPerSec, 0.1);
    assert.equal(round.quality, '720p');
    assert.equal(round.filter, null);
    assert.equal(round.linkFilter, null);
    assert.equal(round.hideInactive, true);
    assert.equal(round.showDiary, true);
    assert.equal(round.previewNew, false);
    assert.equal(round.searchQuery, 'запрос мысли');
    assert.deepEqual(round.period, {
      from: { kind: 'unbounded' },
      to: { kind: 'date', date: '2024-06-30' },
    });
    assert.equal(parseTimelapseSavedState({ hideInactive: 'yes' }).hideInactive, false);
    assert.equal(parseTimelapseSavedState({ hideInactive: 1 }).hideInactive, false);
    assert.equal(parseTimelapseSavedState({ hideInactive: true }).hideInactive, true);
    // Волна 19: showDiary по умолчанию false, старые записи без поля — false,
    // только явное true включает полосу дневниковых записей.
    assert.equal(parseTimelapseSavedState({ hideInactive: true }).showDiary, false);
    // Волна 24 (требование d32c34cd): previewNew по умолчанию true, старые
    // сохранения без поля — «включено», только явное false выключает предпоказ.
    assert.equal(parseTimelapseSavedState({ hideInactive: true }).previewNew, true);
    assert.equal(parseTimelapseSavedState({ previewNew: null }).previewNew, true);
    assert.equal(parseTimelapseSavedState({ previewNew: 'false' }).previewNew, true);
    assert.equal(parseTimelapseSavedState({ previewNew: false }).previewNew, false);
    assert.equal(parseTimelapseSavedState({ showDiary: 'yes' }).showDiary, false);
    assert.equal(parseTimelapseSavedState({ showDiary: 1 }).showDiary, false);
    assert.equal(parseTimelapseSavedState({ showDiary: true }).showDiary, true);
    // Волна 22: запрос строки поиска по умолчанию пустой, старые записи без
    // поля и битое значение читаются как пустая строка, строка сохраняется.
    assert.equal(parseTimelapseSavedState({ hideInactive: true }).searchQuery, '');
    assert.equal(parseTimelapseSavedState({ searchQuery: 123 }).searchQuery, '');
    assert.equal(parseTimelapseSavedState({ searchQuery: null }).searchQuery, '');
    assert.equal(parseTimelapseSavedState({ searchQuery: 'мысль' }).searchQuery, 'мысль');
    // Битый фильтр типов связей — как «все типы» (дефолт таймлапса).
    assert.equal(
      parseTimelapseSavedState({ linkFilter: 'garbage' }).linkFilter,
      null,
    );
    // Битый период — `null` (вся история сети).
    assert.equal(parseTimelapseSavedState({ period: 'garbage' }).period, null);
    assert.equal(parseTimelapseSavedState({ period: {} }).period !== null, true);
  });

  it('пересечение с id-набором отбора: только мысли набора и связи между ними (0a0e323e)', () => {
    const history = historyOf({
      thoughts: [
        ['a', at(2024, 1, 1), at(2024, 1, 1), at(2024, 1, 1), true, false],
        ['b', at(2024, 1, 2), at(2024, 1, 2), at(2024, 1, 2), true, false],
        ['c', at(2024, 1, 3), at(2024, 1, 3), at(2024, 1, 3), true, false],
      ],
      links: [
        ['ab', 'a', 'b', at(2024, 1, 4), at(2024, 1, 4), true, false, null, null, null, null],
        ['ac', 'a', 'c', at(2024, 1, 5), at(2024, 1, 5), true, false, null, null, null, null],
        ['bc', 'b', 'c', at(2024, 1, 6), at(2024, 1, 6), true, false, null, null, null, null],
      ],
      diary: [
        ['d1', 'a', at(2024, 1, 7), at(2024, 1, 8)],
        ['d2', 'c', at(2024, 1, 8), at(2024, 1, 9)],
        ['d3', 'ab', at(2024, 1, 9), at(2024, 1, 10)],
        ['d4', 'ac', at(2024, 1, 10), at(2024, 1, 11)],
      ],
    });
    assert.equal(filterTimelapseHistory(history, null), history, 'без отбора — та же история');
    const filtered = filterTimelapseHistory(history, new Set(['a', 'b']));
    assert.deepEqual(
      filtered.thoughts.map((row) => row[0]),
      ['a', 'b'],
    );
    assert.deepEqual(
      filtered.links.map((row) => row[0]),
      ['ab'],
      'связь остаётся только когда оба конца в наборе',
    );
    assert.deepEqual(
      filtered.diary.map((row) => row[0]),
      ['d1', 'd3'],
      'дневник — записи отобранных мыслей и связей',
    );
    assert.deepEqual(filterTimelapseHistory(history, new Set()).thoughts, []);
    // Волна 19: HOME — всегда проходящая цель записей; filterTimelapseHistory
    // сохраняет дневниковые строки HOME при активном отборе, но мысль и связи
    // HOME в кадр отбора не добавляет (подсветка облачков HOME не меняется).
    const withHome = filterTimelapseHistory(history, new Set(['a']), 'c');
    assert.deepEqual(
      withHome.thoughts.map((row) => row[0]),
      ['a'],
      'HOME в кадр не добавляется',
    );
    assert.deepEqual(withHome.links.map((row) => row[0]), [], 'связи HOME в кадр не добавляются');
    assert.deepEqual(
      withHome.diary.map((row) => row[0]),
      ['d1', 'd2'],
      'дневник отобранной мысли и строки HOME остаются',
    );
    const onlyHome = filterTimelapseHistory(history, new Set(), 'c');
    assert.deepEqual(onlyHome.thoughts, []);
    assert.deepEqual(onlyHome.links, []);
    assert.deepEqual(
      onlyHome.diary.map((row) => row[0]),
      ['d2'],
      'без отобранных мыслей остаются только строки HOME',
    );
  });

  installShim();

  it('createTimeStrip: полоса, подсветка периода, поле даты, плашка «Перемотка…»', () => {
    const changes: number[] = [];
    const strip = createTimeStrip({ firstDayOfWeek: 1, onPositionChange: (ms) => changes.push(ms) });
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 14) };
    strip.setState({ range, scale: 'day', positionMs: range.startMs });
    assert.equal(strip.root.getAttribute('data-timelapse-range-start'), String(range.startMs));
    assert.equal(strip.root.getAttribute('data-timelapse-range-end'), String(range.endMs));
    assert.equal(strip.root.getAttribute('data-timelapse-scale'), 'day');
    assert.equal(strip.root.getAttribute('data-timelapse-disabled'), 'false');
    assert.equal(strip.slider.min, '0');
    assert.equal(strip.slider.max, '3');
    assert.equal(strip.slider.value, '0');
    const axis = strip.axis as unknown as ShimElement;
    const sliderShim = strip.slider as unknown as ShimElement;

    // Один ряд (ревизия 24.12.2026, ошибка 24bd993c; волна 24, требование
    // 44ab45ce): ползунок — в оси; рядом с осью слева «в начало», справа
    // «в конец» → поле даты (`dateField`) → «Старт/Стоп» → камера записи.
    // Второго ряда с ползунком нет.
    assert.equal(strip.root.children.length, 3, 'полоса — кнопка «в начало», ось и контролы');
    const jumpStartBtn = strip.root.children[0] as unknown as ShimElement;
    assert.equal(jumpStartBtn.classList.contains('timestrip-jump-start'), true);
    assert.equal(sliderShim.parent, axis, 'ползунок живёт на оси');
    assert.equal(axis.querySelector('.timestrip-slider'), sliderShim);
    const controls = strip.root.children[2] as unknown as ShimElement;
    assert.equal(controls.querySelector('.timestrip-slider'), null, 'во втором ряду ползунка нет');
    assert.equal(controls.children.length, 4, 'ряд контролов — «в конец», дата, Старт, запись');
    const jumpEndBtn = controls.children[0] as unknown as ShimElement;
    const dateRoot = controls.children[1] as unknown as ShimElement;
    const playBtn = controls.children[2] as unknown as ShimElement;
    const recordToggle = controls.children[3] as unknown as ShimElement;
    assert.equal(jumpEndBtn.classList.contains('timestrip-jump-end'), true);
    assert.equal(playBtn.classList.contains('timestrip-play'), true);
    assert.equal(dateRoot, strip.dateRoot as unknown as ShimElement);
    assert.equal(dateRoot.classList.contains('timestrip-date'), true);
    assert.equal(dateRoot.classList.contains('date-field'), true);
    const dateInput = dateRoot.querySelector('.date-field-input') as unknown as ShimElement;
    assert.ok(dateInput, 'в поле даты — ввод dateField');
    assert.equal(dateInput.type, 'text', 'поле точной даты — текст yyyy-MM-dd (S4)');
    assert.equal(dateInput.getAttribute('pattern'), '\\d{4}-\\d{2}-\\d{2}');
    assert.ok(dateRoot.querySelector('.date-field-pick'), 'кнопка календаря');
    assert.equal(
      dateRoot.querySelector('.date-field-clear'),
      null,
      'кнопки очистки в полосе нет (волна 28, ошибка 581f5edb)',
    );
    assert.equal(recordToggle.classList.contains('timestrip-record'), true);
    assert.equal(recordToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');

    const highlight = axis.querySelector('.timestrip-highlight') as unknown as ShimElement;
    assert.equal(highlight.hidden, false);
    assert.equal(highlight.getAttribute('data-period-start'), String(at(2024, 3, 11)));
    assert.equal(highlight.getAttribute('data-period-end'), String(at(2024, 3, 12)));
    assert.ok(highlight.style.width !== '0%' && highlight.style.width !== '');
    assert.equal(dateInput.value, localDayOfMs(range.startMs));

    // Вид захвата: mousedown на ползунке поднимает подсветку drag, mouseup снимает.
    sliderShim.fire('mousedown');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'true');
    sliderShim.fire('mouseup');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');

    // Ползунок: шаг 1 период, подсветка и позиция переезжают; значение
    // остаётся на выбранном периоде (не сбрасывается в 0 синхронизацией).
    strip.slider.value = '2';
    sliderShim.fire('input');
    assert.equal(strip.slider.value, '2');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(at(2024, 3, 13)));
    assert.equal(highlight.getAttribute('data-period-start'), String(at(2024, 3, 13)));
    assert.equal(highlight.getAttribute('data-period-end'), String(at(2024, 3, 14)));
    assert.deepEqual(changes, [at(2024, 3, 13)]);

    // Поле точной даты: дата вне диапазона прижимается к границе.
    dateInput.value = localDayOfMs(at(2025, 1, 1));
    dateInput.fire('change');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.endMs));
    assert.equal(dateInput.value, localDayOfMs(range.endMs));
    assert.equal(changes.at(-1), range.endMs);
    dateInput.value = '2020-01-01';
    dateInput.fire('change');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.startMs));
    assert.equal(msOfLocalDay('2020-01-01'), at(2020, 1, 1));

    // Валидация dateField (S4): невалидная строка откатывается к текущей дате,
    // позиция не меняется. Ручная очистка (волна 28, ошибка 581f5edb) не
    // принимается: поле возвращается к прежнему значению даты, позиция и
    // изменения не меняются.
    dateInput.value = '2024-13-99';
    dateInput.fire('change');
    assert.equal(dateInput.value, localDayOfMs(range.startMs));
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.startMs));
    assert.equal(changes.length, 3);
    dateInput.value = '';
    dateInput.fire('change');
    assert.equal(dateInput.value, localDayOfMs(range.startMs), 'ручная очистка вернула прежнюю дату');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.startMs));
    assert.equal(changes.length, 3);

    // Клик по оси вне подсветки — переход к периоду под курсором (середина
    // видимого отрезка 11–15 марта — 13 марта) с фокусом на ползунке: стрелки
    // работают сразу после клика (волна 30, ошибка cf5f03ee).
    axis.rect = { left: 0, top: 0, right: 200, bottom: 44, width: 200, height: 44 };
    axis.fire('click', { clientX: 100, target: axis });
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(at(2024, 3, 13)));
    assert.equal(highlight.getAttribute('data-period-start'), String(at(2024, 3, 13)));
    assert.equal(sliderShim.focused, true, 'фокус на ползунке для клавиатуры после клика по оси');
    // Клик по самому ползунку ось не обрабатывает (ползунок скрыт и мышь не
    // перехватывает — волна 30).
    axis.fire('click', { clientX: 0, target: strip.slider });
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(at(2024, 3, 13)));

    // Плашка «Перемотка…»: hidden и attr.
    const skip = axis.querySelector('.timestrip-skip') as unknown as ShimElement;
    assert.equal(skip.hidden, true);
    strip.setSkipping(true);
    assert.equal(skip.hidden, false);
    assert.equal(strip.root.getAttribute('data-timelapse-skipping'), 'true');
    strip.setSkipping(false);
    assert.equal(skip.hidden, true);

    // Зум оси: Ctrl+колесо, без Ctrl — не реагируем.
    const before = Number(strip.root.getAttribute('data-timelapse-view-start'));
    const beforeEnd = Number(strip.root.getAttribute('data-timelapse-view-end'));
    let prevented = 0;
    axis.fire('wheel', { ctrlKey: true, deltaY: -100, clientX: 100, preventDefault: () => prevented++ });
    assert.equal(prevented, 1);
    const afterStart = Number(strip.root.getAttribute('data-timelapse-view-start'));
    const afterEnd = Number(strip.root.getAttribute('data-timelapse-view-end'));
    assert.ok(afterEnd - afterStart < beforeEnd - before, 'Ctrl+колесо вверх приближает ось');
    axis.fire('wheel', { ctrlKey: false, deltaY: -100, clientX: 100, preventDefault: () => prevented++ });
    assert.equal(prevented, 1, 'без Ctrl колесо не перехватывается');

    // Пустая сеть/выключенная полоса: disabled, позиция не двигается.
    strip.setState({ range: null, scale: 'day', positionMs: null, disabled: true });
    assert.equal(strip.root.getAttribute('data-timelapse-disabled'), 'true');
    assert.equal(strip.slider.disabled, true);
    assert.equal(dateInput.disabled, true);
    assert.equal(
      (dateRoot.querySelector('.date-field-pick') as unknown as ShimElement).disabled,
      true,
      'кнопка календаря выключена вместе с полем',
    );
    assert.equal(highlight.hidden, true);
    strip.destroy();
  });

  it('createTimeStrip: перетаскивание за подсвеченный промежуток — позиция следует за мышью (волна 30, cf5f03ee)', () => {
    const changes: number[] = [];
    const strip = createTimeStrip({ firstDayOfWeek: 1, onPositionChange: (ms) => changes.push(ms) });
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 14) };
    strip.setState({ range, scale: 'day', positionMs: range.startMs });
    const axis = strip.axis as unknown as ShimElement;
    const highlight = axis.querySelector('.timestrip-highlight') as unknown as ShimElement;
    const sliderShim = strip.slider as unknown as ShimElement;
    assert.ok(highlight, 'подсветка промежутка живёт на оси');
    axis.rect = { left: 0, top: 0, right: 200, bottom: 44, width: 200, height: 44 };
    assert.equal(highlight.hidden, false);
    assert.equal(highlight.getAttribute('data-period-start'), String(at(2024, 3, 11)));
    assert.equal(highlight.getAttribute('data-period-end'), String(at(2024, 3, 12)));

    // mousedown на подсветке: позиция по координате мыши (середина оси —
    // 13 марта), подсветка drag поднята, фокус — на ползунке (клавиатура
    // после драга работает как раньше); границы промежутка на месте.
    highlight.fire('mousedown', { button: 0, clientX: 100, preventDefault: () => undefined });
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'true');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(at(2024, 3, 13)));
    assert.equal(highlight.hidden, false);
    assert.equal(highlight.getAttribute('data-period-start'), String(at(2024, 3, 13)));
    assert.equal(highlight.getAttribute('data-period-end'), String(at(2024, 3, 14)));
    assert.equal(sliderShim.focused, true, 'фокус остаётся на ползунке');
    assert.deepEqual(changes, [at(2024, 3, 13)]);

    // mousemove документа: позиция следует за курсором до правой границы
    // диапазона и прижимается за его пределами (как клик по оси).
    fireDoc('mousemove', { clientX: 150 });
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.endMs));
    assert.equal(highlight.hidden, false);
    assert.equal(highlight.getAttribute('data-period-start'), String(range.endMs));
    assert.equal(highlight.getAttribute('data-period-end'), String(at(2024, 3, 15)));
    fireDoc('mousemove', { clientX: 400 });
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.endMs));

    // mouseup документа завершает drag: атрибут снят, движения больше не
    // меняют позицию, слушатели движения и отпускания сняты.
    fireDoc('mouseup');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');
    const positionAfterUp = strip.root.getAttribute('data-timelapse-position');
    fireDoc('mousemove', { clientX: 40 });
    assert.equal(strip.root.getAttribute('data-timelapse-position'), positionAfterUp);
    assert.equal(docListeners.get('mousemove')?.length ?? 0, 0);
    assert.equal(docListeners.get('mouseup')?.length ?? 0, 0);

    // Правая кнопка drag не начинает.
    highlight.fire('mousedown', { button: 2, clientX: 50, preventDefault: () => undefined });
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');

    // Клик по подсветке ось не дублирует: позицию уже поставил mousedown драга.
    const changesBeforeClick = changes.length;
    axis.fire('click', { clientX: 100, target: highlight });
    assert.equal(changes.length, changesBeforeClick);
    strip.destroy();
  });

  it('createTimeStrip: кнопки полосы — в начало/конец, Старт/Стоп, запись (ревизия 6)', () => {
    const positions: number[] = [];
    let playToggles = 0;
    const records: boolean[] = [];
    const strip = createTimeStrip({
      firstDayOfWeek: 1,
      onPositionChange: (ms) => positions.push(ms),
      onPlayToggle: () => {
        playToggles += 1;
      },
      onRecordToggle: (pressed) => records.push(pressed),
    });
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 14) };
    strip.setState({ range, scale: 'day', positionMs: at(2024, 3, 13) });
    const controls = strip.root.children[2] as unknown as ShimElement;
    const jumpStartBtn = strip.root.children[0] as unknown as ShimElement;
    const jumpEndBtn = controls.children[0] as unknown as ShimElement;
    const playBtn = controls.children[2] as unknown as ShimElement;
    const recordToggle = controls.children[3] as unknown as ShimElement;
    assert.equal(jumpStartBtn.disabled, false);
    assert.equal(jumpEndBtn.disabled, false);
    assert.equal(playBtn.disabled, false);
    assert.equal(recordToggle.disabled, false);

    jumpStartBtn.fire('click');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.startMs));
    jumpEndBtn.fire('click');
    assert.equal(strip.root.getAttribute('data-timelapse-position'), String(range.endMs));
    assert.deepEqual(positions, [range.startMs, range.endMs]);

    playBtn.fire('click');
    assert.equal(playToggles, 1);
    strip.setState({
      range,
      scale: 'day',
      positionMs: range.startMs,
      playing: true,
      playDisabled: false,
      recordPressed: true,
      recordDisabled: false,
    });
    assert.equal(playBtn.title, 'Стоп');
    assert.equal(recordToggle.getAttribute('aria-pressed'), 'true');
    recordToggle.fire('click');
    assert.deepEqual(records, [false], 'нажатый переключатель записи снимается кликом');
    strip.setState({ range, scale: 'day', positionMs: range.startMs, recordPressed: true });
    assert.equal(recordToggle.getAttribute('aria-pressed'), 'true');
    recordToggle.fire('click');
    assert.deepEqual(records, [false, false]);
    recordToggle.fire('click');
    assert.deepEqual(records, [false, false, true]);

    strip.setState({ range: null, scale: 'day', positionMs: null, disabled: true });
    assert.equal(jumpStartBtn.disabled, true);
    assert.equal(jumpEndBtn.disabled, true);
    assert.equal(playBtn.disabled, true);
    assert.equal(recordToggle.disabled, true);
    strip.destroy();
  });

  it('createTimeStrip: перетаскивание снимается при выключении полосы и в destroy', () => {
    const strip = createTimeStrip({ firstDayOfWeek: 1 });
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 3, 14) };
    strip.setState({ range, scale: 'day', positionMs: range.startMs });
    const sliderShim = strip.slider as unknown as ShimElement;
    const axis = strip.axis as unknown as ShimElement;
    axis.rect = { left: 0, top: 0, right: 200, bottom: 44, width: 200, height: 44 };

    sliderShim.fire('mousedown');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'true');
    // Полоса выключилась во время захвата — подсветка drag гаснет.
    strip.setState({ range, scale: 'day', positionMs: range.startMs, disabled: true });
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');
    strip.setState({ range, scale: 'day', positionMs: range.startMs });
    sliderShim.fire('mousedown');
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'true');
    strip.destroy();
    assert.equal(strip.root.getAttribute('data-timelapse-dragging'), 'false');

    // Драг за подсветку: выключение полосы и destroy снимают drag и слушатели
    // документа (волна 30, ошибка cf5f03ee).
    const strip2 = createTimeStrip({ firstDayOfWeek: 1 });
    strip2.setState({ range, scale: 'day', positionMs: range.startMs });
    const axis2 = strip2.axis as unknown as ShimElement;
    const highlight2 = axis2.querySelector('.timestrip-highlight') as unknown as ShimElement;
    axis2.rect = { left: 0, top: 0, right: 200, bottom: 44, width: 200, height: 44 };
    highlight2.fire('mousedown', { button: 0, clientX: 100, preventDefault: () => undefined });
    assert.equal(strip2.root.getAttribute('data-timelapse-dragging'), 'true');
    assert.equal((docListeners.get('mousemove')?.length ?? 0) > 0, true);
    strip2.setState({ range, scale: 'day', positionMs: range.startMs, disabled: true });
    assert.equal(strip2.root.getAttribute('data-timelapse-dragging'), 'false');
    assert.equal(docListeners.get('mousemove')?.length ?? 0, 0);
    strip2.setState({ range, scale: 'day', positionMs: range.startMs });
    highlight2.fire('mousedown', { button: 0, clientX: 100, preventDefault: () => undefined });
    assert.equal(strip2.root.getAttribute('data-timelapse-dragging'), 'true');
    strip2.destroy();
    assert.equal(strip2.root.getAttribute('data-timelapse-dragging'), 'false');
    assert.equal(docListeners.get('mousemove')?.length ?? 0, 0);
    assert.equal(docListeners.get('mouseup')?.length ?? 0, 0);
  });

  it('createTimeStrip: поле даты полосы — сегментная маска yyyy-MM-dd, Tab не ломает обход', () => {
    const strip = createTimeStrip({ firstDayOfWeek: 1 });
    const range = { startMs: at(2024, 3, 11), endMs: at(2024, 12, 31) };
    strip.setState({ range, scale: 'day', positionMs: at(2024, 3, 13) });
    const controls = strip.root.children[2] as unknown as ShimElement;
    const dateRoot = controls.children[1] as unknown as ShimElement;
    assert.equal(dateRoot.classList.contains('date-field'), true);
    assert.equal(dateRoot.classList.contains('timestrip-date'), true);

    // Маска: один фокус (input) + визуальный слой сегментов поверх него.
    const dateInput = dateRoot.querySelector('.date-field-input') as unknown as ShimElement;
    assert.ok(dateInput, 'ввод поля даты на месте');
    const mask = dateRoot.querySelector('.date-field-mask') as unknown as ShimElement;
    assert.ok(mask, 'обёртка маски есть в полосе');
    assert.equal(mask.parent, dateRoot);
    const overlay = mask.querySelector('.date-field-segments') as unknown as ShimElement;
    assert.ok(overlay, 'слой сегментов есть в полосе');
    assert.equal(overlay.getAttribute('aria-hidden'), 'true');
    const segs = dateRoot.querySelectorAll('.date-field-segment');
    assert.deepEqual(
      segs.map((el) => el.getAttribute('data-segment')),
      ['year', 'month', 'day'],
      'порядок сегментов полосы — yyyy-MM-dd',
    );
    assert.equal(dateRoot.querySelectorAll('input').length, 1, 'фокус поля даты в полосе один');
    assert.deepEqual(
      segs.map((el) => el.textContent),
      ['2024', '03', '13'],
      'маска показывает дату позиции полосы',
    );
    const active = () =>
      segs.find((el) => el.classList.contains('date-field-segment--active'))?.getAttribute('data-segment');
    const key = (k: string, opts: { shiftKey?: boolean } = {}) => {
      const ev = {
        key: k,
        shiftKey: opts.shiftKey === true,
        prevented: false,
        preventDefault: () => {
          ev.prevented = true;
        },
      };
      dateInput.fire('keydown', ev);
      return ev.prevented;
    };

    // Фокус в поле → активен год; Tab внутри маски ведёт по сегментам,
    // на краю НЕ гасится — фокус уходит к соседним контролам полосы/F6.
    dateInput.focus();
    assert.equal(active(), 'year');
    assert.equal(key('Tab', { shiftKey: true }), false, 'Shift+Tab на первом сегменте не гасится');
    assert.equal(key('Tab'), true, 'Tab ведёт к месяцу');
    assert.equal(active(), 'month');
    assert.equal(key('Tab'), true, 'Tab ведёт ко дню');
    assert.equal(active(), 'day');
    assert.equal(key('Tab'), false, 'Tab на последнем сегменте не гасится — фокус уходит по панели');

    // Печать цифр заполняет сегменты и применяется к позиции полосы.
    dateInput.focus();
    for (const ch of '2024') key(ch);
    assert.equal(active(), 'month', '4 цифры года — переход к месяцу');
    for (const ch of '06') key(ch);
    for (const ch of '15') key(ch);
    assert.equal(dateInput.value, '2024-06-15');
    dateInput.fire('change');
    assert.equal(dateInput.value, '2024-06-15', 'валидная дата в полосе принята');
    assert.deepEqual(
      segs.map((el) => el.textContent),
      ['2024', '06', '15'],
      'сегменты показывают принятую дату',
    );
    assert.equal(
      strip.root.getAttribute('data-timelapse-position'),
      String(at(2024, 6, 15)),
      'позиция полосы перешла на введённую дату',
    );

    // Частичный ввод откатывается к текущей дате полосы.
    dateInput.focus();
    for (const ch of '202') key(ch);
    assert.equal(dateInput.value, '202-06-15');
    dateInput.fire('blur');
    assert.equal(dateInput.value, localDayOfMs(at(2024, 6, 15)), 'частичный черновик откатился');
    assert.deepEqual(
      segs.map((el) => el.textContent),
      ['2024', '06', '15'],
      'маска вернулась к дате позиции',
    );

    // Ручная очистка всех сегментов (Delete) возвращает прежнюю дату — поле
    // не остаётся пустым и не держит ошибку (волна 28, ошибка 581f5edb).
    dateInput.focus();
    assert.equal(active(), 'year');
    key('Delete');
    key('ArrowRight');
    key('Delete');
    key('ArrowRight');
    key('Delete');
    assert.equal(dateInput.value, '', 'черновик всех сегментов пуст');
    dateInput.fire('change');
    assert.equal(dateInput.value, localDayOfMs(at(2024, 6, 15)), 'ручная очистка вернула прежнюю дату');
    assert.deepEqual(
      segs.map((el) => el.textContent),
      ['2024', '06', '15'],
      'маска вернулась к прежней дате',
    );
    assert.equal(
      strip.root.getAttribute('data-timelapse-position'),
      String(at(2024, 6, 15)),
      'позиция полосы не изменилась',
    );

    // Выключенная полоса гасит маску и блокирует ввод.
    strip.setState({ range: null, scale: 'day', positionMs: null, disabled: true });
    assert.equal(dateRoot.classList.contains('date-field--disabled'), true, 'маска приглушена вместе с полем');
    assert.equal(dateInput.disabled, true);
    assert.equal(key('1'), false, 'выключенное поле полосы не вводится');
    strip.destroy();
  });
});
