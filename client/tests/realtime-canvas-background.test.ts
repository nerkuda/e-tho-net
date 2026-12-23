/**
 * Realtime-путь настройки фона карты мыслей (задача ad682693, 0.17.3):
 * событие `user-preference.updated` с ключом `canvas_background` от другого
 * клиента того же пользователя разбирается небросающе и обновляет
 * `store.state.canvasBackground`; чужая сеть и чужие ключи не трогают срез.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

function shimDom(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

function preferenceEvent(
  networkId: string,
  key: string,
  value: unknown,
): Record<string, unknown> {
  return {
    type: 'user-preference.updated',
    seq: 1,
    ts: '2026-01-01T00:00:00.000Z',
    actor: { user_id: 'u2', client_id: 'c2' },
    audience: 'user',
    network_id: networkId,
    layer_id: 'base',
    data: { key, value },
    meta: { version: 1 },
  };
}

describe('realtime canvas_background: настройка другого клиента доходит до store', () => {
  it('валидное нормализуется, дробный угол/повреждённое — invalid, null — absent, чужая сеть/ключ игнорируются', async () => {
    shimDom();
    (globalThis as any).window.etn = {
      ui: { setState: async () => undefined, getState: async () => null },
      types: { listThoughtTypes: async () => [], listLinkTypes: async () => [] },
      thoughts: { focus: async () => null },
    };
    const { store } = await import('../src/renderer/state.js');
    const { applyDerivedRealtime } = await import('../src/renderer/realtime-effects.js');

    store.update({
      networkId: 'n1',
      canvasBackground: { status: 'absent' },
    } as any);

    applyDerivedRealtime(
      preferenceEvent('n1', 'canvas_background', {
        variant: 'color',
        top: '#AABBCC',
        middle: '#DdeeFf',
        bottom: '#001122',
        angle: 45,
      }) as any,
    );
    assert.deepEqual(store.state.canvasBackground, {
      status: 'ok',
      value: {
        variant: 'color',
        top: '#aabbcc',
        middle: '#ddeeff',
        bottom: '#001122',
        angle: 45,
      },
    });

    // Повреждённое значение не бросает и даёт безопасный фолбэк `invalid`.
    applyDerivedRealtime(
      preferenceEvent('n1', 'canvas_background', {
        variant: 'color',
        top: 'red',
        middle: '#000000',
        bottom: '#000000',
        angle: 0,
      }) as any,
    );
    assert.deepEqual(store.state.canvasBackground, { status: 'invalid' });

    // Дробный угол тоже невалиден: сервер принимает только целое −90…+90.
    applyDerivedRealtime(
      preferenceEvent('n1', 'canvas_background', {
        variant: 'color',
        top: '#f4f6fb',
        middle: '#e9eef7',
        bottom: '#dde5f0',
        angle: 45.5,
      }) as any,
    );
    assert.deepEqual(store.state.canvasBackground, { status: 'invalid' });

    // Событие чужой сети не меняет настройку активной.
    applyDerivedRealtime(
      preferenceEvent('n2', 'canvas_background', {
        variant: 'none',
        top: '#000000',
        middle: '#000000',
        bottom: '#000000',
        angle: 0,
      }) as any,
    );
    assert.deepEqual(store.state.canvasBackground, { status: 'invalid' });

    // Чужой ключ предпочтения не трогает фон карты.
    applyDerivedRealtime(preferenceEvent('n1', 'show_trash', true) as any);
    assert.deepEqual(store.state.canvasBackground, { status: 'invalid' });

    // DELETE предпочтения приходит как value: null — настройки нет (legacy).
    applyDerivedRealtime(preferenceEvent('n1', 'canvas_background', null) as any);
    assert.deepEqual(store.state.canvasBackground, { status: 'absent' });
  });
});
