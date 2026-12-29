/**
 * Полоса времени таймлапса — новый модуль дизайн-системы (волна 3 ТП
 * «Таймлапс сети» aa432b2b, задача 17938f0d; требования 2c7b1209, a9deae08,
 * 61c6cce2, d5e7d388; ADR — «Полоса времени таймлапса — отдельный модуль lib/timelapse»).
 *
 * **Зачем свой модуль.** Шкал времени в коллекции «Эталонные компоненты GUI»
 * нет: ползунок (`lib/ui/slider.ts`) умеет только линейное значение, а полосе
 * нужны периоды по календарю (локальный пояс, `first_day_of_week`), зум оси
 * Ctrl+колесом, подсветка периода, поле точной даты и плашка «Перемотка…».
 * Поэтому чистые правила полосы (периоды, диапазон, позиция, зум, тики,
 * паузы) и её DOM-сборка живут здесь, а контролы внутри собраны фасадами
 * `lib/ui` (`uiSlider`, `dateField`) — собственных `<input type="range">` нет.
 *
 * **Один ряд (ревизия 24.12.2026 по приёмке заказчика, ошибка 24bd993c).**
 * Полоса — единый ряд: ось с делениями/подписями, на ней же живёт ползунок
 * (нативный range фасада `uiSlider` растянут по оси), рядом — поле точной
 * даты. Дублирующего нижнего ряда с ползунком нет.
 *
 * **Перетаскивание за подсвеченный промежуток (волна 30, ошибка cf5f03ee).**
 * Видимый бегунок (thumb) нативного range скрыт стилями, а ручкой
 * перетаскивания стал сам подсвеченный промежуток периода с двумя засечками
 * границ: mousedown на подсветке + движение + mouseup двигают позицию по
 * координате мыши (с ограничениями зума и диапазона), ползунок остаётся в
 * оси для клавиатуры (стрелки/Home/End) и фокуса F6-обхода; клик по оси вне
 * подсветки переводит позицию к периоду под курсором.
 *
 * **Границы.** Модуль не знает о сети, REST, экране и движке: на вход —
 * `TimelapseHistory` (DTO из `@etn/shared`), масштаб, первый день недели и
 * текущее время; наружу — состояние полосы и колбэк `onPositionChange`.
 * Движок воспроизведения (волна 4) использует чистые функции периода/паузы
 * и `setSkipping` для плашки «Перемотка…».
 *
 * Правила проекции (ТП, ключевое решение 4): границы периодов и «сегодня» —
 * локальный пояс клиента, начало недели — `first_day_of_week` сети (c74099b3);
 * мысль появляется в `min(created_at, начало самой ранней дневниковой записи)`
 * (ad53b39c); диапазон — от самой ранней даты появления до «сегодня» (61c6cce2);
 * масштаб по умолчанию — по возрасту сети (2de6d77d); позиция вне диапазона
 * прижимается к ближайшей границе (03b5f7fc).
 *
 * Сторож: `client/tests/guard-timelapse-time-strip.test.ts` (стандарт
 * f36a5207); юнит-тесты — `client/tests/lib-timelapse-time-strip.test.ts`.
 */

import {
  parseStoredCanvasLinkFilter,
  type FilterAst,
  type LinkTypeFilterInput,
  type TimelapseHistory,
} from '@etn/shared';

import {
  isValidLocalDay,
  pad2,
  resolveFirstDayOfWeek,
  weekStartOffset,
  type FirstDayOfWeekSource,
} from '../dates.js';
import { openDatePeriodDialog } from '../date-period-dialog.js';
import { dateField } from '../date-field.js';
import { div } from '../dom.js';
import { t, type MessageKey } from '../i18n.js';
import { iconButton } from '../ui/button.js';
import { svgIcon } from '../ui/icon.js';
import { uiSlider } from '../ui/slider.js';
import { toggleButton } from '../ui/toggle.js';

/** Длительность суток в миллисекундах (для масштаба скорости и возраста сети). */
export const DAY_MS = 86_400_000;

/**
 * Ключ локального состояния таймлапса в `ui_state` (пара «пользователь ×
 * клиент», требование 03b5f7fc). Живёт здесь, а не в `UI_STATE_KEY`
 * (`shared/src/constants.ts`): `shared` в волне 3 заморожен (DTO готов),
 * ключ клиентский и наружу контракта не выходит.
 */
export const TIMELAPSE_STATE_KEY = 'timelapse_state';

/** Масштаб таймлапса: единица шага ползунка и окно подсветки (a9deae08). */
export type TimelapseScale = 'day' | 'week' | 'month';

/** Допустимые масштабы в порядке переключателя настроек. */
export const TIMELAPSE_SCALES: readonly TimelapseScale[] = ['day', 'week', 'month'];

/** Границы скорости воспроизведения, дней в секунду (d32c34cd). */
export const TIMELAPSE_SPEED_MIN = 0.1;
export const TIMELAPSE_SPEED_MAX = 30;
export const TIMELAPSE_SPEED_DEFAULT = 1;

/** Качество ролика (65e4d452): три ступени, по умолчанию Full HD. */
export type TimelapseQuality = '720p' | '1080p' | '4k';
export const TIMELAPSE_QUALITIES: readonly TimelapseQuality[] = ['720p', '1080p', '4k'];
export const TIMELAPSE_QUALITY_DEFAULT: TimelapseQuality = '1080p';

/**
 * «Минимальный размер мысли для отображения текста» (волна 16, ошибка
 * 24bd993c): целое 8–112 px, шаг 1, по умолчанию 24 (112 — имена над
 * мини-облачками выключены). Порог ширины облачка на экране для имени сверху.
 */
export const TIMELAPSE_MIN_NAME_WIDTH_MIN = 8;
export const TIMELAPSE_MIN_NAME_WIDTH_MAX = 112;
export const TIMELAPSE_MIN_NAME_WIDTH_DEFAULT = 24;

/**
 * «Максимальная ширина подписи мысли» (волна 16): целое 48–400 px, шаг 1, по
 * умолчанию 160 — граница обрезки имени над мини-облачком многоточием.
 */
export const TIMELAPSE_MAX_NAME_WIDTH_MIN = 48;
export const TIMELAPSE_MAX_NAME_WIDTH_MAX = 400;
export const TIMELAPSE_MAX_NAME_WIDTH_DEFAULT = 160;

/** Порог «пустого промежутка», который проматывается (d5e7d388): 5 секунд. */
export const GAP_SKIP_SECONDS = 5;

/** Сколько показывается плашка «Перемотка…» (d5e7d388): 1 секунда. */
export const SKIP_PLATE_MS = 1000;

/** Во сколько раз одно деление колеса с Ctrl меняет видимый отрезок оси. */
export const AXIS_ZOOM_FACTOR = 1.25;

/** Минимальный видимый отрезок оси: 2 суток (максимум зума — «до дней»). */
export const AXIS_MIN_SPAN_MS = 2 * DAY_MS;

/** Потолок числа подписей оси. */
export const AXIS_MAX_TICKS = 8;

/** Защитный потолок перечисления периодов (≈ 547 лет дней). */
const MAX_PERIODS = 200_000;

/** Диапазон полосы времени: начало и конец (начало периода «сегодня»). */
export interface TimeRange {
  startMs: number;
  endMs: number;
}

/** Видимый отрезок оси (зум Ctrl+колесом); границы — миллисекундные инстансы. */
export interface AxisWindow {
  startMs: number;
  endMs: number;
}

/** Единица подписи оси. */
export type TickUnit = 'year' | 'month' | 'week' | 'day';

/** Одна подпись оси. */
export interface AxisTick {
  ms: number;
  label: string;
  unit: TickUnit;
}

/** Режим границы периода истории (задача 8c67e1ef, волна 8 ТП aa432b2b). */
export type TimelapsePeriodBoundKind = 'unbounded' | 'today' | 'date';

/** Граница периода: «без ограничений», «текущая дата» или точная дата. */
export interface TimelapsePeriodBound {
  kind: TimelapsePeriodBoundKind;
  /** Точная локальная дата `YYYY-MM-DD` (только для `kind === 'date'`). */
  date?: string;
}

/**
 * Период истории в настройках таймлапса (решение 5 ТП): «с… по…». Граница
 * «текущая дата» динамическая — пересчитывается при смене локальных суток
 * (общий источник `lib/today.ts`); `null` в состоянии — вся история сети.
 */
export interface TimelapsePeriod {
  from: TimelapsePeriodBound;
  to: TimelapsePeriodBound;
}

/** Настройки таймлапса (d32c34cd, 65e4d452): масштаб, скорость, качество, фильтр связей, период. */
export interface TimelapseSettings {
  scale: TimelapseScale;
  speedDaysPerSec: number;
  quality: TimelapseQuality;
  /**
   * Фильтр типов связей (волна 7, задача 9a50e758): `null` — видны все типы
   * связей (дефолт таймлапса, отличие от карты с `show_on_map`).
   */
  linkFilter: LinkTypeFilterInput | null;
  /** Период истории (волна 8, задача 8c67e1ef); `null` — вся история сети. */
  period: TimelapsePeriod | null;
  /**
   * Скрывать неактуальные мысли (волна 13, решение 20 ТП): выключено — как
   * раньше, неактуальные остаются блёклыми; включено — скрываются со схемы на
   * границе периода после изменения актуальности.
   */
  hideInactive: boolean;
  /**
   * Минимальный размер мысли для отображения текста (волна 16): имя над
   * мини-облачком рисуется, когда экранная ширина облачка не меньше порога;
   * целое 8–112 px, по умолчанию 24.
   */
  minNameWidthPx: number;
  /**
   * Максимальная ширина подписи мысли (волна 16): граница обрезки имени над
   * мини-облачком; целое 48–400 px, по умолчанию 160.
   */
  maxNameWidthPx: number;
  /**
   * Показывать дневниковые записи (волна 19, задача bf964f1d, требование
   * b7227b2b): включённый флажок показывает над полосой времени полосу
   * дневниковых записей выбранного периода; по умолчанию выключен.
   */
  showDiary: boolean;
  /**
   * Предварительный показ новых мыслей (волна 24, требование d32c34cd):
   * включён — добавляемые на воспроизведении мысли предварительно
   * показываются и плавно перемещаются в места вставки; выключен — сразу
   * помещаются в места вставки без предпоказа (подсветка новой мысли
   * сохраняется в обоих режимах). По умолчанию включён.
   */
  previewNew: boolean;
}

/**
 * Локально сохранённое состояние таймлапса (`ui_state`, 03b5f7fc).
 * `positionMs: null` — позиция ещё не запоминалась (первый вход, a6f53d18);
 * `scale: null` — масштаб не выбирался, его считают по возрасту сети (2de6d77d).
 */
export interface TimelapseSavedState {
  positionMs: number | null;
  /** Явно выбранный масштаб; `null` — масштаб считается по возрасту сети. */
  scale: TimelapseScale | null;
  speedDaysPerSec: number;
  quality: TimelapseQuality;
  /** Текущие условия панели отбора (AST мыслей); `null` — условий нет. */
  filter: FilterAst | null;
  /** Имя в поле панели отбора (может быть несохранённым черновиком). */
  filterName: string;
  /** id применённого сохранённого отбора таймлапса; `null` — не выбран. */
  filterSavedId: string | null;
  /** Фильтр типов связей; `null` — все типы связей видны. */
  linkFilter: LinkTypeFilterInput | null;
  /** Период истории «с… по…»; `null` — вся история сети (задача 8c67e1ef). */
  period: TimelapsePeriod | null;
  /** Скрывать неактуальные мысли (волна 13); по умолчанию `false`. */
  hideInactive: boolean;
  /** Минимальный размер мысли для отображения текста (волна 16); по умолчанию 24. */
  minNameWidthPx: number;
  /** Максимальная ширина подписи мысли (волна 16); по умолчанию 160. */
  maxNameWidthPx: number;
  /** Показывать дневниковые записи (волна 19, задача bf964f1d); по умолчанию `false`. */
  showDiary: boolean;
  /**
   * Предварительный показ новых мыслей (волна 24, требование d32c34cd);
   * по умолчанию `true`, старые записи без поля читаются как включённый.
   */
  previewNew: boolean;
  /**
   * Текст строки поиска экрана (волна 22, ошибка 9270fbc6): переживает
   * перезапуск и смену сети; старые записи без поля читаются как пустая строка.
   */
  searchQuery: string;
}

/** Проверка значения масштаба. */
export function isTimelapseScale(value: unknown): value is TimelapseScale {
  return value === 'day' || value === 'week' || value === 'month';
}

/** Проверка значения качества ролика. */
export function isTimelapseQuality(value: unknown): value is TimelapseQuality {
  return value === '720p' || value === '1080p' || value === '4k';
}

/**
 * Минимальный размер мысли для отображения текста (волна 16): целое 8–112 px
 * (шаг 1), нечисло — умолчание 24; значение округляется и прижимается к
 * границам (контракт арбитража 26.12.2026).
 */
export function clampMinNameWidthPx(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return TIMELAPSE_MIN_NAME_WIDTH_DEFAULT;
  }
  return Math.min(
    TIMELAPSE_MIN_NAME_WIDTH_MAX,
    Math.max(TIMELAPSE_MIN_NAME_WIDTH_MIN, Math.round(value)),
  );
}

/**
 * Максимальная ширина подписи мысли (волна 16): целое 48–400 px (шаг 1),
 * нечисло — умолчание 160; значение округляется и прижимается к границам.
 */
export function clampMaxNameWidthPx(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return TIMELAPSE_MAX_NAME_WIDTH_DEFAULT;
  }
  return Math.min(
    TIMELAPSE_MAX_NAME_WIDTH_MAX,
    Math.max(TIMELAPSE_MAX_NAME_WIDTH_MIN, Math.round(value)),
  );
}

/** Скорость в допустимых границах (0,1–30 дней/с); нечисло — значение по умолчанию. */
export function clampSpeed(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return TIMELAPSE_SPEED_DEFAULT;
  return Math.min(TIMELAPSE_SPEED_MAX, Math.max(TIMELAPSE_SPEED_MIN, value));
}

/** Граница периода «без ограничений». */
export function unboundedPeriodBound(): TimelapsePeriodBound {
  return { kind: 'unbounded' };
}

/** Проверка режима границы периода. */
export function isTimelapsePeriodBoundKind(value: unknown): value is TimelapsePeriodBoundKind {
  return value === 'unbounded' || value === 'today' || value === 'date';
}

/** Нормализация границы периода: битая или «дата» без корректной даты — «без ограничений». */
export function normalizeTimelapsePeriodBound(raw: unknown): TimelapsePeriodBound {
  if (typeof raw !== 'object' || raw === null) return { kind: 'unbounded' };
  const rec = raw as Record<string, unknown>;
  if (rec.kind === 'today') return { kind: 'today' };
  if (rec.kind === 'date') {
    const date = typeof rec.date === 'string' ? rec.date.trim() : '';
    return isValidLocalDay(date) ? { kind: 'date', date } : { kind: 'unbounded' };
  }
  return { kind: 'unbounded' };
}

/** Нормализация периода «с… по…»: `null` — вся история. */
export function normalizeTimelapsePeriod(period: TimelapsePeriod | null): TimelapsePeriod | null {
  if (period === null) return null;
  return {
    from: normalizeTimelapsePeriodBound(period.from),
    to: normalizeTimelapsePeriodBound(period.to),
  };
}

/** Разбор сохранённого периода «с… по…»: не объект — `null` (вся история сети). */
export function parseTimelapsePeriod(raw: unknown): TimelapsePeriod | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  return {
    from: normalizeTimelapsePeriodBound(rec.from),
    to: normalizeTimelapsePeriodBound(rec.to),
  };
}

/** Локальная «голая дата» `YYYY-MM-DD` момента `ms` в поясе наблюдателя. */
export function localDayOfMs(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Локальная полночь дня `YYYY-MM-DD` в миллисекундах; невалидная дата — `null`. */
export function msOfLocalDay(day: string): number | null {
  if (!isValidLocalDay(day)) return null;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  const value = new Date(year, month - 1, date, 0, 0, 0, 0).getTime();
  return Number.isNaN(value) ? null : value;
}

/**
 * Начало периода масштаба, содержащего момент `ms` (локальный пояс).
 * День — локальная полночь; неделя — с учётом `firstDayOfWeek` (ISO 1 = пн…7 =
 * вс, c74099b3); месяц — первое число локального месяца.
 */
export function periodStart(ms: number, scale: TimelapseScale, firstDayOfWeek = 1): number {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return ms;
  if (scale === 'week') {
    const offset = weekStartOffset(localDayOfMs(ms), firstDayOfWeek);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset, 0, 0, 0, 0).getTime();
  }
  if (scale === 'month') {
    return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/** Начало следующего периода масштаба после периода, содержащего `ms`. */
export function nextPeriodStart(ms: number, scale: TimelapseScale, firstDayOfWeek = 1): number {
  const start = periodStart(ms, scale, firstDayOfWeek);
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return start;
  if (scale === 'week') {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, 0, 0, 0, 0).getTime();
  }
  if (scale === 'month') {
    return new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0).getTime();
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

/** Конец периода (начало следующего), содержащего `ms`. */
export function periodEnd(ms: number, scale: TimelapseScale, firstDayOfWeek = 1): number {
  return nextPeriodStart(periodStart(ms, scale, firstDayOfWeek), scale, firstDayOfWeek);
}

/**
 * Дата появления каждой мысли: `min(created_at, начало самой ранней её
 * дневниковой записи)` (ad53b39c). Записи на связи (legacy `owner_link_id`)
 * мыслей не порождают — их id нет в карте мыслей. Для HOME правило то же —
 * её дневниковые записи привязаны к ней как к мысли.
 */
export function appearanceByThoughtId(history: TimelapseHistory): Map<string, number> {
  const appearance = new Map<string, number>();
  for (const row of history.thoughts) {
    appearance.set(row[0], row[1]);
  }
  for (const row of history.diary) {
    const existing = appearance.get(row[1]);
    if (existing === undefined) continue;
    if (row[2] < existing) appearance.set(row[1], row[2]);
  }
  return appearance;
}

/**
 * Пересечение истории с серверным id-набором отбора (требование 0a0e323e):
 * остаются только отобранные мысли, связи между ними (оба конца в наборе) и
 * дневниковые записи, привязанные к этим мыслям или связям. `selectedIds ===
 * null` — отбора нет, история возвращается как есть (тот же объект).
 *
 * Волна 19 (задача bf964f1d, требование b7227b2b): HOME — всегда проходящая.
 * При активном отборе и известном `homeId` сохраняются дневниковые строки
 * HOME (цель записей HOME участвует в полосе дневниковых записей); мысль и
 * связи HOME в кадр отбора не добавляются — подсветка облачков HOME не
 * меняется (индекс и так исключает записи HOME из `thought.diary`).
 */
export function filterTimelapseHistory(
  history: TimelapseHistory,
  selectedIds: ReadonlySet<string> | null,
  homeId: string | null = null,
): TimelapseHistory {
  if (selectedIds === null) return history;
  const thoughts = history.thoughts.filter((row) => selectedIds.has(row[0]));
  const thoughtIds = new Set(thoughts.map((row) => row[0]));
  const links = history.links.filter((row) => thoughtIds.has(row[1]) && thoughtIds.has(row[2]));
  const linkIds = new Set(links.map((row) => row[0]));
  const diary = history.diary.filter(
    (row) =>
      thoughtIds.has(row[1]) ||
      linkIds.has(row[1]) ||
      (homeId !== null && row[1] === homeId),
  );
  return { thoughts, links, diary };
}

/** Самая ранняя дата появления мысли; `null` — мыслей в истории нет. */
export function earliestAppearanceMs(history: TimelapseHistory): number | null {
  let earliest: number | null = null;
  for (const value of appearanceByThoughtId(history).values()) {
    if (earliest === null || value < earliest) earliest = value;
  }
  return earliest;
}

/**
 * Начало периода масштаба, содержащего дату точной границы; `null` — дата
 * невалидна. Граница «с» разворачивается в начало дня, «по» — в конец дня;
 * на сетке периодов это период, содержащий указанный день.
 */
function periodBoundStart(
  bound: TimelapsePeriodBound,
  scale: TimelapseScale,
  firstDayOfWeek: number,
): number | null {
  if (bound.kind !== 'date') return null;
  const dayMs = msOfLocalDay(bound.date ?? '');
  if (dayMs === null) return null;
  return periodStart(dayMs, scale, firstDayOfWeek);
}

/**
 * Диапазон полосы времени (61c6cce2; период — задача 8c67e1ef): от начала
 * периода самой ранней даты появления (или границы «с» периода) до начала
 * периода «сегодня» (или границы «по» периода). Пустая сеть (мыслей нет) —
 * `null`. Будущая дата шкалу не продвигает: конец — не позже «сегодня»;
 * начало выше конца прижимается к нему (защита от даты создания в будущем и
 * противоречивого периода). Период сужает диапазон полосы и пределы
 * воспроизведения; «с» = с начала указанного дня, «по» = по конец указанного
 * дня.
 */
export function computeTimeRange(
  history: TimelapseHistory,
  scale: TimelapseScale,
  firstDayOfWeek: number,
  nowMs: number,
  period: TimelapsePeriod | null = null,
): TimeRange | null {
  const earliest = earliestAppearanceMs(history);
  if (earliest === null) return null;
  const todayStart = periodStart(nowMs, scale, firstDayOfWeek);
  let startMs = Math.min(periodStart(earliest, scale, firstDayOfWeek), todayStart);
  let endMs = todayStart;
  const from = period?.from ?? null;
  if (from !== null && from.kind !== 'unbounded') {
    const boundMs =
      from.kind === 'today' ? todayStart : periodBoundStart(from, scale, firstDayOfWeek);
    if (boundMs !== null) startMs = Math.max(startMs, boundMs);
  }
  const to = period?.to ?? null;
  if (to !== null && to.kind !== 'unbounded') {
    const boundMs =
      to.kind === 'today' ? todayStart : periodBoundStart(to, scale, firstDayOfWeek);
    if (boundMs !== null) endMs = Math.min(endMs, boundMs);
  }
  if (startMs > endMs) startMs = endMs;
  return { startMs, endMs };
}

/**
 * Включает ли верхняя граница периода сегодняшний момент (живой режим на
 * конце диапазона). «Без ограничений» и «текущая дата» — да; точная дата —
 * пока день границы «по» не закончился (сегодня или в будущем).
 */
export function periodIncludesNow(period: TimelapsePeriod | null, nowMs: number): boolean {
  const to = period?.to ?? null;
  if (to === null || to.kind === 'unbounded' || to.kind === 'today') return true;
  const dayStart = msOfLocalDay(to.date ?? '');
  if (dayStart === null) return true;
  return nextPeriodStart(dayStart, 'day', 1) > nowMs;
}

/**
 * Позиция на живом конце диапазона: последняя позиция полосы И период не
 * обрезан прошлым. На границе «по» в прошлом воспроизведение тоже
 * останавливается, но картинка заморожена (живой режим не активен).
 */
export function isAtLiveEnd(
  positionMs: number,
  range: TimeRange,
  period: TimelapsePeriod | null,
  nowMs: number,
): boolean {
  return isAtToday(positionMs, range) && periodIncludesNow(period, nowMs);
}

/** Возраст сети в днях: от самой ранней даты появления до `nowMs`; пустая — `null`. */
export function networkAgeDays(history: TimelapseHistory, nowMs: number): number | null {
  const earliest = earliestAppearanceMs(history);
  if (earliest === null) return null;
  return Math.max(0, (nowMs - earliest) / DAY_MS);
}

/**
 * Масштаб по умолчанию по возрасту сети (2de6d77d): моложе 30 дней — день,
 * моложе 365 дней — неделя, старше — месяц. Нет истории (`null`) — день.
 */
export function defaultScaleForAge(ageDays: number | null): TimelapseScale {
  if (ageDays === null) return 'day';
  if (ageDays < 30) return 'day';
  if (ageDays < 365) return 'week';
  return 'month';
}

/**
 * Прижатие позиции к диапазону и сетке периодов (03b5f7fc): вне диапазона —
 * к ближайшей границе (`startMs`/`endMs`), внутри — к началу периода масштаба.
 */
export function clampPosition(
  rawMs: number,
  range: TimeRange,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): number {
  if (!Number.isFinite(rawMs) || rawMs <= range.startMs) return range.startMs;
  if (rawMs >= range.endMs) return range.endMs;
  const snapped = periodStart(rawMs, scale, firstDayOfWeek);
  if (snapped < range.startMs) return range.startMs;
  if (snapped > range.endMs) return range.endMs;
  return snapped;
}

/** Позиция «сегодня» — последний период диапазона (a1f8ad49). */
export function isAtToday(positionMs: number, range: TimeRange): boolean {
  return positionMs >= range.endMs;
}

/** Полный видимый отрезок оси для диапазона: от начала до конца периода «сегодня». */
export function fullAxisWindow(
  range: TimeRange,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): AxisWindow {
  return {
    startMs: range.startMs,
    endMs: periodEnd(range.endMs, scale, firstDayOfWeek),
  };
}

/**
 * Прижатие окна оси к полному отрезку с сохранением длины (не меньше
 * `minSpanMs`). Пустое/битое окно — полный отрезок.
 */
export function clampAxisWindow(
  win: AxisWindow,
  bounds: AxisWindow,
  minSpanMs = AXIS_MIN_SPAN_MS,
): AxisWindow {
  const total = bounds.endMs - bounds.startMs;
  if (!(total > 0)) return { startMs: bounds.startMs, endMs: bounds.startMs };
  const minSpan = Math.min(Math.max(minSpanMs, 1), total);
  let span = win.endMs - win.startMs;
  if (!(span > 0)) return { startMs: bounds.startMs, endMs: bounds.endMs };
  span = Math.min(total, Math.max(minSpan, span));
  let start = win.startMs;
  if (start < bounds.startMs) start = bounds.startMs;
  if (start + span > bounds.endMs) start = bounds.endMs - span;
  start = Math.round(start);
  const end = Math.min(bounds.endMs, Math.round(start + span));
  if (end - start < span) start = Math.max(bounds.startMs, Math.round(end - span));
  return { startMs: start, endMs: end };
}

/**
 * Зум окна оси (2c7b1209): `factor` > 1 — отдалить (окно шире), < 1 —
 * приблизить; `anchorFraction` (0…1) — доля под курсором, остающаяся на месте.
 */
export function zoomAxisWindow(
  win: AxisWindow,
  factor: number,
  anchorFraction: number,
  bounds: AxisWindow,
  minSpanMs = AXIS_MIN_SPAN_MS,
): AxisWindow {
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const anchor = Math.min(1, Math.max(0, Number.isFinite(anchorFraction) ? anchorFraction : 0.5));
  const total = bounds.endMs - bounds.startMs;
  const minSpan = Math.min(Math.max(minSpanMs, 1), total);
  const currentSpan = Math.min(total, Math.max(minSpan, win.endMs - win.startMs));
  const targetSpan = Math.min(total, Math.max(minSpan, currentSpan * safeFactor));
  const anchorMs = win.startMs + anchor * currentSpan;
  const start = anchorMs - anchor * targetSpan;
  return clampAxisWindow({ startMs: start, endMs: start + targetSpan }, bounds, minSpan);
}

/**
 * Сдвинуть окно так, чтобы период выбранной позиции оставался в видимом
 * отрезке (после зума якорь может увести от ползунка).
 */
export function ensurePositionVisible(
  win: AxisWindow,
  positionMs: number,
  bounds: AxisWindow,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
  minSpanMs = AXIS_MIN_SPAN_MS,
): AxisWindow {
  const clamped = clampAxisWindow(win, bounds, minSpanMs);
  const span = clamped.endMs - clamped.startMs;
  const pStart = periodStart(positionMs, scale, firstDayOfWeek);
  const pEnd = nextPeriodStart(pStart, scale, firstDayOfWeek);
  if (pStart < clamped.endMs && pEnd > clamped.startMs) return clamped;
  let start: number;
  if (pEnd <= clamped.startMs) start = pStart;
  else start = pEnd - span;
  return clampAxisWindow({ startMs: start, endMs: start + span }, bounds, minSpanMs);
}

/** Все начала периодов диапазона включительно (с защитным потолком). */
export function listPeriods(
  range: TimeRange,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): number[] {
  const out: number[] = [];
  let cursor = range.startMs;
  while (out.length < MAX_PERIODS) {
    out.push(cursor);
    if (cursor >= range.endMs) break;
    const next = nextPeriodStart(cursor, scale, firstDayOfWeek);
    if (!(next > cursor)) break;
    cursor = next;
  }
  return out;
}

/**
 * Начала периодов, пересекающих видимый отрезок оси: от периода начала окна
 * до периода, содержащего момент перед `win.endMs`. Не меньше одного элемента.
 */
export function visiblePeriods(
  range: TimeRange,
  scale: TimelapseScale,
  firstDayOfWeek: number,
  win: AxisWindow,
): number[] {
  const out: number[] = [];
  const first = clampPosition(periodStart(win.startMs, scale, firstDayOfWeek), range, scale, firstDayOfWeek);
  let cursor = first;
  while (out.length < MAX_PERIODS) {
    if (cursor >= win.endMs) break;
    out.push(cursor);
    if (cursor >= range.endMs) break;
    const next = nextPeriodStart(cursor, scale, firstDayOfWeek);
    if (!(next > cursor)) break;
    cursor = next;
  }
  if (out.length === 0) out.push(first);
  return out;
}

/** Индекс позиции в отсортированном списке начал периодов; `-1` — нет. */
export function findPeriodIndex(periods: readonly number[], positionMs: number): number {
  let lo = 0;
  let hi = periods.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = periods[mid] as number;
    if (value === positionMs) return mid;
    if (value < positionMs) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Начало единицы подписи, содержащей `ms` (локальный пояс). */
function tickFloor(ms: number, unit: TickUnit, firstDayOfWeek: number): number {
  if (unit === 'week') return periodStart(ms, 'week', firstDayOfWeek);
  const d = new Date(ms);
  if (unit === 'year') return new Date(d.getFullYear(), 0, 1, 0, 0, 0, 0).getTime();
  if (unit === 'month') return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/** Следующая единица подписи. */
function tickNext(ms: number, unit: TickUnit): number {
  const d = new Date(ms);
  if (unit === 'year') return new Date(d.getFullYear() + 1, 0, 1, 0, 0, 0, 0).getTime();
  if (unit === 'month') return new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0).getTime();
  if (unit === 'week') {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, 0, 0, 0, 0).getTime();
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

/** Короткие названия месяцев по языку интерфейса (`янв.`, `Jan`, `1月`). */
const SHORT_MONTH_KEYS = [
  'timelapse.month.1',
  'timelapse.month.2',
  'timelapse.month.3',
  'timelapse.month.4',
  'timelapse.month.5',
  'timelapse.month.6',
  'timelapse.month.7',
  'timelapse.month.8',
  'timelapse.month.9',
  'timelapse.month.10',
  'timelapse.month.11',
  'timelapse.month.12',
] as const satisfies readonly MessageKey[];

/**
 * Подпись тика (ревизия 6, B1): год `YYYY`; месяц — короткое название месяца
 * по языку интерфейса (`янв.`, `Jan`, `1月`), при переходе окна через год —
 * с годом (`янв. 2026`); день/неделя — дата `DD.MM`.
 */
function tickLabel(ms: number, unit: TickUnit, monthWithYear = false): string {
  const d = new Date(ms);
  if (unit === 'year') return String(d.getFullYear());
  if (unit === 'month') {
    const key = SHORT_MONTH_KEYS[d.getMonth()] ?? SHORT_MONTH_KEYS[0];
    const month = t(key);
    return monthWithYear ? `${month} ${d.getFullYear()}` : month;
  }
  const month = pad2(d.getMonth() + 1);
  return `${pad2(d.getDate())}.${month}`;
}

/** Генерация тиков одной единицы в пределах видимого окна `[start, end)`. */
function generateTicks(win: AxisWindow, unit: TickUnit, firstDayOfWeek: number): number[] {
  const ticks: number[] = [];
  let cursor = tickFloor(win.startMs, unit, firstDayOfWeek);
  if (cursor < win.startMs) cursor = tickNext(cursor, unit);
  while (cursor < win.endMs && ticks.length < MAX_PERIODS) {
    ticks.push(cursor);
    const next = tickNext(cursor, unit);
    if (!(next > cursor)) break;
    cursor = next;
  }
  return ticks;
}

/**
 * Подписи оси для видимого окна (2c7b1209; ревизия 6, B1). Подписываются
 * самые крупные периоды, дающие хотя бы две подписи: годы → короткие названия
 * месяцев → недели/даты (`DD.MM`); если периодов больше `maxTicks`, внутри
 * выбранной единицы берётся шаг (например, каждый 2-й месяц в году или
 * каждая 2-я неделя в месяце). Это убирает пустую шкалу у истории в пределах
 * одного года: годовые тики там дают < 2 подписей, и шкала подписывается
 * месяцами, а не откатывается к одному году.
 */
export function buildAxisTicks(
  win: AxisWindow,
  firstDayOfWeek = 1,
  maxTicks = AXIS_MAX_TICKS,
): AxisTick[] {
  if (!(win.endMs > win.startMs)) return [];
  const limit = Math.max(1, maxTicks);
  const order: readonly TickUnit[] = ['year', 'month', 'week', 'day'];
  let unit: TickUnit = 'day';
  let ticks: number[] = [];
  for (const candidate of order) {
    const generated = generateTicks(win, candidate, firstDayOfWeek);
    if (generated.length >= 2) {
      unit = candidate;
      ticks = generated;
      break;
    }
  }
  if (ticks.length === 0) {
    ticks = generateTicks(win, 'day', firstDayOfWeek);
  }
  if (ticks.length > limit) {
    const stride = Math.ceil(ticks.length / limit);
    ticks = ticks.filter((_ms, index) => index % stride === 0).slice(0, limit);
  }
  const monthWithYear =
    unit === 'month' &&
    new Date(win.startMs).getFullYear() !== new Date(win.endMs - 1).getFullYear();
  return ticks.map((ms) => ({ ms, label: tickLabel(ms, unit, monthWithYear), unit }));
}

/** Длительность пустого промежутка в секундах на скорости `speedDaysPerSec`. */
export function gapPlaybackSeconds(gapMs: number, speedDaysPerSec: number): number {
  if (!(speedDaysPerSec > 0)) return Number.POSITIVE_INFINITY;
  return Math.max(0, gapMs) / DAY_MS / speedDaysPerSec;
}

/**
 * Проматывается ли пустой промежуток (d5e7d388): дольше 5 секунд на выбранной
 * скорости. Волна 4 зовёт это при выборе следующей остановки воспроизведения
 * и показывает плашку `setSkipping(true)`.
 */
export function shouldSkipGap(gapMs: number, speedDaysPerSec: number): boolean {
  return gapPlaybackSeconds(gapMs, speedDaysPerSec) > GAP_SKIP_SECONDS;
}

/** Есть ли мысль на выбранный момент: период появления не позже выбранного (74713726). */
export function thoughtExistsAt(
  positionMs: number,
  appearanceMs: number,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): boolean {
  return periodStart(appearanceMs, scale, firstDayOfWeek) <= positionMs;
}

/** Что делать при выборе мысли в строке поиска (094c58ee). */
export type SearchTarget =
  | { kind: 'camera'; thoughtId: string; positionMs: number }
  | { kind: 'move'; thoughtId: string; positionMs: number }
  | { kind: 'unknown'; thoughtId: string };

/**
 * Выбор мысли в строке поиска (094c58ee): мысль есть на момент — камера к
 * ней (`camera`); её ещё нет — ползунок к моменту появления (`move`, прижата
 * к диапазону). Мысли нет в истории — `unknown`.
 */
export function searchTargetForThought(
  thoughtId: string,
  appearance: ReadonlyMap<string, number>,
  positionMs: number,
  range: TimeRange,
  scale: TimelapseScale,
  firstDayOfWeek = 1,
): SearchTarget {
  const appearanceMs = appearance.get(thoughtId);
  if (appearanceMs === undefined) return { kind: 'unknown', thoughtId };
  if (thoughtExistsAt(positionMs, appearanceMs, scale, firstDayOfWeek)) {
    return { kind: 'camera', thoughtId, positionMs };
  }
  return {
    kind: 'move',
    thoughtId,
    positionMs: clampPosition(appearanceMs, range, scale, firstDayOfWeek),
  };
}

/** Состояние по умолчанию: позиция и масштаб не запомнены, скорость 1 дн/с, Full HD. */
export function defaultTimelapseSavedState(): TimelapseSavedState {
  return {
    positionMs: null,
    scale: null,
    speedDaysPerSec: TIMELAPSE_SPEED_DEFAULT,
    quality: TIMELAPSE_QUALITY_DEFAULT,
    filter: null,
    filterName: '',
    filterSavedId: null,
    linkFilter: null,
    period: null,
    hideInactive: false,
    minNameWidthPx: TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,
    maxNameWidthPx: TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,
    showDiary: false,
    previewNew: true,
    searchQuery: '',
  };
}

/** Является ли значение AST-определением отбора (структурная проверка). */
function isFilterAstValue(value: unknown): value is FilterAst {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { filter?: unknown }).filter === 'object' &&
    (value as { filter?: unknown }).filter !== null
  );
}

/**
 * Разбор сохранённого состояния из `ui_state` (`string | object | null`):
 * битые поля заменяются значениями по умолчанию, скорость прижимается к
 * 0,1–30, неизвестный масштаб/качество/фильтр — «не задано».
 */
export function parseTimelapseSavedState(raw: unknown): TimelapseSavedState {
  const base = defaultTimelapseSavedState();
  let value: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') return base;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return base;
    }
  }
  if (typeof value !== 'object' || value === null) return base;
  const record = value as Record<string, unknown>;
  const positionMs =
    typeof record.positionMs === 'number' && Number.isFinite(record.positionMs)
      ? record.positionMs
      : null;
  return {
    positionMs,
    scale: isTimelapseScale(record.scale) ? record.scale : null,
    speedDaysPerSec: clampSpeed(record.speedDaysPerSec),
    quality: isTimelapseQuality(record.quality) ? record.quality : base.quality,
    filter: isFilterAstValue(record.filter) ? record.filter : null,
    filterName: typeof record.filterName === 'string' ? record.filterName.slice(0, 200) : '',
    filterSavedId:
      typeof record.filterSavedId === 'string' && record.filterSavedId !== ''
        ? record.filterSavedId
        : null,
    linkFilter: parseStoredCanvasLinkFilter(record.linkFilter),
    period: parseTimelapsePeriod(record.period),
    hideInactive: record.hideInactive === true,
    minNameWidthPx: clampMinNameWidthPx(record.minNameWidthPx),
    maxNameWidthPx: clampMaxNameWidthPx(record.maxNameWidthPx),
    // Волна 19: старые сохранения без поля читаются как «выключено».
    showDiary: record.showDiary === true,
    // Волна 24: старые сохранения без поля читаются как «включено»; только
    // явное false выключает предварительный показ новых мыслей.
    previewNew: record.previewNew !== false,
    // Волна 22: старые сохранения без поля читаются как пустая строка.
    searchQuery: typeof record.searchQuery === 'string' ? record.searchQuery : '',
  };
}

/** Сериализация состояния для `ui_state` (строка JSON). */
export function serializeTimelapseSavedState(state: TimelapseSavedState): string {
  return JSON.stringify({
    positionMs: state.positionMs,
    scale: state.scale,
    speedDaysPerSec: clampSpeed(state.speedDaysPerSec),
    quality: state.quality,
    filter: state.filter,
    filterName: state.filterName,
    filterSavedId: state.filterSavedId,
    linkFilter: state.linkFilter,
    period: normalizeTimelapsePeriod(state.period),
    hideInactive: state.hideInactive === true,
    minNameWidthPx: clampMinNameWidthPx(state.minNameWidthPx),
    maxNameWidthPx: clampMaxNameWidthPx(state.maxNameWidthPx),
    showDiary: state.showDiary === true,
    previewNew: state.previewNew !== false,
    searchQuery: state.searchQuery,
  });
}

/** Опции {@link createTimeStrip}. */
export interface TimeStripOptions {
  /** Источник первого дня недели сети (число или резолвер, читается в момент вызова). */
  firstDayOfWeek?: FirstDayOfWeekSource;
  /** Пользователь сдвинул ползунок или ввёл дату — новая позиция (начало периода). */
  onPositionChange?: (positionMs: number) => void;
  /** Нажата иконочная кнопка «Старт»/«Стоп» (экран запускает/останавливает воспроизведение). */
  onPlayToggle?: () => void;
  /** Переключён тумблер записи ролика (нажатое состояние = запись включена). */
  onRecordToggle?: (pressed: boolean) => void;
}

/** Состояние, которое экран передаёт в полосу. */
export interface TimeStripViewState {
  range: TimeRange | null;
  scale: TimelapseScale;
  positionMs: number | null;
  /** Полоса недоступна (загрузка/ошибка/пустая сеть). */
  disabled?: boolean;
  /** Идёт воспроизведение — кнопка показывает иконку «Стоп» и доступна для остановки. */
  playing?: boolean;
  /** Кнопка «Старт»/«Стоп» недоступна (например, позиция «сегодня»). */
  playDisabled?: boolean;
  /** Тумблер записи ролика нажат (запись включена). */
  recordPressed?: boolean;
  /** Тумблер записи недоступен (идёт запись/экспорт). */
  recordDisabled?: boolean;
}

/** Дескриптор построенной полосы времени. */
export interface TimeStripHandle {
  root: HTMLElement;
  /** Ось с тиками, подсветкой периода (ручка перетаскивания), ползунком на ней и плашкой «Перемотка…». */
  axis: HTMLElement;
  /** Ползунок на оси (нативный range фасада `lib/ui/slider`; бегунок скрыт — волна 30). */
  slider: HTMLInputElement;
  /** Поле точной даты (`dateField` — yyyy-MM-dd, календарь; волна 24; без кнопки очистки — волна 28). */
  dateRoot: HTMLElement;
  /** Обновить состояние полосы (диапазон, масштаб, позиция). */
  setState(state: TimeStripViewState): void;
  /** Текущее состояние и видимый отрезок оси. */
  state(): TimeStripViewState & { window: AxisWindow | null };
  /**
   * Перемотка к границе диапазона — то же, что кнопки «В начало»/«В конец»
   * (волна 23, ошибка 909ebbf3: выход в рукоятку для команд Ctrl+F1).
   */
  jumpToEdge(edge: 'start' | 'end'): void;
  /** Показать/скрыть плашку «Перемотка…» (d5e7d388). */
  setSkipping(skipping: boolean): void;
  /** Снять слушатели (teardown вида). */
  destroy(): void;
}

/**
 * Строит полосу времени таймлапса одним рядом: слева от шкалы — кнопка
 * «в начало», ось с тиками, подсветкой периода, ползунком на ней (фасад
 * `uiSlider`) и плашкой «Перемотка…»; справа — «в конец», поле точной даты
 * (`dateField` — сегментная маска yyyy-MM-dd с валидацией, кнопка календаря с
 * диалогом; волна 24, S4; сегментный вид — волна 27, ошибка 4341a02a; кнопки
 * очистки нет, ручная очистка возвращает прежнюю дату — волна 28, ошибка
 * 581f5edb) и тумблер записи ролика с иконкой видеокамеры (ревизия 6,
 * ревизия 24.12.2026, волна 24 — порядок «в конец → дата → Старт/Стоп →
 * запись»). Дублирующего ряда с ползунком нет.
 *
 * Зум оси — Ctrl+колесо над осью (2c7b1209); якорь — доля под курсором.
 * Ползунок идёт по периодам видимого отрезка, шаг — 1 период масштаба
 * (a9deae08); перетаскивание позиции — мышью за подсвеченный промежуток
 * (mousedown+move+up на подсветке, волна 30, ошибка cf5f03ee), клик по оси
 * вне подсветки переводит позицию к периоду под курсором. Позиция вне
 * диапазона прижимается (03b5f7fc).
 */
export function createTimeStrip(opts: TimeStripOptions = {}): TimeStripHandle {
  const fdw = (): number => resolveFirstDayOfWeek(opts.firstDayOfWeek);

  let range: TimeRange | null = null;
  let scale: TimelapseScale = 'day';
  let positionMs: number | null = null;
  let windowMs: AxisWindow | null = null;
  let bounds: AxisWindow | null = null;
  let periods: number[] = [];
  let disabled = false;
  let viewPlaying = false;
  let viewPlayDisabled = false;
  let viewRecordPressed = false;
  let viewRecordDisabled = false;
  let playIconPlaying: boolean | null = null;

  const root = div('timestrip');
  const axis = div('timestrip-axis');
  const highlight = div('timestrip-highlight');
  const ticksBox = div('timestrip-ticks');
  const skipPlate = div('timestrip-skip');
  skipPlate.setAttribute('role', 'status');
  skipPlate.setAttribute('aria-live', 'polite');
  skipPlate.textContent = t('timelapse.strip.skipping');
  skipPlate.hidden = true;

  // Поле точной даты — компонент `dateField` (волна 24, S4; волна 27,
  // ошибка 4341a02a; волна 28, ошибка 581f5edb): сегментная маска yyyy-MM-dd
  // (год | месяц | день) с валидацией (ошибка/частичный ввод — откат к
  // текущему), кнопка календаря с диалогом. Кнопки очистки в полосе нет
  // (hideClear), ручная очистка возвращает прежнюю дату (revertOnEmpty) —
  // API очистки dateField для прочих потребителей сохранён. Нативное
  // `type="date"` в полосе снято; диалог настроек и редактор не затрагиваются.
  // Фокус один — ввод поля; Tab ходит по сегментам и на краю маски штатно
  // уходит дальше (F6-обход полосы цел).
  const dateControl = dateField({
    ariaLabel: t('timelapse.strip.date'),
    disabled: true,
    hideClear: true,
    revertOnEmpty: true,
    onPick: () => pickDateFromDialog(),
    onChange: (value) => {
      onDateTyped(value);
    },
  });
  dateControl.root.classList.add('timestrip-date');
  const dateRoot = dateControl.root;
  const slider = uiSlider({
    min: 0,
    max: 0,
    step: 1,
    value: 0,
    ariaLabel: t('timelapse.strip.slider'),
    formatValue: (value) => {
      const period = periods[Math.round(value)];
      return period === undefined ? '' : localDayOfMs(period);
    },
    onInput: (value) => {
      const period = periods[Math.round(value)];
      if (period === undefined) return;
      commitPosition(period);
    },
  });
  const sliderEl = slider.root as HTMLInputElement;
  sliderEl.classList.add('timestrip-slider');
  // Единый ряд (ревизия 24.12.2026, ошибка 24bd993c): ползунок — прямо на оси.
  axis.append(highlight, ticksBox, sliderEl, skipPlate);

  // Кнопки около полосы (ревизия 6): только иконки фасада lib/ui/icon.
  const jumpStartBtn = iconButton({
    icon: svgIcon('skip-back'),
    title: t('timelapse.strip.start'),
    role: 'ghost',
    class: 'timestrip-jump-start',
    disabled: true,
    onClick: () => {
      jumpToEdge('start');
    },
  });
  const jumpEndBtn = iconButton({
    icon: svgIcon('skip-forward'),
    title: t('timelapse.strip.end'),
    role: 'ghost',
    class: 'timestrip-jump-end',
    disabled: true,
    onClick: () => {
      jumpToEdge('end');
    },
  });
  const playBtn = iconButton({
    icon: svgIcon('play'),
    title: t('timelapse.action.start'),
    role: 'secondary',
    class: 'timestrip-play',
    disabled: true,
    onClick: () => {
      opts.onPlayToggle?.();
    },
  });
  const recordToggle = toggleButton({
    icon: svgIcon('video'),
    title: t('timelapse.record.toggle'),
    pressed: false,
    variant: 'glyph',
    extraClass: 'timestrip-record',
    disabled: true,
    onChange: (pressed) => {
      opts.onRecordToggle?.(pressed);
    },
  });
  const controls = div('timestrip-controls');
  // Волна 24 (требование 44ab45ce): «в конец» → поле даты → «Старт/Стоп» →
  // переключатель записи ролика.
  controls.append(jumpEndBtn, dateRoot, playBtn, recordToggle.root);
  root.append(jumpStartBtn, axis, controls);

  /** Позиция из пользовательского ввода: прижать к диапазону и запомнить. */
  function commitPosition(next: number): void {
    if (range === null) return;
    const clamped = clampPosition(next, range, scale, fdw());
    positionMs = clamped;
    syncPosition();
    opts.onPositionChange?.(clamped);
  }

  /**
   * Позиция по координате мыши над осью в видимом окне: общая для клика по
   * оси и драга за подсвеченный промежуток (волна 30, ошибка cf5f03ee).
   * Ограничения зума и диапазона — те же, что у `commitPosition`.
   */
  function commitPositionFromClientX(clientX: number): void {
    if (range === null || windowMs === null) return;
    const rect = axis.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : 0;
    if (width <= 0) return;
    const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / width));
    commitPosition(windowMs.startMs + fraction * (windowMs.endMs - windowMs.startMs));
  }

  /** Кнопки «в начало»/«в конец» шкалы (ревизия 6): позиция на границе диапазона. */
  function jumpToEdge(edge: 'start' | 'end'): void {
    if (range === null || disabled) return;
    commitPosition(edge === 'start' ? range.startMs : range.endMs);
  }

  /**
   * Ввод даты в поле точной даты (2c7b1209): пустое значение не приходит —
   * `revertOnEmpty` возвращает прежнюю дату (волна 28, ошибка 581f5edb).
   */
  function onDateTyped(value: string): void {
    if (range === null) return;
    const ms = msOfLocalDay(value);
    if (ms === null) return;
    commitPosition(ms);
  }

  /** Кнопка календаря поля даты: диалог выбора одной даты (волна 24, S4). */
  function pickDateFromDialog(): Promise<string | null> {
    const current = positionMs === null ? '' : localDayOfMs(positionMs);
    const initial = isValidLocalDay(current) ? current : localDayOfMs(Date.now());
    return openDatePeriodDialog({
      allowPeriod: false,
      allowTime: false,
      initial: { from: initial, to: initial },
      firstDayOfWeek: fdw(),
      title: t('timelapse.strip.date'),
    }).then((picked) => (picked === null ? null : picked.from));
  }

  /** Пересчитать видимые периоды по текущему окну. */
  function refreshPeriods(): void {
    if (range === null || windowMs === null) {
      periods = [];
      return;
    }
    periods = visiblePeriods(range, scale, fdw(), windowMs);
  }

  /** Перерисовать тики оси. */
  function syncTicks(): void {
    ticksBox.replaceChildren();
    if (windowMs === null) return;
    const span = windowMs.endMs - windowMs.startMs;
    if (!(span > 0)) return;
    for (const tick of buildAxisTicks(windowMs, fdw())) {
      const node = div('timestrip-tick');
      node.textContent = tick.label;
      node.style.left = `${((tick.ms - windowMs.startMs) / span) * 100}%`;
      ticksBox.append(node);
    }
  }

  /** Подсветка периода под ползунком (a9deae08). */
  function syncHighlight(): void {
    if (windowMs === null || positionMs === null || range === null) {
      highlight.style.left = '0%';
      highlight.style.width = '0%';
      highlight.hidden = true;
      return;
    }
    const span = windowMs.endMs - windowMs.startMs;
    if (!(span > 0)) {
      highlight.style.left = '0%';
      highlight.style.width = '0%';
      highlight.hidden = true;
      return;
    }
    const pStart = periodStart(positionMs, scale, fdw());
    const pEnd = nextPeriodStart(pStart, scale, fdw());
    const left = Math.min(1, Math.max(0, (pStart - windowMs.startMs) / span));
    const right = Math.min(1, Math.max(0, (pEnd - windowMs.startMs) / span));
    highlight.hidden = false;
    highlight.style.left = `${left * 100}%`;
    highlight.style.width = `${Math.max(0, right - left) * 100}%`;
    highlight.setAttribute('data-period-start', String(pStart));
    highlight.setAttribute('data-period-end', String(pEnd));
  }

  /** Кнопки у полосы и поле даты: доступность, иконка play/stop, тумблер записи. */
  function syncControls(): void {
    const unavailable = disabled || range === null;
    jumpStartBtn.disabled = unavailable;
    jumpEndBtn.disabled = unavailable;
    playBtn.disabled = unavailable || viewPlayDisabled;
    const title = t(viewPlaying ? 'timelapse.action.stop' : 'timelapse.action.start');
    if (playBtn.title !== title) {
      playBtn.title = title;
      playBtn.setAttribute('aria-label', title);
    }
    if (playIconPlaying !== viewPlaying) {
      playIconPlaying = viewPlaying;
      const nextIcon = svgIcon(viewPlaying ? 'stop' : 'play');
      const currentIcon = playBtn.querySelector(':scope > svg.icon');
      if (currentIcon !== null) currentIcon.replaceWith(nextIcon);
      else playBtn.prepend(nextIcon);
    }
    recordToggle.setPressed(viewRecordPressed);
    recordToggle.root.disabled = unavailable || viewRecordDisabled;
    dateControl.setDisabled(unavailable);
  }

  /** Синхронизировать ползунок, поле даты, подсветку и data-атрибуты. */
  function syncPosition(): void {
    if (range === null || windowMs === null) {
      sliderEl.disabled = true;
      sliderEl.min = '0';
      sliderEl.max = '0';
      slider.setValue(0);
      dateControl.setValue('');
      syncControls();
      syncHighlight();
      syncAttributes();
      return;
    }
    const index = positionMs === null ? -1 : findPeriodIndex(periods, positionMs);
    const maxIndex = Math.max(0, periods.length - 1);
    sliderEl.disabled = disabled;
    sliderEl.min = '0';
    sliderEl.max = String(maxIndex);
    slider.setValue(index < 0 ? 0 : index);
    dateControl.setValue(positionMs === null ? '' : localDayOfMs(positionMs));
    syncControls();
    syncHighlight();
    syncAttributes();
  }

  /** Программные атрибуты состояния для стенда и тестов. */
  function syncAttributes(): void {
    root.setAttribute('data-timelapse-scale', scale);
    root.setAttribute('data-timelapse-range-start', range === null ? '' : String(range.startMs));
    root.setAttribute('data-timelapse-range-end', range === null ? '' : String(range.endMs));
    root.setAttribute('data-timelapse-position', positionMs === null ? '' : String(positionMs));
    root.setAttribute('data-timelapse-view-start', windowMs === null ? '' : String(windowMs.startMs));
    root.setAttribute('data-timelapse-view-end', windowMs === null ? '' : String(windowMs.endMs));
    root.setAttribute('data-timelapse-periods', String(periods.length));
    root.setAttribute('data-timelapse-disabled', disabled || range === null ? 'true' : 'false');
    const dragging =
      root.getAttribute('data-timelapse-dragging') === 'true' && !disabled && range !== null;
    root.setAttribute('data-timelapse-dragging', dragging ? 'true' : 'false');
  }

  /** Полная перестройка окна/тиков/периодов и позиции. */
  function refreshAll(): void {
    if (range === null) {
      bounds = null;
      windowMs = null;
      periods = [];
      syncTicks();
      syncHighlight();
      syncPosition();
      return;
    }
    if (bounds === null) bounds = fullAxisWindow(range, scale, fdw());
    windowMs = clampAxisWindow(
      windowMs ?? bounds,
      bounds,
      AXIS_MIN_SPAN_MS,
    );
    if (positionMs !== null) {
      windowMs = ensurePositionVisible(windowMs, positionMs, bounds, scale, fdw());
    }
    refreshPeriods();
    syncTicks();
    syncHighlight();
    syncPosition();
  }

  /** Ctrl+колесо над осью — зум оси (2c7b1209). */
  const onWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey || range === null || bounds === null || windowMs === null) return;
    if (!(event.deltaY !== 0)) return;
    event.preventDefault();
    const rect = axis.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : 0;
    const anchor = width > 0 ? Math.min(1, Math.max(0, (event.clientX - rect.left) / width)) : 0.5;
    const factor = event.deltaY < 0 ? 1 / AXIS_ZOOM_FACTOR : AXIS_ZOOM_FACTOR;
    windowMs = zoomAxisWindow(windowMs, factor, anchor, bounds, AXIS_MIN_SPAN_MS);
    if (positionMs !== null) {
      windowMs = ensurePositionVisible(windowMs, positionMs, bounds, scale, fdw());
    }
    refreshPeriods();
    syncTicks();
    syncHighlight();
    syncPosition();
  };
  axis.addEventListener('wheel', onWheel, { passive: false });

  /**
   * Захват ползунка (синтетический mousedown на нативном range): mousedown
   * поднимает подсветку перетаскивания на всей полосе. На оси range не
   * перехватывает мышь (pointer-events: none — волна 30, ошибка cf5f03ee),
   * поэтому реальный жест идёт через подсветку ниже.
   */
  const onSliderMouseDown = (): void => {
    if (range === null || disabled) return;
    root.setAttribute('data-timelapse-dragging', 'true');
    document.addEventListener('mouseup', onDragMouseUp);
  };

  /** Движение мыши при драге за промежуток: позиция следует за курсором. */
  const onHighlightMouseMove = (event: MouseEvent): void => {
    if (root.getAttribute('data-timelapse-dragging') !== 'true') return;
    commitPositionFromClientX(event.clientX);
  };

  /**
   * Перетаскивание за подсвеченный промежуток (волна 30, ошибка cf5f03ee):
   * mousedown на подсветке ставит позицию по координате мыши, движение ведёт
   * её до отпускания, mouseup в любом месте завершает жест. Границы
   * промежутка остаются видимыми засечками, фокус — на ползунке (клавиатура
   * после драга работает как раньше).
   */
  const onHighlightMouseDown = (event: MouseEvent): void => {
    if (range === null || disabled) return;
    if (event.button !== 0) return;
    event.preventDefault();
    sliderEl.focus({ preventScroll: true });
    root.setAttribute('data-timelapse-dragging', 'true');
    commitPositionFromClientX(event.clientX);
    document.addEventListener('mousemove', onHighlightMouseMove);
    document.addEventListener('mouseup', onDragMouseUp);
  };

  /** Отпускание мыши (на ползунке/подсветке или в любом месте документа) завершает drag. */
  function onDragMouseUp(): void {
    if (root.getAttribute('data-timelapse-dragging') !== 'true') return;
    root.setAttribute('data-timelapse-dragging', 'false');
    document.removeEventListener('mouseup', onDragMouseUp);
    document.removeEventListener('mousemove', onHighlightMouseMove);
  }

  sliderEl.addEventListener('mousedown', onSliderMouseDown);
  sliderEl.addEventListener('mouseup', onDragMouseUp);
  highlight.addEventListener('mousedown', onHighlightMouseDown);

  /**
   * Клик по оси вне подсветки — переход к периоду под курсором (2c7b1209)
   * с фокусом на ползунке: стрелки/Home/End работают сразу после клика,
   * как и у прежнего нативного range во всю ось (волна 30, ошибка cf5f03ee).
   */
  const onAxisClick = (event: MouseEvent): void => {
    if (range === null || windowMs === null) return;
    if (event.target === sliderEl || event.target === highlight) return;
    sliderEl.focus({ preventScroll: true });
    commitPositionFromClientX(event.clientX);
  };
  axis.addEventListener('click', onAxisClick);

  function setState(state: TimeStripViewState): void {
    const nextScale = isTimelapseScale(state.scale) ? state.scale : 'day';
    const nextRange = state.range === null ? null : { startMs: state.range.startMs, endMs: state.range.endMs };
    const rangeChanged =
      (range === null) !== (nextRange === null) ||
      (range !== null &&
        nextRange !== null &&
        (range.startMs !== nextRange.startMs || range.endMs !== nextRange.endMs));
    const scaleChanged = nextScale !== scale;
    scale = nextScale;
    range = nextRange;
    disabled = state.disabled === true;
    viewPlaying = state.playing === true;
    viewPlayDisabled = state.playDisabled === true;
    viewRecordPressed = state.recordPressed === true;
    viewRecordDisabled = state.recordDisabled === true;
    if (disabled || range === null) onDragMouseUp();
    if (range === null) {
      positionMs = null;
      bounds = null;
      windowMs = null;
      refreshAll();
      return;
    }
    if (rangeChanged || scaleChanged) {
      bounds = fullAxisWindow(range, scale, fdw());
      windowMs = bounds;
    } else if (bounds === null) {
      bounds = fullAxisWindow(range, scale, fdw());
    }
    positionMs = clampPosition(state.positionMs ?? range.startMs, range, scale, fdw());
    refreshAll();
  }

  function setSkipping(skipping: boolean): void {
    skipPlate.hidden = !skipping;
    root.setAttribute('data-timelapse-skipping', skipping ? 'true' : 'false');
  }

  function destroy(): void {
    axis.removeEventListener('wheel', onWheel);
    axis.removeEventListener('click', onAxisClick);
    sliderEl.removeEventListener('mousedown', onSliderMouseDown);
    sliderEl.removeEventListener('mouseup', onDragMouseUp);
    highlight.removeEventListener('mousedown', onHighlightMouseDown);
    onDragMouseUp();
  }

  setSkipping(false);
  setState({ range: null, scale: 'day', positionMs: null });

  return {
    root,
    axis,
    slider: sliderEl,
    dateRoot,
    setState,
    state: () => ({
      range,
      scale,
      positionMs,
      disabled,
      playing: viewPlaying,
      playDisabled: viewPlayDisabled,
      recordPressed: viewRecordPressed,
      recordDisabled: viewRecordDisabled,
      window: windowMs,
    }),
    jumpToEdge,
    setSkipping,
    destroy,
  };
}
