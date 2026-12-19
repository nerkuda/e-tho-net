/**
 * Модель настройки фона карты `canvas_background` (задача ad682693, 0.17.3):
 * валидация wire-значения, небросающий разбор сохранённого значения.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CANVAS_BACKGROUND_ANGLE_MAX,
  CANVAS_BACKGROUND_ANGLE_MIN,
  CANVAS_BACKGROUND_DEFAULTS,
  CANVAS_BACKGROUND_DEFAULT_COLORS,
  CANVAS_BACKGROUND_VARIANTS,
  parseCanvasBackgroundValue,
  parseStoredCanvasBackground,
} from '../src/canvas-background.js';

const VALID = {
  variant: 'color' as const,
  top: '#ff0000',
  middle: '#00ff00',
  bottom: '#0000ff',
  angle: 45,
};

describe('canvas_background: валидация значения', () => {
  it('принимает все три варианта и нормализует цвета в нижний регистр', () => {
    for (const variant of CANVAS_BACKGROUND_VARIANTS) {
      const parsed = parseCanvasBackgroundValue({
        ...VALID,
        variant,
        top: '#AABBCC',
        middle: '#DdEeFf',
        bottom: '#112233',
        angle: -90,
      });
      assert.deepEqual(parsed, {
        variant,
        top: '#aabbcc',
        middle: '#ddeeff',
        bottom: '#112233',
        angle: -90,
      });
    }
  });

  it('граничные углы −90/+90/0 допустимы', () => {
    for (const angle of [CANVAS_BACKGROUND_ANGLE_MIN, 0, CANVAS_BACKGROUND_ANGLE_MAX]) {
      assert.equal(parseCanvasBackgroundValue({ ...VALID, angle }).angle, angle);
    }
  });

  it('отклоняет не объект, чужой вариант, плохой цвет и угол вне диапазона', () => {
    const bad: unknown[] = [
      null,
      undefined,
      'color',
      [],
      { ...VALID, variant: 'gradient' },
      { ...VALID, variant: undefined },
      { ...VALID, top: 'red' },
      { ...VALID, top: '#fff' },
      { ...VALID, middle: '#12345g' },
      { ...VALID, bottom: undefined },
      { ...VALID, angle: -91 },
      { ...VALID, angle: 91 },
      { ...VALID, angle: Number.NaN },
      { ...VALID, angle: '45' },
    ];
    for (const raw of bad) {
      assert.throws(
        () => parseCanvasBackgroundValue(raw),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: unknown }).code === 'VALIDATION_ERROR',
        `ожидалась VALIDATION_ERROR для ${JSON.stringify(raw)}`,
      );
    }
  });
});

describe('canvas_background: разбор сохранённого значения', () => {
  it('null/undefined — настройки нет (legacy-совместимость)', () => {
    assert.deepEqual(parseStoredCanvasBackground(null), { status: 'absent' });
    assert.deepEqual(parseStoredCanvasBackground(undefined), { status: 'absent' });
  });

  it('корректный объект — ok с нормализованным значением', () => {
    const parsed = parseStoredCanvasBackground({ ...VALID, top: '#ABCDEF' });
    assert.deepEqual(parsed, { status: 'ok', value: { ...VALID, top: '#abcdef' } });
  });

  it('повреждённое значение — invalid без исключения', () => {
    for (const raw of ['garbage', { variant: 'color' }, { ...VALID, angle: 500 }, 42]) {
      assert.deepEqual(parseStoredCanvasBackground(raw), { status: 'invalid' });
    }
  });

  it('дефолты соответствуют решению: none, фолбэк-цвета, угол 0', () => {
    assert.equal(CANVAS_BACKGROUND_DEFAULTS.variant, 'none');
    assert.equal(CANVAS_BACKGROUND_DEFAULTS.top, CANVAS_BACKGROUND_DEFAULT_COLORS.top);
    assert.equal(CANVAS_BACKGROUND_DEFAULTS.middle, CANVAS_BACKGROUND_DEFAULT_COLORS.middle);
    assert.equal(CANVAS_BACKGROUND_DEFAULTS.bottom, CANVAS_BACKGROUND_DEFAULT_COLORS.bottom);
    assert.equal(CANVAS_BACKGROUND_DEFAULTS.angle, 0);
    assert.deepEqual(CANVAS_BACKGROUND_DEFAULT_COLORS, {
      top: '#f4f6fb',
      middle: '#e9eef7',
      bottom: '#dde5f0',
    });
  });
});
