/**
 * Экспорт таймлапса (задача de752e56, требования a67559cb, 81e1bff8,
 * 7579ae3e, 0f425dca, 65e4d452, 310a577c, 1f905f29; ADR
 * 648922f3-c73c-47ce-b526-983e77b33772) — чистая часть: формат и качество
 * ролика, размеры кадра и место логотипа, тайминг 30 кадров/с, разбор
 * data-URL и тени, обрезка названий облачков, имя файла.
 *
 * Модуль не обращается к DOM, движку и electron (сторож
 * `guard-timelapse-export.test.ts`): композитор и записывающий слой —
 * `export-canvas.ts` и `export-recorder.ts`.
 */

import type { TimelapseQuality } from './time-strip.js';

/** Частота записи ролика — 30 кадров в секунду (требование 0f425dca). */
export const RECORDING_FPS = 30;

/** Шаг кадра записи, мс. */
export const RECORDING_FRAME_INTERVAL_MS = 1000 / RECORDING_FPS;

/** Сколько кадров максимум догоняем за один тик (отставание отбрасываем). */
export const RECORDING_MAX_CATCHUP_FRAMES = 3;

/** Высота кадра ролика по качеству из настроек (требование 65e4d452). */
export const VIDEO_QUALITY_HEIGHTS: Readonly<Record<TimelapseQuality, number>> = {
  '720p': 720,
  '1080p': 1080,
  '4k': 2160,
};

/** Битрейт видео по качеству (бит/с) — ориентир для MediaRecorder. */
export const VIDEO_BITRATES: Readonly<Record<TimelapseQuality, number>> = {
  '720p': 4_000_000,
  '1080p': 8_000_000,
  '4k': 20_000_000,
};

/** Аспект кадра по умолчанию, если размеры холста ещё не измерены. */
export const DEFAULT_ASPECT_RATIO = 16 / 9;

/** Контейнер и расширение файла ролика. */
export type VideoExtension = 'mp4' | 'webm';

/** Кандидат формата записи: MIME-тип для `MediaRecorder` и расширение файла. */
export interface RecordingFormatCandidate {
  mimeType: string;
  extension: VideoExtension;
}

/**
 * Порядок выбора формата записи (решение заказчика 28.12.2026, ошибка
 * e6f58d8f, ревизия ADR 648922f3, ОВ9): сначала WebM (VP9 → VP8 → без
 * кодека), затем MP4 (H.264: avc1.42E01E → avc1 → без кодека) как запасной
 * путь сборки без WebM. Причина ревизии: MediaRecorder Chromium пишет MP4
 * фрагментированным контейнером (moof/mdat, структурно валидный), который
 * штатный плеер Windows «Фильмы и ТВ» не воспроизводит (0xC00D3644;
 * заказчик подтвердил воспроизведение того же файла в VLC).
 */
export const RECORDING_FORMAT_CANDIDATES: readonly RecordingFormatCandidate[] = [
  { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
  { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
  { mimeType: 'video/mp4;codecs=avc1', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
];

/**
 * Первый поддерживаемый сборкой формат записи по фактической проверке
 * (`MediaRecorder.isTypeSupported`). Ничего не поддерживается — `null`.
 */
export function chooseRecordingFormat(
  isSupported: (mimeType: string) => boolean,
): RecordingFormatCandidate | null {
  for (const candidate of RECORDING_FORMAT_CANDIDATES) {
    try {
      if (isSupported(candidate.mimeType)) return candidate;
    } catch {
      // Сбой проверки конкретного типа — пробуем следующий кандидат.
    }
  }
  return null;
}

/**
 * Расширение файла по фактическому MIME-типу записи (`recorder.mimeType`
 * может отличаться от запрошенного: Chrome нормализует кодек): mp4 — если в
 * типе есть `mp4`, иначе webm.
 */
export function videoFileExtensionForMimeType(mimeType: string): VideoExtension {
  return mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
}

/** Чётное положительное число не меньше 2 (ширина/высота кадра). */
export function evenFrameDimension(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 2;
  return Math.max(2, Math.round(value / 2) * 2);
}

/**
 * Размер кадра ролика: высота — по качеству из настроек (720/1080/2160),
 * ширина — по пропорции холста таймлапса, обе стороны чётные (требование
 * к кодекам H.264). Неизмеренный холст — пропорция 16:9.
 */
export function videoFrameSize(
  cssWidth: number,
  cssHeight: number,
  quality: TimelapseQuality,
): { width: number; height: number } {
  const height = evenFrameDimension(VIDEO_QUALITY_HEIGHTS[quality]);
  const aspect = cssWidth > 0 && cssHeight > 0 ? cssWidth / cssHeight : DEFAULT_ASPECT_RATIO;
  return { width: evenFrameDimension(height * aspect), height };
}

/** Результат тика набора кадров записи. */
export interface FrameTickResult {
  /** Сколько кадров нарисовать в этот тик. */
  frames: number;
  /** Остаток аккумулятора, мс. */
  accumulatorMs: number;
}

/**
 * Аккумулятор кадров записи: из дельты времени rAF (мс) получает число
 * кадров 30 fps и остаток. Отрицательная/нечисловая дельта игнорируется;
 * отставание больше `maxFrames` кадров отбрасывается (аккумулятор
 * обнуляется), чтобы запись не догоняла рывком.
 */
export function recordFrameTick(
  accumulatorMs: number,
  dtMs: number,
  fps: number = RECORDING_FPS,
  maxFrames: number = RECORDING_MAX_CATCHUP_FRAMES,
): FrameTickResult {
  const interval = 1000 / fps;
  const base = Number.isFinite(accumulatorMs) && accumulatorMs > 0 ? accumulatorMs : 0;
  const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
  const acc = base + dt;
  const frames = Math.floor(acc / interval);
  if (frames <= 0) return { frames: 0, accumulatorMs: acc };
  if (frames > maxFrames) return { frames: maxFrames, accumulatorMs: 0 };
  return { frames, accumulatorMs: acc - frames * interval };
}

/** Пропорция логотипа ETN (`client/src/renderer/public/logo.svg`, viewBox 1015×536). */
export const LOGO_ASPECT_RATIO = 1015 / 536;

/** Высота логотипа — доля высоты кадра. */
export const LOGO_HEIGHT_RATIO = 0.07;

/** Минимальная высота логотипа, px. */
export const LOGO_MIN_HEIGHT = 24;

/** Отступ логотипа от краёв — доля меньшей стороны кадра. */
export const LOGO_MARGIN_RATIO = 0.025;

/** Минимальный отступ логотипа от краёв, px. */
export const LOGO_MIN_MARGIN = 8;

/** Прямоугольник логотипа в кадре. */
export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Место логотипа ETN в левом нижнем углу кадра (требования a67559cb,
 * 0f425dca, 1f905f29): высота 7 % высоты кадра (не меньше 24 px), ширина по
 * пропорции SVG, отступ 2,5 % меньшей стороны (не меньше 8 px); для
 * крошечных кадров логотип прижимается к левому нижнему углу без отступа.
 */
export function logoOverlayRect(frameWidth: number, frameHeight: number): OverlayRect {
  const w = Math.max(1, Math.round(Number.isFinite(frameWidth) ? frameWidth : 1));
  const h = Math.max(1, Math.round(Number.isFinite(frameHeight) ? frameHeight : 1));
  const margin = Math.max(LOGO_MIN_MARGIN, Math.round(Math.min(w, h) * LOGO_MARGIN_RATIO));
  const available = h - margin * 2;
  if (available < 1) {
    const height = Math.max(1, Math.round(h / 2));
    const width = Math.max(1, Math.round(height * LOGO_ASPECT_RATIO));
    return { x: 0, y: Math.max(0, h - height), width, height };
  }
  let height = Math.max(LOGO_MIN_HEIGHT, Math.round(h * LOGO_HEIGHT_RATIO));
  if (height > available) height = available;
  const width = Math.max(1, Math.round(height * LOGO_ASPECT_RATIO));
  return { x: margin, y: h - margin - height, width, height };
}

/** Шаг точечной сетки фона холста (как `.canvas` в `styles/canvas.css`), px CSS. */
export const CANVAS_GRID_SPACING_PX = 24;

/** Радиус точки сетки фона холста, px CSS. */
export const CANVAS_GRID_RADIUS_PX = 1.4;

/** Полуоси эллипса-облачка мысли для canvas-композитора. */
export interface CloudEllipseRadii {
  rx: number;
  ry: number;
}

/**
 * Полуоси эллипса по габаритам облачка мысли (ревизия 24.12.2026, ошибка
 * 24bd993c): движок задаёт width/height через `ellipseSize` (`layout.ts`,
 * высота ≈ 0.62 ширины), а фигура на кадре ролика — эллипс, не капсула.
 */
export function cloudEllipseRadii(width: number, height: number): CloudEllipseRadii {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  return { rx: w / 2, ry: h / 2 };
}

/** Верхний левый угол подписи-имени над эллипсом мысли в координатах кадра. */
export interface CloudTitleOrigin {
  x: number;
  y: number;
}

/**
 * Верхний левый угол имени мысли над эллипсом: подпись центрируется по
 * эллипсу и смещается вверх на `title.x`/`title.y` из снимка DOM-слоя
 * (`bottom: calc(100% + 2px)` даёт отрицательный `y` над эллипсом).
 */
export function cloudTitleOrigin(
  cloud: { cx: number; cy: number; width: number; height: number },
  title: { x: number; y: number },
): CloudTitleOrigin {
  return {
    x: cloud.cx - cloud.width / 2 + title.x,
    y: cloud.cy - cloud.height / 2 + title.y,
  };
}

/** Вид экспортируемого файла для имени. */
export type ExportFileKind = 'screenshot' | 'video';

/** Две цифры с ведущим нулём. */
function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Локальная метка времени `YYYYMMDD-HHmmss` для имени файла. */
function localStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

/** Расширение файла: без точек, в нижнем регистре; пусто — `bin`. */
export function normalizeExportExtension(extension: string): string {
  const cleaned = extension.trim().replace(/^\.+/, '').toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(cleaned) ? cleaned : 'bin';
}

/** Предлагаемое имя файла экспорта (локальное время, без двоеточий). */
export function suggestExportFilename(
  kind: ExportFileKind,
  extension: string,
  nowMs: number,
): string {
  const base = kind === 'screenshot' ? 'etn-timelapse-screenshot' : 'etn-timelapse-video';
  return `${base}-${localStamp(nowMs)}.${normalizeExportExtension(extension)}`;
}

/**
 * Достаёт base64 из `data:`-URL (`data:<mime>;base64,<payload>`). Не data-URL
 * или пустая полезная нагрузка — `null`.
 */
export function dataUrlToBase64(dataUrl: string): string | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const marker = ';base64,';
  const idx = dataUrl.indexOf(marker);
  if (idx < 0) return null;
  const payload = dataUrl.slice(idx + marker.length);
  return payload.length > 0 ? payload : null;
}

/** Многоточие обрезки названия. */
export const TITLE_ELLIPSIS = '…';

/** Дописать многоточие к строке так, чтобы она уложилась в ширину. */
function fitWithEllipsis(
  line: string,
  maxWidth: number,
  measure: (text: string) => number,
): string {
  if (measure(line + TITLE_ELLIPSIS) <= maxWidth) return line + TITLE_ELLIPSIS;
  let out = line;
  while (out.length > 0 && measure(out + TITLE_ELLIPSIS) > maxWidth) {
    out = out.slice(0, -1);
  }
  return out === '' ? TITLE_ELLIPSIS : out + TITLE_ELLIPSIS;
}

/**
 * Раскладка названия облачка по строкам для canvas-композитора (аналог
 * DOM-переноса `.cloud-title`): жадный перенос по словам, длинные слова
 * режутся по символам, лишние строки отбрасываются с многоточием в последней
 * (не больше `maxLines` строк). Пустой текст — пустой массив.
 */
export function wrapTitleLines(
  text: string,
  maxWidth: number,
  measure: (text: string) => number,
  maxLines: number,
): string[] {
  if (!(maxWidth > 0) || maxLines <= 0) return [];
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized === '') return [];
  const pieces: string[] = [];
  for (const word of normalized.split(' ')) {
    if (measure(word) <= maxWidth) {
      pieces.push(word);
      continue;
    }
    let chunk = '';
    for (const ch of word) {
      if (chunk !== '' && measure(chunk + ch) > maxWidth) {
        pieces.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    if (chunk !== '') pieces.push(chunk);
  }
  const rawLines: string[] = [];
  let line = '';
  for (const piece of pieces) {
    const candidate = line === '' ? piece : `${line} ${piece}`;
    if (measure(candidate) <= maxWidth) line = candidate;
    else {
      if (line !== '') rawLines.push(line);
      line = piece;
    }
  }
  if (line !== '') rawLines.push(line);
  if (rawLines.length <= maxLines) return rawLines;
  const kept = rawLines.slice(0, maxLines);
  kept[maxLines - 1] = fitWithEllipsis(kept[maxLines - 1] ?? '', maxWidth, measure);
  return kept;
}

/** Разобранная тень `box-shadow` для canvas-композитора. */
export interface ParsedBoxShadow {
  color: string;
  offsetX: number;
  offsetY: number;
  blur: number;
}

/** Одна тень вида `<color> <x>px <y>px [<blur>px] [<spread>px]` (без inset). */
const BOX_SHADOW_RE =
  /^\s*(rgba?\([^)]+\)|hsla?\([^)]+\)|#[0-9a-fA-F]+)\s+(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px(?:\s+(-?\d+(?:\.\d+)?)px)?(?:\s+(-?\d+(?:\.\d+)?)px)?\s*$/;

/**
 * Разбирает вычисленное значение `box-shadow` одного слоя (формат Chromium:
 * цвет, затем смещения и размытие в px). `none`, несколько слоёв или
 * неожиданный формат — `null` (тень просто не рисуется).
 */
export function parseBoxShadow(value: string): ParsedBoxShadow | null {
  if (typeof value !== 'string' || value.trim() === '' || value.trim() === 'none') return null;
  const match = BOX_SHADOW_RE.exec(value);
  if (match === null) return null;
  return {
    color: match[1] ?? '',
    offsetX: Number(match[2]),
    offsetY: Number(match[3]),
    blur: Number(match[4] ?? '0'),
  };
}
