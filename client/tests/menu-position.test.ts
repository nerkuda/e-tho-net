/**
 * Позиционирование меню фабрики (задача 611d47d1): точка открытия
 * ограничивается окном, план `@floating-ui/dom` (выравнивание, `offset`,
 * `flip`, `shift` с отступом окна) проверяется unit-тестом, а сама геометрия
 * flip/shift требует раскладки — её доказывает GUI-сценарий стенда.
 *
 * В тестовом DOM-шиме нет раскладки, поэтому `placeMenuAt` работает
 * fallback-ветвью: меню уходит за край окна только до предела отступа.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

type MenuModule = typeof import('../src/renderer/lib/menu.js');

let menu: MenuModule;

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

beforeEach(async () => {
  installShim();
  menu = await import('../src/renderer/lib/menu.js');
  menu.closeMenu();
});

describe('позиционирование меню (задача 611d47d1)', () => {
  it('точка открытия ограничивается окном с отступом', () => {
    const root = menu.showMenuAt(1500, 900, [menu.menuAction('Пункт')]) as unknown as ShimElement;
    const padding = menu.MENU_VIEWPORT_PADDING;
    const rect = (
      root as unknown as { getBoundingClientRect: () => { width: number; height: number } }
    ).getBoundingClientRect();
    assert.equal(
      root.style.left,
      `${1200 - rect.width - padding}px`,
      'меню не выходит за правый край окна',
    );
    assert.equal(
      root.style.top,
      `${800 - rect.height - padding}px`,
      'меню не выходит за нижний край окна',
    );
  });

  it('точка внутри окна используется как есть', () => {
    const root = menu.showMenuAt(100, 50, [menu.menuAction('Пункт')]) as unknown as ShimElement;
    assert.equal(root.style.left, '100px');
    assert.equal(root.style.top, '50px');
  });

  it('placeMenuAt экспортирован — единая точка позиционирования фабрики', () => {
    assert.equal(typeof menu.placeMenuAt, 'function');
  });

  it('план позиционирования по точке: bottom-start, offset без зазора, flip/shift с отступом', () => {
    const plan = menu.menuPositionPlan();
    assert.equal(plan.placement, 'bottom-start', 'точка открытия — выравнивание по левому краю');
    assert.deepEqual(
      plan.middleware.map((entry) => entry.name),
      ['offset', 'flip', 'shift'],
      'состав middleware: зазор, разворот у нижнего края, сдвиг у боковых',
    );
    assert.equal(plan.middleware[0]?.options, 0, 'по точке меню ставится вплотную');
    assert.deepEqual(
      plan.middleware[1]?.options,
      { padding: menu.MENU_VIEWPORT_PADDING },
      'flip держит отступ окна',
    );
    assert.deepEqual(
      plan.middleware[2]?.options,
      { padding: menu.MENU_VIEWPORT_PADDING },
      'shift держит отступ окна',
    );
  });

  it('план позиционирования по якорю с align «end»: bottom-end и зазор якоря', () => {
    const anchor = {
      element: new ShimElement('button') as unknown as Element,
      align: 'end' as const,
    };
    const plan = menu.menuPositionPlan(anchor);
    assert.equal(plan.placement, 'bottom-end', 'правый край меню — по правому краю якоря');
    assert.equal(plan.middleware[0]?.options, menu.MENU_ANCHOR_GAP, 'меню отступает от якоря');
  });

  it('при наличии getComputedStyle работает ветка floating-ui, а не упрощённый clamp', () => {
    // `getComputedStyle` — признак живого окружения в `placeMenuAt`. Ветка
    // floating-ui асинхронна: сразу после вызова упрощённый clamp не применён
    // (иначе он перебил бы расчётную геометрию). Саму геометрию flip/shift
    // доказывает GUI-сценарий стенда: в шиме нет раскладки.
    const g = globalThis as any;
    g.getComputedStyle = () => ({ position: 'fixed' });
    try {
      const root = new ShimElement('div');
      menu.placeMenuAt(root as unknown as HTMLElement, 100, 50);
      // В шиме незаданное свойство стиля — `undefined`, в браузере — ''.
      assert.ok(
        root.style.left === undefined || root.style.left === '',
        'синхронный clamp не применяется',
      );
      assert.ok(
        root.style.top === undefined || root.style.top === '',
        'синхронный clamp не применяется',
      );
    } finally {
      delete g.getComputedStyle;
    }
  });
});
