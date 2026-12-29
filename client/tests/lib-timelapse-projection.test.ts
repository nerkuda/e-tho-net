/**
 * Юнит-тесты проекции истории таймлапса (`lib/timelapse/projection.ts`, волна 4
 * ТП aa432b2b, задача ff013396).
 *
 * Проверяет правила таблицы решения 4: появление мысли (включая HOME и
 * дневниковую запись), появление связи, границу вступления в силу смены
 * актуальности/корзины (в обе стороны), блёклость и исчезновение, унос связей,
 * дневниковые записи по периодам (включая запись-момент, будущую запись,
 * единственную цель HOME и legacy-запись на связи), давность, степени и
 * события для часов. Волна 13 (решение 20 ТП): опция `hideInactive` —
 * скрытие неактуальных мыслей и связей на границе периода.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TimelapseHistory } from '@etn/shared';

import {
  buildTimelapseIndex,
  diaryActiveInPeriod,
  effectiveActualityMs,
  frameAt,
  freshnessAt,
  LINK_ACTIVE,
  LINK_ABSENT,
  LINK_INACTIVE,
  nextEventPeriod,
  NODE_ABSENT,
  NODE_ACTIVE,
  NODE_INACTIVE,
  thoughtRowVisibleAt,
} from '../src/renderer/lib/timelapse/projection.js';

/** Локальная дата/время в мс. */
function at(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

const JAN1 = at(2026, 1, 1);
const JAN2 = at(2026, 1, 2);
const JAN3 = at(2026, 1, 3);
const JAN4 = at(2026, 1, 4);
const JAN5 = at(2026, 1, 5);
const JAN6 = at(2026, 1, 6);
const JAN10 = at(2026, 1, 10);

/** Пустая история. */
function history(partial: Partial<TimelapseHistory> = {}): TimelapseHistory {
  return { thoughts: [], links: [], diary: [], ...partial };
}

describe('period/actuality helpers', () => {
  it('effectiveActualityMs — следующая граница периода после периода события', () => {
    assert.equal(effectiveActualityMs(at(2026, 1, 2, 10), 'day'), JAN3);
    assert.equal(effectiveActualityMs(JAN2, 'day'), JAN3);
    // Неделя с понедельника: 4 января 2026 — воскресенье (неделя с 29 дек).
    assert.equal(effectiveActualityMs(at(2026, 1, 4, 12), 'week', 1), at(2026, 1, 5));
    assert.equal(effectiveActualityMs(JAN2, 'month'), at(2026, 2, 1));
    assert.equal(effectiveActualityMs(Number.NaN, 'day'), Number.POSITIVE_INFINITY);
  });

  it('diaryActiveInPeriod — момент, интервал, пересечение периодов', () => {
    const moment = { validFromMs: at(2026, 1, 2, 15), validToMs: at(2026, 1, 2, 15) };
    assert.equal(diaryActiveInPeriod(moment, JAN2, 'day'), true);
    assert.equal(diaryActiveInPeriod(moment, JAN1, 'day'), false);
    assert.equal(diaryActiveInPeriod(moment, JAN3, 'day'), false);

    const sameDay = { validFromMs: at(2026, 1, 2, 10), validToMs: at(2026, 1, 2, 12) };
    assert.equal(diaryActiveInPeriod(sameDay, JAN2, 'day'), true);
    assert.equal(diaryActiveInPeriod(sameDay, JAN3, 'day'), false);

    const multi = { validFromMs: at(2026, 1, 2, 12), validToMs: at(2026, 1, 4, 12) };
    assert.equal(diaryActiveInPeriod(multi, JAN1, 'day'), false);
    assert.equal(diaryActiveInPeriod(multi, JAN2, 'day'), true);
    assert.equal(diaryActiveInPeriod(multi, JAN3, 'day'), true);
    assert.equal(diaryActiveInPeriod(multi, JAN4, 'day'), true);
    assert.equal(diaryActiveInPeriod(multi, JAN5, 'day'), false);
  });
});

describe('appearance rules', () => {
  it('мысль появляется по created_at, дневниковая запись переносит появление раньше', () => {
    const h = history({
      thoughts: [['a', at(2026, 1, 3, 12), at(2026, 1, 3, 12), at(2026, 1, 3, 12), true, false]],
      diary: [['d1', 'a', at(2026, 1, 2, 9), at(2026, 1, 2, 10)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.equal(index.thoughts[0]!.appearanceMs, at(2026, 1, 2, 9));
    assert.equal(index.thoughts[0]!.appearancePeriodMs, JAN2);
    assert.equal(frameAt(index, JAN1).nodeState[0], NODE_ABSENT);
    assert.equal(frameAt(index, JAN2).nodeState[0], NODE_ACTIVE);
  });

  it('HOME: появление тоже учитывает дневник, но запись HOME не подсвечивает и не меняет давность', () => {
    const h = history({
      thoughts: [
        ['home', at(2026, 1, 5), at(2026, 1, 5, 8), at(2026, 1, 5), true, false],
      ],
      diary: [['dh', 'home', at(2026, 1, 2, 10), at(2026, 1, 2, 11)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day', homeId: 'home' });
    const home = index.thoughts[0]!;
    assert.equal(home.isHome, true);
    assert.equal(home.appearancePeriodMs, JAN2);
    assert.deepEqual(home.diary, []);
    const frame = frameAt(index, JAN2);
    assert.equal(frame.nodeState[0], NODE_ACTIVE);
    assert.equal(frame.nodeHighlighted[0], 0);
    assert.equal(frame.highlightedNodeCount, 0);
    assert.equal(frame.nodeFreshness[0], at(2026, 1, 5, 8));
  });

  it('без homeId или для обычной мысли запись HOME-цели не исключается', () => {
    const h = history({
      thoughts: [['a', JAN1, JAN1, JAN1, true, false]],
      diary: [['da', 'a', at(2026, 1, 2, 10), at(2026, 1, 2, 11)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day', homeId: 'home' });
    assert.equal(index.thoughts[0]!.isHome, false);
    const frame = frameAt(index, JAN2);
    assert.equal(frame.nodeHighlighted[0], 1);
  });
});

describe('links and actuality boundaries', () => {
  it('связь видна с даты создания, если оба конца видны', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', at(2026, 1, 3, 9), at(2026, 1, 3, 9), at(2026, 1, 3, 9), true, false],
      ],
      links: [['l', 'a', 'b', at(2026, 1, 2, 8), at(2026, 1, 2, 8), true, false, null, null, null, null]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.equal(index.links.length, 1);
    assert.equal(index.links[0]!.appearancePeriodMs, JAN2);
    // b ещё не появилась — связь не видна.
    assert.equal(frameAt(index, JAN2).linkState[0], LINK_ABSENT);
    const f3 = frameAt(index, JAN3);
    assert.equal(f3.linkState[0], LINK_ACTIVE);
    assert.equal(f3.visibleLinkCount, 1);
    assert.equal(f3.nodeDegree[0], 1);
    assert.equal(f3.nodeDegree[1], 1);
  });

  it('связь с отсутствующим концом отбрасывается при построении индекса', () => {
    const h = history({
      thoughts: [['a', JAN1, JAN1, JAN1, true, false]],
      links: [['l', 'a', 'ghost', JAN2, JAN2, true, false, null, null, null, null]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.equal(index.links.length, 0);
  });

  it('смена актуальности вступает в силу со следующей границы периода (в обе стороны)', () => {
    // Была активна, закрыта 2 января в 10:00 — блёклая только с 3 января.
    const closed = history({
      thoughts: [['a', JAN1, JAN1, at(2026, 1, 2, 10), false, false]],
    });
    const idxClosed = buildTimelapseIndex(closed, { scale: 'day' });
    assert.equal(frameAt(idxClosed, JAN2).nodeState[0], NODE_ACTIVE);
    assert.equal(frameAt(idxClosed, JAN3).nodeState[0], NODE_INACTIVE);
    assert.equal(thoughtRowVisibleAt(idxClosed, 'a', JAN2), true);
    assert.equal(thoughtRowVisibleAt(idxClosed, 'a', JAN3), true);

    // Была закрыта, открыта 2 января — до границы действует приближение «активна».
    const reopened = history({
      thoughts: [['a', JAN1, JAN1, at(2026, 1, 2, 10), true, false]],
    });
    const idxReopened = buildTimelapseIndex(reopened, { scale: 'day' });
    assert.equal(frameAt(idxReopened, JAN1).nodeState[0], NODE_ACTIVE);
    assert.equal(frameAt(idxReopened, JAN2).nodeState[0], NODE_ACTIVE);
    assert.equal(frameAt(idxReopened, JAN3).nodeState[0], NODE_ACTIVE);
  });

  it('ревизия 6: живой срез «сегодня» применяет актуальность и корзину сразу, история — по границе', () => {
    // Мысль закрыта «сегодня» в 10:00: на исторической позиции JAN2 (до
    // границы JAN3) она ещё активна, а в живом срезе «сегодня» — уже блёклая.
    const closed = history({
      thoughts: [
        ['a', JAN1, JAN1, at(2026, 1, 2, 10), false, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 10), true, true],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
    });
    const index = buildTimelapseIndex(closed, { scale: 'day' });
    const historyFrame = frameAt(index, JAN2);
    assert.equal(historyFrame.nodeState[0], NODE_ACTIVE);
    assert.equal(historyFrame.nodeState[1], NODE_ACTIVE);
    assert.equal(historyFrame.linkState[0], LINK_ACTIVE);
    const liveFrame = frameAt(index, JAN2, { liveSnapshot: true });
    assert.equal(liveFrame.nodeState[0], NODE_INACTIVE, 'закрытая мысль блёклая сразу');
    assert.equal(liveFrame.nodeState[1], NODE_ABSENT, 'мысль в корзине исчезает сразу');
    assert.equal(liveFrame.linkState[0], LINK_ABSENT, 'связь с мыслью в корзине уносится');
    assert.equal(thoughtRowVisibleAt(index, 'b', JAN2), true);
    assert.equal(thoughtRowVisibleAt(index, 'b', JAN2, { liveSnapshot: true }), false);
    assert.equal(thoughtRowVisibleAt(index, 'a', JAN2, { liveSnapshot: true }), true);
  });

  it('корзина: исчезновение только на границе периода; корзина+восстановление в том же периоде картинку не меняют', () => {
    const trashed = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 15), true, true],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
    });
    const idxTrashed = buildTimelapseIndex(trashed, { scale: 'day' });
    const f2 = frameAt(idxTrashed, JAN2);
    assert.equal(f2.nodeState[1], NODE_ACTIVE);
    assert.equal(f2.linkState[0], LINK_ACTIVE);
    assert.equal(thoughtRowVisibleAt(idxTrashed, 'b', JAN2), true);
    const f3 = frameAt(idxTrashed, JAN3);
    assert.equal(f3.nodeState[1], NODE_ABSENT);
    assert.equal(f3.linkState[0], LINK_ABSENT, 'исчезнувшая мысль уносит связи');
    assert.equal(f3.nodeDegree[0], 0);
    assert.equal(thoughtRowVisibleAt(idxTrashed, 'b', JAN3), false);

    const restoredSamePeriod = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 15), true, false],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
    });
    const idxRestored = buildTimelapseIndex(restoredSamePeriod, { scale: 'day' });
    for (const position of [JAN1, JAN2, JAN3]) {
      const frame = frameAt(idxRestored, position);
      assert.equal(frame.nodeState[1], NODE_ACTIVE);
      assert.equal(frame.linkState[0], LINK_ACTIVE);
    }
  });

  it('неактуальная мысль делает связи блёклыми; неактуальная связь блёклая', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 10), false, false],
        ['c', JAN1, JAN1, JAN1, true, false],
      ],
      links: [
        ['ab', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null],
        ['ac', 'a', 'c', JAN1, at(2026, 1, 2, 10), false, false, null, null, null, null],
      ],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    const f2 = frameAt(index, JAN2);
    assert.equal(f2.nodeState[1], NODE_ACTIVE);
    assert.equal(f2.linkState[0], LINK_ACTIVE);
    assert.equal(f2.linkState[1], LINK_ACTIVE);
    const f3 = frameAt(index, JAN3);
    assert.equal(f3.nodeState[1], NODE_INACTIVE);
    assert.equal(f3.linkState[0], LINK_INACTIVE);
    assert.equal(f3.linkState[1], LINK_INACTIVE);
  });
});

describe('diary rules', () => {
  it('запись действует весь свой период, будущая запись не двигает появление и давность, но подсветит в срок', () => {
    const futureStart = at(2026, 1, 10, 12);
    const h = history({
      thoughts: [['a', JAN1, at(2026, 1, 1, 8), JAN1, true, false]],
      diary: [['d', 'a', futureStart, at(2026, 1, 10, 13)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    const thought = index.thoughts[0]!;
    assert.equal(thought.appearancePeriodMs, JAN1);
    assert.equal(freshnessAt(thought, JAN5, 'day'), at(2026, 1, 1, 8));
    const f5 = frameAt(index, JAN5);
    assert.equal(f5.nodeHighlighted[0], 0);
    assert.equal(f5.nodeFreshness[0], at(2026, 1, 1, 8));
    const f10 = frameAt(index, JAN10);
    assert.equal(f10.nodeHighlighted[0], 1);
    assert.equal(f10.highlightedNodeCount, 1);
    assert.ok(f10.nodeFreshness[0]! > at(2026, 1, 10, 8));
  });

  it('давность = max(content_changed_at, конец периода записи)', () => {
    const h = history({
      thoughts: [['a', JAN1, at(2026, 1, 3, 10), JAN1, true, false]],
      diary: [
        ['d1', 'a', at(2026, 1, 2, 10), at(2026, 1, 4, 12)],
        ['d2', 'a', at(2026, 1, 6, 12), at(2026, 1, 6, 12)],
      ],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    const thought = index.thoughts[0]!;
    assert.equal(freshnessAt(thought, JAN2, 'day'), at(2026, 1, 4, 12));
    assert.equal(freshnessAt(thought, JAN4, 'day'), at(2026, 1, 4, 12));
    // Запись-момент 6 января: конец периода = следующая граница (7 января).
    assert.equal(freshnessAt(thought, JAN6, 'day'), JAN7Local());
    assert.equal(freshnessAt(thought, JAN5, 'day'), at(2026, 1, 4, 12));
  });

  it('legacy-запись на связи подсвечивает линию связи', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, JAN1, true, false],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
      diary: [['dl', 'l', at(2026, 1, 2, 10), at(2026, 1, 2, 12)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.equal(index.links[0]!.diary.length, 1);
    const f2 = frameAt(index, JAN2);
    assert.equal(f2.linkHighlighted[0], 1);
    assert.equal(f2.highlightedLinkCount, 1);
    assert.equal(f2.nodeHighlighted[0], 0);
    assert.equal(f2.nodeHighlighted[1], 0);
    assert.equal(frameAt(index, JAN3).linkHighlighted[0], 0);
  });

  it('eventPeriods содержит появление, границы актуальности и начала записей мыслей и связей', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', at(2026, 1, 3, 9), at(2026, 1, 3, 9), at(2026, 1, 2, 15), false, false],
      ],
      links: [['l', 'a', 'b', at(2026, 1, 4, 8), JAN1, true, false, null, null, null, null]],
      diary: [
        ['dt', 'a', at(2026, 1, 5, 8), at(2026, 1, 5, 9)],
        ['dl', 'l', at(2026, 1, 6, 8), at(2026, 1, 6, 9)],
      ],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.deepEqual(index.eventPeriods, [JAN1, JAN3, JAN4, JAN5, at(2026, 1, 6)]);
    assert.equal(nextEventPeriod(index.eventPeriods, JAN2), JAN3);
    assert.equal(nextEventPeriod(index.eventPeriods, at(2026, 1, 6)), null);
  });
});

function JAN7Local(): number {
  return at(2026, 1, 7);
}

describe('hide inactive (волна 13, решение 20 ТП)', () => {
  it('по умолчанию опция выключена: неактуальные остаются блёклыми', () => {
    const h = history({
      thoughts: [['a', JAN1, JAN1, at(2026, 1, 2, 10), false, false]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    assert.equal(index.hideInactive, false);
    const f3 = frameAt(index, JAN3);
    assert.equal(f3.nodeState[0], NODE_INACTIVE);
    assert.equal(f3.visibleNodeCount, 1);
    assert.equal(thoughtRowVisibleAt(index, 'a', JAN3), true);
    // Переопределение на кадре не меняет индекс.
    assert.equal(frameAt(index, JAN3, { hideInactive: true }).nodeState[0], NODE_ABSENT);
    assert.equal(index.hideInactive, false);
  });

  it('включена: мысль видна до границы периода после закрытия и скрывается на границе', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 10), false, false],
        ['c', JAN1, JAN1, JAN1, true, false],
      ],
      links: [
        ['ab', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null],
        ['bc', 'b', 'c', JAN1, JAN1, true, false, null, null, null, null],
        ['ac', 'a', 'c', JAN1, JAN1, true, false, null, null, null, null],
      ],
    });
    const index = buildTimelapseIndex(h, { scale: 'day', hideInactive: true });
    assert.equal(index.hideInactive, true);
    // Внутри периода закрытия (JAN2) мысль ещё выглядит как вошла в период — активна.
    const f2 = frameAt(index, JAN2);
    assert.equal(f2.nodeState[1], NODE_ACTIVE);
    assert.equal(f2.linkState[0], LINK_ACTIVE);
    assert.equal(f2.linkState[1], LINK_ACTIVE);
    assert.equal(f2.visibleNodeCount, 3);
    assert.equal(f2.visibleLinkCount, 3);
    assert.equal(f2.nodeDegree[1], 2);
    assert.equal(thoughtRowVisibleAt(index, 'b', JAN2), true);
    // На границе следующего периода (JAN3) мысль и её связи скрыты.
    const f3 = frameAt(index, JAN3);
    assert.equal(f3.nodeState[1], NODE_ABSENT);
    assert.equal(f3.linkState[0], LINK_ABSENT);
    assert.equal(f3.linkState[1], LINK_ABSENT);
    assert.equal(f3.linkState[2], LINK_ACTIVE, 'связь активных концов остаётся');
    assert.equal(f3.visibleNodeCount, 2);
    assert.equal(f3.visibleLinkCount, 1);
    assert.equal(f3.nodeDegree[0], 1);
    assert.equal(f3.nodeDegree[1], 0);
    assert.equal(f3.nodeDegree[2], 1);
    assert.equal(thoughtRowVisibleAt(index, 'b', JAN3), false);
    assert.equal(thoughtRowVisibleAt(index, 'a', JAN3), true);
    // Сквозная связь активных концов не ломает их.
    assert.equal(f3.nodeState[0], NODE_ACTIVE);
    assert.equal(f3.nodeState[2], NODE_ACTIVE);
  });

  it('граница скрытия зависит от масштаба: день / неделя / месяц', () => {
    const h = history({
      thoughts: [['a', JAN1, JAN1, at(2026, 1, 2, 10), false, false]],
    });
    const day = buildTimelapseIndex(h, { scale: 'day', hideInactive: true });
    assert.equal(frameAt(day, JAN2).nodeState[0], NODE_ACTIVE);
    assert.equal(frameAt(day, JAN3).nodeState[0], NODE_ABSENT);

    // Неделя с понедельника: 2 января 2026 (пятница) — та же неделя до 5 января.
    const week = buildTimelapseIndex(h, { scale: 'week', firstDayOfWeek: 1, hideInactive: true });
    assert.equal(frameAt(week, at(2026, 1, 5)).nodeState[0], NODE_ABSENT);
    assert.equal(frameAt(week, at(2026, 1, 4)).nodeState[0], NODE_ACTIVE);

    // Месяц: закрытие 2 января — граница 1 февраля.
    const month = buildTimelapseIndex(h, { scale: 'month', hideInactive: true });
    assert.equal(frameAt(month, at(2026, 1, 31, 23)).nodeState[0], NODE_ACTIVE);
    assert.equal(frameAt(month, at(2026, 2, 1)).nodeState[0], NODE_ABSENT);
  });

  it('закрытие и восстановление в одном периоде — на холсте ничего не меняется', () => {
    const restored = history({
      thoughts: [['a', JAN1, JAN1, at(2026, 1, 2, 15), true, false]],
    });
    const index = buildTimelapseIndex(restored, { scale: 'day', hideInactive: true });
    for (const position of [JAN1, JAN2, JAN3]) {
      const frame = frameAt(index, position);
      assert.equal(frame.nodeState[0], NODE_ACTIVE);
      assert.equal(frame.visibleNodeCount, 1);
      assert.equal(thoughtRowVisibleAt(index, 'a', position), true);
    }
  });

  it('связь скрывается по собственной неактуальности, а мысль — по возврату актуальности', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, JAN1, true, false],
        ['reopened', JAN1, JAN1, at(2026, 1, 2, 10), true, false],
      ],
      links: [
        ['l', 'a', 'b', JAN1, at(2026, 1, 2, 10), false, false, null, null, null, null],
      ],
    });
    const index = buildTimelapseIndex(h, { scale: 'day', hideInactive: true });
    assert.equal(frameAt(index, JAN2).linkState[0], LINK_ACTIVE);
    assert.equal(frameAt(index, JAN3).linkState[0], LINK_ABSENT);
    // Возврат актуальности (active=true, изменение 2 января — граница 3 января):
    // мысль видна и после границы.
    assert.equal(frameAt(index, JAN2).nodeState[2], NODE_ACTIVE);
    assert.equal(frameAt(index, JAN3).nodeState[2], NODE_ACTIVE);
  });

  it('живой срез «сегодня»: закрытая мысль скрыта сразу при включённой опции', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, at(2026, 1, 2, 10), true, false],
        ['b', JAN1, JAN1, at(2026, 1, 2, 10), false, false],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day', hideInactive: true });
    // История: до границы обе активны.
    const hist = frameAt(index, JAN2);
    assert.equal(hist.visibleNodeCount, 2);
    assert.equal(hist.linkState[0], LINK_ACTIVE);
    // Живой срез: закрытая мысль и связь с ней исчезают сразу.
    const live = frameAt(index, JAN2, { liveSnapshot: true });
    assert.equal(live.nodeState[1], NODE_ABSENT);
    assert.equal(live.linkState[0], LINK_ABSENT);
    assert.equal(live.visibleNodeCount, 1);
    assert.equal(live.visibleLinkCount, 0);
    assert.equal(thoughtRowVisibleAt(index, 'b', JAN2, { liveSnapshot: true }), false);
    // Опция выключена — живой срез лишь блёклый (как раньше).
    const off = buildTimelapseIndex(h, { scale: 'day', hideInactive: false });
    const liveOff = frameAt(off, JAN2, { liveSnapshot: true });
    assert.equal(liveOff.nodeState[1], NODE_INACTIVE);
    assert.equal(liveOff.visibleNodeCount, 2);
  });
});

describe('frame counts', () => {
  it('видимые и подсвеченные счётчики согласованы с массивами состояний', () => {
    const h = history({
      thoughts: [
        ['a', JAN1, JAN1, JAN1, true, false],
        ['b', JAN1, JAN1, JAN1, true, false],
      ],
      links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
      diary: [['d', 'a', JAN2, at(2026, 1, 2, 12)]],
    });
    const index = buildTimelapseIndex(h, { scale: 'day' });
    const f1 = frameAt(index, JAN1);
    assert.equal(f1.visibleNodeCount, 2);
    assert.equal(f1.visibleLinkCount, 1);
    assert.equal(f1.highlightedNodeCount, 0);
    const f2 = frameAt(index, JAN2);
    assert.equal(f2.highlightedNodeCount, 1);
    assert.equal(f2.visibleNodeCount, 2);
    assert.equal(f2.visibleLinkCount, 1);
    assert.equal(f2.nodeHighlighted[0], 1);
    assert.equal(f2.nodeHighlighted[1], 0);
  });
});
