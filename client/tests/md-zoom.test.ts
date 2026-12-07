/**
 * Unit tests of the markdown zoom helpers (M9). Чистые функции — без DOM;
 * уведомление о смене кегля проверяется на минимальном фейке документа.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMdZoom,
  clampMdZoom,
  MD_ZOOM_MAX,
  MD_ZOOM_MIN,
  parseMdZoom,
  zoomByWheel,
} from '../src/renderer/editor/md-zoom.js';

/** Минимальный фейк документа: запоминает значение и отправленные события. */
function installFakeDocument(): { value: string[]; events: string[] } {
  const state = { value: [] as string[], events: [] as string[] };
  (globalThis as unknown as { document: unknown }).document = {
    documentElement: {
      style: {
        setProperty: (name: string, value: string) => {
          state.value.push(`${name}=${value}`);
        },
      },
    },
    dispatchEvent: (event: { type: string }) => {
      state.events.push(event.type);
      return true;
    },
  };
  return state;
}

test('parseMdZoom: валидные значения, мусор и пустота → 1', () => {
  assert.equal(parseMdZoom('1.5'), 1.5);
  assert.equal(parseMdZoom('2'), 2);
  assert.equal(parseMdZoom(null), 1);
  assert.equal(parseMdZoom(''), 1);
  assert.equal(parseMdZoom('abc'), 1);
  assert.equal(parseMdZoom('0'), 1, 'ноль недопустим');
});

test('clampMdZoom: диапазон 0.5–2.5', () => {
  assert.equal(clampMdZoom(0.2), MD_ZOOM_MIN);
  assert.equal(clampMdZoom(9), MD_ZOOM_MAX);
  assert.equal(clampMdZoom(1.3), 1.3);
});

test('zoomByWheel: вверх увеличивает, вниз уменьшает, без выхода за границы', () => {
  const grown = zoomByWheel(1, -120);
  const shrunk = zoomByWheel(1, 120);
  assert.ok(grown > 1, 'deltaY<0 — увеличение');
  assert.ok(shrunk < 1, 'deltaY>0 — уменьшение');
  assert.equal(zoomByWheel(MD_ZOOM_MAX, -120), MD_ZOOM_MAX);
  assert.equal(zoomByWheel(MD_ZOOM_MIN, 120), MD_ZOOM_MIN);
});

test('applyMdZoom: ставит переменную и уведомляет о смене кегля (bd8c04c7)', () => {
  const doc = installFakeDocument();
  applyMdZoom(1.1);
  assert.deepEqual(doc.value, ['--md-font-size=14px'], 'значение кегля применено');
  assert.deepEqual(
    doc.events,
    ['etn:md-font-size-changed'],
    'слушатели получают повод пересчитать позиции от старой раскладки',
  );
  delete (globalThis as unknown as { document?: unknown }).document;
});
