/**
 * Юнит-тесты укладки, физики и геометрии облачков таймлапса
 * (`lib/timelapse/layout.ts`, волна 4 ТП aa432b2b, задача ff013396; требования
 * 2996b7d6, fd469055, 851c65e6, 11338ebf, 7a6e7cdd, ADR 7167fbe6; ревизия
 * 24.12.2026 — движок force-graph, облачка-силуэты в canvas на любом масштабе).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLOUD_ASPECT,
  CLOUD_BASE_WIDTH,
  CLOUD_BUDGET,
  CLOUD_CHARGE_DISTANCE_MAX,
  CLOUD_CHARGE_STRENGTH,
  CLOUD_DEGREE_SCALE,
  CLOUD_FULL_MIN_PX,
  CLOUD_INITIAL_SPACING,
  CLOUD_LINK_DISTANCE,
  CLOUD_LINK_DISTANCE_SCALE,
  CLOUD_MAX_WIDTH,
  CLOUD_MINI_MAX_PX,
  CLOUD_MIN_HEIGHT,
  CLOUD_RADIUS_RATIO,
  CLOUD_SPAWN_JITTER,
  cloudChargeStrength,
  cloudCornerRadius,
  cloudDetailFactor,
  cloudInitialPosition,
  cloudLinkDistance,
  cloudSize,
  cloudSpawnPosition,
  cloudSpringStrength,
  FIT_ZOOM_MAX,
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
} from '../src/renderer/lib/timelapse/layout.js';
import { DAY_MS } from '../src/renderer/lib/timelapse/time-strip.js';

describe('cloudSize (вес = размер, 851c65e6)', () => {
  it('ширина растёт с числом связей, высота — доля ширины; минимум — база 56', () => {
    const zero = cloudSize(0, false);
    assert.equal(zero.width, CLOUD_BASE_WIDTH);
    assert.equal(zero.height, CLOUD_MIN_HEIGHT);
    assert.equal(CLOUD_BASE_WIDTH, 56);
    // 1 связь: 56 + 10 = 66, высота round(66 * 0.44) = 29.
    const few = cloudSize(1, false);
    assert.equal(few.width, CLOUD_BASE_WIDTH + CLOUD_DEGREE_SCALE);
    assert.equal(few.height, Math.round(few.width * CLOUD_ASPECT));
    const many = cloudSize(16, false);
    assert.ok(many.width > few.width);
    assert.ok(many.height < many.width, 'силуэт облачка вытянут по горизонтали');
    assert.ok(CLOUD_ASPECT < 0.5);
  });

  it('потолок ширины 160 и подсветка +25 %', () => {
    assert.equal(cloudSize(10000, false).width, CLOUD_MAX_WIDTH);
    assert.equal(cloudSize(10000, true).width, Math.round(CLOUD_MAX_WIDTH * HIGHLIGHT_SIZE_SCALE));
    const plain = cloudSize(9, false);
    const bright = cloudSize(9, true);
    assert.ok(Math.abs(bright.width / plain.width - 1.25) < 0.02, 'подсвеченная — больше на четверть');
    assert.equal(HIGHLIGHT_SIZE_SCALE, 1.25);
  });

  it('нечисло и отрицание числа связей трактуются как ноль', () => {
    assert.deepEqual(cloudSize(Number.NaN, false), cloudSize(0, false));
    assert.deepEqual(cloudSize(-3, false), cloudSize(0, false));
    assert.equal(cloudSize(Number.POSITIVE_INFINITY, false).width, CLOUD_BASE_WIDTH);
  });
});

describe('cloudCornerRadius (силуэт облачка фабрики)', () => {
  it('радиус скругления — доля высоты, не больше половины высоты', () => {
    assert.equal(cloudCornerRadius(26), 26 * CLOUD_RADIUS_RATIO);
    assert.equal(cloudCornerRadius(20), 20 * CLOUD_RADIUS_RATIO);
    assert.ok(cloudCornerRadius(20) <= 10);
    assert.equal(cloudCornerRadius(0), 0);
    assert.equal(cloudCornerRadius(-5), 0);
    assert.equal(cloudCornerRadius(Number.NaN), 0);
    assert.ok(CLOUD_RADIUS_RATIO > 0 && CLOUD_RADIUS_RATIO < 0.5);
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

  it('отталкивание растёт с размером облачка; невидимая мысль не участвует', () => {
    assert.equal(cloudChargeStrength(56, false), 0);
    assert.ok(cloudChargeStrength(56) < 0, 'отрицательная сила — отталкивание');
    assert.equal(cloudChargeStrength(CLOUD_BASE_WIDTH), CLOUD_CHARGE_STRENGTH);
    assert.ok(cloudChargeStrength(160) < cloudChargeStrength(56));
    assert.ok(Math.abs(cloudChargeStrength(56)) <= Math.abs(CLOUD_CHARGE_STRENGTH) * 1.1);
    assert.ok(cloudChargeStrength(CLOUD_BASE_WIDTH * 100) < 0);
    assert.equal(cloudChargeStrength(Number.NaN), CLOUD_CHARGE_STRENGTH);
  });
});

describe('константы движка', () => {
  it('бюджет облачков покрывает сеть заказчика «сотни мыслей» и задан положительным', () => {
    assert.ok(CLOUD_BUDGET > 0);
    assert.ok(CLOUD_BUDGET >= 600);
  });

  it('пределы камеры и симуляции заданы и согласованы', () => {
    assert.ok(TIMELAPSE_MIN_ZOOM > 0 && TIMELAPSE_MIN_ZOOM < TIMELAPSE_MAX_ZOOM);
    assert.ok(TIMELAPSE_MAX_ZOOM >= FIT_ZOOM_MAX);
    assert.ok(TIMELAPSE_COOLDOWN_MS > 0);
    assert.ok(TIMELAPSE_ALPHA_MIN > 0 && TIMELAPSE_ALPHA_MIN < 1);
    assert.ok(CLOUD_CHARGE_DISTANCE_MAX > 0);
  });
});
