/**
 * Юнит-тесты бюджета производительности таймлапса (`lib/timelapse/budget.ts`,
 * волна 4 ТП aa432b2b, задача ff013396; требования b08948d0, 97be1611).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  averageFps,
  detectWebGL2,
  fpsWindowAverage,
  overBudgetReason,
  recordFpsFrame,
  startFpsWindow,
  TIMELAPSE_FPS_WINDOW_MS,
  TIMELAPSE_MIN_FPS,
  TIMELAPSE_OPEN_BUDGET_MS,
} from '../src/renderer/lib/timelapse/budget.js';

describe('thresholds', () => {
  it('константы бюджета — 1 c открытие, 5 c окно, 30 fps', () => {
    assert.equal(TIMELAPSE_OPEN_BUDGET_MS, 1000);
    assert.equal(TIMELAPSE_FPS_WINDOW_MS, 5000);
    assert.equal(TIMELAPSE_MIN_FPS, 30);
  });
});

describe('overBudgetReason', () => {
  it('нет WebGL2 → no-webgl2 при любых прочих значениях', () => {
    assert.equal(overBudgetReason({ webgl2: false, openMs: 0, avgFps: 60 }), 'no-webgl2');
    assert.equal(overBudgetReason({ webgl2: false, openMs: 5000, avgFps: 5 }), 'no-webgl2');
  });

  it('открытие дольше 1 с → open; ровно 1 с — в бюджете', () => {
    assert.equal(overBudgetReason({ webgl2: true, openMs: 1001, avgFps: 60 }), 'open');
    assert.equal(overBudgetReason({ webgl2: true, openMs: 1000, avgFps: 60 }), null);
  });

  it('средний fps ниже 30 → fps; ровно 30 — в бюджете; null — окно не набрано', () => {
    assert.equal(overBudgetReason({ webgl2: true, openMs: 100, avgFps: 29.9 }), 'fps');
    assert.equal(overBudgetReason({ webgl2: true, openMs: 100, avgFps: 30 }), null);
    assert.equal(overBudgetReason({ webgl2: true, openMs: 100, avgFps: null }), null);
  });

  it('приоритет: открытие проверяется раньше fps', () => {
    assert.equal(overBudgetReason({ webgl2: true, openMs: 1500, avgFps: 10 }), 'open');
  });
});

describe('averageFps / FpsWindow', () => {
  it('averageFps считает кадры в секунду и отбрасывает пустые замеры', () => {
    assert.equal(averageFps(60, 1000), 60);
    assert.equal(averageFps(0, 1000), null);
    assert.equal(averageFps(60, 0), null);
  });

  it('окно набирает 5 секунд и закрывается', () => {
    let window = startFpsWindow(0);
    assert.equal(window.complete, false);
    assert.equal(fpsWindowAverage(window), null);
    // 31 кадр с шагом 100 мс — 3.1 с (неполное окно).
    for (let i = 1; i <= 31; i += 1) window = recordFpsFrame(window, i * 100);
    assert.equal(window.complete, false);
    assert.equal(fpsWindowAverage(window), null);
    // Ещё 20 кадров — переваливает за 5 с.
    for (let i = 32; i <= 51; i += 1) window = recordFpsFrame(window, i * 100);
    assert.equal(window.complete, true);
    const avg = fpsWindowAverage(window);
    assert.ok(avg !== null);
    assert.ok(Math.abs(avg - 51 / 5.1) < 1e-9);
    // После закрытия кадры не меняют окно.
    const frozen = recordFpsFrame(window, 99999);
    assert.equal(frozen, window);
  });

  it('detectWebGL2 без DOM не бросает и возвращает false', () => {
    assert.equal(detectWebGL2(), false);
  });
});
