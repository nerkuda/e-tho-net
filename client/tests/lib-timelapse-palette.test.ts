/**
 * Юнит-тесты палитры таймлапса (`lib/timelapse/palette.ts`, волна 4 ТП
 * aa432b2b, задача ff013396; требование 11338ebf).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  colorToUnitRgba,
  compositeOver,
  contrastOnBackground,
  contrastRatio,
  parseCssColor,
  pickContrasting,
  relativeLuminance,
  resolveTimelapsePalette,
  TIMELAPSE_MIN_FADED_CONTRAST,
  type TimelapseColor,
} from '../src/renderer/lib/timelapse/palette.js';

/** Фактические `--bg` всех тем клиента (светлые и тёмные). */
const THEME_BACKGROUNDS: ReadonlyArray<{ readonly name: string; readonly bg: string; readonly mode: 'light' | 'dark' }> = [
  { name: 'current light', bg: '#eef0f4', mode: 'light' },
  { name: 'current dark', bg: '#0e1116', mode: 'dark' },
  { name: 'wasp light', bg: '#faf6f0', mode: 'light' },
  { name: 'wasp dark', bg: '#191919', mode: 'dark' },
  { name: 'retronotes light', bg: '#f4eee0', mode: 'light' },
  { name: 'retronotes dark', bg: '#0c0c0c', mode: 'dark' },
  { name: 'blue-topaz light', bg: 'hsla(204, 45%, 97%, 1)', mode: 'light' },
  { name: 'blue-topaz dark', bg: '#151515', mode: 'dark' },
  { name: 'catppuccin light', bg: '#eff1f5', mode: 'light' },
  { name: 'catppuccin dark', bg: '#11111b', mode: 'dark' },
  { name: 'nordic light', bg: '#ECEFF4', mode: 'light' },
  { name: 'nordic dark', bg: '#2E3440', mode: 'dark' },
];

describe('parseCssColor', () => {
  it('разбирает hex (3/4/6/8), rgb/rgba, hsl/hsla и отбрасывает мусор', () => {
    assert.deepEqual(parseCssColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(parseCssColor('#0000'), { r: 0, g: 0, b: 0, a: 0 });
    assert.deepEqual(parseCssColor('#112233'), { r: 17, g: 34, b: 51, a: 1 });
    assert.deepEqual(parseCssColor('#11223380'), { r: 17, g: 34, b: 51, a: 128 / 255 });
    assert.deepEqual(parseCssColor('rgb(10, 20, 30)'), { r: 10, g: 20, b: 30, a: 1 });
    assert.deepEqual(parseCssColor('rgba(10, 20, 30, 0.5)'), { r: 10, g: 20, b: 30, a: 0.5 });
    assert.deepEqual(parseCssColor('rgb(100% 0% 0% / 50%)'), { r: 255, g: 0, b: 0, a: 0.5 });
    assert.deepEqual(parseCssColor('hsl(0, 100%, 50%)'), { r: 255, g: 0, b: 0, a: 1 });
    const hsla = parseCssColor('hsla(204, 45%, 97%, 1)');
    assert.ok(hsla !== null);
    assert.equal(hsla.a, 1);
    assert.equal(parseCssColor('not-a-color'), null);
    assert.equal(parseCssColor(''), null);
    assert.equal(parseCssColor('#12'), null);
  });
});

describe('contrast helpers', () => {
  it('контраст белого и чёрного = 21, одинаковых цветов = 1', () => {
    const white = { r: 255, g: 255, b: 255 };
    const black = { r: 0, g: 0, b: 0 };
    assert.equal(Math.round(contrastRatio(white, black) * 10) / 10, 21);
    assert.equal(contrastRatio(white, white), 1);
    assert.equal(relativeLuminance(black), 0);
    assert.equal(relativeLuminance(white), 1);
  });

  it('compositeOver смешивает по альфе', () => {
    const blended = compositeOver(
      { r: 0, g: 0, b: 0, a: 0.5 },
      { r: 255, g: 255, b: 255, a: 1 },
    );
    assert.deepEqual({ r: blended.r, g: blended.g, b: blended.b }, { r: 128, g: 128, b: 128 });
  });

  it('pickContrasting берёт первый кандидат с контрастом не ниже порога', () => {
    const bg = { r: 255, g: 255, b: 255 };
    const candidates: TimelapseColor[] = [
      { rgb: [230, 230, 230], alpha: 1 },
      { rgb: [0, 0, 0], alpha: 1 },
      { rgb: [255, 0, 0], alpha: 1 },
    ];
    const picked = pickContrasting(candidates, bg, 3);
    assert.deepEqual(picked.color, { rgb: [0, 0, 0], alpha: 1 });
    assert.ok(picked.contrast >= 3);
  });
});

describe('resolveTimelapsePalette', () => {
  for (const theme of THEME_BACKGROUNDS) {
    it(`блёклые цвета различимы (контраст ≥ 3:1): ${theme.name}`, () => {
      const palette = resolveTimelapsePalette(theme.bg, theme.mode);
      assert.equal(palette.mode, theme.mode);
      assert.ok(
        palette.inactiveNodeContrast >= TIMELAPSE_MIN_FADED_CONTRAST,
        `${theme.name}: inactiveNodeContrast=${palette.inactiveNodeContrast}`,
      );
      assert.ok(
        palette.inactiveLinkContrast >= TIMELAPSE_MIN_FADED_CONTRAST,
        `${theme.name}: inactiveLinkContrast=${palette.inactiveLinkContrast}`,
      );
      // Итоговый цвет тоже даёт контраст ≥ 3 (страховка от ошибки в отчёте).
      const bg = parseCssColor(theme.bg);
      assert.ok(bg !== null);
      assert.ok(contrastOnBackground(palette.inactiveNode, bg) >= 3);
      assert.ok(contrastOnBackground(palette.inactiveLink, bg) >= 3);
      assert.ok(palette.activeNode.alpha > 0);
      assert.ok(palette.activeLink.alpha > 0);
      assert.ok(palette.highlightNode.alpha > 0);
      assert.ok(palette.highlightLink.alpha > 0);
    });
  }

  it('прототипная палитра на светлом фоне ниже 3:1, выбранная — выше', () => {
    const lightBg = parseCssColor('#eef0f4')!;
    const prototypeFaded: TimelapseColor = { rgb: [148, 163, 184], alpha: 0.55 };
    assert.ok(contrastOnBackground(prototypeFaded, lightBg) < 3);
    const palette = resolveTimelapsePalette('#eef0f4', 'light');
    assert.ok(contrastOnBackground(palette.inactiveNode, lightBg) >= 3);
  });

  it('неизвестный фон — запасной цвет по режиму, палитра всё равно валидна', () => {
    const light = resolveTimelapsePalette('bad', 'light');
    const dark = resolveTimelapsePalette('bad', 'dark');
    assert.equal(light.mode, 'light');
    assert.equal(dark.mode, 'dark');
    assert.ok(light.inactiveNodeContrast >= 3);
    assert.ok(dark.inactiveNodeContrast >= 3);
  });

  it('colorToUnitRgba переводит каналы в 0..1', () => {
    assert.deepEqual(colorToUnitRgba({ rgb: [255, 0, 128], alpha: 0.5 }), [1, 0, 128 / 255, 0.5]);
  });
});
