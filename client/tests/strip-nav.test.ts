/**
 * Стрелочная навигация горизонтальной полосы кнопок (решение заказчика
 * 2026-11-28, задача `02a99e32`, элемент `af1b8485`).
 *
 * Полоса «Основного» (закладки экранов, меню слоёв, закреплённые мысли, меню
 * «Мыслесеть») ходится ←/→, а ↓ на кнопке-меню раскрывает меню её штатным
 * кликом. Клавиши идут через общий диспетчер (`lib/keymap.ts`) и записи реестра
 * (`STRIP_ACTION_DEFS`, требование f806ea75); модуль не заводит своих
 * `keydown`-слушателей (сторож `guard-keymap-single-point`).
 *
 * Поведенческий тест нужен, чтобы мутация «стрелка молча ничего не делает» или
 * «↓ открывает меню у любой кнопки» падала в обычном прогоне, а не только в
 * GUI-сценарии стенда.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { keymapInternals, dispatchKeyEvent } from '../src/renderer/lib/keymap.js';
import { bindStripNav } from '../src/renderer/lib/ui/strip-nav.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Модификаторы нажатия. */
interface KeyModifiers {
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

/** Окно полосы: `document.activeElement` — единственное, что модуль читает. */
let active: ShimElement | null = null;

/** Кнопка полосы: `focus()` двигает текущий узел окна, как браузер. */
function makeButton(label: string): ShimElement {
  const button = new ShimElement('button');
  button.textContent = label;
  (button as unknown as { focus: () => void }).focus = (): void => {
    active = button;
    button.emit('focus');
  };
  return button;
}

/** Клавиатурное нажатие через диспетчер (capture → bubble), как из окна. */
function keydown(key: string, mods: KeyModifiers = {}): { prevented: number; handled: boolean } {
  const calls = { prevented: 0 };
  const event = {
    type: 'keydown',
    key,
    code: key === ' ' ? 'Space' : key,
    target: active,
    repeat: false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    metaKey: mods.metaKey ?? false,
    defaultPrevented: false,
    preventDefault: (): void => {
      calls.prevented += 1;
      (event as { defaultPrevented: boolean }).defaultPrevented = true;
    },
    stopImmediatePropagation: (): void => undefined,
  };
  const handled =
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'capture') ||
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'bubble');
  return { prevented: calls.prevented, handled };
}

beforeEach(() => {
  keymapInternals.reset();
  active = null;
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    get activeElement(): ShimElement | null {
      return active;
    },
    createElement: (tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
});

/** Собранная полоса: три кнопки, средняя открывает меню. */
function makeStrip(menuButtonIndex = 1): {
  root: ShimElement;
  buttons: ShimElement[];
  opened: string[];
  dispose: () => void;
} {
  const root = new ShimElement('div');
  const buttons = [makeButton('Первый'), makeButton('Меню'), makeButton('Третий')];
  for (const button of buttons) root.append(button);
  const opened: string[] = [];
  buttons[menuButtonIndex]?.addEventListener('click', () => opened.push('menu'));
  const dispose = bindStripNav({
    root: root as unknown as HTMLElement,
    items: () => buttons as unknown as HTMLElement[],
    opensMenu: (item) => (buttons[menuButtonIndex] as unknown as HTMLElement) === item,
  });
  // Фокус попал в полосу — контекст сочетаний взведён (как `focusin` окна).
  buttons[0]!.focus();
  root.emit('focusin');
  return { root, buttons, opened, dispose };
}

describe('полоса кнопок: ←/→ и ↓ (задача 02a99e32)', () => {
  it('→ переводит фокус на соседнюю кнопку вправо, ← — влево', () => {
    const { buttons } = makeStrip();
    assert.equal(active, buttons[0], 'старт — первая кнопка');

    const right = keydown('ArrowRight');
    assert.equal(active, buttons[1], '→ переводит фокус вправо');
    assert.equal(right.handled, true, '→ обработана контекстом полосы');
    assert.equal(right.prevented, 1, '→ погашена: не уходит слоям ниже');

    const left = keydown('ArrowLeft');
    assert.equal(active, buttons[0], '← возвращает фокус влево');
    assert.equal(left.handled, true, '← обработана контекстом полосы');
  });

  it('на краях полосы стрелка не перехватывается (без заворота)', () => {
    const { buttons } = makeStrip();
    keydown('ArrowLeft');
    assert.equal(active, buttons[0], 'левее первой — двигаться некуда');

    const edge = keydown('ArrowLeft');
    assert.equal(edge.handled, false, 'на левом краю клавиша свободна');
    assert.equal(edge.prevented, 0, 'клавиша без цели не гасится');

    active = buttons[2]!;
    keydown('ArrowRight');
    const rightEdge = keydown('ArrowRight');
    assert.equal(active, buttons[2], 'правее последней — двигаться некуда');
    assert.equal(rightEdge.handled, false, 'на правом краю клавиша свободна');
  });

  it('↓ на кнопке-меню раскрывает меню её штатным кликом', () => {
    const { buttons, opened } = makeStrip();
    keydown('ArrowRight');
    assert.equal(active, buttons[1], 'фокус на кнопке-меню');

    const down = keydown('ArrowDown');
    assert.deepEqual(opened, ['menu'], '↓ кликнула кнопку-меню');
    assert.equal(down.handled, true, '↓ обработана полосой');
    assert.equal(down.prevented, 1, '↓ погашена');
  });

  it('↓ на кнопке без меню ничего не открывает и не гасится', () => {
    const { opened } = makeStrip();
    const down = keydown('ArrowDown');
    assert.deepEqual(opened, [], 'меню не открывалось');
    assert.equal(down.handled, false, 'клавиша остаётся слоям ниже');
    assert.equal(down.prevented, 0, 'необработанная ↓ не гасится');
  });

  it('стрелки с Ctrl/Alt/Meta не перехватываются (роли других действий)', () => {
    const { buttons } = makeStrip();
    const ctrl = keydown('ArrowRight', { ctrlKey: true });
    assert.equal(active, buttons[0], 'Ctrl+→ не двигает фокус по полосе');
    assert.equal(ctrl.handled, false, 'сочетание остаётся своему действию');

    const alt = keydown('ArrowDown', { altKey: true });
    assert.equal(alt.handled, false, 'Alt+↓ не открывает меню');
  });

  it('после снятия полосы клавиши больше не перехватываются', () => {
    const { buttons, dispose } = makeStrip();
    dispose();
    const right = keydown('ArrowRight');
    assert.equal(active, buttons[0], 'фокус не двигается');
    assert.equal(right.handled, false, 'контекст полосы снят');
  });
});

/**
 * Enter/Space на текущем элементе полосы (замечание заказчика 2026-11-28,
 * задача c9961d7d).
 *
 * Чипы закреплённых мыслей — `div[tabindex="0"]` фабрики облачка: браузер
 * клавиатурного жеста для них не даёт, и Enter/Space молча ничего не делали.
 * У кнопок и ссылок жест уже есть (`Enter`/`Space` → `click`), поэтому полоса
 * их не перехватывает — иначе клик случился бы дважды.
 */
describe('полоса: Enter/Space на текущем элементе (задача c9961d7d)', () => {
  /** Чип закреплённой мысли: фокусируемый `div` без кнопочного жеста. */
  function makeChip(label: string): { chip: ShimElement; opened: string[] } {
    const chip = new ShimElement('div');
    chip.setAttribute('tabindex', '0');
    chip.textContent = label;
    (chip as unknown as { focus: () => void }).focus = (): void => {
      active = chip;
      chip.emit('focus');
    };
    const opened: string[] = [];
    chip.addEventListener('click', () => opened.push(label));
    return { chip, opened };
  }

  /** Полоса из кнопки и чипа; фокус — на чипе. */
  function makeChipStrip(): { chip: ShimElement; opened: string[] } {
    const root = new ShimElement('div');
    const button = makeButton('Меню');
    const { chip, opened } = makeChip('Мысль');
    root.append(button, chip);
    bindStripNav({
      root: root as unknown as HTMLElement,
      items: () => [button, chip] as unknown as HTMLElement[],
    });
    chip.focus();
    root.emit('focusin');
    return { chip, opened };
  }

  it('Enter на чипе активирует его штатным кликом', () => {
    const { chip, opened } = makeChipStrip();
    const enter = keydown('Enter');
    assert.deepEqual(opened, ['Мысль'], 'Enter открыл текущую закреплённую мысль');
    assert.equal(active, chip, 'фокус остался на чипе');
    assert.equal(enter.handled, true, 'Enter обработан полосой');
    assert.equal(enter.prevented, 1, 'Enter погашен — не активирует элемент под полосой');
  });

  it('Space на чипе активирует его так же, как Enter', () => {
    const { opened } = makeChipStrip();
    const space = keydown(' ');
    assert.deepEqual(opened, ['Мысль'], 'Space открыл текущую закреплённую мысль');
    assert.equal(space.handled, true, 'Space обработан полосой');
    assert.equal(space.prevented, 1, 'Space погашен — страница не прокручивается');
  });

  it('Enter на кнопке полосы не перехватывается: жест браузера не удваивается', () => {
    const { buttons } = makeStrip();
    const enter = keydown('Enter');
    assert.equal(enter.handled, false, 'кнопке Enter принадлежит браузеру');
    assert.equal(enter.prevented, 0, 'клавиша не гасится');
    assert.equal(active, buttons[0], 'фокус не тронут');
  });
});
