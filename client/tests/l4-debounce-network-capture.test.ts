/**
 * Отложенные записи L4 захватывают сеть и payload при планировании (ошибка
 * `b48d4737`, класс `ceb98de2`).
 *
 * Симптом класса: правка, отложенная debounce-таймером, читает сеть в момент
 * записи; уход `Ctrl+Tab` на другую вкладку сети раньше таймера уводит запись в
 * чужую сеть, а в своей теряет настройку. Смоук-случай — заголовок карточки
 * публикации; здесь — тот же корень у L4-настроек, которые хранятся по сети.
 *
 * Контракт:
 *  1. масштаб холста: значение и сеть фиксируются на `applyCanvasZoom`;
 *  2. геометрия панелей: полный payload и сеть — на `scheduleLayoutPersist`;
 *  3. высоты списков: карта и сеть — на `saveListClamp`, запись расщепляется
 *     на `editor_list_heights` / `chronicle_list_heights` уже по снимку;
 *  4. приватные пути редактора (вкладка, свёрнутые группы) и панели задач
 *     используют тот же писатель с захватом ключа — проверка по исходнику,
 *     поведение помощника покрыто `debounced-writer.test.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const RENDERER = resolve(import.meta.dirname, '..', 'src', 'renderer');

interface WriteCall {
  networkId: string;
  key: string;
  payload: string;
}

const writes: WriteCall[] = [];

/** Минимум глобалей: store/i18n и `window.etn.ui.setState` пишут в журнал. */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    head: new ShimElement('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => void ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, any>;
  win['document'] = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.etn = {
    ui: {
      getState: async () => null,
      setState: async (networkId: string, key: string, payload: string) => {
        writes.push({ networkId, key, payload });
      },
    },
  };
  doc.defaultView = win;
}

installShim();

const { store } = await import('../src/renderer/state.js');
const { applyCanvasZoom } = await import('../src/renderer/canvas/canvas-zoom.js');
const { scheduleLayoutPersist } = await import('../src/renderer/screens/editor-resizer.js');
const { initListClamps, saveListClamp } = await import('../src/renderer/editor/list-heights.js');

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('L4: отложенная запись несёт сеть и payload момента планирования', () => {
  it('масштаб холста уходит в сеть, где его изменили', async () => {
    writes.length = 0;
    store.update({ networkId: 'net-A', canvasZoom: 1 });
    applyCanvasZoom('in');
    // Уход Ctrl+Tab: store уже в новой сети, таймер ещё не сработал.
    store.update({ networkId: 'net-B', canvasZoom: 1 });
    await sleep(500);

    assert.deepEqual(
      writes,
      [{ networkId: 'net-A', key: 'canvas_zoom', payload: '1.05' }],
      'масштаб записан в свою сеть, чужая не получила чужое значение',
    );
  });

  it('геометрия панелей уходит в свою сеть полным снимком', async () => {
    writes.length = 0;
    store.update({
      networkId: 'net-A',
      editorW: 510,
      editorH: 310,
      selectionW: 230,
      usageW: 210,
      eventAreaW: 270,
    });
    scheduleLayoutPersist();
    store.update({
      networkId: 'net-B',
      editorW: 700,
      editorH: 400,
      selectionW: 300,
      usageW: 300,
      eventAreaW: 400,
    });
    await sleep(500);

    assert.deepEqual(
      writes.map((w) => w.networkId),
      ['net-A'],
      'запись адресована сети, где тянули сплиттер',
    );
    assert.deepEqual(JSON.parse(writes[0]?.payload ?? '{}'), {
      w: 510,
      h: 310,
      s: 230,
      u: 210,
      e: 270,
    });
  });

  it('высоты списков расщепляются по снимку момента планирования', async () => {
    writes.length = 0;
    initListClamps({});
    store.update({ networkId: 'net-A' });
    saveListClamp('props', 120);
    saveListClamp('chronicle.today', 90);
    store.update({ networkId: 'net-B' });
    await sleep(400);

    assert.deepEqual(
      writes.map((w) => [w.networkId, w.key]),
      [
        ['net-A', 'editor_list_heights'],
        ['net-A', 'chronicle_list_heights'],
      ],
      'обе части настройки записаны в сеть, где их меняли',
    );
    assert.deepEqual(JSON.parse(writes[0]?.payload ?? '{}'), { props: 120 });
    assert.deepEqual(JSON.parse(writes[1]?.payload ?? '{}'), { 'chronicle.today': 90 });
  });

  it('приватные пути планируют запись через писатель с захватом ключа', () => {
    const splitters = readFileSync(resolve(RENDERER, 'canvas', 'zone-splitters.ts'), 'utf8');
    assert.match(
      splitters,
      /persistWriter = createDebouncedWriter\(/,
      'доли зон: сеть и payload захватываются при планировании',
    );
    const editor = readFileSync(resolve(RENDERER, 'editor', 'editor.ts'), 'utf8');
    assert.match(
      editor,
      /persistActiveTabWriter = createDebouncedWriter\(/,
      'вкладка редактора: сеть захватывается при планировании',
    );
    assert.match(
      editor,
      /persistCollapsedWriter = createDebouncedWriter\(/,
      'свёрнутые группы: сеть захватывается при планировании',
    );
    const taskList = readFileSync(resolve(RENDERER, 'lib', 'ui', 'task-list.ts'), 'utf8');
    assert.match(
      taskList,
      /const networkId = requireNetworkId\(\);\s*const payload = settingsPayload\(\);/,
      'панель задач: сеть и payload снимаются до таймера, а не в нём',
    );
  });
});
