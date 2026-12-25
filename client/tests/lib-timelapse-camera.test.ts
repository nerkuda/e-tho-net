/**
 * Юнит-тесты политики камеры таймлапса (`lib/timelapse/camera.ts`, волна 4
 * ТП aa432b2b, задача ff013396; требования 53d4c2d1, fc340a40, 094c58ee;
 * ревизия 24.12.2026 — движок force-graph, вписывание через centerAt/zoom).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cameraActionFor,
  FIT_DOT_MS,
  FIT_VIEW_PADDING,
  FOCUS_FLIGHT_MS,
  FOCUS_MIN_SPAN,
  fitViewFor,
  focusCameraOptions,
  focusViewFor,
  MIN_FIT_SPAN,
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
  it('по умолчанию плавный перелёт и верхняя граница масштаба поиска', () => {
    assert.deepEqual(focusCameraOptions(), {
      durationMs: FOCUS_FLIGHT_MS,
      zoomScale: SEARCH_ZOOM_SCALE,
    });
    assert.ok(FOCUS_FLIGHT_MS > 0, 'перелёт к найденной мысли плавный (волна 9)');
    assert.deepEqual(focusCameraOptions({ durationMs: 10 }), {
      durationMs: 10,
      zoomScale: SEARCH_ZOOM_SCALE,
    });
    assert.deepEqual(focusCameraOptions({ zoomScale: 2 }), {
      durationMs: FOCUS_FLIGHT_MS,
      zoomScale: 2,
    });
  });
});

describe('focusViewFor (волна 9: мысль в центре, соседи в кадре)', () => {
  it('центр — выбранная мысль, даже если соседи смещают bbox', () => {
    const view = focusViewFor(
      { minX: 100, minY: 100, maxX: 260, maxY: 120, count: 2 },
      { centerX: 100, centerY: 100, width: 800, height: 600 },
    );
    assert.ok(view !== null);
    assert.equal(view.cx, 100, 'выбранная мысль остаётся в центре');
    assert.equal(view.cy, 100);
  });

  it('масштаб вмещает мысль и непосредственных соседей (рамка по bbox)', () => {
    const view = { width: 800, height: 600 };
    const bounds = { minX: -100, minY: -50, maxX: 300, maxY: 50, count: 3 };
    const focused = focusViewFor(bounds, { centerX: 0, centerY: 0, ...view });
    assert.ok(focused !== null);
    // Полуразмах по X — 300, значит размах рамки 600; по Y — 100 → 200 < minSpan.
    const expectedZoom = Math.min(
      (view.width * FIT_VIEW_PADDING) / 600,
      (view.height * FIT_VIEW_PADDING) / Math.max(200, FOCUS_MIN_SPAN),
    );
    assert.ok(Math.abs(focused.zoom - expectedZoom) < 1e-9);
    // Одна мысль без соседей — минимальный размах FOCUS_MIN_SPAN, не экстремальный зум.
    const single = focusViewFor(
      { minX: 0, minY: 0, maxX: 0, maxY: 0, count: 1 },
      { centerX: 0, centerY: 0, ...view },
    );
    assert.ok(single !== null);
    const singleZoom = Math.min(
      (view.width * FIT_VIEW_PADDING) / FOCUS_MIN_SPAN,
      (view.height * FIT_VIEW_PADDING) / FOCUS_MIN_SPAN,
    );
    assert.ok(Math.abs(single.zoom - singleZoom) < 1e-9);
    assert.ok(single.zoom > focused.zoom, 'с соседями камера дальше, чем на одну мысль');
  });

  it('выбранное облачко остаётся в полном профиле детализации (zoom ≥ 112 / ширина)', () => {
    const view = { width: 1000, height: 506 };
    // Одна мысль (облачко 40 ед.) без соседей: базовый расчёт даёт 506*0.9/220 ≈ 2.07,
    // но полный профиль начинается со 112 px на экране → масштаб поднимается до 2.8.
    const single = focusViewFor(
      { minX: 0, minY: 0, maxX: 0, maxY: 0, count: 1 },
      { centerX: 0, centerY: 0, ...view, focusWidth: 40 },
    );
    assert.ok(single !== null);
    assert.ok(Math.abs(single.zoom - 112 / 40) < 1e-9);
    assert.ok(single.zoom * 40 >= 112, 'облачко на экране не меньше порога полного профиля');
    // Подсвеченное облачко шире (50 ед.) — нужен меньший масштаб.
    const highlighted = focusViewFor(
      { minX: 0, minY: 0, maxX: 0, maxY: 0, count: 1 },
      { centerX: 0, centerY: 0, ...view, focusWidth: 50 },
    );
    assert.ok(highlighted !== null);
    assert.ok(Math.abs(highlighted.zoom - 112 / 50) < 1e-9);
    // Непосредственный сосед degree 1 (~140 граф. ед. по горизонтали) остаётся в кадре.
    const withNeighbor = focusViewFor(
      { minX: -25, minY: -15, maxX: 165, maxY: 15, count: 2 },
      { centerX: 0, centerY: 0, ...view, focusWidth: 40 },
    );
    assert.ok(withNeighbor !== null);
    assert.ok(withNeighbor.zoom * 40 >= 112, 'облачко выбранной мысли в полном профиле');
    assert.ok(
      Math.abs(165 * withNeighbor.zoom) <= view.width / 2 &&
        Math.abs(15 * withNeighbor.zoom) <= view.height / 2,
      'край соседа остаётся в пределах поля зрения',
    );
  });

  it('масштаб ограничен minZoom..maxZoom; пустые/некорректные входы — null', () => {
    assert.equal(
      focusViewFor(
        { minX: 0, minY: 0, maxX: 10, maxY: 10, count: 1 },
        { centerX: 0, centerY: 0, width: 800, height: 600, maxZoom: 2 },
      )?.zoom,
      2,
    );
    assert.equal(
      focusViewFor(
        { minX: 0, minY: 0, maxX: 100_000, maxY: 100_000, count: 10 },
        { centerX: 0, centerY: 0, width: 800, height: 600, minZoom: 0.05 },
      )?.zoom,
      0.05,
    );
    assert.equal(
      focusViewFor(
        { minX: 0, minY: 0, maxX: 10, maxY: 10, count: 0 },
        { centerX: 0, centerY: 0, width: 800, height: 600 },
      ),
      null,
    );
    assert.equal(
      focusViewFor(
        { minX: 0, minY: 0, maxX: 10, maxY: 10, count: 1 },
        { centerX: Number.NaN, centerY: 0, width: 800, height: 600 },
      ),
      null,
    );
    assert.equal(
      focusViewFor(
        { minX: 0, minY: 0, maxX: 10, maxY: 10, count: 1 },
        { centerX: 0, centerY: 0, width: 0, height: 0 },
      ),
      null,
    );
  });
});

describe('visibleBounds / fitViewFor (ревизия 24.12.2026: вписывание по bbox видимых)', () => {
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

  it('вписывание: одна мысль — минимальный размах (без экстремального зума), большая сеть — по bbox', () => {
    const view = { width: 800, height: 600 };
    const single = fitViewFor({ minX: 2000, minY: 2000, maxX: 2000, maxY: 2000, count: 1 }, view);
    assert.ok(single !== null);
    assert.equal(single.cx, 2000);
    assert.equal(single.cy, 2000);
    // Размах рамки — MIN_FIT_SPAN, масштаб ограничен меньшей стороной поля с полем.
    const singleZoom = (view.height * FIT_VIEW_PADDING) / MIN_FIT_SPAN;
    assert.ok(Math.abs(single.zoom - singleZoom) < 1e-9);
    assert.ok(MIN_FIT_SPAN > 0 && FIT_VIEW_PADDING > 0 && FIT_VIEW_PADDING <= 1);

    const wide = fitViewFor(
      { minX: 500, minY: 900, maxX: 2500, maxY: 1300, count: 1000 },
      view,
    );
    assert.ok(wide !== null);
    assert.equal(wide.cx, 1500);
    assert.equal(wide.cy, 1100);
    const wideZoom = Math.min(
      (view.width * FIT_VIEW_PADDING) / 2000,
      (view.height * FIT_VIEW_PADDING) / 400,
    );
    assert.ok(Math.abs(wide.zoom - wideZoom) < 1e-9, 'тысяча мыслей вписывается по фактическому bbox');
    assert.ok(wide.zoom < single.zoom, 'для тысячи камера дальше, для одной — ближе');
  });

  it('масштаб вписывания ограничен minZoom..maxZoom; пустые входы — null', () => {
    const wideView = { width: 1920, height: 1080 };
    const tiny = fitViewFor(
      { minX: 0, minY: 0, maxX: 1, maxY: 1, count: 2 },
      { ...wideView, maxZoom: 4 },
    );
    assert.ok(tiny !== null && tiny.zoom <= 4);
    const huge = fitViewFor(
      { minX: 0, minY: 0, maxX: 1_000_000, maxY: 1_000_000, count: 10000 },
      { ...wideView, minZoom: 0.05 },
    );
    assert.ok(huge !== null && huge.zoom === 0.05);
    assert.equal(
      fitViewFor({ minX: 0, minY: 0, maxX: 10, maxY: 10, count: 0 }, wideView),
      null,
    );
    assert.equal(
      fitViewFor({ minX: 0, minY: 0, maxX: 10, maxY: 10, count: 2 }, { width: 0, height: 0 }),
      null,
    );
  });

  it('плавный дот при воспроизведении задан положительной длительностью', () => {
    assert.ok(FIT_DOT_MS > 0);
  });
});
