/**
 * Фактическая проводка внешних drop-целей холста (регресс ошибки 86939577).
 *
 * Прежний `canvas-external-drop-forbidden.test.ts` зовёт
 * `wireZoneExternalDrops` напрямую, поэтому удаление зоны соседей ИЗ ВЫЗОВА
 * (`canvas.ts: mountCanvas` → `wireZoneExternalDrops({ parents, siblings,
 * children })`) он не ловит: сама функция остаётся верной, но на живом холсте
 * зона соседей перестаёт быть запрещённой целью. Мутация «убрать
 * `siblings: zoneSiblings` из аргументов» оставляла прежний файл зелёным
 * (6/6 pass).
 *
 * Здесь монтируется РЕАЛЬНЫЙ `mountCanvas` в DOM-шим и проверяется следствие
 * проводки: `dragover` на зоне соседей помечает запрет (`drop-forbidden`,
 * `dropEffect = 'none'`), а на зонах родителей и потомков — разрешённую цель
 * (`drag-over`, `preventDefault`). Убранная из вызова зона соседей краснит
 * первый кейс (обработчика нет или mount падает), перепутанная зона — тоже
 * (у соседей появляется `drag-over` вместо `drop-forbidden`).
 *
 * Входит в обычный прогон `npm -w @etn/client test`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

import { store } from '../src/renderer/state.js';
import { ShimElement } from './dom-shim.js';

type CanvasModule = typeof import('../src/renderer/canvas/canvas.js');

let canvas: CanvasModule;

const NETWORK_ID = '00000000-0000-4000-8000-000000000001';

/** Классы проводки (add-dialog.ts) и стили (canvas.css). */
const ALLOWED_CLASS = 'drag-over';
const FORBIDDEN_CLASS = 'drop-forbidden';

/** Последний смонтированный хост — `document.querySelector('.canvas-host')`. */
let currentHost: ShimElement | null = null;

/** Минимальный etn-фасад: mountCanvas без фокуса только подгружает состояние полосы. */
function installFakeApi(): unknown {
  return {
    ui: {
      getState: async () => null,
      setState: async () => undefined,
    },
    thoughts: {
      get: async () => ({ meta: { views: [] } }),
      resolve: async () => [],
      neighborsPage: async () => ({ total: 0, items: [] }),
    },
    thoughtTypeViews: {
      list: async () => ({ data: [], meta: { effective: [] } }),
      run: async () => ({
        data: [],
        meta: { total: 0, limit: 50, offset: 0, directions: {}, unresolved: [] },
      }),
    },
    thoughtCustomViews: {
      list: async () => ({ data: [], meta: { effective: [] } }),
    },
    comments: { list: async () => [] },
    attachments: { list: async () => [] },
    propertyRegistry: { list: async () => [] },
    structures: { edges: async () => [] },
  };
}

/** Ставит fake-`etn` и в `globalThis`, и в `window` (façade читает `window.etn`). */
function installEtn(): void {
  const api = installFakeApi();
  (globalThis as any).etn = api;
  const w = (globalThis as any).window as { etn?: unknown } | undefined;
  if (w !== undefined) w.etn = api;
}

function installGlobals(): void {
  const documentElement = new ShimElement('html');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement,
    body: new ShimElement('body'),
    querySelector: (sel: string) => (sel === '.canvas-host' ? currentHost : null),
    querySelectorAll: () => [] as ShimElement[],
    elementFromPoint: () => null,
  };
  const raf = (cb: (t: number) => void): ReturnType<typeof setTimeout> =>
    setTimeout(() => cb(Date.now()), 0);
  (globalThis as any).requestAnimationFrame = raf;
  (globalThis as any).getComputedStyle = (elx: { style: unknown }) => elx.style;
  (globalThis as any).window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getComputedStyle: (elx: { style: unknown }) => elx.style,
    matchMedia: () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    requestAnimationFrame: raf,
    setTimeout: (cb: (...a: unknown[]) => void, ms?: number) => setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

function makeHost(): ShimElement {
  const host = new ShimElement('section', 'canvas-host');
  currentHost = host;
  return host;
}

/** Зона холста по направлению: `mountCanvas` собирает `.zone.zone-<dir>`. */
function zone(host: ShimElement, dir: 'parents' | 'siblings' | 'children'): ShimElement {
  const found = host.querySelectorAll(`.zone-${dir}`)[0];
  assert.ok(found !== undefined, `холст собрал зону ${dir}`);
  return found;
}

/** Синтетический `dragover` с переносимым объектом, как у внешнего файла/ссылки. */
function dragOver(target: ShimElement): { prevented: boolean; dropEffect: string } {
  const dataTransfer = { dropEffect: 'copy' };
  const state = { prevented: false, dropEffect: 'copy' };
  target.emit('dragover', {
    dataTransfer,
    preventDefault: () => {
      state.prevented = true;
    },
  });
  state.dropEffect = dataTransfer.dropEffect;
  return state;
}

before(async () => {
  installGlobals();
  installEtn();
  canvas = await import('../src/renderer/canvas/canvas.js');
});

beforeEach(() => {
  installEtn();
  store.update({ networkId: NETWORK_ID, focus: null });
});

describe('проводка внешних drop-целей из mountCanvas (ошибка 86939577)', () => {
  it('зона соседей — запрещённая цель: dragover помечает запрет и гасит dropEffect', () => {
    const host = makeHost();
    const dispose = canvas.mountCanvas(host as unknown as HTMLElement);
    try {
      const siblings = zone(host, 'siblings');
      const state = dragOver(siblings);
      assert.equal(
        siblings.classList.contains(FORBIDDEN_CLASS),
        true,
        'dragover на зоне соседей обязан пометить запрет (зона передана в проводку)',
      );
      assert.equal(siblings.classList.contains(ALLOWED_CLASS), false, 'соседи не разрешённая цель');
      assert.equal(state.dropEffect, 'none', 'курсор drop — «нельзя»');
      assert.equal(state.prevented, false, 'запрещённая зона не принимает drop');

      siblings.emit('dragleave', {});
      assert.equal(
        siblings.classList.contains(FORBIDDEN_CLASS),
        false,
        'dragleave снимает пометку запрета',
      );
    } finally {
      dispose();
    }
  });

  it('зоны родителей и потомков — разрешённые цели: dragover принимает drop', () => {
    const host = makeHost();
    const dispose = canvas.mountCanvas(host as unknown as HTMLElement);
    try {
      for (const dir of ['parents', 'children'] as const) {
        const target = zone(host, dir);
        const state = dragOver(target);
        assert.equal(
          target.classList.contains(ALLOWED_CLASS),
          true,
          `зона ${dir} обязана принимать внешний drop`,
        );
        assert.equal(target.classList.contains(FORBIDDEN_CLASS), false, `зона ${dir} не запрещена`);
        assert.equal(state.prevented, true, `зона ${dir} разрешает drop (preventDefault)`);

        target.emit('dragleave', {});
        assert.equal(
          target.classList.contains(ALLOWED_CLASS),
          false,
          `dragleave снимает пометку зоны ${dir}`,
        );
      }
    } finally {
      dispose();
    }
  });
});
