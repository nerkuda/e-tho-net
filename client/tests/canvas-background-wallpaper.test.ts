/**
 * Фон карты мыслей: применение к корню документа и выбор эффективного
 * варианта (задача ad682693, 0.17.3).
 *
 * Проверяется:
 *  • `applyCanvasColorState` ставит `--canvas-color-backdrop` и
 *    `data-canvas-color='on'`, снимая подложку картинки, её тинты (в том
 *    числе лёгкий тинт прочих экранов — в цветовом варианте экраны не
 *    тонируются); `null` снимает цветовой фон;
 *  • `applyWallpaperState` в свою очередь снимает цветовой фон — состояния
 *    взаимоисключающие;
 *  • `refreshWallpaperBackdrop` выбирает картинку/цвет/штатный фон по
 *    настройке и наличию файла: legacy при отсутствии настройки, `image` без
 *    файла и повреждённая настройка дают штатный фон, переключение вариантов
 *    не теряет файл картинки.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { CanvasBackgroundSetting } from '@etn/shared';

import {
  CANVAS_COLOR_ATTR,
  CANVAS_COLOR_BACKDROP_VAR,
  WALLPAPER_ATTR,
  WALLPAPER_IMAGE_VAR,
  WALLPAPER_SCREEN_TINT_VAR,
  WALLPAPER_TINT_VAR,
  applyCanvasColorState,
  applyWallpaperState,
  refreshWallpaperBackdrop,
  resetWallpaperBackdrop,
  type WallpaperRootTarget,
} from '../src/renderer/canvas/wallpaper.js';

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

const COLOR_SETTING: CanvasBackgroundSetting = {
  variant: 'color',
  top: '#112233',
  middle: '#445566',
  bottom: '#778899',
  angle: 45,
};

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

describe('applyCanvasColorState: цветовой фон взаимоисключающ с картинкой', () => {
  it('ставит градиент и атрибут цвета, снимая картинку, тинт карты и тинт экранов', () => {
    const root = fakeRoot();
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', in_layer: false });
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');

    applyCanvasColorState(root, COLOR_SETTING);
    assert.equal(
      root.vars.get(CANVAS_COLOR_BACKDROP_VAR),
      'linear-gradient(calc(180deg + 45deg), #112233 16.67%, #445566 50%, #778899 83.33%)',
    );
    assert.equal(root.attrs.get(CANVAS_COLOR_ATTR), 'on');
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false, 'атрибут картинки снят');
    assert.equal(root.vars.has(WALLPAPER_IMAGE_VAR), false, 'url картинки снят');
    assert.equal(root.vars.has(WALLPAPER_TINT_VAR), false, 'тинт карты снят');
    assert.equal(
      root.vars.has(WALLPAPER_SCREEN_TINT_VAR),
      false,
      'в цветовом варианте прочие экраны не тонируются',
    );
  });

  it('null снимает цветовой фон, оставляя корень чистым', () => {
    const root = fakeRoot();
    applyCanvasColorState(root, COLOR_SETTING);
    applyCanvasColorState(root, null);
    assert.equal(root.vars.has(CANVAS_COLOR_BACKDROP_VAR), false);
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false);
  });

  it('картинка после цвета снимает цветовой фон', () => {
    const root = fakeRoot();
    applyCanvasColorState(root, COLOR_SETTING);
    applyWallpaperState(root, OK_STATE, { color: '#0e1116', in_layer: false });
    assert.equal(root.vars.has(CANVAS_COLOR_BACKDROP_VAR), false);
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');
    assert.ok(root.vars.get(WALLPAPER_IMAGE_VAR)?.includes('data:image/jpeg;base64,AQID'));
  });
});

describe('refreshWallpaperBackdrop: выбор эффективного фона по настройке', () => {
  const root = fakeRoot();
  const themeVars = new Map<string, string>([
    ['--bg', '#0e1116'],
    ['--surface', '#1a1f28'],
    ['--surface-2', '#252b36'],
  ]);
  let currentWallpaper: any = { status: 'none' };

  beforeEach(async () => {
    root.vars.clear();
    root.attrs.clear();
    (globalThis as any).document = { documentElement: root };
    (globalThis as any).getComputedStyle = () => ({
      getPropertyValue: (name: string) => themeVars.get(name) ?? '',
    });
    (globalThis as any).window = {
      etn: {
        me: {
          getWallpaper: async () => currentWallpaper,
        },
      },
    };
    const { store } = await import('../src/renderer/state.js');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    wallpaperState.resetWallpaperState();
    resetWallpaperBackdrop();
    store.update({
      networkId: 'n-1',
      theme: 'dark',
      layers: [],
      currentLayer: null,
      canvasBackground: { status: 'absent' },
    } as any);
  });

  it('без настройки и с картинкой — legacy image; смена на цвет скрывает картинку, файл остаётся', async () => {
    const { store } = await import('../src/renderer/state.js');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    currentWallpaper = OK_STATE;
    await wallpaperState.refreshWallpaper();

    refreshWallpaperBackdrop();
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.equal(root.vars.has(WALLPAPER_SCREEN_TINT_VAR), true);

    store.update({ canvasBackground: { status: 'ok', value: COLOR_SETTING } } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.get(CANVAS_COLOR_ATTR), 'on');
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false);
    assert.equal(root.vars.has(WALLPAPER_SCREEN_TINT_VAR), false);
    assert.equal(wallpaperState.getWallpaperState().status, 'ok', 'файл картинки не тронут');

    // Возврат к варианту image показывает тот же файл (без перезагрузки).
    store.update({
      canvasBackground: { status: 'ok', value: { ...COLOR_SETTING, variant: 'image', angle: 0 } },
    } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.get(WALLPAPER_ATTR), 'on');
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.ok(root.vars.get(WALLPAPER_IMAGE_VAR)?.includes('data:image/jpeg;base64,AQID'));
  });

  it('явный none при картинке — штатный фон, не удаление файла', async () => {
    const { store } = await import('../src/renderer/state.js');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    currentWallpaper = OK_STATE;
    await wallpaperState.refreshWallpaper();
    store.update({
      canvasBackground: { status: 'ok', value: { ...COLOR_SETTING, variant: 'none' } },
    } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false);
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.equal(root.vars.has(WALLPAPER_IMAGE_VAR), false);
    assert.equal(wallpaperState.getWallpaperState().status, 'ok', 'файл остался у пары');
  });

  it('image без файла и повреждённая настройка — штатный фон', async () => {
    const { store } = await import('../src/renderer/state.js');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    currentWallpaper = { status: 'none' };
    await wallpaperState.refreshWallpaper();
    store.update({
      canvasBackground: { status: 'ok', value: { ...COLOR_SETTING, variant: 'image' } },
    } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false);
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);

    // Повреждённая настройка скрывает и файл (фолбэк к none).
    currentWallpaper = OK_STATE;
    await wallpaperState.refreshWallpaper();
    store.update({ canvasBackground: { status: 'invalid' } } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.has(WALLPAPER_ATTR), false);
    assert.equal(root.attrs.has(CANVAS_COLOR_ATTR), false);
    assert.equal(root.vars.has(WALLPAPER_IMAGE_VAR), false);
  });

  it('цвет без файла рисуется градиентом; смена угла/цветов обновляет переменную', async () => {
    const { store } = await import('../src/renderer/state.js');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    currentWallpaper = { status: 'none' };
    await wallpaperState.refreshWallpaper();
    store.update({ canvasBackground: { status: 'ok', value: COLOR_SETTING } } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.attrs.get(CANVAS_COLOR_ATTR), 'on');
    assert.equal(
      root.vars.get(CANVAS_COLOR_BACKDROP_VAR),
      'linear-gradient(calc(180deg + 45deg), #112233 16.67%, #445566 50%, #778899 83.33%)',
    );

    store.update({
      canvasBackground: {
        status: 'ok',
        value: { ...COLOR_SETTING, top: '#000000', angle: -30 },
      },
    } as any);
    refreshWallpaperBackdrop();
    assert.equal(
      root.vars.get(CANVAS_COLOR_BACKDROP_VAR),
      'linear-gradient(calc(180deg - 30deg), #000000 16.67%, #445566 50%, #778899 83.33%)',
    );

    // Все три цвета равны — сплошной цвет.
    store.update({
      canvasBackground: {
        status: 'ok',
        value: { ...COLOR_SETTING, top: '#123456', middle: '#123456', bottom: '#123456' },
      },
    } as any);
    refreshWallpaperBackdrop();
    assert.equal(root.vars.get(CANVAS_COLOR_BACKDROP_VAR), '#123456');
  });
});
