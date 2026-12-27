/**
 * Юнит-таблица чистой раскладки полосы дневниковых записей таймлапса
 * (0.18.1, волна 21, ошибка d6c99732, требование b7227b2b — ревизия
 * 27.12.2026): `lib/timelapse/diary-strip-layout.ts`.
 *
 * Ветки:
 *   * константы (обвязка 36, просторный кап 550, плотный кап 220, зазор 4);
 *   * пустой список; n = 1..5 — 2 ряда row-major (первые ⌈n/2⌉ / остальные);
 *   * естественная ширина (ceil, нечисловая → обвязка), короткие имена без
 *     капа, просторный кап min(550, W) и min(550, W) при W < 550;
 *   * плотный режим: суммарная ширина рядов в просторном капе > W → кап 220
 *     для длинных имён, короткие — естественные, пересчёт с нуля; без
 *     гистерезиса (повторный вызов с прежним W снова даёт плотный режим);
 *   * переполнение и предел панорамы (contentWidth > W / == W / W ≤ 0);
 *   * прижатие панорамы (отрицательная/NaN/за пределом/дробная);
 *   * дельта колеса: горизонтальная ведущая ось, вертикальная, deltaMode
 *     line/page/pixel, нулевая/нечисловая; панорама колеса от дельты;
 *   * окно рендера [pan − W, pan + 2W] с буфером и без, прижатие к [0,
 *     contentWidth]; порции: набор отрендеренных индексов меняется при
 *     приближении к краю, кусочки у краёв входят.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  clampDiaryStripPan,
  DIARY_CHIP_CHROME_PX,
  DIARY_CHIP_DENSE_MAX_WIDTH_PX,
  DIARY_CHIP_GAP_PX,
  DIARY_CHIP_ROOMY_MAX_WIDTH_PX,
  DIARY_STRIP_ROWS,
  DIARY_WHEEL_LINE_PX,
  diaryStripMaxPan,
  diaryStripOverflow,
  diaryStripRenderRange,
  diaryStripWheelDeltaPx,
  diaryStripWheelPan,
  layoutDiaryStrip,
  renderedDiaryIndexes,
} from '../src/renderer/lib/timelapse/diary-strip-layout.js';

describe('волна 21: раскладка полосы дневниковых записей', () => {
  it('константы ревизии 27.12.2026: обвязка 36, просторный кап 550, плотный 220, зазор 4', () => {
    assert.equal(DIARY_CHIP_CHROME_PX, 36);
    assert.equal(DIARY_CHIP_ROOMY_MAX_WIDTH_PX, 550);
    assert.equal(DIARY_CHIP_DENSE_MAX_WIDTH_PX, 220);
    assert.equal(DIARY_CHIP_GAP_PX, 4);
    assert.equal(DIARY_STRIP_ROWS, 2);
    assert.equal(DIARY_WHEEL_LINE_PX, 16);
  });

  it('пустой список: пустые ряды, ширина 0, не плотный', () => {
    const layout = layoutDiaryStrip([], 800);
    assert.deepEqual(layout.rows, [[], []]);
    assert.deepEqual(layout.widths, []);
    assert.deepEqual(layout.xs, []);
    assert.deepEqual(layout.rowWidths, [0, 0]);
    assert.equal(layout.contentWidth, 0);
    assert.equal(layout.dense, false);
    assert.equal(layout.viewportWidth, 800);
    assert.equal(layout.roomyCapPx, 550);
    assert.equal(diaryStripOverflow(layout), false);
    assert.equal(diaryStripMaxPan(layout), 0);
  });

  it('рядов всегда 2, укладка row-major: ряд 1 — первые ⌈n/2⌉, ряд 2 — остальные', () => {
    const split = (n: number): [readonly number[], readonly number[]] => {
      const layout = layoutDiaryStrip(Array.from({ length: n }, () => 80), 1000);
      assert.equal(layout.rows.length, 2);
      return [layout.rows[0], layout.rows[1]];
    };
    assert.deepEqual(split(1), [[0], []]);
    assert.deepEqual(split(2), [[0], [1]]);
    assert.deepEqual(split(3), [[0, 1], [2]]);
    assert.deepEqual(split(4), [[0, 1], [2, 3]]);
    assert.deepEqual(split(5), [[0, 1, 2], [3, 4]]);
    assert.deepEqual(split(6), [[0, 1, 2], [3, 4, 5]]);
    // Узкий холст не меняет укладку: всегда ровно 2 ряда, без переноса в 3-й.
    const narrow = layoutDiaryStrip(Array.from({ length: 24 }, () => 120), 300);
    assert.equal(narrow.rows[0].length, 12);
    assert.equal(narrow.rows[1].length, 12);
  });

  it('естественная ширина: ceil, нечисловая — обвязка, короткие имена без капа', () => {
    const layout = layoutDiaryStrip([100.2, 50, Number.NaN, 0], 1000);
    assert.deepEqual(layout.widths, [101, 50, DIARY_CHIP_CHROME_PX, 1]);
    assert.equal(layout.dense, false);
    // n=4: ряд 1 — [0,1], ряд 2 — [2,3].
    assert.equal(layout.rowWidths[0], 101 + 4 + 50);
    assert.equal(layout.rowWidths[1], 36 + 4 + 1);
    assert.deepEqual(layout.xs, [0, 105, 0, 40]);
    assert.equal(layout.contentWidth, 155);
  });

  it('просторный кап — min(550, W): длинное имя ограничено 550 (W ≥ 550) и W (W < 550)', () => {
    const roomy = layoutDiaryStrip([900, 300], 1000);
    assert.equal(roomy.roomyCapPx, 550);
    assert.deepEqual(roomy.widths, [550, 300]);
    assert.equal(roomy.dense, false, 'n=2: ряд 1 550 + ряд 2 300 = 850 ≤ 1000');
    assert.equal(roomy.contentWidth, 550);

    const narrow = layoutDiaryStrip([900], 400);
    assert.equal(narrow.roomyCapPx, 400);
    assert.deepEqual(narrow.widths, [400], 'кап min(550, 400) = 400');
    assert.equal(narrow.dense, false, 'один чип 400 ≤ W 400');
    assert.equal(narrow.contentWidth, 400);

    const medium = layoutDiaryStrip([300, 120], 1000);
    assert.deepEqual(medium.widths, [300, 120], 'короткие имена — естественные');
  });

  it('плотный режим: суммарная ширина рядов в просторном капе > W → кап 220 длинным, короткие естественные, пересчёт с нуля', () => {
    // Просторный кап 550: [550, 300 | 300, 300] → ряды 854 и 604, сумма 1458 > 1000.
    const layout = layoutDiaryStrip([600, 300, 300, 300], 1000);
    assert.equal(layout.dense, true);
    assert.equal(layout.roomyCapPx, 550);
    assert.deepEqual(layout.widths, [220, 220, 220, 220], 'длинные имена (>220) сжаты до 220');
    assert.equal(layout.rowWidths[0], 220 + 4 + 220);
    assert.equal(layout.rowWidths[1], 220 + 4 + 220);
    assert.equal(layout.contentWidth, 444);
    assert.deepEqual(layout.xs, [0, 224, 0, 224]);

    // Короткие имена (≤ 220) в плотном режиме сохраняют естественную ширину.
    const mixed = layoutDiaryStrip([600, 180, 200, 190], 1000);
    // Просторный кап 550: [550, 180 | 200, 190] → 734 и 394, сумма 1128 > 1000.
    assert.equal(mixed.dense, true);
    assert.deepEqual(mixed.widths, [220, 180, 200, 190]);
  });

  it('плотный режим не включается, когда суммарная ширина рядов ≤ W', () => {
    const layout = layoutDiaryStrip([600, 300], 1000);
    assert.equal(layout.dense, false);
    assert.deepEqual(layout.widths, [550, 300]);
    const exact = layoutDiaryStrip([550, 300], 554);
    // W=554: кап 550 → 550 и 300; ряды 550 и 300, сумма 850 > 554 → плотный.
    assert.equal(exact.dense, true);
    assert.deepEqual(exact.widths, [220, 220]);
    // Ровно равенство: n=1, W=550, natural 550 → 550 == W → не плотный.
    const equal = layoutDiaryStrip([550], 550);
    assert.equal(equal.dense, false);
    assert.deepEqual(equal.widths, [550]);
    // Сумма рядов ровно W — ещё не плотный.
    const sumEqual = layoutDiaryStrip([300, 296], 600); // 300 + 296 = 596 ≤ 600
    assert.equal(sumEqual.dense, false);
    assert.deepEqual(sumEqual.widths, [300, 296]);
  });

  it('плотный режим без длинных имён: флаг включён, ширины ≤ 220 не режутся', () => {
    const natural = Array.from({ length: 8 }, () => 200);
    const layout = layoutDiaryStrip(natural, 1200);
    // 2 ряда по 4 чипа: (200*4) + 3*4 = 812 каждый; сумма 1624 > 1200.
    assert.equal(layout.dense, true);
    assert.deepEqual(layout.widths, natural);
    assert.equal(layout.contentWidth, 812);
    // Длинные имена (400) в том же переполнении сжимаются до 220.
    const long = layoutDiaryStrip(Array.from({ length: 8 }, () => 400), 1200);
    assert.equal(long.dense, true);
    assert.deepEqual(long.widths, Array.from({ length: 8 }, () => 220));
    assert.equal(long.rowWidths[0], 220 * 4 + 4 * 3);
  });

  it('без гистерезиса: повторный вызов с прежним W снова даёт плотный режим, с большим — просторный', () => {
    const natural = [600, 300, 300, 300];
    const first = layoutDiaryStrip(natural, 1000);
    assert.equal(first.dense, true);
    const wide = layoutDiaryStrip(natural, 1600);
    assert.equal(wide.dense, false, 'сумма 1458 ≤ 1600 — просторный');
    assert.deepEqual(wide.widths, [550, 300, 300, 300], 'пересчёт с нуля: длинное имя снова 550');
    const back = layoutDiaryStrip(natural, 1000);
    assert.equal(back.dense, true);
    assert.deepEqual(back, first, 'чистая функция — то же состояние');
  });

  it('ширина окна ≤ 0: кап 550, плотный выключен, переполнения и панорамы нет', () => {
    const layout = layoutDiaryStrip([600, 300, 300, 300], 0);
    assert.equal(layout.viewportWidth, 0);
    assert.equal(layout.roomyCapPx, 550);
    assert.equal(layout.dense, false);
    assert.deepEqual(layout.widths, [550, 300, 300, 300]);
    assert.equal(diaryStripOverflow(layout), false);
    assert.equal(diaryStripMaxPan(layout), 0);
    assert.deepEqual(diaryStripRenderRange(layout, 0), { start: 0, end: 0 });
    const negative = layoutDiaryStrip([600], -20);
    assert.equal(negative.dense, false);
    assert.deepEqual(negative.widths, [550]);
  });

  it('переполнение и предел панорамы: contentWidth > W, == W', () => {
    const layout = layoutDiaryStrip([400], 300); // кап min(550,300)=300 → 300 == W → не плотный
    assert.equal(layout.dense, false);
    assert.equal(diaryStripOverflow(layout), false);
    assert.equal(diaryStripMaxPan(layout), 0);

    // W=200: natural 300 → cap 200, один чип 200 == W.
    const fit = layoutDiaryStrip([300], 200);
    assert.equal(fit.contentWidth, 200);
    assert.equal(diaryStripOverflow(fit), false);
    assert.equal(diaryStripMaxPan(fit), 0);

    // Переполнение: 3 чипа 100 в двух рядах (2+1), W=150 → dense?
    // Просторный кап 150: ширины [100,100,100]; ряды 204 и 100; сумма 304 > 150 → плотный.
    // Плотные ширины [100,100,100] (≤220), contentWidth 204 > 150 → панорама 54.
    const over = layoutDiaryStrip([100, 100, 100], 150);
    assert.equal(over.dense, true);
    assert.equal(over.contentWidth, 204);
    assert.equal(diaryStripOverflow(over), true);
    assert.equal(diaryStripMaxPan(over), 54);
  });

  it('прижатие панорамы: отрицательная/NaN → 0, за пределом → maxPan, дробная сохраняется', () => {
    assert.equal(clampDiaryStripPan(-5, 100), 0);
    assert.equal(clampDiaryStripPan(Number.NaN, 100), 0);
    assert.equal(clampDiaryStripPan(0, 100), 0);
    assert.equal(clampDiaryStripPan(50, 100), 50);
    assert.equal(clampDiaryStripPan(150, 100), 100);
    assert.equal(clampDiaryStripPan(12.5, 100), 12.5);
    assert.equal(clampDiaryStripPan(50, -1), 0);
    assert.equal(clampDiaryStripPan(50, Number.NaN), 0);
  });

  it('колесо: горизонтальная ведущая ось / вертикальная / deltaMode line и page / ноль и нечисловое', () => {
    assert.equal(diaryStripWheelDeltaPx(0, 100, 0, 800), 100, 'вертикальная дельта вниз → вправо');
    assert.equal(diaryStripWheelDeltaPx(0, -40, 0, 800), -40);
    assert.equal(diaryStripWheelDeltaPx(80, 30, 0, 800), 80, 'горизонтальная ведущая');
    assert.equal(diaryStripWheelDeltaPx(-10, 20, 0, 800), 20, 'вертикальная ведущая');
    assert.equal(diaryStripWheelDeltaPx(30, 30, 0, 800), 30, 'равные — вертикальная');
    assert.equal(diaryStripWheelDeltaPx(0, 3, 1, 800), 3 * DIARY_WHEEL_LINE_PX, 'deltaMode=line');
    assert.equal(diaryStripWheelDeltaPx(0, 1, 2, 500), 500, 'deltaMode=page — экран');
    assert.equal(diaryStripWheelDeltaPx(0, 0, 0, 800), 0);
    assert.equal(diaryStripWheelDeltaPx(Number.NaN, Number.NaN, 0, 800), 0);
  });

  it('панорама колеса накапливает дельту и прижимается к [0, maxPan]', () => {
    let pan = 0;
    pan = diaryStripWheelPan(pan, 300, 100);
    assert.equal(pan, 100);
    pan = diaryStripWheelPan(pan, 300, 100);
    assert.equal(pan, 200);
    pan = diaryStripWheelPan(pan, 300, 500);
    assert.equal(pan, 300);
    pan = diaryStripWheelPan(pan, 300, -1000);
    assert.equal(pan, 0);
    pan = diaryStripWheelPan(pan, 300, -10);
    assert.equal(pan, 0);
    assert.equal(diaryStripWheelPan(10, 300, Number.NaN), 10);
    assert.equal(diaryStripWheelPan(Number.NaN, 300, 25), 25);
    assert.equal(diaryStripWheelPan(10, 0, 50), 0, 'без переполнения pan = 0');
  });

  it('окно рендера: видимое + ~1 экран буфера с обеих сторон, прижато к [0, contentWidth]', () => {
    // W=100, 8 чипов по 100 → плотный (сумма 824 > 100), ряды 4×100+12=412.
    const layout = layoutDiaryStrip(Array.from({ length: 8 }, () => 100), 100);
    assert.equal(layout.contentWidth, 412);
    assert.equal(layout.viewportWidth, 100);
    assert.deepEqual(diaryStripRenderRange(layout, 0), { start: 0, end: 200 });
    assert.deepEqual(diaryStripRenderRange(layout, 0, 0), { start: 0, end: 100 });
    assert.deepEqual(diaryStripRenderRange(layout, 100), { start: 0, end: 300 });
    assert.deepEqual(diaryStripRenderRange(layout, 150), { start: 50, end: 350 });
    assert.deepEqual(diaryStripRenderRange(layout, 312), { start: 212, end: 412 });
    // pan за пределом прижимается, как у панорамы.
    assert.deepEqual(diaryStripRenderRange(layout, 9999), { start: 212, end: 412 });
    assert.deepEqual(diaryStripRenderRange(layout, -50), { start: 0, end: 200 });
    // Отрицательный буфер трактуется как 0.
    assert.deepEqual(diaryStripRenderRange(layout, 100, -2), { start: 100, end: 200 });
  });

  it('порции: набор отрендеренных чипов растёт при подходе к краю и включает кусочки у краёв', () => {
    // W=100, 8 чипов по 100: xs [0,104,208,312] в каждом из двух рядов.
    const layout = layoutDiaryStrip(Array.from({ length: 8 }, () => 100), 100);
    const renderedAt = (pan: number): number[] =>
      renderedDiaryIndexes(layout, diaryStripRenderRange(layout, pan));

    // pan=0: окно [0, 200) — чипы x=0 (до 100) и x=104 (до 204, x < 200) в каждом ряду.
    assert.deepEqual(renderedAt(0), [0, 1, 4, 5]);
    // pan=100: окно [0, 300) — плюс третий чип ряда (x=208).
    assert.deepEqual(renderedAt(100), [0, 1, 2, 4, 5, 6]);
    // pan=150: окно [50, 350) — первый чип левого края уже не входит (right 100 > 50 — входит!),
    // x=312 ещё вне (312 < 350 — входит!): все чипы обоих рядов + буфер.
    assert.deepEqual(renderedAt(150), [0, 1, 2, 3, 4, 5, 6, 7]);
    // pan=312 (конец): окно [212, 412) — чипы x=208 и x=312; кусочки у левого края входят.
    assert.deepEqual(renderedAt(312), [2, 3, 6, 7]);
  });

  it('кусочки у краёв: чип, пересекающий границу окна, рендерится (строгое пересечение)', () => {
    const layout = layoutDiaryStrip(Array.from({ length: 8 }, () => 100), 100);
    // Окно [0, 104): чип x=104 не пересекает (x < end не выполнено), x=0 — пересекает.
    assert.deepEqual(renderedDiaryIndexes(layout, { start: 0, end: 104 }), [0, 4]);
    // Окно [100, 200): чип x=0 (right 100 > 100 — нет, касание), x=104 (right 204 > 100, x<200) — да.
    assert.deepEqual(renderedDiaryIndexes(layout, { start: 100, end: 200 }), [1, 5]);
    // Пустое окно — пусто.
    assert.deepEqual(renderedDiaryIndexes(layout, { start: 100, end: 100 }), []);
    assert.deepEqual(renderedDiaryIndexes(layout, { start: 0, end: 0 }), []);
  });
});
