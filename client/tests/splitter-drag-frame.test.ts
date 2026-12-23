/**
 * Жизненный цикл pointer-драга общего сплиттера `lib/ui/splitter` (ошибка
 * e47ed4f3, класс a869edd7): живое применение объединяется по кадрам
 * (`requestAnimationFrame`), отпускание сбрасывает отложенное значение до
 * коммита (скачка при отпускании нет), потеря захвата указателя
 * (`lostpointercapture`) завершает драг ровно один раз, а без
 * `requestAnimationFrame` метрика применяется синхронно.
 *
 * Тесты держат ветки объединения по кадрам и завершения драга: иначе
 * мутация «применять на каждом движении» или «не завершать драг при потере
 * захвата» осталась бы незамеченной.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import * as keymap from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';

beforeEach(() => keymap.keymapInternals.reset());

function shimDom(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<string, unknown>;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

interface FrameQueue {
  request(callback: () => void): number;
  cancel(id: number): void;
  flush(): void;
  pending(): number;
}

function installRafQueue(): FrameQueue {
  let nextId = 1;
  const callbacks = new Map<number, () => void>();
  (globalThis as any).requestAnimationFrame = (callback: () => void): number => {
    const id = nextId;
    nextId += 1;
    callbacks.set(id, callback);
    return id;
  };
  (globalThis as any).cancelAnimationFrame = (id: number): void => {
    callbacks.delete(id);
  };
  return {
    request: (callback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    },
    cancel: (id) => {
      callbacks.delete(id);
    },
    flush: () => {
      const batch = [...callbacks.entries()];
      callbacks.clear();
      for (const [, callback] of batch) callback();
    },
    pending: () => callbacks.size,
  };
}

interface Harness {
  element: ShimElement;
  applied: number[];
  commits: Array<{ value: number; moved: boolean }>;
  event(type: string, y: number): void;
}

async function harness(): Promise<Harness> {
  shimDom();
  const mod = await import('../src/renderer/lib/ui/splitter.js');
  const element = new ShimElement('div');
  (element as any).setPointerCapture = (): void => undefined;
  (element as any).releasePointerCapture = (): void => undefined;
  const applied: number[] = [];
  const commits: Array<{ value: number; moved: boolean }> = [];
  mod.wireSplitter(element as unknown as HTMLElement, {
    ariaLabel: 'test',
    plan: () => ({ axis: 'y', start: 100, min: 0, max: 1000 }),
    apply: (value) => {
      applied.push(value);
    },
    commit: (value, _plan, moved) => {
      commits.push({ value, moved });
    },
  });
  return {
    element,
    applied,
    commits,
    event(type: string, y: number): void {
      const base = {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        preventDefault: () => undefined,
      };
      element.emit(type, {
        ...base,
        buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
        clientX: 10,
        clientY: y,
      });
    },
  };
}

describe('splitter: объединение живого применения по кадрам', () => {
  it('несколько pointermove до кадра применяют одно последнее значение', async () => {
    const frames = installRafQueue();
    const h = await harness();
    h.event('pointerdown', 100);
    h.event('pointermove', 110);
    h.event('pointermove', 125);
    h.event('pointermove', 140);
    assert.deepEqual(h.applied, [], 'до кадра apply не вызывается');
    assert.equal(frames.pending(), 1, 'запланирован один кадр');
    frames.flush();
    assert.deepEqual(h.applied, [140], 'кадр применяет последнее значение один раз');
    h.event('pointerup', 140);
    assert.deepEqual(h.commits, [{ value: 140, moved: true }]);
    assert.equal(h.element.classList.contains('dragging'), false);
  });

  it('отпускание сбрасывает отложенный кадр до коммита: скачка нет', async () => {
    const frames = installRafQueue();
    const h = await harness();
    h.event('pointerdown', 100);
    h.event('pointermove', 130);
    assert.deepEqual(h.applied, []);
    h.event('pointerup', 130);
    assert.deepEqual(h.applied, [130], 'отложенное значение применено перед коммитом');
    assert.deepEqual(h.commits, [{ value: 130, moved: true }]);
    assert.equal(frames.pending(), 0, 'запланированный кадр отменён');
    frames.flush();
    assert.deepEqual(h.applied, [130], 'повторного применения после коммита нет');
  });

  it('без requestAnimationFrame метрика применяется синхронно', async () => {
    const h = await harness();
    delete (globalThis as any).requestAnimationFrame;
    h.event('pointerdown', 100);
    h.event('pointermove', 120);
    assert.deepEqual(h.applied, [120], 'фолбэк применяет значение сразу');
    h.event('pointerup', 120);
    assert.deepEqual(h.commits, [{ value: 120, moved: true }]);
  });

  it('синхронная заглушка requestAnimationFrame не оставляет висящий id', async () => {
    const h = await harness();
    (globalThis as any).requestAnimationFrame = (callback: () => void): number => {
      callback();
      return 0;
    };
    h.event('pointerdown', 100);
    h.event('pointermove', 110);
    h.event('pointermove', 120);
    assert.deepEqual(h.applied, [110, 120], 'каждый кадр применяется синхронно');
    h.event('pointerup', 120);
    assert.deepEqual(h.commits, [{ value: 120, moved: true }]);
  });
});

describe('splitter: потеря захвата указателя', () => {
  it('lostpointercapture завершает драг и коммитит ровно один раз', async () => {
    installRafQueue();
    const h = await harness();
    h.event('pointerdown', 100);
    h.event('pointermove', 150);
    h.event('lostpointercapture', 150);
    assert.deepEqual(h.applied, [150], 'отложенное значение применено до коммита');
    assert.deepEqual(h.commits, [{ value: 150, moved: true }]);
    assert.equal(h.element.classList.contains('dragging'), false, 'класс dragging снят');
    assert.equal(
      (h.element.listeners['pointermove'] ?? []).length,
      0,
      'слушатели движения сняты',
    );
    // Последующий pointerup не коммитит повторно.
    h.event('pointerup', 150);
    assert.equal(h.commits.length, 1, 'повторного коммита нет');
  });

  it('клик без движения (pointerdown + pointerup) не считается драгом', async () => {
    const frames = installRafQueue();
    const h = await harness();
    h.event('pointerdown', 100);
    h.event('pointerup', 100);
    assert.deepEqual(h.applied, []);
    assert.deepEqual(h.commits, [{ value: 100, moved: false }]);
    assert.equal(frames.pending(), 0);
  });
});
