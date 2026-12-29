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
  FIT_TRACK_SHIFT_PX,
  FIT_TRACK_ZOOM_EPSILON,
  FIT_TRACK_ZOOM_IN_MS,
  FIT_VIEW_PADDING,
  fitDotDue,
  fitDotRequest,
  fitTrackNeeded,
  fitTrackZoom,
  FOCUS_FLIGHT_MS,
  FOCUS_MIN_SPAN,
  fitViewFor,
  focusCameraOptions,
  focusViewFor,
  IDLE_FIT_DOT,
  MIN_FIT_SPAN,
  pointInView,
  SEARCH_ZOOM_SCALE,
  visibleBounds,
} from '../src/renderer/lib/timelapse/camera.js';

describe('cameraActionFor', () => {  it('во время воспроизведения камера вписывает всю видимую сеть', () => {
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

describe('камера: статичный кадр воспроизведения не дёргает камеру (ревизия 8)', () => {
  it('play-frame с contentChanged=false — keep; с изменением состава — fit', () => {
    assert.equal(
      cameraActionFor({
        kind: 'play-frame',
        playing: true,
        visibleNodeCount: 100,
        nodesInViewCount: 100,
        contentChanged: false,
      }),
      'keep',
      'статичный кадр не повод перезапускать вписывание',
    );
    assert.equal(
      cameraActionFor({
        kind: 'play-frame',
        playing: true,
        visibleNodeCount: 100,
        nodesInViewCount: 100,
        contentChanged: true,
      }),
      'fit',
    );
  });
});

describe('камера: однократный плавный дот без перезапуска поверх идущего (ревизия 8)', () => {
  it('свободная камера — старт дота на durationMs', () => {
    const t = fitDotRequest(IDLE_FIT_DOT, 1000, true, 220);
    assert.equal(t.decision, 'start');
    assert.deepEqual(t.state, { untilMs: 1220, pending: false });
  });

  it('запрос во время идущего дота — queue, untilMs не сдвигается', () => {
    const first = fitDotRequest(IDLE_FIT_DOT, 1000, true, 220);
    const second = fitDotRequest(first.state, 1060, true, 220);
    assert.equal(second.decision, 'queue');
    assert.deepEqual(second.state, { untilMs: 1220, pending: true });
    // Повторные запросы в том же окне не плодят доты, а копят один pending.
    const third = fitDotRequest(second.state, 1150, true, 220);
    assert.equal(third.decision, 'queue');
    assert.deepEqual(third.state, { untilMs: 1220, pending: true });
  });

  it('по истечении дота отложенный запрос стартует один раз', () => {
    const queued = { untilMs: 1220, pending: true };
    const early = fitDotDue(queued, 1219, 220);
    assert.equal(early.decision, 'idle');
    assert.deepEqual(early.state, queued);
    const due = fitDotDue(queued, 1220, 220);
    assert.equal(due.decision, 'start');
    assert.deepEqual(due.state, { untilMs: 1440, pending: false });
    const again = fitDotDue(due.state, 1230, 220);
    assert.equal(again.decision, 'idle');
    assert.deepEqual(again.state, due.state);
  });

  it('без анимации (пауза/ручной переход) — immediate и сброс состояния', () => {
    const inFlight = { untilMs: 1220, pending: true };
    const paused = fitDotRequest(inFlight, 1060, false, 220);
    assert.equal(paused.decision, 'immediate');
    assert.deepEqual(paused.state, IDLE_FIT_DOT);
    assert.equal(fitDotRequest(IDLE_FIT_DOT, 1000, true, 0).decision, 'immediate');
  });

  it('последовательность событий: доты не накладываются, один pending на окно', () => {
    let state = IDLE_FIT_DOT;
    const started: number[] = [];
    // Тик цикла кадра раз в 10 мс; события — на 0 и каждые 60 мс до 500 мс.
    for (let now = 0; now <= 600; now += 10) {
      if (now === 0 || (now <= 500 && now % 60 === 0)) {
        const step = fitDotRequest(state, now, true, 220);
        state = step.state;
        if (step.decision === 'start') started.push(now);
      }
      // Цикл кадра поднимает отложенный дот по окончании текущего.
      const due = fitDotDue(state, now, 220);
      state = due.state;
      if (due.decision === 'start') started.push(now);
    }
    assert.equal(started[0], 0);
    assert.equal(started[1], 220, 'второй дот стартует только после окончания первого');
    for (let i = 1; i < started.length; i += 1) {
      assert.ok(
        started[i]! - started[i - 1]! >= 220,
        `доты не должны накладываться: ${started.join(', ')}`,
      );
    }
    assert.ok(started.length < 9, 'события каждые 60 мс не превращаются в дот на каждое событие');
  });
});

describe('камера: ведение за демо-пачкой (волна 12, ff013396)', () => {
  it('пороги положительны и малы: незаметные сдвиги камеру не дёргают', () => {
    assert.ok(FIT_TRACK_ZOOM_EPSILON > 0 && FIT_TRACK_ZOOM_EPSILON < 0.05);
    assert.ok(FIT_TRACK_SHIFT_PX > 0 && FIT_TRACK_SHIFT_PX <= 2);
  });

  it('масштаб вне идущего кадра — нужно вписать; в пределах порога — нет', () => {
    const current = { cx: 0, cy: 0, zoom: 0.5 };
    assert.equal(fitTrackNeeded(current, { cx: 0, cy: 0, zoom: 0.4 }), true);
    assert.equal(fitTrackNeeded(current, { cx: 0, cy: 0, zoom: 0.5005 }), false);
    // Расхождение ровно на порог не считается заметным (строгое >).
    assert.equal(
      fitTrackNeeded(current, { cx: 0, cy: 0, zoom: 0.5 * (1 + FIT_TRACK_ZOOM_EPSILON) }),
      false,
    );
    assert.equal(
      fitTrackNeeded(current, { cx: 0, cy: 0, zoom: 0.5 * (1 + FIT_TRACK_ZOOM_EPSILON * 2) }),
      true,
    );
  });

  it('сдвиг центра меряется в экранных px с текущим масштабом', () => {
    const current = { cx: 100, cy: 100, zoom: 0.5 };
    // Сдвиг на 0.5 граф. ед. = 0.25 px — незаметен; на 4 ед. = 2 px — уже да.
    assert.equal(fitTrackNeeded(current, { cx: 100.5, cy: 100, zoom: 0.5 }), false);
    assert.equal(fitTrackNeeded(current, { cx: 104, cy: 100, zoom: 0.5 }), true);
    // При большем масштабе тот же сдвиг заметнее.
    assert.equal(
      fitTrackNeeded({ cx: 100, cy: 100, zoom: 2 }, { cx: 101, cy: 100, zoom: 2 }),
      true,
    );
    // Сдвиг по диагонали тоже учитывается.
    assert.equal(fitTrackNeeded(current, { cx: 100, cy: 104, zoom: 0.5 }), true);
    // Свои пороги переопределяют штатные.
    assert.equal(
      fitTrackNeeded(current, { cx: 110, cy: 100, zoom: 0.9 }, { zoomEpsilon: 0.5, shiftPx: 10 }),
      false,
    );
  });

  it('некорректные числа и пустой масштаб камеру не трогают', () => {
    assert.equal(
      fitTrackNeeded({ cx: 0, cy: 0, zoom: 0 }, { cx: 0, cy: 0, zoom: 1 }),
      false,
    );
    assert.equal(
      fitTrackNeeded({ cx: 0, cy: 0, zoom: 1 }, { cx: Number.NaN, cy: 0, zoom: 1 }),
      false,
    );
    assert.equal(
      fitTrackNeeded(
        { cx: 0, cy: 0, zoom: 1 },
        { cx: 0, cy: 0, zoom: Number.POSITIVE_INFINITY },
      ),
      false,
    );
  });
});

describe('камера: масштаб ведения за демо-пачкой (волна 12, ff013396)', () => {
  it('отдаление (цель шире кадра) применяется сразу при любых флагах', () => {
    assert.equal(fitTrackZoom(0.5, 0.2, { allowZoomIn: false, dtMs: 16 }), 0.2);
    assert.equal(fitTrackZoom(0.5, 0.5, { allowZoomIn: false, dtMs: 16 }), 0.5);
    assert.equal(fitTrackZoom(0.5, 0.3), 0.3);
  });

  it('на перелёте (allowZoomIn=false) камера не приближается — кадр не уже bbox', () => {
    assert.equal(fitTrackZoom(0.2, 0.3, { allowZoomIn: false, dtMs: 16 }), 0.2);
    assert.equal(fitTrackZoom(0.2, 0.3, { dtMs: 16 }), 0.2);
  });

  it('на показе приближение плавное: за шаг только часть пути и сходится к цели', () => {
    assert.ok(FIT_TRACK_ZOOM_IN_MS > 0);
    let zoom = 0.2;
    const step = fitTrackZoom(zoom, 0.3, { allowZoomIn: true, dtMs: 16 });
    assert.ok(step > zoom && step < 0.3, 'за один кадр камера не прыгает в цель');
    const expected = 0.2 + (0.3 - 0.2) * (1 - Math.exp(-16 / FIT_TRACK_ZOOM_IN_MS));
    assert.ok(Math.abs(step - expected) < 1e-12);
    for (let i = 0; i < 200; i += 1) {
      zoom = fitTrackZoom(zoom, 0.3, { allowZoomIn: true, dtMs: 16 });
    }
    assert.ok(Math.abs(zoom - 0.3) < 0.001, 'через время приближение доходит до цели');
    // Крупный шаг времени приближает быстрее мелкого.
    assert.ok(
      fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 100 }) >
        fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 10 }),
    );
    // Свой постоянный параметр приближения.
    assert.ok(
      fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 16, zoomInMs: 1 }) >
        fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 16 }),
    );
  });

  it('без шага времени и с некорректными числами масштаб не меняется', () => {
    assert.equal(fitTrackZoom(0.2, 0.3, { allowZoomIn: true }), 0.2);
    assert.equal(fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 0 }), 0.2);
    assert.equal(fitTrackZoom(0.2, 0.3, { allowZoomIn: true, dtMs: 16, zoomInMs: 0 }), 0.2);
    assert.equal(fitTrackZoom(0, 0.3, { allowZoomIn: true, dtMs: 16 }), 0);
    assert.equal(fitTrackZoom(0.2, Number.NaN, { allowZoomIn: true, dtMs: 16 }), 0.2);
    assert.ok(Number.isNaN(fitTrackZoom(Number.NaN, 0.3, { allowZoomIn: true, dtMs: 16 })));
  });
});
