/**
 * Чистая раскладка вкладки «Упоминания» (ошибка e47ed4f3, ревизия 0.17.3
 * спецификации df62421a): три сворачиваемые группы делят высоту вкладки
 * пропорционально весам, разделитель существует только между соседними
 * развёрнутыми группами, минимум тела — 50 px с перераспределением остатка,
 * при нехватке места — пропорциональное сжатие, перетаскивание пары меняет
 * только её веса с постоянной суммой.
 *
 * Тесты держат ветки чистой функции: все комбинации видимости разделителей,
 * равные доли по умолчанию, пропорции, среднее для группы без веса, одну
 * развёрнутую и все свёрнутые, вычет заголовков (включая свёрнутые) и видимых
 * разделителей, минимум с перераспределением и повторным проходом, сжатие при
 * нехватке места и старт перетаскивания от фактических высот.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  LINKS_MIN_BODY_PX,
  applyPairDrag,
  distributeGroupHeights,
  pairDragLimits,
  resolveGroupWeights,
  splitterVisibility,
  startDragWeights,
  type LinksGroupSpec,
} from '../src/renderer/editor/links-layout.js';

function approx(actual: number, expected: number, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `${message ?? 'значение'} ${actual} ≠ ${expected}`,
  );
}

function group(
  id: string,
  expanded: boolean,
  weight: number | null = null,
  overheadPx = 0,
): LinksGroupSpec {
  return { id, expanded, weight, overheadPx };
}

describe('links-layout: доли развёрнутых групп', () => {
  it('весов нет — равные доли независимо от числа записей', () => {
    const result = distributeGroupHeights({
      containerPx: 500,
      groups: [
        group('a', true, null, 30),
        group('b', true, null, 30),
        group('c', true, null, 30),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    assert.deepEqual(result.weights, [1, 1, 1]);
    assert.deepEqual(result.splitters, [true, true]);
    // 500 − 3×30 заголовков − 2×10 разделителей = 390 → по 130.
    assert.deepEqual(result.bodies, [130, 130, 130]);
  });

  it('настроенные веса задают пропорции высот', () => {
    const result = distributeGroupHeights({
      containerPx: 600,
      groups: [group('a', true, 100), group('b', true, 200), group('c', true, 300)],
      splitterPx: 0,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    approx(result.bodies[0]!, 100);
    approx(result.bodies[1]!, 200);
    approx(result.bodies[2]!, 300);
  });

  it('изменение размера окна сохраняет пропорции весов, а не пиксели', () => {
    const weights: [number, number, number] = [100, 200, 300];
    const small = distributeGroupHeights({
      containerPx: 300,
      groups: [group('a', true, weights[0]), group('b', true, weights[1]), group('c', true, weights[2])],
      splitterPx: 0,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    const large = distributeGroupHeights({
      containerPx: 600,
      groups: [group('a', true, weights[0]), group('b', true, weights[1]), group('c', true, weights[2])],
      splitterPx: 0,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    approx(small.bodies[0]!, 50);
    approx(small.bodies[1]!, 100);
    approx(small.bodies[2]!, 150);
    approx(large.bodies[0]!, 100);
    approx(large.bodies[1]!, 200);
    approx(large.bodies[2]!, 300);
  });

  it('одна развёрнутая группа занимает всё место вкладки', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [
        group('a', false, 100, 30),
        group('b', true, 100, 25),
        group('c', false, 100, 20),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    // Заголовки всех трёх групп (включая свёрнутые) вычитаются; разделителей нет.
    assert.deepEqual(result.bodies, [null, 225, null]);
    assert.deepEqual(result.splitters, [false, false]);
  });

  it('все группы свёрнуты — тел и разделителей нет', () => {
    const result = distributeGroupHeights({
      containerPx: 500,
      groups: [
        group('a', false, 100, 30),
        group('b', false, 200, 30),
        group('c', false, 300, 30),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    assert.deepEqual(result.bodies, [null, null, null]);
    assert.deepEqual(result.splitters, [false, false]);
  });

  it('свёрнутые группы не участвуют в делении, их заголовки вычитаются', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [
        group('a', true, 100, 30),
        group('b', false, 999, 40),
        group('c', true, 100, 30),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    // 300 − (30 + 40 + 30) = 200, разделителей между a и c нет → по 100.
    assert.deepEqual(result.bodies, [100, null, 100]);
    assert.deepEqual(result.splitters, [false, false]);
  });

  it('видимые разделители вычитаются из доступной высоты, скрытые — нет', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [
        group('a', true, 100, 20),
        group('b', true, 100, 20),
        group('c', false, 100, 20),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    // 300 − 60 заголовков − 10 (видим только a|b) = 230 → по 115.
    assert.deepEqual(result.splitters, [true, false]);
    assert.deepEqual(result.bodies, [115, 115, null]);
  });

  it('отрицательная доступная высота сжимается до нуля', () => {
    const result = distributeGroupHeights({
      containerPx: 40,
      groups: [
        group('a', true, 100, 30),
        group('b', true, 100, 30),
        group('c', true, 100, 30),
      ],
      splitterPx: 10,
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    assert.deepEqual(result.bodies, [0, 0, 0]);
  });
});

describe('links-layout: видимость разделителей', () => {
  it('полоса только между двумя соседними развёрнутыми группами (все 8 комбинаций)', () => {
    const cases: Array<{ expanded: [boolean, boolean, boolean]; expected: [boolean, boolean] }> = [
      { expanded: [false, false, false], expected: [false, false] },
      { expanded: [true, false, false], expected: [false, false] },
      { expanded: [false, true, false], expected: [false, false] },
      { expanded: [false, false, true], expected: [false, false] },
      { expanded: [true, true, false], expected: [true, false] },
      { expanded: [false, true, true], expected: [false, true] },
      { expanded: [true, false, true], expected: [false, false] },
      { expanded: [true, true, true], expected: [true, true] },
    ];
    for (const entry of cases) {
      assert.deepEqual(
        splitterVisibility(entry.expanded),
        entry.expected,
        `развёрнутость ${JSON.stringify(entry.expanded)}`,
      );
    }
  });
});

describe('links-layout: веса и их отсутствие', () => {
  it('группы без веса получают среднее настроенных весов', () => {
    assert.deepEqual(resolveGroupWeights([null, 300, null]), [300, 300, 300]);
    assert.deepEqual(resolveGroupWeights([100, null, 300]), [100, 200, 300]);
    assert.deepEqual(resolveGroupWeights([null, null, 700]), [700, 700, 700]);
  });

  it('нечисловые и неположительные веса считаются отсутствующими', () => {
    assert.deepEqual(
      resolveGroupWeights([0, -10, Number.NaN, Number.POSITIVE_INFINITY, null, 120]),
      [120, 120, 120, 120, 120, 120],
    );
  });

  it('настроек нет вовсе — все веса равны единице', () => {
    assert.deepEqual(resolveGroupWeights([null, null, null]), [1, 1, 1]);
  });
});

describe('links-layout: минимум тела 50 px', () => {
  it('группа ниже минимума получает 50 px, остаток перераспределяется по весам', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [group('a', true, 10), group('b', true, 100), group('c', true, 100)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    approx(result.bodies[0]!, 50);
    approx(result.bodies[1]!, 125);
    approx(result.bodies[2]!, 125);
    approx(result.bodies.reduce<number>((sum, value) => sum + (value ?? 0), 0), 300);
  });

  it('перераспределение повторяется, пока все оставшиеся не достигнут минимума', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [group('a', true, 10), group('b', true, 40), group('c', true, 100)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    approx(result.bodies[0]!, 50);
    approx(result.bodies[1]!, 250 * (40 / 140));
    approx(result.bodies[2]!, 250 * (100 / 140));
    assert.ok(result.bodies[1]! >= 50 && result.bodies[2]! >= 50);
  });

  it('несколько групп ниже минимума фиксируются на 50 px', () => {
    const result = distributeGroupHeights({
      containerPx: 300,
      groups: [group('a', true, 10), group('b', true, 10), group('c', true, 100)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    assert.deepEqual(result.bodies, [50, 50, 200]);
  });

  it('места меньше, чем групп × минимум — пропорциональное сжатие по весам', () => {
    const result = distributeGroupHeights({
      containerPx: 100,
      groups: [group('a', true, 100), group('b', true, 100), group('c', true, 200)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    assert.deepEqual(result.bodies, [25, 25, 50]);
    const sum = result.bodies.reduce<number>((acc, value) => acc + (value ?? 0), 0);
    approx(sum, 100);
  });

  it('сжатие при нехватке места не применяется к одной развёрнутой группе', () => {
    const result = distributeGroupHeights({
      containerPx: 100,
      groups: [group('a', true, 100), group('b', false, 100), group('c', false, 100)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    assert.deepEqual(result.bodies, [100, null, null]);
  });
});

describe('links-layout: старт перетаскивания', () => {
  it('веса развёрнутых групп — их фактические высоты, свёрнутая без веса получает среднее', () => {
    const weights = startDragWeights(
      [null, 300, null],
      [true, true, false],
      [120, 180, null],
    );
    assert.deepEqual(weights, [120, 180, 150]);
  });

  it('вес свёрнутой группы перетаскивание не трогает', () => {
    const weights = startDragWeights(
      [100, 200, 400],
      [true, true, false],
      [50, 150, null],
    );
    assert.deepEqual(weights, [50, 150, 400]);
  });

  it('без настроенных весов валидные фактические высоты задают шкалу', () => {
    const weights = startDragWeights([null, null, null], [false, true, false], [null, 200, null]);
    assert.deepEqual(weights, [200, 200, 200]);
  });

  it('нечисловые/неположительные сохранённые и фактические высоты игнорируются', () => {
    const weights = startDragWeights(
      [0, -5, Number.NaN],
      [true, true, true],
      [100, 0, 200],
    );
    assert.deepEqual(weights, [100, 150, 200]);
  });
});

describe('links-layout: перетаскивание пары', () => {
  it('границы пары: минимум 50 px, максимум — сумма пары минус минимум', () => {
    assert.deepEqual(pairDragLimits(200, 50), { min: 50, max: 150 });
    assert.deepEqual(pairDragLimits(100, 50), { min: 50, max: 50 });
    assert.deepEqual(pairDragLimits(80, 50), { min: 0, max: 80 });
    assert.deepEqual(pairDragLimits(0, 50), { min: 0, max: 0 });
  });

  it('перетаскивание меняет только веса пары, их сумма постоянна', () => {
    const before = [100, 100, 100];
    const down = applyPairDrag(before, 0, 140, 50);
    assert.deepEqual(down, [140, 60, 100]);
    assert.equal(down[0]! + down[1]!, before[0]! + before[1]!);
    assert.equal(down[2], 100);
    const up = applyPairDrag(before, 0, 70, 50);
    assert.deepEqual(up, [70, 130, 100]);
    assert.equal(up[0]! + up[1]!, before[0]! + before[1]!);
  });

  it('значение прижимается к границам пары', () => {
    assert.deepEqual(applyPairDrag([100, 100, 100], 0, -50, 50), [50, 150, 100]);
    assert.deepEqual(applyPairDrag([100, 100, 100], 0, 999, 50), [150, 50, 100]);
    assert.deepEqual(applyPairDrag([30, 50, 20], 0, 100, 50), [80, 0, 20]);
    assert.deepEqual(applyPairDrag([30, 50, 20], 0, -10, 50), [0, 80, 20]);
  });

  it('вторая полоса (между второй и третьей группами) тоже 1:1 и не трогает первую', () => {
    const next = applyPairDrag([100, 100, 100], 1, 75, 50);
    assert.deepEqual(next, [100, 75, 125]);
    assert.equal(next[1]! + next[2]!, 200);
  });

  it('после старта от фактических высот драг следует за курсором 1:1', () => {
    // Все три развёрнуты, доступно 300 px, веса равны фактическим высотам.
    const initial = distributeGroupHeights({
      containerPx: 300,
      groups: [group('a', true, null), group('b', true, null), group('c', true, null)],
      splitterPx: 0,
      minBodyPx: 50,
    });
    assert.deepEqual(initial.bodies, [100, 100, 100]);
    const start = startDragWeights(
      [null, null, null],
      [true, true, true],
      initial.bodies as [number, number, number],
    );
    assert.deepEqual(start, [100, 100, 100]);
    for (const upper of [60, 75, 100, 120, 150, 130, 90]) {
      const dragged = applyPairDrag(start, 0, upper, 50);
      const layout = distributeGroupHeights({
        containerPx: 300,
        groups: [
          group('a', true, dragged[0]!),
          group('b', true, dragged[1]!),
          group('c', true, dragged[2]!),
        ],
        splitterPx: 0,
        minBodyPx: 50,
      });
      approx(layout.bodies[0]!, upper, 'верхняя группа следует за курсором');
      // Сумма пары 200, третья группа не меняет высоту.
      approx(layout.bodies[1]!, 200 - upper, 'нижняя группа пары');
      approx(layout.bodies[2]!, 100, 'третья группа неподвижна');
    }
  });

  it('драг при свёрнутой третьей группе меняет только видимую пару', () => {
    const start = startDragWeights(
      [100, 100, 100],
      [true, true, false],
      [150, 150, null],
    );
    assert.deepEqual(start, [150, 150, 100]);
    const dragged = applyPairDrag(start, 0, 180, 50);
    assert.deepEqual(dragged, [180, 120, 100]);
    const layout = distributeGroupHeights({
      containerPx: 300,
      groups: [
        group('a', true, dragged[0]!),
        group('b', true, dragged[1]!),
        group('c', false, dragged[2]!),
      ],
      splitterPx: 0,
      minBodyPx: 50,
    });
    approx(layout.bodies[0]!, 180);
    approx(layout.bodies[1]!, 120);
    assert.equal(layout.bodies[2], null);
  });
});
