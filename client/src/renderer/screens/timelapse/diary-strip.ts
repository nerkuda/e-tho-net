/**
 * Полоса дневниковых записей таймлапса — композитный экранный модуль
 * (0.18.1, волна 19, задача bf964f1d, требование b7227b2b «Полоса
 * дневниковых записей таймлапса»; прецедент — ADR полосы времени таймлапса
 * 2330c65b-ce99-4a45-b6c5-518c240a43d2).
 *
 * **Роль.** Прозрачный ряд в 2 строки над полосой времени: чипы дневниковых
 * записей выбранного периода (состав и порядок считает чистая модель
 * `lib/timelapse/diary-strip-model.ts`). Собирается из существующих фасадов
 * (`svgIcon`, `menuAction`/`showMenuAt`, стили `.chron-chip`) и НЕ является
 * универсальным контролом: после приёмки — включение в коллекцию эталонов
 * (`cf36bf55-aec0-459b-bdb5-125ed5539038`) по её порядку.
 *
 * **Чип.** `svgIcon('calendar-month')` + период (`formatRecordPeriod` в
 * модели) + имя (`recordDisplayTitle` сервера; пустое — `diary.emptyTitle`);
 * нейтральные цвета `.chron-chip` (`--surface`/`--border`), высота 24 px,
 * max-width 220 px, усечение многоточием с подсказкой полного имени; запись
 * не мысль — стиль облачка не наследует.
 *
 * **Компоновка (вариант A).** Ряд в общем потоке `.timelapse-view` между
 * областью холста и хостом полосы времени (прозрачный, без фона и рамок);
 * высота (2 × 24 + 4 = 52 px) зарезервирована всегда при включённой опции,
 * включая период без записей. Высота ряда автоматически учитывается
 * автовписываниями через ResizeObserver движка/камеры — движок и камера не
 * меняются. На узком холсте чипы переносятся в 2 строки, горизонтальной
 * прокрутки нет; смена ширины пересчитывает состав (ResizeObserver).
 *
 * **Прокрутка и виртуализация.** Строки укладываются лениво
 * (`measureText` + жадная раскладка по ширине ряда); рендерятся только
 * видимые строки + буфер (1 строка сверху, 1 снизу) — при сотнях записей
 * DOM остаётся маленьким, смена периода не перестраивает всю полосу. Строки
 * (`rowsEl`) и чипы внутри них обновляются keyed-сверкой `reconcileKeyed`
 * (`lib/ui/keyed-list.ts`, задача 6952c619): неизменные строки и чипы
 * сохраняют DOM-identity при прокрутке; смена раскладки/состава пересобирает
 * только чипы затронутых рядов. Колесо над полосой прокручивает состав по
 * рядам при переполнении; без переполнения — ничего (ряд вне холста — зум
 * колесом сюда не доходит). Прокрутка сбрасывается к началу при смене периода
 * показа и при старте воспроизведения.
 *
 * **Воспроизведение.** На воспроизведении полоса только показывается:
 * корень получает `.diarystrip--playing` (`pointer-events: none`), обработчики
 * клика и колеса не действуют; экран обновляет состав не чаще раза в 100 мс
 * (константа экрана `DIARY_PLAYBACK_THROTTLE_MS`).
 *
 * **Клик.** Чип с одной целью (включая единственную HOME) — переход сразу;
 * с двумя и более целями-мыслями (HOME исключён) — меню `showMenuAt` из
 * участвующих целей; Esc или клик вне меню отменяют переход (поведение меню
 * по умолчанию). Переход — доменное действие экрана `onOpenRecord`
 * (`focusThought` + `openRecordInEditor` с раскрытием скрытого редактора).
 *
 * Стили `.diarystrip-*` — только в `styles/screens/timelapse.css` под
 * сторожем `guard-timelapse-time-strip.test.ts`.
 */

import { div, el, span } from '../../lib/dom.js';
import { t } from '../../lib/i18n.js';
import { menuAction, showMenuAt } from '../../lib/menu.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { reconcileKeyed, type KeyedRenderSpec } from '../../lib/ui/keyed-list.js';
import {
  diaryStripClickPlan,
  type DiaryStripItem,
} from '../../lib/timelapse/diary-strip-model.js';

/** Число видимых строк полосы (решение заказчика — 2 строки). */
export const DIARY_STRIP_ROWS = 2;

/** Высота чипа, px (как `.chron-chip`). */
export const DIARY_STRIP_ROW_HEIGHT_PX = 24;

/** Зазор между рядами и между чипами, px. */
export const DIARY_STRIP_ROW_GAP_PX = 4;

/** Шаг ряда по вертикали, px: высота чипа + зазор. */
const DIARY_STRIP_ROW_STRIDE_PX = DIARY_STRIP_ROW_HEIGHT_PX + DIARY_STRIP_ROW_GAP_PX;

/** Буфер виртуализации: строки сверху и снизу от видимых. */
const DIARY_STRIP_BUFFER_ROWS_BEFORE = 1;
const DIARY_STRIP_BUFFER_ROWS_AFTER = 1;

/** Предел ширины чипа, px (max-width ~220 px по требованию). */
export const DIARY_STRIP_CHIP_MAX_WIDTH_PX = 220;

/**
 * Неизменная «обвязка» ширины чипа, px: рамка 2 + отступы 14 + слот иконки
 * 16 + два зазора flex по 4 (`.chron-chip .chip-icon` — 16 px, `gap: 4px`).
 */
const DIARY_STRIP_CHIP_CHROME_PX = 40;

/** Запас раскладки, px: курсорная мера текста чуть уже DOM — строка не переполняется. */
const DIARY_STRIP_FIT_SLACK_PX = 2;

/** Состояние, которое экран передаёт в полосу. */
export interface DiaryStripState {
  /** Полоса видима (опция «Показывать дневниковые записи» включена, история готова). */
  visible: boolean;
  /** Чипы полосы (состав и порядок — модель). */
  items: readonly DiaryStripItem[];
  /** Идёт воспроизведение: только показ, без обработчиков. */
  playing: boolean;
  /** Ключ периода показа: смена сбрасывает прокрутку к началу. */
  periodKey: string | null;
}

/** Наблюдаемое состояние полосы для атрибутов экрана (`data-timelapse-diary-*`). */
export interface DiaryStripSnapshot {
  visible: boolean;
  /** Число чипов (0, пока полоса скрыта или записей нет). */
  count: number;
  /** Состав не помещается в 2 строки — колесо прокручивает. */
  overflow: boolean;
  /** Позиция прокрутки — индекс первого видимого ряда (0 — начало). */
  scroll: number;
  playing: boolean;
}

/** Действия экрана, которые вызывает модуль. */
export interface DiaryStripOptions {
  /** Переход к цели записи (камера + редактор) — доменное действие экрана. */
  onOpenRecord: (recordId: string, thoughtId: string) => void;
  /** Имя мысли-цели для пункта меню (экран резолвит имена через сервер). */
  targetLabel: (thoughtId: string) => Promise<string>;
  /**
   * Состояние прокрутки/переполнения изменилось без операции экрана (колесо,
   * пересчёт раскладки при смене ширины): экран обновляет атрибуты стенда.
   */
  onChange?: () => void;
}

/** Рукоятка полосы дневниковых записей. */
export interface DiaryStripHandle {
  root: HTMLElement;
  setState(state: DiaryStripState): void;
  snapshot(): DiaryStripSnapshot;
  destroy(): void;
}

interface RowRange {
  start: number;
  end: number;
}

/** Отрендеренный ряд полосы — элемент keyed-сверки `rowsEl`. */
interface RenderedRow {
  /** Номер ряда в раскладке (стабильный ключ строки в окне). */
  index: number;
  start: number;
  end: number;
  /** Поколение состава/раскладки: смена пересобирает чипы ряда. */
  generation: number;
}

/** Узлы чипа, которым обновляются подпись и период без пересоздания DOM. */
interface ChipParts {
  periodEl: HTMLElement;
  titleEl: HTMLElement;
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
  /** Измеренные ряды: `rows[i]` — диапазон индексов чипов `[start, end)`. */
  let rows: RowRange[] = [];
  /** Первый ещё не разложенный по рядам индекс записи. */
  let measuredUntil = 0;
  let scrollRow = 0;
  let lastWidth = 0;
  /** Поколение состава/раскладки: растёт при смене items или ширины. */
  let layoutGeneration = 0;
  /** Текущий элемент чипа и его узлы подписи/периода (keyed-обновление). */
  const chipItems = new WeakMap<HTMLElement, DiaryStripItem>();
  const chipParts = new WeakMap<HTMLElement, ChipParts>();

  // Кэш ширины текста (курсорная мера): имена и периоды повторяются между
  // периодами, пересчёт строк после прокрутки/смены ширины дёшев.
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

  function chipWidth(item: DiaryStripItem): number {
    const natural =
      DIARY_STRIP_CHIP_CHROME_PX + textWidth(item.periodText) + textWidth(chipTitleText(item));
    return Math.min(DIARY_STRIP_CHIP_MAX_WIDTH_PX, Math.ceil(natural));
  }

  function rowsWidth(): number {
    return windowEl.clientWidth;
  }

  /**
   * Разложить следующий ряд: жадно набрать чипы, пока суммарная ширина с
   * зазорами не превысит ширину полосы (первый чип в ряду — всегда).
   * `false` — записей больше нет или ширина ещё не известна.
   */
  function packNextRow(): boolean {
    if (measuredUntil >= items.length) return false;
    const width = rowsWidth();
    if (width <= 0) return false;
    const limit = Math.max(1, width - DIARY_STRIP_FIT_SLACK_PX);
    const start = measuredUntil;
    let used = 0;
    let count = 0;
    while (measuredUntil < items.length) {
      const itemWidth = chipWidth(items[measuredUntil]!);
      const gap = count === 0 ? 0 : DIARY_STRIP_ROW_GAP_PX;
      if (count > 0 && used + gap + itemWidth > limit) break;
      used += gap + itemWidth;
      measuredUntil += 1;
      count += 1;
    }
    rows.push({ start, end: measuredUntil });
    return true;
  }

  function ensureRows(upToRow: number): void {
    while (rows.length <= upToRow && packNextRow()) {
      // packNextRow добавил ряд или остановился
    }
  }

  function totalRowsKnown(): boolean {
    return measuredUntil >= items.length;
  }

  function isOverflow(): boolean {
    return rows.length > DIARY_STRIP_ROWS;
  }

  /** Прижать прокрутку к найденному концу (пока конец не измерен — только ≥ 0). */
  function clampScroll(): void {
    if (scrollRow < 0) scrollRow = 0;
    if (!totalRowsKnown()) return;
    const max = Math.max(0, rows.length - DIARY_STRIP_ROWS);
    if (scrollRow > max) scrollRow = max;
  }

  function buildChip(item: DiaryStripItem): HTMLElement {
    const chip = el('span', 'chron-chip diarystrip-chip');
    chip.setAttribute('data-diary-id', item.id);
    const titleText = chipTitleText(item);
    const iconSlot = span('', 'chip-icon');
    iconSlot.append(svgIcon('calendar-month', 12));
    const periodEl = span(item.periodText, 'diarystrip-period');
    const titleEl = span(titleText, 'chip-title diarystrip-title');
    chip.title = titleText;
    chip.append(iconSlot, periodEl, titleEl);
    chipItems.set(chip, item);
    chipParts.set(chip, { periodEl, titleEl });
    chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const current = chipItems.get(chip);
      if (current !== undefined) handleChipActivate(current, chip);
    });
    return chip;
  }

  /** Обновить чип под новое значение записи, сохранив DOM-узел чипа. */
  function updateChip(chipEl: HTMLElement, item: DiaryStripItem): void {
    const titleText = chipTitleText(item);
    chipItems.set(chipEl, item);
    chipEl.setAttribute('data-diary-id', item.id);
    chipEl.title = titleText;
    const parts = chipParts.get(chipEl);
    if (parts !== undefined) {
      parts.periodEl.textContent = item.periodText;
      parts.titleEl.textContent = titleText;
    }
  }

  /** Дешёвое равенство записи чипа для keyed-сверки (без deepEqual). */
  function sameChipItem(a: DiaryStripItem, b: DiaryStripItem): boolean {
    if (a === b) return true;
    if (
      a.id !== b.id ||
      a.displayTitle !== b.displayTitle ||
      a.periodText !== b.periodText ||
      a.validFromMs !== b.validFromMs ||
      a.validToMs !== b.validToMs ||
      a.useTime !== b.useTime ||
      a.targets.length !== b.targets.length
    ) {
      return false;
    }
    for (let i = 0; i < a.targets.length; i += 1) {
      const left = a.targets[i];
      const right = b.targets[i];
      if (
        left === undefined ||
        right === undefined ||
        left.id !== right.id ||
        left.isHome !== right.isHome
      ) {
        return false;
      }
    }
    return true;
  }

  const chipSpec: KeyedRenderSpec<DiaryStripItem> = {
    key: (item) => item.id,
    build: buildChip,
    update: updateChip,
    equals: sameChipItem,
  };

  /** Записи ряда по его диапазону индексов. */
  function rowItems(row: RenderedRow): DiaryStripItem[] {
    const result: DiaryStripItem[] = [];
    for (let i = row.start; i < row.end; i += 1) {
      const item = items[i];
      if (item !== undefined) result.push(item);
    }
    return result;
  }

  /** Синхронизировать чипы ряда с текущим составом (keyed по id записи). */
  function syncRowChips(rowEl: HTMLElement, row: RenderedRow): void {
    reconcileKeyed(rowEl, rowItems(row), chipSpec);
  }

  function buildRow(row: RenderedRow): HTMLElement {
    const rowEl = div('diarystrip-row');
    syncRowChips(rowEl, row);
    return rowEl;
  }

  function updateRow(rowEl: HTMLElement, row: RenderedRow): void {
    syncRowChips(rowEl, row);
  }

  const rowSpec: KeyedRenderSpec<RenderedRow> = {
    key: (row) => String(row.index),
    build: buildRow,
    update: updateRow,
    equals: (a, b) =>
      a.generation === b.generation && a.start === b.start && a.end === b.end,
  };

  function handleChipActivate(item: DiaryStripItem, anchor: HTMLElement): void {
    if (destroyed || playing || !visible) return;
    const plan = diaryStripClickPlan(item);
    if (plan.kind === 'none') return;
    if (plan.kind === 'navigate') {
      options.onOpenRecord(item.id, plan.target.id);
      return;
    }
    const rect = anchor.getBoundingClientRect();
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
      showMenuAt(rect.left, rect.bottom + 2, menuItems);
    });
  }

  function renderWindow(): void {
    if (destroyed) return;
    if (!visible) {
      reconcileKeyed(rowsEl, [], rowSpec);
      rowsEl.style.transform = '';
      return;
    }
    syncFont();
    if (rowsWidth() <= 0) return;
    // Третий ряд — признак переполнения; затем видимые + буфер снизу.
    ensureRows(DIARY_STRIP_ROWS);
    ensureRows(scrollRow + DIARY_STRIP_ROWS - 1 + DIARY_STRIP_BUFFER_ROWS_AFTER);
    clampScroll();
    if (rows.length === 0) {
      reconcileKeyed(rowsEl, [], rowSpec);
      rowsEl.style.transform = '';
      return;
    }
    const firstRender = Math.max(0, scrollRow - DIARY_STRIP_BUFFER_ROWS_BEFORE);
    const lastRender = Math.min(
      rows.length - 1,
      scrollRow + DIARY_STRIP_ROWS - 1 + DIARY_STRIP_BUFFER_ROWS_AFTER,
    );
    const rendered: RenderedRow[] = [];
    for (let r = firstRender; r <= lastRender; r += 1) {
      const range = rows[r]!;
      rendered.push({
        index: r,
        start: range.start,
        end: range.end,
        generation: layoutGeneration,
      });
    }
    reconcileKeyed(rowsEl, rendered, rowSpec);
    rowsEl.style.transform = `translateY(-${(scrollRow - firstRender) * DIARY_STRIP_ROW_STRIDE_PX}px)`;
  }

  function scrollByRows(deltaRows: number): void {
    if (deltaRows === 0 || !visible) return;
    ensureRows(DIARY_STRIP_ROWS);
    if (!isOverflow()) return;
    const target = scrollRow + deltaRows;
    if (target < 0) {
      if (scrollRow === 0) return;
      scrollRow = 0;
      renderWindow();
      options.onChange?.();
      return;
    }
    ensureRows(target + DIARY_STRIP_ROWS - 1);
    const max = totalRowsKnown() ? Math.max(0, rows.length - DIARY_STRIP_ROWS) : Infinity;
    const clamped = Math.min(target, max);
    if (clamped === scrollRow) return;
    scrollRow = clamped;
    renderWindow();
    options.onChange?.();
  }

  function onWheel(event: WheelEvent): void {
    if (destroyed || playing || !visible) return;
    ensureRows(DIARY_STRIP_ROWS);
    // Без переполнения колесо ничего не делает (и событие не гасится).
    if (!isOverflow()) return;
    event.preventDefault();
    const delta = event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0;
    scrollByRows(delta);
  }
  root.addEventListener('wheel', onWheel, { passive: false });

  function relayout(): void {
    rows = [];
    measuredUntil = 0;
    layoutGeneration += 1;
    renderWindow();
  }

  const resizeObserver = new ResizeObserver(() => {
    if (destroyed || !visible) return;
    const width = rowsWidth();
    if (width === lastWidth) return;
    lastWidth = width;
    if (width <= 0) return;
    // Смена ширины (окно, док редактора, панель отбора) — состав
    // пересчитывается; прокрутка остаётся тем же номером ряда (прижата к концу).
    relayout();
    options.onChange?.();
  });
  resizeObserver.observe(windowEl);

  function setState(next: DiaryStripState): void {
    if (destroyed) return;
    const wasVisible = visible;
    const wasPlaying = playing;
    const prevPeriodKey = periodKey;
    visible = next.visible;
    playing = next.playing;
    periodKey = next.periodKey;
    root.hidden = !visible;
    root.classList.toggle('diarystrip--playing', playing);
    // Сброс прокрутки к началу: смена периода показа и старт воспроизведения.
    if (next.periodKey !== prevPeriodKey) scrollRow = 0;
    if (next.playing && !wasPlaying) scrollRow = 0;
    if (!visible) {
      items = next.items;
      rows = [];
      measuredUntil = 0;
      layoutGeneration += 1;
      reconcileKeyed(rowsEl, [], rowSpec);
      return;
    }
    if (next.items !== items || !wasVisible) {
      items = next.items;
      rows = [];
      measuredUntil = 0;
      layoutGeneration += 1;
      clampScroll();
    }
    syncFont();
    renderWindow();
  }

  function snapshot(): DiaryStripSnapshot {
    ensureRows(DIARY_STRIP_ROWS);
    return {
      visible,
      count: visible ? items.length : 0,
      overflow: visible && isOverflow(),
      scroll: visible ? scrollRow : 0,
      playing,
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    resizeObserver.disconnect();
    root.removeEventListener('wheel', onWheel);
    root.remove();
  }

  return { root, setState, snapshot, destroy };
}
