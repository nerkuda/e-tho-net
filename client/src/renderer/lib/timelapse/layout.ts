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
 * драг без глобального разогрева: локальное следование соседей 1-й степени
 * (`cloudDragFollowLerp`/`cloudDragFollowPosition`), заряд не усиливается).
 *
 * Чистые функции конфигурации движка force-graph 1.52.1 (Canvas 2D + d3-force-
 * 3d) и расчёта величин, которые движок не выводит сам:
 *  - размер облачка в ГРАФОВЫХ единицах растёт с числом связей (`cloudSize`):
 *    на любом масштабе экранный размер пропорционален весу мысли, подсвеченная
 *    мысль +25 % (851c65e6); форма — пилюля панели закреплённых мыслей
 *    (`.prop-ref-cloud`, профиль `chip` фабрики `thought-cloud.ts`):
 *    скругление = половина высоты (`cloudCornerRadius`), высота 22 (иконка 18 +
 *    паддинги 1+1 + рамка 1+1); кегль 12, иконка 18, паддинги 8/2/1 и зазор 4
 *    детального наполнения — фиксированные экранные px чипа, не зависят от
 *    зума (`cloudFillMetrics`, ревизия 4, 7a6e7cdd);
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
 *    заказчиком 24.12.2026); на драге силы усиливаются (`DRAG_*`, ревизия 3,
 *    4140422b);
 *  - технический предел `CLOUD_BUDGET`: выше него облачка заменяются точками
 *    (только реально огромные сети — десятки тысяч мыслей, ревизия 3).
 */

import { DAY_MS } from './time-strip.js';

/** Базовая ширина облачка в графовых единицах (мысль без связей). */
export const CLOUD_BASE_WIDTH = 56;

/** Прибавка ширины на корень из числа видимых связей (вес = размер, 851c65e6). */
export const CLOUD_DEGREE_SCALE = 10;

/** Предельная ширина облачка в графовых единицах (до подсветки). */
export const CLOUD_MAX_WIDTH = 160;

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

/** Множитель силы пружин связей во время драга (×2.8 — связанные облачка тянутся заметно). */
export const DRAG_LINK_STRENGTH_SCALE = 2.8;

/** Затухание скоростей d3-force во время драга (меньше — легче разгон и ход). */
export const DRAG_VELOCITY_DECAY = 0.15;

/** Минимальный lerp локального следования соседа за кадр драга (тяжёлый сосед). */
export const DRAG_FOLLOW_LERP_MIN = 0.1;

/** Максимальный lerp локального следования соседа за кадр драга (лёгкий сосед). */
export const DRAG_FOLLOW_LERP_MAX = 0.2;

/** Сила отталкивания мыслей (d3-force charge, отрицательная — отталкивание). */
export const CLOUD_CHARGE_STRENGTH = -450;

/** Предел радиуса отталкивания (дальние связи не тратят проходы Barnes-Hut). */
export const CLOUD_CHARGE_DISTANCE_MAX = 1600;

/** Радиус джиттера спавна новой мысли у центра, графовые единицы (fd469055). */
export const CLOUD_SPAWN_JITTER = 48;

/** Расстояние между соседними витками начальной спирали, графовые единицы. */
export const CLOUD_INITIAL_SPACING = 115;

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
 * Размер облачка-пилюли по числу видимых связей (вес = размер, 851c65e6):
 * ширина `56 + sqrt(degree) * 10`, потолок 160; высота — как у чипа панели
 * закреплённых мыслей (22, иконка 18 + паддинги 1+1 + рамка 1+1); подсвеченная
 * мысль крупнее на 25 %. Размер задан в графовых единицах — на любом масштабе
 * экранный размер облачка пропорционален его весу; высота фиксирована, ширину
 * задаёт вес (одна строка с многоточием, как чип профиля `chip`).
 */
export function cloudSize(degree: number, highlighted: boolean): CloudSize {
  const safeDegree = Number.isFinite(degree) && degree > 0 ? degree : 0;
  let width = CLOUD_BASE_WIDTH + Math.sqrt(safeDegree) * CLOUD_DEGREE_SCALE;
  if (width > CLOUD_MAX_WIDTH) width = CLOUD_MAX_WIDTH;
  let height = CLOUD_MIN_HEIGHT;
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
export function cloudInitialPosition(index: number): [number, number] {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const radius = CLOUD_INITIAL_SPACING * Math.sqrt(index + 1);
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
 * Сила отталкивания мысли (d3-force charge): растёт с размером облачка
 * (корень из отношения ширины к базовой) — тяжёлые мысли сильнее отталкивают
 * соседей; невидимая мысль не участвует в физике (0).
 */
export function cloudChargeStrength(cloudWidth: number, visible = true): number {
  if (!visible) return 0;
  const ratio = Number.isFinite(cloudWidth) && cloudWidth > 0 ? cloudWidth / CLOUD_BASE_WIDTH : 1;
  const scale = Math.sqrt(Math.min(3, Math.max(0.5, ratio)));
  return CLOUD_CHARGE_STRENGTH * scale;
}

/**
 * Сила пружины связи во время драга (ревизия 3, 4140422b; ревизия 4 —
 * без глобального разогрева): базовая × {@link DRAG_LINK_STRENGTH_SCALE} —
 * связанные облачка заметно тянутся за перетаскиваемой мыслью. Заряд на драге
 * не усиливается (ревизия 4, 24.12.2026): сильный заряд разгонял разлёт сети.
 */
export function cloudDragLinkStrength(spring: number): number {
  const value = Number.isFinite(spring) && spring > 0 ? spring : 0;
  return value * DRAG_LINK_STRENGTH_SCALE;
}

/**
 * Коэффициент локального подтягивания соседа 1-й степени перетаскиваемой мысли
 * к равновесной дистанции за один кадр драга (ревизия 4, 24.12.2026): лёгкий
 * сосед (меньше связей) следует быстрее — коэффициент убывает с корнем из
 * степени в диапазоне [{@link DRAG_FOLLOW_LERP_MIN}, {@link DRAG_FOLLOW_LERP_MAX}]:
 * 1 связь → 0.2, 4 → 0.15, 9 → 0.133. Драг без глобального разогрева (alpha=1):
 * соседи подтягиваются локально, сеть не разлетается.
 */
export function cloudDragFollowLerp(neighborDegree: number): number {
  const degree = Number.isFinite(neighborDegree) && neighborDegree > 1 ? neighborDegree : 1;
  const lightness = 1 / Math.sqrt(degree);
  return DRAG_FOLLOW_LERP_MIN + (DRAG_FOLLOW_LERP_MAX - DRAG_FOLLOW_LERP_MIN) * lightness;
}

/**
 * Один шаг локального следования соседа за перетаскиваемой мыслью (ревизия 4,
 * 24.12.2026): сосед смещается lerp-ом к точке равновесной дистанции
 * `equilibrium` (обычно `cloudLinkDistance` ширин концов) на луче от таскаемой
 * мысли к соседу. Нет дистанции/равновесия — позиция не меняется.
 */
export function cloudDragFollowPosition(
  draggedX: number,
  draggedY: number,
  nodeX: number,
  nodeY: number,
  equilibrium: number,
  lerp: number,
): { x: number; y: number } {
  const eq = Number.isFinite(equilibrium) && equilibrium > 0 ? equilibrium : 0;
  const k = Number.isFinite(lerp) ? Math.min(1, Math.max(0, lerp)) : 0;
  const vx = nodeX - draggedX;
  const vy = nodeY - draggedY;
  const length = Math.hypot(vx, vy);
  if (!(length > 1e-6) || eq <= 0 || k <= 0) return { x: nodeX, y: nodeY };
  const targetX = draggedX + (vx / length) * eq;
  const targetY = draggedY + (vy / length) * eq;
  return {
    x: nodeX + (targetX - nodeX) * k,
    y: nodeY + (targetY - nodeY) * k,
  };
}
