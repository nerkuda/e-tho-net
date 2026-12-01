/**
 * Календарь месяца и сортировка таблиц — клавиатурные действия (требование
 * 6423f147, задача fd6aa128; пакет конвенций ea469a22).
 *
 * Проверяется ОБЩИЙ компонент `lib/month-calendar.ts` и правила ядра
 * навигации:
 *   • сетка дней — одна точка остановки Tab (roving tabindex через каретку);
 *   • стрелки ходят по дням, Home/End — к краям недели сети, PgUp/PgDn —
 *     месяцы с прижатием числа (31 → последний день короткого месяца);
 *   • переход через границу месяца перелистывает сетку сам;
 *   • Shift+стрелки расширяют период от закреплённой даты, диапазон
 *     нормализуется; Enter выбирает день; «Сегодня» — действие реестра;
 *   • сочетания объявлены записями реестра, своего перехвата клавиш нет.
 *
 * Дом — DOM-шим (конвенция `month-calendar-week-drag.test.ts`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { UI_KEYMAP_ACTION_DEFS, defineActions } from '../src/renderer/lib/action-registry.js';
import { dispatchKeyEvent, keymapInternals } from '../src/renderer/lib/keymap.js';
import { currentElementInternals } from '../src/renderer/lib/ui/current-element.js';
import { nextCalendarDay } from '../src/renderer/lib/ui/nav-core.js';
import { ShimElement } from './dom-shim.js';

function installShim(): void {
  (globalThis as any).document = {
    documentElement: new ShimElement('html'),
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body: new ShimElement('body'),
    activeElement: new ShimElement('body'),
    activeElementTracking: true,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
    querySelector: (): null => null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = (): void => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  });
  win.addEventListener = (): void => undefined;
  win.removeEventListener = (): void => undefined;
}

interface CalendarOptions {
  from?: string;
  to?: string;
  firstDayOfWeek?: number;
  month?: { year: number; month: number };
}

/** Смонтировать календарь на ноябрь 2026 и собрать журнал событий. */
async function mountCalendar(options: CalendarOptions = {}): Promise<{
  root: ShimElement;
  handle: { getMonth(): { year: number; month: number }; destroy(): void };
  calls: { days: string[]; ranges: Array<[string, string]> };
}> {
  installShim();
  keymapInternals.reset();
  currentElementInternals.reset();
  defineActions(UI_KEYMAP_ACTION_DEFS);
  const { buildMonthCalendar } = await import('../src/renderer/lib/month-calendar.js');
  const calls: { days: string[]; ranges: Array<[string, string]> } = { days: [], ranges: [] };
  const handle = buildMonthCalendar({
    month: options.month ?? { year: 2026, month: 11 },
    today: '2026-11-15',
    firstDayOfWeek: options.firstDayOfWeek ?? 1,
    weekNumbers: true,
    enableRangeDrag: true,
    ...(options.from !== undefined ? { from: options.from } : {}),
    ...(options.to !== undefined ? { to: options.to } : {}),
    onPickDay: (day: string) => calls.days.push(day),
    onRangeChange: (from: string, to: string) => calls.ranges.push([from, to]),
  });
  return { root: handle.root as unknown as ShimElement, handle, calls };
}

/** Кнопка дня по точной локальной дате (`title`: свойство либо атрибут). */
function dayButton(root: ShimElement, day: string): ShimElement {
  const node = root.findAll((candidate: ShimElement) => {
    if (!candidate.classList.contains('cal-day')) return false;
    const title = (candidate as unknown as { title?: string }).title;
    return (title ?? candidate.getAttribute('title')) === day;
  })[0];
  assert.notEqual(node, undefined, `в сетке есть день ${day}`);
  return node!;
}

/** Поставить фокус в день так, как это делает браузер (focusin всплывает). */
function focusDay(day: ShimElement): void {
  day.dispatchEvent({ type: 'focusin', bubbles: true, target: day });
}

/** Клавиатурное событие для диспетчера. */
function keyEvent(
  target: ShimElement,
  key: string,
  init: { code?: string; altKey?: boolean; shiftKey?: boolean } = {},
): any {
  return {
    type: 'keydown',
    key,
    code: init.code ?? key,
    target,
    repeat: false,
    ctrlKey: false,
    altKey: init.altKey === true,
    shiftKey: init.shiftKey === true,
    metaKey: false,
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation: (): void => undefined,
  };
}

/** Активная кнопка дня (фокус окна в шиме ведётся документом). */
function focusedDay(): ShimElement | null {
  const active = (globalThis as any).document.activeElement as ShimElement | null;
  return active !== null && active.classList?.contains('cal-day') === true ? active : null;
}

describe('ядро навигации: дни календаря (6423f147)', () => {
  it('стрелки ходят по дням, Home/End — к краям недели сети', () => {
    assert.equal(nextCalendarDay('2026-11-11', 'left'), '2026-11-10');
    assert.equal(nextCalendarDay('2026-11-11', 'right'), '2026-11-12');
    assert.equal(nextCalendarDay('2026-11-11', 'up'), '2026-11-04');
    assert.equal(nextCalendarDay('2026-11-11', 'down'), '2026-11-18');
    // Среда 2026-11-11: неделя с понедельника и с воскресенья.
    assert.equal(nextCalendarDay('2026-11-11', 'home', 1), '2026-11-09');
    assert.equal(nextCalendarDay('2026-11-11', 'end', 1), '2026-11-15');
    assert.equal(nextCalendarDay('2026-11-11', 'home', 7), '2026-11-08');
    assert.equal(nextCalendarDay('2026-11-11', 'end', 7), '2026-11-14');
  });

  it('PgUp/PgDn — месяцы с прижатием числа к концу короткого месяца', () => {
    assert.equal(nextCalendarDay('2026-01-31', 'monthNext'), '2026-02-28');
    assert.equal(nextCalendarDay('2026-03-31', 'monthPrev'), '2026-02-28');
    assert.equal(nextCalendarDay('2024-01-31', 'monthNext'), '2024-02-29');
    assert.equal(nextCalendarDay('2026-03-15', 'monthPrev'), '2026-02-15');
    assert.equal(nextCalendarDay('2026-12-31', 'monthNext'), '2027-01-31');
  });
});

describe('календарь месяца: клавиатура сетки дней (6423f147)', () => {
  beforeEach(() => installShim());

  it('сетка — одна точка остановки Tab: каретка на выбранном дне', async () => {
    const { root } = await mountCalendar({ from: '2026-11-10' });
    assert.equal(dayButton(root, '2026-11-10').tabIndex, 0, 'Tab входит в выбранный день');
    assert.equal(dayButton(root, '2026-11-11').tabIndex, -1, 'прочие дни — вне Tab-порядка');
  });

  it('стрелки двигают каретку, фокус идут за ней', async () => {
    const { root } = await mountCalendar({ from: '2026-11-10' });
    const day = dayButton(root, '2026-11-10');
    focusDay(day);

    const event = keyEvent(day, 'ArrowRight', { code: 'ArrowRight' });
    assert.equal(dispatchKeyEvent(event), true, '→ обработана контекстом календаря');
    assert.equal(event.defaultPrevented, true);
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-11-11');
    assert.equal(dayButton(root, '2026-11-11').tabIndex, 0, 'Tab-стоп переехал');
    assert.equal(dayButton(root, '2026-11-10').tabIndex, -1);
  });

  it('переход через границу месяца перелистывает сетку сам', async () => {
    const { root, handle } = await mountCalendar({ from: '2026-11-30' });
    const day = dayButton(root, '2026-11-30');
    focusDay(day);

    dispatchKeyEvent(keyEvent(day, 'ArrowRight', { code: 'ArrowRight' }));
    assert.deepEqual(handle.getMonth(), { year: 2026, month: 12 });
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-12-01');
  });

  it('PgUp/PgDn переводят на месяц с сохранением числа', async () => {
    const { root, handle } = await mountCalendar({ from: '2026-11-15' });
    const day = dayButton(root, '2026-11-15');
    focusDay(day);

    dispatchKeyEvent(keyEvent(day, 'PageDown', { code: 'PageDown' }));
    assert.deepEqual(handle.getMonth(), { year: 2026, month: 12 });
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-12-15');

    dispatchKeyEvent(keyEvent(focusedDay()!, 'PageUp', { code: 'PageUp' }));
    assert.deepEqual(handle.getMonth(), { year: 2026, month: 11 });
  });

  it('Home/End ведут к краям недели сети', async () => {
    const { root } = await mountCalendar({ from: '2026-11-11', firstDayOfWeek: 1 });
    focusDay(dayButton(root, '2026-11-11'));

    dispatchKeyEvent(keyEvent(dayButton(root, '2026-11-11'), 'Home', { code: 'Home' }));
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-11-09');

    dispatchKeyEvent(keyEvent(focusedDay()!, 'End', { code: 'End' }));
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-11-15');
  });

  it('Shift+стрелки расширяют период от закреплённой даты', async () => {
    const { root, calls } = await mountCalendar({ from: '2026-11-10', to: '2026-11-10' });
    focusDay(dayButton(root, '2026-11-10'));

    dispatchKeyEvent(
      keyEvent(dayButton(root, '2026-11-10'), 'ArrowRight', {
        code: 'ArrowRight',
        shiftKey: true,
      }),
    );
    assert.deepEqual(calls.ranges, [['2026-11-10', '2026-11-11']]);

    dispatchKeyEvent(keyEvent(focusedDay()!, 'ArrowRight', { code: 'ArrowRight', shiftKey: true }));
    assert.deepEqual(calls.ranges, [
      ['2026-11-10', '2026-11-11'],
      ['2026-11-10', '2026-11-12'],
    ]);

    // Обратное направление нормализуется: тянем от 12-го к 9-му.
    dispatchKeyEvent(keyEvent(focusedDay()!, 'ArrowLeft', { code: 'ArrowLeft', shiftKey: true }));
    dispatchKeyEvent(keyEvent(focusedDay()!, 'ArrowLeft', { code: 'ArrowLeft', shiftKey: true }));
    assert.deepEqual(calls.ranges[2], ['2026-11-10', '2026-11-11']);
    assert.deepEqual(calls.ranges[3], ['2026-11-10', '2026-11-10']);

    dispatchKeyEvent(keyEvent(focusedDay()!, 'ArrowLeft', { code: 'ArrowLeft', shiftKey: true }));
    assert.deepEqual(calls.ranges[4], ['2026-11-09', '2026-11-10']);
  });

  it('Enter выбирает день тем же путём, что клик', async () => {
    const { root, calls } = await mountCalendar({ from: '2026-11-10' });
    focusDay(dayButton(root, '2026-11-10'));

    dispatchKeyEvent(keyEvent(dayButton(root, '2026-11-10'), 'Enter', { code: 'Enter' }));
    assert.deepEqual(calls.days, ['2026-11-10']);
  });

  it('«Сегодня» — действие реестра: возвращает месяц и каретку на сегодня', async () => {
    const { root, handle } = await mountCalendar({
      from: '2026-09-10',
      month: { year: 2026, month: 9 },
    });
    const day = dayButton(root, '2026-09-10');
    focusDay(day);

    const event = keyEvent(day, 't', { code: 'KeyT', altKey: true });
    assert.equal(dispatchKeyEvent(event), true, 'Alt+T — запись реестра');
    assert.deepEqual(handle.getMonth(), { year: 2026, month: 11 });
    assert.equal(focusedDay()?.title ?? focusedDay()?.getAttribute('title'), '2026-11-15');
  });

  it('destroy снимает каретку и её клавиатурный контекст', async () => {
    const { root, handle } = await mountCalendar({ from: '2026-11-10' });
    const day = dayButton(root, '2026-11-10');
    focusDay(day);
    assert.equal(dispatchKeyEvent(keyEvent(day, 'ArrowRight', { code: 'ArrowRight' })), true);

    handle.destroy();
    // Слушатели сняты: фокус в сетке больше не поднимает контекст календаря.
    focusDay(day);
    assert.equal(
      dispatchKeyEvent(keyEvent(day, 'ArrowRight', { code: 'ArrowRight' })),
      false,
      'после destroy клавиши календарю не принадлежат',
    );
  });
});
