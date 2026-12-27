/**
 * Чистая раскладка полосы дневниковых записей таймлапса (0.18.1, волна 21,
 * ошибка d6c99732, требование b7227b2b — ревизия 27.12.2026).
 *
 * Модуль без DOM и сети: по естественным ширинам чипов и ширине окна полосы
 * считает ширины, два ряда, координаты, переполнение, панораму и окно
 * рендера-порции.
 *
 * Правила (требование, «Компоновка» и «Колесо»):
 *
 *  * рядов всегда ровно 2, укладка row-major: ряд 1 — первые ⌈n/2⌉ записей,
 *    ряд 2 — остальные (порядок записей задаёт модель `diary-strip-model.ts`);
 *  * естественная ширина чипа = 36 px обвязки + textWidth(имя) — обвязку
 *    прибавляет вызывающий (`DIARY_CHIP_CHROME_PX`), модуль получает готовые
 *    естественные ширины;
 *  * просторный кап — min(550, W), W — ширина окна полосы;
 *  * если суммарная ширина рядов (ширина ряда = сумма ширин чипов + зазоры;
 *    сумма двух рядов) в просторном капе > W — плотный режим: кап 220 для
 *    длинных имён (короткие — естественные), пересчёт с нуля; без гистерезиса;
 *  * переполнение — когда ширина содержимого (максимум ширин рядов) > W:
 *    тогда доступна горизонтальная панорама (0..contentWidth − W), кусочки
 *    чипов у краёв — естественное следствие окна `overflow: hidden`;
 *  * рендер с запасом ~1 экран в обе стороны: окно рендера
 *    [pan − W, pan + 2W], прижатое к [0, contentWidth]; в DOM попадают чипы,
 *    чей отрезок [x, x + width) пересекает окно рендера (кусочки у краёв
 *    входят). Все записи периода уже в памяти — порции только рендерятся;
 *  * колесо: горизонтальная дельта (если |deltaX| > |deltaY|), иначе
 *    вертикальная; дельта накапливается в пикселях панорамы и прижимается к
 *    [0, maxPan]; без переполнения pan = 0 (колесо ничего не делает).
 *
 * Модуль проверяется юнит-таблицей `tests/lib-timelapse-diary-strip-layout.test.ts`.
 */

/** Число рядов полосы (решение заказчика — 2 ряда). */
export const DIARY_STRIP_ROWS = 2;

/**
 * Неизменная «обвязка» ширины чипа, px (ревизия 27.12.2026: 36 px): рамка 2 +
 * отступы 14 + слот иконки 16 + один зазор flex 4 (иконка + имя).
 */
export const DIARY_CHIP_CHROME_PX = 36;

/** Просторный кап ширины чипа, px: min(550, W) — длинное имя ограничено им. */
export const DIARY_CHIP_ROOMY_MAX_WIDTH_PX = 550;

/** Плотный режим (записей много): кап 220 px для длинных имён, короткие — естественные. */
export const DIARY_CHIP_DENSE_MAX_WIDTH_PX = 220;

/** Зазор между чипами внутри ряда (и между рядами), px. */
export const DIARY_CHIP_GAP_PX = 4;

/** Множитель строки прокрутки колеса (deltaMode = 1) в пиксели. */
export const DIARY_WHEEL_LINE_PX = 16;

/** Результат раскладки полосы на период. */
export interface DiaryStripLayout {
  /** Ширины чипов (px, целые) по индексам записей. */
  readonly widths: readonly number[];
  /** Индексы записей в рядах: [ряд 1, ряд 2], row-major. */
  readonly rows: readonly [readonly number[], readonly number[]];
  /** X-координаты чипов внутри своих рядов (px), параллельно `widths`. */
  readonly xs: readonly number[];
  /** Ширина каждого ряда (px): сумма ширин чипов + зазоры. */
  readonly rowWidths: readonly [number, number];
  /** Ширина содержимого — максимум ширин рядов, px. */
  readonly contentWidth: number;
  /** Включён плотный режим (кап 220 для длинных имён). */
  readonly dense: boolean;
  /** Ширина окна полосы, px (0 — ширина ещё не известна/нулевая). */
  readonly viewportWidth: number;
  /** Кап просторного режима min(550, W) (при W ≤ 0 — 550). */
  readonly roomyCapPx: number;
}

/** Окно рендера в координатах ленты (px от начала содержимого). */
export interface DiaryStripRenderRange {
  readonly start: number;
  readonly end: number;
}

/** Разбить n записей на 2 ряда row-major: первые ⌈n/2⌉, затем остальные. */
function splitRowMajor(count: number): [number[], number[]] {
  const firstCount = Math.ceil(count / 2);
  const first: number[] = [];
  const second: number[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i < firstCount) first.push(i);
    else second.push(i);
  }
  return [first, second];
}

/** Ширина ряда: сумма ширин чипов + зазор между соседними. */
function rowWidthOf(row: readonly number[], widths: readonly number[]): number {
  let total = 0;
  for (let pos = 0; pos < row.length; pos += 1) {
    if (pos > 0) total += DIARY_CHIP_GAP_PX;
    total += widths[row[pos]!]!;
  }
  return total;
}

/** Координаты чипов ряда от его начала. */
function rowXsOf(row: readonly number[], widths: readonly number[]): number[] {
  const xs: number[] = [];
  let x = 0;
  for (let pos = 0; pos < row.length; pos += 1) {
    if (pos > 0) x += DIARY_CHIP_GAP_PX;
    xs.push(x);
    x += widths[row[pos]!]!;
  }
  return xs;
}

/**
 * Разложить чипы полосы: динамическая ширина, два ряда row-major, плотный
 * режим и ширины рядов. Чистая функция.
 */
export function layoutDiaryStrip(
  naturalWidths: readonly number[],
  viewportWidth: number,
): DiaryStripLayout {
  const count = naturalWidths.length;
  const viewport =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.floor(viewportWidth) : 0;
  // Естественная ширина — целая, не меньше 1 px (нечисловая — обвязка).
  const natural = naturalWidths.map((value) => {
    if (!Number.isFinite(value)) return DIARY_CHIP_CHROME_PX;
    return Math.max(1, Math.ceil(value));
  });
  const roomyCapPx =
    viewport > 0 ? Math.min(DIARY_CHIP_ROOMY_MAX_WIDTH_PX, viewport) : DIARY_CHIP_ROOMY_MAX_WIDTH_PX;
  const rows = splitRowMajor(count);
  // Просторный режим: кап min(550, W).
  const roomyWidths = natural.map((value) => Math.min(value, roomyCapPx));
  const roomyTotal =
    rowWidthOf(rows[0], roomyWidths) + rowWidthOf(rows[1], roomyWidths);
  // Плотный режим — если суммарная ширина рядов в просторном капе > W:
  // пересчёт с нуля с капом 220 для длинных имён.
  const dense = viewport > 0 && roomyTotal > viewport;
  const widths = dense
    ? natural.map((value) => Math.min(value, DIARY_CHIP_DENSE_MAX_WIDTH_PX))
    : roomyWidths;
  const xs: number[] = new Array<number>(count);
  const rowWidths: [number, number] = [0, 0];
  for (let r = 0 as 0 | 1; r < DIARY_STRIP_ROWS; r += 1) {
    const row = rows[r]!;
    const rowXs = rowXsOf(row, widths);
    for (let pos = 0; pos < row.length; pos += 1) {
      xs[row[pos]!] = rowXs[pos]!;
    }
    rowWidths[r] = rowWidthOf(row, widths);
  }
  const contentWidth = Math.max(rowWidths[0], rowWidths[1]);
  return {
    widths,
    rows,
    xs,
    rowWidths,
    contentWidth,
    dense,
    viewportWidth: viewport,
    roomyCapPx,
  };
}

/** Есть ли переполнение: содержимое шире окна полосы (доступна панорама). */
export function diaryStripOverflow(layout: DiaryStripLayout): boolean {
  return layout.viewportWidth > 0 && layout.contentWidth > layout.viewportWidth;
}

/** Предел панорамы, px: contentWidth − W (не меньше 0). */
export function diaryStripMaxPan(layout: DiaryStripLayout): number {
  if (!(layout.viewportWidth > 0)) return 0;
  return Math.max(0, layout.contentWidth - layout.viewportWidth);
}

/** Прижать панораму к [0, maxPan] (нечисловая — к началу). */
export function clampDiaryStripPan(pan: number, maxPan: number): number {
  if (!Number.isFinite(pan) || pan <= 0) return 0;
  const max = Number.isFinite(maxPan) && maxPan > 0 ? maxPan : 0;
  return Math.min(pan, max);
}

/** Дельта колеса в пикселях панорамы (горизонтальная ось, если она ведущая). */
export function diaryStripWheelDeltaPx(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  viewportWidth: number,
): number {
  const horizontal = Math.abs(deltaX) > Math.abs(deltaY);
  const raw = horizontal ? deltaX : deltaY;
  if (!Number.isFinite(raw) || raw === 0) return 0;
  const mode = Number.isFinite(deltaMode) ? deltaMode : 0;
  const unit =
    mode === 1
      ? DIARY_WHEEL_LINE_PX
      : mode === 2
        ? Math.max(1, Math.floor(Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1))
        : 1;
  return raw * unit;
}

/** Новое значение панорамы после дельты колеса (прижато к пределу). */
export function diaryStripWheelPan(pan: number, maxPan: number, deltaPx: number): number {
  const base = Number.isFinite(pan) ? pan : 0;
  const delta = Number.isFinite(deltaPx) ? deltaPx : 0;
  return clampDiaryStripPan(base + delta, maxPan);
}

/**
 * Окно рендера: видимая часть [pan, pan + W] плюс запас `bufferScreens`
 * экранов в обе стороны, прижатое к [0, contentWidth]. Чистая функция.
 */
export function diaryStripRenderRange(
  layout: DiaryStripLayout,
  pan: number,
  bufferScreens = 1,
): DiaryStripRenderRange {
  const width = layout.viewportWidth;
  if (!(width > 0) || !(layout.contentWidth > 0)) return { start: 0, end: 0 };
  const clampedPan = clampDiaryStripPan(pan, diaryStripMaxPan(layout));
  const buffer = Number.isFinite(bufferScreens) && bufferScreens > 0 ? bufferScreens : 0;
  const start = Math.max(0, Math.floor(clampedPan - width * buffer));
  const end = Math.min(layout.contentWidth, Math.ceil(clampedPan + width * (1 + buffer)));
  return { start, end };
}

/**
 * Индексы чипов, попадающих в окно рендера (отрезок чипа пересекает окно;
 * кусочки у краёв входят). Чистая функция.
 */
export function renderedDiaryIndexes(
  layout: DiaryStripLayout,
  range: DiaryStripRenderRange,
): number[] {
  if (!(range.end > range.start)) return [];
  const result: number[] = [];
  for (let i = 0; i < layout.widths.length; i += 1) {
    const x = layout.xs[i]!;
    const right = x + layout.widths[i]!;
    if (right > range.start && x < range.end) result.push(i);
  }
  return result;
}
