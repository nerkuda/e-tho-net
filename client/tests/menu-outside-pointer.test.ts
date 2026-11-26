/**
 * Меню закрывается по `pointerdown` вне себя (ошибка 50d57b19).
 *
 * Клик по строке свойства начинается с `pointerdown`; фасад перетаскивания
 * гасит его (`preventDefault`), и совместимый `mousedown` в Chromium после
 * этого не приходит. Обработчик «клик вне» только на `mousedown` оставлял меню
 * открытым. Здесь проверяется, что `showMenuAt` слушает и `pointerdown`.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

type MenuModule = typeof import('../src/renderer/lib/menu.js');
type Listener = (event: any) => void;

let menu: MenuModule;
let body: ShimElement;
const windowListeners = new Map<string, Set<Listener>>();

function installShim(): void {
  windowListeners.clear();
  body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = (type: string, listener: Listener): void => {
    const set = windowListeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    windowListeners.set(type, set);
  };
  win.removeEventListener = (type: string, listener: Listener): void => {
    windowListeners.get(type)?.delete(listener);
  };
}

/** Прогоняет window-capture слушатели типа события. */
function dispatchWindow(type: string, target: ShimElement): void {
  const event = { type, target, preventDefault: () => undefined };
  for (const listener of [...(windowListeners.get(type) ?? [])]) listener(event);
}

beforeEach(async () => {
  installShim();
  menu = await import('../src/renderer/lib/menu.js');
});

describe('меню: закрытие по уходу фокуса (задача c9961d7d)', () => {
  /** Ставит фокус окна на узел (как `element.focus()` в браузере). */
  function focus(element: ShimElement | null): void {
    (globalThis as any).document.activeElement = element;
  }

  it('перевод фокуса в чужой элемент окна (F6, программный focus) закрывает меню', () => {
    const trigger = new ShimElement('button');
    body.append(trigger);
    focus(trigger);
    menu.showMenuAt(10, 10, [menu.menuAction('Открыть')], { keyboard: true });
    assert.equal(menu.isMenuOpen(), true, 'меню открыто у триггера с фокусом');

    const other = new ShimElement('div');
    body.append(other);
    focus(other);
    dispatchWindow('focusin', other);

    assert.equal(menu.isMenuOpen(), false, 'уход фокуса закрывает меню');
  });

  it('фокус внутри меню и возврат фокуса на триггер меню не закрывают', () => {
    const trigger = new ShimElement('button');
    body.append(trigger);
    focus(trigger);
    const root = menu.showMenuAt(10, 10, [menu.menuAction('Открыть')], {
      keyboard: true,
    }) as unknown as ShimElement;

    const row = root.querySelector('.menu-item') as ShimElement;
    dispatchWindow('focusin', row);
    assert.equal(menu.isMenuOpen(), true, 'фокус в строке меню — не уход');

    focus(trigger);
    dispatchWindow('focusin', trigger);
    assert.equal(menu.isMenuOpen(), true, 'возврат фокуса на триггер — не уход');
  });

  it('в фокусе был `body` — триггером он не считается и меню всё равно закрывается', () => {
    focus(body);
    menu.showMenuAt(10, 10, [menu.menuAction('Открыть')]);
    const other = new ShimElement('div');
    body.append(other);
    dispatchWindow('focusin', other);

    assert.equal(
      menu.isMenuOpen(),
      false,
      'body содержит весь документ — исключением быть не может',
    );
  });
});

describe('меню: закрытие кликом вне (50d57b19)', () => {
  it('pointerdown вне меню закрывает его (mousedown Chromium может не прислать)', () => {
    menu.showMenuAt(10, 10, [{ label: 'Открыть' }]);
    assert.equal(menu.isMenuOpen(), true, 'меню открыто');

    const outside = new ShimElement('td');
    body.append(outside);
    dispatchWindow('pointerdown', outside);
    assert.equal(menu.isMenuOpen(), false, 'pointerdown вне меню закрывает меню');
  });

  it('pointerdown по строке меню меню не закрывает', () => {
    const root = menu.showMenuAt(10, 10, [{ label: 'Открыть' }]) as unknown as ShimElement;
    assert.equal(menu.isMenuOpen(), true);
    dispatchWindow('pointerdown', root);
    assert.equal(menu.isMenuOpen(), true, 'нажатие внутри меню его не закрывает');
  });
});
