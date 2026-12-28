/**
 * Ядро клавиатурной навигации `lib/ui` — ОДНИ правила для таблиц и списков
 * (ADR «Списки и таблицы: два компонента над общим ядром навигации» fadf99e0,
 * требование 93115633, задача 7893e429).
 *
 * **Зачем.** Навигация стрелками была продублирована по модулям по-разному:
 * таблица `table.ts` считала индексы сама, а списки «Дневника» и «Публикаций»
 * держали два независимых рукописных контроллера с одинаковым ядром. Здесь
 * собраны САМИ ПРАВИЛА — какие клавиши обрабатываются, как находится целевой
 * индекс (границы, Home/End, PgUp/PgDn, поведение без выделения), как отсекать
 * поля ввода, — без DOM-специфики представления. Изменение правила делается
 * здесь и применяется сразу ко всем таблицам и спискам.
 *
 * **Что не здесь.** Применение выделения, поиск узла по ключу, прокрутка,
 * фокус, отрисовка строк — это адаптер представления: у таблицы — над Vaadin
 * Grid (`table.ts`), у списка — общий компонент `list.ts`. Ядро лишь отдаёт
 * адаптеру решение «какой индекс/сущность становится текущей».
 *
 * **Роли стрелок (решение пользователя 2026-10-25, стандарт b6b2821d, задача
 * 15236418).** ←/→ — переход к соседнему элементу слева/справа в
 * многоколоночном наборе (`left`/`right`); в наборе с одной колонкой соседей
 * нет, и клавиша не перехватывается. Сворачивание/разворачивание узла (группы,
 * полки, свёртываемого блока) — `Ctrl+↑` (`collapse`) и `Ctrl+↓` (`expand`);
 * прежняя роль ←/→ перешла к ним.
 *
 * Модуль чистый: ни DOM-узлов, ни слушателей, ни побочных эффектов (кроме
 * безопасного чтения свойств узла в {@link isEditingTarget}).
 */

import { addDays, addMonths, weekStartOffset } from '../dates.js';

/** Действие навигации, в которое раскладывается клавиша. */
export type NavAction =
  | 'up'
  | 'down'
  /** ← — к соседнему элементу слева (многоколоночный набор). */
  | 'left'
  /** → — к соседнему элементу справа. */
  | 'right'
  | 'home'
  | 'end'
  | 'pageUp'
  | 'pageDown'
  /** Ctrl+↑ — свернуть узел/группу (прежняя роль ←). */
  | 'collapse'
  /** Ctrl+↓ — развернуть узел/группу (прежняя роль →). */
  | 'expand'
  | 'activate'
  /** Alt+↑ — сдвинуть текущую сущность на соседа вверх (порядок, не курсор). */
  | 'moveUp'
  /** Alt+↓ — сдвинуть текущую сущность на соседа вниз. */
  | 'moveDown';

/** Модификаторы клавиатурного события, влияющие на разбор действия. */
export interface NavKeyModifiers {
  /**
   * Удерживается Alt. Переводит ↑/↓ из «движения курсора» в «сдвиг порядка»
   * (жадный перебор соседей в группе) и глушит прочие стрелки навигации.
   */
  altKey?: boolean;
  /**
   * Удерживается Ctrl: ↑/↓ становятся «свернуть/развернуть узел»
   * (`collapse`/`expand`). Ctrl+Home/End остаются границами списка.
   */
  ctrlKey?: boolean;
  /** Удерживается Meta (раскладка macOS) — для передачи в представления. */
  metaKey?: boolean;
  /** Удерживается Shift — для передачи в представления. */
  shiftKey?: boolean;
}

/**
 * Карта «клавиша → действие» — единая для таблиц и списков (правило
 * навигации живёт здесь). Клавиши, которых нет в карте (Tab, Escape, Ctrl+C,
 * Space и пр.), ядро не перехватывает: ими распоряжается представление.
 */
export const NAV_KEY_ACTIONS: Readonly<Record<string, NavAction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  Enter: 'activate',
};

/**
 * Действие клавиши или `null`, если клавиша навигацией не управляет.
 *
 * С Alt карта меняется: `Alt+↑/↓` — это «сдвинуть порядок» (действия
 * `moveUp`/`moveDown`), а не перемещение курсора, поэтому обычная навигация
 * по стрелкам с Alt молчит. Прочие стрелки с Alt навигацией не управляют.
 *
 * С Ctrl верх/низ переключают свёрнутость узла (`collapse`/`expand`) —
 * стандарт b6b2821d; Ctrl+Home/End остаются границами списка.
 */
export function resolveNavAction(key: string, modifiers: NavKeyModifiers = {}): NavAction | null {
  if (modifiers.altKey === true) {
    if (key === 'ArrowUp') return 'moveUp';
    if (key === 'ArrowDown') return 'moveDown';
    return null;
  }
  if (modifiers.ctrlKey === true) {
    if (key === 'ArrowUp') return 'collapse';
    if (key === 'ArrowDown') return 'expand';
  }
  const action = NAV_KEY_ACTIONS[key];
  return action ?? null;
}

/** Действие перестановки порядка (Alt+↑/↓) — `null` для прочих действий. */
export function isReorderAction(action: NavAction | null): action is 'moveUp' | 'moveDown' {
  return action === 'moveUp' || action === 'moveDown';
}

/** Настройки расчёта целевого индекса строки. */
export interface NavIndexOptions {
  /** Шаг PgUp/PgDn в строках (по умолчанию 10). */
  pageStep?: number;
  /**
   * Куда встаёт курсор БЕЗ текущего выделения:
   * • `'first'` (по умолчанию) — первая строка (End/PageDown — к своему краю);
   * • `'direction'` — по направлению: `up` — последняя, `down` — первая
   *   (правило списков «Дневника»/«Публикаций»).
   */
  emptyTarget?: 'first' | 'direction';
}

/**
 * Целевой индекс строки для действия навигации. Возвращает `-1`, если строк
 * нет (или для действий, не двигающих курсор, — текущий индекс).
 *
 * Границы НЕ заворачиваются: у края списка `up`/`down` остаются на месте.
 * Без текущей строки (`current < 0`) поведение задаёт {@link NavIndexOptions.emptyTarget}.
 */
export function nextNavIndex(
  action: NavAction,
  current: number,
  count: number,
  options: NavIndexOptions = {},
): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const step = (options.pageStep ?? 10) >= 1 ? (options.pageStep ?? 10) : 1;
  if (current < 0) {
    if (action === 'end') return last;
    if (action === 'pageDown') return Math.min(last, step - 1);
    if (options.emptyTarget === 'direction' && action === 'up') return last;
    return 0;
  }
  switch (action) {
    case 'up':
      return Math.max(0, current - 1);
    case 'down':
      return Math.min(last, current + 1);
    case 'home':
      return 0;
    case 'end':
      return last;
    case 'pageDown':
      return Math.min(last, current + step);
    case 'pageUp':
      return Math.max(0, current - step);
    case 'left':
    case 'right':
    case 'collapse':
    case 'expand':
    case 'activate':
    case 'moveUp':
    case 'moveDown':
      // Перестановка порядка, свёрнутость и переход по колонкам не двигают
      // строку — ими распоряжается потребитель/адаптер.
      return current;
  }
}

// ---------------------------------------------------------------------------
// Навигация КАЛЕНДАРНОЙ сетки (требование 6423f147, задача fd6aa128).
//
// Правила движения каретки по дням живут здесь, а не в разметке календаря
// (запрет требования: «собственный обработчик стрелок календаря вне ядра
// навигации»). Семантика — умолчания пакета конвенций (ТП ea469a22): стрелки
// ходят по дням, Home/End — к краям недели сети, PgUp/PgDn — месяцы с
// прижатием числа (31 → последний день короткого месяца). Арифметика — общая
// «голая дата» из `lib/dates.ts`, без DOM и поясов.
// ---------------------------------------------------------------------------

/** Движение каретки по календарной сетке: день, неделя или месяц. */
export type CalendarNavAction =
  'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'monthPrev' | 'monthNext';

/**
 * Новый день календарной сетки после движения каретки. `firstDayOfWeek` —
 * настройка сети (ISO 1 = пн … 7 = вс): Home/End идут к краям ИМЕННО её
 * недели, как строки сетки (`buildMonthWeeks`).
 */
export function nextCalendarDay(
  day: string,
  action: CalendarNavAction,
  firstDayOfWeek = 1,
): string {
  switch (action) {
    case 'left':
      return addDays(day, -1);
    case 'right':
      return addDays(day, 1);
    case 'up':
      return addDays(day, -7);
    case 'down':
      return addDays(day, 7);
    case 'home':
      return addDays(day, -weekStartOffset(day, firstDayOfWeek));
    case 'end':
      return addDays(day, 6 - weekStartOffset(day, firstDayOfWeek));
    case 'monthPrev':
      return addMonths(day, -1);
    case 'monthNext':
      return addMonths(day, 1);
  }
}

// ---------------------------------------------------------------------------
// Пространственная (2D) навигация — общая для карты мыслей и сеточных списков
// (задача 432ab7ba п.2: «Полки» ходят геометрически, как карта). Чистая
// геометрия без DOM: прямоугольники сущностей в координатах окна передаёт
// адаптер представления.
// ---------------------------------------------------------------------------

/** Прямоугольник сущности в координатах окна (viewport). */
export interface NavBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Рисовать ли ПУНКТИРНУЮ рамку текущего элемента (двухрамочная навигация,
 * ADR e6d48e09): она не рисуется, когда текущий совпадает с ОТКРЫТЫМ в
 * редакторе (остаётся только сплошная рамка). `null` текущий — рамки нет.
 * Общее правило для карты, «Структур» и библиотеки «Публикаций».
 */
export function shouldDrawCurrentFrame(
  currentKey: string | null,
  openedKey: string | null,
): boolean {
  return currentKey !== null && currentKey !== openedKey;
}

/** Минимальный «вперёд»-зазор, px — более близкие сущности не считаются целью. */
export const SPATIAL_FORWARD_EPS_PX = 2;
/** Вес бокового смещения против «вперёд»-расстояния при выборе цели. */
export const SPATIAL_LATERAL_WEIGHT = 2.5;

/**
 * Как измерять БОКОВОЕ (перпендикулярное направлению) смещение цели:
 *  • `'center'` (по умолчанию) — расстояние ЦЕНТРОВ по перпендикуляру (карта:
 *    облачка-точки, «прямо под» важнее «чуть вбок и ближе»);
 *  • `'overlap'` — зазор между перпендикулярными интервалами (`0`, если они
 *    перекрываются). Элемент ВО ВСЮ ШИРИНУ строки (заголовок группы сеточного
 *    списка) тогда не штрафуется боком за любую колонку и выигрывает у книжек
 *    соседней группы по вертикали — геометрия сама задаёт маршрут
 *    «заголовок → ряд 1 → ряд 2 → заголовок следующей группы»
 *    (задача e80da89f п.1, «Полки»). Обе метрики — чистые, без DOM.
 */
export type SpatialLateral = 'center' | 'overlap';

/** Настройки выбора пространственной цели. */
export interface SpatialPickOptions {
  /** Метрика бокового смещения (см. {@link SpatialLateral}); по умолчанию `center`. */
  lateral?: SpatialLateral;
  /**
   * Горизонтальный шаг — только в СВОЁМ ряду: цель обязана пересекаться с
   * текущей по вертикали. Без этого с карточки неполного последнего ряда → в
   * предыдущем (полном) ряду находится цель «справа-сверху», и ←/→ прыгают
   * через ряд — не «сосед», а произвольная карточка (решение пользователя
   * 2026-10-25: ←/→ ходят к соседу слева/справа, нет соседа — не
   * перехватывать). Нужен сеточным спискам («Полки»); карте не подходит —
   * облачка-точки стоят произвольно, и «ряд» у них не определён.
   */
  sameRowOnly?: boolean;
}

/** Зазор между отрезками `[a0,a1]` и `[b0,b1]` (0 при перекрытии). */
function intervalGap(a0: number, a1: number, b0: number, b1: number): number {
  if (a1 <= b0) return b0 - a1;
  if (b1 <= a0) return a0 - b1;
  return 0;
}

/**
 * Боковое смещение при метрике `overlap`: зазор интервалов по перпендикулярной
 * оси (для вертикального шага — горизонталь, для горизонтального — вертикаль).
 */
function perpendicularGap(current: NavBox, item: NavBox, dx: -1 | 0 | 1, dy: -1 | 0 | 1): number {
  return dy !== 0
    ? intervalGap(current.x, current.x + current.w, item.x, item.x + item.w)
    : intervalGap(current.y, current.y + current.h, item.y, item.y + item.h);
}

/**
 * Лучшая цель из `items` при шаге из `current` в единичном направлении
 * `(dx, dy)` — одна из четырёх стрелок. Среди сущностей, спроецированных
 * «вперёд», счёт штрафует боковое смещение: сущность на одной оси с текущей
 * выигрывает у более близкой по «вперёд», но смещённой вбок. `null` — в
 * направлении ничего нет. Сущность с ключом `currentKey` из выбора исключена.
 * Метрика бокового смещения задаётся {@link SpatialPickOptions.lateral}.
 */
export function pickSpatialTarget<T extends NavBox>(
  items: readonly T[],
  current: NavBox,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
  keyOf: (item: T) => string,
  currentKey: string,
  options: SpatialPickOptions = {},
): T | null {
  const cx = current.x + current.w / 2;
  const cy = current.y + current.h / 2;
  const lateralMode = options.lateral ?? 'center';
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const item of items) {
    if (keyOf(item) === currentKey) continue;
    // Горизонтальный шаг вне своего ряда — не сосед (см. SpatialPickOptions.sameRowOnly).
    if (
      options.sameRowOnly === true &&
      dx !== 0 &&
      intervalGap(current.y, current.y + current.h, item.y, item.y + item.h) > 0
    ) {
      continue;
    }
    const vx = item.x + item.w / 2 - cx;
    const vy = item.y + item.h / 2 - cy;
    const forward = vx * dx + vy * dy;
    if (forward <= SPATIAL_FORWARD_EPS_PX) continue;
    const lateral =
      lateralMode === 'overlap'
        ? perpendicularGap(current, item, dx, dy)
        : Math.abs(vx * dy - vy * dx);
    const score = forward + lateral * SPATIAL_LATERAL_WEIGHT;
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** Допуск «близкого» краевого зазора и границы полуплоскости, px. */
export const SPATIAL_EDGE_TOLERANCE_PX = 1;

/**
 * Кандидат лежит в полуплоскости шага `(dx, dy)` от `current`? Полуплоскость
 * ограничена ближней гранью текущего прямоугольника: для ← это «правый край
 * кандидата не восточнее левого края текущего». Прямоугольник, который тянется
 * НАД текущим (перекрывает его проекцию на ось шага), в стороне не находится —
 * это панель сверху/снизу, а не слева/справа (требование `53f3b026`: «кандидат
 * — панель, чей ПРЯМОУГОЛЬНИК попадает в полуплоскость направления»).
 */
function inDirectionHalfPlane(
  current: NavBox,
  item: NavBox,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
): boolean {
  const eps = SPATIAL_EDGE_TOLERANCE_PX;
  if (dy !== 0) {
    return dy === 1 ? item.y >= current.y + current.h - eps : item.y + item.h <= current.y + eps;
  }
  return dx === 1 ? item.x >= current.x + current.w - eps : item.x + item.w <= current.x + eps;
}

/**
 * Продвижение по ЗАЗОРУ КРАЁВ вдоль оси шага: от ближней грани текущего
 * прямоугольника до ближней грани кандидата. Ширина и высота панели в счёт не
 * входят — широкая панель не штрафуется за размер (требование `53f3b026`,
 * правка 2026-11-28: из закреплённого редактора ← выбирался поиск, потому что
 * его ЦЕНТР ближе к центру редактора, чем центр широкого плекса).
 */
function forwardEdgeGap(current: NavBox, item: NavBox, dx: -1 | 0 | 1, dy: -1 | 0 | 1): number {
  const gap =
    dy !== 0
      ? dy === 1
        ? item.y - (current.y + current.h)
        : current.y - (item.y + item.h)
      : dx === 1
        ? item.x - (current.x + current.w)
        : current.x - (item.x + item.w);
  return Math.max(0, gap);
}

/**
 * Смещение центров по перпендикулярной оси (abs, px). Продолжение боковой
 * метрики: когда оба кандидата имеют нулевой боковой зазор (перекрываются по
 * перпендикулярной оси), «на одной линии» ближе тот, чей центр по этой оси
 * ближе к центру текущей панели. Так из редактора ← выбирает холст, а не узкую
 * строку поиска внутри него (ошибка 326617e8, регресс 53f3b026 после переноса
 * строки поиска в контейнер холста), а ↓ из переключателей — строку поиска над
 * холстом.
 */
function perpendicularCenterOffset(
  current: NavBox,
  item: NavBox,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
): number {
  const currentCenter = dy !== 0 ? current.x + current.w / 2 : current.y + current.h / 2;
  const itemCenter = dy !== 0 ? item.x + item.w / 2 : item.y + item.h / 2;
  return Math.abs(currentCenter - itemCenter);
}

/**
 * Выбор цели для ПАНЕЛЬНОГО уровня (требование `53f3b026`, правка 2026-11-28;
 * уточнение 2026-12-28 — ошибка 326617e8). Отличается от
 * {@link pickSpatialTarget} метрикой: продвижение — зазор КРАЁВ, а не проекция
 * центров. Порядок правил:
 *  1. кандидат обязан лежать в полуплоскости шага (см. `inDirectionHalfPlane`);
 *  2. минимум краевого зазора; кандидаты в пределах
 *     {@link SPATIAL_EDGE_TOLERANCE_PX} считаются равноудалёнными;
 *  3. среди равноудалённых решает боковое смещение — зазор по перпендикулярной
 *     оси (0 при перекрытии/касании), то есть панель «вплотную по курсу и на
 *     одной линии»;
 *  4. при равном боковом зазоре — ближе центры по перпендикулярной оси (панель
 *     на одной линии с текущей, а не узкая полоса у её края);
 *  5. при полном равенстве — порядок объявления (первый в массиве).
 * Общая метрика карты и «Полок» ({@link pickSpatialTarget}) не меняется.
 */
export function pickSpatialTargetByEdges<T extends NavBox>(
  items: readonly T[],
  current: NavBox,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
  keyOf: (item: T) => string,
  currentKey: string,
): T | null {
  const ahead: Array<{ item: T; forward: number; lateral: number; centerOffset: number }> = [];
  let bestForward = Number.POSITIVE_INFINITY;
  for (const item of items) {
    if (keyOf(item) === currentKey) continue;
    if (!inDirectionHalfPlane(current, item, dx, dy)) continue;
    const forward = forwardEdgeGap(current, item, dx, dy);
    ahead.push({
      item,
      forward,
      lateral: perpendicularGap(current, item, dx, dy),
      centerOffset: perpendicularCenterOffset(current, item, dx, dy),
    });
    if (forward < bestForward) bestForward = forward;
  }
  let best: T | null = null;
  let bestLateral = Number.POSITIVE_INFINITY;
  let bestCenterOffset = Number.POSITIVE_INFINITY;
  for (const entry of ahead) {
    if (entry.forward > bestForward + SPATIAL_EDGE_TOLERANCE_PX) continue;
    const better =
      best === null ||
      entry.lateral < bestLateral ||
      (entry.lateral === bestLateral && entry.centerOffset < bestCenterOffset);
    if (better) {
      best = entry.item;
      bestLateral = entry.lateral;
      bestCenterOffset = entry.centerOffset;
    }
  }
  return best;
}

/**
 * Целевой индекс для одношагового перемещения по списку (`delta = ±1`).
 * Без выделения (`current < 0`) встаёт на первую строку при движении вниз и на
 * последнюю при движении вверх. У границы возвращает `-1` — движение не
 * меняет выделение. Правило границ списков живёт здесь, а не в адаптере.
 */
export function listTargetIndex(current: number, count: number, delta: number): number {
  if (count <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  const next = current + delta;
  return next < 0 || next >= count ? -1 : next;
}

/**
 * Фокус в поле правки текста? Тогда стрелки/Tab/Enter принадлежат редактору и
 * навигация обязана молчать (общее правило таблиц и списков). Адаптер может
 * дополнить проверку (например, CM6-редактор в ленте «Дневника»).
 */
export function isEditingTarget(target: unknown | null): boolean {
  if (target === null || target === undefined) return false;
  const el = target as HTMLElement;
  const tag = (el.tagName ?? '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if ((el as unknown as { isContentEditable?: boolean }).isContentEditable === true) return true;
  const attr = el.getAttribute?.('contenteditable');
  return attr !== null && attr !== undefined;
}
