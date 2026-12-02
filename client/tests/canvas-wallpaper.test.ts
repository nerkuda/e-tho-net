/**
 * Подложка холста карты: применение состояния картинки к корню документа
 * (0.16.1, задача 80324150; элемент ef8112b0, требование e6d586d3, сценарий
 * 3fe62610).
 *
 * CSS-правило `.canvas` при `[data-canvas-wallpaper='on']` не содержит
 * radial-gradient — сетка при картинке исчезает (это проверяется живым стендом,
 * здесь — переменные и атрибут, которыми правило включается).
 *
 * jsdom в проекте нет: корень подменяется минимальной заглушкой с картой
 * CSS-переменных и атрибутов.
 *
 * Регресс ошибки 9438dd11: цвет вуали — ИСХОДНЫЙ цвет пользователя слоя
 * (элемент ef8112b0), а не адаптированный фон под ней. Раньше оба брались из
 * одного токена, и альфа-композит цвета над самим собой был тождественным —
 * тинт не менял пиксели. Здесь это доказывается арифметикой композита.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  WALLPAPER_ATTR,
  WALLPAPER_IMAGE_VAR,
  WALLPAPER_SCREEN_TINT_VAR,
  WALLPAPER_TINT_VAR,
  applyWallpaperState,
  readWallpaperBase,
  type WallpaperRootTarget,
} from '../src/renderer/canvas/wallpaper.js';

/** Состояние «картинка есть»: светлота 0.95 (очень светлая картинка). */
const OK_STATE = {
  status: 'ok' as const,
  network_id: 'n-1',
  data_url: 'data:image/jpeg;base64,AQID',
  mime_type: 'image/jpeg',
  file_size: 3,
  content_hash: 'h',
  meta: { width: 2, height: 2, avg_luminance: 0.95 },
  source: 'server' as const,
};

/** Заглушка корня: переменные и атрибуты в памяти. */
function fakeRoot(): WallpaperRootTarget & {
  vars: Map<string, string>;
  attrs: Map<string, string>;
} {
  const vars = new Map<string, string>();
  const attrs = new Map<string, string>();
  return {
    vars,
    attrs,
    style: {
      setProperty: (name, value) => vars.set(name, value),
      removeProperty: (name) => {
        vars.delete(name);
      },
    },
    setAttribute: (name, value) => attrs.set(name, value),
    removeAttribute: (name) => {
      attrs.delete(name);
    },
  };
}

describe('applyWallpaperState: картинка включает подложку', () => {
  it('ставит url картинки, тинт цвета темы, тинт экранов и атрибут сетки', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', in_layer: false });
    assert.equal(root.vars.get(WALLPAPER_IMAGE_VAR), 'url("data:image/jpeg;base64,AQID")');
    // Светлая картинка (0.95) на тёмном фоне: расхождение максимальное →
    // верхняя граница круга 2 (0.30), а экраны — 0.6 от неё (0.18).
    assert.equal(root.vars.get(WALLPAPER_TINT_VAR), 'rgba(14, 17, 22, 0.3)');
    assert.equal(root.vars.get(WALLPAPER_SCREEN_TINT_VAR), 'rgba(14, 17, 22, 0.18)');
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');
  });

  it('в слое тинт — цвет слоя с повышенной прозрачностью', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#191327', in_layer: true });
    assert.equal(root.vars.get(WALLPAPER_TINT_VAR), 'rgba(25, 19, 39, 0.24)');
    assert.equal(root.vars.get(WALLPAPER_SCREEN_TINT_VAR), 'rgba(25, 19, 39, 0.14)');
  });

  it('картинка той же светлоты, что фон, — минимальная вуаль', () => {
    const root = fakeRoot();
    applyWallpaperState(
      root,
      { ...OK_STATE, meta: { ...OK_STATE.meta, avg_luminance: 0.95 } },
      { color: '#f2f2f2', in_layer: false },
    );
    for (const name of [WALLPAPER_TINT_VAR, WALLPAPER_SCREEN_TINT_VAR]) {
      const tint = root.vars.get(name) ?? '';
      const alpha = Number(/,\s([\d.]+)\)$/.exec(tint)?.[1] ?? 'NaN');
      assert.ok(Number.isFinite(alpha));
      assert.ok(alpha >= 0.07 && alpha <= 0.18, `лёгкая вуаль ${name}, получено ${alpha}`);
    }
  });

  it('нечитаемый токен цвета — картинка без вуали, сетка всё равно скрыта', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: null, in_layer: false });
    assert.equal(root.vars.has(WALLPAPER_TINT_VAR), false);
    assert.equal(root.vars.has(WALLPAPER_SCREEN_TINT_VAR), false);
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');
  });
});

describe('регресс 9438dd11: вуаль меняет пиксели, а не повторяет фон', () => {
  /** Каналы и альфа из `rgba(r, g, b, a)`. */
  function parseTint(value: string): { rgb: [number, number, number]; alpha: number } {
    const match = /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/.exec(value);
    assert.ok(match !== null, `не rgba: ${value}`);
    return {
      rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
      alpha: Number(match[4]),
    };
  }

  /** Альфа-композит цвета вуали над подложкой (как рисует браузер, в sRGB). */
  function compositeOver(veil: readonly number[], alpha: number, under: readonly number[]): number[] {
    return veil.map((channel, index) => Math.round(alpha * channel + (1 - alpha) * under[index]!));
  }

  /** Максимальная покомпонентная разница двух цветов (пиксельная дельта). */
  function channelDelta(a: readonly number[], b: readonly number[]): number {
    return Math.max(...a.map((channel, index) => Math.abs(channel - b[index]!)));
  }

  it('в слое тинт — исходный цвет пользователя, плотность — от адаптированного фона', () => {
    const root = fakeRoot();
    // Адаптированный фон слоя (#7a3b3b) и ИСХОДНЫЙ выбор пользователя (#ff4747)
    // различаются — ровно так выглядит слой в светлой теме.
    applyWallpaperState(root, OK_STATE, { color: '#7a3b3b', tint: '#ff4747', in_layer: true });
    assert.equal(root.vars.get(WALLPAPER_TINT_VAR), 'rgba(255, 71, 71, 0.24)');
    assert.equal(root.vars.get(WALLPAPER_SCREEN_TINT_VAR), 'rgba(255, 71, 71, 0.14)');
  });

  it('композит вуали над фоном слоя не тождественен (тинт виден на экранах)', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#7a3b3b', tint: '#ff4747', in_layer: true });
    const { rgb: veil, alpha } = parseTint(root.vars.get(WALLPAPER_SCREEN_TINT_VAR) ?? '');
    const backdrop: [number, number, number] = [0x7a, 0x3b, 0x3b];
    const painted = compositeOver(veil, alpha, backdrop);
    // Плотность экранов 0.14 — сдвиг канала ≈ 19 из 255: глазом видно, нулём не бывает.
    assert.ok(
      channelDelta(painted, backdrop) >= 15,
      `вуаль не сдвигает фон: ${painted.join(',')} против ${backdrop.join(',')}`,
    );
    // Мутация «источник цвета — сама подложка»: тождественный композит, дельта 0.
    const tautology = compositeOver(backdrop, alpha, backdrop);
    assert.equal(channelDelta(tautology, backdrop), 0, 'вуаль цвета подложки обязана быть невидимой');
  });

  it('тинт карты лежит поверх картинки и меняет её пиксели', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', tint: null, in_layer: false });
    const { rgb: veil, alpha } = parseTint(root.vars.get(WALLPAPER_TINT_VAR) ?? '');
    // Средняя точка светлой картинки (avg_luminance 0.95) ≈ rgb(247, 247, 247).
    const picture: [number, number, number] = [247, 247, 247];
    const painted = compositeOver(veil, alpha, picture);
    assert.ok(
      channelDelta(painted, picture) >= 40,
      `тинт не виден над картинкой: ${painted.join(',')} против ${picture.join(',')}`,
    );
  });

  it('основа: тинт — цвет фона темы (без исходного цвета пользователя)', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', tint: null, in_layer: false });
    assert.equal(root.vars.get(WALLPAPER_TINT_VAR), 'rgba(14, 17, 22, 0.3)');
  });
});

describe('applyWallpaperState: картинки нет', () => {
  it('снимает переменные и атрибут — холст возвращается к цвету и сетке', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', in_layer: false });
    applyWallpaperState(root, { status: 'none' }, { color: '#0e1116', in_layer: false });
    assert.equal(root.vars.has(WALLPAPER_IMAGE_VAR), false);
    assert.equal(root.vars.has(WALLPAPER_TINT_VAR), false);
    assert.equal(root.vars.has(WALLPAPER_SCREEN_TINT_VAR), false, 'фон экранов — обычный');
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false, 'базовое правило с сеткой активно');
  });
});

describe('readWallpaperBase: основа — тема, слой — слоя', () => {
  it('без --layer-bg берётся --bg темы', () => {
    const values: Record<string, string> = { '--bg': '#0e1116' };
    const base = readWallpaperBase((name) => values[name] ?? '');
    assert.deepEqual(base, { color: '#0e1116', in_layer: false });
  });

  it('--layer-bg слоя важнее темы (тинт — цвет фона слоя)', () => {
    const values: Record<string, string> = { '--bg': '#0e1116', '--layer-bg': '#191327' };
    const base = readWallpaperBase((name) => values[name] ?? '');
    assert.deepEqual(base, { color: '#191327', in_layer: true });
  });

  it('токены не прочитаны — color null (тинт не ставится, картинка показывается)', () => {
    const base = readWallpaperBase(() => '');
    assert.deepEqual(base, { color: null, in_layer: false });
  });
});

// ---------------------------------------------------------------------------
// Геометрия подложки: плекс минус док редактора (ошибка 45d0bbbc)
// ---------------------------------------------------------------------------

/** Тело CSS-правила по точному селектору (в теле нет вложенных фигурных скобок). */
function cssRuleBody(css: string, selector: string): string | null {
  const at = css.indexOf(selector);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  if (open < 0 || close < 0) return null;
  return css.slice(open + 1, close);
}

/**
 * Нарушения геометрии подложки холста (ошибка 45d0bbbc, ревизия требований
 * e6d586d3 / элемента ef8112b0 от 2026-12-02):
 *   • слой картинки не привязан к вьюпорту (`background-attachment: fixed`):
 *     при fixed cover считается от ОКНА, а не от видимой области плекса, и не
 *     пересчитывается при переносе/скрытии редактора и смене его размера;
 *   • картинка заполняет коробку холста по `cover` с центрированием.
 */
export function plexGeometryProblems(css: string): string[] {
  const problems: string[] = [];
  const body = cssRuleBody(css, ":root[data-canvas-wallpaper='on'] .canvas");
  if (body === null) {
    problems.push("нет правила :root[data-canvas-wallpaper='on'] .canvas");
    return problems;
  }
  const background = /background\s*:\s*([^;]+);/.exec(body)?.[1] ?? '';
  if (background === '') {
    problems.push('фон с картинкой: нет объявления background');
    return problems;
  }
  if (!background.includes('var(--canvas-wallpaper-image)')) {
    problems.push('фон с картинкой не показывает --canvas-wallpaper-image');
  }
  if (/\bfixed\b/.test(background)) {
    problems.push(
      'слой картинки привязан к вьюпорту (fixed): cover не считается от плекса ' +
        'и не пересчитывается при изменениях раскладки редактора (ошибка 45d0bbbc)',
    );
  }
  if (!/center\s*\/\s*cover\s+no-repeat/.test(background)) {
    problems.push('картинка не заполняет коробку холста по center / cover');
  }
  return problems;
}

describe('геометрия подложки: плекс минус док редактора (ошибка 45d0bbbc)', () => {
  const canvasCss = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'canvas.css'),
    'utf8',
  );

  it('картинка живёт на коробке холста: cover от плекса, без привязки к вьюпорту', () => {
    const problems = plexGeometryProblems(canvasCss);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('сторож краснеет на возврате background-attachment: fixed', () => {
    const withFixed = canvasCss.replace(
      'var(--canvas-wallpaper-image) center / cover no-repeat,',
      'var(--canvas-wallpaper-image) center / cover no-repeat fixed,',
    );
    assert.notEqual(withFixed, canvasCss, 'мутация «вернули fixed» не применилась');
    assert.ok(
      plexGeometryProblems(withFixed).some((p) => p.includes('привязан к вьюпорту')),
      'возврат fixed обязан краснить — иначе cover снова считается от окна',
    );
  });
});
