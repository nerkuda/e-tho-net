/**
 * Юнит-тесты политики камеры таймлапса (`lib/timelapse/camera.ts`, волна 4
 * ТП aa432b2b, задача ff013396; требования 53d4c2d1, fc340a40, 094c58ee).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cameraActionFor,
  FIT_DOT_MS,
  fitRectFor,
  focusCameraOptions,
  MIN_FIT_SPAN_RATIO,
  pointInView,
  SEARCH_ZOOM_SCALE,
  visibleBounds,
} from '../src/renderer/lib/timelapse/camera.js';

describe('cameraActionFor', () => {
  it('во время воспроизведения камера вписывает всю видимую сеть', () => {
    assert.equal(
      cameraActionFor({ kind: 'play-frame', playing: true, visibleNodeCount: 2, nodesInViewCount: 0 }),
      'fit',
    );
    assert.equal(
      cameraActionFor({ kind: 'play-frame', playing: true, visibleNodeCount: 100, nodesInViewCount: 100 }),
      'fit',
    );
    assert.equal(
      cameraActionFor({ kind: 'live-update', playing: true, visibleNodeCount: 5, nodesInViewCount: 5 }),
      'fit',
    );
  });

  it('на паузе камера не двигается', () => {
    assert.equal(
      cameraActionFor({ kind: 'pause', playing: false, visibleNodeCount: 5, nodesInViewCount: 0 }),
      'keep',
    );
    assert.equal(
      cameraActionFor({ kind: 'play-frame', playing: false, visibleNodeCount: 5, nodesInViewCount: 0 }),
      'fit',
    );
  });

  it('ручной переход оставляет камеру, но вписывает сеть, если в поле зрения нет мыслей', () => {
    assert.equal(
      cameraActionFor({ kind: 'manual-jump', playing: false, visibleNodeCount: 3, nodesInViewCount: 2 }),
      'keep',
    );
    assert.equal(
      cameraActionFor({ kind: 'manual-jump', playing: false, visibleNodeCount: 3, nodesInViewCount: 0 }),
      'fit',
    );
    assert.equal(
      cameraActionFor({ kind: 'manual-jump', playing: false, visibleNodeCount: 0, nodesInViewCount: 0 }),
      'keep',
    );
  });

  it('смена отбора и живое обновление на паузе вид не трогают', () => {
    assert.equal(
      cameraActionFor({ kind: 'filter-change', playing: false, visibleNodeCount: 10, nodesInViewCount: 0 }),
      'keep',
    );
    assert.equal(
      cameraActionFor({ kind: 'live-update', playing: false, visibleNodeCount: 10, nodesInViewCount: 0 }),
      'keep',
    );
  });
});

describe('pointInView', () => {
  it('учитывает поле зрения и запас', () => {
    assert.equal(pointInView(10, 10, 100, 100), true);
    assert.equal(pointInView(-1, 10, 100, 100), false);
    assert.equal(pointInView(-1, 10, 100, 100, 2), true);
    assert.equal(pointInView(100, 100, 100, 100), true);
    assert.equal(pointInView(101, 50, 100, 100), false);
    assert.equal(pointInView(Number.NaN, 50, 100, 100), false);
  });
});

describe('focusCameraOptions', () => {
  it('по умолчанию без анимации и с масштабом поиска', () => {
    assert.deepEqual(focusCameraOptions(), { durationMs: 0, zoomScale: SEARCH_ZOOM_SCALE });
    assert.deepEqual(focusCameraOptions({ durationMs: 10 }), {
      durationMs: 10,
      zoomScale: SEARCH_ZOOM_SCALE,
    });
    assert.deepEqual(focusCameraOptions({ zoomScale: 2 }), { durationMs: 0, zoomScale: 2 });
  });
});

describe('visibleBounds / fitRectFor (ревизия 24.12.2026: вписывание по bbox видимых)', () => {
  it('bbox собирается только по видимым мыслям с конечными координатами', () => {
    const positions = [10, 20, 100, 200, 30, 40, Number.NaN, 50, 0, 0];
    const visible = new Set([0, 2, 3]);
    const bounds = visibleBounds(positions, (i) => visible.has(i));
    assert.deepEqual(bounds, { minX: 10, minY: 20, maxX: 30, maxY: 40, count: 2 });
    assert.equal(visibleBounds(positions, () => false), null);
    // NaN-позиция видимой мысли не размывает bbox.
    const withNan = visibleBounds(positions, (i) => i === 3);
    assert.equal(withNan, null);
  });

  it('рамка вписывания: одна мысль — минимальный размах (без экстремального зума), две далёкие — весь bbox', () => {
    const spaceSize = 4096;
    const single = fitRectFor({ minX: 2000, minY: 2000, maxX: 2000, maxY: 2000, count: 1 }, spaceSize);
    const singleSpan = single[2] - single[0];
    assert.ok(singleSpan >= spaceSize * MIN_FIT_SPAN_RATIO, 'одна мысль не даёт зум без предела');
    assert.ok(single[0] < 2000 && single[2] > 2000 && single[1] < 2000 && single[3] > 2000);
    const wide = fitRectFor({ minX: 500, minY: 900, maxX: 2500, maxY: 1300, count: 1000 }, spaceSize);
    const wideSpan = wide[2] - wide[0];
    assert.ok(wideSpan >= 2000 * 1.08, 'тысяча мыслей вписывается по фактическому bbox');
    assert.ok(singleSpan < wideSpan, 'для одной мысли камера ближе, для тысячи — дальше');
  });

  it('плавный дот при воспроизведении задан положительной длительностью', () => {
    assert.ok(FIT_DOT_MS > 0);
  });
});
