/**
 * Запись изображения в системный буфер обмена (задача de752e56, требование
 * 81e1bff8, ADR 648922f3-c73c-47ce-b526-983e77b33772).
 *
 * В клиенте до этой задачи буфер только читался (`clipboard.ts`); теперь
 * рендерер отдаёт готовый PNG (скриншот таймлапса с логотипом ETN), а пишет
 * его главный процесс нативным `clipboard.writeImage`. Логика вынесена за
 * инъектируемые {@link ClipboardWriter} и {@link NativeImageFactory}: так она
 * проверяется юнит-тестом без Electron-runtime (паттерн `clipboard.ts`).
 */

import { Buffer } from 'node:buffer';

import type { ClipboardImageWriteResult } from './contract.js';

/** Минимальный вид нативного изображения Electron (точка инъекции). */
export interface NativeImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
}

/** Минимальный вид Electron-`clipboard`, нужный записи (точка инъекции). */
export interface ClipboardWriter {
  writeImage(image: NativeImageLike): void;
}

/** Фабрика нативного изображения из байтов PNG (точка инъекции). */
export interface NativeImageFactory {
  createFromBuffer(buffer: Uint8Array): NativeImageLike;
}

/** Префикс PNG data-URL, который принимает канал `system.writeClipboardImage`. */
export const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/** Сигнатура файла PNG (8 байт). */
const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Минимальная длина корректного PNG (сигнатура + пустой IEND не в счёт). */
const PNG_MIN_BYTES = 24;

/** Строгий base64: алфавит, длина кратна 4, допустимый хвост из `=`. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Декодирует PNG data-URL в байты. Принимается только
 * `data:image/png;base64,…` с корректным base64 и сигнатурой PNG: всё прочее —
 * `null` (код `invalid_image`, в буфер ничего не пишется).
 */
export function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return null;
  const base64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
  if (base64.length === 0 || base64.length % 4 !== 0 || !BASE64_RE.test(base64)) return null;
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < PNG_MIN_BYTES) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Кладёт PNG из data-URL в системный буфер обмена через инъектированные
 * {@link ClipboardWriter} и {@link NativeImageFactory}. Отказы — кодами:
 * `invalid_image` (не PNG, пустая картинка, нулевой размер) и
 * `clipboard_unavailable` (сбой нативного вызова); текст собирает рендерер.
 */
export function writeClipboardImage(
  writer: ClipboardWriter,
  factory: NativeImageFactory,
  pngDataUrl: string,
): ClipboardImageWriteResult {
  const bytes = decodePngDataUrl(pngDataUrl);
  if (bytes === null) return { status: 'error', code: 'invalid_image' };
  let image: NativeImageLike;
  try {
    image = factory.createFromBuffer(bytes);
  } catch {
    return { status: 'error', code: 'invalid_image' };
  }
  let width = 0;
  let height = 0;
  try {
    if (image.isEmpty()) return { status: 'error', code: 'invalid_image' };
    const size = image.getSize();
    width = size.width;
    height = size.height;
  } catch {
    return { status: 'error', code: 'invalid_image' };
  }
  if (!(width > 0) || !(height > 0)) return { status: 'error', code: 'invalid_image' };
  try {
    writer.writeImage(image);
  } catch {
    return { status: 'error', code: 'clipboard_unavailable' };
  }
  return { status: 'ok', width, height };
}
