/**
 * Юнит-тесты укладки, физики и геометрии облачков таймлапса
 * (`lib/timelapse/layout.ts`, волна 4 ТП aa432b2b, задача ff013396; требования
 * 2996b7d6, fd469055, 851c65e6, 11338ebf, 7a6e7cdd, ADR 7167fbe6; ревизия
 * 24.12.2026 — движок force-graph, облачка-силуэты в canvas на любом масштабе;
 * ревизия 3, 24.12.2026 — пилюля панели закреплённых, усиление драга, порог
 * облачков для сетей заказчика; зум-дистанции пружин отменены заказчиком).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLOUD_BASE_WIDTH,
  CLOUD_BUDGET,
  CLOUD_CHARGE_DISTANCE_MAX,
  CLOUD_CHARGE_STRENGTH,
  CLOUD_COMPACT_BOUNDARY_STRENGTH,
  CLOUD_COMPACT_COLLIDE_GAP,
  CLOUD_COMPACT_HARD_LIMIT_RATIO,
  CLOUD_COMPACT_MAX_VELOCITY,
  CLOUD_COMPACT_MIN_VISIBLE,
  CLOUD_COMPACT_SPREAD,
  CLOUD_CHIP_FONT,
  CLOUD_CHIP_GAP,
  CLOUD_CHIP_HEIGHT,
  CLOUD_CHIP_ICON,
  CLOUD_CHIP_PAD_LEFT,
  CLOUD_CHIP_PAD_RIGHT,
  CLOUD_CHIP_PAD_Y,
  CLOUD_DEGREE_STEP_LINKS,
  CLOUD_DEGREE_STEP_WIDTH,
  CLOUD_FONT_PX,
  CLOUD_FULL_MIN_PX,
  CLOUD_GAP_PX,
  CLOUD_HEIGHT_RATIO,
  CLOUD_HIT_PAD_PX,
  CLOUD_ICON_PX,
  CLOUD_INITIAL_SPACING,
  CLOUD_ISOLATED_CENTROID_STRENGTH,
  CLOUD_ISOLATED_COLLIDE_GAP,
  CLOUD_LINE_HEIGHT_RATIO,
  CLOUD_LINK_DISTANCE,
  CLOUD_LINK_DISTANCE_SCALE,
  CLOUD_MAX_WIDTH,
  CLOUD_MINI_MAX_PX,
  CLOUD_MIN_HEIGHT,
  CLOUD_PAD_LEFT_PX,
  CLOUD_PAD_RIGHT_PX,
  CLOUD_PAD_Y_PX,
  CLOUD_SPAWN_JITTER,
  DRAG_LINK_STRENGTH_SCALE,
  DRAG_VELOCITY_DECAY,
  cloudChargeStrength,
  cloudCompactCollideRadius,
  cloudCompactHardRadius,
  cloudCompactRadius,
  cloudCornerRadius,
  cloudDetailFactor,
  cloudDragLinkStrength,
  cloudFillMetrics,
  cloudHitSize,
  cloudInitialPosition,
  cloudIsolatedCollideRadius,
  cloudLinkDistance,
  cloudSize,
  cloudSpawnPosition,
  cloudSpringStrength,
  createCompactForce,
  createIsolatedForce,
  FIT_ZOOM_MAX,
  isIsolatedDegree,
  type IsolatedForceNode,
  HIGHLIGHT_SIZE_SCALE,
  LINK_STRENGTH_MIN,
  linkStrengthFor,
  pointRadius,
  POINT_RADIUS_BASE,
  POINT_RADIUS_MAX,
  recencyFactor,
  STALE_DAYS_SCALE,
  TIMELAPSE_ALPHA_MIN,
  TIMELAPSE_COOLDOWN_MS,
  TIMELAPSE_MAX_ZOOM,
  TIMELAPSE_MIN_ZOOM,
  TIMELAPSE_VELOCITY_DECAY,
} from '../src/renderer/lib/timelapse/layout.js';
import { DAY_MS } from '../src/renderer/lib/timelapse/time-strip.js';

describe('cloudSize (вес = размер, 851c65e6; ревизия 6: градация ступенями)', () => {
  it('Москва (10 связей) заметно больше Аптеки (3 связи): пропорция высот ≥ 1.8×', () => {
    assert.equal(CLOUD_BASE_WIDTH, 40);
    assert.equal(CLOUD_DEGREE_STEP_LINKS, 5);
    assert.equal(CLOUD_DEGREE_STEP_WIDTH, 20);
    assert.equal(CLOUD_MAX_WIDTH, 220);
    assert.equal(CLOUD_HEIGHT_RATIO, 0.5);
    const moscow = cloudSize(10, false);
    const apteka = cloudSize(3, false);
    assert.deepEqual(moscow, { width: 80, height: 40 });
    assert.deepEqual(apteka, { width: 40, height: 22 });
    assert.ok(moscow.height / apteka.height >= 1.8, 'высота Москвы ≥ 1.8× высоты Аптеки');
    assert.ok(moscow.width / apteka.width >= 1.8, 'ширина Москвы ≥ 1.8× ширины Аптеки');
    const zero = cloudSize(0, false);
    assert.equal(zero.width, CLOUD_BASE_WIDTH);
    assert.equal(zero.height, CLOUD_MIN_HEIGHT, 'минимум высоты — 22 (не меньше чипа)');
    assert.equal(CLOUD_MIN_HEIGHT, CLOUD_CHIP_HEIGHT);
    assert.equal(CLOUD_CHIP_HEIGHT, CLOUD_CHIP_ICON + 2 + 2);
    // Ступени: 0–4 → 40×22, 5–9 → 60×30, 10–14 → 80×40, 15–19 → 100×50, 20–24 → 120×60.
    assert.deepEqual(cloudSize(4, false), { width: 40, height: 22 });
    assert.deepEqual(cloudSize(5, false), { width: 60, height: 30 });
    assert.deepEqual(cloudSize(9, false), { width: 60, height: 30 });
    assert.deepEqual(cloudSize(14, false), { width: 80, height: 40 });
    assert.deepEqual(cloudSize(15, false), { width: 100, height: 50 });
    assert.deepEqual(cloudSize(20, false), { width: 120, height: 60 });
    const few = cloudSize(1, false);
    const many = cloudSize(16, false);
    assert.ok(many.width > few.width);
    assert.ok(many.height > few.height, 'высота растёт с весом');
    assert.ok(many.height < many.width, 'силуэт облачка вытянут по горизонтали');
    // Фиксированные экранные метрики детального наполнения — как у чипа панели
    // закреплённых: кегль 12, иконка 18, паддинги 8/2/1, зазор 4 (ревизия 4).
    assert.equal(CLOUD_FONT_PX, CLOUD_CHIP_FONT);
    assert.equal(CLOUD_FONT_PX, 12);
    assert.equal(CLOUD_ICON_PX, CLOUD_CHIP_ICON);
    assert.equal(CLOUD_ICON_PX, 18);
    assert.equal(CLOUD_PAD_LEFT_PX, CLOUD_CHIP_PAD_LEFT);
    assert.equal(CLOUD_PAD_RIGHT_PX, CLOUD_CHIP_PAD_RIGHT);
    assert.equal(CLOUD_PAD_Y_PX, CLOUD_CHIP_PAD_Y);
    assert.equal(CLOUD_GAP_PX, CLOUD_CHIP_GAP);
    assert.ok(CLOUD_CHIP_PAD_LEFT > CLOUD_CHIP_PAD_RIGHT);
  });

  it('потолок ширины 220 (высота 110) и подсветка +25 %', () => {
    assert.equal(cloudSize(10000, false).width, CLOUD_MAX_WIDTH);
    assert.equal(cloudSize(10000, false).height, 110);
    assert.equal(cloudSize(45, false).width, CLOUD_MAX_WIDTH, 'кап достигается на 45 связях');
    assert.equal(cloudSize(45, false).height, 110);
    assert.equal(cloudSize(10000, true).width, Math.round(CLOUD_MAX_WIDTH * HIGHLIGHT_SIZE_SCALE));
    const plain = cloudSize(9, false);
    const bright = cloudSize(9, true);
    assert.ok(Math.abs(bright.width / plain.width - 1.25) < 0.02, 'подсвеченная — больше на четверть');
    assert.equal(bright.height, Math.round(plain.height * HIGHLIGHT_SIZE_SCALE));
    assert.equal(HIGHLIGHT_SIZE_SCALE, 1.25);
  });

  it('нечисло и отрицание числа связей трактуются как ноль', () => {
    assert.deepEqual(cloudSize(Number.NaN, false), cloudSize(0, false));
    assert.deepEqual(cloudSize(-3, false), cloudSize(0, false));
    assert.equal(cloudSize(Number.POSITIVE_INFINITY, false).width, CLOUD_BASE_WIDTH);
  });
});

describe('cloudCornerRadius (пилюля панели закреплённых, ревизия 3)', () => {
  it('радиус скругления — половина высоты (border-radius: 999px чипа)', () => {
    assert.equal(cloudCornerRadius(CLOUD_MIN_HEIGHT), CLOUD_MIN_HEIGHT / 2);
    assert.equal(cloudCornerRadius(26), 13);
    assert.equal(cloudCornerRadius(20), 10);
    assert.equal(cloudCornerRadius(0), 0);
    assert.equal(cloudCornerRadius(-5), 0);
    assert.equal(cloudCornerRadius(Number.NaN), 0);
  });
});

describe('cloudHitSize (хит-область драга и клика, 4140422b)', () => {
  it('не меньше видимого облачка: силуэт плюс запас CSS px с каждой стороны', () => {
    const zoom = 1;
    const hit = cloudHitSize(100, 22, zoom);
    assert.equal(hit.width, 100 + CLOUD_HIT_PAD_PX * 2);
    assert.equal(hit.height, 22 + CLOUD_HIT_PAD_PX * 2);
    assert.ok(CLOUD_HIT_PAD_PX >= 4, 'запас не меньше прежних 4 px');
    // При увеличении запас в графовых единицах сжимается — экранный остаётся тем же.
    const zoomed = cloudHitSize(100, 22, 2);
    assert.equal(zoomed.width, 100 + CLOUD_HIT_PAD_PX);
    assert.equal((zoomed.height - 22) * 2, hit.height - 22);
    // Хит-область покрывает и подсвеченное (+25 %) облачко в мини и детальном профилях.
    assert.ok(cloudHitSize(56, 22, 1).width > 56);
    assert.ok(cloudHitSize(56, 22, 1).height > 22);
    // Нечисло/неположительный зум трактуется как 1.
    assert.deepEqual(cloudHitSize(100, 22, Number.NaN), hit);
    assert.deepEqual(cloudHitSize(100, 22, 0), hit);
  });
});

describe('cloudDetailFactor (мини ↔ обычное облачко, 7a6e7cdd)', () => {
  it('мини-облачко до 48 CSS px, обычное от 112 CSS px, между — плавный smoothstep', () => {
    assert.equal(CLOUD_MINI_MAX_PX, 48);
    assert.equal(CLOUD_FULL_MIN_PX, 112);
    assert.equal(cloudDetailFactor(0), 0);
    assert.equal(cloudDetailFactor(CLOUD_MINI_MAX_PX), 0);
    assert.equal(cloudDetailFactor(CLOUD_FULL_MIN_PX), 1);
    assert.equal(cloudDetailFactor(200), 1);
    const mid = (CLOUD_MINI_MAX_PX + CLOUD_FULL_MIN_PX) / 2;
    assert.ok(Math.abs(cloudDetailFactor(mid) - 0.5) < 1e-9);
    // Монотонность: чем крупнее на экране, тем больше деталей.
    let prev = 0;
    for (let w = 0; w <= 160; w += 4) {
      const f = cloudDetailFactor(w);
      assert.ok(f >= prev - 1e-12);
      assert.ok(f >= 0 && f <= 1);
      prev = f;
    }
    assert.equal(cloudDetailFactor(Number.NaN), 0);
  });
});

describe('cloudFillMetrics (фиксированный кегль и перенос текста, ревизия 4)', () => {
  it('при двух зумах fontPx и iconSize одинаковы — 12 и 18 экранных px', () => {
    // Одно и то же облачко (высота 22 графовых) на зуме 2 и зуме 4.
    const zoom2 = cloudFillMetrics(56 * 2, 22 * 2);
    const zoom4 = cloudFillMetrics(56 * 4, 22 * 4);
    assert.equal(zoom2.fontPx, 12);
    assert.equal(zoom4.fontPx, 12);
    assert.equal(zoom2.fontPx, zoom4.fontPx, 'кегль не масштабируется зумом');
    assert.equal(zoom2.iconSize, 18);
    assert.equal(zoom4.iconSize, 18);
    assert.equal(zoom2.iconSize, zoom4.iconSize, 'иконка не масштабируется зумом');
    assert.equal(zoom2.fontPx, CLOUD_FONT_PX);
    assert.equal(zoom2.iconSize, CLOUD_ICON_PX);
  });

  it('текст переносится по ширине и высоте: при большом зуме строк и ширины больше', () => {
    const zoom2 = cloudFillMetrics(112, 44);
    const zoom4 = cloudFillMetrics(224, 88);
    assert.equal(zoom2.lineHeight, Math.round(CLOUD_FONT_PX * CLOUD_LINE_HEIGHT_RATIO));
    assert.equal(zoom2.maxLines, 2, '44 px: (44 − 2)/15 = 2 строки');
    assert.equal(zoom4.maxLines, 5, '88 px: (88 − 2)/15 = 5 строк');
    assert.ok(zoom4.maxLines > zoom2.maxLines);
    assert.equal(zoom2.maxTextWidth, 112 - 8 - 18 - 4 - 2);
    assert.ok(zoom4.maxTextWidth > zoom2.maxTextWidth);
    assert.equal(zoom2.textLeft, -112 / 2 + 8 + 18 + 4);
    assert.equal(zoom4.textLeft, -224 / 2 + 8 + 18 + 4);
    // Минимум одна строка даже при высоте меньше строки; нечисло — нули.
    assert.equal(cloudFillMetrics(60, 10).maxLines, 1);
    assert.equal(cloudFillMetrics(Number.NaN, Number.NaN).maxTextWidth, 0);
    assert.equal(cloudFillMetrics(0, 0).maxLines, 1);
  });
});

describe('pointRadius (технический режим points)', () => {
  it('радиус растёт с числом связей, подсветка +25 %, потолок 9', () => {
    assert.equal(pointRadius(0, false), POINT_RADIUS_BASE);
    assert.ok(pointRadius(4, false) > pointRadius(0, false));
    assert.equal(pointRadius(10000, false), POINT_RADIUS_MAX);
    assert.equal(POINT_RADIUS_MAX, 9);
    const plain = pointRadius(4, false);
    const bright = pointRadius(4, true);
    assert.ok(Math.abs(bright / plain - 1.25) < 1e-9);
    assert.ok(pointRadius(Number.NaN, false) >= 1);
    assert.ok(pointRadius(-1, false) >= 1);
  });
});

describe('cloudInitialPosition / cloudSpawnPosition', () => {
  it('спираль Фибоначчи: детерминированная, без слипания, радиус растёт как sqrt(i)', () => {
    const a = cloudInitialPosition(0);
    const b = cloudInitialPosition(1);
    const c = cloudInitialPosition(4);
    assert.deepEqual(cloudInitialPosition(0), a);
    assert.notDeepEqual(a, b);
    assert.ok(Math.abs(Math.hypot(a[0], a[1]) - CLOUD_INITIAL_SPACING) < 1e-6);
    assert.ok(
      Math.abs(Math.hypot(b[0], b[1]) - CLOUD_INITIAL_SPACING * Math.sqrt(2)) < 1e-6,
    );
    const far = cloudInitialPosition(100);
    assert.ok(Math.hypot(far[0], far[1]) > Math.hypot(c[0], c[1]), 'дальше от центра');
    assert.ok(Math.hypot(far[0] - a[0], far[1] - a[1]) > 1, 'мысли не слипаются в одну точку');
    // Компактный шаг большой сети (ревизия 8): тот же детерминированный спиральный
    // порядок, но радиус меньше — масштаб вписывания остаётся ≈0,16.
    const compact = cloudInitialPosition(4, CLOUD_COMPACT_SPREAD);
    assert.ok(Math.abs(Math.hypot(compact[0], compact[1]) - CLOUD_COMPACT_SPREAD * Math.sqrt(5)) < 1e-6);
    assert.ok(Math.hypot(compact[0], compact[1]) < Math.hypot(c[0], c[1]));
    assert.deepEqual(cloudInitialPosition(4, Number.NaN), c, 'нечисловой шаг — штатная спираль');
    assert.deepEqual(cloudInitialPosition(4, 0), c);
  });

  it('спавн новой мысли: центр с детерминированным джиттером в пределах CLOUD_SPAWN_JITTER', () => {
    const a = cloudSpawnPosition(0);
    assert.deepEqual(cloudSpawnPosition(0), a);
    for (let i = 0; i < 50; i += 1) {
      const [x, y] = cloudSpawnPosition(i);
      assert.ok(Math.hypot(x, y) <= CLOUD_SPAWN_JITTER + 1e-9);
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
    }
    assert.notDeepEqual(cloudSpawnPosition(0), cloudSpawnPosition(1));
  });
});

describe('recency / link strength', () => {
  it('recencyFactor равен 1 для свежей мысли и e^-1 через STALE_DAYS_SCALE дней', () => {
    const position = 100 * DAY_MS;
    assert.equal(recencyFactor(position, position), 1);
    assert.ok(Math.abs(recencyFactor(position - STALE_DAYS_SCALE * DAY_MS, position) - Math.exp(-1)) < 1e-9);
    assert.ok(
      recencyFactor(position - 300 * DAY_MS, position) <
        recencyFactor(position - 30 * DAY_MS, position),
    );
  });

  it('сила пружины падает с давностью концов и не ниже минимума', () => {
    const position = 1000 * DAY_MS;
    assert.equal(linkStrengthFor(position, position, position), 1);
    const fresh = linkStrengthFor(position, position, position);
    const stale = linkStrengthFor(position - 90 * DAY_MS, position, position);
    assert.ok(stale < fresh);
    assert.ok(stale >= LINK_STRENGTH_MIN);
    const veryOld = linkStrengthFor(0, 0, position);
    assert.ok(veryOld >= LINK_STRENGTH_MIN);
    assert.ok(veryOld < 0.26);
    assert.equal(LINK_STRENGTH_MIN, 0.25);
  });

  it('пружина ослабевает числом связей лёгкого конца: лёгкие следуют быстрее тяжёлых', () => {
    const position = 1000 * DAY_MS;
    const light = cloudSpringStrength(position, position, position, 1, 1);
    const medium = cloudSpringStrength(position, position, position, 4, 4);
    const heavy = cloudSpringStrength(position, position, position, 16, 16);
    assert.equal(light, 1);
    assert.ok(light > medium && medium > heavy);
    // Лёгкий конец определяет подвижность связи.
    assert.equal(cloudSpringStrength(position, position, position, 1, 100), light);
    assert.equal(cloudSpringStrength(position, position, position, 100, 1), light);
    // Давность продолжает ослаблять пружину.
    const staleLight = cloudSpringStrength(position - 90 * DAY_MS, position, position, 1, 1);
    assert.ok(staleLight < light && staleLight >= LINK_STRENGTH_MIN);
    assert.ok(cloudSpringStrength(position, position, position, 0, 0) === light);
  });
});

describe('cloudLinkDistance / cloudChargeStrength', () => {
  it('равновесное расстояние — база плюс доля суммы ширин облачков', () => {
    assert.equal(cloudLinkDistance(0, 0), CLOUD_LINK_DISTANCE);
    assert.equal(cloudLinkDistance(56, 56), CLOUD_LINK_DISTANCE + 112 * CLOUD_LINK_DISTANCE_SCALE);
    assert.ok(cloudLinkDistance(160, 160) > cloudLinkDistance(56, 56));
    assert.equal(cloudLinkDistance(Number.NaN, -1), CLOUD_LINK_DISTANCE);
  });

  it('расстояние пружины фиксированное — зум физику не трогает (отменено заказчиком 24.12.2026)', () => {
    const base = cloudLinkDistance(56, 56);
    assert.equal(base, CLOUD_LINK_DISTANCE + 112 * CLOUD_LINK_DISTANCE_SCALE);
    assert.equal(cloudLinkDistance(56, 56), base);
    // Лишний аргумент (например, масштаб) не меняет расстояние.
    assert.equal(
      (cloudLinkDistance as (a: number, b: number, extra?: number) => number)(56, 56, 0.5),
      base,
    );
  });

  it('буст драга (ревизия 5): пружины ×2 (диапазон 1.5–2), velocityDecay 0.15, заряд не усиливается', () => {
    assert.ok(DRAG_LINK_STRENGTH_SCALE >= 1.5 && DRAG_LINK_STRENGTH_SCALE <= 2);
    assert.equal(DRAG_LINK_STRENGTH_SCALE, 2);
    assert.equal(DRAG_VELOCITY_DECAY, 0.15);
    assert.ok(
      DRAG_VELOCITY_DECAY < TIMELAPSE_VELOCITY_DECAY,
      'на драге затухание меньше штатного',
    );
    const position = 1000 * DAY_MS;
    const spring = cloudSpringStrength(position, position, position, 1, 1);
    assert.equal(cloudDragLinkStrength(spring), spring * DRAG_LINK_STRENGTH_SCALE);
    assert.equal(cloudDragLinkStrength(0), 0);
    assert.equal(cloudDragLinkStrength(Number.NaN), 0);
  });

  it('равновесная дистанция связи не меньше суммы полуширин — облачка не накладываются', () => {
    // Максимальные облачки (кап 220): 120 + 0.25·440 = 230 ≥ 220 = 110 + 110.
    const max = cloudSize(10000, false);
    assert.equal(cloudLinkDistance(max.width, max.width), 230);
    assert.ok(cloudLinkDistance(max.width, max.width) >= max.width, '≥ суммы полуширин max+max');
    for (const d1 of [0, 3, 10, 16, 100]) {
      for (const d2 of [0, 3, 10, 16, 100]) {
        const a = cloudSize(d1, false);
        const b = cloudSize(d2, false);
        const distance = cloudLinkDistance(a.width, b.width);
        assert.ok(
          distance >= (a.width + b.width) / 2,
          `дистанция ${distance} ≥ полуширин ${(a.width + b.width) / 2} (${d1}↔${d2})`,
        );
      }
    }
  });

  it('отталкивание растёт с размером облачка; тяжелее — сильнее; невидимая мысль не участвует', () => {
    const moscow = cloudSize(10, false);
    const apteka = cloudSize(3, false);
    assert.ok(
      Math.abs(cloudChargeStrength(moscow.width)) > Math.abs(cloudChargeStrength(apteka.width)),
      'тяжёлое облачко отталкивает сильнее лёгкого',
    );
    assert.equal(cloudChargeStrength(56, false), 0);
    assert.ok(cloudChargeStrength(56) < 0, 'отрицательная сила — отталкивание');
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH), CLOUD_CHARGE_STRENGTH);
    assert.ok(cloudChargeStrength(160) < cloudChargeStrength(56));
    assert.ok(Math.abs(cloudChargeStrength(CLOUD_BASE_WIDTH)) <= Math.abs(CLOUD_CHARGE_STRENGTH) * 1.1);
    assert.ok(cloudChargeStrength(CLOUD_BASE_WIDTH * 100) < 0);
    assert.equal(cloudChargeStrength(Number.NaN), CLOUD_CHARGE_STRENGTH);
  });

  it('ревизия 7: одиночка (degree 0) — не источник заряда (0); связанная мысль — прежний заряд', () => {
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH, true, 0), 0);
    assert.equal(cloudChargeStrength(CLOUD_MAX_WIDTH, true, 0), 0);
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH, false, 1), 0);
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH, true, 1), CLOUD_CHARGE_STRENGTH);
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH, true, 10), cloudChargeStrength(CLOUD_BASE_WIDTH));
    assert.equal(isIsolatedDegree(0), true);
    assert.equal(isIsolatedDegree(-1), true);
    assert.equal(isIsolatedDegree(Number.NaN), true);
    assert.equal(isIsolatedDegree(1), false);
    assert.equal(isIsolatedDegree(10), false);
  });
});

describe('изолированные мысли: слабый центроид и collide одиночек (ревизия 7, вариант A)', () => {
  interface TestNode extends IsolatedForceNode {
    id: string;
  }

  function makeNode(
    id: string,
    x: number,
    y: number,
    degree: number,
    options: { width?: number; height?: number; visible?: boolean } = {},
  ): TestNode {
    return {
      id,
      degree,
      visible: options.visible ?? true,
      cloudWidth: options.width ?? CLOUD_BASE_WIDTH,
      cloudHeight: options.height ?? CLOUD_MIN_HEIGHT,
      x,
      y,
      vx: 0,
      vy: 0,
    };
  }

  function applyForce(nodes: TestNode[], alpha = 0): void {
    const force = createIsolatedForce<TestNode>();
    force.initialize(nodes);
    force(alpha);
  }

  it('радиус collide: половина диагонали силуэта + зазор; две одиночки не ближе 2 ширин облачка', () => {
    assert.equal(CLOUD_ISOLATED_COLLIDE_GAP, CLOUD_BASE_WIDTH / 2);
    const base = cloudIsolatedCollideRadius(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT);
    assert.ok(
      Math.abs(base - (Math.hypot(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT) / 2 + CLOUD_ISOLATED_COLLIDE_GAP)) < 1e-9,
    );
    assert.ok(base * 2 >= CLOUD_BASE_WIDTH * 2, 'минимальная дистанция двух одиночек ≥ 2 ширин (≈ 85.6)');
    assert.ok(base * 2 >= 80);
    const large = cloudIsolatedCollideRadius(CLOUD_MAX_WIDTH, CLOUD_MAX_WIDTH / 2);
    assert.ok(large > base);
    assert.equal(cloudIsolatedCollideRadius(Number.NaN, -1), base, 'нечисловой размер — базовое облачко');
    assert.ok(
      CLOUD_ISOLATED_CENTROID_STRENGTH > 0 && CLOUD_ISOLATED_CENTROID_STRENGTH < 0.1,
      'притяжение слабое',
    );
  });

  it('без одиночек сила ничего не меняет — физика связного графа прежняя', () => {
    const a = makeNode('a', 0, 0, 1);
    const b = makeNode('b', 10, 0, 2);
    const nodes = [a, b];
    applyForce(nodes, 1);
    assert.equal(a.vx, 0);
    assert.equal(a.vy, 0);
    assert.equal(b.vx, 0);
    assert.equal(b.vy, 0);
  });

  it('одиночка притягивается к центроиду связанных мыслей; связанные не смещаются', () => {
    const a = makeNode('a', 100, 0, 1);
    const b = makeNode('b', 300, 0, 1);
    const hidden = makeNode('hidden', -1000, 0, 1, { visible: false });
    const iso = makeNode('iso', 0, 0, 0);
    const alpha = 0.5;
    applyForce([a, b, hidden, iso], alpha);
    const expectedVx = (200 - 0) * CLOUD_ISOLATED_CENTROID_STRENGTH * alpha;
    assert.ok(Math.abs((iso.vx ?? 0) - expectedVx) < 1e-9, `vx=${String(iso.vx)} ожидалось ${expectedVx}`);
    assert.equal(iso.vy, 0);
    for (const node of [a, b, hidden]) {
      assert.equal(node.vx, 0);
      assert.equal(node.vy, 0);
    }
    // При alpha=0 гравитации нет, скорость не растёт (collide далеко — тоже 0).
    const isoFar = makeNode('iso-far', 500, 0, 0);
    applyForce([a, b, isoFar], 0);
    assert.equal(isoFar.vx, 0);
    assert.equal(isoFar.vy, 0);
  });

  it('без связанных мыслей одиночки стягиваются к своему центроиду (компактный кластер)', () => {
    const left = makeNode('l', -100, 0, 0);
    const mid = makeNode('m', 0, 0, 0);
    const right = makeNode('r', 100, 0, 0);
    applyForce([left, mid, right], 1);
    assert.ok((left.vx ?? 0) > 0, 'левая тянется к центру');
    assert.ok((right.vx ?? 0) < 0, 'правая тянется к центру');
    assert.equal(mid.vx, 0);
    assert.equal(mid.vy, 0);
    assert.ok(Math.abs((left.vx ?? 0) + (right.vx ?? 0)) < 1e-9, 'притяжение симметрично');
  });

  it('collide: одиночка отталкивается от связанной мысли, связанная остаётся неподвижной', () => {
    const connected = makeNode('c', 0, 0, 1);
    const iso = makeNode('i', 20, 0, 0);
    applyForce([connected, iso], 0);
    const limit = cloudIsolatedCollideRadius(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT) * 2;
    assert.ok((iso.vx ?? 0) > 0, 'одиночка выталкивается от связанной в +x');
    assert.ok(Math.abs((iso.vx ?? 0) - (limit - 20)) < 1e-9, `vx=${String(iso.vx)}`);
    assert.equal(connected.vx, 0);
    assert.equal(connected.vy, 0);
    // На расстоянии не меньше суммы радиусов collide не трогает.
    const far = makeNode('far', limit, 0, 0);
    applyForce([connected, far], 0);
    assert.equal(far.vx, 0);
  });

  it('collide пары одиночек делит смещение пополам; сближение разводит в разные стороны', () => {
    const a = makeNode('a', 0, 0, 0);
    const b = makeNode('b', 20, 0, 0);
    applyForce([a, b], 0);
    const overlap = cloudIsolatedCollideRadius(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT) * 2 - 20;
    assert.ok((a.vx ?? 0) < 0 && (b.vx ?? 0) > 0, 'одиночки разводятся в противоположные стороны');
    assert.ok(Math.abs((a.vx ?? 0) + overlap / 2) < 1e-9);
    assert.ok(Math.abs((b.vx ?? 0) - overlap / 2) < 1e-9);
    assert.equal(a.vy, 0);
    assert.equal(b.vy, 0);
  });

  it('collide: совпавшие центры разводятся детерминированно, без NaN', () => {
    const a = makeNode('a', 0, 0, 0);
    const b = makeNode('b', 0, 0, 0);
    applyForce([a, b], 0);
    for (const value of [a.vx, a.vy, b.vx, b.vy]) {
      assert.ok(typeof value === 'number' && Number.isFinite(value), `значение ${String(value)} конечно`);
    }
    assert.ok(Math.hypot(a.vx ?? 0, a.vy ?? 0) > 0);
    assert.ok(Math.abs((a.vx ?? 0) + (b.vx ?? 0)) < 1e-9, 'импульсы противоположны');
    assert.ok(Math.abs((a.vy ?? 0) + (b.vy ?? 0)) < 1e-9);
  });

  it('невидимые мысли не участвуют в силе и не смещаются', () => {
    const hidden = makeNode('hidden', 0, 0, 0, { visible: false });
    const hiddenConnected = makeNode('hidden-c', 10, 0, 10, { visible: false });
    const iso = makeNode('iso', 0, 0, 0);
    applyForce([hidden, hiddenConnected, iso], 1);
    assert.equal(hidden.vx, 0);
    assert.equal(hidden.vy, 0);
    assert.equal(iso.vx, 0);
    assert.equal(iso.vy, 0);
    assert.equal(hiddenConnected.vx, 0);
  });

  it('initialize заменяет набор узлов (повторная инициализация d3-force)', () => {
    const old = makeNode('old', 0, 0, 0);
    const connected = makeNode('c', 100, 0, 1);
    const force = createIsolatedForce<TestNode>();
    force.initialize([old, connected]);
    force(1);
    assert.ok((old.vx ?? 0) > 0);
    const fresh = makeNode('fresh', 0, 0, 0);
    const freshConnected = makeNode('fc', 200, 0, 1);
    force.initialize([fresh, freshConnected]);
    const oldVx = old.vx ?? 0;
    force(1);
    assert.equal(old.vx, oldVx, 'старый узел больше не в наборе');
    assert.ok((fresh.vx ?? 0) > 0);
  });
});

describe('компактная укладка большой сети: граница и collide связанных (ревизия 8)', () => {
  interface TestNode extends IsolatedForceNode {
    id: string;
  }

  function makeNode(
    id: string,
    x: number,
    y: number,
    degree: number,
    visible = true,
  ): TestNode {
    return {
      id,
      degree,
      visible,
      cloudWidth: CLOUD_BASE_WIDTH,
      cloudHeight: CLOUD_MIN_HEIGHT,
      x,
      y,
      vx: 0,
      vy: 0,
    };
  }

  function createForce(nodes: TestNode[], alpha: number): void {
    const force = createCompactForce<TestNode>();
    force.initialize(nodes);
    force(alpha);
  }

  /** 200 связанных наполнителей, симметричных относительно (0,0), вдали от него. */
  function symmetricFillers(): TestNode[] {
    const fillers: TestNode[] = [];
    for (let i = 0; i < 100; i += 1) {
      const px = 5000 + i * 500;
      const py = 3000 + i * 200;
      fillers.push(makeNode(`f+${i}`, px, py, 1));
      fillers.push(makeNode(`f-${i}`, -px, -py, 1));
    }
    return fillers;
  }

  it('радиус границы и collide: масштаб большой сети ≈0,16 для ~1000 мыслей', () => {
    assert.equal(CLOUD_COMPACT_MIN_VISIBLE, 200);
    assert.equal(CLOUD_COMPACT_SPREAD, 41);
    assert.equal(CLOUD_COMPACT_BOUNDARY_STRENGTH, 0.5);
    assert.equal(CLOUD_COMPACT_COLLIDE_GAP, 4);
    const radius = cloudCompactRadius(964);
    assert.ok(Math.abs(radius - 41 * Math.sqrt(964)) < 1e-9);
    // Диаметр круга границы ≈ 2·1273 (+ запас облачков и равновесный выбег
    // заряда ~150 с каждой стороны) — это масштаб вписывания ≈0,16 в кадре 924×546.
    assert.ok(radius > 1200 && radius < 1350, `radius=${String(radius)}`);
    assert.equal(CLOUD_COMPACT_HARD_LIMIT_RATIO, 1.15);
    assert.ok(Math.abs(cloudCompactHardRadius(964) - radius * 1.15) < 1e-9);
    // Жёсткий предел: максимальный размах 2·1464 + 110 ≈ 3038 → высота кадра
    // 491.4 / 3038 ≈ 0.162 (в целевом коридоре 0.15–0.17).
    const maxZoom = (546 * 0.9) / (cloudCompactHardRadius(964) * 2 + 110);
    assert.ok(maxZoom > 0.15 && maxZoom < 0.17, `maxZoom=${String(maxZoom)}`);
    // Худший переходный кадр: узел на жёстком пределе с предельной скоростью
    // сдвигается интеграцией d3 (velocityDecay 0.4) ещё на 60 единиц.
    assert.equal(CLOUD_COMPACT_MAX_VELOCITY, 150);
    const worstZoom = (546 * 0.9) / ((cloudCompactHardRadius(964) + CLOUD_COMPACT_MAX_VELOCITY * 0.4) * 2 + 110);
    assert.ok(worstZoom > 0.15 && worstZoom < 0.17, `worstZoom=${String(worstZoom)}`);
    assert.equal(cloudCompactHardRadius(0), 0);
    assert.equal(cloudCompactRadius(0), 0);
    assert.equal(cloudCompactRadius(-5), 0);
    assert.equal(cloudCompactRadius(Number.NaN), 0);
    const base = cloudCompactCollideRadius(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT);
    assert.ok(
      Math.abs(base - (Math.hypot(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT) / 2 + CLOUD_COMPACT_COLLIDE_GAP)) < 1e-9,
    );
    assert.ok(cloudCompactCollideRadius(CLOUD_MAX_WIDTH, CLOUD_MAX_WIDTH / 2) > base);
    assert.equal(cloudCompactCollideRadius(Number.NaN, -1), base);
  });

  it('малая сеть (≤ порога) не меняет физику: ни границы, ни collide', () => {
    const nodes = [makeNode('a', 0, 0, 1), makeNode('b', 20, 0, 1), makeNode('far', 10_000, 0, 1)];
    createForce(nodes, 1);
    for (const node of nodes) {
      assert.equal(node.vx, 0);
      assert.equal(node.vy, 0);
    }
  });

  it('большая сеть: вышедшая за радиус мысль получает скорость к центроиду (в пределах жёсткого предела)', () => {
    const fillers = symmetricFillers(); // 200 видимых + far = 201 > порога
    const far = makeNode('far', 650, 0, 1);
    const nodes = [...fillers, far];
    const alpha = 0.5;
    createForce(nodes, alpha);
    // Центроид видимых — (650/201, 0), радиус = 41·sqrt(201), жёсткий предел выше.
    const cx = 650 / nodes.length;
    const dx = 650 - cx;
    const limit = cloudCompactRadius(nodes.length);
    assert.ok(dx > limit, 'мысль действительно за мягкой границей');
    assert.ok(dx < cloudCompactHardRadius(nodes.length), 'но внутри жёсткого предела');
    const push = ((dx - limit) * CLOUD_COMPACT_BOUNDARY_STRENGTH * alpha) / dx;
    assert.ok(Math.abs((far.vx ?? 0) - -dx * push) < 1e-6, `vx=${String(far.vx)}`);
    assert.equal(far.vy, 0);
    assert.equal(far.x, 650, 'в пределах жёсткого предела позиция не меняется');
    // Далёкий наполнитель за жёстким пределом возвращён на окружность и остановлен.
    const hard = cloudCompactHardRadius(nodes.length);
    const filler = fillers[0]!;
    assert.ok(Math.abs(Math.hypot((filler.x ?? 0) - cx, filler.y ?? 0) - hard) < 1e-6);
    assert.equal(filler.vx, 0);
    assert.equal(filler.vy, 0);
  });

  it('жёсткий предел останавливает выбег одиночки на перегреве и гасит скорость', () => {
    const isolate = makeNode('iso', 3000, 0, 0);
    isolate.vx = 50;
    isolate.vy = 0;
    const nodes = [...symmetricFillers(), isolate];
    createForce(nodes, 1);
    const cx = 3000 / nodes.length;
    const hard = cloudCompactHardRadius(nodes.length);
    assert.ok(Math.abs((isolate.x ?? 0) - (cx + hard)) < 1e-6, `x=${String(isolate.x)}`);
    assert.equal(isolate.y, 0);
    assert.equal(isolate.vx, 0, 'скорость на стенке погашена полностью');
    // Касательная скорость на стенке тоже гасится: иначе хорда интеграции d3
    // снова выбрасывает узел за окружность.
    const tangent = makeNode('tan', 3000, 0, 0);
    tangent.vy = 40;
    createForce([...symmetricFillers(), tangent], 1);
    assert.equal(tangent.vy, 0, `vy=${String(tangent.vy)}`);
  });

  it('предел скорости держит перегрев в коридоре масштаба ≈0,16', () => {
    const hot = makeNode('hot', 0, 0, 1);
    hot.vx = 4000;
    hot.vy = -3000;
    const nodes = [...symmetricFillers(), hot];
    createForce(nodes, 1);
    const speed = Math.hypot(hot.vx ?? 0, hot.vy ?? 0);
    assert.ok(Math.abs(speed - CLOUD_COMPACT_MAX_VELOCITY) < 1e-6, `speed=${String(speed)}`);
    assert.ok(Math.abs((hot.vx ?? 0) / (hot.vy ?? 0) + 4 / 3) < 1e-6, 'направление скорости сохранено');
    // Умеренная скорость не трогается.
    const calm = makeNode('calm', 100, 0, 1);
    calm.vx = 30;
    calm.vy = 40; // ровно CLOUD_COMPACT_MAX_VELOCITY
    createForce([...symmetricFillers(), calm], 1);
    assert.equal(calm.vx, 30);
    assert.equal(calm.vy, 40);
  });

  it('в сети из одних одиночек жёсткий предел и предел скорости тоже действуют', () => {
    const fillers: TestNode[] = [];
    for (let i = 0; i < 100; i += 1) {
      const px = 5000 + i * 500;
      const py = 3000 + i * 200;
      fillers.push(makeNode(`i+${i}`, px, py, 0));
      fillers.push(makeNode(`i-${i}`, -px, -py, 0));
    }
    const hot = makeNode('hot', 0, 0, 0);
    hot.vx = 4000;
    hot.vy = -3000;
    createForce([...fillers, hot], 1);
    const hard = cloudCompactHardRadius(fillers.length + 1);
    const filler = fillers[0]!;
    // Центроид симметричен (0,0): одиночка-наполнитель возвращена на окружность и остановлена.
    assert.ok(Math.abs(Math.hypot(filler.x ?? 0, filler.y ?? 0) - hard) < 1e-6);
    assert.equal(filler.vx, 0);
    assert.equal(filler.vy, 0);
    // Горячий узел в центре не участвует в collide (maxRadius=0), но скорость ограничена.
    assert.ok(Math.abs(Math.hypot(hot.vx ?? 0, hot.vy ?? 0) - CLOUD_COMPACT_MAX_VELOCITY) < 1e-6);
    assert.ok(Math.abs((hot.vx ?? 0) / (hot.vy ?? 0) + 4 / 3) < 1e-6);
  });

  it('collide связанных пар делит смещение поровну; одиночки не смещаются (вариант A)', () => {
    const nodes = [
      ...symmetricFillers(),
      makeNode('a', 0, 0, 1),
      makeNode('b', 20, 0, 1),
    ];
    createForce(nodes, 0);
    const a = nodes[nodes.length - 2]!;
    const b = nodes[nodes.length - 1]!;
    const limit = cloudCompactCollideRadius(CLOUD_BASE_WIDTH, CLOUD_MIN_HEIGHT) * 2;
    const half = (limit - 20) * 0.5;
    assert.ok((a.vx ?? 0) < 0 && (b.vx ?? 0) > 0, 'пара разводится в противоположные стороны');
    assert.ok(Math.abs((a.vx ?? 0) + half) < 1e-9, `a.vx=${String(a.vx)}`);
    assert.ok(Math.abs((b.vx ?? 0) - half) < 1e-9, `b.vx=${String(b.vx)}`);
    assert.equal(a.vy, 0);
    assert.equal(b.vy, 0);

    const isoA = makeNode('ia', 0, 0, 0);
    const isoB = makeNode('ib', 20, 0, 0);
    createForce([...symmetricFillers(), isoA, isoB], 0);
    assert.equal(isoA.vx, 0, 'одиночки не участвуют в collide компактной силы');
    assert.equal(isoB.vx, 0);
  });

  it('невидимые мысли не участвуют и не смещаются; совпавшие центры разводятся детерминированно', () => {
    const fillers = symmetricFillers();
    const hiddenFar = makeNode('hidden', 100_000, 0, 1, false);
    const a = makeNode('a', 0, 0, 1);
    const b = makeNode('b', 0, 0, 1);
    createForce([...fillers, hiddenFar, a, b], 0);
    assert.equal(hiddenFar.vx, 0);
    assert.equal(hiddenFar.vy, 0);
    for (const value of [a.vx, a.vy, b.vx, b.vy]) {
      assert.ok(typeof value === 'number' && Number.isFinite(value), `значение ${String(value)} конечно`);
    }
    assert.ok(Math.hypot(a.vx ?? 0, a.vy ?? 0) > 0);
    assert.ok(Math.abs((a.vx ?? 0) + (b.vx ?? 0)) < 1e-9, 'импульсы противоположны');
    assert.ok(Math.abs((a.vy ?? 0) + (b.vy ?? 0)) < 1e-9);
  });
});

describe('константы движка', () => {
  it('бюджет облачков покрывает сети заказчика (Тест 1 ~1000, ETN ~7100), техрежим — только 30k', () => {
    assert.ok(CLOUD_BUDGET > 0);
    assert.ok(CLOUD_BUDGET >= 3000, 'запас на сеть заказчика ~1000 мыслей');
    assert.ok(CLOUD_BUDGET > 7100, 'ETN ~7100 мыслей тоже рисуется облачками');
    assert.ok(CLOUD_BUDGET < 30000, 'реально огромные сети (30k) остаются в техрежиме точек');
  });

  it('пределы камеры и симуляции заданы и согласованы', () => {
    assert.ok(TIMELAPSE_MIN_ZOOM > 0 && TIMELAPSE_MIN_ZOOM < TIMELAPSE_MAX_ZOOM);
    assert.ok(TIMELAPSE_MAX_ZOOM >= FIT_ZOOM_MAX);
    assert.ok(TIMELAPSE_COOLDOWN_MS > 0);
    assert.ok(TIMELAPSE_ALPHA_MIN > 0 && TIMELAPSE_ALPHA_MIN < 1);
    assert.equal(TIMELAPSE_ALPHA_MIN, 0.01, 'штатный порог остывания d3 alphaMin (ревизия 2)');
    assert.ok(CLOUD_CHARGE_DISTANCE_MAX > 0);
  });
});
