/**
 * Локальный ввод-вывод экспорта таймлапса (`main/ipc/export-io.ts`, задача
 * de752e56, требования a67559cb, 81e1bff8, 1f905f29, ADR
 * 648922f3-c73c-47ce-b526-983e77b33772): снимок страницы (`capturePage`) и
 * сборка опций диалога сохранения бинарного файла — без Electron-runtime.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  binarySaveDialogOptions,
  CAPTURE_DATA_URL_PREFIX,
  capturePageToDataUrl,
  decodeBase64Payload,
  normalizeExtension,
  type PageCaptureImage,
  type PageCaptureSource,
} from '../src/main/ipc/export-io.js';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function sourceOf(image: PageCaptureImage): PageCaptureSource {
  return { capturePage: () => Promise.resolve(image) };
}

function imageOf(opts: {
  empty?: boolean;
  width?: number;
  height?: number;
  png?: Uint8Array;
} = {}): PageCaptureImage {
  return {
    isEmpty: () => opts.empty === true,
    getSize: () => ({ width: opts.width ?? 800, height: opts.height ?? 600 }),
    toPNG: () => opts.png ?? PNG_BYTES,
  };
}

describe('capturePageToDataUrl: снимок страницы главного окна', () => {
  it('успех: PNG data-URL и размеры кадра в пикселях', async () => {
    const result = await capturePageToDataUrl(sourceOf(imageOf({ width: 1280, height: 720 })));
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') return;
    assert.equal(result.width, 1280);
    assert.equal(result.height, 720);
    assert.equal(result.dataUrl, `${CAPTURE_DATA_URL_PREFIX}${PNG_BYTES.toString('base64')}`);
  });

  it('пустой снимок и нулевой размер → capture_failed', async () => {
    assert.deepEqual(await capturePageToDataUrl(sourceOf(imageOf({ empty: true }))), {
      status: 'error',
      code: 'capture_failed',
    });
    assert.deepEqual(await capturePageToDataUrl(sourceOf(imageOf({ width: 0 }))), {
      status: 'error',
      code: 'capture_failed',
    });
    assert.deepEqual(await capturePageToDataUrl(sourceOf(imageOf({ height: 0 }))), {
      status: 'error',
      code: 'capture_failed',
    });
  });

  it('пустой PNG, сбой capturePage и сбой toPNG → capture_failed (без исключения)', async () => {
    assert.deepEqual(await capturePageToDataUrl(sourceOf(imageOf({ png: new Uint8Array(0) }))), {
      status: 'error',
      code: 'capture_failed',
    });
    assert.deepEqual(
      await capturePageToDataUrl({
        capturePage: () => Promise.reject(new Error('window hidden')),
      }),
      { status: 'error', code: 'capture_failed' },
    );
    assert.deepEqual(
      await capturePageToDataUrl(
        sourceOf({
          isEmpty: () => false,
          getSize: () => ({ width: 10, height: 10 }),
          toPNG: () => {
            throw new Error('encode failed');
          },
        }),
      ),
      { status: 'error', code: 'capture_failed' },
    );
  });
});

describe('decodeBase64Payload: байты файла из base64', () => {
  it('строгий base64 декодируется; пустое, обрезанное и мусор → null', () => {
    const decoded = decodeBase64Payload('AQID');
    assert.deepEqual(decoded === null ? null : Array.from(decoded), [1, 2, 3]);
    assert.deepEqual(
      decodeBase64Payload('AA==') === null ? null : Array.from(decodeBase64Payload('AA==') ?? []),
      [0],
    );
    assert.equal(decodeBase64Payload(''), null);
    assert.equal(decodeBase64Payload('AAA'), null);
    assert.equal(decodeBase64Payload('A==='), null);
    assert.equal(decodeBase64Payload('!!!!'), null);
    assert.equal(decodeBase64Payload('AQID\n'), null);
  });
});

describe('normalizeExtension и binarySaveDialogOptions: диалог сохранения', () => {
  it('normalizeExtension: без точек и регистра, мусор → null', () => {
    assert.equal(normalizeExtension('  .PNG '), 'png');
    assert.equal(normalizeExtension('....WEBM'), 'webm');
    assert.equal(normalizeExtension(''), null);
    assert.equal(normalizeExtension('a'.repeat(11)), null);
    assert.equal(normalizeExtension('p n g'), null);
  });

  it('опции: заголовок, имя по умолчанию, нормализованный фильтр без повторов', () => {
    const options = binarySaveDialogOptions({
      suggestedFilename: 'etn-timelapse-video.mp4',
      dataBase64: 'AQID',
      extensions: ['.MP4', 'mp4', 'webm', '???'],
      labels: { title: 'Сохранить ролик', filterName: 'Видеофайл' },
    });
    assert.deepEqual(options, {
      title: 'Сохранить ролик',
      defaultPath: 'etn-timelapse-video.mp4',
      filters: [{ name: 'Видеофайл', extensions: ['mp4', 'webm'] }],
    });
  });

  it('без подписи фильтра, расширений или имени фильтр/путь не добавляются', () => {
    assert.deepEqual(
      binarySaveDialogOptions({
        suggestedFilename: '   ',
        dataBase64: 'AQID',
        extensions: ['png'],
        labels: { title: 'Save screenshot' },
      }),
      { title: 'Save screenshot' },
    );
    assert.deepEqual(
      binarySaveDialogOptions({
        suggestedFilename: 'shot.png',
        dataBase64: 'AQID',
        extensions: ['???'],
        labels: { title: 'Save screenshot', filterName: 'PNG' },
      }),
      { title: 'Save screenshot', defaultPath: 'shot.png' },
    );
    assert.deepEqual(
      binarySaveDialogOptions({
        suggestedFilename: 'shot.png',
        dataBase64: 'AQID',
        extensions: [],
        labels: { title: 'Save screenshot', filterName: '' },
      }),
      { title: 'Save screenshot', defaultPath: 'shot.png' },
    );
  });
});
