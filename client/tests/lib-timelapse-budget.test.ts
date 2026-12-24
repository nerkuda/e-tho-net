/**
 * Юнит-тесты метрик производительности таймлапса (`lib/timelapse/budget.ts`,
 * волна 4 ТП aa432b2b, задача ff013396; требования b08948d0, 97be1611;
 * ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c: предупреждений о
 * медленности пользователю нет — только внутренние метрики; единственное
 * пользовательское уведомление — отсутствие WebGL2).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  averageFps,
  detectWebGL2,
  fpsWindowAverage,
  recordFpsFrame,
  startFpsWindow,
  TIMELAPSE_FPS_WINDOW_MS,
  TIMELAPSE_MIN_FPS,
  TIMELAPSE_OPEN_BUDGET_MS,
} from '../src/renderer/lib/timelapse/budget.js';

describe('ориентиры производительности (внутренние, не UI)', () => {
  it('ориентиры пересмотрены по факту замера: 2 c открытие, 5 c окно, 24 fps', () => {
    assert.equal(TIMELAPSE_OPEN_BUDGET_MS, 2000);
    assert.equal(TIMELAPSE_FPS_WINDOW_MS, 5000);
    assert.equal(TIMELAPSE_MIN_FPS, 24);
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
