/**
 * Укладка, физика и геометрия облачков таймлапса (волна 4 ТП aa432b2b, задача
 * ff013396; требования 2996b7d6, fd469055, 851c65e6, 11338ebf, 7a6e7cdd,
 * ADR 7167fbe6; ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c —
 * движок force-graph, облачка-силуэты в canvas на любом масштабе, вес = размер,
 * пружины с лёгкими мыслями; ревизия 3, 24.12.2026 — силуэт-пилюля панели
 * закреплённых мыслей, усиление физики драга, порог облачков поднят;
 * зависимость длины пружин от зума отменена заказчиком 24.12.2026; ревизия 4,
 * 24.12.2026 — кегль 12 и иконка 18 внутри детального облачка фиксированы в
 * экранных px (`cloudFillMetrics`), текст переносится по ширине/высоте облачка;
 * ревизия 5, 24.12.2026 — вес = размер виден: ширина `40 + степень·14` (кап 220),
 * высота 0.5 ширины (Москва-10 ≈ 180×90, Аптека-3 ≈ 82×41), размеры и физика —
 * штатная симуляция драга без lerp-вмешательства (буст пружин перетаскиваемой
 * мысли ×2, заряд базовый, без разогрева); ревизия 6, 25.12.2026 — градационный
 * размер: каждые 5 связей +1 ступень по 20 px (0–4 → 40, 5–9 → 60, 10–14 → 80 …
 * кап 220), высота = 0.5 ширины); ревизия 7, 25.12.2026 — изолированные мысли
 * (degree 0): заряд 0 (не отталкивают ядро), слабое притяжение к центроиду и
 * collide только одиночек (`createIsolatedForce`), физика связного графа прежняя.
 *
 * Чистые функции конфигурации движка force-graph 1.52.1 (Canvas 2D + d3-force-
 * 3d) и расчёта величин, которые движок не выводит сам:
 *  - размер облачка в ГРАФОВЫХ единицах ступенчато растёт с числом связей
 *    (`cloudSize`, ревизия 6): каждые 5 связей — +1 ступень по 20 px
 *    (`40 + floor(degree / 5) * 20`, кап 220), высота 0.5 ширины (не меньше 22) —
 *    на любом масштабе экранный размер пропорционален весу мысли, подсвеченная
 *    мысль +25 % (851c65e6); форма — скруглённый силуэт со
 *    скруглением = половина высоты (`cloudCornerRadius`); кегль 12, иконка 18,
 *    паддинги 8/2/1 и зазор 4 детального наполнения — фиксированные экранные
 *    px чипа, не зависят от зума (`cloudFillMetrics`, ревизия 4, 7a6e7cdd);
 *  - два профиля детализации по зуму с плавным переходом (`cloudDetailFactor`):
 *    мини-облачко (без иконки/текста внутри, имя сверху) до 48 CSS px ширины,
 *    обычное облачко (иконка + текст внутри) от 112 CSS px;
 *  - облачко-спавн: начальная раскладка — спираль Фибоначчи (`cloudInitialPosition`),
 *    новая мысль появляется в центре с детерминированным джиттером
 *    (`cloudSpawnPosition`, fd469055);
 *  - физика d3-force: связи притягивают (`CLOUD_LINK_DISTANCE`), мысли
 *    отталкиваются (`CLOUD_CHARGE_STRENGTH`); все связи равны (2996b7d6), сила
 *    пружины выводится из давности (18633eec) и ослабляется числом связей
 *    лёгкого конца (`cloudSpringStrength`) — лёгкие мысли следуют быстрее
 *    (ревизия 24.12.2026); расстояние пружины фиксированное — зум чисто
 *    визуальный (камера), физику зум не трогает (зависимость от зума отменена
 *    заказчиком 24.12.2026); на драге пружины перетаскиваемой мысли
 *    усиливаются (`DRAG_*`, ревизия 3, 4140422b; ревизия 5 — только её связи);
 *  - изолированные мысли (degree 0, ревизия 7): не отталкивают других (их заряд
 *    в many-body 0, но отталкивание от заряженных узлов d3-force сохраняется),
 *    слабо притягиваются к центроиду ядра и расталкиваются collide только
 *    одиночками — связанные мысли не смещаются, физика связного графа прежняя;
 *  - большая сеть (ревизия 8, ошибка 24bd993c — возврат масштаба вписывания
 *    большой сети): при числе видимых мыслей выше `CLOUD_COMPACT_MIN_VISIBLE`
 *    действует отдельная сила `createCompactForce` — мягкая радиальная граница
 *    `CLOUD_COMPACT_SPREAD · sqrt(N)` (укладка не расползается после массового
 *    появления мыслей) и collide связанных облачков друг с другом; начальная
 *    спираль и массовый показ используют тот же шаг `CLOUD_COMPACT_SPREAD`.
 *    Малая сеть и контрольные стенды (до порога) физику не меняют;
 *  - технический предел `CLOUD_BUDGET`: выше него облачка заменяются точками
 *    (только реально огромные сети — десятки тысяч мыслей, ревизия 3).
 */

import { DAY_MS } from './time-strip.js';

/** Базовая ширина облачка в графовых единицах (мысль без связей, ревизия 5). */
export const CLOUD_BASE_WIDTH = 40;

/** Сколько видимых связей добавляют одну ступень ширины облачка (ревизия 6). */
export const CLOUD_DEGREE_STEP_LINKS = 5;

/** Ширина одной ступени облачка в графовых единицах (ревизия 6: градация заметна глазу). */
export const CLOUD_DEGREE_STEP_WIDTH = 20;

/** Предельная ширина облачка в графовых единицах (до подсветки, ревизия 5). */
export const CLOUD_MAX_WIDTH = 220;

/** Отношение высоты облачка к ширине (ревизия 5: высота видна, как вес). */
export const CLOUD_HEIGHT_RATIO = 0.5;

/**
 * Эталонная высота чипа панели закреплённых мыслей (`.prop-ref-cloud`, профиль
 * `chip` фабрики `thought-cloud.ts`), CSS px: иконка 18 + паддинги 1+1 +
 * рамка 1+1 = 22. Высота облачка-пилюли в графовых единицах: при масштабе,
 * когда пилюля равна 22 CSS px, она пиксель-в-пиксель повторяет чип панели.
 */
export const CLOUD_CHIP_HEIGHT = 22;

/** Паддинг слева в чипе панели закреплённых (`.prop-ref-cloud`), CSS px. */
export const CLOUD_CHIP_PAD_LEFT = 8;

/** Паддинг справа в чипе панели закреплённых (`.prop-ref-cloud`), CSS px. */
export const CLOUD_CHIP_PAD_RIGHT = 2;

/** Вертикальный паддинг в чипе панели закреплённых (`.prop-ref-cloud`), CSS px. */
export const CLOUD_CHIP_PAD_Y = 1;

/** Зазор между иконкой и текстом в чипе панели закреплённых, CSS px. */
export const CLOUD_CHIP_GAP = 4;

/** Сторона квадрата иконки в чипе панели закреплённых (`.mini-icon`), CSS px. */
export const CLOUD_CHIP_ICON = 18;

/** Кегль текста в чипе панели закреплённых (`.prop-ref-cloud`), CSS px. */
export const CLOUD_CHIP_FONT = 12;

/** Высота облачка-пилюли в графовых единицах (одна строка, как чип панели). */
export const CLOUD_MIN_HEIGHT = CLOUD_CHIP_HEIGHT;

/**
 * Кегль текста внутри детального облачка на экране, CSS px: фиксирован, не
 * масштабируется зумом (ревизия 4, 24.12.2026; как у чипа панели закреплённых).
 */
export const CLOUD_FONT_PX = CLOUD_CHIP_FONT;

/**
 * Сторона квадрата иконки внутри детального облачка на экране, CSS px:
 * фиксирована, не масштабируется зумом (ревизия 4, 24.12.2026).
 */
export const CLOUD_ICON_PX = CLOUD_CHIP_ICON;

/** Левый паддинг детального облачка на экране, CSS px (как у чипа панели). */
export const CLOUD_PAD_LEFT_PX = CLOUD_CHIP_PAD_LEFT;

/** Правый паддинг детального облачка на экране, CSS px (как у чипа панели). */
export const CLOUD_PAD_RIGHT_PX = CLOUD_CHIP_PAD_RIGHT;

/** Вертикальный паддинг детального облачка на экране, CSS px (как у чипа панели). */
export const CLOUD_PAD_Y_PX = CLOUD_CHIP_PAD_Y;

/** Зазор иконка ↔ текст детального облачка на экране, CSS px (как у чипа панели). */
export const CLOUD_GAP_PX = CLOUD_CHIP_GAP;

/** Высота строки текста детального облачка относительно кегля (1.25). */
export const CLOUD_LINE_HEIGHT_RATIO = 1.25;

/** Порог мини-облачка: ширина на экране до этого значения — без иконки/текста внутри. */
export const CLOUD_MINI_MAX_PX = 48;

/** Порог обычного облачка: ширина на экране от этого значения — иконка + текст внутри. */
export const CLOUD_FULL_MIN_PX = 112;

/** Прибавка размера подсвеченной мысли (+25 %, 851c65e6). */
export const HIGHLIGHT_SIZE_SCALE = 1.25;

/**
 * Толщина рамки подсвеченной мысли на обзорном масштабе (мини-облачко и
 * топ-даун), CSS px: как было в ревизии 5 (2 px).
 */
export const HIGHLIGHT_BORDER_WIDTH = 2;

/**
 * Прибавка толщины рамки подсветки на детальном масштабе (ревизия 6): при
 * `cloudDetailFactor` → 1 рамка толще на 2 px (итого 4 px), на обзорном
 * масштабе остаётся {@link HIGHLIGHT_BORDER_WIDTH}.
 */
export const HIGHLIGHT_BORDER_DETAIL_EXTRA = 2;

/**
 * Число видимых мыслей, выше которого облачка заменяются техническими точками
 * (технический режим для реально огромных сетей — 30k-профиль). Сети
 * заказчика («Тест 1» ~1000, «Персональная KB» ~250, ETN ~7100 мыслей)
 * рисуются облачками (ревизия 3, 24.12.2026).
 */
export const CLOUD_BUDGET = 8000;

/** Запас хит-области драга/клика вокруг видимого облачка, CSS px (≥ рамки и подсветки). */
export const CLOUD_HIT_PAD_PX = 6;

/** Базовое равновесное расстояние пружины связи в графовых единицах. */
export const CLOUD_LINK_DISTANCE = 120;

/** Доля суммы ширин облачков, добавляемая к расстоянию пружины (облачка не слипаются). */
export const CLOUD_LINK_DISTANCE_SCALE = 0.25;

/** Множитель силы пружин перетаскиваемой мысли во время драга (×2 — лёгкий буст волны). */
export const DRAG_LINK_STRENGTH_SCALE = 2;

/** Затухание скоростей d3-force во время драга (меньше — легче разгон и ход). */
export const DRAG_VELOCITY_DECAY = 0.15;

/** Сила отталкивания мыслей (d3-force charge, отрицательная — отталкивание). */
export const CLOUD_CHARGE_STRENGTH = -450;

/** Предел радиуса отталкивания (дальние связи не тратят проходы Barnes-Hut). */
export const CLOUD_CHARGE_DISTANCE_MAX = 1600;

/**
 * Слабое притяжение одиночки к центроиду ядра (ревизия 7, вариант A): по
 * формуле forceX/forceY d3-force (`vx += (anchor - x) * strength * alpha`),
 * малая величина — одиночка садится у границы ядра, а не в центре и не в
 * бесконечности; связанные мысли сила не трогает. Подобрано на стенде
 * «большая сеть»: 0.03 держит 5 одиночек на 822–857 от центроида при радиусе
 * ядра ~553 (снаружи, стабильно, без затягивания в щели ядра).
 */
export const CLOUD_ISOLATED_CENTROID_STRENGTH = 0.03;

/**
 * Зазор collide вокруг силуэта облачка в паре с одиночкой, графовые единицы
 * (ревизия 7): половина ширины базового облачка — минимальная дистанция двух
 * одиночек ≈ 2 ширины (85.6 при 40×22), «в несколько облачков».
 */
export const CLOUD_ISOLATED_COLLIDE_GAP = CLOUD_BASE_WIDTH / 2;

/** Радиус джиттера спавна новой мысли у центра, графовые единицы (fd469055). */
export const CLOUD_SPAWN_JITTER = 48;

/** Расстояние между соседними витками начальной спирали, графовые единицы. */
export const CLOUD_INITIAL_SPACING = 115;

/**
 * Порог большой сети (ревизия 8): при числе видимых мыслей выше порога
 * включается компактная укладка (`createCompactForce`, спираль с шагом
 * {@link CLOUD_COMPACT_SPREAD}). Контрольные стенды (изоляты 53, драг-волна 15)
 * и малые отборы остаются на прежней физике без изменений.
 */
export const CLOUD_COMPACT_MIN_VISIBLE = 200;

/**
 * Шаг компактной укладки большой сети, графовые единицы (ревизия 8): и
 * расстояние спирали (`cloudInitialPosition(index, CLOUD_COMPACT_SPREAD)`), и
 * коэффициент радиуса мягкой границы (`cloudCompactRadius`). Для «Тест 1»
 * (~964 мысли) радиус ≈ 1273 — масштаб вписывания возвращается к ревизии 5
 * (≈0,16) при сохранении читаемости облачков 40×22 и ступенчатых размеров.
 */
export const CLOUD_COMPACT_SPREAD = 41;

/** Сила мягкой радиальной границы большой сети (ревизия 8). */
export const CLOUD_COMPACT_BOUNDARY_STRENGTH = 0.5;

/** Зазор collide связанных облачков в большой сети, графовые единицы (ревизия 8). */
export const CLOUD_COMPACT_COLLIDE_GAP = 4;

/**
 * Предельный выбег большой сети за мягкую границу (доля радиуса, ревизия 8):
 * жёсткий предел `radius · ratio` удерживает bbox даже в переходном кадре
 * массового показа мыслей (одиночки на перегреве не улетают за пределы
 * масштаба вписывания ≈0,16, пока сила границы их возвращает).
 */
export const CLOUD_COMPACT_HARD_LIMIT_RATIO = 1.15;

/**
 * Предел скорости узла большой сети, графовые единицы за тик (ревизия 8):
 * при перегреве массового показа заряд/пружины в тесном ядре разгоняют узел до
 * тысяч единиц, и один шаг интеграции d3 (`vx · velocityDecay`) выбрасывает его
 * далеко за жёсткий предел — камера успевает поймать такой кадр и вписывание
 * падает. Ограничение скорости (шаг ≤ velocityDecay·150) держит bbox в пределах
 * масштаба ≈0,16 даже в переходном кадре.
 */
export const CLOUD_COMPACT_MAX_VELOCITY = 150;

/** Кегль имени мысли СВЕРХУ мини-облачка, CSS px (ревизия 7a6e7cdd). */
export const CLOUD_NAME_FONT_PX = 11;

/** Зазор между мини-облачком и именем над ним, CSS px. */
export const CLOUD_NAME_GAP_PX = 2;

/** Предельная ширина имени над мини-облачком, CSS px (обрезка многоточием). */
export const CLOUD_NAME_MAX_WIDTH_PX = 160;

/** Прозрачность неактуальной мысли/связи (состояние кадра). */
export const CLOUD_INACTIVE_ALPHA = 0.55;

/** Радиус технической точки (режим «points»), CSS px: база, прибавка на корень связей, потолок. */
export const POINT_RADIUS_BASE = 2.5;
export const POINT_RADIUS_SCALE = 1.2;
export const POINT_RADIUS_MAX = 9;

/** Возраст давности (дни), на котором пружина связи ослабевает в e раз. */
export const STALE_DAYS_SCALE = 90;

/** Минимальная сила пружины связи у самой старой мысли. */
export const LINK_STRENGTH_MIN = 0.25;

/** Минимальный масштаб камеры движка (дальше — сеть в десятки тысяч мыслей). */
export const TIMELAPSE_MIN_ZOOM = 0.02;

/** Предельный масштаб камеры движка. */
export const TIMELAPSE_MAX_ZOOM = 8;

/** Предельный масштаб вписывания сети камерой (дальше — только ручной зум/поиск). */
export const FIT_ZOOM_MAX = 4;

/** Время остывания симуляции после перегрева, мс (после него движок останавливает тики). */
export const TIMELAPSE_COOLDOWN_MS = 6000;

/** Порог остановки остывающей симуляции (d3 alphaMin). */
export const TIMELAPSE_ALPHA_MIN = 0.01;

/** Затухание скоростей симуляции (d3 velocityDecay). */
export const TIMELAPSE_VELOCITY_DECAY = 0.4;

/** Детерминированный псевдослучайный хеш 0..1 по целому индексу. */
function hashUnit(seed: number, salt: number): number {
  let x = Math.imul((seed + 1) ^ 0x9e3779b9, salt | 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 0xffffffff;
}

/** Ширина и высота облачка мысли в графовых единицах. */
export interface CloudSize {
  width: number;
  height: number;
}

/**
 * Размер облачка по числу видимых связей (вес = размер, 851c65e6; ревизия 6,
 * 25.12.2026 — градация ступенями): каждые 5 связей — +1 ступень по 20 px,
 * ширина `40 + floor(degree / 5) * 20` (кап 220), высота `max(22, width * 0.5)`:
 * 0–4 → 40×22, 5–9 → 60×30, 10–14 → 80×40, 15–19 → 100×50, 20–24 → 120×60 …
 * подсвеченная мысль крупнее на 25 %. Размер задан в графовых единицах — на
 * любом масштабе экранный размер облачка пропорционален его весу.
 */
export function cloudSize(degree: number, highlighted: boolean): CloudSize {
  const safeDegree = Number.isFinite(degree) && degree > 0 ? degree : 0;
  const steps = Math.floor(safeDegree / CLOUD_DEGREE_STEP_LINKS);
  let width = CLOUD_BASE_WIDTH + steps * CLOUD_DEGREE_STEP_WIDTH;
  if (width > CLOUD_MAX_WIDTH) width = CLOUD_MAX_WIDTH;
  let height = Math.max(CLOUD_MIN_HEIGHT, width * CLOUD_HEIGHT_RATIO);
  if (highlighted) {
    width *= HIGHLIGHT_SIZE_SCALE;
    height *= HIGHLIGHT_SIZE_SCALE;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Радиус скругления силуэта облачка-пилюли (графовые единицы) по его высоте:
 * половина высоты (`border-radius: 999px` чипа панели закреплённых, 7a6e7cdd
 * ревизия 3).
 */
export function cloudCornerRadius(height: number): number {
  if (!(height > 0)) return 0;
  return height / 2;
}

/**
 * Размер хит-области драга/клика (графовые единицы) по видимому размеру
 * облачка и масштабу камеры: видимый силуэт плюс {@link CLOUD_HIT_PAD_PX} CSS px
 * с каждой стороны — хит-область не меньше видимого облачка в обоих профилях
 * (мини и детальном) и покрывает рамку/подсветку (ревизия 3, 4140422b).
 */
export function cloudHitSize(cloudWidth: number, cloudHeight: number, zoom: number): CloudSize {
  const w = Number.isFinite(cloudWidth) && cloudWidth > 0 ? cloudWidth : 0;
  const h = Number.isFinite(cloudHeight) && cloudHeight > 0 ? cloudHeight : 0;
  const k = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const pad = (CLOUD_HIT_PAD_PX * 2) / k;
  return { width: w + pad, height: h + pad };
}

/**
 * Профиль детализации облачка по его ширине на экране (CSS px): 0 — мини-облачко
 * (имя сверху, без иконки/текста внутри), 1 — обычное облачко (иконка + текст
 * внутри); между порогами — плавный smoothstep переход (ревизия 24.12.2026).
 * Форма силуэта при этом не меняется — меняется наполнение.
 */
export function cloudDetailFactor(screenWidthPx: number): number {
  if (!Number.isFinite(screenWidthPx) || screenWidthPx <= CLOUD_MINI_MAX_PX) return 0;
  if (screenWidthPx >= CLOUD_FULL_MIN_PX) return 1;
  const t = (screenWidthPx - CLOUD_MINI_MAX_PX) / (CLOUD_FULL_MIN_PX - CLOUD_MINI_MAX_PX);
  return t * t * (3 - 2 * t);
}

/** Метрики детального наполнения облачка на экране (CSS px, не зависят от зума). */
export interface CloudFillMetrics {
  /** Кегль текста внутри — фиксированный экранный 12 px (ревизия 4). */
  fontPx: number;
  /** Сторона квадрата иконки — фиксированная экранная 18 px (ревизия 4). */
  iconSize: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  gap: number;
  /** Высота строки текста (кегль × 1.25). */
  lineHeight: number;
  /** Сколько строк помещается по высоте облачка на экране (≥ 1). */
  maxLines: number;
  /** Доступная ширина текста, CSS px. */
  maxTextWidth: number;
  /** Левый край текста относительно центра облачка, CSS px. */
  textLeft: number;
}

/**
 * Метрики наполнения детального облачка по его экранному размеру (ревизия 4,
 * 24.12.2026): кегль 12 px, иконка 18 px, паддинги/зазор — фиксированные
 * экранные px, не масштабируются зумом (как имя сверху мини-облачка 11 px).
 * Текст переносится по ширине облачка на экране, строк — сколько помещается по
 * высоте: при большом зуме в том же облачке видно больше строк/символов.
 */
export function cloudFillMetrics(screenWidth: number, screenHeight: number): CloudFillMetrics {
  const w = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth : 0;
  const h = Number.isFinite(screenHeight) && screenHeight > 0 ? screenHeight : 0;
  const fontPx = CLOUD_FONT_PX;
  const iconSize = CLOUD_ICON_PX;
  const padLeft = CLOUD_PAD_LEFT_PX;
  const padRight = CLOUD_PAD_RIGHT_PX;
  const padTop = CLOUD_PAD_Y_PX;
  const gap = CLOUD_GAP_PX;
  const lineHeight = Math.max(1, Math.round(fontPx * CLOUD_LINE_HEIGHT_RATIO));
  const maxLines = Math.max(1, Math.floor(Math.max(0, h - padTop * 2) / lineHeight));
  const maxTextWidth = Math.max(0, w - padLeft - iconSize - gap - padRight);
  const textLeft = -w / 2 + padLeft + iconSize + gap;
  return { fontPx, iconSize, padLeft, padRight, padTop, gap, lineHeight, maxLines, maxTextWidth, textLeft };
}

/** Радиус технической точки (режим «points»), CSS px: растёт с числом связей, +25 % подсветка. */
export function pointRadius(degree: number, highlighted: boolean): number {
  const safeDegree = Number.isFinite(degree) && degree > 0 ? degree : 0;
  let radius = POINT_RADIUS_BASE + Math.sqrt(safeDegree) * POINT_RADIUS_SCALE;
  if (radius > POINT_RADIUS_MAX) radius = POINT_RADIUS_MAX;
  if (highlighted) radius *= HIGHLIGHT_SIZE_SCALE;
  return Math.max(1, radius);
}

/**
 * Начальная позиция мысли в спирали Фибоначчи (графовые единицы, центр — 0,0):
 * детерминированная раскладка без слипания — сеть видна сразу после загрузки,
 * а симуляция лишь уточняет её (ревизия 24.12.2026: движок force-graph).
 */
export function cloudInitialPosition(
  index: number,
  spacing: number = CLOUD_INITIAL_SPACING,
): [number, number] {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const step = Number.isFinite(spacing) && spacing > 0 ? spacing : CLOUD_INITIAL_SPACING;
  const radius = step * Math.sqrt(index + 1);
  const angle = index * goldenAngle;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

/**
 * Позиция новой мысли: центр с детерминированным джиттером (fd469055) — мысли
 * не слипаются в одну точку и расталкиваются силой отталкивания.
 */
export function cloudSpawnPosition(index: number): [number, number] {
  const angle = hashUnit(index, 0x68bc21eb) * Math.PI * 2;
  const distance = Math.sqrt(hashUnit(index, 0x02e5be93)) * CLOUD_SPAWN_JITTER;
  return [Math.cos(angle) * distance, Math.sin(angle) * distance];
}

/**
 * Силы пружин связей по давности концов (fd469055): чем старше последнее
 * обращение к мысли относительно позиции таймлапса, тем слабее пружина и тем
 * дальше мысль от связанных. Данные связи при этом равны (2996b7d6).
 */
export function recencyFactor(freshMs: number, positionMs: number): number {
  const ageDays = Math.max(0, (positionMs - freshMs) / DAY_MS);
  return Math.exp(-ageDays / STALE_DAYS_SCALE);
}

/** Сила пружины связи для пары давностей (0.25..1). */
export function linkStrengthFor(
  freshSourceMs: number,
  freshTargetMs: number,
  positionMs: number,
): number {
  const recency = Math.min(
    recencyFactor(freshSourceMs, positionMs),
    recencyFactor(freshTargetMs, positionMs),
  );
  return LINK_STRENGTH_MIN + (1 - LINK_STRENGTH_MIN) * recency;
}

/**
 * Сила пружины связи для d3-force: давность концов (fd469055) делится на
 * корень числа связей лёгкого конца — лёгкие мысли (мало связей) следуют за
 * перетаскиваемой быстрее, тяжёлые почти стоят (ревизия 24.12.2026, референс
 * Obsidian graph view).
 */
export function cloudSpringStrength(
  freshSourceMs: number,
  freshTargetMs: number,
  positionMs: number,
  degreeSource: number,
  degreeTarget: number,
): number {
  const recency = linkStrengthFor(freshSourceMs, freshTargetMs, positionMs);
  const lightDegree = Math.min(Math.max(1, degreeSource), Math.max(1, degreeTarget));
  return recency / Math.sqrt(lightDegree);
}

/**
 * Равновесное расстояние пружины связи: базовое плюс доля суммы ширин
 * облачков — чем крупнее (тяжелее) концы, тем дальше они стоят. От масштаба
 * камеры не зависит: зум чисто визуальный (зависимость от зума отменена
 * заказчиком 24.12.2026 — пересчёт физики при зуме дёргает схему).
 */
export function cloudLinkDistance(widthSource: number, widthTarget: number): number {
  const ws = Number.isFinite(widthSource) && widthSource > 0 ? widthSource : 0;
  const wt = Number.isFinite(widthTarget) && widthTarget > 0 ? widthTarget : 0;
  return CLOUD_LINK_DISTANCE + (ws + wt) * CLOUD_LINK_DISTANCE_SCALE;
}

/**
 * Мысль без связей в текущем кадре (degree 0; ревизия 7): `true` и для
 * отсутствующего/нечислового degree — такие узлы не источник заряда и
 * участвуют в силе изоляции.
 */
export function isIsolatedDegree(degree: number): boolean {
  return !(Number.isFinite(degree) && degree > 0);
}

/**
 * Сила отталкивания мысли (d3-force charge): растёт с размером облачка
 * (корень из отношения ширины к базовой) — тяжёлые мысли сильнее отталкивают
 * соседей; невидимая мысль не участвует в физике (0). Одиночка (degree 0,
 * ревизия 7, вариант A) как ИСТОЧНИК заряда — 0: не отталкивает ядро и других
 * одиночек; отталкивание самой одиночки от заряженных узлов сохраняется
 * механикой many-body d3-force (сила применяется ко всем узлам).
 */
export function cloudChargeStrength(cloudWidth: number, visible = true, degree = 1): number {
  if (!visible || isIsolatedDegree(degree)) return 0;
  const ratio = Number.isFinite(cloudWidth) && cloudWidth > 0 ? cloudWidth / CLOUD_BASE_WIDTH : 1;
  const scale = Math.sqrt(Math.min(3, Math.max(0.5, ratio)));
  return CLOUD_CHARGE_STRENGTH * scale;
}

/**
 * Радиус collide пары с участием одиночки (ревизия 7): половина диагонали
 * силуэта облачка (не зависит от ориентации — облачко целиком внутри круга)
 * плюс зазор {@link CLOUD_ISOLATED_COLLIDE_GAP}. Два одиночки 40×22 не
 * ближе ≈ 85.6 графовых единиц (≥ 2 ширин базового облачка).
 */
export function cloudIsolatedCollideRadius(cloudWidth: number, cloudHeight: number): number {
  const width = Number.isFinite(cloudWidth) && cloudWidth > 0 ? cloudWidth : CLOUD_BASE_WIDTH;
  const height = Number.isFinite(cloudHeight) && cloudHeight > 0 ? cloudHeight : CLOUD_MIN_HEIGHT;
  return Math.hypot(width, height) / 2 + CLOUD_ISOLATED_COLLIDE_GAP;
}

/** Минимальный узел d3-force, которого касается сила изоляции (структурный тип). */
export interface IsolatedForceNode {
  index?: number;
  degree: number;
  visible: boolean;
  cloudWidth: number;
  cloudHeight: number;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

/** Сила d3-force для изолированных мыслей (вызывается каждый тик с alpha). */
export interface IsolatedForce<N extends IsolatedForceNode = IsolatedForceNode> {
  (alpha: number): void;
  initialize(nodes: N[]): void;
}

/**
 * Сила d3-force для мыслей без связей (degree 0; ревизия 7, вариант A):
 *  - слабое притяжение к центроиду видимых СВЯЗАННЫХ мыслей (ядра); если в
 *    кадре связанных нет — к центроиду самих видимых одиночек (отбор из
 *    одних одиночек стягивается в компактный кластер, а не разлетается);
 *  - collide только с участием одиночек: одиночка расталкивается от любого
 *    видимого соседа (связанного или одиночки), в паре одиночек смещение
 *    делится пополам. Связанная мысль не смещается НИКОГДА — физика связного
 *    графа (пружины, заряд, драг-волна) остаётся прежней;
 *  - без видимых одиночек сила сразу выходит: связный граф получает те же
 *    скорости и траектории, что и без неё.
 * Центроид пересчитывается каждый тик (в отличие от forceX/forceY d3-force,
 * которые кэшируют x/y в initialize), поэтому следует за живой укладкой ядра.
 * Collide работает по эффективной позиции `x + vx` (как d3 forceCollide) и
 * не зависит от alpha; поиск перекрытий — по сетке ячеек 2·maxRadius, чтобы
 * не перебирать все пары видимых мыслей в большой сети.
 */
export function createIsolatedForce<
  N extends IsolatedForceNode = IsolatedForceNode,
>(): IsolatedForce<N> {
  let nodes: N[] = [];

  interface Entry {
    node: N;
    order: number;
    x: number;
    y: number;
    radius: number;
    isolated: boolean;
  }

  const force = ((alpha: number): void => {
    const visible: Entry[] = [];
    let hasIsolated = false;
    for (let order = 0; order < nodes.length; order += 1) {
      const node = nodes[order]!;
      const x = node.x;
      const y = node.y;
      if (node.visible !== true || typeof x !== 'number' || typeof y !== 'number') continue;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const isolated = isIsolatedDegree(node.degree);
      if (isolated) hasIsolated = true;
      visible.push({
        node,
        order,
        x,
        y,
        radius: cloudIsolatedCollideRadius(node.cloudWidth, node.cloudHeight),
        isolated,
      });
    }
    if (!hasIsolated) return;

    // 1. Слабое притяжение одиночек к центроиду: связанные мыслят ядро; если
    //    связанных в кадре нет — центроид самих одиночек (кластер отбора).
    let connectedX = 0;
    let connectedY = 0;
    let connectedCount = 0;
    let isolatedX = 0;
    let isolatedY = 0;
    let isolatedCount = 0;
    for (const entry of visible) {
      if (entry.isolated) {
        isolatedX += entry.x;
        isolatedY += entry.y;
        isolatedCount += 1;
      } else {
        connectedX += entry.x;
        connectedY += entry.y;
        connectedCount += 1;
      }
    }
    const anchorX = connectedCount > 0 ? connectedX / connectedCount : isolatedX / isolatedCount;
    const anchorY = connectedCount > 0 ? connectedY / connectedCount : isolatedY / isolatedCount;
    const alphaFactor =
      Number.isFinite(alpha) && alpha > 0 ? alpha * CLOUD_ISOLATED_CENTROID_STRENGTH : 0;
    if (alphaFactor > 0) {
      for (const entry of visible) {
        if (!entry.isolated) continue;
        const node = entry.node;
        node.vx = (node.vx ?? 0) + (anchorX - entry.x) * alphaFactor;
        node.vy = (node.vy ?? 0) + (anchorY - entry.y) * alphaFactor;
      }
    }

    // 2. Collide с участием одиночек: связанные мысли не смещаются; в паре
    //    одиночек смещение делится пополам. Сетка — ячейка 2·maxRadius, пара
    //    на расстоянии суммы радиусов попадает в свою или соседнюю ячейку.
    let maxRadius = 0;
    for (const entry of visible) {
      if (entry.radius > maxRadius) maxRadius = entry.radius;
    }
    const cellSize = Math.max(1e-3, maxRadius * 2);
    const cells = new Map<string, Entry[]>();
    for (const entry of visible) {
      const px = entry.x + (entry.node.vx ?? 0);
      const py = entry.y + (entry.node.vy ?? 0);
      const key = `${Math.floor(px / cellSize)}:${Math.floor(py / cellSize)}`;
      const bucket = cells.get(key);
      if (bucket === undefined) cells.set(key, [entry]);
      else bucket.push(entry);
    }
    for (const entry of visible) {
      if (!entry.isolated) continue;
      const ni = entry.node;
      let xi = entry.x + (ni.vx ?? 0);
      let yi = entry.y + (ni.vy ?? 0);
      const cellX = Math.floor(xi / cellSize);
      const cellY = Math.floor(yi / cellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = cells.get(`${cellX + dx}:${cellY + dy}`);
          if (bucket === undefined) continue;
          for (const other of bucket) {
            if (other === entry) continue;
            // Пару одиночек обрабатываем один раз (по порядку в массиве).
            if (other.isolated && other.order < entry.order) continue;
            const nj = other.node;
            const x = xi - (other.x + (nj.vx ?? 0));
            const y = yi - (other.y + (nj.vy ?? 0));
            const limit = entry.radius + other.radius;
            const dist2 = x * x + y * y;
            if (dist2 >= limit * limit) continue;
            let dist = Math.sqrt(dist2);
            let ux: number;
            let uy: number;
            if (dist > 1e-6) {
              ux = x / dist;
              uy = y / dist;
            } else {
              // Совпавшие центры: детерминированное направление по порядку.
              const angle = (entry.order * 0.6180339887 + other.order * 0.4142135623) * Math.PI * 2;
              ux = Math.cos(angle);
              uy = Math.sin(angle);
              dist = 0;
            }
            const overlap = limit - dist;
            if (other.isolated) {
              const half = overlap * 0.5;
              ni.vx = (ni.vx ?? 0) + ux * half;
              ni.vy = (ni.vy ?? 0) + uy * half;
              nj.vx = (nj.vx ?? 0) - ux * half;
              nj.vy = (nj.vy ?? 0) - uy * half;
            } else {
              // Связанная мысль — неподвижна: одиночка получает всё смещение.
              ni.vx = (ni.vx ?? 0) + ux * overlap;
              ni.vy = (ni.vy ?? 0) + uy * overlap;
            }
            xi = entry.x + (ni.vx ?? 0);
            yi = entry.y + (ni.vy ?? 0);
          }
        }
      }
    }
  }) as IsolatedForce<N>;

  force.initialize = (next: N[]): void => {
    nodes = next;
  };

  return force;
}

/**
 * Радиус мягкой радиальной границы большой сети (ревизия 8): укладка видимых
 * мыслей удерживается в круге `CLOUD_COMPACT_SPREAD · sqrt(N)` вокруг их
 * центроида. Для N≤порога не используется (см. {@link CLOUD_COMPACT_MIN_VISIBLE}).
 */
export function cloudCompactRadius(visibleCount: number): number {
  if (!Number.isFinite(visibleCount) || visibleCount <= 0) return 0;
  return CLOUD_COMPACT_SPREAD * Math.sqrt(visibleCount);
}

/**
 * Жёсткий предел радиуса большой сети (ревизия 8): `cloudCompactRadius ·
 * CLOUD_COMPACT_HARD_LIMIT_RATIO`; вышедшая за него мысль возвращается на
 * окружность предела с полным гашением скорости.
 */
export function cloudCompactHardRadius(visibleCount: number): number {
  return cloudCompactRadius(visibleCount) * CLOUD_COMPACT_HARD_LIMIT_RATIO;
}

/**
 * Радиус collide связанного облачка в большой сети (ревизия 8): половина
 * диагонали силуэта плюс зазор {@link CLOUD_COMPACT_COLLIDE_GAP} — облачка не
 * слипаются в ядре компактной укладки.
 */
export function cloudCompactCollideRadius(cloudWidth: number, cloudHeight: number): number {
  const width = Number.isFinite(cloudWidth) && cloudWidth > 0 ? cloudWidth : CLOUD_BASE_WIDTH;
  const height = Number.isFinite(cloudHeight) && cloudHeight > 0 ? cloudHeight : CLOUD_MIN_HEIGHT;
  return Math.hypot(width, height) / 2 + CLOUD_COMPACT_COLLIDE_GAP;
}

/** Узел d3-force, которого касается компактная сила большой сети. */
export type CompactForceNode = IsolatedForceNode;

/** Сила d3-force компактной укладки большой сети (ревизия 8). */
export interface CompactForce<N extends CompactForceNode = CompactForceNode> {
  (alpha: number): void;
  initialize(nodes: N[]): void;
}

/**
 * Сила d3-force компактной укладки большой сети (ревизия 8, ошибка 24bd993c):
 *  - при числе видимых мыслей ≤ {@link CLOUD_COMPACT_MIN_VISIBLE} сразу выходит —
 *    малая сеть, контрольные стенды и малые отборы получают прежнюю физику;
 *  - мягкая радиальная граница вокруг центроида видимых мыслей: вышедшая за
 *    `cloudCompactRadius(N)` мысль получает скорость к центру пропорционально
 *    превышению и `alpha` (`vx += -(x-cx)·(r-R)/r · strength · alpha`), поэтому
 *    после массового появления мыслей сеть остаётся в круге масштаба ревизии 5
 *    (вписывание ≈0,16 для ~1000 мыслей), а не расползается на десятки тысяч
 *    графовых единиц; одиночки удерживаются внутри так же;
 *  - collide ТОЛЬКО связанных мыслей друг с другом (одиночки расталкивает
 *    `createIsolatedForce`, связанные от одиночек не смещаются — вариант A
 *    сохраняется): совпавшие/пересекающиеся силуэты разводятся поровну по
 *    эффективной позиции `x + vx` через сетку ячеек 2·maxRadius;
 *  - жёсткий предел `cloudCompactHardRadius(N)` после collide возвращает
 *    вышедших на окружность и останавливает их, а предел скорости
 *    `CLOUD_COMPACT_MAX_VELOCITY` не даёт перегреву массового показа выбросить
 *    узел за bbox за один тик интеграции d3 — камера в переходном кадре также
 *    держит вписывание в целевом коридоре ≈0,15–0,17.
 */
export function createCompactForce<
  N extends CompactForceNode = CompactForceNode,
>(): CompactForce<N> {
  let nodes: N[] = [];

  interface Entry {
    node: N;
    order: number;
    x: number;
    y: number;
    radius: number;
    isolated: boolean;
  }

  const force = ((alpha: number): void => {
    const visible: Entry[] = [];
    for (let order = 0; order < nodes.length; order += 1) {
      const node = nodes[order]!;
      const x = node.x;
      const y = node.y;
      if (node.visible !== true || typeof x !== 'number' || typeof y !== 'number') continue;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      visible.push({
        node,
        order,
        x,
        y,
        radius: cloudCompactCollideRadius(node.cloudWidth, node.cloudHeight),
        isolated: isIsolatedDegree(node.degree),
      });
    }
    if (visible.length <= CLOUD_COMPACT_MIN_VISIBLE) return;

    // 1. Мягкая радиальная граница вокруг центроида видимых мыслей.
    let centerX = 0;
    let centerY = 0;
    for (const entry of visible) {
      centerX += entry.x;
      centerY += entry.y;
    }
    centerX /= visible.length;
    centerY /= visible.length;
    const limit = cloudCompactRadius(visible.length);
    const hardLimit = cloudCompactHardRadius(visible.length);
    const alphaFactor =
      Number.isFinite(alpha) && alpha > 0 ? alpha * CLOUD_COMPACT_BOUNDARY_STRENGTH : 0;
    if (alphaFactor > 0) {
      for (const entry of visible) {
        const dx = entry.x - centerX;
        const dy = entry.y - centerY;
        const distance = Math.hypot(dx, dy);
        if (distance <= limit) continue;
        const push = ((distance - limit) * alphaFactor) / distance;
        const node = entry.node;
        node.vx = (node.vx ?? 0) - dx * push;
        node.vy = (node.vy ?? 0) - dy * push;
      }
    }

    // 2. Collide только связанных мыслей друг с другом (одиночки — отдельная сила).
    let maxRadius = 0;
    for (const entry of visible) {
      if (!entry.isolated && entry.radius > maxRadius) maxRadius = entry.radius;
    }
    if (maxRadius > 0) {
      const cellSize = Math.max(1e-3, maxRadius * 2);
      const cells = new Map<string, Entry[]>();
      for (const entry of visible) {
        if (entry.isolated) continue;
        const px = entry.x + (entry.node.vx ?? 0);
        const py = entry.y + (entry.node.vy ?? 0);
        const key = `${Math.floor(px / cellSize)}:${Math.floor(py / cellSize)}`;
        const bucket = cells.get(key);
        if (bucket === undefined) cells.set(key, [entry]);
        else bucket.push(entry);
      }
      for (const entry of visible) {
        if (entry.isolated) continue;
        const ni = entry.node;
        let xi = entry.x + (ni.vx ?? 0);
        let yi = entry.y + (ni.vy ?? 0);
        const cellX = Math.floor(xi / cellSize);
        const cellY = Math.floor(yi / cellSize);
        for (let dx = -1; dx <= 1; dx += 1) {
          for (let dy = -1; dy <= 1; dy += 1) {
            const bucket = cells.get(`${cellX + dx}:${cellY + dy}`);
            if (bucket === undefined) continue;
            for (const other of bucket) {
              if (other === entry || other.order < entry.order) continue;
              const nj = other.node;
              const x = xi - (other.x + (nj.vx ?? 0));
              const y = yi - (other.y + (nj.vy ?? 0));
              const overlapLimit = entry.radius + other.radius;
              const dist2 = x * x + y * y;
              if (dist2 >= overlapLimit * overlapLimit) continue;
              let distance = Math.sqrt(dist2);
              let ux: number;
              let uy: number;
              if (distance > 1e-6) {
                ux = x / distance;
                uy = y / distance;
              } else {
                const angle = (entry.order * 0.6180339887 + other.order * 0.4142135623) * Math.PI * 2;
                ux = Math.cos(angle);
                uy = Math.sin(angle);
                distance = 0;
              }
              const half = (overlapLimit - distance) * 0.5;
              ni.vx = (ni.vx ?? 0) + ux * half;
              ni.vy = (ni.vy ?? 0) + uy * half;
              nj.vx = (nj.vx ?? 0) - ux * half;
              nj.vy = (nj.vy ?? 0) - uy * half;
              xi = entry.x + (ni.vx ?? 0);
              yi = entry.y + (ni.vy ?? 0);
            }
          }
        }
      }
    }

    // 3. Жёсткий предел (ревизия 8) — ПОСЛЕ collide, иначе collide выталкивает
    //    узел за предел уже после ограничения. Узел на стенке полностью
    //    останавливаем: иначе большая касательная скорость при интегрировании
    //    d3 (хорда `vx · velocityDecay`) снова выбрасывает его за окружность.
    for (const entry of visible) {
      const dx = entry.x - centerX;
      const dy = entry.y - centerY;
      const distance = Math.hypot(dx, dy);
      if (distance <= hardLimit) continue;
      const node = entry.node;
      const scale = hardLimit / distance;
      node.x = centerX + dx * scale;
      node.y = centerY + dy * scale;
      node.vx = 0;
      node.vy = 0;
    }

    // 4. Предел скорости всех видимых узлов (ревизия 8): перегрев массового
    //    показа не разгоняет ядро до тысяч графовых единиц за тик.
    const maxVelocity = CLOUD_COMPACT_MAX_VELOCITY;
    const maxVelocity2 = maxVelocity * maxVelocity;
    for (const entry of visible) {
      const node = entry.node;
      const vx = node.vx ?? 0;
      const vy = node.vy ?? 0;
      const speed2 = vx * vx + vy * vy;
      if (speed2 <= maxVelocity2) continue;
      const k = maxVelocity / Math.sqrt(speed2);
      node.vx = vx * k;
      node.vy = vy * k;
    }
  }) as CompactForce<N>;

  force.initialize = (next: N[]): void => {
    nodes = next;
  };

  return force;
}

/**
 * Сила пружины связи перетаскиваемой мысли во время драга (ревизия 3, 4140422b;
 * ревизия 5 — штатная волновая симуляция без lerp): базовая ×
 * {@link DRAG_LINK_STRENGTH_SCALE} (×2 — лёгкий буст для заметности волны).
 * Применяется к связям самой таскаемой мысли: остальные пружины остаются
 * базовыми, поэтому возмущение затухает от уровня к уровню. Заряд на драге не
 * усиливается (`cloudChargeStrength` базовая, тяжёлые и так отталкивают сильнее).
 */
export function cloudDragLinkStrength(spring: number): number {
  const value = Number.isFinite(spring) && spring > 0 ? spring : 0;
  return value * DRAG_LINK_STRENGTH_SCALE;
}
