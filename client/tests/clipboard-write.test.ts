/**
 * Запись изображения в системный буфер обмена (задача de752e56, требование
 * 81e1bff8, ADR 648922f3-c73c-47ce-b526-983e77b33772): новый IPC-канал
 * `system.writeClipboardImage` и чистый модуль `main/ipc/clipboard-write.ts`.
 *
 * Electron не поднимается: `clipboard` и `nativeImage` инъектируются
 * заглушками (паттерн `clipboard-read.test.ts`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  decodePngDataUrl,
  PNG_DATA_URL_PREFIX,
  writeClipboardImage,
  type ClipboardWriter,
  type NativeImageFactory,
  type NativeImageLike,
} from '../src/main/ipc/clipboard-write.js';

/** Минимальные 24 байта с сигнатурой PNG. */
function pngBytes(length = 24): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

/** PNG data-URL из байтов. */
function pngDataUrl(length = 24): string {
  return `${PNG_DATA_URL_PREFIX}${Buffer.from(pngBytes(length)).toString('base64')}`;
}

function fakeImage(opts: { empty?: boolean; width?: number; height?: number } = {}): NativeImageLike {
  return {
    isEmpty: () => opts.empty === true,
    getSize: () => ({ width: opts.width ?? 10, height: opts.height ?? 20 }),
  };
}

describe('decodePngDataUrl: строгий приём PNG data-URL', () => {
  it('корректный PNG data-URL декодируется в байты с сигнатурой', () => {
    const decoded = decodePngDataUrl(pngDataUrl(32));
    assert.ok(decoded !== null);
    assert.equal(decoded.length, 32);
    assert.deepEqual(Array.from(decoded.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('чужой префикс, пустая полезная нагрузка, неверная длина и мусор → null', () => {
    assert.equal(decodePngDataUrl(`data:image/jpeg;base64,${Buffer.from(pngBytes()).toString('base64')}`), null);
    assert.equal(decodePngDataUrl(PNG_DATA_URL_PREFIX), null);
    assert.equal(decodePngDataUrl(`${PNG_DATA_URL_PREFIX}AAAAA`), null);
    assert.equal(decodePngDataUrl(`${PNG_DATA_URL_PREFIX}!!!!`), null);
    assert.equal(decodePngDataUrl(''), null);
  });

  it('чужая сигнатура и слишком короткий PNG → null', () => {
    const wrong = pngBytes(24);
    wrong[0] = 0x88;
    assert.equal(
      decodePngDataUrl(`${PNG_DATA_URL_PREFIX}${Buffer.from(wrong).toString('base64')}`),
      null,
    );
    assert.equal(decodePngDataUrl(pngDataUrl(20)), null);
  });
});

describe('writeClipboardImage: запись через инъектированные clipboard/nativeImage', () => {
  it('успех: изображение уходит в буфер, возвращаются размеры', () => {
    let written: NativeImageLike | null = null;
    const writer: ClipboardWriter = {
      writeImage: (image) => {
        written = image;
      },
    };
    let received: Uint8Array | null = null;
    const factory: NativeImageFactory = {
      createFromBuffer: (bytes) => {
        received = bytes;
        return fakeImage({ width: 320, height: 180 });
      },
    };
    const result = writeClipboardImage(writer, factory, pngDataUrl());
    assert.deepEqual(result, { status: 'ok', width: 320, height: 180 });
    assert.ok(received !== null);
    assert.ok(written !== null);
  });

  it('неверные данные → invalid_image, фабрика не вызывается', () => {
    let called = false;
    const factory: NativeImageFactory = {
      createFromBuffer: () => {
        called = true;
        return fakeImage();
      },
    };
    const writer: ClipboardWriter = { writeImage: () => undefined };
    assert.deepEqual(writeClipboardImage(writer, factory, 'oops'), {
      status: 'error',
      code: 'invalid_image',
    });
    assert.equal(called, false);
  });

  it('сбой фабрики, пустая картинка, нулевой размер, сбой getSize → invalid_image', () => {
    const writer: ClipboardWriter = { writeImage: () => undefined };
    assert.deepEqual(
      writeClipboardImage(
        writer,
        {
          createFromBuffer: () => {
            throw new Error('decode failed');
          },
        },
        pngDataUrl(),
      ),
      { status: 'error', code: 'invalid_image' },
    );
    assert.deepEqual(
      writeClipboardImage(writer, { createFromBuffer: () => fakeImage({ empty: true }) }, pngDataUrl()),
      { status: 'error', code: 'invalid_image' },
    );
    assert.deepEqual(
      writeClipboardImage(
        writer,
        { createFromBuffer: () => fakeImage({ width: 0, height: 10 }) },
        pngDataUrl(),
      ),
      { status: 'error', code: 'invalid_image' },
    );
    assert.deepEqual(
      writeClipboardImage(
        writer,
        {
          createFromBuffer: () => ({
            isEmpty: () => false,
            getSize: () => {
              throw new Error('size failed');
            },
          }),
        },
        pngDataUrl(),
      ),
      { status: 'error', code: 'invalid_image' },
    );
  });

  it('сбой записи в буфер → clipboard_unavailable', () => {
    const writer: ClipboardWriter = {
      writeImage: () => {
        throw new Error('clipboard busy');
      },
    };
    const factory: NativeImageFactory = { createFromBuffer: () => fakeImage() };
    assert.deepEqual(writeClipboardImage(writer, factory, pngDataUrl()), {
      status: 'error',
      code: 'clipboard_unavailable',
    });
  });
});
