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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Стили меню: предел высоты и прокрутка — здесь (ошибка d15dfc1a). */
const MENUS_CSS = resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'menus.css');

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

  it('план позиционирования по точке: bottom-start, offset без зазора, flip/shift/size с отступом', () => {
    const plan = menu.menuPositionPlan();
    assert.equal(plan.placement, 'bottom-start', 'точка открытия — выравнивание по левому краю');
    assert.deepEqual(
      plan.middleware.map((entry) => entry.name),
      ['offset', 'flip', 'shift', 'size'],
      'состав middleware: зазор, разворот у нижнего края, сдвиг у боковых, предел высоты',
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
    // `size` идёт ПОСЛЕ flip/shift: предел высоты считается по уже выбранной
    // стороне (ошибка d15dfc1a).
    const sizeOptions = plan.middleware[3]?.options as
      | { padding?: number; apply?: (args: unknown) => void }
      | undefined;
    assert.equal(sizeOptions?.padding, menu.MENU_VIEWPORT_PADDING, 'size держит отступ окна');
    assert.equal(typeof sizeOptions?.apply, 'function', 'size применяет предел к элементу');
  });

  it('size применяет к меню доступную высоту и вертикальную прокрутку (ошибка d15dfc1a)', () => {
    const plan = menu.menuPositionPlan();
    const sizeOptions = plan.middleware[3]?.options as {
      apply: (args: { availableHeight: number; elements: { floating: ShimElement } }) => void;
    };
    const floating = new ShimElement('div');
    sizeOptions.apply({ availableHeight: 321.7, elements: { floating } });
    assert.equal(floating.style.maxHeight, '321px', 'высота ограничена доступным местом окна');
    assert.equal(floating.style.overflowY, 'auto', 'длинное меню прокручивается');
  });

  it('fallback без раскладки тоже ограничивает высоту окном и включает прокрутку', () => {
    const root = menu.showMenuAt(100, 50, [menu.menuAction('Пункт')]) as unknown as ShimElement;
    assert.equal(
      root.style.maxHeight,
      `${800 - menu.MENU_VIEWPORT_PADDING * 2}px`,
      'без floating-ui действует прежний предел окна — меню не выше окна',
    );
    assert.equal(root.style.overflowY, 'auto', 'прокрутка есть и в fallback-ветви');
  });

  it('CSS: меню и подменю ограничены окном и прокручиваются (ошибка d15dfc1a)', () => {
    const css = readFileSync(MENUS_CSS, 'utf8');
    const rule = (selector: string): string => {
      const found = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
      const body = found?.[1];
      if (body === undefined) throw new Error(`правило ${selector} не найдено в styles/menus.css`);
      return body;
    };
    const menuBody = rule('.menu');
    assert.match(menuBody, /max-height:\s*calc\(100vh - 8px\)/, 'высота меню ограничена окном');
    assert.match(menuBody, /overflow-y:\s*auto/, 'меню прокручивается');
    assert.match(menuBody, /scrollbar-gutter:\s*stable/, 'полоса прокрутки не дёргает колонку подписи');
    const subBody = rule('.menu-sub');
    assert.match(subBody, /max-height:\s*calc\(100vh - 8px\)/, 'подменю ограничено окном');
    assert.match(subBody, /overflow-y:\s*auto/, 'подменю прокручивается');
    assert.match(subBody, /scrollbar-gutter:\s*stable/, 'полоса подменю не дёргает подписи');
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
