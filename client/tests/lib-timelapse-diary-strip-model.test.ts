/**
 * Юнит-таблица чистой модели полосы дневниковых записей таймлапса (0.18.1,
 * волна 19, задача bf964f1d, требование b7227b2b) — все ветки:
 *
 *   * период: `diaryActiveInPeriod` (запись-момент — в своём периоде;
 *     интервальная — при пересечении периода масштаба; день/неделя/месяц;
 *     границы полуоткрытого интервала);
 *   * одна запись — один чип (несколько строк-целей схлопываются);
 *   * цель-мысль: проходит отбор (история уже отфильтрована) и видима на
 *     момент — корзина на момент, «Скрывать неактуальные» (до/после границы),
 *     блёклая при выключенной опции участвует, ещё не появившаяся — нет;
 *   * цель-связь (legacy) не участвует; запись без целей-мыслей скрыта;
 *   * HOME: `filterTimelapseHistory` сохраняет дневниковые строки HOME при
 *     активном отборе (мысль и связи HOME в кадр не добавляет), модель считает
 *     HOME всегда проходящей целью (`isHome`);
 *   * порядок: `valid_from` ↑, при равенстве `valid_to` ↑, затем `id` ↑;
 *   * подписи: имя/период/`use_time` из `TimelapseDiaryLabel`; без подписи —
 *     пустое имя и период из снимка;
 *   * план клика: одна цель (включая единственную HOME) — переход; две и
 *     более не-HOME — меню без HOME.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type {
  TimelapseDiaryLabel,
  TimelapseDiaryRow,
  TimelapseHistory,
  TimelapseLinkRow,
} from '@etn/shared';

import { formatRecordPeriod } from '../src/renderer/lib/date-period-dialog.js';
import { buildTimelapseIndex } from '../src/renderer/lib/timelapse/projection.js';
import {
  buildDiaryStripItems,
  diaryStripClickPlan,
  type DiaryStripItem,
} from '../src/renderer/lib/timelapse/diary-strip-model.js';
import {
  filterTimelapseHistory,
  nextPeriodStart,
  periodStart,
  type TimelapseScale,
} from '../src/renderer/lib/timelapse/time-strip.js';

/** Локальная дата (полночь) — в поясе наблюдателя, как считает сетка периодов. */
function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function thoughtRow(
  id: string,
  createdMs: number,
  opts: { active?: boolean; marked?: boolean; actualityChangedMs?: number } = {},
): [string, number, number, number, boolean, boolean] {
  return [
    id,
    createdMs,
    createdMs,
    opts.actualityChangedMs ?? createdMs,
    opts.active ?? true,
    opts.marked ?? false,
  ];
}

function diaryRow(id: string, ownerId: string, fromMs: number, toMs: number): TimelapseDiaryRow {
  return [id, ownerId, fromMs, toMs];
}

function linkRow(
  id: string,
  sourceId: string,
  targetId: string,
  createdMs: number,
): TimelapseLinkRow {
  return [id, sourceId, targetId, createdMs, createdMs, true, false, null, null, null, null];
}

function label(
  id: string,
  displayTitle: string,
  validFrom: string,
  validTo: string | null,
  useTime = false,
): TimelapseDiaryLabel {
  return {
    id,
    displayTitle,
    title: displayTitle === '' ? null : displayTitle,
    valid_from: validFrom,
    // Сервер отдаёт valid_to всегда заполненным: у записи-момента он равен valid_from.
    valid_to: validTo ?? validFrom,
    use_time: useTime,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function build(
  history: TimelapseHistory,
  options: {
    scale?: TimelapseScale;
    firstDayOfWeek?: number;
    homeId?: string | null;
    hideInactive?: boolean;
    positionMs: number;
    liveSnapshot?: boolean;
    labels?: ReadonlyMap<string, TimelapseDiaryLabel> | null;
  },
) {
  const index = buildTimelapseIndex(history, {
    scale: options.scale ?? 'day',
    firstDayOfWeek: options.firstDayOfWeek ?? 1,
    homeId: options.homeId ?? null,
    hideInactive: options.hideInactive ?? false,
  });
  return buildDiaryStripItems({
    history,
    index,
    positionMs: options.positionMs,
    liveSnapshot: options.liveSnapshot,
    labels: options.labels ?? null,
    homeId: options.homeId ?? null,
  });
}

function idsOf(items: readonly DiaryStripItem[]): string[] {
  return items.map((item) => item.id);
}

describe('lib: модель полосы дневниковых записей таймлапса', () => {
  describe('период по diaryActiveInPeriod (масштаб день)', () => {
    const day = local(2024, 3, 10);
    const nextDay = local(2024, 3, 11);
    const history: TimelapseHistory = {
      thoughts: [thoughtRow('t1', local(2024, 2, 1))],
      links: [],
      diary: [
        // Запись-момент в этот день — в периоде.
        diaryRow('moment-in', 't1', local(2024, 3, 10, 12, 30), local(2024, 3, 10, 12, 30)),
        // Запись-момент вчера — не в периоде.
        diaryRow('moment-out', 't1', local(2024, 3, 9, 12, 30), local(2024, 3, 9, 12, 30)),
        // Интервал, пересекающий день (начался раньше, закончился в день) — в периоде.
        diaryRow('interval-in', 't1', local(2024, 3, 1), local(2024, 3, 10, 5, 0)),
        // Интервал начался в этот день и продолжается — в периоде.
        diaryRow('interval-starts-in', 't1', local(2024, 3, 10, 9, 0), nextDay + 1000),
        // Интервал закончился вчера — не в периоде (полуоткрытый [from, to)).
        diaryRow('interval-before', 't1', local(2024, 3, 1), day),
        // Интервал начинается с завтрашнего дня — не в периоде.
        diaryRow('interval-after', 't1', nextDay, local(2024, 3, 20)),
      ],
    };

    it('в периоде — момент этого дня и пересекающие его интервалы', () => {
      const items = build(history, { positionMs: day });
      assert.deepEqual(idsOf(items), ['interval-in', 'interval-starts-in', 'moment-in']);
    });

    it('соседний день видит только свои записи', () => {
      const prevDay = build(history, { positionMs: local(2024, 3, 9) });
      assert.deepEqual(idsOf(prevDay), [
        'interval-before', // закончился в полночь 10-го — ещё пересекает 9-е
        'interval-in',
        'moment-out',
      ]);
      const afterDay = build(history, { positionMs: nextDay });
      assert.deepEqual(idsOf(afterDay), ['interval-starts-in', 'interval-after']);
    });
  });

  describe('период на масштабах неделя и месяц', () => {
    const feb20 = local(2024, 2, 20);
    const mar1 = local(2024, 3, 1);
    const mar10 = local(2024, 3, 10);
    const mar11 = local(2024, 3, 11);
    const apr1 = local(2024, 4, 1);

    it('неделя с понедельника: интервал 20.02–01.03 пересекает неделю 04.03–10.03? нет — 01.03 < 04.03', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', feb20)],
        links: [],
        diary: [
          diaryRow('feb-interval', 't1', feb20, mar1),
          diaryRow('mar-moment', 't1', mar10, mar10),
        ],
      };
      const week = periodStart(mar11, 'week', 1); // неделя 11.03–17.03
      assert.equal(week, mar11);
      const items = build(history, { scale: 'week', positionMs: mar11 });
      assert.deepEqual(idsOf(items), []);
      const prevWeek = periodStart(mar10, 'week', 1); // неделя 04.03–10.03
      const prevItems = build(history, { scale: 'week', positionMs: prevWeek });
      assert.deepEqual(idsOf(prevItems), ['mar-moment']);
    });

    it('первый день недели сдвигает границу периода', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', feb20)],
        links: [],
        diary: [diaryRow('sun', 't1', mar10, mar10)],
      };
      // 10.03.2024 — воскресенье. При fdw=1 (пн) неделя 04.03–10.03; при fdw=7 (вс) — 10.03–16.03.
      assert.deepEqual(
        idsOf(build(history, { scale: 'week', positionMs: periodStart(mar10, 'week', 1), firstDayOfWeek: 1 })),
        ['sun'],
      );
      const weekStartMon = periodStart(mar10, 'week', 1);
      const weekStartSun = periodStart(mar10, 'week', 7);
      assert.notEqual(weekStartMon, weekStartSun, 'разные начала недели');
      assert.equal(weekStartSun, mar10);
      assert.deepEqual(
        idsOf(build(history, { scale: 'week', positionMs: weekStartSun, firstDayOfWeek: 7 })),
        ['sun'],
      );
      // Неделя 04.03 (fdw=7) начинается 03.03 (вс) — запись 10.03 туда не входит.
      const prevSunWeek = periodStart(mar10 - 24 * 3600 * 1000, 'week', 7);
      assert.equal(prevSunWeek, local(2024, 3, 3));
      assert.deepEqual(
        idsOf(build(history, { scale: 'week', positionMs: prevSunWeek, firstDayOfWeek: 7 })),
        [],
      );
    });

    it('месяц: интервал, заходящий в начало месяца, пересекает март; апрельский — нет', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', feb20)],
        links: [],
        diary: [
          diaryRow('to-mar1', 't1', feb20, local(2024, 3, 1, 5, 0)),
          diaryRow('mar10', 't1', mar10, mar10),
          diaryRow('apr-moment', 't1', local(2024, 4, 2), local(2024, 4, 2)),
        ],
      };
      const march = build(history, { scale: 'month', positionMs: mar1 });
      assert.deepEqual(idsOf(march), ['to-mar1', 'mar10']);
      const april = build(history, { scale: 'month', positionMs: apr1 });
      assert.deepEqual(idsOf(april), ['apr-moment']);
    });
  });

  describe('одна запись — один чип и состав целей', () => {
    const day = local(2024, 5, 1);

    it('несколько строк-целей одной записи схлопываются в один чип; порядок целей — первого появления', () => {
      const history: TimelapseHistory = {
        thoughts: [
          thoughtRow('t1', local(2024, 1, 1)),
          thoughtRow('t2', local(2024, 1, 1)),
          thoughtRow('t3', local(2024, 1, 1)),
        ],
        links: [],
        diary: [
          diaryRow('r1', 't2', day, day),
          diaryRow('r1', 't1', day, day),
          diaryRow('r1', 't2', day, day), // дубль цели
        ],
      };
      const items = build(history, { positionMs: day });
      assert.equal(items.length, 1, 'одна запись — один чип');
      assert.deepEqual(items[0]!.targets.map((target) => target.id), ['t2', 't1']);
      assert.deepEqual(items[0]!.targets.map((target) => target.isHome), [false, false]);
    });

    it('цель-связь (legacy) не участвует; запись только с целью-связью скрыта', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [
          linkRow('l1', 't1', 't1', local(2024, 1, 1)),
        ],
        diary: [
          diaryRow('link-only', 'l1', day, day),
          diaryRow('both', 'l1', day, day),
          diaryRow('both', 't1', day, day),
        ],
      };
      const items = build(history, { positionMs: day });
      assert.deepEqual(idsOf(items), ['both']);
      assert.deepEqual(items[0]!.targets.map((target) => target.id), ['t1']);
    });

    it('мысль, отфильтрованная отбором (её нет в индексе), не участвует; запись без целей скрыта', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [
          diaryRow('r1', 't1', day, day),
          diaryRow('r2', 'filtered-out', day, day),
        ],
      };
      const items = build(history, { positionMs: day });
      assert.deepEqual(idsOf(items), ['r1']);
    });
  });

  describe('видимость цели на момент позиции', () => {
    const day = local(2024, 6, 10);

    it('мысль в корзине на этот момент — цель не участвует', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1), { marked: true })],
        links: [],
        diary: [diaryRow('r-trash', 't1', day, day)],
      };
      const items = build(history, { positionMs: day });
      assert.deepEqual(idsOf(items), []);
    });

    it('запись будущего не попадает в период, пока не наступит её дата', () => {
      const future = local(2024, 8, 1);
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('r-future', 't1', future, future)],
      };
      assert.deepEqual(idsOf(build(history, { positionMs: day })), []);
      assert.deepEqual(idsOf(build(history, { positionMs: future })), ['r-future']);
    });

    it('«Скрывать неактуальные»: неактуальная цель до границы периода видна, после — скрыта; без опции — блёклая участвует', () => {
      // Мысль закрыта 5-го июня (actuality_changed_at): неактуальность вступает
      // в силу со следующей границы периода (для дня — 6-е июня).
      const history: TimelapseHistory = {
        thoughts: [
          thoughtRow('inactive', local(2024, 1, 1), {
            active: false,
            actualityChangedMs: local(2024, 6, 5),
          }),
        ],
        links: [],
        diary: [
          diaryRow('r-5', 'inactive', local(2024, 6, 5), local(2024, 6, 5)),
          diaryRow('r-6', 'inactive', local(2024, 6, 6), local(2024, 6, 6)),
        ],
      };
      // 5-е июня: до границы вступления мысль считается активной — цель участвует.
      assert.deepEqual(
        idsOf(build(history, { positionMs: local(2024, 6, 5), hideInactive: true })),
        ['r-5'],
      );
      // 6-е — после границы: при «Скрывать неактуальные» цель неактуальна и скрыта.
      assert.deepEqual(
        idsOf(build(history, { positionMs: local(2024, 6, 6), hideInactive: true })),
        [],
      );
      // Без опции блёклая мысль участвует.
      assert.deepEqual(
        idsOf(build(history, { positionMs: local(2024, 6, 6), hideInactive: false })),
        ['r-6'],
      );
    });

    it('живой конец (liveSnapshot): корзина применяется сразу; на прошлом — по границе периода', () => {
      const history: TimelapseHistory = {
        thoughts: [
          thoughtRow('trashed', local(2024, 1, 1), {
            marked: true,
            actualityChangedMs: day, // помечена в корзину сегодня
          }),
        ],
        links: [],
        diary: [
          diaryRow('r-today', 'trashed', day, day),
          diaryRow('r-yesterday', 'trashed', local(2024, 6, 9), local(2024, 6, 9)),
        ],
      };
      // Сегодня: на границе дня корзина уже вступила бы? effectiveActualityMs =
      // следующая граница после дня пометки = nextDay, поэтому «на момент» дня
      // 10-го при liveSnapshot=false мысль ещё видна, при liveSnapshot=true — уже нет.
      const todayFrozen = build(history, { positionMs: day, liveSnapshot: false });
      assert.deepEqual(idsOf(todayFrozen), ['r-today'], 'без liveSnapshot до границы — видна');
      const todayLive = build(history, { positionMs: day, liveSnapshot: true });
      assert.deepEqual(idsOf(todayLive), [], 'liveSnapshot применяет корзину сразу');
      const yesterday = build(history, { positionMs: local(2024, 6, 9), liveSnapshot: false });
      assert.deepEqual(idsOf(yesterday), ['r-yesterday'], 'в прошлом мысль ещё не в корзине');
    });
  });

  describe('HOME: всегда проходящая и filterTimelapseHistory', () => {
    const day = local(2024, 7, 1);

    it('filterTimelapseHistory при отборе сохраняет дневниковые строки HOME, не добавляя её мысль и связи в кадр', () => {
      const history: TimelapseHistory = {
        thoughts: [
          thoughtRow('home', local(2024, 1, 1)),
          thoughtRow('selected', local(2024, 1, 1)),
          thoughtRow('other', local(2024, 1, 1)),
        ],
        links: [
          linkRow('l-hs', 'selected', 'home', local(2024, 1, 2)),
          linkRow('l-so', 'selected', 'other', local(2024, 1, 2)),
        ],
        diary: [
          diaryRow('d-home', 'home', day, day),
          diaryRow('d-selected', 'selected', day, day),
          diaryRow('d-other', 'other', day, day),
          diaryRow('d-link-hs', 'l-hs', day, day),
          diaryRow('d-link-so', 'l-so', day, day),
        ],
      };
      const filtered = filterTimelapseHistory(history, new Set(['selected']), 'home');
      assert.deepEqual(
        filtered.thoughts.map((row) => row[0]),
        ['selected'],
        'в кадр попадает только отобранная мысль — подсветка HOME не меняется',
      );
      assert.deepEqual(filtered.links.map((row) => row[0]), [], 'связи HOME в кадр не добавляются');
      assert.deepEqual(
        filtered.diary.map((row) => row[0]).sort(),
        ['d-home', 'd-selected'],
        'дневниковые строки HOME сохранены (строка цели-связи отброшена вместе со связью)',
      );
    });

    it('без homeId отбор отбрасывает HOME и её строки (прежнее поведение)', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('home', local(2024, 1, 1)), thoughtRow('selected', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('d-home', 'home', day, day), diaryRow('d-selected', 'selected', day, day)],
      };
      const filtered = filterTimelapseHistory(history, new Set(['selected']));
      assert.deepEqual(filtered.thoughts.map((row) => row[0]), ['selected']);
      assert.deepEqual(filtered.diary.map((row) => row[0]), ['d-selected']);
    });

    it('модель видит запись HOME при активном отборе: цель HOME участвует с isHome, хотя её нет в индексе кадра', () => {
      const full: TimelapseHistory = {
        thoughts: [thoughtRow('home', local(2024, 1, 1)), thoughtRow('other', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('d-home', 'home', day, day), diaryRow('d-other', 'other', day, day)],
      };
      const filtered = filterTimelapseHistory(full, new Set(['other']), 'home');
      assert.deepEqual(filtered.thoughts.map((row) => row[0]), ['other']);
      const items = build(filtered, { positionMs: day, homeId: 'home' });
      assert.deepEqual(idsOf(items), ['d-home', 'd-other']);
      const homeItem = items.find((item) => item.id === 'd-home')!;
      assert.deepEqual(homeItem.targets, [{ id: 'home', isHome: true }]);
      const otherItem = items.find((item) => item.id === 'd-other')!;
      assert.deepEqual(otherItem.targets, [{ id: 'other', isHome: false }]);
    });
  });

  describe('порядок чипов', () => {
    const day = local(2024, 8, 1);

    it('valid_from ↑, при равенстве valid_to ↑, затем id ↑', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [
          diaryRow('b', 't1', local(2024, 8, 1, 10, 0), local(2024, 8, 1, 10, 0)),
          diaryRow('a-interval', 't1', local(2024, 8, 1, 9, 0), local(2024, 8, 1, 18, 0)),
          diaryRow('a', 't1', local(2024, 8, 1, 10, 0), local(2024, 8, 1, 12, 0)),
          diaryRow('c', 't1', local(2024, 8, 1, 8, 0), local(2024, 8, 1, 12, 0)),
          diaryRow('z', 't1', local(2024, 8, 1, 10, 0), local(2024, 8, 1, 10, 0)),
        ],
      };
      const items = build(history, { positionMs: day });
      assert.deepEqual(idsOf(items), ['c', 'a-interval', 'b', 'z', 'a']);
    });
  });

  describe('подписи и период чипа', () => {
    const day = local(2024, 9, 15);
    const fromMs = local(2024, 9, 15, 10, 30);
    const toMs = local(2024, 9, 15, 11, 45);

    it('имя, период и use_time берутся из подписи; у записи-момента valid_to null', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [
          diaryRow('r-interval', 't1', fromMs, toMs),
          diaryRow('r-moment', 't1', fromMs, fromMs),
        ],
      };
      const labels = new Map<string, TimelapseDiaryLabel>([
        ['r-interval', label('r-interval', 'Интервал', iso(fromMs), iso(toMs), true)],
        ['r-moment', label('r-moment', 'Момент', iso(fromMs), null, false)],
      ]);
      const items = build(history, { positionMs: day, labels });
      const interval = items.find((item) => item.id === 'r-interval')!;
      assert.equal(interval.displayTitle, 'Интервал');
      assert.equal(interval.useTime, true);
      assert.equal(interval.periodText, formatRecordPeriod(iso(fromMs), iso(toMs), true));
      assert.equal(interval.validFromMs, fromMs);
      assert.equal(interval.validToMs, toMs);
      const moment = items.find((item) => item.id === 'r-moment')!;
      assert.equal(moment.displayTitle, 'Момент');
      assert.equal(moment.useTime, false);
      assert.equal(moment.periodText, formatRecordPeriod(iso(fromMs), null, false));
    });

    it('без подписи: имя пустое (UI подставит «Пустая запись»), период — из снимка датой', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('r', 't1', day, day)],
      };
      const items = build(history, { positionMs: day, labels: new Map() });
      assert.equal(items.length, 1);
      assert.equal(items[0]!.displayTitle, '');
      assert.equal(items[0]!.useTime, false);
      assert.equal(items[0]!.periodText, formatRecordPeriod(iso(day), null, false));
    });

    it('пустое displayTitle подписи сохраняется пустым (подстановка — за экраном)', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('r-empty', 't1', day, day)],
      };
      const labels = new Map<string, TimelapseDiaryLabel>([
        ['r-empty', label('r-empty', '', iso(day), null, false)],
      ]);
      const items = build(history, { positionMs: day, labels });
      assert.equal(items[0]!.displayTitle, '');
      assert.equal(items[0]!.fullTitle, '', 'пустая запись — пустое полное имя (подстановка — за экраном)');
    });

    it('волна 21: fullTitle — title подписи целиком; из тела — displayTitle (усечённый сервером)', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('r-title', 't1', day, day), diaryRow('r-body', 't1', day, day)],
      };
      const longBodyLine = `${'Длинная строка тела '.repeat(8)}…`;
      const labels = new Map<string, TimelapseDiaryLabel>([
        [
          'r-title',
          {
            id: 'r-title',
            displayTitle: 'Собственный заголовок записи',
            title: 'Собственный заголовок записи',
            valid_from: iso(day),
            valid_to: iso(day),
            use_time: false,
          },
        ],
        [
          'r-body',
          {
            id: 'r-body',
            displayTitle: longBodyLine,
            title: null,
            valid_from: iso(day),
            valid_to: iso(day),
            use_time: false,
          },
        ],
      ]);
      const items = build(history, { positionMs: day, labels });
      const titled = items.find((item) => item.id === 'r-title')!;
      assert.equal(titled.fullTitle, 'Собственный заголовок записи');
      const bodyNamed = items.find((item) => item.id === 'r-body')!;
      assert.equal(bodyNamed.fullTitle, longBodyLine, 'имя из тела — displayTitle как есть (усечение сервером)');
      assert.equal(bodyNamed.displayTitle, longBodyLine);
    });

    it('волна 21: fullTitle берёт title подписи, даже если displayTitle отличается (обрезка)', () => {
      const history: TimelapseHistory = {
        thoughts: [thoughtRow('t1', local(2024, 1, 1))],
        links: [],
        diary: [diaryRow('r-own', 't1', day, day)],
      };
      const labels = new Map<string, TimelapseDiaryLabel>([
        [
          'r-own',
          {
            id: 'r-own',
            displayTitle: 'Короткое имя',
            title: '   Полный собственный заголовок записи  ',
            valid_from: iso(day),
            valid_to: iso(day),
            use_time: false,
          },
        ],
      ]);
      const items = build(history, { positionMs: day, labels });
      assert.equal(items[0]!.fullTitle, 'Полный собственный заголовок записи', 'title целиком, без пробелов по краям');
      assert.equal(items[0]!.displayTitle, 'Короткое имя');
    });
  });

  describe('план клика по чипу', () => {
    function itemWith(targets: Array<{ id: string; isHome: boolean }>): DiaryStripItem {
      return {
        id: 'r1',
        displayTitle: '',
        fullTitle: '',
        periodText: '',
        validFromMs: 0,
        validToMs: 0,
        useTime: false,
        targets,
      };
    }

    it('одна цель-мысль — переход сразу', () => {
      const plan = diaryStripClickPlan(itemWith([{ id: 't1', isHome: false }]));
      assert.deepEqual(plan, { kind: 'navigate', target: { id: 't1', isHome: false } });
    });

    it('единственная цель — HOME: переход к HOME', () => {
      const plan = diaryStripClickPlan(itemWith([{ id: 'home', isHome: true }]));
      assert.deepEqual(plan, { kind: 'navigate', target: { id: 'home', isHome: true } });
    });

    it('HOME + одна мысль: после исключения HOME одна цель — переход к мысли', () => {
      const plan = diaryStripClickPlan(
        itemWith([{ id: 'home', isHome: true }, { id: 't1', isHome: false }]),
      );
      assert.deepEqual(plan, { kind: 'navigate', target: { id: 't1', isHome: false } });
    });

    it('две и более мыслей (с HOME и без) — меню без HOME', () => {
      const withoutHome = diaryStripClickPlan(
        itemWith([{ id: 't1', isHome: false }, { id: 't2', isHome: false }]),
      );
      assert.deepEqual(withoutHome, {
        kind: 'menu',
        targets: [{ id: 't1', isHome: false }, { id: 't2', isHome: false }],
      });
      const withHome = diaryStripClickPlan(
        itemWith([
          { id: 'home', isHome: true },
          { id: 't1', isHome: false },
          { id: 't2', isHome: false },
        ]),
      );
      assert.deepEqual(withHome, {
        kind: 'menu',
        targets: [{ id: 't1', isHome: false }, { id: 't2', isHome: false }],
      });
    });

    it('целей нет — ничего', () => {
      assert.deepEqual(diaryStripClickPlan(itemWith([])), { kind: 'none' });
    });
  });

  describe('связь соседних периодов', () => {
    it('nextPeriodStart дня равен следующей локальной полуночи', () => {
      const day = local(2024, 3, 10);
      assert.equal(nextPeriodStart(day, 'day', 1), local(2024, 3, 11));
    });
  });
});
