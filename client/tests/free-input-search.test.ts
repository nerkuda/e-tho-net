/**
 * Свободный ввод на карте — роль печатного нажатия и одноразовая защита от эха
 * (задача 06c04fd7, требование b2ac6837, ADR eb39f13f).
 *
 * Контракт:
 *  - печатным считается событие, чей `event.key` — один символ: Shift
 *    допускается, `Space` и модификаторы `Ctrl`/`Alt`/`Meta` — нет, служебные
 *    клавиши, автоповтор и IME-композиция не перехватываются; символ берётся
 *    из `event.key`, а не из `event.code` (раскладка);
 *  - привязка диспетчера `predicateBinding` совпадает по предикату события:
 *    сочетания у действия нет, `when` отсекает открытые всплывающие слои, класс
 *    `text` уступает полю ввода, модальность и `enabled` проверяет диспетчер;
 *  - запись свободного ввода оставляет в поле РОВНО один символ: стендовый
 *    `char` после `keydown` гасится одноразовой защитой, а настоящее следующее
 *    нажатие (уведомление диспетчера о новом `keydown`) защиту снимает, поэтому
 *    второй такой же символ, набранный человеком, не теряется.
 *
 * Клиентские тесты идут без jsdom: поле — общий DOM-шим, панель поиска целиком
 * не монтируется (конвенция `search-clear.test.ts`); живой путь «нажатие →
 * строка поиска → запрос» гоняет стенд-сценарий задачи.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

import type { ActionDef } from '../src/renderer/lib/action-registry.js';
import type { KeyBindingDef } from '../src/renderer/lib/keymap.js';

/** Минимальное окружение окна: импорт панели поиска и фасадов полей. */
function installShim(): void {
  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  win.localStorage = { getItem: () => null, setItem: () => undefined };
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.etn = {
    propertyRegistry: { list: async () => [] },
    savedFilters: {
      list: async () => [],
      create: async () => ({}),
      update: async () => ({}),
      remove: async () => undefined,
    },
    chronicleFilters: { list: async () => [] },
    tabs: { updateState: async () => undefined },
    layers: { list: async () => [] },
    ui: { getState: async () => null, setState: async () => undefined },
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {
      /* раскладки в шиме нет */
    }
    unobserve(): void {
      /* раскладки в шиме нет */
    }
    disconnect(): void {
      /* раскладки в шиме нет */
    }
  };
}

installShim();

const {
  GLOBAL_CONTEXT_ID,
  defineKeyContext,
  dispatchKeyEvent,
  hasOpenKeyOverlay,
  isPrintableKeyEvent,
  keymapInternals,
  onKeydownActivity,
  predicateBinding,
  pushKeyOverlay,
  setGlobalBlockPredicate,
} = await import('../src/renderer/lib/keymap.js');
const { GLOBAL_ACTION_SCOPE, actionRegistryInternals, defineActions } = await import(
  '../src/renderer/lib/action-registry.js'
);
const { searchInternals } = await import('../src/renderer/search/search.js');

/** Минимальное событие клавиатуры (форма — как в `keymap.test.ts`). */
interface FakeKeyEvent {
  type: string;
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent> = {}): KeyboardEvent {
  const event: FakeKeyEvent = {
    type: init.type ?? 'keydown',
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: init.isComposing ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

/** Печатное нажатие по инициализации события. */
function printable(init: Partial<FakeKeyEvent>): boolean {
  return isPrintableKeyEvent(keyEvent(init));
}

const ACTION_ID = 'probe.freeInput';
const seen: string[] = [];

/** Запись пробы — та же форма, что у `map.freeInput` в `app.ts`. */
function freeInputAction(id: string, enabled: () => boolean): ActionDef {
  return {
    id,
    titleKey: 'action.map.freeInput',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: [],
    palette: false,
    enabled,
  };
}

/** Продакшн-форма привязки: предикат события, открытые слои — в `when`. */
function freeInputBinding(): KeyBindingDef {
  return predicateBinding(
    ACTION_ID,
    isPrintableKeyEvent,
    (event) => {
      seen.push(event.key);
      return true;
    },
    () => !hasOpenKeyOverlay(),
  );
}

beforeEach(() => {
  seen.length = 0;
  actionRegistryInternals.reset();
  keymapInternals.reset();
  defineActions([freeInputAction(ACTION_ID, () => true)]);
  defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [freeInputBinding()] });
});

describe('isPrintableKeyEvent: роль печатного нажатия (требование b2ac6837)', () => {
  it('буквы и символы начинают ввод; Shift — обычный ввод заглавных и верхних символов', () => {
    assert.equal(printable({ key: 'п', code: 'KeyP' }), true, 'кириллица по раскладке');
    assert.equal(printable({ key: 'p', code: 'KeyP' }), true, 'латиница');
    assert.equal(printable({ key: 'П', code: 'KeyP', shiftKey: true }), true, 'Shift+буква');
    assert.equal(printable({ key: '!', code: 'Digit1', shiftKey: true }), true, 'верхний символ');
    assert.equal(printable({ key: '1', code: 'Digit1' }), true, 'цифра');
  });

  it('Space не перехватывается: на холсте он занят выделением зоны', () => {
    assert.equal(printable({ key: ' ', code: 'Space' }), false);
  });

  it('служебные клавиши не перехватываются', () => {
    for (const [key, code] of [
      ['Tab', 'Tab'],
      ['Enter', 'Enter'],
      ['Escape', 'Escape'],
      ['Backspace', 'Backspace'],
      ['Delete', 'Delete'],
      ['ArrowUp', 'ArrowUp'],
      ['F1', 'F1'],
      ['F12', 'F12'],
      ['Home', 'Home'],
      ['PageDown', 'PageDown'],
    ] as const) {
      assert.equal(printable({ key, code }), false, `${key} — не печатное нажатие`);
    }
  });

  it('модификаторы Ctrl/Alt/Meta отменяют ввод (ярлыки)', () => {
    assert.equal(printable({ key: 'п', code: 'KeyP', ctrlKey: true }), false);
    assert.equal(printable({ key: 'п', code: 'KeyP', altKey: true }), false);
    assert.equal(printable({ key: 'п', code: 'KeyP', metaKey: true }), false);
  });

  it('автоповтор и IME-композиция не перехватываются', () => {
    assert.equal(printable({ key: 'п', code: 'KeyP', repeat: true }), false, 'удержание клавиши');
    assert.equal(
      printable({ key: 'п', code: 'KeyP', isComposing: true }),
      false,
      'символ ещё не стал результатом композиции',
    );
  });

  it('символ берётся из event.key, а не из event.code (раскладка)', () => {
    // Одна физическая клавиша на разных раскладках: на US — «p», на RU — «з».
    assert.equal(printable({ key: 'p', code: 'KeyP' }), true, 'US: KeyP → p');
    assert.equal(printable({ key: 'з', code: 'KeyP' }), true, 'RU: KeyP → з');
    // Обратная пара: раскладка решает символ, физический код — нет.
    assert.equal(printable({ key: 'z', code: 'KeyY' }), true, 'KeyY при QWERTZ → z');
    // Непечатный key при «печатном» code не становится вводом.
    assert.equal(printable({ key: 'Process', code: 'KeyP' }), false, 'IME Process');
    assert.equal(printable({ key: 'Dead', code: 'Quote' }), false, 'мёртвая клавиша');
  });
});

describe('привязка диспетчера по предикату события (ADR eb39f13f)', () => {
  it('печатное нажатие исполняет действие и гасит событие', () => {
    const event = keyEvent({ key: 'п', code: 'KeyP' });
    assert.equal(dispatchKeyEvent(event), true, 'нажатие обработано');
    assert.deepEqual(seen, ['п'], 'обработчик получил символ из event.key');
    assert.equal(event.defaultPrevented, true, 'диспетчер вызвал preventDefault');
  });

  it('Shift-вариант и символ с чужой раскладки срабатывают', () => {
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'П', code: 'KeyP', shiftKey: true })), true);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'z', code: 'KeyY' })), true);
    assert.deepEqual(seen, ['П', 'z']);
  });

  it('Space, модификаторы и служебные клавиши событие не отбирают', () => {
    for (const init of [
      { key: ' ', code: 'Space' },
      { key: 'a', code: 'KeyA', ctrlKey: true },
      { key: 'a', code: 'KeyA', altKey: true },
      { key: 'a', code: 'KeyA', metaKey: true },
      { key: 'Enter', code: 'Enter' },
      { key: 'Escape', code: 'Escape' },
      { key: 'ArrowDown', code: 'ArrowDown' },
    ]) {
      const event = keyEvent(init);
      assert.equal(dispatchKeyEvent(event), false, `${init.key}: не обработано`);
      assert.equal(event.defaultPrevented, false, `${init.key}: событие не погашено`);
    }
    assert.deepEqual(seen, [], 'обработчик не вызывался');
  });

  it('фокус в поле ввода уступает нативному вводу (класс text)', () => {
    const input = new ShimElement('INPUT', 'search-input');
    const event = keyEvent({ key: 'п', code: 'KeyP', target: input });
    assert.equal(dispatchKeyEvent(event), false, 'поле печатает само');
    assert.deepEqual(seen, [], 'обработчик не вызывался');
    assert.equal(event.defaultPrevented, false);
  });

  it('открытый всплывающий слой забирает нажатие себе', () => {
    const overlay = pushKeyOverlay({ id: 'probe-menu', onEscape: () => true });
    assert.equal(hasOpenKeyOverlay(), true, 'слой виден реестру');
    const event = keyEvent({ key: 'п', code: 'KeyP' });
    assert.equal(dispatchKeyEvent(event), false, 'меню открыто — свободный ввод молчит');
    assert.deepEqual(seen, []);
    overlay.release();
    assert.equal(hasOpenKeyOverlay(), false, 'слой снят');
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'п', code: 'KeyP' })), true);
  });

  it('недоступное по состоянию действие и модальность блокируют привязку', () => {
    actionRegistryInternals.reset();
    defineActions([freeInputAction(ACTION_ID, () => false)]);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'п', code: 'KeyP' })), false, 'enabled → false');

    actionRegistryInternals.reset();
    defineActions([freeInputAction(ACTION_ID, () => true)]);
    setGlobalBlockPredicate(() => true);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'п', code: 'KeyP' })), false, 'модальный диалог');
    assert.deepEqual(seen, []);
  });

  it('предикат и литеральное сочетание — взаимоисключающие формы', () => {
    const broken = {
      command: 'probe.broken',
      chord: 'Ctrl+B',
      predicate: () => true,
      run: () => true,
    } as unknown as KeyBindingDef;
    assert.throws(
      () => defineKeyContext({ id: 'probe-broken', bindings: [broken] }),
      /предикат/,
      'литеральная привязка с предикатом — ошибка объявления',
    );
  });

  it('уведомление о новом keydown приходит до разбора и только на keydown', () => {
    let notifications = 0;
    const off = onKeydownActivity(() => {
      notifications += 1;
    });
    dispatchKeyEvent(keyEvent({ key: 'п', code: 'KeyP' }));
    assert.equal(notifications, 1, 'keydown уведомил');
    dispatchKeyEvent(keyEvent({ type: 'keyup', key: 'п', code: 'KeyP' }));
    assert.equal(notifications, 1, 'keyup не уведомляет');
    off();
    dispatchKeyEvent(keyEvent({ key: 'о', code: 'KeyO' }));
    assert.equal(notifications, 1, 'после отписки уведомлений нет');
  });
});

describe('ровно один символ: запись ввода и защита от эха стенда (требование b2ac6837)', () => {
  /** Поле в объёме `HTMLInputElement` (шим структурно тот же). */
  const asInput = (element: ShimElement): HTMLInputElement => element as unknown as HTMLInputElement;

  /** Поле поиска в строке: `writeFreeInput` работает с самим полем. */
  function makeInput(): { input: ShimElement; inputEvents: () => number } {
    const row = new ShimElement('div', 'search-row');
    const input = new ShimElement('INPUT', 'search-input');
    row.append(input);
    let count = 0;
    input.addEventListener('input', () => {
      count += 1;
    });
    return { input, inputEvents: () => count };
  }

  /** Событие вставки символа — так его присылает стендовый `char`. */
  function beforeInput(
    input: ShimElement,
    data: string,
    inputType = 'insertText',
  ): { prevented: boolean } {
    const state = { prevented: false };
    input.dispatchEvent({
      type: 'beforeinput',
      inputType,
      data,
      preventDefault: () => {
        state.prevented = true;
      },
    });
    return state;
  }

  it('прежнее значение заменяется нажатым символом, уходит одно событие input', () => {
    const { input, inputEvents } = makeInput();
    input.value = 'старый запрос';
    searchInternals.writeFreeInput(asInput(input), 'п');
    assert.equal(input.value, 'п', 'в поле ровно один нажатый символ');
    assert.equal(inputEvents(), 1, 'существующий путь поиска получил одно событие input');
  });

  it('эхо стенда (char после keydown) гасится: второй символ не появляется', () => {
    const { input } = makeInput();
    searchInternals.writeFreeInput(asInput(input), 'п');
    const echo = beforeInput(input, 'п');
    assert.equal(echo.prevented, true, 'вставка эха погашена');
    assert.equal(input.value, 'п', 'в поле по-прежнему один символ');
    const secondEcho = beforeInput(input, 'п');
    assert.equal(secondEcho.prevented, false, 'защита одноразовая');
  });

  it('новое настоящее нажатие снимает защиту: второй такой же символ не теряется', () => {
    const { input } = makeInput();
    searchInternals.writeFreeInput(asInput(input), 'п');
    dispatchKeyEvent(keyEvent({ key: 'п', code: 'KeyP' }));
    const next = beforeInput(input, 'п');
    assert.equal(next.prevented, false, 'человек вправе набрать тот же символ ещё раз');
  });

  it('уход фокуса снимает защиту', () => {
    const { input } = makeInput();
    searchInternals.writeFreeInput(asInput(input), 'п');
    input.blur();
    assert.equal(beforeInput(input, 'п').prevented, false);
  });

  it('другая вставка и вставка из буфера проходят штатно', () => {
    const { input } = makeInput();
    searchInternals.writeFreeInput(asInput(input), 'п');
    assert.equal(beforeInput(input, 'р').prevented, false, 'другой символ не эхо');
    // После не-эха защита снята: тот же символ тоже проходит.
    assert.equal(beforeInput(input, 'п').prevented, false);

    searchInternals.writeFreeInput(asInput(input), 'о');
    assert.equal(beforeInput(input, 'о', 'insertFromPaste').prevented, false, 'буфер обмена');
  });
});
