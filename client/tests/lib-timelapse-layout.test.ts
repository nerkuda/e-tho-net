/**
 * Юнит-тесты укладки и физики таймлапса (`lib/timelapse/layout.ts`, волна 4
 * ТП aa432b2b, задача ff013396; требования 2996b7d6, fd469055, 851c65e6,
 * 11338ebf, ADR 7167fbe6).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  centerPosition,
  CLOUD_DOM_BUDGET,
  ELLIPSE_ASPECT,
  ELLIPSE_BASE_WIDTH,
  ELLIPSE_MAX_WIDTH,
  ellipseSize,
  HIGHLIGHT_SIZE_SCALE,
  LINK_STRENGTH_MIN,
  linkStrengthFor,
  NODE_MAX_SIZE,
  NODE_MIN_SIZE,
  nodeSizes,
  recencyFactor,
  STALE_DAYS_SCALE,
  TIMELAPSE_SIMULATION_DECAY,
  TIMELAPSE_SPACE_SIZE,
  timelapseGraphConfig,
} from '../src/renderer/lib/timelapse/layout.js';
import { DAY_MS } from '../src/renderer/lib/timelapse/time-strip.js';

describe('timelapseGraphConfig', () => {
  it('задаёт физику и отключённый собственный render loop (ADR 7167fbe6)', () => {
    const cfg = timelapseGraphConfig();
    assert.equal(cfg.enableRenderLoop, false);
    assert.equal(cfg.enableSimulation, true);
    assert.equal(cfg.simulationDecay, TIMELAPSE_SIMULATION_DECAY);
    assert.equal(TIMELAPSE_SIMULATION_DECAY, 400);
    assert.equal(cfg.simulationGravity, 0.25);
    assert.equal(cfg.simulationRepulsion, 1);
    assert.equal(cfg.simulationLinkSpring, 1);
    assert.equal(cfg.spaceSize, TIMELAPSE_SPACE_SIZE);
    assert.equal(cfg.rescalePositions, false);
    assert.equal(cfg.scalePointsOnZoom, false);
    assert.equal(cfg.fitViewOnInit, false);
    assert.equal(cfg.transitionDuration, 0);
    assert.equal(cfg.curvedLinks, false);
    assert.equal(cfg.showFPSMonitor, false);
    // Все связи равны — без случайного разброса длины (2996b7d6).
    assert.deepEqual(cfg.simulationLinkDistRandomVariationRange, [1, 1]);
  });

  it('overrides перекрывают базу', () => {
    const cfg = timelapseGraphConfig({ backgroundColor: [1, 0, 0, 1], enableZoom: false });
    assert.deepEqual(cfg.backgroundColor, [1, 0, 0, 1]);
    assert.equal(cfg.enableZoom, false);
    assert.equal(cfg.enableRenderLoop, false);
  });
});

describe('centerPosition', () => {
  it('детерминированно ставит новые мысли у центра с джиттером', () => {
    const a = centerPosition(0);
    const b = centerPosition(1);
    assert.deepEqual(centerPosition(0), a);
    assert.notDeepEqual(a, b);
    const center = TIMELAPSE_SPACE_SIZE / 2;
    const radius = TIMELAPSE_SPACE_SIZE * 0.035;
    for (const [x, y] of [a, b]) {
      const distance = Math.hypot(x - center, y - center);
      assert.ok(distance <= radius + 1e-6);
      assert.ok(x >= 0 && x <= TIMELAPSE_SPACE_SIZE);
      assert.ok(y >= 0 && y <= TIMELAPSE_SPACE_SIZE);
    }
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
});

describe('nodeSizes', () => {
  it('размер растёт с числом связей, подсвеченная +25 %, минимум 3 px', () => {
    const degrees = new Uint32Array([0, 1, 4, 100]);
    const highlighted = new Uint8Array([0, 0, 1, 0]);
    const sizes = nodeSizes(degrees, highlighted);
    assert.ok(sizes[0]! >= NODE_MIN_SIZE);
    assert.ok(sizes[1]! > sizes[0]!);
    assert.ok(sizes[2]! > sizes[0]!);
    // База 4 + sqrt(4)*2 = 8, подсветка ×1.25 = 10.
    assert.ok(Math.abs(sizes[2]! - 8 * HIGHLIGHT_SIZE_SCALE) < 1e-5);
    // Потолок 16 без подсветки.
    assert.equal(sizes[3], NODE_MAX_SIZE);
    assert.equal(HIGHLIGHT_SIZE_SCALE, 1.25);
    assert.equal(NODE_MIN_SIZE, 3);
  });

  it('подсвеченная мысль ровно на 25 % больше той же неподсвеченной', () => {
    const plain = nodeSizes(new Uint32Array([2]), new Uint8Array([0]))[0]!;
    const bright = nodeSizes(new Uint32Array([2]), new Uint8Array([1]))[0]!;
    assert.ok(Math.abs(bright / plain - 1.25) < 1e-6);
  });

  it('бюджет DOM-облачков задан положительным числом', () => {
    assert.ok(CLOUD_DOM_BUDGET > 0);
  });
});

describe('ellipseSize (ревизия 24.12.2026: эллипсы с размером от связей)', () => {
  it('ширина растёт с числом связей, высота — доля ширины; минимум — база', () => {
    const zero = ellipseSize(0, false);
    assert.equal(zero.width, ELLIPSE_BASE_WIDTH);
    assert.equal(zero.height, Math.max(8, Math.round(ELLIPSE_BASE_WIDTH * ELLIPSE_ASPECT)));
    const few = ellipseSize(4, false);
    const many = ellipseSize(16, false);
    assert.ok(few.width > zero.width);
    assert.ok(many.width > few.width);
    assert.ok(many.height < many.width, 'эллипс вытянут по горизонтали');
  });

  it('потолок ширины и подсветка +25 % (851c65e6)', () => {
    assert.equal(ellipseSize(10000, false).width, ELLIPSE_MAX_WIDTH);
    const plain = ellipseSize(9, false).width;
    const highlighted = ellipseSize(9, true).width;
    assert.ok(Math.abs(highlighted / plain - 1.25) < 0.12, 'подсвеченная — больше на четверть');
    assert.ok(ellipseSize(Number.NaN, false).width === ELLIPSE_BASE_WIDTH);
  });

  it('бюджет DOM-эллипсов покрывает сеть заказчика «сотни мыслей»', () => {
    assert.ok(CLOUD_DOM_BUDGET >= 600);
  });
});
