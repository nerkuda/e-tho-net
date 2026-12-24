/**
 * Укладка и физика таймлапса (волна 4 ТП aa432b2b, задача ff013396;
 * требования 2996b7d6, fd469055, 851c65e6, 11338ebf, ADR 7167fbe6).
 *
 * Чистые функции конфигурации движка @cosmos.gl/graph 3.6.2 и расчёта
 * величин, которые движок не выводит сам:
 *  - параметры симуляции: связи притягивают, мысли отталкиваются; все связи
 *    равны, весов нет (2996b7d6); `simulationDecay = 400` — значение
 *    прототипа-бенчмарка (задача 9afc5bb2, укладка сходится за ~6.7 с);
 *  - новая мысль появляется в центре с детерминированным джиттером
 *    (fd469055);
 *  - чем старше последнее обращение — тем слабее пружина связи и тем дальше
 *    мысль от связанных (fd469055): сила пружины выводится из давности
 *    (18633eec), а не из данных связи — весов связей нет;
 *  - размер точки растёт с числом связей, подсвеченная мысль +25 %
 *    (851c65e6); минимальный диаметр — 3 CSS px (11338ebf).
 */

import type { GraphConfig } from '@cosmos.gl/graph';

import { DAY_MS } from './time-strip.js';

/** Сторона квадрата пространства координат cosmos (прототип-бенчмарк). */
export const TIMELAPSE_SPACE_SIZE = 4096;

/** Минимальный диаметр точки, CSS px (11338ebf). */
export const NODE_MIN_SIZE = 3;

/** Базовый диаметр точки мысли, CSS px. */
export const NODE_BASE_SIZE = 4;

/** Предельный диаметр точки мысли, CSS px. */
export const NODE_MAX_SIZE = 16;

/** Прибавка размера подсвеченной мысли (+25 %, 851c65e6). */
export const HIGHLIGHT_SIZE_SCALE = 1.25;

/** Затухание симуляции cosmos (прототип-бенчмарк: укладка сходится за ~6.7 с). */
export const TIMELAPSE_SIMULATION_DECAY = 400;

/** Возраст давности (дни), на котором пружина связи ослабевает в e раз. */
export const STALE_DAYS_SCALE = 90;

/** Минимальная сила пружины связи у самой старой мысли. */
export const LINK_STRENGTH_MIN = 0.25;

/**
 * Число видимых мыслей, выше которого DOM-слой эллипсов не строится
 * (технический предел: 30k-профиль остаётся на точках cosmos). Сеть заказчика
 * («сотни мыслей») укладывается в бюджет — эллипсы с именами на любом масштабе
 * (ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c).
 */
export const CLOUD_DOM_BUDGET = 600;

/**
 * Базовый размер эллипса-облачка, CSS px (ревизия 24.12.2026): эллипс
 * заменяет точку и облачко фабрики на любом масштабе; размер в экранных
 * пикселях растёт с числом связей (`12 + sqrt(degree) * 5`, не выше 64),
 * подсвеченная мысль +25 % (851c65e6), минимум — 12 px. Ширина заметно
 * больше высоты — форма «облачка»-эллипса.
 */
export const ELLIPSE_BASE_WIDTH = 12;

/** Предельная ширина эллипса, CSS px. */
export const ELLIPSE_MAX_WIDTH = 64;

/** Отношение высоты эллипса к ширине (вытянутый по горизонтали). */
export const ELLIPSE_ASPECT = 0.62;

/**
 * Конфигурация движка cosmos.gl для таймлапса. `enableRenderLoop: false` —
 * кадры ведёт адаптер (`renderOneFrame`), как в прототипе-бенчмарке.
 */
export function timelapseGraphConfig(overrides: GraphConfig = {}): GraphConfig {
  return {
    enableRenderLoop: false,
    enableSimulation: true,
    enableZoom: true,
    enableDrag: true,
    scalePointsOnZoom: false,
    spaceSize: TIMELAPSE_SPACE_SIZE,
    rescalePositions: false,
    curvedLinks: false,
    linkDefaultWidth: 1,
    linkWidthScale: 1,
    linkBlending: true,
    pointDefaultSize: NODE_BASE_SIZE,
    pointOpacity: 1,
    simulationDecay: TIMELAPSE_SIMULATION_DECAY,
    simulationGravity: 0.25,
    simulationRepulsion: 1,
    simulationCenter: 0,
    simulationLinkSpring: 1,
    simulationLinkDistance: 10,
    // Все связи равны (2996b7d6): без случайного разброса длины.
    simulationLinkDistRandomVariationRange: [1, 1],
    simulationFriction: 0.85,
    transitionDuration: 0,
    fitViewOnInit: false,
    showFPSMonitor: false,
    randomSeed: 1,
    renderHoveredPointRing: true,
    ...overrides,
  };
}

/** Детерминированный псевдослучайный хеш 0..1 по целому индексу. */
function hashUnit(seed: number, salt: number): number {
  let x = Math.imul((seed + 1) ^ 0x9e3779b9, salt | 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 0xffffffff;
}

/**
 * Позиция новой мысли в центре пространства с небольшим джиттером
 * (fd469055): мысли не слипаются в одну точку и расталкиваются силой
 * отталкивания.
 */
export function centerPosition(index: number, spaceSize = TIMELAPSE_SPACE_SIZE): [number, number] {
  const center = spaceSize / 2;
  const radius = spaceSize * 0.035;
  const angle = hashUnit(index, 0x68bc21eb) * Math.PI * 2;
  const distance = Math.sqrt(hashUnit(index, 0x02e5be93)) * radius;
  return [center + Math.cos(angle) * distance, center + Math.sin(angle) * distance];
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
 * Размеры точек (CSS px): базовый диаметр растёт с числом видимых связей
 * (`4 + sqrt(degree) * 2`, не выше 16), подсвеченная мысль +25 %
 * (851c65e6), минимум — 3 px (11338ebf).
 */
export function nodeSizes(degrees: Uint32Array, highlighted: Uint8Array): Float32Array {
  const sizes = new Float32Array(degrees.length);
  for (let i = 0; i < degrees.length; i += 1) {
    const degree = degrees[i] ?? 0;
    let size = NODE_BASE_SIZE + Math.sqrt(degree) * 2;
    if (size > NODE_MAX_SIZE) size = NODE_MAX_SIZE;
    if ((highlighted[i] ?? 0) !== 0) size *= HIGHLIGHT_SIZE_SCALE;
    sizes[i] = Math.max(NODE_MIN_SIZE, size);
  }
  return sizes;
}

/** Ширина и высота эллипса-облачка одной мысли, CSS px (851c65e6). */
export interface EllipseSize {
  width: number;
  height: number;
}

/**
 * Размер эллипса-облачка мысли по числу её видимых связей; подсвеченная
 * мысль +25 % (851c65e6). Размер — в экранных CSS-пикселях (не зависит от
 * масштаба): «размер говорит о весе мысли» на любом масштабе.
 */
export function ellipseSize(degree: number, highlighted: boolean): EllipseSize {
  const safeDegree = Number.isFinite(degree) && degree > 0 ? degree : 0;
  let width = ELLIPSE_BASE_WIDTH + Math.sqrt(safeDegree) * 5;
  if (width > ELLIPSE_MAX_WIDTH) width = ELLIPSE_MAX_WIDTH;
  if (highlighted) width *= HIGHLIGHT_SIZE_SCALE;
  const rounded = Math.round(width);
  return { width: rounded, height: Math.max(8, Math.round(rounded * ELLIPSE_ASPECT)) };
}
