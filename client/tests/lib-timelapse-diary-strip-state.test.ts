/**
 * Юнит-таблица чистой машины наведения, решения об анимации влёта и внешней
 * подсветки полосы дневниковых записей таймлапса (0.18.1, волна 21, ошибка
 * d6c99732, требование b7227b2b — ревизия 27.12.2026):
 * `lib/timelapse/diary-strip-state.ts` и чистые переходы внешней подсветки
 * `lib/timelapse/layout.ts` (`normalizeExternalHover`, `sameExternalHover`,
 * `externalHoverNext`).
 *
 * Таблица переходов наведения (строки-кейсы):
 *   idle + чип A (пауза) → pending A;
 *   pending A + A → то же состояние (таймер не перезапускается);
 *   pending A + B → pending B (старое ожидание снято);
 *   active A + A → то же состояние;
 *   active A + B → pending B, active null (старое снято сразу);
 *   active A / pending A + null (уход с полосы, вход на холст) → idle;
 *   любой + воспроизведение → idle;
 *   любой + Ctrl на чипе → idle (всплывашка и подсветка скрыты);
 *   отпущенный Ctrl → обычное наведение (pending);
 *   activate: только для pending-чипа → active; чужая цель не активируется.
 *
 * Таблица внешней подсветки: нормализация (null/пусто/дубликаты/пустые/
 * нестроковые), равенство, no-op при повторе, замена, сброс null/[] и снова
 * установка.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DIARY_STRIP_ENTER_ANIMATION_MS,
  DIARY_STRIP_ENTER_MIN_PERIOD_MS,
  diaryStripEnterAnimation,
  diaryStripHoverActivate,
  diaryStripHoverSync,
  IDLE_DIARY_STRIP_HOVER,
  type DiaryStripHoverState,
} from '../src/renderer/lib/timelapse/diary-strip-state.js';
import {
  externalHoverNext,
  normalizeExternalHover,
  sameExternalHover,
  type ExternalHoverTargets,
} from '../src/renderer/lib/timelapse/layout.js';

describe('волна 21: машина наведения на чип полосы дневниковых записей', () => {
  it('таблица переходов: чип → ожидание; соседний — старое снято сразу; уход/воспроизведение/Ctrl — idle', () => {
    const idle = IDLE_DIARY_STRIP_HOVER;
    const pendingA: DiaryStripHoverState = { pending: 'A', active: null };
    const activeA: DiaryStripHoverState = { pending: null, active: 'A' };

    // idle + чип A на паузе → ожидание A.
    assert.deepEqual(diaryStripHoverSync(idle, 'A', false, false), pendingA);
    // Повторное наведение на тот же чип (ожидание/активен) — то же состояние без перезапуска.
    const pending = diaryStripHoverSync(idle, 'A', false, false);
    assert.equal(diaryStripHoverSync(pending, 'A', false, false), pending);
    assert.equal(diaryStripHoverSync(activeA, 'A', false, false), activeA);
    // Соседний чип: прежнее снимается сразу, новое — в ожидание.
    assert.deepEqual(diaryStripHoverSync(pending, 'B', false, false), { pending: 'B', active: null });
    assert.deepEqual(diaryStripHoverSync(activeA, 'B', false, false), { pending: 'B', active: null });
    // Уход с чипа/полосы, вход на холст → idle (тот же объект).
    assert.equal(diaryStripHoverSync(activeA, null, false, false), idle);
    assert.equal(diaryStripHoverSync(pending, null, false, false), idle);
    assert.equal(diaryStripHoverSync(idle, null, false, false), idle);
    // Воспроизведение: всё выключено, в том числе при курсоре на чипе.
    assert.equal(diaryStripHoverSync(activeA, 'A', true, false), idle);
    assert.equal(diaryStripHoverSync(pending, 'A', true, false), idle);
    assert.equal(diaryStripHoverSync(idle, 'A', true, false), idle);
    // Ctrl на чипе: всплывашка и подсветка скрыты (идёт Ctrl-предпросмотр).
    assert.equal(diaryStripHoverSync(activeA, 'A', false, true), idle);
    assert.equal(diaryStripHoverSync(pending, 'A', false, true), idle);
    assert.equal(diaryStripHoverSync(idle, 'A', false, true), idle);
    // Отпущенный Ctrl возвращает обычное наведение — снова ожидание 0,5 с.
    assert.deepEqual(diaryStripHoverSync(idle, 'A', false, false), pendingA);
  });

  it('activate: срабатывает только для чипа в ожидании; чужая цель не активируется', () => {
    const pendingA: DiaryStripHoverState = { pending: 'A', active: null };
    assert.deepEqual(diaryStripHoverActivate(pendingA, 'A'), { pending: null, active: 'A' });
    assert.equal(diaryStripHoverActivate(pendingA, 'B'), pendingA);
    const activeA: DiaryStripHoverState = { pending: null, active: 'A' };
    assert.equal(diaryStripHoverActivate(activeA, 'A'), activeA);
    assert.equal(diaryStripHoverActivate(IDLE_DIARY_STRIP_HOVER, 'A'), IDLE_DIARY_STRIP_HOVER);
    // Цепочка: навёл → активировал → увёл → idle.
    const hovered = diaryStripHoverSync(IDLE_DIARY_STRIP_HOVER, 'A', false, false);
    const opened = diaryStripHoverActivate(hovered, 'A');
    assert.deepEqual(opened, { pending: null, active: 'A' });
    assert.equal(diaryStripHoverActivate(opened, 'A'), opened, 'повторное срабатывание — no-op');
    assert.equal(diaryStripHoverSync(opened, null, false, false), IDLE_DIARY_STRIP_HOVER);
  });
});

describe('волна 21: анимация влёта чипов при смене периода', () => {
  const base = {
    prevPeriodKey: 'week:2026-09-14',
    nextPeriodKey: 'week:2026-09-21',
    playing: true,
    periodHeldMs: 250,
    reducedMotion: false,
  };

  it('константы: влёт 200 мс, порог периода 250 мс', () => {
    assert.equal(DIARY_STRIP_ENTER_ANIMATION_MS, 200);
    assert.equal(DIARY_STRIP_ENTER_MIN_PERIOD_MS, 250);
  });

  it('таблица решения: только воспроизведение, смена непустых ключей, период ≥ 250 мс, без reduce-motion', () => {
    assert.equal(diaryStripEnterAnimation(base), true);
    assert.equal(diaryStripEnterAnimation({ ...base, periodHeldMs: 1000 }), true);
    assert.equal(diaryStripEnterAnimation({ ...base, periodHeldMs: 249 }), false, 'период < 250 мс — мгновенная замена');
    assert.equal(diaryStripEnterAnimation({ ...base, periodHeldMs: 0 }), false, 'первый период воспроизведения');
    assert.equal(diaryStripEnterAnimation({ ...base, periodHeldMs: Number.NaN }), false);
    assert.equal(diaryStripEnterAnimation({ ...base, playing: false }), false, 'на паузе — без анимации');
    assert.equal(diaryStripEnterAnimation({ ...base, reducedMotion: true }), false, 'prefers-reduced-motion');
    assert.equal(diaryStripEnterAnimation({ ...base, prevPeriodKey: null }), false, 'прежнего состава нет');
    assert.equal(diaryStripEnterAnimation({ ...base, nextPeriodKey: null }), false, 'полоса скрывается');
    assert.equal(diaryStripEnterAnimation({ ...base, nextPeriodKey: base.prevPeriodKey }), false, 'тот же период');
    assert.equal(
      diaryStripEnterAnimation({ ...base, prevPeriodKey: 'day:2026-09-14', nextPeriodKey: 'day:2026-09-15' }),
      true,
      'смена периода в пределах недели — влёт',
    );
  });
});

describe('волна 21: внешняя подсветка целей записи (чистые переходы)', () => {
  it('нормализация: null/пусто → null; дубликаты, пустые и нестроковые удаляются с сохранением порядка', () => {
    assert.equal(normalizeExternalHover(null), null);
    assert.equal(normalizeExternalHover(undefined), null);
    assert.equal(normalizeExternalHover([]), null);
    assert.deepEqual(normalizeExternalHover(['b', 'a', 'b']), ['b', 'a']);
    assert.deepEqual(normalizeExternalHover(['a', '', 'c', 42 as unknown as string]), ['a', 'c']);
    assert.deepEqual(normalizeExternalHover(['', '']), null);
  });

  it('равенство списков: те же элементы в том же порядке; null ≠ список', () => {
    assert.equal(sameExternalHover(null, null), true);
    assert.equal(sameExternalHover(null, ['a']), false);
    assert.equal(sameExternalHover(['a'], null), false);
    const a = ['a', 'b'];
    assert.equal(sameExternalHover(a, a), true);
    assert.equal(sameExternalHover(['a', 'b'], ['a', 'b']), true);
    assert.equal(sameExternalHover(['a', 'b'], ['b', 'a']), false);
    assert.equal(sameExternalHover(['a'], ['a', 'b']), false);
  });

  it('переходы: установка → повтор no-op → замена → сброс null/[] → повторная установка', () => {
    let state: ExternalHoverTargets = null;
    state = externalHoverNext(state, ['t1', 't2', 't1']);
    assert.deepEqual(state, ['t1', 't2']);
    const same = state;
    state = externalHoverNext(state, ['t1', 't2']);
    assert.equal(state, same, 'тот же состав — тот же объект (без перерисовки)');
    state = externalHoverNext(state, ['t3']);
    assert.deepEqual(state, ['t3']);
    state = externalHoverNext(state, null);
    assert.equal(state, null, 'сброс playback/setData/clear');
    state = externalHoverNext(state, []);
    assert.equal(state, null, 'пустой список — тоже сброс');
    assert.equal(externalHoverNext(null, null), null);
    state = externalHoverNext(state, ['t1']);
    assert.deepEqual(state, ['t1'], 'после сброса устанавливается снова');
  });
});
