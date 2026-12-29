/**
 * Локальный ввод-вывод экспорта таймлапса (задача de752e56, требования
 * a67559cb, 1f905f29, ADR 648922f3-c73c-47ce-b526-983e77b33772): снимок
 * страницы главного окна и сохранение бинарного файла через диалог ОС.
 *
 * Чистые части вынесены из обработчиков за инъектируемые источники: так они
 * проверяются юнит-тестами без Electron-runtime (паттерн `clipboard.ts`).
 * Пользовательский текст здесь не собирается: подписи диалога приходят из
 * рендерера (`DialogLabels`), отказы — кодами (ошибка e0c0ef0c).
 */

import { Buffer } from 'node:buffer';

import type { CapturePageResult, SaveBinaryFileRequest } from './contract.js';

/** Минимальный вид снимка страницы Electron-`NativeImage` (точка инъекции). */
export interface PageCaptureImage {
  isEmpty(): boolean;
  toPNG(): Uint8Array;
  getSize(): { width: number; height: number };
}

/** Источник снимка страницы (обычно `webContents` главного окна). */
export interface PageCaptureSource {
  capturePage(): Promise<PageCaptureImage>;
}

/** Префикс PNG data-URL в результате снимка страницы. */
export const CAPTURE_DATA_URL_PREFIX = 'data:image/png;base64,';

/**
 * Снимает страницу через {@link PageCaptureSource} и отдаёт PNG как
 * `data:`-URL с размерами кадра в пикселях. Пустой снимок (окно скрыто или
 * ещё не отрисовано) и сбой вызова — код `capture_failed`.
 */
export async function capturePageToDataUrl(source: PageCaptureSource): Promise<CapturePageResult> {
  try {
    const image = await source.capturePage();
    if (image.isEmpty()) return { status: 'error', code: 'capture_failed' };
    const { width, height } = image.getSize();
    if (!(width > 0) || !(height > 0)) return { status: 'error', code: 'capture_failed' };
    const png = image.toPNG();
    if (png.length === 0) return { status: 'error', code: 'capture_failed' };
    const dataUrl = `${CAPTURE_DATA_URL_PREFIX}${Buffer.from(png).toString('base64')}`;
    return { status: 'ok', dataUrl, width, height };
  } catch {
    return { status: 'error', code: 'capture_failed' };
  }
}

/** Строгий base64 без префикса data-URL: алфавит, длина кратна 4, хвост `=`. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Декодирует base64-полезную нагрузку канала `system.saveBinaryFile`. Пустая
 * строка, мусор и длина не кратная 4 — `null` (код `invalid_data`).
 */
export function decodeBase64Payload(dataBase64: string): Uint8Array | null {
  if (typeof dataBase64 !== 'string' || dataBase64.length === 0) return null;
  if (dataBase64.length % 4 !== 0 || !BASE64_RE.test(dataBase64)) return null;
  const bytes = Buffer.from(dataBase64, 'base64');
  if (bytes.length === 0) return null;
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Фильтр диалога сохранения (форма Electron `FileFilter`). */
export interface SaveDialogFilter {
  name: string;
  extensions: string[];
}

/** Опции `dialog.showSaveDialog` для бинарного экспорта. */
export interface BinarySaveDialogOptions {
  title: string;
  defaultPath?: string;
  filters?: SaveDialogFilter[];
}

/** Расширение без точки для фильтра диалога; мусор → `null`. */
export function normalizeExtension(ext: string): string | null {
  const cleaned = ext.trim().replace(/^\.+/, '').toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(cleaned) ? cleaned : null;
}

/**
 * Собирает опции диалога сохранения бинарного файла: заголовок и подпись
 * фильтра — из `labels`, расширения — из запроса (нормализуются, повторы
 * убираются). Без подписи фильтра или расширений фильтр не ставится.
 */
export function binarySaveDialogOptions(request: SaveBinaryFileRequest): BinarySaveDialogOptions {
  const options: BinarySaveDialogOptions = { title: request.labels.title };
  if (request.suggestedFilename.trim() !== '') options.defaultPath = request.suggestedFilename;
  const extensions: string[] = [];
  for (const raw of request.extensions) {
    const ext = normalizeExtension(raw);
    if (ext !== null && !extensions.includes(ext)) extensions.push(ext);
  }
  const filterName = request.labels.filterName;
  if (extensions.length > 0 && filterName !== undefined && filterName !== '') {
    options.filters = [{ name: filterName, extensions }];
  }
  return options;
}
