/**
 * «Календарь месяца» — общий библиотечный компонент (0.10.1, приёмка №5,
 * задача 7ce662c4; элемент интерфейса 55b07702 «Календарь месяца в «Дневнике»»).
 *
 * Один календарь на два применения: панель отбора «Дневника» (выбор дня или
 * недели = «Применить» с периодом) и диалог «Дата/период»
 * (`lib/date-period-dialog.ts` — выбор дня, перетаскивание диапазона). Двух
 * разных календарей в коде быть не должно.
 *
 * **Навигация.** Строка заголовка: месяц — кликабельная кнопка (открывает
 * ВЫПАДАЮЩИЙ ПОПОВЕР со списком январь–декабрь без года; высота календаря от
 * этого не меняется), год — кнопка, превращающаяся НА СВОЁМ ЖЕ МЕСТЕ в
 * маленькое поле ввода года (4 цифры; Enter/blur — применить, Esc — отмена),
 * справа в той же строке «<» (месяц назад), «○» (сегодня), «>» (месяц вперёд).
 * Дни соседних месяцев приглушены.
 *
 * **Первый день недели.** Строки сетки, подписи столбцов, номер недели и клик по
 * строке недели строятся от `firstDayOfWeek` — настройки сети (ISO 1 = пн … 7 = вс,
 * требование 1b77decd: «ВСЕ календарные виджеты» учитывают её, а не каждая по
 * своему). Не задан — понедельник (поведение прежних версий).
 *
 * **Одиночный клик и перетаскивание.** Клик по дню сообщает хозяину день
 * (`onPickDay`). Перетаскивание (mousedown → движение → mouseup) сообщает
 * упорядоченный диапазон (`onRangeChange`). Сетка при старте перетаскивания НЕ
 * перестраивается (меняется только выделение классов) — иначе узел-цель
 * теряется и одиночный `click` по дню не доходит (приёмка №6, п.3).
 * Перетаскивание начинается только на ячейке дня: номер недели его не
 * запускает и диапазон не расширяет. Отпускание вне сетки и `Esc` отменяют
 * жест и возвращают прежнее выделение (задача 3054fe86).
 *
 * **Что компонент НЕ делает.** Он не применяет период и не трогает данные: клик
 * по дню/неделе лишь сообщает хозяину выбранное (`onPickDay`/`onPickWeek`),
 * перетаскивание диапазона — через `onRangeChange`. Инвариант панели «поля
 * периода — единственный источник дат» остаётся на экране.
 *
 * **Маркеры дня (0.16.1, требование ab9d627b).** Индикация дня — маркеры-цвета
 * в четырёх ФИКСИРОВАННЫХ местах слева от номера: записи (синий), задачи и
 * напоминания (оранжевый), датовые факты и date-ссылки (зелёный), просрочка
 * (красный). Цвета — только токены дизайн-системы (`--accent`/`--warn`/`--ok`/
 * `--danger`, обе темы). Счётчиков в клетках нет: число-счётчик и точки-пороги
 * 0.10.2 упразднены. Источник маркеров — опция `markers`; НЕ задана — режим
 * `markers: off` (диалог «Дата/период» маркеров не показывает), включает его
 * только панель отбора «Дневника».
 *
 * Чистая сетка месяца ({@link buildMonthWeeks}) и примитивы дат — `lib/dates.ts`
 * (перенесены из `screens/chronicle/diary.ts`, чтобы библиотека не зависела от
 * экрана). DOM собирается на общем словаре кнопок (`lib/ui/button.ts`), поля —
 * `lib/ui/field.ts`, список месяцев — общий поповер `lib/ui/popover.ts` (свои
 * кнопки/поля/панели не пишутся; сторожи `guard-ui-buttons`, `guard-ui-fields`,
 * `guard-ui-popover`).
 */

import { div, el, span } from './dom.js';
import { CALENDAR_MARKER_ORDER, type CalendarMarkerKind } from '@etn/shared';
import { buildMonthWeeks, firstOfMonth, todayLocal, type CalendarWeek } from './dates.js';
import {
  binding,
  defineKeyContext,
  pushKeyContext,
  pushKeyOverlay,
  type KeyOverlayHandle,
} from './keymap.js';
import {
  currentCaret,
  getCurrent,
  registerCaretContainer,
  releaseCaret,
  setCurrent,
  unregisterCaretContainer,
} from './ui/current-element.js';
import { nextCalendarDay, type CalendarNavAction } from './ui/nav-core.js';
import { uiButton } from './ui/button.js';
import { fieldInput } from './ui/field.js';
import { openPopover, type PopoverHandle } from './ui/popover.js';
import { createDelayedOpen } from './preview-open-delay.js';
import { t } from './i18n.js';

export { buildMonthWeeks } from './dates.js';
export type { CalendarCell, CalendarWeek } from './dates.js';

/** Подписи дней недели Пн…Вс; функция — текст берётся в момент рендера (ошибка ebed42d3). */
function weekdayNames(): string[] {
  return [
    t('calendar.pn'),
    t('calendar.vt'),
    t('calendar.sr'),
    t('calendar.cht'),
    t('calendar.pt'),
    t('calendar.sb'),
    t('calendar.vs'),
  ];
}

/**
 * Подписи столбцов дней недели, начиная с первого дня недели сети
 * (ISO 1 = пн … 7 = вс, требование 1b77decd). При `firstDayOfWeek = 1` —
 * прежний порядок Пн…Вс.
 */
export function weekdayLabels(firstDayOfWeek = 1): string[] {
  const iso = firstDayOfWeek >= 1 && firstDayOfWeek <= 7 ? firstDayOfWeek : 1;
  const offset = iso - 1;
  const weekdays = weekdayNames();
  return [...weekdays.slice(offset), ...weekdays.slice(0, offset)];
}
/** Полные названия месяцев для списка выбора (январь–декабрь). */
function monthNames(): string[] {
  return [
    t('calendar.yanvar'),
    t('calendar.fevral'),
    t('calendar.mart'),
    t('calendar.aprel'),
    t('calendar.may'),
    t('calendar.iyun'),
    t('calendar.iyul'),
    t('calendar.avgust'),
    t('calendar.sentyabr'),
    t('calendar.oktyabr'),
    t('calendar.noyabr'),
    t('calendar.dekabr'),
  ];
}
/** Короткие подписи месяца в заголовке («сен 2026»). */
function monthNamesShort(): string[] {
  return [
    t('calendar.yanv'),
    t('calendar.fev'),
    t('calendar.mar'),
    t('calendar.apr'),
    t('calendar.may2'),
    t('calendar.iyun2'),
    t('calendar.iyul2'),
    t('calendar.avg'),
    t('calendar.sen'),
    t('calendar.okt'),
    t('calendar.noya'),
    t('calendar.dek'),
  ];
}

/** Границы вводимого года. */
const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

/**
 * Окно «глушения» повторного открытия списка месяцев: после закрытия поповера
 * кликом по кнопке месяца тот же клик не должен открывать список заново
 * (pointerdown закрывает панель раньше, чем приходит `click`).
 */
const MONTH_REOPEN_GUARD_MS = 400;

/**
 * Счётчики содержимого дня для попапа наведения (0.16.1, уточнение 2026-11-19,
 * пункт 7). Задачи и напоминания делят маркер `plans`, но в пояснении дня
 * считаются раздельно — пользователь видит, чего именно в дате сколько.
 */
export interface MonthCalendarDayCounts {
  records: number;
  tasks: number;
  reminders: number;
  facts: number;
  overdue: number;
}

/** Опции сборки календаря месяца. */
export interface MonthCalendarOptions {
  /** Начало выделенного периода (пусто — нет). */
  from?: string;
  /** Конец выделенного периода (пусто — нет). */
  to?: string;
  /** Сегодняшний локальный день (подсветка). */
  today?: string;
  /**
   * Источник маркеров дня (0.16.1, требование ab9d627b). НЕ задан — маркеры
   * ВЫКЛЮЧЕНЫ (`markers: off` по умолчанию): общий компонент показывает
   * маркеры только у календаря панели отбора «Дневника», календарь диалога
   * «Дата/период» рендерится без них.
   */
  markers?: (day: string) => readonly CalendarMarkerKind[];
  /**
   * Содержимое дня для ПОПАПА НАВЕДЕНИЯ (0.16.1, уточнение 2026-11-19, пункт 7):
   * наведение на день с задержкой {@link CTRL_PREVIEW_OPEN_DELAY_MS} (ровно
   * 0.5 с) показывает пояснение — цветные маркеры с количествами. `null` или
   * не задано — попапа нет (диалог «Дата/период» остаётся прежним); включает
   * его только календарь панели отбора «Дневника».
   */
  dayInfo?: (day: string) => MonthCalendarDayCounts | null;
  /** Клик по дню. */
  onPickDay?: (day: string) => void;
  /**
   * ДВОЙНОЙ клик по дню (активация). Отделён от {@link MonthCalendarOptions.onPickDay}:
   * одиночный клик только выбирает день, активация подтверждает выбор в
   * диалоге (закрывает его) — та же конвенция, что у списков/таблиц
   * (`lib/ui/tree.ts`/`table-grid.ts`, ошибка d1a009fa). Двойной клик
   * распознаётся по счётчику нажатий (`MouseEvent.detail >= 2`), а НЕ нативным
   * `dblclick`: после первого клика сетка пересобирается (`render()`), узел дня
   * заменяется, и браузер `dblclick` не присылает (ошибка 609deba0 п.4).
   */
  onPickDayActivate?: (day: string) => void;
  /** Клик по строке недели (аргумент — ПЕРВЫЙ день недели сети). */
  onPickWeek?: (firstDayOfWeek: string) => void;
  /** Перетаскивание диапазона: `from`/`to` — упорядоченные локальные даты. */
  onRangeChange?: (from: string, to: string) => void;
  /** Кнопка «○» (сегодня): перейти к текущей дате. */
  onToday?: () => void;
  /** Первоначально показанный месяц (по умолчанию — из `today`/сегодня). */
  month?: { year: number; month: number };
  /** Смена показанного месяца (стрелки/список месяцев/смена года). */
  onMonthChange?: (year: number, month: number) => void;
  /** Показывать колонку номеров недель (панель — да, диалог — нет). */
  weekNumbers?: boolean;
  /** Разрешить выбор диапазона перетаскиванием (диалог — да). */
  enableRangeDrag?: boolean;
  /**
   * Первый день недели сети (ISO 1 = пн … 7 = вс, требование 1b77decd): от него
   * строятся строки сетки, подписи столбцов, номер недели и клик по строке
   * недели. Не задан — понедельник (поведение прежних версий).
   */
  firstDayOfWeek?: number;
}

/** Рукоятка календаря. */
export interface MonthCalendarHandle {
  root: HTMLElement;
  /** Перерисовать выделение периода извне. */
  setSelection(from: string, to: string): void;
  /**
   * Перерисовать сетку, не меняя выделения и показанного месяца: источник
   * маркеров — замыкание хозяина, поэтому новые данные маркеров появляются
   * только после перерисовки (`refreshCalendarMarkers` экрана «Дневника»).
   */
  refresh(): void;
  /** Показать месяц по дате `YYYY-MM-DD`. */
  showDate(day: string): void;
  /** Показанный месяц. */
  getMonth(): { year: number; month: number };
  /**
   * Сменить первый день недели сети без пересоздания календаря (требование
   * 1b77decd): сетка, подписи столбцов и строки недель перерисовываются сразу.
   * Некорректное значение трактуется как понедельник (1).
   */
  setFirstDayOfWeek(firstDayOfWeek: number): void;
  /**
   * Снять каретку сетки и её регистрацию в реестре окна. Зовётся при закрытии
   * диалога и размонтировании панели: контейнер не должен переживать узел.
   */
  destroy(): void;
}

/**
 * Подпись маркера для подсказки; текст берётся в момент рендера (словарь живой).
 */
function markerTitle(kind: CalendarMarkerKind): string {
  switch (kind) {
    case 'records':
      return t('calendar.marker.records');
    case 'plans':
      return t('calendar.marker.plans');
    case 'facts':
      return t('calendar.marker.facts');
    case 'overdue':
      return t('calendar.marker.overdue');
  }
}

/**
 * Столбик маркеров дня (слева от номера дня): четыре фиксированных места,
 * присутствующие маркеры покрашены токенами дизайн-системы, отсутствующие не
 * видны, но занимают своё место. Счётчиков в клетке нет (0.16.1: число-счётчик
 * и точки-пороги 0.10.2 упразднены).
 */
function buildMarkers(present: ReadonlySet<CalendarMarkerKind>): HTMLElement {
  const box = el('span', 'cal-markers');
  for (const kind of CALENDAR_MARKER_ORDER) {
    const marker = el('span', `cal-marker cal-marker--${kind}`);
    if (present.has(kind)) marker.title = markerTitle(kind);
    else marker.classList.add('is-off');
    box.append(marker);
  }
  return box;
}

/** Наименьшая из двух дат. */
function minDay(a: string, b: string): string {
  return a <= b ? a : b;
}

/** Наибольшая из двух дат. */
function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}

/** Счётчик календарей: у каждого свой контекст сочетаний (замыкание года). */
let yearInputContextSeq = 0;

/** Счётчик календарей: у каждого своя каретка сетки дней и свой контекст. */
let gridContextSeq = 0;

/** Строит календарь месяца. */
export function buildMonthCalendar(opts: MonthCalendarOptions): MonthCalendarHandle {
  const weekNumbers = opts.weekNumbers !== false;
  const dragEnabled = opts.enableRangeDrag === true;
  let firstDayOfWeek =
    typeof opts.firstDayOfWeek === 'number' && opts.firstDayOfWeek >= 1 && opts.firstDayOfWeek <= 7
      ? opts.firstDayOfWeek
      : 1;

  const root = div('cal');
  if (!weekNumbers) root.classList.add('cal--no-weeks');

  const head = div('cal-head');
  const monthBtn = uiButton({
    label: '',
    role: 'ghost',
    size: 's',
    title: t('calendar.title.selectMonth'),
    class: 'cal-month',
    onClick: () => toggleMonthList(),
  });
  const yearBtn = uiButton({
    label: '',
    role: 'ghost',
    size: 's',
    title: t('calendar.title.editYear'),
    class: 'cal-year',
    onClick: () => openYearInput(),
  });
  // Год и поле его ввода стоят в одной ячейке: поле раскрывается НА МЕСТЕ
  // подписи, а не отдельной строкой (приёмка №6, п.5).
  const yearCell = div('cal-year-cell');
  const spacer = div('cal-head-spacer');
  const prevBtn = uiButton({
    label: '‹',
    role: 'ghost',
    size: 's',
    title: t('calendar.title.predyduschiyMonth'),
    class: 'cal-nav cal-prev',
    onClick: () => shiftMonth(-1),
  });
  const todayBtn = uiButton({
    label: '○',
    role: 'ghost',
    size: 's',
    title: t('calendar.title.pereytiTekuscheyDate'),
    class: 'cal-today',
    onClick: () => goToday(),
  });
  const nextBtn = uiButton({
    label: '›',
    role: 'ghost',
    size: 's',
    title: t('calendar.title.sleduyuschiyMonth'),
    class: 'cal-nav cal-next',
    onClick: () => shiftMonth(1),
  });
  head.append(monthBtn, yearCell, spacer, prevBtn, todayBtn, nextBtn);

  const yearInput = fieldInput({
    type: 'number',
    extraClass: 'cal-year-input',
    ariaLabel: t('calendar.ariaLabel.year'),
    title: t('calendar.ariaLabel.year'),
    min: MIN_YEAR,
    max: MAX_YEAR,
  });
  yearInput.style.display = 'none';
  yearCell.append(yearBtn, yearInput);

  const grid = div('cal-grid');

  let from = opts.from ?? '';
  let to = opts.to ?? '';
  const today = opts.today ?? todayLocal();
  let year: number;
  let month: number; // 1..12

  const anchor =
    (opts.from ?? '').trim() !== ''
      ? opts.from!
      : today !== ''
        ? today
        : firstOfMonth(new Date().getFullYear(), 1);
  const anchorDate = new Date(`${anchor}T00:00:00Z`);
  year = opts.month?.year ?? anchorDate.getUTCFullYear();
  month = opts.month?.month ?? anchorDate.getUTCMonth() + 1;

  /** Активен ли drag в данный момент. */
  let dragging = false;
  /** День начала drag. */
  let dragStart = '';
  /** Drag ушёл на другой день (тогда click подавляется). */
  let dragMoved = false;
  /**
   * Гасит ОДИН следующий click: после отмены drag (Esc, отпускание вне сетки)
   * браузер всё равно присылает click по дню — он не должен выбрать день.
   * Сбрасывается на новом mousedown и при первом click.
   */
  let swallowNextClick = false;
  /** Выделение до начала drag — к нему возвращает отмена/отпускание вне сетки. */
  let selectionBeforeDrag = { from, to };
  /** Слушатели окна на время drag (снимаются при завершении — без утечек). */
  let unbindWindowDrag: (() => void) | null = null;
  /** Кнопки дней текущей сетки (для обновления выделения без перестройки). */
  let dayCells: Array<{ day: string; el: HTMLElement }> = [];

  /** Открыт ли inline-ввод года прямо сейчас. */
  let yearEditing = false;
  /** Открытая панель списка месяцев. */
  let monthPopover: PopoverHandle | null = null;
  /** Момент закрытия списка месяцев (защита от повторного открытия). */
  let monthPopoverClosedAt = 0;
  /** Открытый попап содержимого дня (наведение, пункт 7 уточнения 2026-11-19). */
  let dayInfoPopover: PopoverHandle | null = null;

  /** Закрыть попап содержимого дня (перерисовка сетки/новый день/клик). */
  function closeDayInfo(): void {
    dayInfoPopover?.close();
    dayInfoPopover = null;
  }

  /** Строка пояснения дня: маркер вида, подпись вида, количество. */
  function dayInfoRow(kind: CalendarMarkerKind, label: string, count: number): HTMLElement {
    const row = div('cal-day-info-row');
    const dot = el('span', `cal-marker cal-marker--${kind}`);
    if (count === 0) dot.classList.add('is-off');
    row.append(dot, span(label, 'cal-day-info-label'), span(String(count), 'cal-day-info-count'));
    return row;
  }

  /** Тело попапа: пять строк-пояснений (легенда + количества дня). */
  function buildDayInfoBody(counts: MonthCalendarDayCounts): HTMLElement {
    const body = div('cal-day-info');
    body.append(
      dayInfoRow('records', t('calendar.dayInfo.records'), counts.records),
      dayInfoRow('plans', t('calendar.dayInfo.tasks'), counts.tasks),
      dayInfoRow('plans', t('calendar.dayInfo.reminders'), counts.reminders),
      dayInfoRow('facts', t('calendar.dayInfo.facts'), counts.facts),
      dayInfoRow('overdue', t('calendar.dayInfo.overdue'), counts.overdue),
    );
    return body;
  }

  /**
   * Отложенный показ попапа дня: задержка ЕДИНАЯ для предпросмотров
   * ({@link createDelayedOpen}, ровно 500 мс — сторож
   * `guard-ctrl-preview-open-delay`). Панель открывается общим компонентом
   * `lib/ui/popover` под клеткой дня; содержимое считает хозяин в момент показа
   * (`opts.dayInfo`), поэтому данные всегда свежие.
   */
  const dayInfoOpen = createDelayedOpen<{ day: string; element: HTMLElement }>((subject) => {
    if (opts.dayInfo === undefined) return;
    const counts = opts.dayInfo(subject.day);
    if (counts === null) return;
    closeDayInfo();
    dayInfoPopover = openPopover({
      anchor: { element: subject.element },
      content: {
        title: t('calendar.dayInfo.title', [subject.day]),
        body: buildDayInfoBody(counts),
      },
      extraClass: 'cal-day-info-popover',
      onClose: () => {
        dayInfoPopover = null;
      },
    });
  });

  function notifyMonth(): void {
    opts.onMonthChange?.(year, month);
  }

  function shiftMonth(delta: number): void {
    const next = new Date(Date.UTC(year, month - 1 + delta, 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    closeMonthList();
    notifyMonth();
    render();
  }

  function goToday(): void {
    // Намерение фокуса снимаем ДО перерисовки: удаление узла с фокусом
    // сбрасывает `gridFocused` (focusout) раньше, чем мы вернём каретку.
    const hadFocus = gridFocused;
    const d = new Date(`${today}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      year = d.getUTCFullYear();
      month = d.getUTCMonth() + 1;
    }
    closeMonthList();
    notifyMonth();
    render();
    opts.onToday?.();
    // Действие «Сегодня» переводит каретку и выбор на сегодня (требование
    // 6423f147); потребитель мог перерисовать сетку — фокус возвращаем.
    if (today !== '') focusDay(today, hadFocus);
  }

  function pickMonth(next: number): void {
    if (next < 1 || next > 12) return;
    month = next;
    closeMonthList();
    notifyMonth();
    render();
  }

  /** Тело списка месяцев (январь–декабрь) — уходит в общий поповер. */
  function buildMonthList(): HTMLElement {
    const list = div('cal-months');
    for (let i = 0; i < 12; i++) {
      const index = i;
      list.append(
        uiButton({
          label: monthNames()[i]!,
          role: 'ghost',
          size: 's',
          class: 'cal-month-item',
          onClick: () => pickMonth(index + 1),
        }),
      );
    }
    return list;
  }

  /** Открывает/закрывает выпадающий поповер списка месяцев. */
  function toggleMonthList(): void {
    if (monthPopover !== null) {
      monthPopover.close();
      return;
    }
    // Панель только что закрыта кликом вне (в т.ч. по самой кнопке) — этот
    // же клик не должен открывать её снова.
    if (Date.now() - monthPopoverClosedAt < MONTH_REOPEN_GUARD_MS) return;
    monthPopover = openPopover({
      anchor: { element: monthBtn },
      content: { title: t('calendar.title.month'), body: buildMonthList() },
      extraClass: 'cal-months-popover',
      onClose: () => {
        monthPopover = null;
        monthPopoverClosedAt = Date.now();
      },
    });
  }

  function closeMonthList(): void {
    monthPopover?.close();
  }

  /**
   * Слой `Escape` календаря (задача 103d39f5). Пока открыто поле года или идёт
   * перетаскивание диапазона, `Escape` принадлежит календарю, а не диалогу под
   * ним: слой регистрируется в общем реестре диспетчера и как открытый позже
   * оказывается верхним — каркас диалога уступает нажатие ему (ошибка
   * 9ff6b606). Прежний capture-слушатель `window` опережал диалог порядком
   * регистрации; теперь приоритет задаёт реестр.
   */
  let escapeOverlay: KeyOverlayHandle | null = null;
  const holdEscapeLayer = (): void => {
    escapeOverlay ??= pushKeyOverlay({
      id: 'month-calendar',
      onEscape: () => {
        if (yearEditing) {
          cancelYear();
          return true;
        }
        if (!dragging) return false;
        finishDrag(null);
        return true;
      },
    });
  };
  const releaseEscapeLayer = (): void => {
    escapeOverlay?.release();
    escapeOverlay = null;
  };

  /** Открыть поле ввода года вместо кнопки (на том же месте). */
  function openYearInput(): void {
    yearEditing = true;
    yearInput.value = String(year);
    yearInput.style.display = '';
    yearBtn.style.display = 'none';
    yearInput.focus();
    yearInput.select();
    holdEscapeLayer();
  }

  /** Применить введённый год. */
  function commitYear(): void {
    if (!yearEditing) return;
    const value = Number.parseInt(yearInput.value, 10);
    if (Number.isFinite(value)) {
      year = Math.min(MAX_YEAR, Math.max(MIN_YEAR, value));
    }
    closeYearInput();
    notifyMonth();
    render();
  }

  /** Закрыть поле года без применения (Esc). */
  function cancelYear(): void {
    if (!yearEditing) return;
    yearEditing = false;
    yearInput.style.display = 'none';
    yearBtn.style.display = '';
    if (!dragging) releaseEscapeLayer();
    notifyMonth();
    render();
  }

  function closeYearInput(): void {
    yearEditing = false;
    yearInput.style.display = 'none';
    yearBtn.style.display = '';
    if (!dragging) releaseEscapeLayer();
  }

  yearInput.addEventListener('change', commitYear);
  yearInput.addEventListener('blur', commitYear);
  // Клавиатура поля года — через общеклиентский диспетчер (ADR b420b08c,
  // задача fd3d84f4). Escape, как правило, разрешается слоем календаря в
  // реестре диспетчера (он выше любого слоя, открытого раньше), а ветка ниже
  // остаётся страховкой: поле года живёт и вне модального диалога.
  const yearContextId = `month-calendar-year-${(yearInputContextSeq += 1)}`;
  const handleYearKey = (event: KeyboardEvent): boolean => {
    if (event.key === 'Enter') {
      commitYear();
      return true;
    }
    if (event.key === 'Escape') {
      cancelYear();
      return true;
    }
    return false;
  };
  defineKeyContext({
    id: yearContextId,
    bindings: [
      // Прежний обработчик применял год на `event.key === 'Enter'` НЕЗАВИСИМО
      // от модификаторов — нажатие выражено привязкой на каждое подмножество
      // (`lib/keymap-chords.ts`).
      binding('calendar.year.commit', handleYearKey),
      binding('calendar.year.cancel', handleYearKey),
    ],
  });
  let releaseYearContext: (() => void) | null = null;
  const onYearFocusIn = (): void => {
    releaseYearContext ??= pushKeyContext(yearContextId);
  };
  const onYearFocusOut = (): void => {
    releaseYearContext?.();
    releaseYearContext = null;
  };
  yearInput.addEventListener('focusin', onYearFocusIn as EventListener);
  yearInput.addEventListener('focusout', onYearFocusOut as EventListener);

  // Esc в поле года отменяет правку года, а НЕ закрывает модальный диалог
  // (`showDialog` слушает Escape в capture-фазе). Пока открыто поле года или
  // идёт drag, календарь держит слой в общем реестре диспетчера
  // (`pushKeyOverlay`, задача 103d39f5): открытый позже диалог уступает ему
  // нажатие — приёмка №6, п.5; отмена drag — задача 3054fe86. Своего
  // перехвата клавиш календарь не держит (сторож `guard-keymap-single-point`).

  function inPeriod(day: string): boolean {
    if (from !== '' && day < from) return false;
    if (to !== '' && day > to) return false;
    return from !== '' || to !== '';
  }

  /** Обновляет классы выделения на существующих кнопках дней. */
  function paintSelection(): void {
    for (const cell of dayCells) {
      cell.el.classList.toggle('is-selected', inPeriod(cell.day));
      cell.el.classList.toggle('is-selected-from', from !== '' && cell.day === from);
      cell.el.classList.toggle('is-selected-to', to !== '' && cell.day === to);
    }
  }

  function renderHead(): void {
    monthBtn.textContent = monthNamesShort()[month - 1]!;
    yearBtn.textContent = String(year);
    // Год, показанный в поле ввода, синхронизируем с текущим.
    if (yearEditing || yearInput.style.display !== 'none') yearInput.value = String(year);
  }

  // --- Каретка сетки дней ----------------------------------------------------
  // Требование 6423f147 (задача fd6aa128): сетка дней — одна точка остановки
  // Tab, стрелки ходят по дням, Home/End — к краям недели сети, PgUp/PgDn —
  // месяцы, Shift+стрелки расширяют период, «Сегодня» — действие реестра.
  // Механика `roving` и рамка — модуль каретки `lib/ui/current-element.ts`,
  // правила движения — ядро навигации (`nextCalendarDay`), сочетания — записи
  // реестра `calendar.*`; своего обработчика стрелок календарь не держит.
  const gridCaretId = `month-calendar-grid-${(gridContextSeq += 1)}`;
  let caretDay = (opts.from ?? '').trim() !== '' ? opts.from! : today;

  /** Кнопка дня в текущей сетке (`null` — дня нет среди отрисованных). */
  function elementOfDay(day: string): HTMLElement | null {
    return dayCells.find((cell) => cell.day === day)?.el ?? null;
  }

  /**
   * Перерегистрировать контейнер каретки после перерисовки сетки: кнопки дней
   * новые, а механика `roving` (единственный Tab-стоп на текущем дне) —
   * состояние модуля каретки.
   */
  function syncGridCaret(): void {
    registerCaretContainer({
      id: gridCaretId,
      mechanic: 'roving',
      root: grid,
      keys: () => dayCells.map((cell) => cell.day),
      elementOf: elementOfDay,
    });
  }

  /**
   * Первая установка Tab-стопа: последний выбранный день (или сегодня), а не
   * первый день видимой недели. Позицию окна не занимаем — рамка появится при
   * входе фокусом; занятую другой панелью каретку не перебиваем.
   */
  function initGridCaret(): void {
    if (getCurrent(gridCaretId) !== null) return;
    if (currentCaret() !== null) return;
    setCurrent(gridCaretId, caretDay !== '' ? caretDay : today);
    releaseCaret();
  }

  /** Поставить каретку на день; `focus` — перевести DOM-фокус и подвести. */
  function focusDay(day: string, focus: boolean): void {
    if (day === '') return;
    caretDay = day;
    setCurrent(gridCaretId, day, { focus, scroll: focus });
    if (!focus) return;
    // Перерисовка сетки удаляет прежний узел с фокусом, и браузерная «focus
    // fixup» возвращает фокус в `body` уже ПОСЛЕ обработчика: без догоняющего
    // фокуса следующее нажатие уходило бы мимо календаря (PgUp/PgDn после
    // перелистывания месяца — сценарий 4130ca12). Догоняем макрозадачей и
    // только если фокус всё ещё принадлежит сетке.
    setTimeout(() => {
      if (!gridFocused) return;
      const element = elementOfDay(day);
      if (element === null) return;
      const active = (globalThis as { document?: Document }).document?.activeElement ?? null;
      if (active !== element) element.focus();
    }, 0);
  }

  /** Показать месяц дня `day`, если он ушёл за границу отрисованного месяца. */
  function showDay(day: string): void {
    const d = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return;
    const nextYear = d.getUTCFullYear();
    const nextMonth = d.getUTCMonth() + 1;
    if (nextYear === year && nextMonth === month) return;
    year = nextYear;
    month = nextMonth;
    closeMonthList();
    notifyMonth();
    render();
  }

  /** Движение каретки: день за границей месяца перелистывает сетку сам. */
  function moveGridCaret(action: CalendarNavAction): void {
    const base = caretDay !== '' ? caretDay : from !== '' ? from : today;
    if (base === '') return;
    const next = nextCalendarDay(base, action, firstDayOfWeek);
    showDay(next);
    focusDay(next, true);
  }

  /**
   * Расширение периода от ЗАКРЕПЛЁННОЙ даты (Shift+стрелки): закреплённая —
   * противоположный край выделения, поэтому каретка двигает вторую границу.
   * Однодневное выделение растёт от самого дня; диапазон нормализуется.
   */
  function extendPeriod(action: CalendarNavAction): void {
    const base = caretDay !== '' ? caretDay : from !== '' ? from : today;
    if (base === '') return;
    const next = nextCalendarDay(base, action, firstDayOfWeek);
    const anchor = from !== '' && base === from && base !== to ? to : from !== '' ? from : base;
    from = minDay(anchor, next);
    to = maxDay(anchor, next);
    showDay(next);
    paintSelection();
    focusDay(next, true);
    opts.onRangeChange?.(from, to);
    // Потребитель мог перерисовать сетку (`setSelection`) — вернуть фокус.
    if (gridFocused) focusDay(next, true);
  }

  /** Enter на дне: выбор дня тем же путём, что клик. */
  function selectGridDay(): void {
    const day = caretDay !== '' ? caretDay : from !== '' ? from : today;
    if (day === '') return;
    opts.onPickDay?.(day);
    if (gridFocused) focusDay(day, true);
  }

  // Клавиатура сетки — через общеклиентский диспетчер (ADR b420b08c): пока
  // фокус внутри сетки, её контекст на вершине стека.
  const gridContextId = `${gridCaretId}-keys`;
  const handleGridKey = (action: CalendarNavAction) => (): boolean => {
    moveGridCaret(action);
    return true;
  };
  defineKeyContext({
    id: gridContextId,
    bindings: [
      binding('calendar.day.left', handleGridKey('left')),
      binding('calendar.day.right', handleGridKey('right')),
      binding('calendar.day.up', handleGridKey('up')),
      binding('calendar.day.down', handleGridKey('down')),
      binding('calendar.day.home', handleGridKey('home')),
      binding('calendar.day.end', handleGridKey('end')),
      binding('calendar.month.prev', handleGridKey('monthPrev')),
      binding('calendar.month.next', handleGridKey('monthNext')),
      binding('calendar.day.extendLeft', () => {
        extendPeriod('left');
        return true;
      }),
      binding('calendar.day.extendRight', () => {
        extendPeriod('right');
        return true;
      }),
      binding('calendar.day.extendUp', () => {
        extendPeriod('up');
        return true;
      }),
      binding('calendar.day.extendDown', () => {
        extendPeriod('down');
        return true;
      }),
      binding('calendar.day.select', () => {
        selectGridDay();
        return true;
      }),
      binding('calendar.today', () => {
        goToday();
        return true;
      }),
    ],
  });
  let releaseGridContext: (() => void) | null = null;
  /** Фокус клавиатуры внутри сетки: внешняя перерисовка возвращает его. */
  let gridFocused = false;
  const onGridFocusIn = (event: Event): void => {
    gridFocused = true;
    releaseGridContext ??= pushKeyContext(gridContextId);
    const target = event.target as HTMLElement | null;
    const cell = target === null ? undefined : dayCells.find((item) => item.el === target);
    if (cell !== undefined && cell.day !== caretDay) {
      caretDay = cell.day;
      setCurrent(gridCaretId, cell.day);
    }
  };
  const onGridFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && grid.contains(next)) return;
    gridFocused = false;
    releaseGridContext?.();
    releaseGridContext = null;
  };
  grid.addEventListener('focusin', onGridFocusIn as EventListener);
  grid.addEventListener('focusout', onGridFocusOut as EventListener);

  function buildDay(cell: { day: string; inMonth: boolean }): HTMLElement {
    const classes = ['cal-day'];
    if (!cell.inMonth) classes.push('is-out');
    if (cell.day === today) classes.push('is-today');
    if (inPeriod(cell.day)) classes.push('is-selected');
    if (from !== '' && cell.day === from) classes.push('is-selected-from');
    if (to !== '' && cell.day === to) classes.push('is-selected-to');
    const label = String(Number(cell.day.slice(8, 10)));
    const button = uiButton({
      label: '',
      role: 'ghost',
      size: 's',
      title: cell.day,
      class: classes.join(' '),
      onClick: (event) => {
        if (dragMoved || swallowNextClick) {
          // Завершение перетаскивания или отменённый drag: click уже обработан
          // в mouseup / не должен выбирать день после отмены.
          dragMoved = false;
          swallowNextClick = false;
          return;
        }
        opts.onPickDay?.(cell.day);
        // Двойной клик — активация дня (подтверждение выбора), распознанная по
        // счётчику нажатий: узел заменяется после первого клика и нативный
        // `dblclick` не доходит (ошибка 609deba0 п.4).
        if ((event as MouseEvent).detail >= 2) opts.onPickDayActivate?.(cell.day);
      },
    });
    // Маркеры дня — столбик фиксированных мест СЛЕВА от номера дня (0.16.1,
    // требование ab9d627b). Хозяин не передал источник (`markers: off`) —
    // столбика нет вовсе: календарь диалога «Дата/период» остаётся прежним.
    if (opts.markers !== undefined) {
      button.append(buildMarkers(new Set(opts.markers(cell.day))));
    }
    // Попап содержимого дня (пункт 7 уточнения 2026-11-19; пачка 9, задача
    // ef6d1aab): наведение с задержкой 0.5 с; уход курсора отменяет ещё не
    // открывшийся попап и ЗАКРЫВАЕТ уже открытый — курсор покинул
    // дату-источник, всплывашка гаснет. Клик по дню закрывает (день
    // выбирается, пояснение больше не нужно).
    if (opts.dayInfo !== undefined) {
      button.addEventListener('mouseenter', () => {
        dayInfoOpen.schedule({ day: cell.day, element: button });
      });
      button.addEventListener('mouseleave', () => {
        dayInfoOpen.cancel();
        closeDayInfo();
      });
      button.addEventListener('mousedown', () => dayInfoOpen.cancel());
      button.addEventListener('click', () => closeDayInfo());
    }
    button.append(span(label, 'cal-day-num'));
    if (dragEnabled) wireDrag(button, cell.day);
    return button;
  }

  /**
   * Перетаскивание диапазона: mousedown → движение → mouseup. Во время drag
   * сетка НЕ пересобирается — обновляются только классы выделения, поэтому
   * узел-цель остаётся на месте и одиночный `click` по дню срабатывает.
   *
   * Drag начинается ТОЛЬКО на ячейке дня: номер недели и заголовок календаря
   * его не запускают, а движение над номером недели не расширяет диапазон
   * (у номера недели нет обработчиков drag). Отпускание вне ячеек и `Esc`
   * отменяют drag и возвращают прежнее выделение — «залипшего» диапазона и
   * случайного применения периода не остаётся.
   */
  function wireDrag(button: HTMLElement, day: string): void {
    button.addEventListener('mousedown', (event) => {
      // Только основная кнопка мыши: правый клик/средняя не начинают drag.
      if ((event as MouseEvent).button !== 0) return;
      // Сетка могла перерисоваться между нажатием и завершением предыдущего
      // жеста — начинаем чистый drag.
      unbindWindowDrag?.();
      dragging = true;
      dragMoved = false;
      swallowNextClick = false;
      dragStart = day;
      selectionBeforeDrag = { from, to };
      from = day;
      to = day;
      bindWindowDrag();
      holdEscapeLayer();
      paintSelection();
    });
    button.addEventListener('mousemove', () => {
      if (!dragging) return;
      if (day !== dragStart) dragMoved = true;
      from = minDay(dragStart, day);
      to = maxDay(dragStart, day);
      paintSelection();
    });
    button.addEventListener('mouseup', () => {
      finishDrag(day);
    });
  }

  /** Завершить drag: `endDay = null` — отмена (Esc/отпускание вне сетки). */
  function finishDrag(endDay: string | null): void {
    if (!dragging) return;
    dragging = false;
    unbindWindowDrag?.();
    unbindWindowDrag = null;
    if (!yearEditing) releaseEscapeLayer();
    const start = dragStart;
    dragStart = '';
    if (endDay === null) {
      // Отмена: возвращаем выделение, бывшее до нажатия, и гасим click,
      // который браузер пришлёт после отпускания кнопки.
      from = selectionBeforeDrag.from;
      to = selectionBeforeDrag.to;
      dragMoved = false;
      swallowNextClick = true;
      paintSelection();
      return;
    }
    if (start === endDay) {
      // Обычный клик — день выберет onClick; подавлять его не нужно.
      dragMoved = false;
      return;
    }
    from = minDay(start, endDay);
    to = maxDay(start, endDay);
    dragMoved = true;
    swallowNextClick = false;
    paintSelection();
    opts.onRangeChange?.(from, to);
  }

  /**
   * Слушатель окна живёт только пока идёт drag: отпускание кнопки вне
   * календаря завершает жест отменой (иначе выделение осталось бы
   * «залипшим»). `Esc` отменяет drag постоянным capture-слушателем календаря
   * выше — второго перехвата клавиш не заводим.
   */
  function bindWindowDrag(): void {
    const onMouseUp = (): void => finishDrag(null);
    window.addEventListener('mouseup', onMouseUp);
    unbindWindowDrag = () => {
      window.removeEventListener('mouseup', onMouseUp);
    };
  }

  function renderGrid(): void {
    grid.replaceChildren();
    dayCells = [];
    const headRow = div('cal-row cal-row-head');
    if (weekNumbers) headRow.append(span('', 'cal-week-num'));
    for (const name of weekdayLabels(firstDayOfWeek)) headRow.append(span(name, 'cal-wd'));
    grid.append(headRow);

    for (const week of buildMonthWeeks(year, month, firstDayOfWeek)) {
      const row = div('cal-row');
      if (weekNumbers) {
        const weekTitle = t('calendar.week', [week.week, week.days[0]!.day, week.days[6]!.day]);
        const weekButton = uiButton({
          label: String(week.week),
          role: 'ghost',
          size: 's',
          title: weekTitle,
          class: 'cal-week',
          onClick: () => opts.onPickWeek?.(week.days[0]!.day),
        });
        // Номер недели — кнопка: Enter/Space работают нативно, а подпись для
        // экранного диктора объясняет, что именно выделится (задача 3054fe86).
        weekButton.setAttribute('aria-label', weekTitle);
        // Перетаскивание диапазона начинается только на днях: у номера недели
        // обработчиков drag нет, поэтому жест над ним неделю не выделяет.
        row.append(weekButton);
      }
      for (const cell of week.days) {
        const button = buildDay(cell);
        dayCells.push({ day: cell.day, el: button });
        row.append(button);
      }
      grid.append(row);
    }
    paintSelection();
  }

  function render(): void {
    // Сетка пересобирается, и узел-якорь попапа дня исчезает: закрываем панель
    // и снимаем неоткрывшееся ожидание — попап не должен указывать на
    // удалённый узел.
    dayInfoOpen.cancel();
    closeDayInfo();
    renderHead();
    renderGrid();
    // Кнопки дней новые — механика каретки (единственный Tab-стоп) применяется
    // к ним заново; позиция контейнера при этом сохраняется.
    syncGridCaret();
  }

  render();
  root.append(head, grid);
  initGridCaret();

  return {
    root,
    setSelection: (nextFrom, nextTo) => {
      const hadFocus = gridFocused;
      from = nextFrom;
      to = nextTo;
      // Каретка следует за выбранным днём, если он есть.
      if (nextFrom !== '') caretDay = nextFrom;
      render();
      // Внешняя перерисовка заменила кнопки дней — фокус возвращаем, только
      // если он был в сетке до перерисовки (иное не должно «тянуть» его из
      // другой панели).
      if (hadFocus) focusDay(caretDay, true);
    },
    refresh: () => {
      const hadFocus = gridFocused;
      render();
      if (hadFocus) focusDay(caretDay, true);
    },
    showDate: (day) => {
      const hadFocus = gridFocused;
      const d = new Date(`${day}T00:00:00Z`);
      if (Number.isNaN(d.getTime())) return;
      year = d.getUTCFullYear();
      month = d.getUTCMonth() + 1;
      caretDay = day;
      closeMonthList();
      render();
      if (hadFocus) focusDay(day, true);
    },
    getMonth: () => ({ year, month }),
    setFirstDayOfWeek: (next) => {
      const hadFocus = gridFocused;
      firstDayOfWeek = next >= 1 && next <= 7 ? next : 1;
      render();
      if (hadFocus) focusDay(caretDay, true);
    },
    /**
     * Снять каретку и снять регистрацию контейнера: календарь закрыт (диалог)
     * или панель размонтирована. Без этого реестр каретки копил бы мёртвые
     * контейнеры, а `applyCaretFrame` обходил бы удалённые узлы.
     */
    destroy: () => {
      gridFocused = false;
      releaseGridContext?.();
      releaseGridContext = null;
      grid.removeEventListener('focusin', onGridFocusIn as EventListener);
      grid.removeEventListener('focusout', onGridFocusOut as EventListener);
      unregisterCaretContainer(gridCaretId);
    },
  };
}

/** Показанная неделя (`CalendarWeek`) — реэкспорт типа для потребителей. */
export type MonthCalendarWeek = CalendarWeek;
