/**
 * Юнит-тесты чистой логики экспорта таймлапса (`lib/timelapse/export.ts`,
 * задача de752e56, требования a67559cb, 81e1bff8, 7579ae3e, 0f425dca,
 * 65e4d452, 1f905f29; ADR 648922f3-c73c-47ce-b526-983e77b33772).
 *
 * Без DOM и Electron: выбор формата (WebM/VP9 → VP8 → generic первым,
 * MP4/H.264 запасной — ревизия 28.12.2026, ошибка e6f58d8f), размеры кадра
 * по качеству, аккумулятор 30 кадров/с, место логотипа ETN, имя файла,
 * разбор data-URL, перенос названия облачка и тени.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  chooseRecordingFormat,
  cloudEllipseRadii,
  cloudTitleOrigin,
  dataUrlToBase64,
  DEFAULT_ASPECT_RATIO,
  evenFrameDimension,
  LOGO_ASPECT_RATIO,
  LOGO_HEIGHT_RATIO,
  LOGO_MIN_HEIGHT,
  LOGO_MIN_MARGIN,
  LOGO_MARGIN_RATIO,
  logoOverlayRect,
  normalizeExportExtension,
  parseBoxShadow,
  RECORDING_FORMAT_CANDIDATES,
  RECORDING_FPS,
  RECORDING_FRAME_INTERVAL_MS,
  RECORDING_MAX_CATCHUP_FRAMES,
  recordFrameTick,
  suggestExportFilename,
  VIDEO_BITRATES,
  VIDEO_QUALITY_HEIGHTS,
  videoFileExtensionForMimeType,
  videoFrameSize,
  wrapTitleLines,
} from '../src/renderer/lib/timelapse/export.js';
import {
  CLOUD_BASE_WIDTH,
  CLOUD_MAX_WIDTH,
  CLOUD_MIN_HEIGHT,
  cloudCornerRadius,
  cloudSize,
} from '../src/renderer/lib/timelapse/layout.js';

describe('export: формат и качество ролика (65e4d452, ревизия 28.12.2026 / e6f58d8f, ADR экспорта)', () => {
  it('порядок кандидатов: WebM (VP9 → VP8 → generic) первым, MP4 (H.264) запасным', () => {
    assert.deepEqual(
      RECORDING_FORMAT_CANDIDATES.map((c) => `${c.mimeType}|${c.extension}`),
      [
        'video/webm;codecs=vp9|webm',
        'video/webm;codecs=vp8|webm',
        'video/webm|webm',
        'video/mp4;codecs=avc1.42E01E|mp4',
        'video/mp4;codecs=avc1|mp4',
        'video/mp4|mp4',
      ],
    );
  });

  it('при поддержке WebM выбирается WebM, проверка идёт по порядку', () => {
    const probed: string[] = [];
    const format = chooseRecordingFormat((mime) => {
      probed.push(mime);
      return mime === 'video/webm;codecs=vp9' || mime === 'video/mp4';
    });
    assert.deepEqual(format, { mimeType: 'video/webm;codecs=vp9', extension: 'webm' });
    assert.deepEqual(
      probed,
      RECORDING_FORMAT_CANDIDATES.slice(0, 1).map((c) => c.mimeType),
    );
  });

  it('без поддержки WebM — запасной путь MP4 (H.264)', () => {
    const probed: string[] = [];
    const format = chooseRecordingFormat((mime) => {
      probed.push(mime);
      return mime === 'video/mp4;codecs=avc1';
    });
    assert.deepEqual(format, { mimeType: 'video/mp4;codecs=avc1', extension: 'mp4' });
    assert.deepEqual(
      probed,
      RECORDING_FORMAT_CANDIDATES.slice(0, 5).map((c) => c.mimeType),
    );
  });

  it('сбой проверки кандидата не останавливает перебор; нет форматов → null', () => {
    const format = chooseRecordingFormat((mime) => {
      if (mime === RECORDING_FORMAT_CANDIDATES[0]?.mimeType) throw new Error('probe failed');
      return mime === 'video/mp4';
    });
    assert.deepEqual(format, { mimeType: 'video/mp4', extension: 'mp4' });
    assert.equal(chooseRecordingFormat(() => false), null);
  });

  it('расширение файла — по фактическому MIME-типу записи', () => {
    assert.equal(videoFileExtensionForMimeType('video/mp4;codecs=avc1.42001e'), 'mp4');
    assert.equal(videoFileExtensionForMimeType('VIDEO/MP4'), 'mp4');
    assert.equal(videoFileExtensionForMimeType('video/webm;codecs=vp9'), 'webm');
    assert.equal(videoFileExtensionForMimeType(''), 'webm');
  });

  it('высота кадра — по качеству, ширина — по пропорции холста, стороны чётные', () => {
    assert.deepEqual(VIDEO_QUALITY_HEIGHTS, { '720p': 720, '1080p': 1080, '4k': 2160 });
    assert.deepEqual(videoFrameSize(1920, 1080, '1080p'), { width: 1920, height: 1080 });
    assert.deepEqual(videoFrameSize(1000, 750, '720p'), { width: 960, height: 720 });
    assert.deepEqual(videoFrameSize(0, 0, '4k'), { width: 3840, height: 2160 });
    assert.deepEqual(videoFrameSize(1001, 501, '720p'), { width: 1438, height: 720 });
    assert.ok((VIDEO_BITRATES['4k'] ?? 0) > (VIDEO_BITRATES['1080p'] ?? 0));
    assert.ok((VIDEO_BITRATES['1080p'] ?? 0) > (VIDEO_BITRATES['720p'] ?? 0));
    assert.equal(DEFAULT_ASPECT_RATIO, 16 / 9);
  });

  it('evenFrameDimension: округление к чётному, не меньше 2', () => {
    assert.equal(evenFrameDimension(1081), 1082);
    assert.equal(evenFrameDimension(1079), 1080);
    assert.equal(evenFrameDimension(1), 2);
    assert.equal(evenFrameDimension(0), 2);
    assert.equal(evenFrameDimension(-5), 2);
    assert.equal(evenFrameDimension(Number.NaN), 2);
  });
});

describe('export: тайминг 30 кадров/с (0f425dca)', () => {
  it('константы частоты и шага кадра', () => {
    assert.equal(RECORDING_FPS, 30);
    assert.equal(RECORDING_FRAME_INTERVAL_MS, 1000 / 30);
    assert.ok(RECORDING_MAX_CATCHUP_FRAMES > 0);
  });

  it('аккумулятор накапливает дельту и выдаёт кадры по 30 fps', () => {
    assert.deepEqual(recordFrameTick(0, 10), { frames: 0, accumulatorMs: 10 });
    const one = recordFrameTick(0, 40);
    assert.equal(one.frames, 1);
    assert.ok(Math.abs(one.accumulatorMs - (40 - 1000 / 30)) < 1e-9);
    const two = recordFrameTick(30, 40);
    assert.equal(two.frames, 2);
    assert.ok(Math.abs(two.accumulatorMs - (70 - 2 * (1000 / 30))) < 1e-9);
  });

  it('отставание больше maxFrames отбрасывается, аккумулятор обнуляется', () => {
    assert.deepEqual(recordFrameTick(0, 100), { frames: 3, accumulatorMs: 0 });
    assert.deepEqual(recordFrameTick(0, 500), { frames: 3, accumulatorMs: 0 });
    assert.deepEqual(recordFrameTick(0, 100, 30, 1), { frames: 1, accumulatorMs: 0 });
  });

  it('отрицательные и нечисловые значения игнорируются', () => {
    assert.deepEqual(recordFrameTick(10, -5), { frames: 0, accumulatorMs: 10 });
    assert.deepEqual(recordFrameTick(-10, 0), { frames: 0, accumulatorMs: 0 });
    assert.deepEqual(recordFrameTick(Number.NaN, Number.POSITIVE_INFINITY), {
      frames: 0,
      accumulatorMs: 0,
    });
  });
});

describe('export: логотип ETN в левом нижнем углу (1f905f29)', () => {
  it('Full HD: 7 % высоты, отступ 2,5 % меньшей стороны, пропорция логотипа', () => {
    assert.equal(LOGO_HEIGHT_RATIO, 0.07);
    assert.equal(LOGO_MARGIN_RATIO, 0.025);
    assert.equal(LOGO_MIN_HEIGHT, 24);
    assert.equal(LOGO_MIN_MARGIN, 8);
    assert.equal(LOGO_ASPECT_RATIO, 1015 / 536);
    assert.deepEqual(logoOverlayRect(1920, 1080), { x: 27, y: 977, width: 144, height: 76 });
    assert.deepEqual(logoOverlayRect(1280, 720), { x: 18, y: 652, width: 95, height: 50 });
  });

  it('минимальные отступ и высота, крошечный кадр — без отступа', () => {
    assert.deepEqual(logoOverlayRect(100, 100), { x: 8, y: 68, width: 45, height: 24 });
    assert.deepEqual(logoOverlayRect(10, 10), { x: 0, y: 5, width: 9, height: 5 });
    assert.deepEqual(logoOverlayRect(Number.NaN, 0), { x: 0, y: 0, width: 2, height: 1 });
  });
});

describe('export: имя файла, data-URL и расширение', () => {
  it('suggestExportFilename: локальная метка без двоеточий и нормализованное расширение', () => {
    const ms = new Date(2026, 11, 24, 9, 5, 7, 0).getTime();
    assert.equal(
      suggestExportFilename('screenshot', 'png', ms),
      'etn-timelapse-screenshot-20261224-090507.png',
    );
    assert.equal(
      suggestExportFilename('video', '.WebM', ms),
      'etn-timelapse-video-20261224-090507.webm',
    );
    assert.equal(
      suggestExportFilename('video', '???', ms),
      'etn-timelapse-video-20261224-090507.bin',
    );
  });

  it('normalizeExportExtension: точки и регистр снимаются, мусор → bin', () => {
    assert.equal(normalizeExportExtension('  .PNG '), 'png');
    assert.equal(normalizeExportExtension('....MP4'), 'mp4');
    assert.equal(normalizeExportExtension(''), 'bin');
    assert.equal(normalizeExportExtension('a'.repeat(11)), 'bin');
    assert.equal(normalizeExportExtension('p n g'), 'bin');
  });

  it('dataUrlToBase64: достаёт полезную нагрузку, не data-URL → null', () => {
    assert.equal(dataUrlToBase64('data:image/png;base64,QUJD'), 'QUJD');
    assert.equal(dataUrlToBase64('data:video/mp4;codecs=avc1;base64,AA=='), 'AA==');
    assert.equal(dataUrlToBase64('QUJD'), null);
    assert.equal(dataUrlToBase64('data:image/png,abc'), null);
    assert.equal(dataUrlToBase64('data:image/png;base64,'), null);
    assert.equal(dataUrlToBase64(''), null);
  });
});

describe('export: облачко-силуэт мысли и имя над ним (ревизия 5: ширина и высота от веса)', () => {
  it('силуэт: размер растёт с весом по ширине и высоте, скругление = половина высоты', () => {
    const zero = cloudSize(0, false);
    assert.equal(zero.width, CLOUD_BASE_WIDTH);
    assert.equal(zero.height, CLOUD_MIN_HEIGHT);
    assert.equal(CLOUD_MIN_HEIGHT, 22);
    const size = cloudSize(9, false);
    assert.equal(size.width, CLOUD_BASE_WIDTH + Math.floor(9 / 5) * 20);
    assert.equal(size.width, 60);
    assert.equal(size.height, 30, 'высота = 0.5 ширины');
    assert.equal(cloudCornerRadius(size.height), size.height / 2, 'скругление — половина высоты');
    assert.equal(cloudCornerRadius(size.height), 15);
    assert.deepEqual(cloudEllipseRadii(size.width, size.height), {
      rx: size.width / 2,
      ry: size.height / 2,
    });
    const max = cloudSize(10000, false);
    assert.equal(max.width, CLOUD_MAX_WIDTH);
    assert.equal(max.height, 110);
    assert.equal(cloudCornerRadius(max.height), max.height / 2);
    assert.deepEqual(cloudEllipseRadii(max.width, max.height), {
      rx: CLOUD_MAX_WIDTH / 2,
      ry: max.height / 2,
    });
    assert.deepEqual(cloudEllipseRadii(0, -5), { rx: 0, ry: 0 });
    assert.deepEqual(cloudEllipseRadii(Number.NaN, 12), { rx: 0, ry: 6 });
  });

  it('имя мысли — по центру и на 2 px выше верха облачка', () => {
    const cloud = { cx: 200, cy: 150, width: 64, height: 40 };
    // Снимок движка: имя шириной 40, высотой 12, зазор 2 px над облачком
    // (`bottom: calc(100% + 2px)`, центрировано по ширине).
    const title = { x: Math.round((64 - 40) / 2), y: -(12 + 2) };
    const origin = cloudTitleOrigin(cloud, title);
    assert.deepEqual(origin, { x: 180, y: 116 });
    const cloudTop = cloud.cy - cloud.height / 2;
    assert.equal(origin.y + 12, cloudTop - 2, 'нижний край имени на 2 px выше облачка');
    assert.equal(origin.x + 40 / 2, cloud.cx, 'имя центрировано по облачку');
    assert.ok(origin.y < cloudTop, 'имя целиком над облачком');
  });
});

describe('export: перенос названия облачка и разбор тени', () => {
  const measure = (s: string): number => s.length * 10;

  it('wrapTitleLines: перенос по словам и нормализация пробелов', () => {
    assert.deepEqual(wrapTitleLines('  один   два ', 120, measure, 3), ['один два']);
    assert.deepEqual(wrapTitleLines('один два три', 80, measure, 2), ['один два', 'три']);
    assert.deepEqual(wrapTitleLines('', 100, measure, 2), []);
    assert.deepEqual(wrapTitleLines('   ', 100, measure, 2), []);
    assert.deepEqual(wrapTitleLines('один', 0, measure, 2), []);
    assert.deepEqual(wrapTitleLines('один', 100, measure, 0), []);
  });

  it('wrapTitleLines: длинное слово режется по символам, лишние строки — с многоточием', () => {
    assert.deepEqual(wrapTitleLines('abcdefghij', 80, measure, 2), ['abcdefgh', 'ij']);
    assert.deepEqual(wrapTitleLines('abcdefghij', 80, measure, 1), ['abcdefg…']);
    assert.deepEqual(wrapTitleLines('один два три', 80, measure, 1), ['один дв…']);
  });

  it('parseBoxShadow: одиночная тень Chromium разбирается, none/несколько/inset → null', () => {
    assert.deepEqual(parseBoxShadow('rgba(0, 0, 0, 0.08) 0px 1px 2px 0px'), {
      color: 'rgba(0, 0, 0, 0.08)',
      offsetX: 0,
      offsetY: 1,
      blur: 2,
    });
    assert.deepEqual(parseBoxShadow('#000 2px 4px'), {
      color: '#000',
      offsetX: 2,
      offsetY: 4,
      blur: 0,
    });
    assert.equal(parseBoxShadow('none'), null);
    assert.equal(parseBoxShadow(''), null);
    assert.equal(parseBoxShadow('inset rgb(0, 0, 0) 1px 2px'), null);
    assert.equal(
      parseBoxShadow('rgba(0, 0, 0, 0.08) 0px 1px 2px 0px, rgba(0, 0, 0, 0.05) 0px 2px 4px 0px'),
      null,
    );
  });
});
