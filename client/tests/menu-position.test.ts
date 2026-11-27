/**
 * Позиционирование меню фабрики (задача 611d47d1): точка открытия
 * ограничивается окном, а в живом клиенте уточняется `@floating-ui/dom`
 * (`flip`/`shift` — структурная проверка в `guard-menu-keyboard.test.ts`).
 *
 * В тестовом DOM-шимe нет `getComputedStyle`, поэтому `placeMenuAt` работает
 * fallback-ветвью: меню уходит за край окна только до предела отступа. Живая
 * геометрия flip/shift проверяется GUI-сценарием стенда.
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
});
