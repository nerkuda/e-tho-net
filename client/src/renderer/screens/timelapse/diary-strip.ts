/**
 * Полоса дневниковых записей таймлапса — композитный экранный модуль
 * (0.18.1, волна 19, задача bf964f1d; ревизия 27.12.2026 — волна 21, ошибка
 * d6c99732, требование b7227b2b «Полоса дневниковых записей таймлапса»;
 * прецедент — ADR полосы времени таймлапса 2330c65b-ce99-4a45-b6c5-518c240a43d2,
 * ADR модуля 46f2d8b1-b350-48f5-8e41-7307ce18f44d).
 *
 * **Роль.** Прозрачный ряд в 2 ряда над полосой времени: чипы дневниковых
 * записей выбранного периода (состав и порядок считает чистая модель
 * `lib/timelapse/diary-strip-model.ts`, раскладку — `diary-strip-layout.ts`,
 * переходы наведения/анимации — `diary-strip-state.ts`). Собирается из
 * существующих фасадов (`svgIcon`, `uiButton`, `menuAction`/`showMenuAt`,
 * `openPopover`, стили `.chron-chip`) и НЕ является универсальным контролом:
 * после приёмки — включение в коллекцию эталонов
 * (`cf36bf55-aec0-459b-bdb5-125ed5539038`).
 *
 * **Чип (ревизия 27.12.2026).** `svgIcon('calendar-month')` + имя
 * (`recordDisplayTitle` сервера; пустое — `diary.emptyTitle`); периода в чипе
 * нет (отменено положение волны 19); нативного `title` нет (подсказка —
 * всплывашка наведения); нейтральные цвета `.chron-chip` (`--surface`/
 * `--border`), высота 24 px, обвязка ширины 36 px; запись не мысль — стиль
 * облачка не наследует. Чип несёт атрибуты Ctrl-предпросмотра
 * `markDiaryRecordPreview` (`data-hp-kind="diary-record"`, id записи, полное
 * имя, период). Чип — фокусируемая нативная кнопка словаря `uiButton` (роль
 * ghost, плотность s, `type="button"`): Enter и Space открывают запись тем же
 * путём, что клик (волна 23, требование a78dabe1); вид чипа даёт сочетание
 * классов `.diarystrip-chip.chron-chip`.
 *
 * **Компоновка (вариант A, ревизия 27.12.2026).** Ряд в общем потоке
 * `.timelapse-view` между областью холста и хостом полосы времени
 * (прозрачный, без фона и рамок); высота (2 × 24 + 4 = 52 px) зарезервирована
 * всегда при включённой опции, включая период без записей. Рядов всегда ровно
 * 2, укладка row-major (ряд 1 — первые ⌈n/2⌉ записей, ряд 2 — остальные).
 * Ширина чипа динамическая: естественная = 36 + textWidth(имя); просторный
 * кап — min(550, W); если суммарная ширина рядов в просторном капе > W —
 * плотный режим: кап 220 для длинных имён (короткие — естественные), пересчёт
 * с нуля; без гистерезиса; W — ширина окна полосы; пересчёт при смене состава
 * и ширины (ResizeObserver). Переполнение даёт горизонтальную панораму с
 * кусочками чипов у краёв (окно `overflow: hidden`).
 *
 * **Панорама и порции.** Колесо над полосой плавно панорамирует ленту
 * горизонтально (накопление дельты, как на карте; без переполнения — ничего,
 * событие не гасится). Рендерятся только чипы окна `[pan − W, pan + 2W]`
 * (видимые + запас ~1 экран в обе стороны, прижато к содержимому) — при
 * подходе к краю отрисованного добавляется следующая порция чипов: все записи
 * периода уже в памяти, порции только рендерятся. Ряды (`rowsEl`) и чипы
 * внутри них обновляются keyed-сверкой `reconcileKeyed`
 * (`lib/ui/keyed-list.ts`, задача 6952c619): неизменные чипы сохраняют
 * DOM-identity. Сброс панорамы к началу — при смене периода показа и при
 * старте воспроизведения.
 *
 * **Наведение (ревизия 27.12.2026).** Только на паузе. Одно состояние на
 * всплывашку и подсветку целей (`diary-strip-state.ts`): чип → ожидание 0,5 с
 * (общий планировщик `createDelayedOpen`, константа 500 мс) → одновременно
 * всплывашка (`openPopover`: строка 1 — период, строка 2 — полное имя;
 * max-width 420 px, перенос строк, `pointer-events: none`, якорь — курсор) и
 * подсветка целей записи (`onHighlightChange` → движок
 * `setExternalHover`: «как при наведении на мысль»). Соседний чип — прежнее
 * снимается сразу, новое через 0,5 с; уход с чипа/с полосы на холст —
 * снимается сразу; Ctrl на чипе — всплывашка и подсветка скрыты (идёт
 * Ctrl-предпросмотр записи, свои 500 мс); отпущенный Ctrl — обычное наведение;
 * на воспроизведении всё выключено, при старте воспроизведения открытое
 * закрывается.
 *
 * **Воспроизведение.** На воспроизведении полоса только показывается: корень
 * получает `.diarystrip--playing` (`pointer-events: none`), обработчики
 * клика, колеса и наведения не действуют; экран обновляет состав не чаще раза
 * в 100 мс. При смене периода чипы влетают справа-налево (~200 мс ease-out,
 * класс `.diarystrip--enter` + `@keyframes diary-chip-enter`), старый состав
 * исчезает мгновенно; если период держался < 250 мс — мгновенная замена без
 * анимации; prefers-reduced-motion — без анимации; на паузе смена периода —
 * без анимации; «Стоп» — анимация отменяется.
 *
 * **Клик.** Чип с одной целью (включая единственную HOME) — переход сразу;
 * с двумя и более целями-мыслями (HOME исключён) — меню `showMenuAt` из
 * участвующих целей, якорь — курсор; Esc или клик вне меню отменяют переход.
 * У кусочка чипа зона клика/наведения — видимая часть (окно обрезает).
 * Переход — доменное действие экрана `onOpenRecord` (`focusThought` +
 * `openRecordInEditor` с раскрытием скрытого редактора).
 *
 * **Скриншот.** `clearHover()` гасит транзиентные hover-слои полосы
 * (всплывашку, внешнюю подсветку) перед снимком.
 *
 * Стили `.diarystrip-*` — только в `styles/screens/timelapse.css` под
 * сторожем `guard-timelapse-time-strip.test.ts`.
 */

import { div, span } from '../../lib/dom.js';
import { t } from '../../lib/i18n.js';
import { menuAction, showMenuAt } from '../../lib/menu.js';
import { markDiaryRecordPreview, watchPointerMove } from '../../lib/hover-preview.js';
import {
  defineKeyContext,
  predicateBinding,
  pushKeyContext,
  undefineKeyContext,
  type KeyCommandHandler,
} from '../../lib/keymap.js';
import { createDelayedOpen } from '../../lib/preview-open-delay.js';
import { openPopover, type PopoverHandle } from '../../lib/ui/popover.js';
import { uiButton } from '../../lib/ui/button.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { reconcileKeyed, type KeyedRenderSpec } from '../../lib/ui/keyed-list.js';
import {
  diaryStripClickPlan,
  type DiaryStripItem,
} from '../../lib/timelapse/diary-strip-model.js';
import {
  clampDiaryStripPan,
  DIARY_CHIP_CHROME_PX,
  DIARY_CHIP_GAP_PX,
  DIARY_STRIP_ROWS,
  diaryStripMaxPan,
  diaryStripOverflow,
  diaryStripRenderRange,
  diaryStripWheelDeltaPx,
  diaryStripWheelPan,
  layoutDiaryStrip,
  renderedDiaryIndexes,
  type DiaryStripLayout,
} from '../../lib/timelapse/diary-strip-layout.js';
import {
  DIARY_STRIP_ENTER_ANIMATION_MS,
  diaryStripEnterAnimation,
  diaryStripHoverActivate,
  diaryStripHoverSync,
  IDLE_DIARY_STRIP_HOVER,
  type DiaryStripHoverState,
} from '../../lib/timelapse/diary-strip-state.js';

/** Число видимых рядов полосы (решение заказчика — 2 ряда). */
export { DIARY_STRIP_ROWS };

/** Счётчик идентификаторов контекста клавиатуры полосы (уникальность при пересоздании). */
let diaryHoverContextSeq = 0;

/** Высота чипа, px (как `.chron-chip`). */
export const DIARY_STRIP_ROW_HEIGHT_PX = 24;

/** Зазор между рядами, px (совпадает с зазором чипов `DIARY_CHIP_GAP_PX`). */
export const DIARY_STRIP_ROW_GAP_PX = DIARY_CHIP_GAP_PX;

/** Шаг ряда по вертикали, px: высота чипа + зазор. */
const DIARY_STRIP_ROW_STRIDE_PX = DIARY_STRIP_ROW_HEIGHT_PX + DIARY_STRIP_ROW_GAP_PX;

/** Состояние, которое экран передаёт в полосу. */
export interface DiaryStripState {
  /** Полоса видима (опция «Показывать дневниковые записи» включена, история готова). */
  visible: boolean;
  /** Чипы полосы (состав и порядок — модель). */
  items: readonly DiaryStripItem[];
  /** Идёт воспроизведение: только показ, без обработчиков. */
  playing: boolean;
  /** Ключ периода показа: смена сбрасывает панораму к началу. */
  periodKey: string | null;
}

/** Наблюдаемое состояние полосы для атрибутов экрана (`data-timelapse-diary-*`). */
export interface DiaryStripSnapshot {
  visible: boolean;
  /** Число чипов (0, пока полоса скрыта или записей нет). */
  count: number;
  /** Содержимое шире окна — доступна горизонтальная панорама. */
  overflow: boolean;
  /** Панорама, px (округлённо; 0 — начало). */
  scroll: number;
  /** Плотный режим (кап 220 для длинных имён). */
  dense: boolean;
  /** Ширина содержимого, px (0 — пока полоса скрыта). */
  contentWidth: number;
  /** Чипов в DOM (видимые + запас ~1 экран). */
  rendered: number;
  /** Активный чип наведения (всплывашка/подсветка) или ''. */
  hover: string;
  /** Идёт анимация влёта чипов (класс `.diarystrip--enter`). */
  animating: boolean;
  playing: boolean;
}

/** Действия экрана, которые вызывает модуль. */
export interface DiaryStripOptions {
  /** Переход к цели записи (камера + редактор) — доменное действие экрана. */
  onOpenRecord: (recordId: string, thoughtId: string) => void;
  /** Имя мысли-цели для пункта меню (экран резолвит имена через сервер). */
  targetLabel: (thoughtId: string) => Promise<string>;
  /**
   * Внешняя подсветка целей записи (волна 21): id мыслей-целей активного чипа
   * или `null` — снять. Экран передаёт в движок `setExternalHover`.
   */
  onHighlightChange?: (targets: readonly string[] | null) => void;
  /**
   * Наблюдаемое состояние изменилось без операции экрана (колесо, пересчёт
   * раскладки при смене ширины, наведение, анимация): экран обновляет
   * атрибуты стенда.
   */
  onChange?: () => void;
}

/** Рукоятка полосы дневниковых записей. */
export interface DiaryStripHandle {
  root: HTMLElement;
  setState(state: DiaryStripState): void;
  snapshot(): DiaryStripSnapshot;
  /** Погасить транзиентные hover-слои полосы (всплывашка, подсветка) — перед скриншотом. */
  clearHover(): void;
  destroy(): void;
}

/** Отрендеренный ряд полосы — элемент keyed-сверки `rowsEl`. */
interface RenderedRow {
  /** Номер ряда (0/1) — стабильный ключ строки. */
  index: 0 | 1;
  /** Поколение раскладки/состава: смена пересобирает чипы ряда. */
  generation: number;
  /** Ревизия окна рендера (панорама): смена пересверяет состав чипов ряда. */
  revision: number;
}

/** Представление чипа для keyed-сверки: запись + геометрия + подписи. */
interface ChipView {
  item: DiaryStripItem;
  x: number;
  width: number;
  titleText: string;
  fullTitle: string;
}

/**
 * Создать полосу дневниковых записей. Корень `root` экран вставляет в
 * `.timelapse-view` между областью холста и хостом полосы времени.
 */
export function createDiaryStrip(options: DiaryStripOptions): DiaryStripHandle {
  const root = div('diarystrip');
  root.hidden = true;
  const windowEl = div('diarystrip-window');
  const rowsEl = div('diarystrip-rows');
  windowEl.append(rowsEl);
  root.append(windowEl);

  let destroyed = false;
  let visible = false;
  let playing = false;
  let periodKey: string | null = null;
  let items: readonly DiaryStripItem[] = [];
  let itemsById = new Map<string, DiaryStripItem>();
  let layout: DiaryStripLayout = layoutDiaryStrip([], 0);
  /** Поколение раскладки/состава: пересобирает чипы обоих рядов. */
  let layoutGeneration = 0;
  /** Ревизия окна рендера: меняется при каждой перерисовке (панорама). */
  let renderRevision = 0;
  /** Панорама, px: сдвиг ленты влево (0 — начало). */
  let pan = 0;
  /** Индексы чипов, отрисованных сейчас (видимые + запас). */
  let renderIndexes: number[] = [];
  let renderedSet = new Set<number>();
  let lastWidth = 0;
  /** Момент, с которого держится текущий период (для порога анимации 250 мс). */
  let periodSinceMs = 0;
  let enterTimer: ReturnType<typeof setTimeout> | null = null;

  // --- Наведение -----------------------------------------------------------
  let hoverState: DiaryStripHoverState = IDLE_DIARY_STRIP_HOVER;
  /** Идентификатор контекста диспетчера для Ctrl-жеста на полосе. */
  const hoverContextId = `timelapse-diary-hover-${(diaryHoverContextSeq += 1)}`;
  /** Чип под курсором (по движению указателя) или null. */
  let hoveredId: string | null = null;
  let ctrlHeld = false;
  let cursorX = 0;
  let cursorY = 0;
  let tip: PopoverHandle | null = null;

  // Текущий элемент чипа и его узел имени (keyed-обновление).
  const chipViews = new WeakMap<HTMLElement, ChipView>();
  const chipTitleEls = new WeakMap<HTMLElement, HTMLElement>();

  // Кэш ширины текста (курсорная мера): имена повторяются между периодами,
  // пересчёт раскладки после смены ширины дёшев.
  let widthCache = new Map<string, number>();
  let fontKey = '';
  let measureCanvas: HTMLCanvasElement | null = null;
  let measureCtx: CanvasRenderingContext2D | null = null;

  function syncFont(): void {
    const family = getComputedStyle(root).fontFamily || 'sans-serif';
    const key = `12px ${family}`;
    if (key === fontKey) return;
    fontKey = key;
    widthCache = new Map();
    measureCtx = null;
  }

  function textWidth(text: string): number {
    const cached = widthCache.get(text);
    if (cached !== undefined) return cached;
    if (measureCtx === null) {
      if (measureCanvas === null) measureCanvas = document.createElement('canvas');
      measureCtx = measureCanvas.getContext('2d');
      if (measureCtx !== null) measureCtx.font = fontKey !== '' ? fontKey : '12px sans-serif';
    }
    const width = measureCtx === null ? text.length * 7 : measureCtx.measureText(text).width;
    widthCache.set(text, width);
    return width;
  }

  function chipTitleText(item: DiaryStripItem): string {
    return item.displayTitle !== '' ? item.displayTitle : t('diary.emptyTitle');
  }

  function chipFullTitle(item: DiaryStripItem): string {
    return item.fullTitle.trim() !== '' ? item.fullTitle : t('diary.emptyTitle');
  }

  function rowsWidth(): number {
    return windowEl.clientWidth;
  }

  function prefersReducedMotion(): boolean {
    try {
      return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    } catch {
      return false;
    }
  }

  // --- Раскладка и рендер --------------------------------------------------

  /** Пересчитать раскладку по текущему составу и ширине окна (без рендера). */
  function relayout(): void {
    const natural = items.map(
      (item) => DIARY_CHIP_CHROME_PX + textWidth(chipTitleText(item)),
    );
    layout = layoutDiaryStrip(natural, rowsWidth());
    layoutGeneration += 1;
    pan = clampDiaryStripPan(pan, diaryStripMaxPan(layout));
  }

  function buildChipView(index: number): ChipView {
    const item = items[index]!;
    return {
      item,
      x: layout.xs[index]!,
      width: layout.widths[index]!,
      titleText: chipTitleText(item),
      fullTitle: chipFullTitle(item),
    };
  }

  function markChip(chip: HTMLElement, view: ChipView): void {
    chip.setAttribute('data-diary-id', view.item.id);
    markDiaryRecordPreview(chip, view.item.id, view.fullTitle, view.item.periodText);
  }

  function applyChipGeometry(chip: HTMLElement, view: ChipView): void {
    chip.style.left = `${view.x}px`;
    chip.style.width = `${view.width}px`;
  }

  function buildChip(view: ChipView): HTMLElement {
    // Волна 23 (ошибка 909ebbf3, требование a78dabe1): чип — фокусируемая
    // кнопка словаря `uiButton` (роль ghost, плотность s) с классом
    // компонента `.chron-chip`: вид чипа задаёт сочетание
    // `.diarystrip-chip.chron-chip` (timelapse.css); Enter/Space открывают
    // запись нативно (меню для 2+ целей — как при клике), локального keydown
    // нет.
    const chip = uiButton({ role: 'ghost', size: 's', class: 'chron-chip diarystrip-chip' });
    markChip(chip, view);
    const iconSlot = span('', 'chip-icon');
    iconSlot.append(svgIcon('calendar-month', 12));
    const titleEl = span(view.titleText, 'chip-title diarystrip-title');
    chip.append(iconSlot, titleEl);
    chipViews.set(chip, view);
    chipTitleEls.set(chip, titleEl);
    applyChipGeometry(chip, view);
    chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const current = chipViews.get(chip);
      if (current !== undefined) handleChipActivate(current.item, event, chip);
    });
    return chip;
  }

  /** Обновить чип под новое значение записи/геометрию, сохранив DOM-узел. */
  function updateChip(chipEl: HTMLElement, view: ChipView): void {
    chipViews.set(chipEl, view);
    markChip(chipEl, view);
    const titleEl = chipTitleEls.get(chipEl);
    if (titleEl !== undefined) titleEl.textContent = view.titleText;
    applyChipGeometry(chipEl, view);
  }

  const chipSpec: KeyedRenderSpec<ChipView> = {
    key: (view) => view.item.id,
    build: buildChip,
    update: updateChip,
    equals: (a, b) =>
      a.item === b.item &&
      a.x === b.x &&
      a.width === b.width &&
      a.titleText === b.titleText &&
      a.fullTitle === b.fullTitle,
  };

  function rowChipViews(row: 0 | 1): ChipView[] {
    const views: ChipView[] = [];
    for (const index of layout.rows[row]) {
      if (!renderedSet.has(index)) continue;
      views.push(buildChipView(index));
    }
    return views;
  }

  function buildRow(row: RenderedRow): HTMLElement {
    const rowEl = div('diarystrip-row');
    rowEl.setAttribute('data-diary-row', String(row.index));
    rowEl.style.top = `${row.index * DIARY_STRIP_ROW_STRIDE_PX}px`;
    reconcileKeyed(rowEl, rowChipViews(row.index), chipSpec);
    return rowEl;
  }

  function updateRow(rowEl: HTMLElement, row: RenderedRow): void {
    rowEl.style.top = `${row.index * DIARY_STRIP_ROW_STRIDE_PX}px`;
    reconcileKeyed(rowEl, rowChipViews(row.index), chipSpec);
  }

  const rowSpec: KeyedRenderSpec<RenderedRow> = {
    key: (row) => String(row.index),
    build: buildRow,
    update: updateRow,
    equals: (a, b) =>
      a.index === b.index &&
      a.generation === b.generation &&
      a.revision === b.revision,
  };

  /** Отрисовать окно: ряды, чипы видимой части + запас, сдвиг панорамы. */
  function renderWindow(): void {
    if (destroyed) return;
    if (!visible) {
      renderIndexes = [];
      renderedSet = new Set();
      reconcileKeyed(rowsEl, [], rowSpec);
      rowsEl.style.transform = '';
      return;
    }
    const range = diaryStripRenderRange(layout, pan);
    renderIndexes = renderedDiaryIndexes(layout, range);
    renderedSet = new Set(renderIndexes);
    renderRevision += 1;
    const rendered: RenderedRow[] = [
      { index: 0, generation: layoutGeneration, revision: renderRevision },
      { index: 1, generation: layoutGeneration, revision: renderRevision },
    ];
    reconcileKeyed(rowsEl, rendered, rowSpec);
    rowsEl.style.transform = `translateX(${-pan}px)`;
  }

  // --- Всплывашка и подсветка целей ----------------------------------------

  function closeTip(): void {
    const current = tip;
    if (current === null) return;
    tip = null;
    current.close();
  }

  function openTip(chipId: string): void {
    const item = itemsById.get(chipId);
    if (item === undefined || playing) return;
    closeTip();
    const nameEl = div('diarystrip-tip-name');
    nameEl.textContent = chipFullTitle(item);
    let opened: PopoverHandle | null = null;
    opened = openPopover({
      anchor: { x: Math.round(cursorX), y: Math.round(cursorY) },
      content: { title: item.periodText, body: nameEl },
      extraClass: 'diarystrip-tip',
      dataset: { diaryTip: chipId },
      onClose: () => {
        // Панель закрылась сама (клик вне, прокрутка, blur, Escape) —
        // синхронизируем машину наведения: всё гаснет.
        if (tip === opened) {
          tip = null;
          if (hoverState !== IDLE_DIARY_STRIP_HOVER) applyHover(IDLE_DIARY_STRIP_HOVER);
        }
      },
    });
    tip = opened;
  }

  /** Применить состояние наведения: таймер, всплывашка, подсветка целей. */
  function applyHover(next: DiaryStripHoverState): void {
    const prev = hoverState;
    if (next === prev) return;
    hoverState = next;
    if (next.pending === null) hoverOpen.cancel();
    else if (next.pending !== prev.pending) hoverOpen.schedule(next.pending);
    if (next.active !== prev.active) {
      if (next.active === null) closeTip();
      else openTip(next.active);
      const item = next.active !== null ? itemsById.get(next.active) : undefined;
      options.onHighlightChange?.(item !== undefined ? item.targets.map((target) => target.id) : null);
      options.onChange?.();
    }
  }

  /** Общий планировщик задержки 0,5 с (та же константа, что у Ctrl-предпросмотра). */
  const hoverOpen = createDelayedOpen<string>((chipId) => {
    if (destroyed || playing || ctrlHeld || !visible) return;
    applyHover(diaryStripHoverActivate(hoverState, chipId));
  });

  /** Снять наведение целиком: таймер, всплывашка, подсветка целей. */
  function clearHover(): void {
    hoveredId = null;
    hoverOpen.cancel();
    if (hoverState !== IDLE_DIARY_STRIP_HOVER) {
      applyHover(IDLE_DIARY_STRIP_HOVER);
    } else {
      closeTip();
    }
  }

  function chipIdFromTarget(target: EventTarget | null): string | null {
    const node = target as { closest?: (selector: string) => Element | null } | null;
    const chipEl = node?.closest?.('.diarystrip-chip') ?? null;
    const id = chipEl?.getAttribute('data-diary-id') ?? null;
    return id !== null && id !== '' ? id : null;
  }

  /**
   * Движение указателя приходит из общего канала `watchPointerMove` движка
   * предпросмотра (единственный document-level `mousemove`; собственный
   * локальный слушатель в полосе запрещён сторожем `guard-row-reorder`).
   * Реагируем только на движение над корнем полосы — как прежний root-listener.
   */
  function onRootMouseMove(event: MouseEvent): void {
    if (destroyed) return;
    const target = event.target;
    if (!(target instanceof Node) || !root.contains(target)) return;
    cursorX = event.clientX;
    cursorY = event.clientY;
    if (playing || !visible) return;
    const id = chipIdFromTarget(target);
    const ctrl = event.ctrlKey === true;
    if (id === hoveredId && ctrl === ctrlHeld) return;
    hoveredId = id;
    ctrlHeld = ctrl;
    applyHover(diaryStripHoverSync(hoverState, hoveredId, playing, ctrlHeld));
  }

  function onRootMouseLeave(): void {
    if (destroyed) return;
    if (hoveredId === null && hoverState === IDLE_DIARY_STRIP_HOVER) return;
    hoveredId = null;
    applyHover(diaryStripHoverSync(hoverState, null, playing, ctrlHeld));
  }

  /**
   * Ctrl на чипе скрывает обычное наведение (идёт Ctrl-предпросмотр записи),
   * отпускание возвращает его. Жест — привязки контекста диспетчера
   * (`hoverPreview.show` — keydown, `hoverPreview.hide` — keyup): локальные
   * window-слушатели запрещены сторожем `guard-keymap-single-point`. Возвращаем
   * `false` — тот же жест слушают движок таймлапса и движок предпросмотра.
   */
  const onHoverModifierKey: KeyCommandHandler = (event) => {
    if (destroyed || event.key !== 'Control') return false;
    if (event.type === 'keydown') {
      if (ctrlHeld) return false;
      ctrlHeld = true;
      if (playing || !visible) return false;
      applyHover(diaryStripHoverSync(hoverState, hoveredId, playing, true));
    } else {
      if (!ctrlHeld) return false;
      ctrlHeld = false;
      if (playing || !visible) return false;
      applyHover(diaryStripHoverSync(hoverState, hoveredId, playing, false));
    }
    return false;
  };
  const isHoverModifierEvent = (event: KeyboardEvent): boolean => event.key === 'Control';
  defineKeyContext({
    id: hoverContextId,
    bindings: [
      {
        ...predicateBinding('hoverPreview.show', isHoverModifierEvent, onHoverModifierKey),
        phase: 'capture',
      },
      {
        ...predicateBinding('hoverPreview.hide', isHoverModifierEvent, onHoverModifierKey),
        phase: 'capture',
      },
    ],
  });
  const releaseHoverContext = pushKeyContext(hoverContextId);

  function onWindowBlur(): void {
    if (destroyed) return;
    hoveredId = null;
    ctrlHeld = false;
    applyHover(IDLE_DIARY_STRIP_HOVER);
  }

  // --- Клик и меню ----------------------------------------------------------

  function handleChipActivate(
    item: DiaryStripItem,
    event: MouseEvent,
    anchor: HTMLElement,
  ): void {
    if (destroyed || playing || !visible) return;
    const plan = diaryStripClickPlan(item);
    if (plan.kind === 'none') return;
    if (plan.kind === 'navigate') {
      options.onOpenRecord(item.id, plan.target.id);
      return;
    }
    // Меню якорится к курсору (волна 21); синтетический клик без координат —
    // к области чипа.
    const rect = anchor.getBoundingClientRect();
    const hasCursor = event.clientX !== 0 || event.clientY !== 0;
    const menuX = hasCursor ? event.clientX : rect.left;
    const menuY = hasCursor ? event.clientY : rect.bottom + 2;
    const targets = plan.targets;
    void Promise.all(
      targets.map((target) =>
        options.targetLabel(target.id).catch(() => target.id),
      ),
    ).then((labels) => {
      if (destroyed || playing) return;
      const menuItems = targets.map((target, index) =>
        menuAction(labels[index] ?? target.id, () => {
          if (destroyed || playing) return;
          options.onOpenRecord(item.id, target.id);
        }),
      );
      showMenuAt(menuX, menuY, menuItems);
    });
  }

  // --- Колесо и панорама ----------------------------------------------------

  function onWheel(event: WheelEvent): void {
    if (destroyed || playing || !visible) return;
    if (layout.viewportWidth <= 0) return;
    const maxPan = diaryStripMaxPan(layout);
    // Без переполнения колесо ничего не делает (событие не гасится).
    if (maxPan <= 0) return;
    event.preventDefault();
    const delta = diaryStripWheelDeltaPx(
      event.deltaX,
      event.deltaY,
      event.deltaMode,
      layout.viewportWidth,
    );
    const next = diaryStripWheelPan(pan, maxPan, delta);
    if (next === pan) return;
    pan = next;
    // Панорама сдвигает ленту под курсором — наведение сбрасывается.
    if (hoveredId !== null || hoverState !== IDLE_DIARY_STRIP_HOVER) clearHover();
    renderWindow();
    options.onChange?.();
  }

  // --- Анимация влёта на воспроизведении ------------------------------------

  function cancelEnterAnimation(): void {
    if (enterTimer !== null) {
      clearTimeout(enterTimer);
      enterTimer = null;
    }
    if (root.classList.contains('diarystrip--enter')) {
      root.classList.remove('diarystrip--enter');
      options.onChange?.();
    }
  }

  function startEnterAnimation(): void {
    if (enterTimer !== null) {
      clearTimeout(enterTimer);
      enterTimer = null;
    }
    root.classList.remove('diarystrip--enter');
    // Перезапуск CSS-анимации на новых чипах (reflow между снятием и классом).
    void root.offsetWidth;
    root.classList.add('diarystrip--enter');
    enterTimer = setTimeout(() => {
      enterTimer = null;
      if (destroyed) return;
      root.classList.remove('diarystrip--enter');
      options.onChange?.();
    }, DIARY_STRIP_ENTER_ANIMATION_MS);
    options.onChange?.();
  }

  // --- Синхронизация состояния ----------------------------------------------

  const resizeObserver = new ResizeObserver(() => {
    if (destroyed || !visible) return;
    const width = rowsWidth();
    if (width === lastWidth) return;
    lastWidth = width;
    if (width <= 0) return;
    syncFont();
    relayout();
    renderWindow();
    options.onChange?.();
  });
  resizeObserver.observe(windowEl);

  const unwatchPointerMove = watchPointerMove(onRootMouseMove);
  root.addEventListener('mouseleave', onRootMouseLeave);
  root.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('blur', onWindowBlur);

  function setState(next: DiaryStripState): void {
    if (destroyed) return;
    const now = performance.now();
    const wasVisible = visible;
    const wasPlaying = playing;
    const prevPeriodKey = periodKey;
    const prevItems = items;
    visible = next.visible;
    playing = next.playing;
    periodKey = next.periodKey;
    root.hidden = !visible;
    root.classList.toggle('diarystrip--playing', playing);

    if (playing && !wasPlaying) {
      periodSinceMs = now;
    }
    let animateEnter = false;
    if (next.periodKey !== prevPeriodKey) {
      const heldMs = periodSinceMs === 0 ? Number.POSITIVE_INFINITY : now - periodSinceMs;
      animateEnter = diaryStripEnterAnimation({
        prevPeriodKey,
        nextPeriodKey: next.periodKey,
        playing,
        periodHeldMs: heldMs,
        reducedMotion: prefersReducedMotion(),
      });
      periodSinceMs = now;
      pan = 0;
    }
    if (playing && !wasPlaying) {
      // Старт воспроизведения: панорама к началу, открытое наведение закрыто.
      pan = 0;
      clearHover();
    }

    if (!visible) {
      clearHover();
      cancelEnterAnimation();
      items = next.items;
      itemsById = new Map(items.map((item) => [item.id, item]));
      layout = layoutDiaryStrip([], 0);
      layoutGeneration += 1;
      renderWindow();
      return;
    }

    if (next.items !== prevItems || !wasVisible) {
      items = next.items;
      itemsById = new Map(items.map((item) => [item.id, item]));
      // Смена состава (период/подписи/отбор): наведение на прежние чипы гаснет.
      clearHover();
      syncFont();
      relayout();
    }

    if (!animateEnter && (!playing || next.periodKey !== prevPeriodKey)) {
      cancelEnterAnimation();
    }
    renderWindow();
    // Класс анимации ставится после перерисовки: старый состав уже заменён
    // новым, влёт анимируется только он.
    if (animateEnter) startEnterAnimation();
    // Первое появление при уже известной ширине — запомнить её для ResizeObserver.
    if (!wasVisible && rowsWidth() > 0) lastWidth = rowsWidth();
  }

  function snapshot(): DiaryStripSnapshot {
    return {
      visible,
      count: visible ? items.length : 0,
      overflow: visible ? diaryStripOverflow(layout) : false,
      scroll: visible ? Math.round(pan) : 0,
      dense: visible ? layout.dense : false,
      contentWidth: visible ? Math.round(layout.contentWidth) : 0,
      rendered: visible ? renderIndexes.length : 0,
      hover: hoverState.active ?? '',
      animating: root.classList.contains('diarystrip--enter'),
      playing,
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    hoverOpen.cancel();
    clearHover();
    cancelEnterAnimation();
    resizeObserver.disconnect();
    releaseHoverContext();
    undefineKeyContext(hoverContextId);
    unwatchPointerMove();
    root.removeEventListener('mouseleave', onRootMouseLeave);
    root.removeEventListener('wheel', onWheel);
    window.removeEventListener('blur', onWindowBlur);
    root.remove();
  }

  return { root, setState, snapshot, clearHover, destroy };
}
