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
  CLOUD_CHIP_FONT,
  CLOUD_CHIP_HEIGHT,
  CLOUD_CHIP_ICON,
  CLOUD_CHIP_PAD_LEFT,
  CLOUD_CHIP_PAD_RIGHT,
  CLOUD_DEGREE_STEP_LINKS,
  CLOUD_DEGREE_STEP_WIDTH,
  CLOUD_FONT_MAX_PX,
  CLOUD_FONT_PX,
  CLOUD_FONT_STEP_PX,
  CLOUD_FULL_MIN_PX,
  CLOUD_HEIGHT_RATIO,
  CLOUD_HIT_PAD_PX,
  CLOUD_ICON_HEIGHT_RATIO,
  CLOUD_ICON_ZONE_RATIO,
  CLOUD_INITIAL_SPACING,
  CLOUD_ISOLATED_CENTROID_STRENGTH,
  CLOUD_ISOLATED_COLLIDE_GAP,
  CLOUD_LINE_HEIGHT_RATIO,
  CLOUD_LINK_DISTANCE,
  CLOUD_LINK_DISTANCE_SCALE,
  CLOUD_MAX_WIDTH,
  CLOUD_MINI_MAX_PX,
  CLOUD_MIN_HEIGHT,
  CLOUD_NAME_FONT_PX,
  CLOUD_NAME_GAP_PX,
  CLOUD_NAME_HEIGHT_PX,
  CLOUD_NAME_LAYOUT_DEBOUNCE_MS,
  CLOUD_NAME_LAYOUT_MARGIN_PX,
  CLOUD_NAME_LAYOUT_MOTION_EPS_PX,
  CLOUD_SPAWN_JITTER,
  CLOUD_TEXT_PAD_RIGHT_RATIO,
  CLOUD_TEXT_PAD_Y_RATIO,
  DEMO_CLOUD_HEIGHT_PX,
  DEMO_CLOUD_WIDTH_PX,
  DEMO_FLIGHT_BASE_MS,
  DEMO_FLIGHT_LAND_FRACTION,
  DEMO_FLIGHT_MAX_MS,
  DEMO_FLIGHT_MIN_MS,
  DEMO_HOLD_MS,
  DEMO_ICON_MIN_FLIGHT_MS,
  DEMO_PACK_GAP_PX,
  DEMO_PACK_MARGIN_PX,
  DEMO_PACK_MIN_SCALE,
  DEMO_STEP_MARGIN_MS,
  DRAG_LINK_STRENGTH_SCALE,
  DRAG_VELOCITY_DECAY,
  HOVER_HIGHLIGHT_DELAY_MS,
  IDLE_HOVER_HIGHLIGHT,
  cloudChargeStrength,
  cloudCornerRadius,
  cloudDetailFactor,
  cloudDragLinkStrength,
  cloudFillMetrics,
  cloudHitSize,
  cloudInitialPosition,
  cloudIsolatedCollideRadius,
  cloudLinkDistance,
  cloudNameAlways,
  cloudNameOrder,
  cloudNameRect,
  cloudNameRectsOverlap,
  cloudSilhouetteInView,
  advanceCloudNameLayout,
  layoutCloudNames,
  stabilizeCloudNameLayout,
  type CloudNameCandidate,
  type CloudNameLayoutEntry,
  type CloudNameLayoutInput,
  cloudSize,
  cloudSpawnPosition,
  cloudSpawnVelocity,
  cloudSpringStrength,
  createIsolatedForce,
  demoEase,
  demoFlightMs,
  demoLerp,
  demoPackLayout,
  demoPackSchedule,
  demoPhaseAt,
  demoShowIcons,
  FIT_ZOOM_MAX,
  hoverHighlightActivate,
  hoverHighlightHover,
  hoverHighlightModifiers,
  isIsolatedDegree,
  type IsolatedForceNode,
  HIGHLIGHT_SIZE_SCALE,
  LINK_STRENGTH_MIN,
  linkArrowAlpha,
  linkEndpointClearance,
  linkScreenWidthPx,
  linkStrengthFor,
  pointRadius,
  PLAYBACK_SOFT_ALPHA,
  PLAYBACK_SETTLE_RAMP_MS,
  PLAYBACK_SPAWN_VELOCITY_INHERIT,
  playbackAlphaScale,
  playbackReheatScale,
  playbackSettleScale,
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
    // Наполнение детального облачка (волна 25): пропорционально облачку.
    // Базовый/минимальный кегль — 12 (сетка 12…64 шаг 2), иконка — 0.4 высоты,
    // зона иконки — левая ¼ ширины, паддинги пропорциональны высоте (1/22, 2/22).
    assert.equal(CLOUD_FONT_PX, CLOUD_CHIP_FONT);
    assert.equal(CLOUD_FONT_PX, 12);
    assert.equal(CLOUD_FONT_MAX_PX, 64);
    assert.equal(CLOUD_FONT_STEP_PX, 2);
    assert.equal(CLOUD_ICON_ZONE_RATIO, 0.25);
    assert.equal(CLOUD_ICON_HEIGHT_RATIO, 0.4);
    assert.equal(CLOUD_TEXT_PAD_Y_RATIO, 1 / 22);
    assert.equal(CLOUD_TEXT_PAD_RIGHT_RATIO, 2 / 22);
    assert.equal(CLOUD_LINE_HEIGHT_RATIO, 1.25);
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

describe('linkArrowAlpha (стрелки направления связей, волна 18, ошибка 37f1b0c7)', () => {
  it('таблица ширин концов: ≥112 px полная, 48–112 затухание, ≤48 у любого конца — ноль', () => {
    // Таблица кейсов: [ширина источника px, ширина цели px, ожидаемая альфа].
    const table: ReadonlyArray<[string, number, number, number]> = [
      ['оба конца детальные (112 и 112)', CLOUD_FULL_MIN_PX, CLOUD_FULL_MIN_PX, 1],
      ['оба конца крупные (200 и 150)', 200, 150, 1],
      ['середина зоны у источника (80 и 200)', 80, 200, 0.5],
      ['середина зоны у цели (200 и 80)', 200, 80, 0.5],
      ['оба в зоне затухания — минимум (64 и 96)', 64, 96, 0.15625],
      ['оба в зоне затухания — минимум (96 и 64)', 96, 64, 0.15625],
      ['источник на пороге мини (48 и 200)', CLOUD_MINI_MAX_PX, 200, 0],
      ['цель на пороге мини (200 и 48)', 200, CLOUD_MINI_MAX_PX, 0],
      ['источник меньше порога мини (47 и 200)', 47, 200, 0],
      ['цель меньше порога мини (200 и 47)', 200, 47, 0],
      ['оба конца — мини (48 и 48)', CLOUD_MINI_MAX_PX, CLOUD_MINI_MAX_PX, 0],
      ['оба конца малы (30 и 30)', 30, 30, 0],
      ['нечисло у конца (NaN и 200)', Number.NaN, 200, 0],
    ];
    for (const [label, sourceWidth, targetWidth, expected] of table) {
      assert.ok(
        Math.abs(linkArrowAlpha(sourceWidth, targetWidth) - expected) < 1e-9,
        `${label}: альфа ${linkArrowAlpha(sourceWidth, targetWidth)} вместо ${expected}`,
      );
    }
  });

  it('монотонность по обоим концам, симметрия и границы [0, 1]', () => {
    let prevSource = 0;
    for (let w = 0; w <= 160; w += 4) {
      const a = linkArrowAlpha(w, 200);
      assert.ok(a >= prevSource - 1e-12, 'рост ширины источника не уменьшает альфу');
      assert.ok(a >= 0 && a <= 1);
      prevSource = a;
      let prevTarget = 0;
      for (let t = 0; t <= 160; t += 8) {
        const v = linkArrowAlpha(w, t);
        assert.ok(v >= prevTarget - 1e-12, 'рост ширины цели не уменьшает альфу');
        assert.ok(v >= 0 && v <= 1);
        prevTarget = v;
        assert.equal(v, linkArrowAlpha(t, w), 'альфа симметрична по концам');
      }
    }
  });

  it('подсветка не влияет: альфа — функция только ширин концов, без признака подсветки', () => {
    assert.equal(linkArrowAlpha.length, 2, 'у linkArrowAlpha ровно два аргумента — ширины концов');
    // Подсвеченная связь с теми же ширинами концов получает ту же альфу, что обычная.
    assert.equal(linkArrowAlpha(80, 120), linkArrowAlpha(80, 120));
    assert.equal(linkArrowAlpha(80, 120), 0.5);
    assert.equal(linkArrowAlpha(200, 48), 0);
  });
});

describe('cloudFillMetrics (волна 25: пропорциональное наполнение облачка)', () => {
  const fakeMeasure = (text: string, fontPx: number): number => text.length * 0.6 * fontPx;

  it('геометрия 112×44: зона иконки ¼, иконка 0.4h, паддинги от высоты, maxLines(12)=2', () => {
    const m = cloudFillMetrics(112, 44);
    assert.equal(m.w, 112);
    assert.equal(m.h, 44);
    assert.equal(m.iconZoneWidth, 28);
    assert.ok(Math.abs(m.iconSize - 17.6) < 1e-9);
    assert.equal(m.iconCenterX, -42);
    assert.ok(Math.abs(m.iconLeft - 5.2) < 1e-9);
    assert.equal(m.textLeft, -28);
    assert.equal(m.padRight, 4);
    assert.equal(m.padTop, 2);
    assert.equal(m.maxTextWidth, 80);
    assert.equal(m.fontPx, CLOUD_FONT_PX);
    assert.equal(m.fontPx, 12);
    assert.equal(m.lineHeight, 15);
    assert.equal(m.maxLines, 2);
    assert.deepEqual(m.lines, []);
    assert.equal(m.truncated, false);
  });

  it('геометрия 224×88: всё вдвое, зона текста уже прежней (160 вместо 192)', () => {
    const m = cloudFillMetrics(224, 88);
    assert.equal(m.iconZoneWidth, 56);
    assert.ok(Math.abs(m.iconSize - 35.2) < 1e-9);
    assert.equal(m.iconCenterX, -84);
    assert.ok(Math.abs(m.iconLeft - 10.4) < 1e-9);
    assert.equal(m.textLeft, -56);
    assert.equal(m.padRight, 8);
    assert.equal(m.padTop, 4);
    assert.equal(m.maxTextWidth, 160);
    assert.ok(m.maxTextWidth < 224 - 28 - 4, 'зона текста уже прежнего 192: иконка выросла');
    assert.equal(m.maxLines, 5, '88 px: (88 − 8)/15 = 5 строк');
    assert.equal(m.iconSize / m.h, 0.4);
    assert.equal(m.iconCenterX / m.w, -0.375, 'iconCenterX = −3w/8');
  });

  it('короткое имя: кегль растёт с облачком, на сетке 12..64 шаг 2, при 12 влезает', () => {
    const small = cloudFillMetrics(112, 44, 'Москва', fakeMeasure);
    const big = cloudFillMetrics(224, 88, 'Москва', fakeMeasure);
    assert.ok(small.fontPx > 12, 'кегль вырос с 12');
    assert.ok(small.fontPx <= CLOUD_FONT_MAX_PX);
    assert.equal((small.fontPx - CLOUD_FONT_PX) % CLOUD_FONT_STEP_PX, 0, 'кегль на сетке шага 2');
    assert.equal(small.truncated, false);
    assert.deepEqual(small.lines, ['Москва']);
    assert.equal(small.fontPx, 22, '112×44: «Москва» влезает до 22 px');
    assert.equal(big.fontPx, 44, '224×88: «Москва» влезает до 44 px');
    assert.ok(big.fontPx > small.fontPx, 'на большем зуме кегль больше');
    assert.equal(big.lineHeight, Math.round(big.fontPx * CLOUD_LINE_HEIGHT_RATIO));
    assert.equal(big.maxLines, 1, 'при 44 px в 88-px облачко влезает одна строка');
  });

  it('короткое имя на огромном облачке упирается в кап 64', () => {
    const huge = cloudFillMetrics(2000, 1000, 'Я', fakeMeasure);
    assert.equal(huge.fontPx, CLOUD_FONT_MAX_PX);
    assert.equal(huge.fontPx, 64);
    assert.equal(huge.truncated, false);
    assert.deepEqual(huge.lines, ['Я']);
    for (const f of [12, 14, 16, 18, 20, 22, 24]) {
      const m = cloudFillMetrics(200, 100 + f, 'Москва', fakeMeasure);
      assert.ok(m.fontPx >= CLOUD_FONT_PX && m.fontPx <= CLOUD_FONT_MAX_PX);
      assert.equal((m.fontPx - CLOUD_FONT_PX) % CLOUD_FONT_STEP_PX, 0);
    }
  });

  it('длинное имя при 112×44: 12 px, перенос с многоточием, truncated', () => {
    const title = 'Очень длинное название мысли для проверки переноса и многоточия';
    const m = cloudFillMetrics(112, 44, title, fakeMeasure);
    assert.equal(m.fontPx, 12);
    assert.equal(m.truncated, true);
    assert.ok(m.lines.length > 0 && m.lines.length <= m.maxLines, 'строк не больше maxLines(12)');
    assert.equal(m.lines.length, 2);
    assert.ok(m.lines[m.lines.length - 1]?.endsWith('…'), 'последняя строка с многоточием');
  });

  it('без меры/пустой title — 12 px и пустые строки; NaN/0 — геометрия нулей и maxLines=1', () => {
    const noMeasure = cloudFillMetrics(112, 44, 'Москва');
    assert.equal(noMeasure.fontPx, 12);
    assert.deepEqual(noMeasure.lines, []);
    assert.equal(noMeasure.truncated, false);
    assert.equal(noMeasure.iconZoneWidth, 28, 'геометрия считается и без меры');
    const blank = cloudFillMetrics(112, 44, '   ', fakeMeasure);
    assert.equal(blank.fontPx, 12);
    assert.deepEqual(blank.lines, []);
    assert.equal(blank.truncated, false);
    const zero = cloudFillMetrics(Number.NaN, 0, 'Москва', fakeMeasure);
    assert.equal(zero.w, 0);
    assert.equal(zero.h, 0);
    assert.equal(zero.iconZoneWidth, 0);
    assert.equal(zero.iconSize, 0);
    assert.equal(zero.maxTextWidth, 0);
    assert.equal(zero.padTop, 1);
    assert.equal(zero.padRight, 1);
    assert.equal(zero.maxLines, 1);
    assert.equal(zero.fontPx, 12);
    assert.deepEqual(zero.lines, []);
    assert.equal(cloudFillMetrics(60, 10).maxLines, 1, 'минимум одна строка при малой высоте');
  });
});

describe('linkScreenWidthPx (волна 25: толщина линии с капом по облачку)', () => {
  it('таблица: тонкая не меняется, толстая упирается в половину меньшей высоты, пол 1 px', () => {
    assert.equal(linkScreenWidthPx(6, 40, 40), 6, 'W=6 ≤ 20 — без капа');
    assert.equal(linkScreenWidthPx(30, 40, 60), 20, '30 > min(40,60)/2 = 20');
    assert.equal(linkScreenWidthPx(30, 22, 40), 11, '22/2 = 11 < 30');
    assert.equal(linkScreenWidthPx(5, 1, 40), 1, 'кап 0.5 < 1 — пол 1 px');
    assert.equal(linkScreenWidthPx(0.2, 40, 40), 1, 'base < 1 → 1');
  });

  it('симметрия по концам и монотонность по base; кап доминирует', () => {
    assert.equal(linkScreenWidthPx(30, 40, 60), linkScreenWidthPx(30, 60, 40));
    assert.ok(linkScreenWidthPx(10, 40, 40) < linkScreenWidthPx(20, 40, 40));
    assert.equal(linkScreenWidthPx(100, 40, 40), 20);
    assert.equal(linkScreenWidthPx(100, 40, 100), 20, 'кап — по меньшему концу');
    assert.equal(linkScreenWidthPx(30, 40, 100), 20, '40/2 = 20');
    assert.ok(
      linkScreenWidthPx(30, 20, 20) < linkScreenWidthPx(30, 40, 40),
      'рост высоты концов повышает кап',
    );
  });

  it('нечисловые/≤0 высоты концов отключают кап; нечисло/≤0 base → 1', () => {
    assert.equal(linkScreenWidthPx(12, Number.NaN, 40), 12);
    assert.equal(linkScreenWidthPx(12, 40, 0), 12);
    assert.equal(linkScreenWidthPx(12, -5, 40), 12);
    assert.equal(linkScreenWidthPx(Number.NaN, 40, 40), 1);
    assert.equal(linkScreenWidthPx(0, 40, 40), 1);
    assert.equal(linkScreenWidthPx(0.2, 1, 1), 1, 'пол 1 px сильнее капа 0.5');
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

describe('плавное воспроизведение: мягкий подогрев и спавн (ревизия 8)', () => {
  it('playbackAlphaScale: на паузе 1, при воспроизведении — доля PLAYBACK_SOFT_ALPHA (0 < доля < 0.3)', () => {
    assert.equal(playbackAlphaScale(false), 1);
    assert.equal(playbackAlphaScale(true), PLAYBACK_SOFT_ALPHA);
    assert.ok(PLAYBACK_SOFT_ALPHA > 0 && PLAYBACK_SOFT_ALPHA < 0.3);
    // Дозированный импульс в разы слабее полного alpha=1.
    assert.ok(playbackAlphaScale(true) <= 0.2);
  });

  it('playbackReheatScale: мягкий при неизменном большинстве, полный на паузе или когда новых не меньше половины', () => {
    assert.equal(playbackReheatScale(false, 100, 10), 1, 'пауза — штатный полный перегрев');
    assert.equal(
      playbackReheatScale(true, 100, 10),
      PLAYBACK_SOFT_ALPHA,
      'есть неизменное большинство — дозированный подогрев',
    );
    assert.equal(
      playbackReheatScale(true, 100, 0),
      PLAYBACK_SOFT_ALPHA,
      'одни связи/размеры без новых мыслей — тоже мягко',
    );
    assert.equal(
      playbackReheatScale(true, 2, 1),
      1,
      'новых не меньше половины — полный перегрев, чтобы новая сеть разложилась',
    );
    assert.equal(
      playbackReheatScale(true, 13, 12),
      1,
      'почти весь кадр новый (1 неизменная + 12 новых) — полный перегрев',
    );
    assert.equal(playbackReheatScale(true, 0, 0), 1, 'пустой кадр — полный');
    // Мягкий режим всегда слабее полного.
    assert.ok(playbackReheatScale(true, 10, 1) < playbackReheatScale(true, 10, 9));
  });

  it('playbackSettleScale: плавный возврат сил от мягкого коэффициента к 1 за PLAYBACK_SETTLE_RAMP_MS', () => {
    assert.ok(PLAYBACK_SETTLE_RAMP_MS > 0);
    assert.equal(playbackSettleScale(PLAYBACK_SOFT_ALPHA, 0), PLAYBACK_SOFT_ALPHA);
    assert.equal(playbackSettleScale(PLAYBACK_SOFT_ALPHA, PLAYBACK_SETTLE_RAMP_MS), 1);
    assert.equal(playbackSettleScale(PLAYBACK_SOFT_ALPHA, PLAYBACK_SETTLE_RAMP_MS + 100), 1);
    const mid = playbackSettleScale(PLAYBACK_SOFT_ALPHA, PLAYBACK_SETTLE_RAMP_MS / 2);
    assert.ok(mid > PLAYBACK_SOFT_ALPHA && mid < 1, 'середина рампы между мягким и полным');
    assert.ok(
      Math.abs(mid - (PLAYBACK_SOFT_ALPHA + (1 - PLAYBACK_SOFT_ALPHA) / 2)) < 1e-9,
      'рампа линейна',
    );
    assert.equal(playbackSettleScale(1, 100), 1, 'полный коэффициент не меняется');
    assert.equal(playbackSettleScale(Number.NaN, 100), 1, 'нечисловой вход — полный');
    assert.equal(playbackSettleScale(PLAYBACK_SOFT_ALPHA, 10, 0), 1, 'нулевая рампа — сразу полный');
    assert.equal(playbackSettleScale(PLAYBACK_SOFT_ALPHA, -5), PLAYBACK_SOFT_ALPHA);
  });

  it('cloudSpawnVelocity: средневзвешенная скорость видимых соседей × inherit', () => {
    assert.ok(PLAYBACK_SPAWN_VELOCITY_INHERIT > 0 && PLAYBACK_SPAWN_VELOCITY_INHERIT <= 1);
    assert.deepEqual(cloudSpawnVelocity([]), [0, 0], 'у одиночки скорости нет');
    const [vx, vy] = cloudSpawnVelocity([
      { vx: 2, vy: 0, weight: 1 },
      { vx: 0, vy: 4, weight: 3 },
    ]);
    // Средневзвешенная: (2*1 + 0*3)/4 = 0.5, (0*1 + 4*3)/4 = 3, × inherit 0.5.
    assert.ok(Math.abs(vx - 0.25) < 1e-9);
    assert.ok(Math.abs(vy - 1.5) < 1e-9);
    // Без веса — равный вклад; нечисловые скорости пропускаются.
    const [ex, ey] = cloudSpawnVelocity(
      [{ vx: 4, vy: 4 }, { vx: 0, vy: 0 }, { vx: Number.NaN, vy: 100 }],
      1,
    );
    assert.ok(Math.abs(ex - 2) < 1e-9);
    assert.ok(Math.abs(ey - 2) < 1e-9);
    // Нулевое наследование — покой.
    assert.deepEqual(cloudSpawnVelocity([{ vx: 10, vy: 10, weight: 2 }], 0), [0, 0]);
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

describe('волна 12: преддемонстрация новых мыслей и подсветка наведения', () => {
  it('цикл пачки: короткий показ 0.4 с на всех скоростях и заметный перелёт 0.3–0.8 с', () => {
    assert.equal(HOVER_HIGHLIGHT_DELAY_MS, 500);
    assert.equal(DEMO_CLOUD_WIDTH_PX, 120);
    assert.equal(DEMO_CLOUD_HEIGHT_PX, 44);
    assert.ok(DEMO_HOLD_MS >= 300 && DEMO_HOLD_MS <= 500, 'показ 0.3–0.5 с на всех скоростях');
    assert.equal(DEMO_HOLD_MS, 400);
    assert.equal(DEMO_FLIGHT_BASE_MS, 800);
    assert.equal(DEMO_FLIGHT_MIN_MS, 300);
    assert.equal(DEMO_FLIGHT_MAX_MS, 800);
    assert.equal(DEMO_STEP_MARGIN_MS, 40);
    assert.equal(DEMO_ICON_MIN_FLIGHT_MS, 500);
    assert.ok(DEMO_FLIGHT_LAND_FRACTION > 0.5 && DEMO_FLIGHT_LAND_FRACTION < 1);
    assert.equal(demoFlightMs(0.5), 800, 'медленная — заметный перелёт 0.8 с');
    assert.equal(demoFlightMs(1), 800);
    assert.ok(Math.abs(demoFlightMs(2) - 800 / Math.sqrt(2)) < 1e-9);
    assert.equal(demoFlightMs(10), 300, 'быстрая — короче, но не меньше 0.3 с');
    assert.equal(demoFlightMs(30), 300);
    assert.equal(demoFlightMs(0), 800, 'нулевая скорость — как 1 дн/с');
    assert.equal(demoFlightMs(Number.NaN), 800);
    assert.equal(demoShowIcons(demoFlightMs(0.5)), true);
    assert.equal(demoShowIcons(demoFlightMs(1)), true);
    assert.equal(demoShowIcons(demoFlightMs(2)), true);
    assert.equal(demoShowIcons(demoFlightMs(10)), false);
    assert.equal(demoShowIcons(demoFlightMs(30)), false);
    assert.equal(demoShowIcons(500), true);
    assert.equal(demoShowIcons(499), false);
    assert.equal(demoShowIcons(Number.NaN), false);
    // План цикла: показ всегда 400; перелёт усекается под следующий шаг, но не ниже 0.3 с.
    assert.deepEqual(demoPackSchedule(null, 1), { holdMs: 400, flightMs: 800 });
    assert.deepEqual(demoPackSchedule(3000, 1), { holdMs: 400, flightMs: 800 });
    assert.deepEqual(demoPackSchedule(1000, 1), { holdMs: 400, flightMs: 560 });
    assert.deepEqual(demoPackSchedule(900, 10), { holdMs: 400, flightMs: 300 });
    assert.deepEqual(demoPackSchedule(700, 0.5), { holdMs: 400, flightMs: 800 });
    assert.deepEqual(demoPackSchedule(0, 1), { holdMs: 400, flightMs: 800 });
  });

  it('фазы демо-слоя: показ hold → перелёт flow → done; плавность ease/lerp', () => {
    assert.deepEqual(demoPhaseAt(1000, 400, 800, 1300), { phase: 'hold', progress: 0 });
    assert.deepEqual(demoPhaseAt(1000, 400, 800, 1400), { phase: 'flow', progress: 0 });
    const mid = demoPhaseAt(1000, 400, 800, 1800);
    assert.equal(mid.phase, 'flow');
    assert.ok(Math.abs(mid.progress - 0.5) < 1e-9);
    const late = demoPhaseAt(1000, 400, 800, 2199);
    assert.equal(late.phase, 'flow');
    assert.ok(late.progress > 0.99 && late.progress < 1);
    assert.deepEqual(demoPhaseAt(1000, 400, 800, 2200), { phase: 'done', progress: 1 });
    assert.deepEqual(demoPhaseAt(1000, 400, 800, 9000), { phase: 'done', progress: 1 });
    // Нулевой/нечисловой hold — сразу перелёт (пауза не зависает).
    assert.equal(demoPhaseAt(0, 0, 800, 0).phase, 'flow');
    assert.equal(demoPhaseAt(0, Number.NaN, 800, 100).phase, 'flow');
    assert.equal(demoPhaseAt(0, 0, 800, 800).phase, 'done');
    assert.equal(demoPhaseAt(0, 0, Number.NaN, 300).phase, 'done', 'нечисловой перелёт — минимум 0.3 с');
    assert.equal(demoEase(0), 0);
    assert.equal(demoEase(1), 1);
    assert.equal(demoEase(0.5), 0.5);
    assert.ok(demoEase(0.25) < 0.25, 'smoothstep медленнее стартует');
    assert.equal(demoEase(-1), 0);
    assert.equal(demoEase(2), 1);
    assert.equal(demoEase(Number.NaN), 0);
    assert.equal(demoEase(Math.min(1, DEMO_FLIGHT_LAND_FRACTION / DEMO_FLIGHT_LAND_FRACTION)), 1, 'к доле посадки t = 1');
    assert.equal(demoLerp(10, 20, 0), 10);
    assert.equal(demoLerp(10, 20, 1), 20);
    assert.equal(demoLerp(10, 20, 0.25), 12.5);
  });

  it('раскладка пачки: сетка вокруг центра, без наложений, не выходит за холст, обходит занятые', () => {
    const width = 800;
    const height = 600;
    const five = demoPackLayout(5, { width, height });
    assert.equal(five.slots.length, 5);
    assert.equal(five.width, DEMO_CLOUD_WIDTH_PX);
    assert.equal(five.height, DEMO_CLOUD_HEIGHT_PX);
    assert.equal(five.scale, 1);
    assert.deepEqual(five.slots[0], { x: width / 2, y: height / 2 }, 'центр пачки — центр холста');
    for (let i = 0; i < five.slots.length; i += 1) {
      const a = five.slots[i]!;
      assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
      assert.ok(a.x - five.width / 2 >= DEMO_PACK_MARGIN_PX - 1e-6, 'слева в поле');
      assert.ok(a.x + five.width / 2 <= width - DEMO_PACK_MARGIN_PX + 1e-6, 'справа в поле');
      assert.ok(a.y - five.height / 2 >= DEMO_PACK_MARGIN_PX - 1e-6, 'сверху в поле');
      assert.ok(a.y + five.height / 2 <= height - DEMO_PACK_MARGIN_PX + 1e-6, 'снизу в поле');
      for (let j = i + 1; j < five.slots.length; j += 1) {
        const b = five.slots[j]!;
        const apartX = Math.abs(a.x - b.x) >= five.width + DEMO_PACK_GAP_PX - 1e-6;
        const apartY = Math.abs(a.y - b.y) >= five.height + DEMO_PACK_GAP_PX - 1e-6;
        assert.ok(apartX || apartY, 'облачка пачки не накладываются');
      }
    }
    // Занятое облачко в центре — пачка обходит его, ближайший свободный слот рядом.
    const occupied = [{ x: width / 2, y: height / 2, width: 120, height: 44 }];
    const one = demoPackLayout(1, { width, height, occupied });
    assert.equal(one.slots.length, 1);
    const slot = one.slots[0]!;
    assert.ok(
      Math.abs(slot.x - width / 2) >= (120 + one.width) / 2 + DEMO_PACK_GAP_PX - 1e-6 ||
        Math.abs(slot.y - height / 2) >= (44 + one.height) / 2 + DEMO_PACK_GAP_PX - 1e-6,
      'свободный слот не пересекает занятое демо-облачко',
    );
    // Маленький холст: пачка уменьшается равномерно, но остаётся в границах и в поле.
    const small = demoPackLayout(2, { width: 300, height: 200 });
    assert.equal(small.slots.length, 2);
    assert.ok(small.scale < 1 && small.scale >= DEMO_PACK_MIN_SCALE);
    assert.equal(small.width, Math.round(DEMO_CLOUD_WIDTH_PX * small.scale));
    assert.equal(small.height, Math.round(DEMO_CLOUD_HEIGHT_PX * small.scale));
    for (const s of small.slots) {
      assert.ok(s.x - small.width / 2 >= DEMO_PACK_MARGIN_PX - 1e-6);
      assert.ok(s.x + small.width / 2 <= 300 - DEMO_PACK_MARGIN_PX + 1e-6);
      assert.ok(s.y - small.height / 2 >= DEMO_PACK_MARGIN_PX - 1e-6);
      assert.ok(s.y + small.height / 2 <= 200 - DEMO_PACK_MARGIN_PX + 1e-6);
    }
    // Переполнение: десятки-сотни мыслей на малом холсте не вылезают за границы.
    const many = demoPackLayout(200, { width: 300, height: 200 });
    assert.equal(many.slots.length, 200);
    assert.equal(many.scale, DEMO_PACK_MIN_SCALE);
    for (const s of many.slots) {
      assert.ok(s.x - many.width / 2 >= DEMO_PACK_MARGIN_PX - 1e-6);
      assert.ok(s.x + many.width / 2 <= 300 - DEMO_PACK_MARGIN_PX + 1e-6);
      assert.ok(s.y - many.height / 2 >= DEMO_PACK_MARGIN_PX - 1e-6);
      assert.ok(s.y + many.height / 2 <= 200 - DEMO_PACK_MARGIN_PX + 1e-6);
    }
    assert.deepEqual(demoPackLayout(0, { width, height }).slots, []);
    assert.deepEqual(demoPackLayout(-1, { width, height }).slots, []);
  });

  it('подсветка наведения: ожидание 0.5 с, смена/уход сбрасывают, Ctrl и воспроизведение блокируют мысль', () => {
    assert.deepEqual(IDLE_HOVER_HIGHLIGHT, { pending: null, active: null });
    const link = { kind: 'link' as const, id: 'L1' };
    const node = { kind: 'node' as const, id: 'T1' };
    const pendingLink = hoverHighlightHover(IDLE_HOVER_HIGHLIGHT, link, false, false);
    assert.deepEqual(pendingLink, { pending: link, active: null });
    assert.equal(hoverHighlightHover(pendingLink, link, false, false), pendingLink, 'та же цель — таймер не перезапускается');
    const activeLink = hoverHighlightActivate(pendingLink, link);
    assert.deepEqual(activeLink, { pending: null, active: link });
    assert.equal(hoverHighlightActivate(pendingLink, node), pendingLink, 'чужая цель не активируется');
    assert.deepEqual(hoverHighlightHover(activeLink, null, false, false), IDLE_HOVER_HIGHLIGHT, 'уход курсора гасит');
    assert.deepEqual(hoverHighlightHover(activeLink, link, true, false), IDLE_HOVER_HIGHLIGHT, 'воспроизведение блокирует');
    assert.equal(
      hoverHighlightHover(IDLE_HOVER_HIGHLIGHT, link, false, true).pending,
      link,
      'Ctrl не мешает подсветке связи',
    );
    assert.deepEqual(
      hoverHighlightHover(IDLE_HOVER_HIGHLIGHT, node, false, true),
      IDLE_HOVER_HIGHLIGHT,
      'Ctrl над мыслью — предпросмотр, подсветка соседей не включается',
    );
    const pendingNode = hoverHighlightHover(IDLE_HOVER_HIGHLIGHT, node, false, false);
    assert.deepEqual(pendingNode, { pending: node, active: null });
    const activeNode = hoverHighlightActivate(pendingNode, node);
    assert.deepEqual(activeNode, { pending: null, active: node });
    assert.deepEqual(hoverHighlightModifiers(activeNode, node, false, true), IDLE_HOVER_HIGHLIGHT, 'зажатый Ctrl гасит соседей');
    assert.deepEqual(
      hoverHighlightModifiers(IDLE_HOVER_HIGHLIGHT, node, false, false),
      pendingNode,
      'отпущенный Ctrl возвращает ожидание',
    );
    assert.equal(hoverHighlightModifiers(activeNode, node, false, false), activeNode);
    assert.deepEqual(hoverHighlightModifiers(activeNode, null, false, false), IDLE_HOVER_HIGHLIGHT);
    assert.deepEqual(hoverHighlightModifiers(activeNode, node, true, false), IDLE_HOVER_HIGHLIGHT);
  });
});

describe('волна 16: раскладка имён над мини-облачками по размеру облачка (24bd993c)', () => {
  /** Кандидат раскладки с разумными умолчаниями (мини-облачко в кадре). */
  function candidate(over: Partial<CloudNameCandidate> = {}): CloudNameCandidate {
    return {
      id: 'a',
      degree: 1,
      screenX: 100,
      screenY: 100,
      screenWidth: 40,
      screenHeight: 22,
      detail: 0,
      inactive: false,
      hovered: false,
      open: false,
      inView: true,
      hasTitle: true,
      nameWidth: 40,
      ...over,
    };
  }
  function layout(
    candidates: readonly CloudNameCandidate[],
    over: Partial<{
      minNameWidthPx: number;
      selectionActive: boolean;
      cloudMode: 'clouds' | 'points' | 'none';
      nameHeight: number;
      gapPx: number;
    }> = {},
  ): Map<string, CloudNameLayoutEntry> {
    return layoutCloudNames({
      candidates,
      minNameWidthPx: 24,
      selectionActive: false,
      cloudMode: 'clouds',
      nameHeight: CLOUD_NAME_HEIGHT_PX,
      gapPx: CLOUD_NAME_GAP_PX,
      ...over,
    });
  }
  function stabilize(
    candidates: readonly CloudNameCandidate[],
    previous: ReadonlyMap<string, CloudNameLayoutEntry> | null,
    over: Partial<{
      minNameWidthPx: number;
      selectionActive: boolean;
      cloudMode: 'clouds' | 'points' | 'none';
      nameHeight: number;
      gapPx: number;
      marginPx: number;
    }> = {},
  ): Map<string, CloudNameLayoutEntry> {
    return stabilizeCloudNameLayout({
      candidates,
      minNameWidthPx: 24,
      selectionActive: false,
      cloudMode: 'clouds',
      nameHeight: CLOUD_NAME_HEIGHT_PX,
      gapPx: CLOUD_NAME_GAP_PX,
      previous,
      ...over,
    });
  }
  function layoutInput(
    candidates: readonly CloudNameCandidate[],
    over: Partial<CloudNameLayoutInput> = {},
  ): CloudNameLayoutInput {
    return {
      candidates,
      minNameWidthPx: 24,
      selectionActive: false,
      cloudMode: 'clouds',
      nameHeight: CLOUD_NAME_HEIGHT_PX,
      gapPx: CLOUD_NAME_GAP_PX,
      ...over,
    };
  }
  const adapterContext = {
    cameraX: 0,
    cameraY: 0,
    scale: 1,
    hoveredId: null as string | null,
    openId: null as string | null,
    dragActive: false,
    maxNameWidthPx: 160,
  };

  it('константы раскладки: кегль 11, зазор 2, высота прямоугольника 13', () => {
    assert.equal(CLOUD_NAME_FONT_PX, 11);
    assert.equal(CLOUD_NAME_GAP_PX, 2);
    assert.equal(CLOUD_NAME_HEIGHT_PX, 13);
  });

  it('предикат видимости: частично видимый считается; вне холста — нет; неизвестный холст — видим', () => {
    const W = 200;
    const H = 100;
    // Целиком внутри и частично внутри (силуэт пересекает холст).
    assert.equal(cloudSilhouetteInView(100, 50, 40, 22, W, H), true);
    assert.equal(cloudSilhouetteInView(-5, 50, 40, 22, W, H), true, 'левый край частично видим');
    assert.equal(cloudSilhouetteInView(205, 50, 40, 22, W, H), true, 'правый край частично видим');
    assert.equal(cloudSilhouetteInView(100, -3, 40, 22, W, H), true, 'верх частично видим');
    assert.equal(cloudSilhouetteInView(100, 102, 40, 22, W, H), true, 'низ частично видим');
    // Касание границы холста — уже видимость.
    assert.equal(cloudSilhouetteInView(-20, 50, 40, 22, W, H), true, 'касание левой границы');
    assert.equal(cloudSilhouetteInView(220, 50, 40, 22, W, H), true, 'касание правой границы');
    assert.equal(cloudSilhouetteInView(100, -11, 40, 22, W, H), true, 'касание верхней границы');
    assert.equal(cloudSilhouetteInView(100, 111, 40, 22, W, H), true, 'касание нижней границы');
    // Полностью вне холста.
    assert.equal(cloudSilhouetteInView(-21, 50, 40, 22, W, H), false, 'левее холста');
    assert.equal(cloudSilhouetteInView(221, 50, 40, 22, W, H), false, 'правее холста');
    assert.equal(cloudSilhouetteInView(100, -12, 40, 22, W, H), false, 'выше холста');
    assert.equal(cloudSilhouetteInView(100, 112, 40, 22, W, H), false, 'ниже холста');
    // Точка (нулевой силуэт) и углы.
    assert.equal(cloudSilhouetteInView(0, 0, 0, 0, W, H), true, 'точка в углу холста');
    assert.equal(cloudSilhouetteInView(-0.5, 50, 0, 0, W, H), false, 'точка вне холста');
    // Неизвестный размер холста (0×0) — считать видимой, не подавлять.
    assert.equal(cloudSilhouetteInView(10_000, 10_000, 40, 22, 0, 0), true);
    assert.equal(cloudSilhouetteInView(-500, -500, 40, 22, 0, 100), true);
    assert.equal(cloudSilhouetteInView(-500, -500, 40, 22, 200, 0), true);
    // Нечисловые координаты при известном холсте — не видима.
    assert.equal(cloudSilhouetteInView(Number.NaN, 50, 40, 22, W, H), false);
  });

  it('прямоугольник имени: центр по облачку, зазор 2 px, высота 13; под облачком — зеркально', () => {
    const c = candidate({ nameWidth: 60, screenWidth: 40, screenHeight: 22 });
    assert.deepEqual(cloudNameRect(c, 'above'), { left: 70, top: 74, width: 60, height: 13 });
    assert.deepEqual(cloudNameRect(c, 'below'), { left: 70, top: 113, width: 60, height: 13 });
    assert.deepEqual(cloudNameRect(c, 'above', 20, 5), { left: 70, top: 64, width: 60, height: 20 });
    assert.deepEqual(cloudNameRect(c, 'below', 20, 5), { left: 70, top: 116, width: 60, height: 20 });
  });

  it('пересечение прямоугольников: касание сторон — не пересечение', () => {
    const a = { left: 0, top: 0, width: 10, height: 10 };
    assert.equal(cloudNameRectsOverlap(a, { left: 10, top: 0, width: 10, height: 10 }), false, 'касание справа');
    assert.equal(cloudNameRectsOverlap(a, { left: 0, top: 10, width: 10, height: 10 }), false, 'касание снизу');
    assert.equal(cloudNameRectsOverlap(a, { left: 9, top: 0, width: 10, height: 10 }), true, 'пересечение по x');
    assert.equal(cloudNameRectsOverlap(a, { left: 0, top: 9, width: 10, height: 10 }), true, 'пересечение по y');
    assert.equal(cloudNameRectsOverlap(a, { left: 5, top: 5, width: 10, height: 10 }), true, 'угол внутри');
  });

  it('порядок: вес по убыванию, при равенстве — id мысли по возрастанию', () => {
    const list = [
      candidate({ id: 'b', degree: 2 }),
      candidate({ id: 'a', degree: 2 }),
      candidate({ id: 'c', degree: 10 }),
      candidate({ id: 'd', degree: 0 }),
    ];
    list.sort(cloudNameOrder);
    assert.deepEqual(
      list.map((item) => item.id),
      ['c', 'a', 'b', 'd'],
    );
  });

  it('группа «всегда с именем»: наведение, открытая мысль, активный отбор — только активные', () => {
    assert.equal(cloudNameAlways(candidate(), false), false);
    assert.equal(cloudNameAlways(candidate({ hovered: true }), false), true);
    assert.equal(cloudNameAlways(candidate({ open: true }), false), true);
    assert.equal(cloudNameAlways(candidate(), true), true);
    assert.equal(cloudNameAlways(candidate({ inactive: true }), true), false, 'неактивная при отборе — не всегда');
    assert.equal(cloudNameAlways(candidate({ hovered: true, inactive: true }), false), true);
    assert.equal(cloudNameAlways(candidate({ open: true, inactive: true }), false), true);
  });

  it('режим точек и пустой кадр: имён нет', () => {
    for (const cloudMode of ['points', 'none'] as const) {
      const result = layout([candidate({ id: 'x' })], { cloudMode });
      assert.deepEqual(result.get('x'), { shown: false, placement: 'none', reason: null });
    }
  });

  it('видимость и заголовок: вне кадра или пустое имя — не рисуется без причины', () => {
    const result = layout([
      candidate({ id: 'off', inView: false }),
      candidate({ id: 'blank', hasTitle: false }),
      candidate({ id: 'zero', nameWidth: 0 }),
    ]);
    assert.deepEqual(result.get('off'), { shown: false, placement: 'none', reason: null });
    assert.deepEqual(result.get('blank'), { shown: false, placement: 'none', reason: null });
    assert.deepEqual(result.get('zero'), { shown: false, placement: 'none', reason: null });
  });

  it('размер: порог настройки — экранная ширина облачка; детальное облачко даёт size', () => {
    const res = layout([
      candidate({ id: 'small', screenX: 100, screenWidth: 23 }),
      candidate({ id: 'edge', screenX: 300, screenWidth: 24 }),
      candidate({ id: 'wide', screenX: 500, screenWidth: 60 }),
      candidate({ id: 'full', screenX: 700, screenWidth: 112, detail: 1 }),
      candidate({ id: 'almost', screenX: 900, screenWidth: 120, detail: 0.98 }),
    ]);
    assert.deepEqual(res.get('small'), { shown: false, placement: 'none', reason: 'size' });
    assert.deepEqual(res.get('edge'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('full'), { shown: false, placement: 'none', reason: 'size' });
    assert.deepEqual(res.get('almost'), { shown: true, placement: 'above', reason: null });
    // Порог — из настройки: 60 px при 40 не показано, при 50 — показано.
    const narrow = layout([candidate({ id: 'n', screenWidth: 40 })], { minNameWidthPx: 50 });
    assert.deepEqual(narrow.get('n'), { shown: false, placement: 'none', reason: 'size' });
    const wide = layout([candidate({ id: 'w', screenWidth: 40 })], { minNameWidthPx: 40 });
    assert.deepEqual(wide.get('w'), { shown: true, placement: 'above', reason: null });
    // 112 — имена над мини-облачками выключены: даже широкое мини-облачко без имени.
    const off = layout([candidate({ id: 'o', screenWidth: 111 })], { minNameWidthPx: 112 });
    assert.deepEqual(off.get('o'), { shown: false, placement: 'none', reason: 'size' });
  });

  it('неактивная: без имени (inactive), кроме наведения, открытой и отбора активных', () => {
    const res = layout([
      candidate({ id: 'plain', inactive: true }),
      candidate({ id: 'hover', inactive: true, hovered: true }),
      candidate({ id: 'open', inactive: true, open: true }),
      candidate({ id: 'sel', inactive: true }),
      candidate({ id: 'selActive' }),
    ], { selectionActive: true });
    assert.deepEqual(res.get('plain'), { shown: false, placement: 'none', reason: 'inactive' });
    assert.deepEqual(res.get('hover'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('open'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('sel'), { shown: false, placement: 'none', reason: 'inactive' });
    assert.deepEqual(res.get('selActive'), { shown: true, placement: 'above', reason: null });
  });

  it('наведение и малый размер: «всегда» игнорирует порог размера, но не детальное облачко', () => {
    const res = layout([
      candidate({ id: 'h', screenWidth: 10, hovered: true }),
      candidate({ id: 'hd', screenWidth: 120, detail: 1, hovered: true }),
    ]);
    assert.deepEqual(res.get('h'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('hd'), { shown: false, placement: 'none', reason: 'size' });
  });

  it('без перекрытий: вес выше — сверху, второй — снизу, третий в той же точке — collision', () => {
    const res = layout([
      candidate({ id: 'low', degree: 1 }),
      candidate({ id: 'high', degree: 5 }),
      candidate({ id: 'mid', degree: 3 }),
    ]);
    assert.deepEqual(res.get('high'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('mid'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(res.get('low'), { shown: false, placement: 'none', reason: 'collision' });
  });

  it('порядок входа не влияет на раскладку: при равном весе решает id', () => {
    const forward = layout([
      candidate({ id: 'a', degree: 2 }),
      candidate({ id: 'b', degree: 2 }),
    ]);
    const backward = layout([
      candidate({ id: 'b', degree: 2 }),
      candidate({ id: 'a', degree: 2 }),
    ]);
    assert.deepEqual(forward.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(forward.get('b'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(backward.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(backward.get('b'), { shown: true, placement: 'below', reason: null });
  });

  it('силуэты облачков не занимают место: перекрытие силуэтов не мешает именам', () => {
    // Центры в 30 px, облачка 40×22 перекрываются, имена шириной 20 не пересекаются.
    const res = layout([
      candidate({ id: 'a', screenX: 100, nameWidth: 20 }),
      candidate({ id: 'b', screenX: 130, nameWidth: 20 }),
    ]);
    assert.deepEqual(res.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('b'), { shown: true, placement: 'above', reason: null });
  });

  it('прямоугольники «всегда» заняты: следующий кандидат уходит под облачко или в collision', () => {
    const res = layout([
      candidate({ id: 'hub', degree: 50, screenX: 100, nameWidth: 80 }),
      candidate({ id: 'open', open: true, screenX: 100, nameWidth: 80 }),
      candidate({ id: 'next', degree: 10, screenX: 100, nameWidth: 80 }),
    ]);
    assert.deepEqual(res.get('open'), { shown: true, placement: 'above', reason: null });
    // Верх занят «open», низ свободен — strong-кандидат рисуется снизу.
    assert.deepEqual(res.get('hub'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(res.get('next'), { shown: false, placement: 'none', reason: 'collision' });
  });

  it('«всегда» перекрываются допустимо: наведённая и открытая в одной точке — обе сверху', () => {
    const res = layout([
      candidate({ id: 'hover', hovered: true, screenX: 100, nameWidth: 80 }),
      candidate({ id: 'open', open: true, screenX: 100, nameWidth: 80 }),
    ]);
    assert.deepEqual(res.get('hover'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('open'), { shown: true, placement: 'above', reason: null });
  });

  it('наведённая мысль при занятых местах: «всегда», перекрытия допустимы', () => {
    const res = layout([
      candidate({ id: 'open', open: true, screenX: 100, nameWidth: 80 }),
      candidate({ id: 'below', degree: 5, screenX: 100, nameWidth: 80 }),
      candidate({ id: 'hover', hovered: true, degree: 0, screenX: 100, nameWidth: 80 }),
    ]);
    assert.deepEqual(res.get('open'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('below'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(res.get('hover'), { shown: true, placement: 'above', reason: null });
  });

  it('отбор снимает порог размера для видимых активных мыслей', () => {
    const res = layout([
      candidate({ id: 'a', screenWidth: 8 }),
      candidate({ id: 'i', screenWidth: 8, inactive: true }),
    ], { selectionActive: true });
    assert.deepEqual(res.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('i'), { shown: false, placement: 'none', reason: 'inactive' });
  });

  it('стабильность имён (ревизия 12): дебаунс 150 мс, запас 12 px, порог движения 0.05 px, допуска перекрытия нет', () => {
    assert.equal(CLOUD_NAME_LAYOUT_DEBOUNCE_MS, 150);
    assert.equal(CLOUD_NAME_LAYOUT_MARGIN_PX, 12);
    assert.equal(CLOUD_NAME_LAYOUT_MOTION_EPS_PX, 0.05);
  });

  it('стабилизация без предыдущей раскладки равна точной layoutCloudNames', () => {
    const candidates = [
      candidate({ id: 'a', degree: 5, screenX: 100 }),
      candidate({ id: 'b', degree: 1, screenX: 141 }),
      candidate({ id: 'open', open: true, screenX: 100 }),
    ];
    assert.deepEqual(stabilize(candidates, null), layout(candidates));
  });

  it('показанное имя держит прежнюю сторону при нулевом перекрытии', () => {
    const candidates = [
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 300, nameWidth: 40 }),
    ];
    const previous = new Map<string, CloudNameLayoutEntry>([
      ['a', { shown: true, placement: 'below', reason: null }],
      ['b', { shown: true, placement: 'above', reason: null }],
    ]);
    const res = stabilize(candidates, previous);
    assert.deepEqual(res.get('a'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(res.get('b'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(layout(candidates).get('a'), { shown: true, placement: 'above', reason: null });
    assert.equal(
      cloudNameRectsOverlap(
        cloudNameRect(candidates[0]!, 'below'),
        cloudNameRect(candidates[1]!, 'above'),
      ),
      false,
    );
  });

  it('один проход по весу: тяжёлое новое имя отбирает сторону у лёгкого удерживаемого', () => {
    const candidates = [
      candidate({ id: 'light', degree: 1, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'heavy', degree: 10, screenX: 100, nameWidth: 40 }),
    ];
    // Лёгкое показано сверху, тяжёлое ранее подавлено; один проход по весу
    // ставит тяжёлое сверху, лёгкое уступает и уходит вниз (не наоборот).
    const previous = new Map<string, CloudNameLayoutEntry>([
      ['light', { shown: true, placement: 'above', reason: null }],
      ['heavy', { shown: false, placement: 'none', reason: 'collision' }],
    ]);
    const res = stabilize(candidates, previous);
    assert.deepEqual(res.get('heavy'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('light'), { shown: true, placement: 'below', reason: null });
  });

  it('тяжёлое новое имя при занятых сторонах вытесняет лёгкое удерживаемое в collision', () => {
    const candidates = [
      candidate({ id: 'open', open: true, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'high', degree: 10, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'mid', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'light', degree: 1, screenX: 100, nameWidth: 40 }),
    ];
    const previous = new Map<string, CloudNameLayoutEntry>([
      ['high', { shown: true, placement: 'below', reason: null }],
      ['mid', { shown: false, placement: 'none', reason: 'collision' }],
      ['light', { shown: true, placement: 'below', reason: null }],
    ]);
    const res = stabilize(candidates, previous);
    assert.deepEqual(res.get('open'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('high'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(res.get('mid'), { shown: false, placement: 'none', reason: 'collision' });
    assert.deepEqual(res.get('light'), { shown: false, placement: 'none', reason: 'collision' });
  });

  it('показанное имя при конфликте пробует другую сторону, затем collision — без перекрытий', () => {
    const candidates = [
      candidate({ id: 'high', degree: 10, screenX: 110, nameWidth: 40 }),
      candidate({ id: 'low', degree: 1, screenX: 100, nameWidth: 40 }),
    ];
    const previous = new Map<string, CloudNameLayoutEntry>([
      ['high', { shown: true, placement: 'above', reason: null }],
      ['low', { shown: true, placement: 'above', reason: null }],
    ]);
    const res = stabilize(candidates, previous);
    assert.deepEqual(res.get('high'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(res.get('low'), { shown: true, placement: 'below', reason: null });

    const blocked = [
      candidate({ id: 'open', open: true, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'high', degree: 10, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'low', degree: 1, screenX: 100, nameWidth: 40 }),
    ];
    const previousBlocked = new Map<string, CloudNameLayoutEntry>([
      ['high', { shown: true, placement: 'below', reason: null }],
      ['low', { shown: true, placement: 'below', reason: null }],
    ]);
    const resBlocked = stabilize(blocked, previousBlocked);
    assert.deepEqual(resBlocked.get('open'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(resBlocked.get('high'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(resBlocked.get('low'), { shown: false, placement: 'none', reason: 'collision' });
  });

  it('подавленное имя включается только с запасом 12 px от размещённых; размещённый прямоугольник без запаса', () => {
    // C (вес 7) держит «below» в x=100, A (вес 5) — «above»; прямоугольник
    // [80, 120]. B с центром 151 — зазор 11 px к A и C (точная раскладка
    // показывает обоих, но запаса 12 px нет), с центром 152 — зазор 12 px (запас
    // соблюдён, касание сторон — не пересечение).
    const tight = [
      candidate({ id: 'c', degree: 7, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 151, nameWidth: 40 }),
    ];
    const suppressed: ReadonlyMap<string, CloudNameLayoutEntry> = new Map([
      ['c', { shown: true, placement: 'below', reason: null }],
      ['a', { shown: true, placement: 'above', reason: null }],
      ['b', { shown: false, placement: 'none', reason: 'collision' }],
    ]);
    assert.deepEqual(layout(tight).get('b'), { shown: true, placement: 'above', reason: null });
    const blocked = stabilize(tight, suppressed);
    assert.deepEqual(blocked.get('c'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(blocked.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(blocked.get('b'), {
      shown: false,
      placement: 'none',
      reason: 'collision',
    });
    const withGap = [
      candidate({ id: 'c', degree: 7, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 152, nameWidth: 40 }),
    ];
    assert.deepEqual(stabilize(withGap, suppressed).get('b'), {
      shown: true,
      placement: 'above',
      reason: null,
    });
  });

  it('стабилизированная раскладка не даёт перекрытий показанных имён', () => {
    const candidates = Array.from({ length: 12 }, (_, i) =>
      candidate({
        id: `n${String(i).padStart(2, '0')}`,
        degree: 12 - i,
        screenX: 100 + (i % 4) * 37,
        screenY: 100 + Math.floor(i / 4) * 23,
        nameWidth: 50,
      }),
    );
    const first = stabilize(candidates, null);
    const second = stabilize(candidates, first);
    for (const map of [first, second]) {
      const shown = candidates.filter((c) => map.get(c.id)?.shown === true);
      for (let i = 0; i < shown.length; i += 1) {
        for (let j = i + 1; j < shown.length; j += 1) {
          const a = shown[i];
          const b = shown[j];
          if (a === undefined || b === undefined) continue;
          const pa = map.get(a.id)?.placement;
          const pb = map.get(b.id)?.placement;
          if ((pa !== 'above' && pa !== 'below') || (pb !== 'above' && pb !== 'below')) continue;
          if (a.id === b.id) continue;
          const ra = cloudNameRect(a, pa);
          const rb = cloudNameRect(b, pb);
          const alwaysOverlapAllowed =
            cloudNameAlways(a, false) && cloudNameAlways(b, false);
          if (!alwaysOverlapAllowed) {
            assert.equal(cloudNameRectsOverlap(ra, rb), false, `${a.id} и ${b.id} перекрываются`);
          }
        }
      }
    }
  });

  it('свойство: на случайных наборах 300 кандидатов размещённые имена не перекрываются', () => {
    const mulberry32 = (seed: number): (() => number) => {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    for (let seed = 1; seed <= 6; seed += 1) {
      const rnd = mulberry32(seed * 7919);
      const candidates: CloudNameCandidate[] = Array.from({ length: 300 }, (_, i) => {
        const screenX = Math.round(rnd() * 1800 * 10) / 10;
        const screenY = Math.round(rnd() * 1000 * 10) / 10;
        const pick = rnd();
        return candidate({
          id: `r${String(i).padStart(3, '0')}`,
          degree: Math.floor(rnd() * 25),
          screenX,
          screenY,
          screenWidth: 40,
          screenHeight: 22,
          nameWidth: Math.round((16 + rnd() * 120) * 10) / 10,
          inactive: pick < 0.08,
          hovered: pick >= 0.08 && pick < 0.1,
          open: pick >= 0.1 && pick < 0.115,
        });
      });
      const exact = layout(candidates);
      const chained = stabilize(candidates, exact);
      const randomizedPrev = new Map<string, CloudNameLayoutEntry>();
      for (const c of candidates) {
        const roll = rnd();
        if (roll < 0.3) {
          randomizedPrev.set(c.id, {
            shown: roll < 0.2,
            placement: roll < 0.08 ? 'above' : roll < 0.2 ? 'below' : 'none',
            reason: roll < 0.2 ? null : 'collision',
          });
        }
      }
      const fromRandom = stabilize(candidates, randomizedPrev);
      for (const [label, map] of [
        ['exact', exact],
        ['chained', chained],
        ['random-prev', fromRandom],
      ] as const) {
        assert.deepEqual(stabilize(candidates, null), exact, `${label}: previous=null не равен точной`);
        const shown = candidates.filter((c) => map.get(c.id)?.shown === true);
        for (let i = 0; i < shown.length; i += 1) {
          for (let j = i + 1; j < shown.length; j += 1) {
            const a = shown[i]!;
            const b = shown[j]!;
            const pa = map.get(a.id)?.placement;
            const pb = map.get(b.id)?.placement;
            if ((pa !== 'above' && pa !== 'below') || (pb !== 'above' && pb !== 'below')) continue;
            if (cloudNameAlways(a, false) && cloudNameAlways(b, false)) continue;
            assert.equal(
              cloudNameRectsOverlap(
                cloudNameRect(a, pa),
                cloudNameRect(b, pb),
              ),
              false,
              `seed ${seed} (${label}): ${a.id} и ${b.id} перекрываются`,
            );
          }
        }
      }
    }
  });

  it('адаптер: в движении гистерезис только запасом и без перекрытий; в покое — точная раскладка', () => {
    const initial = [
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 200, nameWidth: 40 }),
    ];
    const s0 = advanceCloudNameLayout(null, layoutInput(initial), adapterContext, 1000);
    assert.deepEqual(s0.layout, layout(initial));
    assert.equal(s0.hysteresisActive, false);

    // Движение без жеста: b наезжает на a сверху; строгое пересечение недопустимо,
    // лёгкое b уступает и уходит вниз; новое свободное имя n включается с запасом
    // при пересчёте через окно дебаунса.
    const moved = [
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 105, nameWidth: 40 }),
      candidate({ id: 'n', degree: 1, screenX: 400, nameWidth: 40 }),
    ];
    const s1 = advanceCloudNameLayout(s0, layoutInput(moved), adapterContext, 1150);
    assert.equal(s1.hysteresisActive, true);
    assert.deepEqual(s1.layout.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(s1.layout.get('b'), { shown: true, placement: 'below', reason: null });
    assert.deepEqual(s1.layout.get('n'), { shown: true, placement: 'above', reason: null });
    assert.equal(
      cloudNameRectsOverlap(
        cloudNameRect(moved[0]!, 'above'),
        cloudNameRect(moved[1]!, 'below'),
      ),
      false,
    );

    // Покой (та же геометрия после окна дебаунса): точная раскладка без гистерезиса.
    const s2 = advanceCloudNameLayout(s1, layoutInput(moved), adapterContext, 1300);
    assert.equal(s2.hysteresisActive, false);
    assert.deepEqual(s2.layout, layout(moved));
  });

  it('адаптер: внутри окна дебаунса при возникшем перекрытии пересчитывает немедленно', () => {
    const initial = [
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 300, nameWidth: 40 }),
    ];
    const s0 = advanceCloudNameLayout(null, layoutInput(initial), adapterContext, 1000);
    assert.deepEqual(s0.layout.get('b'), { shown: true, placement: 'above', reason: null });

    const overlapped = [
      candidate({ id: 'a', degree: 5, screenX: 100, nameWidth: 40 }),
      candidate({ id: 'b', degree: 1, screenX: 105, nameWidth: 40 }),
    ];
    const s1 = advanceCloudNameLayout(s0, layoutInput(overlapped), adapterContext, 1050);
    assert.notEqual(s1, s0, 'перекрытие предыдущей раскладки не ждёт окна дебаунса');
    assert.equal(s1.updatedAtMs, 1050);
    assert.deepEqual(s1.layout.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(s1.layout.get('b'), { shown: true, placement: 'below', reason: null });
    assert.equal(
      cloudNameRectsOverlap(
        cloudNameRect(overlapped[0]!, 'above'),
        cloudNameRect(overlapped[1]!, 'below'),
      ),
      false,
    );
  });

  it('адаптер дебаунса: без жеста не чаще 150 мс, при жесте и смене состояния — сразу', () => {
    const base = [
      candidate({ id: 'a', degree: 5, screenX: 100 }),
      candidate({ id: 'b', degree: 1, screenX: 300 }),
    ];
    const moved = [
      candidate({ id: 'a', degree: 5, screenX: 100 }),
      candidate({ id: 'b', degree: 1, screenX: 200 }),
    ];
    const input = layoutInput(base);
    const s0 = advanceCloudNameLayout(null, input, adapterContext, 1000);
    assert.equal(s0.updatedAtMs, 1000);
    assert.deepEqual(s0.layout.get('a'), { shown: true, placement: 'above', reason: null });

    const s1 = advanceCloudNameLayout(s0, layoutInput(moved), adapterContext, 1100);
    assert.equal(s1, s0, 'внутри окна 150 мс без жеста раскладка не пересчитывается');

    const s2 = advanceCloudNameLayout(s1, layoutInput(moved), adapterContext, 1150);
    assert.notEqual(s2, s1, 'через 150 мс раскладка пересчитывается');
    assert.equal(s2.updatedAtMs, 1150);
    assert.equal(s2.hysteresisActive, true);
    assert.deepEqual(s2.layout.get('a'), { shown: true, placement: 'above', reason: null });
    assert.deepEqual(s2.layout.get('b'), { shown: true, placement: 'above', reason: null });

    const rest = advanceCloudNameLayout(s2, layoutInput(moved), adapterContext, 1300);
    assert.equal(rest.hysteresisActive, false);
    assert.deepEqual(rest.layout, layout(moved));

    const dragStart = advanceCloudNameLayout(
      s0,
      layoutInput(moved),
      { ...adapterContext, dragActive: true },
      1010,
    );
    assert.notEqual(dragStart, s0, 'старт драга пересчитывает сразу');
    const dragFrame = advanceCloudNameLayout(
      dragStart,
      layoutInput(moved),
      { ...adapterContext, dragActive: true },
      1020,
    );
    assert.notEqual(dragFrame, dragStart, 'на драге раскладка пересчитывается каждый кадр');

    const wheel = advanceCloudNameLayout(s0, layoutInput(moved), { ...adapterContext, scale: 1.01 }, 1010);
    assert.notEqual(wheel, s0, 'колесо (масштаб камеры) пересчитывает сразу');
    const hovered = advanceCloudNameLayout(
      s0,
      layoutInput(moved),
      { ...adapterContext, hoveredId: 'a' },
      1010,
    );
    assert.notEqual(hovered, s0, 'наведение пересчитывает сразу');
    const opened = advanceCloudNameLayout(s0, layoutInput(moved), { ...adapterContext, openId: 'a' }, 1010);
    assert.notEqual(opened, s0, 'открытая мысль пересчитывает сразу');
    const selected = advanceCloudNameLayout(
      s0,
      layoutInput(moved, { selectionActive: true }),
      adapterContext,
      1010,
    );
    assert.notEqual(selected, s0, 'активный отбор пересчитывает сразу');
    const resized = advanceCloudNameLayout(
      s0,
      layoutInput(moved, { minNameWidthPx: 30 }),
      adapterContext,
      1010,
    );
    assert.notEqual(resized, s0, 'смена минимальной ширины пересчитывает сразу');
    const widened = advanceCloudNameLayout(
      s0,
      layoutInput(moved),
      { ...adapterContext, maxNameWidthPx: 100 },
      1010,
    );
    assert.notEqual(widened, s0, 'смена максимальной ширины пересчитывает сразу');
    const points = advanceCloudNameLayout(
      s0,
      layoutInput(moved, { cloudMode: 'points' }),
      adapterContext,
      1010,
    );
    assert.notEqual(points, s0, 'смена режима облачков пересчитывает сразу');
    const dragEnd = advanceCloudNameLayout(
      { ...dragStart, layout: dragStart.layout },
      layoutInput(moved),
      adapterContext,
      1030,
    );
    assert.notEqual(dragEnd, dragStart, 'конец драга пересчитывает сразу');
  });
});

describe('linkEndpointClearance (контур пилюли облачка, волна 31, ошибка 132656d4)', () => {
  const pill = (width: number, height: number) => ({
    halfWidth: width / 2,
    halfHeight: height / 2,
    radius: 0,
    cornerRadius: cloudCornerRadius(height),
  });
  const rect = (width: number, height: number) => ({
    halfWidth: width / 2,
    halfHeight: height / 2,
    radius: 0,
    cornerRadius: 0,
  });
  const point = (radius: number) => ({ halfWidth: 0, halfHeight: 0, radius, cornerRadius: 0 });

  it('прямоугольник (cornerRadius = 0): прежняя отсечка по сторонам габарита', () => {
    const shape = rect(120, 60);
    assert.equal(linkEndpointClearance(shape, 1, 0), 60);
    assert.equal(linkEndpointClearance(shape, 0, 1), 30);
    assert.ok(Math.abs(linkEndpointClearance(shape, 1, 1) - 30 * Math.SQRT2) < 1e-9);
    // Направление нормализуется: длина вектора (ux, uy) не влияет на отсечку.
    assert.ok(
      Math.abs(linkEndpointClearance(shape, 3, 4) - linkEndpointClearance(shape, 0.6, 0.8)) < 1e-9,
    );
  });

  it('пилюля: по осям — полуширина/полувысота, вдоль стороны — сторона, на дуге — окружность торца', () => {
    const shape = pill(120, 60); // полуширина 60, полувысота 30, скругление 30
    assert.equal(linkEndpointClearance(shape, 1, 0), 60);
    assert.equal(linkEndpointClearance(shape, 0, 1), 30);
    // Круче 45° — прямой участок стороны габарита.
    assert.ok(
      Math.abs(linkEndpointClearance(shape, 1, 2) - (30 * Math.hypot(1, 2)) / 2) < 1e-9,
    );
    // Вдоль горизонтали с малым наклоном — дуга торца (прямоугольник дал бы 50).
    const t = linkEndpointClearance(shape, 0.8, 0.6);
    assert.ok(Math.abs(t - 48) < 1e-9, `t=${t}`);
    assert.ok(t < 60 / 0.8 - 1e-9, 'пилюля ближе прямоугольника');
  });

  it('веер: точки входа связей лежат на контуре пилюли и расходятся по дуге', () => {
    const shape = pill(120, 60);
    const ax = shape.halfWidth - shape.cornerRadius;
    const entries: Array<[number, number]> = [];
    for (const angle of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const t = linkEndpointClearance(shape, ux, uy);
      const x = ux * t;
      const y = uy * t;
      const onArc = Math.abs(Math.hypot(x - ax, y) - shape.cornerRadius) < 1e-9 && x >= ax - 1e-9;
      const onFlat =
        Math.abs(Math.abs(y) - shape.halfHeight) < 1e-9 && Math.abs(x) <= ax + 1e-9;
      assert.ok(onArc || onFlat, `луч ${angle}: точка (${x}, ${y}) не на контуре`);
      entries.push([x, y]);
    }
    assert.ok(entries[2]![0] === 60 && Math.abs(entries[2]![1]) < 1e-9, 'по оси X — правый край');
    assert.ok(entries[0]![1] < 0 && entries[4]![1] > 0, 'веер покрывает дугу торца');
    assert.ok(entries[4]![0] < entries[2]![0], 'на дуге точка входа ближе к центру, чем край');
  });

  it('точка (radius > 0) — радиус точки, cornerRadius не влияет', () => {
    assert.equal(linkEndpointClearance(point(7), 1, 0), 7);
    assert.equal(linkEndpointClearance(point(7), 0.6, 0.8), 7);
  });

  it('габариты облачка (cloudSize): контур пилюли не дальше прямоугольника', () => {
    for (const degree of [1, 5, 10, 30]) {
      const size = cloudSize(degree, false);
      const shape = {
        halfWidth: size.width / 2,
        halfHeight: size.height / 2,
        radius: 0,
        cornerRadius: cloudCornerRadius(size.height),
      };
      const ux = 0.95;
      const uy = Math.sqrt(1 - ux * ux);
      const tPill = linkEndpointClearance(shape, ux, uy);
      const tRect = Math.min(shape.halfWidth / ux, shape.halfHeight / uy);
      assert.ok(tPill <= tRect + 1e-9, `степень ${degree}: пилюля ${tPill} > прямоугольника ${tRect}`);
      assert.ok(ux * tPill <= shape.halfWidth + 1e-9 && uy * tPill <= shape.halfHeight + 1e-9);
    }
  });

  it('вырожденные входы: нулевой размер/направление — 0, без NaN, скругление клампится', () => {
    assert.equal(
      linkEndpointClearance({ halfWidth: 0, halfHeight: 0, radius: 0, cornerRadius: 0 }, 1, 0),
      0,
    );
    assert.equal(linkEndpointClearance(pill(40, 22), 0, 0), 0);
    assert.equal(linkEndpointClearance(pill(40, 22), Number.NaN, 1), 0);
    const big = { halfWidth: 20, halfHeight: 11, radius: 0, cornerRadius: 50 };
    const t = linkEndpointClearance(big, 1, 0);
    assert.ok(Number.isFinite(t) && t > 0 && t <= 20 + 1e-9);
  });
});
