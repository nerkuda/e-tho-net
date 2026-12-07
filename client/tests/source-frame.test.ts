/**
 * Юнит-тесты рамки области-источника (задача b6f37215, ADR «Рамка
 * области-источника палитры команд»).
 *
 * Проверяются: чистая геометрия `sourceFrameRect` (нет контейнера / отсоединён /
 * нулевой прямоугольник — `null`), наложение прямоугольника на слой, скрытие
 * невидимой области, пересчёт по `resize` окна и снятие наблюдения с элементом.
 * Интеграция с палитрой и каркасом диалога — `command-palette.test.ts`.
 *
 * DOM — общий шим (`./dom-shim.js`), как у остальных клиентских тестов.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/**
 * Окружение теста: документ с `body`, окно со списком слушателей (продукт
 * снимает `resize` при удалении рамки). Модуль под тестом импортируется ниже,
 * после установки глобалей.
 */
function installShim(): void {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    body,
    activeElement: body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const listeners: Array<{ type: string; fn: () => void }> = [];
  (globalThis as any).__resizeListeners = listeners;
  (globalThis as any).window = {
    addEventListener: (type: string, fn: () => void) => {
      listeners.push({ type, fn });
    },
    removeEventListener: (type: string, fn: () => void) => {
      const index = listeners.findIndex((listener) => listener.type === type && listener.fn === fn);
      if (index >= 0) listeners.splice(index, 1);
    },
  };
  (globalThis as any).HTMLElement = ShimElement;
}

installShim();

const { SOURCE_FRAME_CLASS, mountSourceFrame, sourceFrameRect } = await import(
  '../src/renderer/lib/ui/source-frame.js'
);

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Контейнер с заданным прямоугольником, подключённый к документу. */
function host(rect: { left: number; top: number; width: number; height: number }): ShimElement {
  const node = new ShimElement('div', 'view-host');
  node.rect = {
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
  };
  body().append(node);
  return node;
}

/** Разбудить ближайший `resize`-наблюдатель (как событие окна в живом клиенте). */
function fireResize(): void {
  for (const listener of [...((globalThis as any).__resizeListeners as Array<{ fn: () => void }>)]) {
    listener.fn();
  }
}

beforeEach(() => {
  installShim();
});

describe('sourceFrameRect: видимая область и её прямоугольник (b6f37215)', () => {
  it('контейнер не задан или отсоединён — рамки нет', () => {
    assert.equal(sourceFrameRect(null), null);
    const node = new ShimElement('div');
    node.isConnected = false;
    assert.equal(sourceFrameRect(node as unknown as HTMLElement), null);
  });

  it('нулевой прямоугольник скрытого контейнера — рамки нет', () => {
    const hidden = host({ left: 0, top: 0, width: 0, height: 0 });
    assert.equal(sourceFrameRect(hidden as unknown as HTMLElement), null);
  });

  it('прямоугольник видимого контейнера снимается из window-координат', () => {
    const visible = host({ left: 12, top: 34, width: 560, height: 320 });
    assert.deepEqual(sourceFrameRect(visible as unknown as HTMLElement), {
      left: 12,
      top: 34,
      width: 560,
      height: 320,
    });
  });
});

describe('mountSourceFrame: слой, геометрия и жизненный цикл (b6f37215)', () => {
  it('слой получает класс, прямоугольник контейнера и слушает resize окна', () => {
    const target = host({ left: 10, top: 20, width: 300, height: 200 });
    const frame = mountSourceFrame(target as unknown as HTMLElement);

    assert.equal(frame.element.className, SOURCE_FRAME_CLASS, 'декоративный класс дизайн-системы');
    assert.equal(frame.element.style.left, '10px');
    assert.equal(frame.element.style.top, '20px');
    assert.equal(frame.element.style.width, '300px');
    assert.equal(frame.element.style.height, '200px');
    assert.equal(frame.element.hidden, false);
    assert.equal(
      ((globalThis as any).__resizeListeners as unknown[]).length,
      1,
      'наблюдение за размером окна подключено',
    );
  });

  it('пересчёт по resize: контейнер сдвинулся — слой за ним', () => {
    const target = host({ left: 10, top: 20, width: 300, height: 200 });
    const frame = mountSourceFrame(target as unknown as HTMLElement);
    target.rect = { left: 50, top: 60, right: 450, bottom: 360, width: 400, height: 300 };

    fireResize();

    assert.equal(frame.element.style.left, '50px');
    assert.equal(frame.element.style.width, '400px');
    assert.equal(frame.element.style.height, '300px');
  });

  it('скрытый контейнер прячет слой, возвращённый — показывает', () => {
    const target = host({ left: 10, top: 20, width: 300, height: 200 });
    const frame = mountSourceFrame(target as unknown as HTMLElement);
    const visibleRect = target.rect;

    target.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    fireResize();
    assert.equal(frame.element.hidden, true, 'невидимая область — слоя не видно');

    target.rect = visibleRect;
    fireResize();
    assert.equal(frame.element.hidden, false, 'область вернулась — рамка снова видна');
  });

  it('remove снимает элемент и слушатель; повторный вызов — no-op', () => {
    const target = host({ left: 10, top: 20, width: 300, height: 200 });
    const frame = mountSourceFrame(target as unknown as HTMLElement);
    // Продукт типизирует слой как HTMLElement; в шиме это ShimElement.
    const element = frame.element as unknown as ShimElement;
    body().append(element);

    frame.remove();

    assert.equal(element.parent, null, 'слой снят с подложки');
    assert.equal(
      ((globalThis as any).__resizeListeners as unknown[]).length,
      0,
      'наблюдение за окном отпущено',
    );
    frame.remove();
    assert.equal((globalThis as any).__resizeListeners.length, 0, 'повторное снятие безопасно');
  });
});
