/**
 * Укладка, физика и геометрия облачков таймлапса (волна 4 ТП aa432b2b, задача
 * ff013396; требования 2996b7d6, fd469055, 851c65e6, 11338ebf, 7a6e7cdd,
 * ADR 7167fbe6; ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c —
 * движок force-graph, облачка-силуэты в canvas на любом масштабе, вес = размер,
 * пружины с лёгкими мыслями; ревизия 3, 24.12.2026 — силуэт-пилюля панели
 * закреплённых мыслей, усиление физики драга, порог облачков поднят;
 * зависимость длины пружин от зума отменена заказчиком 24.12.2026;
 * волна 25, 28.12.2026 (ошибка 56637a57; ревизия 8 требования 7a6e7cdd,
 * спека волны 25) — наполнение облачка пропорционально облачку: левая ¼
 * ширины — зона иконки, иконка 0.4 высоты, паддинги пропорциональны высоте,
 * кегль надписи 12…64 растёт, пока полный текст влезает в зону надписи
 * (`cloudFillMetrics`); экранная толщина связи ограничена половиной высоты
 * меньшего облачка на концах (`linkScreenWidthPx`); волна 31, 29.12.2026
 * (ошибка 132656d4) — стрелки и обрезка линий упираются в контур пилюли
 * облачка (`linkEndpointClearance`: скругление = половина высоты), а не в
 * невидимый прямоугольник;
 * ревизия 5, 24.12.2026 — вес = размер виден: ширина `40 + степень·14` (кап 220),
 * высота 0.5 ширины (Москва-10 ≈ 180×90, Аптека-3 ≈ 82×41), размеры и физика —
 * штатная симуляция драга без lerp-вмешательства (буст пружин перетаскиваемой
 * мысли ×2, заряд базовый, без разогрева); ревизия 6, 25.12.2026 — градационный
 * размер: каждые 5 связей +1 ступень по 20 px (0–4 → 40, 5–9 → 60, 10–14 → 80 …
 * кап 220), высота = 0.5 ширины); ревизия 7, 25.12.2026 — изолированные мысли
 * (degree 0): заряд 0 (не отталкивают ядро), слабое притяжение к центроиду и
 * collide только одиночек (`createIsolatedForce`), физика связного графа прежняя;
 * ревизия 8, 26.12.2026 — мягкий подогрев воспроизведения (`PLAYBACK_SOFT_ALPHA`)
 * и наследование скорости соседей новыми мыслями (`cloudSpawnVelocity`).
 *
 * Чистые функции конфигурации движка force-graph 1.52.1 (Canvas 2D + d3-force-
 * 3d) и расчёта величин, которые движок не выводит сам:
 *  - размер облачка в ГРАФОВЫХ единицах ступенчато растёт с числом связей
 *    (`cloudSize`, ревизия 6): каждые 5 связей — +1 ступень по 20 px
 *    (`40 + floor(degree / 5) * 20`, кап 220), высота 0.5 ширины (не меньше 22) —
 *    на любом масштабе экранный размер пропорционален весу мысли, подсвеченная
 *    мысль +25 % (851c65e6); форма — скруглённый силуэт со
 *    скруглением = половина высоты (`cloudCornerRadius`); наполнение
 *    детального облачка пропорционально экранным размерам (`cloudFillMetrics`,
 *    волна 25): зона иконки — левая ¼ ширины, иконка — 0.4 высоты, паддинги
 *    пропорциональны высоте, кегль надписи 12…64 по влезанию полного текста;
 *  - экранная толщина связи (`linkScreenWidthPx`, волна 25): минимум из
 *    толщины по свойствам связи и половины высоты меньшего облачка на концах,
 *    не ниже 1 CSS px — линия не толще облачка на близком плане;
 *  - конец связи (стрелка и обрезка линии, `linkEndpointClearance`, волна 31):
 *    расстояние от центра облачка до его контура вдоль луча — скруглённый
 *    прямоугольник-пилюля (радиус скругления `cloudCornerRadius`) или круг
 *    технической точки; точки входа связей ложатся веером по дуге;
 *  - два профиля детализации по зуму с плавным переходом (`cloudDetailFactor`):
 *    мини-облачко (без иконки/текста внутри, имя сверху) до 48 CSS px ширины,
 *    обычное облачко (иконка + текст внутри) от 112 CSS px;
 *  - облачко-спавн: начальная раскладка — спираль Фибоначчи (`cloudInitialPosition`),
 *    новая мысль появляется в центре с детерминированным джиттером
 *    (`cloudSpawnPosition`, fd469055); во время воспроизведения новая мысль
 *    наследует часть средней скорости видимых связанных соседей
 *    (`cloudSpawnVelocity`, ревизия 8) — входит мягко, без рывка;
 *  - мягкий подогрев воспроизведения (ревизия 8): силы d3-force получают
 *    `alpha * playbackReheatScale(playing, visible, spawned)` — на паузе 1, при
 *    воспроизведении `PLAYBACK_SOFT_ALPHA`, если неизменных мыслей большинство
 *    (новых меньше половины), иначе полный alpha=1; неизменные мысли не
 *    получают импульса alpha=1; после остановки коэффициент плавно
 *    возвращается к 1 (`playbackSettleScale`, `PLAYBACK_SETTLE_RAMP_MS`);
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
 *  - технический предел `CLOUD_BUDGET`: выше него облачка заменяются точками
 *    (только реально огромные сети — десятки тысяч мыслей, ревизия 3).
 */

import { wrapTitleLines } from './export.js';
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
 * Базовый (минимальный) кегль надписи внутри детального облачка на экране,
 * CSS px (волна 25: 12 — минимум/база, растёт до {@link CLOUD_FONT_MAX_PX},
 * пока полный текст влезает в зону надписи; как у чипа панели закреплённых).
 */
export const CLOUD_FONT_PX = CLOUD_CHIP_FONT;

/**
 * Доля ширины облачка под зону иконки (волна 25): левая четверть облачка —
 * зона иконки, остальные ¾ — зона надписи.
 */
export const CLOUD_ICON_ZONE_RATIO = 0.25;

/**
 * Отношение стороны квадрата иконки к экранной высоте облачка (волна 25):
 * иконка пропорциональна облачку и масштабируется вместе с ним (без капа;
 * «мыло» растров на экстремальном зуме принято заказчиком).
 */
export const CLOUD_ICON_HEIGHT_RATIO = 0.4;

/**
 * Предельный кегль надписи детального облачка на экране, CSS px (волна 25):
 * короткое имя упирается в кап 64, даже если облачко продолжает расти.
 */
export const CLOUD_FONT_MAX_PX = 64;

/** Шаг сетки кеглей надписи, CSS px (волна 25): 12, 14, 16 … 64 — квантование 2 px. */
export const CLOUD_FONT_STEP_PX = 2;

/** Вертикальный паддинг зоны надписи — доля экранной высоты (волна 25: 1/22). */
export const CLOUD_TEXT_PAD_Y_RATIO = 1 / 22;

/** Правый паддинг зоны надписи — доля экранной высоты (волна 25: 2/22). */
export const CLOUD_TEXT_PAD_RIGHT_RATIO = 2 / 22;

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

/** Кегль имени мысли СВЕРХУ мини-облачка, CSS px (ревизия 7a6e7cdd). */
export const CLOUD_NAME_FONT_PX = 11;

/** Зазор между мини-облачком и именем над ним, CSS px. */
export const CLOUD_NAME_GAP_PX = 2;

/**
 * Высота прямоугольника имени над мини-облачком, CSS px (волна 16): раскладка
 * неперекрытий и экспорт считают по ней место имени (кегль × 1.2).
 */
export const CLOUD_NAME_HEIGHT_PX = Math.round(CLOUD_NAME_FONT_PX * 1.2);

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

/**
 * Доля alpha, которую получают силы d3-force при мягком подогреве
 * воспроизведения (ревизия 8, 26.12.2026, ошибка 24bd993c): вместо полного
 * alpha=1 (дёрганье всей сети) — дозированный импульс ~0.12; на паузе
 * коэффициент 1 (штатный полный перегрев).
 */
export const PLAYBACK_SOFT_ALPHA = 0.12;

/**
 * Доля средней скорости видимых связанных соседей, наследуемая новой мыслью
 * при воспроизведении (ревизия 8, 26.12.2026): новая мысль входит в сеть
 * вместе с её движением, а не рывком из нулевой скорости.
 */
export const PLAYBACK_SPAWN_VELOCITY_INHERIT = 0.5;

/**
 * Длительность плавного возврата сил к полным после остановки
 * воспроизведения, мс (ревизия 8): остаточная раскладка доводится плавно, без
 * рывка alpha=1 и без застывания недоселенной сети.
 */
export const PLAYBACK_SETTLE_RAMP_MS = 800;

/**
 * Задержка подсветки по наведению на паузе (волна 12, 26.12.2026, решение 8
 * ТП aa432b2b): наведение на связь или мысль (без Ctrl) подсвечивает их не
 * мгновенно, а через полсекунды; увод курсора раньше отменяет подсветку.
 */
export const HOVER_HIGHLIGHT_DELAY_MS = 500;

/**
 * Размер демо-облачка преддемонстрации новых мыслей (волна 12, решение 19 ТП):
 * всегда одинаковый и читабельный, задан в экранных CSS px и не зависит от
 * масштаба камеры. Наполнение облачка (120×44 — полный профиль: иконка и
 * надпись до двух строк) — по пропорциональной схеме волны 25 (ошибка 56637a57;
 * ревизия 8 требования 7a6e7cdd, спека волны 25): зона иконки — левая 0.25
 * ширины, иконка — 0.4 высоты облачка, кегль надписи 12…64 (кап 64, шаг 2)
 * растёт, пока полный текст влезает в зону надписи (`cloudFillMetrics`).
 */
export const DEMO_CLOUD_WIDTH_PX = 120;
export const DEMO_CLOUD_HEIGHT_PX = 44;

/** Зазор между демо-облачками в пачке (CSS px, волна 12). */
export const DEMO_PACK_GAP_PX = 12;

/** Поле от краёв холста для пачки демо-мыслей (CSS px, волна 12). */
export const DEMO_PACK_MARGIN_PX = 24;

/**
 * Время показа новой мысли на демо-слое (волна 12, уточнение решения 19 ТП):
 * короткое и одинаковое на всех скоростях — 0.4 с, «мелькнуло и полетело».
 * Скорость воспроизведения влияет не на показ, а на то, успевает ли пачка
 * завершить цикл (показ + перелёт) до следующего шага.
 */
export const DEMO_HOLD_MS = 400;

/**
 * Длительность перелёта демо-облачка к месту в схеме (волна 12, уточнение
 * решения 19 ТП): заметная траектория ~0.6–1.0 с на медленной скорости
 * (`DEMO_FLIGHT_BASE_MS / sqrt(speed)`), на быстрой короче, но не меньше
 * `DEMO_FLIGHT_MIN_MS` (0.3 с). Верхняя граница — `DEMO_FLIGHT_MAX_MS`.
 */
export const DEMO_FLIGHT_BASE_MS = 800;
export const DEMO_FLIGHT_MIN_MS = 300;
export const DEMO_FLIGHT_MAX_MS = 800;

/** Запас до следующего шага воспроизведения, чтобы слой был пуст к нему, мс (волна 12). */
export const DEMO_STEP_MARGIN_MS = 40;

/**
 * Доля перелёта, на которой облачко уже приходит точно в точку графа (волна 12):
 * к 0.9 прогресса t = 1, последний кадр перелёта совпадает с
 * graph2ScreenCoords(node) и смена на обычную отрисовку незаметна.
 */
export const DEMO_FLIGHT_LAND_FRACTION = 0.9;

/** Порог длительности перелёта для иконок на демо-облачке: ≥ 0.5 с — иконки есть (волна 12). */
export const DEMO_ICON_MIN_FLIGHT_MS = 500;

/** Минимальный масштаб демо-облачка при переполнении пачки (доля от базового, волна 12). */
export const DEMO_PACK_MIN_SCALE = 0.4;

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

/** Габариты конца связи для стрелки и обрезки линии (графовые единицы, волна 31). */
export interface LinkEndpointShape {
  /** Полуширина/полувысота облачка; `radius > 0` — круг технической точки. */
  halfWidth: number;
  halfHeight: number;
  /** Радиус технической точки (режим «points»); 0 — облачко-пилюля. */
  radius: number;
  /** Радиус скругления контура облачка (`cloudCornerRadius`, половина высоты); 0 — прямоугольник. */
  cornerRadius: number;
}

/**
 * Расстояние от центра конца связи до его контура вдоль единичного
 * направления `(ux, uy)` (волна 31, ошибка 132656d4): стрелки и обрезка линии
 * упираются в контур пилюли облачка, а не в невидимый прямоугольник.
 * Техническая точка (`radius > 0`) — её радиус; скруглённый контур облачка
 * (радиус скругления `cornerRadius` = половина высоты, `cloudCornerRadius`) —
 * луч упирается в прямой участок стороны или в дугу углового скругления
 * (решение `|t·p − (ax, ay)| = r`); `cornerRadius = 0` — прежняя прямоугольная
 * отсечка. Точки входа разных связей ложатся веером по дуге контура. Чистая
 * функция O(1) на конец связи — замена прямоугольной формуле той же стоимости;
 * общая для стрелок (`arrowHeadGeometry`) и подсветки линии (`paintHighlightLine`).
 */
export function linkEndpointClearance(
  shape: LinkEndpointShape,
  ux: number,
  uy: number,
): number {
  if (shape.radius > 0) return shape.radius;
  const len = Math.hypot(ux, uy);
  if (!(len > 0) || !Number.isFinite(len)) return 0;
  const px = Math.abs(ux) / len;
  const py = Math.abs(uy) / len;
  const hw = Number.isFinite(shape.halfWidth) && shape.halfWidth > 0 ? shape.halfWidth : 0;
  const hh = Number.isFinite(shape.halfHeight) && shape.halfHeight > 0 ? shape.halfHeight : 0;
  if (!(hw > 0) && !(hh > 0)) return 0;
  // Прямой участок стороны: пересечение луча с габаритным прямоугольником.
  const tx = px > 1e-9 ? hw / px : Number.POSITIVE_INFINITY;
  const ty = py > 1e-9 ? hh / py : Number.POSITIVE_INFINITY;
  const tSide = Math.min(tx, ty);
  const maxRadius = Math.min(hw, hh);
  const r =
    Number.isFinite(shape.cornerRadius) && shape.cornerRadius > 0
      ? Math.min(shape.cornerRadius, maxRadius)
      : 0;
  if (!(r > 0)) {
    return Number.isFinite(tSide) ? tSide : 0;
  }
  const ax = hw - r;
  const ay = hh - r;
  // Луч выходит через прямой участок стороны, а не через дугу скругления.
  if (tSide * px <= ax + 1e-9 || tSide * py <= ay + 1e-9) {
    return Number.isFinite(tSide) ? tSide : 0;
  }
  // Дуга углового скругления: |t·p − (ax, ay)| = r, положительный корень.
  const b = ax * px + ay * py;
  const disc = b * b - (ax * ax + ay * ay - r * r);
  if (!(disc >= 0)) return Number.isFinite(tSide) ? tSide : 0;
  return b + Math.sqrt(disc);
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

/**
 * Альфа стрелки направления связи по экранным ширинам её концов (волна 18,
 * ошибка 37f1b0c7): минимум `cloudDetailFactor` источника и цели. Оба конца
 * ≥ {@link CLOUD_FULL_MIN_PX} (112 px) — стрелка полная (1); в зоне
 * {@link CLOUD_MINI_MAX_PX}…{@link CLOUD_FULL_MIN_PX} (48–112 px) — плавное
 * smoothstep-затухание той же формы, что наполнение облачка; любой конец
 * ≤ 48 px (мини-облачко) — 0, стрелка не рисуется вовсе. Одна чистая функция
 * для экрана, подсветки, экспорта и `probe()`; подсветка и цвет на альфу не
 * влияют — только ширины концов.
 */
export function linkArrowAlpha(sourceScreenWidthPx: number, targetScreenWidthPx: number): number {
  return Math.min(cloudDetailFactor(sourceScreenWidthPx), cloudDetailFactor(targetScreenWidthPx));
}

/** Режим облачков кадра (волна 16): имена над мини-облачками — только в облачках. */
export type CloudNameCloudMode = 'clouds' | 'points' | 'none';

/** Место имени над мини-облачком в кадре (probe, волна 16). */
export type CloudNamePlacement = 'above' | 'below' | 'none';

/** Причина, по которой имя над мини-облачком не рисуется (probe, волна 16). */
export type CloudNameSuppressReason = 'size' | 'inactive' | 'collision';

/** Результат раскладки имени одной мысли в кадре (волна 16). */
export interface CloudNameLayoutEntry {
  /** Имя рисуется в этом кадре (`placement !== 'none'`). */
  shown: boolean;
  /** Место имени: над облачком, под ним или не рисуется. */
  placement: CloudNamePlacement;
  /** Причина отсутствия имени (`null` — имя показано или вне правил имени). */
  reason: CloudNameSuppressReason | null;
}

/** Вход кандидата раскладки имён в кадре (экранные CSS px, волна 16). */
export interface CloudNameCandidate {
  /** id мысли. */
  id: string;
  /** Число видимых связей мысли (вес — порядок раскладки). */
  degree: number;
  /** Экранный центр облачка от левого верхнего угла холста, CSS px. */
  screenX: number;
  screenY: number;
  /** Экранный размер облачка, CSS px. */
  screenWidth: number;
  screenHeight: number;
  /** Профиль детализации (`cloudDetailFactor`). */
  detail: number;
  /** Мысль неактивна на дату кадра. */
  inactive: boolean;
  /** Облачко под курсором на паузе (`hoveredNodeId`). */
  hovered: boolean;
  /** Открытая мысль (`currentThoughtId`). */
  open: boolean;
  /** Силуэт мысли в кадре (`cloudSilhouetteInView`). */
  inView: boolean;
  /** Есть непустой заголовок. */
  hasTitle: boolean;
  /** Измеренная ширина усечённой подписи, CSS px (0 — нечего рисовать). */
  nameWidth: number;
}

/** Вход раскладки имён кадра (волна 16): общая для экрана, экспорта и probe. */
export interface CloudNameLayoutInput {
  candidates: readonly CloudNameCandidate[];
  /** Настройка «Минимальный размер мысли для отображения текста», CSS px. */
  minNameWidthPx: number;
  /** Активен ли отбор: видимые активные мысли получают имя всегда. */
  selectionActive: boolean;
  /** Режим облачков кадра: в точках и пусто имён нет. */
  cloudMode: CloudNameCloudMode;
  /** Высота прямоугольника имени, CSS px; по умолчанию `CLOUD_NAME_HEIGHT_PX`. */
  nameHeight: number;
  /** Зазор между облачком и именем, CSS px; по умолчанию `CLOUD_NAME_GAP_PX`. */
  gapPx: number;
}

/** Прямоугольник имени в экранных CSS px. */
export interface CloudNameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Прямоугольник имени над облачком или под ним (волна 16). */
export function cloudNameRect(
  candidate: Pick<
    CloudNameCandidate,
    'screenX' | 'screenY' | 'screenWidth' | 'screenHeight' | 'nameWidth'
  >,
  placement: 'above' | 'below',
  nameHeight: number = CLOUD_NAME_HEIGHT_PX,
  gapPx: number = CLOUD_NAME_GAP_PX,
): CloudNameRect {
  const h = Number.isFinite(nameHeight) && nameHeight > 0 ? nameHeight : CLOUD_NAME_HEIGHT_PX;
  const gap = Number.isFinite(gapPx) && gapPx >= 0 ? gapPx : CLOUD_NAME_GAP_PX;
  const halfHeight = Number.isFinite(candidate.screenHeight) ? candidate.screenHeight / 2 : 0;
  const width =
    Number.isFinite(candidate.nameWidth) && candidate.nameWidth > 0 ? candidate.nameWidth : 0;
  const left = candidate.screenX - width / 2;
  const top =
    placement === 'above'
      ? candidate.screenY - halfHeight - gap - h
      : candidate.screenY + halfHeight + gap;
  return { left, top, width, height: h };
}

/** Пересекаются ли прямоугольники имён (касание сторон — не пересечение). */
export function cloudNameRectsOverlap(a: CloudNameRect, b: CloudNameRect): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

/** Входит ли кандидат в группу «всегда с именем» (волна 16, правила 3–4). */
export function cloudNameAlways(candidate: CloudNameCandidate, selectionActive: boolean): boolean {
  if (candidate.hovered || candidate.open) return true;
  return selectionActive && !candidate.inactive;
}

/** Порядок кандидатов раскладки: вес по убыванию, при равенстве — по id (волна 16). */
export function cloudNameOrder(
  a: Pick<CloudNameCandidate, 'id' | 'degree'>,
  b: Pick<CloudNameCandidate, 'id' | 'degree'>,
): number {
  const da = Number.isFinite(a.degree) && a.degree > 0 ? a.degree : 0;
  const db = Number.isFinite(b.degree) && b.degree > 0 ? b.degree : 0;
  if (da !== db) return db - da;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Раскладка имён над мини-облачками в кадре (волна 16, ошибка 24bd993c):
 * чистая функция, общая для экрана, экспорта ролика и `probe()`. Считается
 * один раз на кадр до обхода узлов.
 *
 * Правила (арбитраж 26.12.2026):
 *  - имя — только в режиме облачков, для мысли в кадре с непустым заголовком
 *    и мини-профилем (`detail < 0.99`); детальное облачко — `size`;
 *  - «всегда с именем» (над облачком, перекрытия допустимы): облачко под
 *    курсором, открытая мысль, при активном отборе — видимая активная мысль;
 *  - неактивная мысль — только при наведении или если она открыта (`inactive`);
 *  - экранная ширина облачка меньше настройки — `size`;
 *  - остальные кандидаты — по убыванию числа видимых связей, при равенстве
 *    по id: прямоугольник имени центрирован по облачку; место над облачком
 *    (зазор 2 px), занято — под ним, занято и там — `collision` (только при
 *    наведении). Занятыми считаются прямоугольники уже размещённых имён,
 *    включая «всегда»; силуэты облачков — нет.
 */
export function layoutCloudNames(input: CloudNameLayoutInput): Map<string, CloudNameLayoutEntry> {
  const result = new Map<string, CloudNameLayoutEntry>();
  const nameHeight =
    Number.isFinite(input.nameHeight) && input.nameHeight > 0
      ? input.nameHeight
      : CLOUD_NAME_HEIGHT_PX;
  const gapPx =
    Number.isFinite(input.gapPx) && input.gapPx >= 0 ? input.gapPx : CLOUD_NAME_GAP_PX;
  const minWidth =
    Number.isFinite(input.minNameWidthPx) && input.minNameWidthPx > 0 ? input.minNameWidthPx : 0;

  for (const c of input.candidates) {
    result.set(c.id, { shown: false, placement: 'none', reason: null });
  }
  if (input.cloudMode !== 'clouds') return result;

  const always: CloudNameCandidate[] = [];
  const colliding: CloudNameCandidate[] = [];
  for (const c of input.candidates) {
    const entry: CloudNameLayoutEntry = { shown: false, placement: 'none', reason: null };
    result.set(c.id, entry);
    if (!c.inView) continue;
    if (!c.hasTitle || !(c.nameWidth > 0)) continue;
    if (!Number.isFinite(c.detail) || c.detail >= 0.99) {
      entry.reason = 'size';
      continue;
    }
    const isAlways = cloudNameAlways(c, input.selectionActive);
    if (!isAlways && c.inactive) {
      entry.reason = 'inactive';
      continue;
    }
    if (!isAlways && !(c.screenWidth >= minWidth)) {
      entry.reason = 'size';
      continue;
    }
    if (isAlways) always.push(c);
    else colliding.push(c);
  }

  const occupied: CloudNameRect[] = [];
  for (const c of always) {
    const entry = result.get(c.id);
    if (entry === undefined) continue;
    entry.shown = true;
    entry.placement = 'above';
    entry.reason = null;
    occupied.push(cloudNameRect(c, 'above', nameHeight, gapPx));
  }

  colliding.sort(cloudNameOrder);
  for (const c of colliding) {
    const entry = result.get(c.id);
    if (entry === undefined) continue;
    const above = cloudNameRect(c, 'above', nameHeight, gapPx);
    if (!occupied.some((rect) => cloudNameRectsOverlap(rect, above))) {
      entry.shown = true;
      entry.placement = 'above';
      entry.reason = null;
      occupied.push(above);
      continue;
    }
    const below = cloudNameRect(c, 'below', nameHeight, gapPx);
    if (!occupied.some((rect) => cloudNameRectsOverlap(rect, below))) {
      entry.shown = true;
      entry.placement = 'below';
      entry.reason = null;
      occupied.push(below);
      continue;
    }
    entry.shown = false;
    entry.placement = 'none';
    entry.reason = 'collision';
  }
  return result;
}

/** Задержка пересчёта раскладки имён без жеста, мс (волна 16, ревизия 12). */
export const CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150;

/**
 * Запас стабильности для включения подавленного имени, CSS px (волна 16,
 * ревизия 12): ранее подавленное (или новое) имя включается, только если его
 * прямоугольник, расширенный на этот запас со всех сторон, строго не пересекает
 * уже размещённые имена. Запас не участвует в проверке перекрытий: размещённые
 * прямоугольники всегда без запаса, перекрытий нет по построению.
 */
export const CLOUD_NAME_LAYOUT_MARGIN_PX = 12;

/**
 * Снимок геометрии кандидатов кадра (волна 16, ревизия 12): плоский массив
 * [screenX, screenY, screenWidth, nameWidth] на кандидата. Адаптер сравнивает
 * соседние снимки, чтобы отличить движение раскладки от покоя без хранения
 * объектов кандидатов.
 */
function cloudNameGeometry(candidates: readonly CloudNameCandidate[]): Float32Array {
  const snapshot = new Float32Array(candidates.length * 4);
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]!;
    snapshot[i * 4] = c.screenX;
    snapshot[i * 4 + 1] = c.screenY;
    snapshot[i * 4 + 2] = c.screenWidth;
    snapshot[i * 4 + 3] = c.nameWidth;
  }
  return snapshot;
}

/** Сдвиг геометрии кандидатов между вызовами адаптера, CSS px (максимум по полям). */
function cloudNameGeometryShift(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let max = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > max) max = d;
  }
  return max;
}

/** Порог «раскладка ещё движется» между соседними кадрами, CSS px (ревизия 12). */
export const CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0.05;

/** Вход стабилизации раскладки имён по предыдущему кадру (волна 16, ревизия 12). */
export interface CloudNameStabilizeInput extends CloudNameLayoutInput {
  /** Раскладка предыдущего пересчёта; `null` — точная раскладка без гистерезиса. */
  previous: ReadonlyMap<string, CloudNameLayoutEntry> | null;
  /** Запас включения подавленного имени, CSS px; по умолчанию `CLOUD_NAME_LAYOUT_MARGIN_PX`. */
  marginPx?: number;
}

/** Прямоугольник с отступом-запасом со всех сторон (CSS px). */
function cloudNameRectWithMargin(rect: CloudNameRect, marginPx: number): CloudNameRect {
  const margin = Number.isFinite(marginPx) && marginPx > 0 ? marginPx : 0;
  return {
    left: rect.left - margin,
    top: rect.top - margin,
    width: rect.width + margin * 2,
    height: rect.height + margin * 2,
  };
}

/** Нормализованные параметры раскладки имени (высота, зазор, порог ширины). */
function cloudNameLayoutParams(input: CloudNameLayoutInput): {
  nameHeight: number;
  gapPx: number;
  minWidth: number;
} {
  return {
    nameHeight:
      Number.isFinite(input.nameHeight) && input.nameHeight > 0
        ? input.nameHeight
        : CLOUD_NAME_HEIGHT_PX,
    gapPx: Number.isFinite(input.gapPx) && input.gapPx >= 0 ? input.gapPx : CLOUD_NAME_GAP_PX,
    minWidth: Number.isFinite(input.minNameWidthPx) && input.minNameWidthPx > 0 ? input.minNameWidthPx : 0,
  };
}

/**
 * Стабильная раскладка имён по предыдущему пересчёту (волна 16, ревизия 12):
 * чистая гистерезисная надстройка над точной `layoutCloudNames`, которая
 * остаётся детерминированной и точной для экспорта и при первом пересчёте.
 *
 * Конструкция (арбитраж 27.12.2026, ревизия 12):
 *  - перекрытий нет никогда: единственный предикат конфликта — строгое
 *    пересечение прямоугольников `cloudNameRectsOverlap` (касание сторон —
 *    не пересечение); допуска на перекрытие нет ни в удержании, ни во
 *    включении, ни в покое, ни в движении;
 *  - один проход по весу (`cloudNameOrder`): «всегда с именем» первыми, их
 *    прямоугольники заняты (перекрытия внутри «всегда» допустимы); далее все
 *    прочие кандидаты в порядке точной раскладки, без деления на «ранее
 *    показанные» и «новые»; при конфликте уступает более лёгкий;
 *  - гистерезис — только асимметрией запаса: ранее показанное имя сохраняет
 *    прежнюю сторону (`above`/`below`), если его прямоугольник строго не
 *    пересекает уже размещённые; иначе пробует другую сторону (строгое
 *    пересечение); иначе `collision`. Ранее подавленное или новое имя
 *    включается, только если его прямоугольник, расширенный на запас
 *    `marginPx` со всех сторон, строго не пересекает уже размещённые;
 *    размещённый прямоугольник всегда берётся без запаса;
 *  - не прошедшие правила (размер, неактивность, режим, видимость) берутся
 *    из точной раскладки без изменений;
 *  - `previous = null` возвращает точную раскладку.
 */
export function stabilizeCloudNameLayout(
  input: CloudNameStabilizeInput,
): Map<string, CloudNameLayoutEntry> {
  const exact = layoutCloudNames(input);
  const previous = input.previous;
  if (previous === null || input.cloudMode !== 'clouds') return exact;
  const { nameHeight, gapPx } = cloudNameLayoutParams(input);
  const marginPx =
    input.marginPx !== undefined && Number.isFinite(input.marginPx) && input.marginPx >= 0
      ? input.marginPx
      : CLOUD_NAME_LAYOUT_MARGIN_PX;

  const result = new Map<string, CloudNameLayoutEntry>();
  for (const c of input.candidates) {
    const entry = exact.get(c.id);
    result.set(
      c.id,
      entry !== undefined ? { ...entry } : { shown: false, placement: 'none', reason: null },
    );
  }

  const occupied: CloudNameRect[] = [];
  const always: CloudNameCandidate[] = [];
  const colliding: CloudNameCandidate[] = [];
  for (const c of input.candidates) {
    const entry = exact.get(c.id);
    if (entry === undefined) continue;
    if (entry.shown && cloudNameAlways(c, input.selectionActive)) {
      always.push(c);
      continue;
    }
    if (entry.shown || entry.reason === 'collision') colliding.push(c);
  }

  for (const c of always) {
    occupied.push(cloudNameRect(c, 'above', nameHeight, gapPx));
  }

  colliding.sort(cloudNameOrder);
  for (const c of colliding) {
    const prev = previous.get(c.id);
    const prevPlacement =
      prev !== undefined &&
      prev.shown &&
      (prev.placement === 'above' || prev.placement === 'below')
        ? prev.placement
        : null;
    let placement: 'above' | 'below' | null = null;
    let rect: CloudNameRect | null = null;
    if (prevPlacement !== null) {
      const keptRect = cloudNameRect(c, prevPlacement, nameHeight, gapPx);
      if (!occupied.some((other) => cloudNameRectsOverlap(other, keptRect))) {
        placement = prevPlacement;
        rect = keptRect;
      } else {
        const alternative = prevPlacement === 'above' ? 'below' : 'above';
        const candidateRect = cloudNameRect(c, alternative, nameHeight, gapPx);
        if (!occupied.some((other) => cloudNameRectsOverlap(other, candidateRect))) {
          placement = alternative;
          rect = candidateRect;
        }
      }
    } else {
      for (const p of ['above', 'below'] as const) {
        const candidateRect = cloudNameRect(c, p, nameHeight, gapPx);
        const withMargin = cloudNameRectWithMargin(candidateRect, marginPx);
        if (!occupied.some((other) => cloudNameRectsOverlap(other, withMargin))) {
          placement = p;
          rect = candidateRect;
          break;
        }
      }
    }
    if (placement !== null && rect !== null) {
      occupied.push(rect);
      result.set(c.id, { shown: true, placement, reason: null });
    } else {
      result.set(c.id, { shown: false, placement: 'none', reason: 'collision' });
    }
  }
  return result;
}

/**
 * Действует ли ещё предыдущая раскладка на текущих кандидатах (ревизия 12):
 * каждая показанная запись соответствует пригодному кандидату, «всегда»
 * стоит сверху, а среди размещённых имён нет ни одной пары со строгим
 * пересечением (кроме пар «всегда»–«всегда»). Проверяется на каждом кадре
 * дебаунса, чтобы движение узлов между пересчётами не оставляло видимых
 * перекрытий.
 */
function cloudNameLayoutStillValid(
  layout: ReadonlyMap<string, CloudNameLayoutEntry>,
  input: CloudNameLayoutInput,
): boolean {
  const { nameHeight, gapPx, minWidth } = cloudNameLayoutParams(input);
  if (input.cloudMode !== 'clouds') {
    for (const entry of layout.values()) {
      if (entry.shown) return false;
    }
    return true;
  }
  const byId = new Map<string, CloudNameCandidate>();
  for (const c of input.candidates) byId.set(c.id, c);
  const placed: Array<{ rect: CloudNameRect; always: boolean }> = [];
  for (const [id, entry] of layout) {
    if (!entry.shown) continue;
    const c = byId.get(id);
    if (c === undefined) return false;
    if (!c.inView || !c.hasTitle || !(c.nameWidth > 0)) return false;
    if (!Number.isFinite(c.detail) || c.detail >= 0.99) return false;
    const isAlways = cloudNameAlways(c, input.selectionActive);
    if (!isAlways && c.inactive) return false;
    if (!isAlways && !(c.screenWidth >= minWidth)) return false;
    if (isAlways) {
      if (entry.placement !== 'above') return false;
      placed.push({ rect: cloudNameRect(c, 'above', nameHeight, gapPx), always: true });
    } else {
      const placement = entry.placement;
      if (placement !== 'above' && placement !== 'below') return false;
      placed.push({ rect: cloudNameRect(c, placement, nameHeight, gapPx), always: false });
    }
  }
  for (let i = 0; i < placed.length; i += 1) {
    const a = placed[i]!;
    for (let j = i + 1; j < placed.length; j += 1) {
      const b = placed[j]!;
      if (a.always && b.always) continue;
      if (cloudNameRectsOverlap(a.rect, b.rect)) return false;
    }
  }
  return true;
}

/** Контекст кадра для адаптера стабильной раскладки имён (волна 16, ревизия 12). */
export interface CloudNameLayoutAdapterContext {
  /** Экранное смещение камеры по X, CSS px (zoom transform translate). */
  cameraX: number;
  /** Экранное смещение камеры по Y, CSS px. */
  cameraY: number;
  /** Масштаб камеры (zoom). */
  scale: number;
  /** Мысль под курсором на паузе. */
  hoveredId: string | null;
  /** Открытая мысль. */
  openId: string | null;
  /** Активен ли драг мысли: пересчёт каждый кадр немедленно. */
  dragActive: boolean;
  /** Настройка «Максимальная ширина подписи мысли», CSS px (входит в ширину имени). */
  maxNameWidthPx: number;
}

/** Состояние адаптера стабильной раскладки имён между кадрами (волна 16, ревизия 12). */
export interface CloudNameLayoutAdapterState {
  /** Раскладка последнего пересчёта (стабилизированная или точная). */
  readonly layout: Map<string, CloudNameLayoutEntry>;
  /** Момент последнего пересчёта, мс (монотонное время кадра). */
  readonly updatedAtMs: number;
  /** Снимок геометрии кандидатов предыдущего пересчёта. */
  readonly geometry: Float32Array;
  /** Последний пересчёт применял гистерезис (нужен финальный точный кадр покоя). */
  readonly hysteresisActive: boolean;
  readonly cameraX: number;
  readonly cameraY: number;
  readonly scale: number;
  readonly hoveredId: string | null;
  readonly openId: string | null;
  readonly dragActive: boolean;
  readonly cloudMode: CloudNameCloudMode;
  readonly minNameWidthPx: number;
  readonly selectionActive: boolean;
  readonly maxNameWidthPx: number;
}

/** Собрать состояние адаптера стабильной раскладки имён. */
function makeCloudNameLayoutAdapterState(
  layout: Map<string, CloudNameLayoutEntry>,
  geometry: Float32Array,
  hysteresisActive: boolean,
  updatedAtMs: number,
  context: CloudNameLayoutAdapterContext,
  input: CloudNameLayoutInput,
): CloudNameLayoutAdapterState {
  return {
    layout,
    updatedAtMs,
    geometry,
    hysteresisActive,
    cameraX: context.cameraX,
    cameraY: context.cameraY,
    scale: context.scale,
    hoveredId: context.hoveredId,
    openId: context.openId,
    dragActive: context.dragActive,
    cloudMode: input.cloudMode,
    minNameWidthPx: input.minNameWidthPx,
    selectionActive: input.selectionActive,
    maxNameWidthPx: context.maxNameWidthPx,
  };
}

/**
 * Кадр адаптера стабильной раскладки имён (волна 16, ревизия 12): дебаунс
 * 150 мс без жеста, немедленный пересчёт при жесте (драг, колесо/изменение
 * камеры, наведение) и смене состояния раскладки (настройки, отбор, открытая
 * мысль, режим облачков). При пересчёте — гистерезис
 * `stabilizeCloudNameLayout` по предыдущей раскладке (один проход по весу,
 * гистерезис только запасом, без допуска перекрытия). Чистая функция: время и
 * контекст передаёт вызывающий.
 *
 * Внутри окна дебаунса без жеста возвращается ровно предыдущее состояние, пока
 * предыдущая раскладка остаётся неперекрывающейся на текущей геометрии; если
 * узлы сдвинулись и дали строгое пересечение показанных имён, раскладка
 * пересчитывается немедленно. В покое (сдвиг геометрии не больше
 * `CLOUD_NAME_LAYOUT_MOTION_EPS_PX` после окна дебаунса) выдаётся точная
 * `layoutCloudNames` без гистерезиса. Флаг `hysteresisActive` сообщает
 * движку, что после окна дебаунса нужен финальный точный кадр покоя.
 */
export function advanceCloudNameLayout(
  previous: CloudNameLayoutAdapterState | null,
  input: CloudNameLayoutInput,
  context: CloudNameLayoutAdapterContext,
  nowMs: number,
): CloudNameLayoutAdapterState {
  const geometry = cloudNameGeometry(input.candidates);
  if (previous === null) {
    return makeCloudNameLayoutAdapterState(
      layoutCloudNames(input),
      geometry,
      false,
      nowMs,
      context,
      input,
    );
  }
  const gesture = context.dragActive;
  const immediate =
    gesture ||
    previous.dragActive !== context.dragActive ||
    previous.cameraX !== context.cameraX ||
    previous.cameraY !== context.cameraY ||
    previous.scale !== context.scale ||
    previous.hoveredId !== context.hoveredId ||
    previous.openId !== context.openId ||
    previous.cloudMode !== input.cloudMode ||
    previous.minNameWidthPx !== input.minNameWidthPx ||
    previous.selectionActive !== input.selectionActive ||
    previous.maxNameWidthPx !== context.maxNameWidthPx;
  if (
    !immediate &&
    nowMs >= previous.updatedAtMs &&
    nowMs - previous.updatedAtMs < CLOUD_NAME_LAYOUT_DEBOUNCE_MS
  ) {
    if (cloudNameLayoutStillValid(previous.layout, input)) return previous;
    const layout = stabilizeCloudNameLayout({
      ...input,
      previous: previous.layout,
      marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,
    });
    return makeCloudNameLayoutAdapterState(
      layout,
      geometry,
      input.cloudMode === 'clouds',
      nowMs,
      context,
      input,
    );
  }
  const moving = cloudNameGeometryShift(previous.geometry, geometry) > CLOUD_NAME_LAYOUT_MOTION_EPS_PX;
  if (!immediate && !moving) {
    return makeCloudNameLayoutAdapterState(
      layoutCloudNames(input),
      geometry,
      false,
      nowMs,
      context,
      input,
    );
  }
  const layout = stabilizeCloudNameLayout({
    ...input,
    previous: previous.layout,
    marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,
  });
  return makeCloudNameLayoutAdapterState(
    layout,
    geometry,
    input.cloudMode === 'clouds',
    nowMs,
    context,
    input,
  );
}

export function cloudSilhouetteInView(
  screenX: number,
  screenY: number,
  screenWidth: number,
  screenHeight: number,
  viewWidth: number,
  viewHeight: number,
): boolean {
  if (!(viewWidth > 0) || !(viewHeight > 0)) return true;
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return false;
  const halfWidth = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth / 2 : 0;
  const halfHeight = Number.isFinite(screenHeight) && screenHeight > 0 ? screenHeight / 2 : 0;
  return (
    screenX - halfWidth <= viewWidth &&
    screenX + halfWidth >= 0 &&
    screenY - halfHeight <= viewHeight &&
    screenY + halfHeight >= 0
  );
}

/** Измеритель текста надписи облачка: ширина строки при кегле `fontPx`, CSS px. */
export type CloudTextMeasure = (text: string, fontPx: number) => number;

/** Начертание надписи облачка (влияет на меру текста, волна 25). */
export interface CloudFillStyle {
  bold?: boolean;
  italic?: boolean;
}

/**
 * Метрики детального наполнения облачка на экране (CSS px, волна 25): зона
 * иконки — левая ¼ ширины, иконка пропорциональна высоте (0.4h), зона надписи —
 * остальные ¾ с паддингами от высоты; кегль подобран по влезанию полного текста
 * (сетка 12…64 шагом 2). Геометрия и кегль — одна функция для экрана, подсветки,
 * экспорта и `probe()`.
 */
export interface CloudFillMetrics {
  /** Экранная ширина облачка, CSS px (нормализована: нечисло/≤0 → 0). */
  w: number;
  /** Экранная высота облачка, CSS px (нормализована: нечисло/≤0 → 0). */
  h: number;
  /** Ширина зоны иконки (левая ¼ ширины облачка), CSS px. */
  iconZoneWidth: number;
  /** Сторона квадрата иконки (0.4 экранной высоты облачка), CSS px. */
  iconSize: number;
  /** Центр иконки по X относительно центра облачка, CSS px. */
  iconCenterX: number;
  /** Левый край иконки относительно левого края облачка, CSS px. */
  iconLeft: number;
  /** Вертикальный паддинг зоны надписи, CSS px (≥ 1). */
  padTop: number;
  /** Правый паддинг зоны надписи, CSS px (≥ 1). */
  padRight: number;
  /** Левый край текста относительно центра облачка, CSS px. */
  textLeft: number;
  /** Доступная ширина текста, CSS px (0.75w − padRight, ≥ 0). */
  maxTextWidth: number;
  /** Кегль надписи из сетки 12…64 шаг 2 (минимум/база — 12). */
  fontPx: number;
  /** Высота строки текста при подобранном кегле (кегль × 1.25). */
  lineHeight: number;
  /** Сколько строк помещается по высоте облачка при подобранном кегле (≥ 1). */
  maxLines: number;
  /** Строки надписи (перенос по словам/символам; при невлизании — с многоточием). */
  lines: string[];
  /** Полный текст не влез даже при 12 px — показан текущий перенос с многоточием. */
  truncated: boolean;
}

/**
 * Метрики наполнения детального облачка по его экранному размеру (волна 25,
 * ошибка 56637a57): зона иконки — левая ¼ ширины (`CLOUD_ICON_ZONE_RATIO`),
 * иконка — 0.4 экранной высоты (`CLOUD_ICON_HEIGHT_RATIO`, без капа, «мыло»
 * растров принято заказчиком), паддинги пропорциональны высоте (1/22 и 2/22,
 * минимум 1 px), зона надписи — остальные ¾ ширины.
 *
 * Кегль надписи (минимум 12, кап 64, шаг 2): пока полный текст (нормализация
 * пробелов, перенос по словам и длинным словам по символам) не влезает в
 * `≤ maxLines(f)` строк зоны надписи — кегль 12; когда влезает при 12 —
 * максимальный кегль сетки 12..64 (бинарный поиск, монотонно), при котором
 * полный текст ещё влезает. Длинное имя, не помещающееся при 12, — 12 px +
 * текущий перенос с многоточием (`truncated = true`). Пустое название или нет
 * измерителя — 12 px и пустые строки; геометрия считается всегда.
 */
export function cloudFillMetrics(
  screenWidth: number,
  screenHeight: number,
  title = '',
  measure: CloudTextMeasure | null = null,
  style: CloudFillStyle = {},
): CloudFillMetrics {
  void style;
  const w = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth : 0;
  const h = Number.isFinite(screenHeight) && screenHeight > 0 ? screenHeight : 0;
  const iconZoneWidth = w * CLOUD_ICON_ZONE_RATIO;
  const iconSize = h * CLOUD_ICON_HEIGHT_RATIO;
  const iconCenterX = -w / 2 + iconZoneWidth / 2;
  const iconLeft = iconZoneWidth / 2 - iconSize / 2;
  const padTop = Math.max(1, Math.round(h * CLOUD_TEXT_PAD_Y_RATIO));
  const padRight = Math.max(1, Math.round(h * CLOUD_TEXT_PAD_RIGHT_RATIO));
  const textLeft = -w / 2 + iconZoneWidth;
  const maxTextWidth = Math.max(0, w - iconZoneWidth - padRight);
  const lineHeightFor = (f: number): number =>
    Math.max(1, Math.round(f * CLOUD_LINE_HEIGHT_RATIO));
  const maxLinesFor = (f: number): number =>
    Math.max(1, Math.floor(Math.max(0, h - padTop * 2) / lineHeightFor(f)));
  const normalized = title.replace(/\s+/g, ' ').trim();
  if (normalized === '' || measure === null) {
    const fontPx = CLOUD_FONT_PX;
    return {
      w,
      h,
      iconZoneWidth,
      iconSize,
      iconCenterX,
      iconLeft,
      padTop,
      padRight,
      textLeft,
      maxTextWidth,
      fontPx,
      lineHeight: lineHeightFor(fontPx),
      maxLines: maxLinesFor(fontPx),
      lines: [],
      truncated: false,
    };
  }
  const measureAt = (f: number): ((text: string) => number) => (text) => measure(text, f);
  /** Полный текст (без многоточия) при кегле f укладывается в maxLines(f) строк. */
  const fits = (f: number): boolean => {
    if (!(maxTextWidth > 0)) return false;
    const full = wrapTitleLines(normalized, maxTextWidth, measureAt(f), Number.POSITIVE_INFINITY);
    return full.length > 0 && full.length <= maxLinesFor(f);
  };
  let fontPx: number;
  let truncated: boolean;
  if (!fits(CLOUD_FONT_PX)) {
    fontPx = CLOUD_FONT_PX;
    truncated = true;
  } else {
    let lo = 0;
    let hi = Math.floor((CLOUD_FONT_MAX_PX - CLOUD_FONT_PX) / CLOUD_FONT_STEP_PX);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(CLOUD_FONT_PX + mid * CLOUD_FONT_STEP_PX)) lo = mid;
      else hi = mid - 1;
    }
    fontPx = CLOUD_FONT_PX + lo * CLOUD_FONT_STEP_PX;
    truncated = false;
  }
  const lineHeight = lineHeightFor(fontPx);
  const maxLines = maxLinesFor(fontPx);
  const lines = wrapTitleLines(normalized, maxTextWidth, measureAt(fontPx), maxLines);
  return {
    w,
    h,
    iconZoneWidth,
    iconSize,
    iconCenterX,
    iconLeft,
    padTop,
    padRight,
    textLeft,
    maxTextWidth,
    fontPx,
    lineHeight,
    maxLines,
    lines,
    truncated,
  };
}

/**
 * Экранная толщина линии связи (CSS px, волна 25, ошибка 56637a57): минимум из
 * толщины «по свойствам» (`baseScreenWidthPx`, уже с ростом при приближении) и
 * половины высоты меньшего облачка на концах — линия никогда не толще облачка.
 * Толщина «по свойствам» нормализуется (`нечисло/≤0 → 1`), нечисловые/≤0
 * высоты концов отключают кап (`max(1, base)`), пол 1 CSS px сохраняется.
 * Чистая функция: одна для обычной линии, подсветки, экспорта и `probe()`.
 */
export function linkScreenWidthPx(
  baseScreenWidthPx: number,
  sourceScreenHeightPx: number,
  targetScreenHeightPx: number,
): number {
  const base =
    Number.isFinite(baseScreenWidthPx) && baseScreenWidthPx > 0 ? baseScreenWidthPx : 1;
  if (
    !Number.isFinite(sourceScreenHeightPx) ||
    !Number.isFinite(targetScreenHeightPx) ||
    !(sourceScreenHeightPx > 0) ||
    !(targetScreenHeightPx > 0)
  ) {
    return Math.max(1, base);
  }
  return Math.max(1, Math.min(base, Math.min(sourceScreenHeightPx, targetScreenHeightPx) / 2));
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
 * Коэффициент дозирования alpha для сил d3-force: на паузе 1 (штатный полный
 * перегрев), при воспроизведении `PLAYBACK_SOFT_ALPHA` (ревизия 8, 26.12.2026).
 */
export function playbackAlphaScale(playing: boolean): number {
  return playing ? PLAYBACK_SOFT_ALPHA : 1;
}

/**
 * Коэффициент подогрева с учётом состава кадра (ревизия 8): при
 * воспроизведении дозируем alpha, только если в кадре есть неизменное
 * большинство, которое можно потревожить. Когда новых мыслей в кадре не
 * меньше половины (`spawnedCount * 2 >= visibleNodeCount`) или весь кадр
 * новый, дёргать по сути некого, а новую сеть надо разложить — даём полный
 * alpha=1, иначе она застынет недоселенной.
 */
export function playbackReheatScale(
  playing: boolean,
  visibleNodeCount: number,
  spawnedCount: number,
): number {
  if (!playing) return 1;
  const unchanged = Math.max(0, visibleNodeCount - spawnedCount);
  if (unchanged <= 0) return 1;
  if (spawnedCount > 0 && spawnedCount * 2 >= visibleNodeCount) return 1;
  return PLAYBACK_SOFT_ALPHA;
}

/**
 * Коэффициент в плавном возврате сил после остановки воспроизведения
 * (ревизия 8): от `fromScale` (дозированного) к 1 за `rampMs`.
 */
export function playbackSettleScale(
  fromScale: number,
  elapsedMs: number,
  rampMs = PLAYBACK_SETTLE_RAMP_MS,
): number {
  const from = Number.isFinite(fromScale) ? Math.min(1, Math.max(0, fromScale)) : 1;
  if (from >= 1) return 1;
  if (!(rampMs > 0) || elapsedMs >= rampMs) return 1;
  if (elapsedMs <= 0) return from;
  return from + (1 - from) * (elapsedMs / rampMs);
}

/** Видимый связанный сосед новой мысли для наследования скорости спавна. */
export interface SpawnVelocityNeighbor {
  vx?: number;
  vy?: number;
  /** Вес соседа (по числу связей); по умолчанию 1. */
  weight?: number;
}

/**
 * Начальная скорость новой мысли при воспроизведении: средневзвешенная
 * скорость видимых связанных соседей, умноженная на `inherit` (ревизия 8,
 * 26.12.2026). Нет соседей или скорости нечисловые — нулевая скорость.
 */
export function cloudSpawnVelocity(
  neighbors: ReadonlyArray<SpawnVelocityNeighbor>,
  inherit = PLAYBACK_SPAWN_VELOCITY_INHERIT,
): [number, number] {
  let sumVx = 0;
  let sumVy = 0;
  let sumWeight = 0;
  for (const neighbor of neighbors) {
    const vx = neighbor.vx ?? 0;
    const vy = neighbor.vy ?? 0;
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
    const weight =
      neighbor.weight !== undefined && Number.isFinite(neighbor.weight) && neighbor.weight > 0
        ? neighbor.weight
        : 1;
    sumVx += vx * weight;
    sumVy += vy * weight;
    sumWeight += weight;
  }
  if (sumWeight <= 0) return [0, 0];
  const factor = Number.isFinite(inherit) ? inherit : 0;
  return [(sumVx / sumWeight) * factor, (sumVy / sumWeight) * factor];
}


/**
 * Длительность перелёта демо-облачка по скорости воспроизведения (волна 12,
 * уточнение решения 19 ТП): `clamp(800 / sqrt(speed), 300, 800)` мс.
 * 0.5–1 дн/с → 0.8 с (заметная траектория), 2 → ~0.57 с, 10–30 → 0.3 с.
 * Нечисловая/нулевая скорость — как 1 дн/с.
 */
export function demoFlightMs(speedDaysPerSec: number): number {
  const speed = Number.isFinite(speedDaysPerSec) && speedDaysPerSec > 0 ? speedDaysPerSec : 1;
  const raw = DEMO_FLIGHT_BASE_MS / Math.sqrt(speed);
  return Math.min(DEMO_FLIGHT_MAX_MS, Math.max(DEMO_FLIGHT_MIN_MS, raw));
}

/** План цикла пачки демо-слоя: показ и перелёт, мс (волна 12). */
export interface DemoPackSchedule {
  holdMs: number;
  flightMs: number;
}

/**
 * План цикла пачки демо-слоя (волна 12, уточнение решения 19 ТП): показ всегда
 * `DEMO_HOLD_MS`; перелёт — `demoFlightMs(speed)`, но не длиннее остатка до
 * следующего шага `stepMs` (мс от текущего момента до следующего события
 * истории; `null` — шаг далеко/неизвестен). Если остатка после показа и запаса
 * хватает хотя бы на `DEMO_FLIGHT_MIN_MS`, перелёт усекается до него — слой
 * пуст к следующему шагу; если шаг ещё раньше, цикл не успевает завершиться и
 * пачка приземляется новым шагом (чистый слой).
 */
export function demoPackSchedule(stepMs: number | null, speedDaysPerSec: number): DemoPackSchedule {
  const holdMs = DEMO_HOLD_MS;
  const flightBase = demoFlightMs(speedDaysPerSec);
  if (stepMs === null || !Number.isFinite(stepMs)) return { holdMs, flightMs: flightBase };
  const available = stepMs - holdMs - DEMO_STEP_MARGIN_MS;
  if (available >= DEMO_FLIGHT_MIN_MS) {
    return { holdMs, flightMs: Math.min(flightBase, available) };
  }
  return { holdMs, flightMs: flightBase };
}

/** Рисуются ли иконки на демо-облачке при данной длительности перелёта (волна 12). */
export function demoShowIcons(flightMs: number): boolean {
  return Number.isFinite(flightMs) && flightMs >= DEMO_ICON_MIN_FLIGHT_MS;
}

/** Фаза демо-слоя новой мысли (волна 12). */
export type DemoPhase = 'hold' | 'flow' | 'done';

/** Результат вычисления фазы демо-слоя: фаза и прогресс перетекания 0..1. */
export interface DemoPhaseState {
  phase: DemoPhase;
  progress: number;
}

/**
 * Фаза преддемонстрации в момент `nowMs`: сначала показ пачки `holdMs`, затем
 * перелёт `flightMs`; после — `done` (обычная отрисовка и физика). Чистая
 * функция (волна 12, уточнение решения 19 ТП).
 */
export function demoPhaseAt(
  spawnedAtMs: number,
  holdMs: number,
  flightMs: number,
  nowMs: number,
): DemoPhaseState {
  const elapsed = nowMs - spawnedAtMs;
  const hold = Number.isFinite(holdMs) && holdMs > 0 ? holdMs : 0;
  if (elapsed < hold) return { phase: 'hold', progress: 0 };
  const flight = Number.isFinite(flightMs) && flightMs > 0 ? flightMs : DEMO_FLIGHT_MIN_MS;
  const flightElapsed = elapsed - hold;
  if (flightElapsed >= flight) return { phase: 'done', progress: 1 };
  const t = Math.min(1, Math.max(0, flightElapsed / flight));
  return { phase: 'flow', progress: t };
}

/** Плавное сглаживание перетекания (smoothstep) 0..1 (волна 12). */
export function demoEase(progress: number): number {
  const t = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  return t * t * (3 - 2 * t);
}

/** Линейная интерполяция чисел для перетекания демо-облачка (волна 12). */
export function demoLerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** Центр слота пачки демо-облачков в экранных CSS px (от угла холста). */
export interface DemoPackSlot {
  x: number;
  y: number;
}

/** Прямоугольник занятого демо-облачка (центр и размер в CSS px). */
export interface DemoPackOccupied {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

/** Вход раскладки пачки демо-мыслей (волна 12). */
export interface DemoPackLayoutOptions {
  width: number;
  height: number;
  cloudWidth?: number;
  cloudHeight?: number;
  gap?: number;
  margin?: number;
  occupied?: ReadonlyArray<DemoPackOccupied>;
}

/** Результат раскладки пачки: слоты, размер облачка и применённый масштаб. */
export interface DemoPackLayout {
  slots: DemoPackSlot[];
  width: number;
  height: number;
  scale: number;
}

/** Клетки сетки вокруг центра холста в порядке «от центра наружу» (кольца). */
function demoPackGridCells(
  width: number,
  height: number,
  cloudWidth: number,
  cloudHeight: number,
  gap: number,
  margin: number,
): DemoPackSlot[] {
  if (!(width > 0) || !(height > 0)) return [];
  const availW = width - margin * 2;
  const availH = height - margin * 2;
  if (availW < cloudWidth || availH < cloudHeight) return [];
  const pitchX = cloudWidth + gap;
  const pitchY = cloudHeight + gap;
  const maxDc = Math.floor((availW - cloudWidth) / (2 * pitchX));
  const maxDr = Math.floor((availH - cloudHeight) / (2 * pitchY));
  const cells: Array<DemoPackSlot & { ring: number; dist: number; dr: number; dc: number }> = [];
  const cx = width / 2;
  const cy = height / 2;
  for (let dr = -maxDr; dr <= maxDr; dr += 1) {
    for (let dc = -maxDc; dc <= maxDc; dc += 1) {
      cells.push({
        x: cx + dc * pitchX,
        y: cy + dr * pitchY,
        ring: Math.max(Math.abs(dc), Math.abs(dr)),
        dist: dc * dc + dr * dr,
        dr,
        dc,
      });
    }
  }
  cells.sort((a, b) => a.ring - b.ring || a.dist - b.dist || a.dr - b.dr || a.dc - b.dc);
  return cells.map((cell) => ({ x: cell.x, y: cell.y }));
}

/** Пересекается ли слот с уже занятым демо-облачком (с зазором). */
function demoSlotOverlaps(
  slot: DemoPackSlot,
  cloudWidth: number,
  cloudHeight: number,
  occupied: DemoPackOccupied,
  gap: number,
): boolean {
  const ow = occupied.width !== undefined && occupied.width > 0 ? occupied.width : DEMO_CLOUD_WIDTH_PX;
  const oh = occupied.height !== undefined && occupied.height > 0 ? occupied.height : DEMO_CLOUD_HEIGHT_PX;
  return (
    Math.abs(slot.x - occupied.x) < (cloudWidth + ow) / 2 + gap &&
    Math.abs(slot.y - occupied.y) < (cloudHeight + oh) / 2 + gap
  );
}

/**
 * Раскладка пачки новых мыслей демо-слоя (волна 12, решение 19 ТП aa432b2b):
 * сетка вокруг центра карты кольцами (центр → наружу), одинаковые читабельные
 * облачка без наложений, свободные слоты обходят уже занятые демо-облачка,
 * за пределы холста (с полем `margin`) не выходят. Если пачка не помещается,
 * облачко пачки равномерно уменьшается (до `DEMO_PACK_MIN_SCALE`), но остаётся
 * одинаковым внутри пачки. Чистая функция.
 */
export function demoPackLayout(count: number, options: DemoPackLayoutOptions): DemoPackLayout {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const baseW = options.cloudWidth ?? DEMO_CLOUD_WIDTH_PX;
  const baseH = options.cloudHeight ?? DEMO_CLOUD_HEIGHT_PX;
  const gap = options.gap ?? DEMO_PACK_GAP_PX;
  const margin = options.margin ?? DEMO_PACK_MARGIN_PX;
  const occupied = options.occupied ?? [];
  if (n === 0) {
    return { slots: [], width: baseW, height: baseH, scale: 1 };
  }
  let lastFallback: DemoPackLayout | null = null;
  for (let step = 0; step <= 12; step += 1) {
    const scale = Math.max(DEMO_PACK_MIN_SCALE, 1 - step * 0.05);
    const cw = Math.max(1, Math.round(baseW * scale));
    const ch = Math.max(1, Math.round(baseH * scale));
    const cells = demoPackGridCells(options.width, options.height, cw, ch, gap, margin);
    const free = cells.filter(
      (slot) => !occupied.some((rect) => demoSlotOverlaps(slot, cw, ch, rect, gap)),
    );
    if (free.length >= n) {
      return { slots: free.slice(0, n), width: cw, height: ch, scale };
    }
    if (step === 12) {
      const source = free.length > 0 ? free : cells;
      const slots: DemoPackSlot[] = [];
      for (let i = 0; i < n; i += 1) {
        const cell =
          source.length > 0 ? source[i % source.length]! : { x: options.width / 2, y: options.height / 2 };
        slots.push(cell);
      }
      lastFallback = { slots, width: cw, height: ch, scale };
    }
  }
  return lastFallback ?? { slots: [], width: baseW, height: baseH, scale: 1 };
}

/** Цель подсветки по наведению (связь или мысль) — волна 12. */
export interface HoverHighlightTarget {
  kind: 'link' | 'node';
  id: string;
}

/** Состояние подсветки наведения: ожидание задержки и активная подсветка. */
export interface HoverHighlightState {
  pending: HoverHighlightTarget | null;
  active: HoverHighlightTarget | null;
}

/** Исходное состояние подсветки наведения: ничего не подсвечено. */
export const IDLE_HOVER_HIGHLIGHT: HoverHighlightState = { pending: null, active: null };

function sameHoverTarget(a: HoverHighlightTarget | null, b: HoverHighlightTarget | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.id === b.id;
}

/**
 * Смена цели наведения на паузе (волна 12, решение 8 ТП): новый валидный
 * объект встаёт в ожидание задержки; активная подсветка прежней цели гаснет;
 * уход курсора/воспроизведение/Ctrl над мыслью снимают всё. Повторное наведение
 * на ту же цель (в ожидании или активную) состояние не сбрасывает — таймер
 * задержки не перезапускается. Чистая функция.
 */
export function hoverHighlightHover(
  state: HoverHighlightState,
  next: HoverHighlightTarget | null,
  playing: boolean,
  ctrlHeld: boolean,
): HoverHighlightState {
  const blocked = next === null || playing || (next.kind === 'node' && ctrlHeld);
  if (blocked) return IDLE_HOVER_HIGHLIGHT;
  if (sameHoverTarget(state.active, next) || sameHoverTarget(state.pending, next)) return state;
  return { pending: next, active: null };
}

/**
 * Смена модификатора (Ctrl) или уход курсора с холста без смены объекта:
 * при зажатом Ctrl подсветка соседей мысли выключается (Ctrl+наведение —
 * предпросмотр), отпущенный Ctrl возвращает ожидание подсветки для мысли под
 * курсором. Чистая функция (волна 12).
 */
export function hoverHighlightModifiers(
  state: HoverHighlightState,
  hovered: HoverHighlightTarget | null,
  playing: boolean,
  ctrlHeld: boolean,
): HoverHighlightState {
  if (hovered === null || playing) return IDLE_HOVER_HIGHLIGHT;
  if (hovered.kind === 'node' && ctrlHeld) return IDLE_HOVER_HIGHLIGHT;
  if (sameHoverTarget(state.active, hovered) || sameHoverTarget(state.pending, hovered)) return state;
  return { pending: hovered, active: null };
}

/**
 * Срабатывание задержки 0.5 с для цели `target`: если она всё ещё в ожидании —
 * становится активной подсветкой. Чистая функция (волна 12).
 */
export function hoverHighlightActivate(
  state: HoverHighlightState,
  target: HoverHighlightTarget,
): HoverHighlightState {
  if (!sameHoverTarget(state.pending, target)) return state;
  return { pending: null, active: target };
}

/**
 * Цели внешней подсветки (волна 21, ошибка d6c99732): список id мыслей,
 * подсвечиваемых «как при наведении на мысль» по наведению на чип полосы
 * дневниковых записей, либо `null` — внешней подсветки нет.
 */
export type ExternalHoverTargets = readonly string[] | null;

/**
 * Нормализовать список целей внешней подсветки: `null`/пусто — `null`,
 * нестроковые/пустые id и дубликаты отбрасываются, порядок сохраняется.
 * Чистая функция (волна 21).
 */
export function normalizeExternalHover(
  ids: readonly string[] | null | undefined,
): ExternalHoverTargets {
  if (ids === null || ids === undefined) return null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result.length === 0 ? null : result;
}

/** Равны ли два нормализованных списка внешней подсветки. Чистая функция. */
export function sameExternalHover(
  a: ExternalHoverTargets,
  b: ExternalHoverTargets,
): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Следующее значение внешней подсветки: нормализованный список, а при
 * равенстве — тот же объект (no-op без перерисовки). Сброс — `null`/пустой
 * массив. Чистая функция (волна 21).
 */
export function externalHoverNext(
  current: ExternalHoverTargets,
  ids: readonly string[] | null | undefined,
): ExternalHoverTargets {
  const next = normalizeExternalHover(ids);
  return sameExternalHover(current, next) ? current : next;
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
