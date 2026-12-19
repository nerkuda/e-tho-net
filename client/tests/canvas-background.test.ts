/**
 * Фон карты мыслей — чистые помощники рендерера (задача ad682693, 0.17.3):
 * направление и опорные точки градиента, сплошной цвет при равных секторах,
 * дефолты первого включения из токенов темы, выбор эффективного варианта по
 * настройке и наличию картинки, подпись для dirty-сравнения.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { CanvasBackgroundSetting, StoredCanvasBackground } from '@etn/shared';

import {
  CANVAS_BACKGROUND_FALLBACK_COLORS,
  CANVAS_BACKGROUND_STOPS,
  CANVAS_BACKGROUND_STOP_TEXT,
  canvasBackgroundCss,
  canvasBackgroundDirection,
  canvasBackgroundSettingView,
  canvasBackgroundSignature,
  canvasSectorDefaultsFromTheme,
  effectiveCanvasVariant,
  isSolidCanvasBackground,
  resolveCanvasBackdrop,
} from '../src/renderer/lib/canvas-background.js';
import { cssColorToHex } from '../src/renderer/lib/css-color.js';

const COLOR_SETTING: CanvasBackgroundSetting = {
  variant: 'color',
  top: '#112233',
  middle: '#445566',
  bottom: '#778899',
  angle: 0,
};

describe('геометрия фона карты: угол и опорные точки (ad682693)', () => {
  it('θ=0 — горизонтальные полосы сверху вниз (180deg), плюс — по часовой', () => {
    assert.equal(canvasBackgroundDirection(0), 'calc(180deg + 0deg)');
    assert.equal(canvasBackgroundDirection(45), 'calc(180deg + 45deg)');
    assert.equal(canvasBackgroundDirection(90), 'calc(180deg + 90deg)');
    assert.equal(canvasBackgroundDirection(-45), 'calc(180deg - 45deg)');
    assert.equal(canvasBackgroundDirection(-90), 'calc(180deg - 90deg)');
  });

  it('угол вне диапазона зажимается, нечисло трактуется как 0', () => {
    assert.equal(canvasBackgroundDirection(120), 'calc(180deg + 90deg)');
    assert.equal(canvasBackgroundDirection(-120), 'calc(180deg - 90deg)');
    assert.equal(canvasBackgroundDirection(Number.NaN), 'calc(180deg + 0deg)');
    assert.equal(canvasBackgroundDirection(Number.POSITIVE_INFINITY), 'calc(180deg + 0deg)');
  });

  it('три равные зоны: опорные точки в центрах зон — 16.67 %, 50 %, 83.33 %', () => {
    assert.deepEqual(CANVAS_BACKGROUND_STOPS, { top: 16.67, middle: 50, bottom: 83.33 });
    assert.deepEqual(CANVAS_BACKGROUND_STOP_TEXT, {
      top: '16.67%',
      middle: '50%',
      bottom: '83.33%',
    });
  });
});

describe('CSS-фон карты: градиент или сплошной цвет', () => {
  it('градиент трёх равных секторов с линейными переходами и направлением по углу', () => {
    assert.equal(
      canvasBackgroundCss({ ...COLOR_SETTING, angle: 45 }),
      'linear-gradient(calc(180deg + 45deg), #112233 16.67%, #445566 50%, #778899 83.33%)',
    );
    assert.equal(
      canvasBackgroundCss({ ...COLOR_SETTING, angle: -30 }),
      'linear-gradient(calc(180deg - 30deg), #112233 16.67%, #445566 50%, #778899 83.33%)',
    );
  });

  it('цвета нормализуются в нижний регистр', () => {
    assert.equal(
      canvasBackgroundCss({
        top: '#AABBCC',
        middle: '#DDEEFF',
        bottom: '#001122',
        angle: 0,
      }),
      'linear-gradient(calc(180deg + 0deg), #aabbcc 16.67%, #ddeeff 50%, #001122 83.33%)',
    );
  });

  it('три равных цвета — сплошной цвет без градиента (регистр не важен)', () => {
    assert.equal(
      isSolidCanvasBackground({ top: '#AABBCC', middle: '#aabbcc', bottom: '#AaBbCc' }),
      true,
    );
    assert.equal(
      canvasBackgroundCss({
        top: '#AABBCC',
        middle: '#aabbcc',
        bottom: '#AaBbCc',
        angle: 45,
      }),
      '#aabbcc',
    );
    assert.equal(
      isSolidCanvasBackground({ top: '#aabbcc', middle: '#aabbcc', bottom: '#aabbcd' }),
      false,
    );
  });
});

describe('дефолтные цвета первого включения', () => {
  it('берутся из --bg / --surface / --surface-2 в #rrggbb (включая hsl-темы)', () => {
    const tokens: Record<string, string> = {
      '--bg': '#0E1116',
      '--surface': 'rgb(32, 38, 48)',
      '--surface-2': 'hsla(204, 45%, 97%, 1)',
    };
    const colors = canvasSectorDefaultsFromTheme((name) => tokens[name] ?? '');
    assert.deepEqual(colors, {
      top: '#0e1116',
      middle: '#202630',
      bottom: cssColorToHex(tokens['--surface-2']!),
    });
    assert.match(colors.bottom, /^#[0-9a-f]{6}$/);
  });

  it('нечитаемый токен заменяется фолбэком своего сектора', () => {
    assert.deepEqual(canvasSectorDefaultsFromTheme(() => ''), CANVAS_BACKGROUND_FALLBACK_COLORS);
    assert.deepEqual(CANVAS_BACKGROUND_FALLBACK_COLORS, {
      top: '#f4f6fb',
      middle: '#e9eef7',
      bottom: '#dde5f0',
    });
    const mixed = canvasSectorDefaultsFromTheme((name) => (name === '--bg' ? 'not-a-color' : ''));
    assert.deepEqual(mixed, CANVAS_BACKGROUND_FALLBACK_COLORS);
  });
});

describe('эффективный вариант и что рисуется на холсте', () => {
  const ok = (setting: CanvasBackgroundSetting): StoredCanvasBackground => ({
    status: 'ok',
    value: setting,
  });

  it('нет настройки — legacy: картинка при наличии файла, иначе none', () => {
    const absent: StoredCanvasBackground = { status: 'absent' };
    assert.equal(effectiveCanvasVariant(absent, false), 'none');
    assert.equal(effectiveCanvasVariant(absent, true), 'image');
    assert.equal(resolveCanvasBackdrop(absent, false), 'none');
    assert.equal(resolveCanvasBackdrop(absent, true), 'image');
  });

  it('повреждённая настройка — none независимо от картинки', () => {
    const invalid: StoredCanvasBackground = { status: 'invalid' };
    assert.equal(effectiveCanvasVariant(invalid, false), 'none');
    assert.equal(effectiveCanvasVariant(invalid, true), 'none');
    assert.equal(resolveCanvasBackdrop(invalid, true), 'none');
  });

  it('явные варианты: none скрывает, image без файла — none, color — цвет', () => {
    assert.equal(resolveCanvasBackdrop(ok({ ...COLOR_SETTING, variant: 'none' }), true), 'none');
    assert.equal(resolveCanvasBackdrop(ok({ ...COLOR_SETTING, variant: 'image' }), true), 'image');
    assert.equal(resolveCanvasBackdrop(ok({ ...COLOR_SETTING, variant: 'image' }), false), 'none');
    assert.equal(resolveCanvasBackdrop(ok(COLOR_SETTING), false), 'color');
    assert.equal(resolveCanvasBackdrop(ok(COLOR_SETTING), true), 'color');
  });

  it('сегмент показывает сохранённый вариант даже без файла (можно загрузить)', () => {
    assert.equal(
      effectiveCanvasVariant(ok({ ...COLOR_SETTING, variant: 'image' }), false),
      'image',
    );
    assert.equal(effectiveCanvasVariant(ok(COLOR_SETTING), false), 'color');
  });

  it('настройка для диалога нормализует отсутствие/повреждение', () => {
    const defaults = { top: '#111111', middle: '#222222', bottom: '#333333' };
    assert.deepEqual(canvasBackgroundSettingView({ status: 'absent' }, false, defaults), {
      variant: 'none',
      ...defaults,
      angle: 0,
    });
    assert.deepEqual(canvasBackgroundSettingView({ status: 'absent' }, true, defaults), {
      variant: 'image',
      ...defaults,
      angle: 0,
    });
    assert.deepEqual(canvasBackgroundSettingView({ status: 'invalid' }, true, defaults), {
      variant: 'none',
      ...defaults,
      angle: 0,
    });
    assert.deepEqual(canvasBackgroundSettingView(ok(COLOR_SETTING), false, defaults), COLOR_SETTING);
  });

  it('подпись настройки устойчива к регистру цветов и -0', () => {
    assert.equal(
      canvasBackgroundSignature({
        variant: 'color',
        top: '#AABBCC',
        middle: '#DDEEFF',
        bottom: '#001122',
        angle: -0,
      }),
      canvasBackgroundSignature({
        variant: 'color',
        top: '#aabbcc',
        middle: '#ddeeff',
        bottom: '#001122',
        angle: 0,
      }),
    );
    assert.notEqual(
      canvasBackgroundSignature(COLOR_SETTING),
      canvasBackgroundSignature({ ...COLOR_SETTING, angle: 1 }),
    );
  });
});
