/**
 * Юнит-тесты политики камеры таймлапса (`lib/timelapse/camera.ts`, волна 4
 * ТП aa432b2b, задача ff013396; требования 53d4c2d1, fc340a40, 094c58ee).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cameraActionFor,
  focusCameraOptions,
  pointInView,
  SEARCH_ZOOM_SCALE,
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
