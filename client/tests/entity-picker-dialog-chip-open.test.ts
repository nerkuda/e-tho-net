/**
 * Регресс-тест ошибки 5d3afab8: клики по облачкам мыслей в полях выбора мыслей
 * диалогов и форм обязаны открывать мысль в редакторе, а контекст поля решает
 * судьбу двойного клика (элемент 1bd47ca3):
 *
 *   • диалог, перекрывающий основной экран (`.dialog-backdrop`): одиночный
 *     клик / Enter / Space открывают значение; двойной клик / Ctrl+Enter —
 *     открывают его же РОВНО ОДИН РАЗ, карта не активируется (задача
 *     ef085714);
 *   • поле основного экрана (панель отбора «Структур» и другие не-диалоговые
 *     формы): одиночный клик открывает редактор без смены фокуса/вида, а
 *     двойной уходит в общий `focusThoughtOnMap` («открыть + фокус + карта»).
 *
 * Дефект: `lib/entity-picker.ts` собирает чипы значений через
 * `createThoughtCloud` с `navigation: false`; собственного `onDoubleClick` не
 * было, а у комбо не было и `onOpen` вовсе — двойной клик отменял отложенный
 * одиночный и не делал ничего. Чип-поле (набор) и комбо (одиночный выбор)
 * проверяются отдельно. DOM — общий шим проекта (`./dom-shim.js`), время —
 * `mock.timers`, поэтому отложенный одиночный клик управляем.
 */

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import {
  buildEntityChipField,
  buildEntityCombo,
  type EntityChipFieldOptions,
  type EntityComboOptions,
  type EntityOption,
} from '../src/renderer/lib/entity-picker.js';
import { SINGLE_CLICK_DELAY_MS, valueChipOpenActions } from '../src/renderer/lib/thought-cloud.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------
// DOM-шим и события
// ---------------------------------------------------------------------------

/** Устанавливает шим DOM и window.setTimeout, который видит `mock.timers`. */
function installShim(): void {
  (globalThis as Record<string, unknown>).HTMLElement = ShimElement;
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    activeElement: body,
  };
  const win = ((globalThis as Record<string, unknown>).window ??= {}) as Record<string, unknown>;
  Object.defineProperty(win, 'setTimeout', {
    configurable: true,
    get: () => globalThis.setTimeout,
  });
  Object.defineProperty(win, 'clearTimeout', {
    configurable: true,
    get: () => globalThis.clearTimeout,
  });
  // Выпадашка подсказок подписывается на window (позиционирование/скролл).
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
}

installShim();

/** Фейковое событие мыши с флагами модификаторов. */
interface FakeMouseEvent {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function mouseEvent(init: Partial<FakeMouseEvent> = {}): FakeMouseEvent {
  return {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    ...init,
  };
}

/** Событие клавиатуры в том виде, в каком его читает `wireCloudGestures`. */
interface FakeKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

function keyEvent(init: Partial<FakeKeyEvent> = {}): FakeKeyEvent {
  const e: FakeKeyEvent = {
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault: () => {
      e.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
    stopImmediatePropagation: () => undefined,
    ...init,
  };
  return e;
}

/** Рекурсивно ищет первый элемент с классом. */
function findByClass(root: ShimElement, className: string): ShimElement | undefined {
  if (root.classList.contains(className)) return root;
  for (const child of root.children) {
    const hit = findByClass(child, className);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Чип-облачко значения (профиль `chip` общей фабрики). */
function chipOf(root: unknown): ShimElement {
  const chip = findByClass(root as ShimElement, 'prop-ref-cloud');
  assert.ok(chip !== undefined, 'чип значения построен общей фабрикой облачка');
  return chip;
}

/** Тик отложенного одиночного клика (окно двойного). */
function tickSingleClick(): void {
  mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
}

/**
 * Помещает корень поля в диалог, перекрывающий основной экран: контекст
 * определяется по `.dialog-backdrop` в момент жеста (как в боевом DOM).
 */
function placeInDialog(root: ShimElement): void {
  const backdrop = new ShimElement('div', 'dialog-backdrop');
  const body = (globalThis as any).document.body as ShimElement;
  body.append(backdrop);
  backdrop.append(root);
}

// ---------------------------------------------------------------------------
// Чип-поле (набор значений)
// ---------------------------------------------------------------------------

/** Набор из одного значения-мысли; `onOpen` — шпион открытия. */
function buildSetField(
  open: (value: string) => void,
  dialog = true,
  extra: Partial<EntityChipFieldOptions> = {},
): ShimElement {
  const opts: EntityChipFieldOptions = {
    getValues: () => ['t-1'],
    onChange: () => undefined,
    loadOptions: () => [],
    cloudOf: (value) => ({ id: value, title: 'Мысль 5d3afab8' }),
    thoughtPreview: true,
    thoughtNavigation: true,
    onOpen: open,
    ...extra,
  };
  const field = buildEntityChipField(opts);
  const root = field.root as unknown as ShimElement;
  if (dialog) placeInDialog(root);
  return root;
}

describe('entity-picker: чип-поле набора — открытие мысли (ошибка 5d3afab8)', () => {
  it('одиночный клик открывает мысль после окна двойного клика', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const chip = chipOf(buildSetField((id) => opened.push(id)));
      chip.fire('click', mouseEvent());
      assert.deepEqual(opened, [], 'действие ждёт окна двойного клика');
      tickSingleClick();
      assert.deepEqual(opened, ['t-1'], 'одиночный клик открыл мысль значения');
    } finally {
      mock.timers.reset();
    }
  });

  it('двойной клик открывает мысль РОВНО ОДИН РАЗ и не оставляет мёртвого клика', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const chip = chipOf(buildSetField((id) => opened.push(id)));
      chip.fire('click', mouseEvent());
      chip.fire('click', mouseEvent());
      chip.fire('dblclick', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, ['t-1'], 'двойной клик — одно открытие, без повтора после окна');
    } finally {
      mock.timers.reset();
    }
  });

  it('Enter — одиночный жест, Ctrl+Enter — двойной: оба открывают мысль сразу', () => {
    const opened: string[] = [];
    const chip = chipOf(buildSetField((id) => opened.push(id)));
    const enter = keyEvent();
    chip.fire('keydown', enter);
    assert.deepEqual(opened, ['t-1'], 'Enter открыл мысль без задержки');
    assert.equal(enter.defaultPrevented, true, 'событие не всплывает к диалогу');
    const ctrlEnter = keyEvent({ ctrlKey: true });
    chip.fire('keydown', ctrlEnter);
    assert.deepEqual(opened, ['t-1', 't-1'], 'Ctrl+Enter — тот же результат открытия');
    assert.equal(ctrlEnter.defaultPrevented, true, 'событие не всплывает к диалогу');
  });
});

// ---------------------------------------------------------------------------
// Комбо (одиночное значение)
// ---------------------------------------------------------------------------

/**
 * Опции комбо + действие открытия. Пересечение фиксирует КОНТРАКТ: до фикса
 * `EntityComboOptions` не объявлял `onOpen`, и приведение к нему — часть
 * доказательства красной фазы (опция игнорировалась).
 */
type ComboOptionsWithOpen = EntityComboOptions & { onOpen?: (value: string) => void };

const COMBO_THOUGHT: EntityOption = {
  id: 't-1',
  title: 'Мысль 5d3afab8',
  cloud: { id: 't-1', title: 'Мысль 5d3afab8' },
};

/** Заполненное комбо с одним значением-мыслью; `onOpen` — шпион открытия. */
function buildSingleCombo(
  open: (value: string) => void,
  dialog = true,
  extra: Partial<EntityComboOptions> = {},
): ShimElement {
  const opts: ComboOptionsWithOpen = {
    networkId: 'n',
    kind: 'thoughts',
    value: 't-1',
    options: () => [COMBO_THOUGHT],
    thoughtPreview: true,
    thoughtNavigation: true,
    titleOf: () => 'Мысль 5d3afab8',
    onChange: () => undefined,
    onOpen: open,
    ...extra,
  };
  const combo = buildEntityCombo(opts as EntityComboOptions);
  const root = combo.root as unknown as ShimElement;
  if (dialog) placeInDialog(root);
  return root;
}

describe('entity-picker: комбо одиночного выбора — открытие мысли (ошибка 5d3afab8)', () => {
  it('одиночный клик открывает мысль значения', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const chip = chipOf(buildSingleCombo((id) => opened.push(id)));
      assert.equal(chip.dataset['id'], 't-1', 'облачко показывает выбранную мысль');
      chip.fire('click', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, ['t-1'], 'одиночный клик открыл мысль значения');
    } finally {
      mock.timers.reset();
    }
  });

  it('двойной клик открывает мысль РОВНО ОДИН РАЗ и не оставляет мёртвого клика', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const chip = chipOf(buildSingleCombo((id) => opened.push(id)));
      chip.fire('click', mouseEvent());
      chip.fire('click', mouseEvent());
      chip.fire('dblclick', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, ['t-1'], 'двойной клик — одно открытие, без повтора после окна');
    } finally {
      mock.timers.reset();
    }
  });

  it('Enter и Ctrl+Enter дают действия одиночного и двойного жеста', () => {
    const opened: string[] = [];
    const chip = chipOf(buildSingleCombo((id) => opened.push(id)));
    chip.fire('keydown', keyEvent());
    assert.deepEqual(opened, ['t-1'], 'Enter открыл мысль');
    chip.fire('keydown', keyEvent({ ctrlKey: true }));
    assert.deepEqual(opened, ['t-1', 't-1'], 'Ctrl+Enter открыл ту же мысль');
  });
});

// ---------------------------------------------------------------------------
// Различие «диалог / не-диалог» (элемент 1bd47ca3, задача ef085714)
// ---------------------------------------------------------------------------

describe('entity-picker: вне диалога двойной клик уходит в общий жест', () => {
  it('чип-поле вне диалога зовёт жест «фокус + карта», а не onOpen', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const focused: string[] = [];
      const chip = chipOf(
        buildSetField((id) => opened.push(id), false, {
          focusOnMap: (id) => focused.push(id),
        }),
      );
      chip.fire('click', mouseEvent());
      chip.fire('click', mouseEvent());
      chip.fire('dblclick', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, [], 'вне диалога двойной клик не идёт в onOpen');
      assert.deepEqual(focused, ['t-1'], 'жест «открыть + фокус + карта» обязан выполниться');
    } finally {
      mock.timers.reset();
    }
  });

  it('комбо вне диалога также зовёт жест «фокус + карта», а не onOpen', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const focused: string[] = [];
      const chip = chipOf(
        buildSingleCombo((id) => opened.push(id), false, {
          focusOnMap: (id) => focused.push(id),
        }),
      );
      chip.fire('click', mouseEvent());
      chip.fire('click', mouseEvent());
      chip.fire('dblclick', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, [], 'вне диалога двойной клик комбо не идёт в onOpen');
      assert.deepEqual(focused, ['t-1'], 'комбо вне диалога обязано позвать карту с фокусом');
    } finally {
      mock.timers.reset();
    }
  });
});

// ---------------------------------------------------------------------------
// Значение-токен `$…`: не сущность (5d3afab8, круг 2)
// ---------------------------------------------------------------------------

describe('entity-picker: значение-токен не открывает мысль', () => {
  it('чип-поле: ни одиночный, ни двойной клик по $thought не зовут открытие/карту', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const focused: string[] = [];
      const chip = chipOf(
        buildSetField((id) => opened.push(id), false, {
          getValues: () => ['$thought'],
          focusOnMap: (id) => focused.push(id),
        }),
      );
      chip.fire('click', mouseEvent());
      tickSingleClick();
      chip.fire('click', mouseEvent());
      chip.fire('click', mouseEvent());
      chip.fire('dblclick', mouseEvent());
      tickSingleClick();
      assert.deepEqual(opened, [], 'токен — не мысль: открывать нечего');
      assert.deepEqual(focused, [], 'токен не ставится в фокус и не открывает карту');
    } finally {
      mock.timers.reset();
    }
  });

  it('комбо: токен $thought не открывает редактор ни кликом, ни Enter', () => {
    const opened: string[] = [];
    const focused: string[] = [];
    const chip = chipOf(
      buildSingleCombo((id) => opened.push(id), false, {
        value: '$thought',
        focusOnMap: (id) => focused.push(id),
      }),
    );
    chip.fire('click', mouseEvent());
    chip.fire('dblclick', mouseEvent());
    chip.fire('keydown', keyEvent());
    chip.fire('keydown', keyEvent({ ctrlKey: true }));
    assert.deepEqual(opened, [], 'токен — не мысль: onOpen не вызывается');
    assert.deepEqual(focused, [], 'токен не ведёт на карту');
  });
});

describe('фабрика: valueChipOpenActions решает двойной клик по контексту', () => {
  it('вне диалога двойной клик идёт общим «фокус + карта», одиночный — открытием', () => {
    const opened: string[] = [];
    const focused: string[] = [];
    const actions = valueChipOpenActions((id) => opened.push(id), {
      focusOnDoubleClick: () => true,
      focusOnMap: (id) => focused.push(id),
    });
    actions.onClick?.('t-1');
    actions.onDoubleClick?.('t-2');
    assert.deepEqual(opened, ['t-1'], 'одиночный жест — открыть значение');
    assert.deepEqual(focused, ['t-2'], 'двойной жест — общий путь «открыть + фокус + карта»');
  });

  it('в диалоге двойной клик только открывает значение, карту не трогает', () => {
    const opened: string[] = [];
    const focused: string[] = [];
    const actions = valueChipOpenActions((id) => opened.push(id), {
      focusOnDoubleClick: () => false,
      focusOnMap: (id) => focused.push(id),
    });
    actions.onClick?.('t-1');
    actions.onDoubleClick?.('t-2');
    assert.deepEqual(opened, ['t-1', 't-2'], 'оба жеста открывают значение');
    assert.deepEqual(focused, [], 'карта в диалоге не активируется');
  });

  it('без действия открытия чип не получает обработчиков', () => {
    assert.deepEqual(valueChipOpenActions(undefined), {});
  });
});
