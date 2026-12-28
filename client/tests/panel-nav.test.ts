/**
 * Панельное дерево рабочего стола — регионы окна и двухуровневая навигация
 * (ТП 5, ADR `5480424c`, элемент `af1b8485`, требования `cced8e02`/`dbd411e1`/
 * `7cf92fd8`/`6d842f7c`/`0f4d4571`/`53f3b026`, задача 7a3e8ded):
 * `lib/ui/panel-nav.ts`.
 *
 * Проверяем то, за что отвечает модуль, а не экраны:
 *   • панельный уровень: первый F6 ставит рамку на ТЕКУЩУЮ панель, фокус уходит
 *     в body, каретка снимается; повторные F6/Shift+F6 двигают рамку по циклу;
 *     стрелки — геометрия по прямоугольникам, пустое направление гасится;
 *   • вход: Enter/Tab/Shift+Tab/Escape, сохранённая позиция → первая строка →
 *     заголовок → первый фокусируемый → панель; кнопка сворачивания пропускается;
 *     свёрнутая панель разворачивается и входит одним Enter;
 *   • Space/Ctrl+↑/Ctrl+↓ на рамке, снятие режима по снятию/скрытию панели;
 *   • приоритет панельного Escape над локальными escape-перехватчиками;
 *   • порядок обхода — pre-order по объявлению, скрытые панели вне обхода;
 *   • регион, заголовок-кнопка, свёрнутость, панели отборов.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`); фокус окна
 * подставляется глобальным `document.activeElement`, `focus()` шима его меняет.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { t } from '../src/renderer/lib/i18n.js';
import { actionRegistryInternals, defineActions } from '../src/renderer/lib/action-registry.js';
import {
  defineKeyContext,
  dispatchKeyEvent,
  keymapInternals,
  pushKeyContext,
  runAction,
  setGlobalBlockPredicate,
} from '../src/renderer/lib/keymap.js';
import {
  CARET_FRAME_CLASS,
  currentCaret,
  currentElementInternals,
  registerCaretContainer,
} from '../src/renderer/lib/ui/current-element.js';
import {
  PANEL_ACTION_DEFS,
  PANEL_LEVEL_CONTEXT_ID,
  UI_PANEL_CLASS,
  UI_PANEL_CURRENT_CLASS,
  UI_PANEL_HEADER_CLASS,
  activePanel,
  canJumpToPanel,
  declarePanel,
  filterPanelsJumpAvailable,
  hasPanels,
  isPanelLevelActive,
  jumpToFilterPanels,
  jumpToPanel,
  nextPanel,
  onPanelEnter,
  onPanelLevelChange,
  panelNavInternals,
  panelOrder,
  prevPanel,
  registerFilterPanelsControl,
  removePanel,
  type PanelSpec,
} from '../src/renderer/lib/ui/panel-nav.js';

type El = HTMLElement;

/** Подпись региона: любой существующий ключ словаря (подпись — забота словаря). */
const LABEL_KEY = 'action.scope.global';

/** Заглушка окна: модуль читает `document.activeElement` и `document.body`. */
function setDocument(active: El | null, body: El | null = null): void {
  (
    globalThis as unknown as {
      document: { activeElement: El | null; body?: El; activeElementTracking?: boolean };
    }
  ).document = {
    activeElement: active,
    activeElementTracking: true,
    ...(body === null ? {} : { body }),
  };
}

function activeElement(): El | null {
  return (globalThis as unknown as { document: { activeElement: El | null } }).document
    .activeElement;
}

function makeElement(tag: string, className?: string): El {
  return new ShimElement(tag, className) as unknown as El;
}

function isFocused(element: El): boolean {
  return (element as unknown as { focused?: boolean }).focused === true;
}

/** Шим-элемент под видом `HTMLElement`: драйвер событий и слушатели теста. */
function shim(element: El): ShimElement {
  return element as unknown as ShimElement;
}

function hasFrame(element: El): boolean {
  return element.classList.contains(CARET_FRAME_CLASS);
}

function hasLevelFrame(element: El): boolean {
  return element.classList.contains(UI_PANEL_CURRENT_CLASS);
}

/** Геометрия панели для стрелок (`getBoundingClientRect` шима). */
function setRect(element: El, left: number, top: number, width: number, height: number): void {
  shim(element).rect = {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

/** Части панели и рукоятка объявления. */
function makePanel(
  id: string,
  overrides: Partial<PanelSpec> = {},
): {
  root: El;
  header: El;
  body: El;
  handle: ReturnType<typeof declarePanel>;
} {
  const root = overrides.root ?? makeElement('div');
  const header = overrides.header ?? makeElement('div');
  const body = overrides.body ?? makeElement('div');
  if (overrides.root === undefined) root.append(header, body);
  const handle = declarePanel({
    id,
    labelKey: LABEL_KEY,
    root,
    header,
    body,
    ...overrides,
  });
  return { root, header, body, handle };
}

/** Событие клавиатуры для проверки приоритета контекстов. */
function keyEvent(key: string, code = key, ctrlKey = false): KeyboardEvent {
  const event = {
    type: 'keydown',
    key,
    code,
    target: activeElement(),
    repeat: false,
    ctrlKey,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* в пробах не нужен */
    },
  };
  return event as unknown as KeyboardEvent;
}

beforeEach(() => {
  // Модуль различает вложенные контролы через `instanceof HTMLElement`.
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
  keymapInternals.reset();
  actionRegistryInternals.reset();
  defineActions(PANEL_ACTION_DEFS);
  panelNavInternals.reset();
  currentElementInternals.reset();
  setDocument(null);
});

describe('панельное дерево: порядок обхода', () => {
  it('pre-order по объявлению: родитель перед детьми, вложенность сразу за родителем', () => {
    makePanel('toolbar');
    makePanel('search', { isHidden: () => false });
    makePanel('selection', { isHidden: () => false });
    makePanel('canvas');
    makePanel('editor');
    makePanel('editor-tasks', { parentId: 'editor' });

    assert.deepEqual(panelOrder(), [
      'toolbar',
      'search',
      'selection',
      'canvas',
      'editor',
      'editor-tasks',
    ]);
  });

  it('скрытая панель выпадает из обхода и из F6', () => {
    makePanel('toolbar');
    let hidden = false;
    makePanel('search', { isHidden: () => hidden });
    makePanel('canvas');

    assert.deepEqual(panelOrder(), ['toolbar', 'search', 'canvas']);
    hidden = true;
    assert.deepEqual(panelOrder(), ['toolbar', 'canvas']);

    nextPanel();
    assert.equal(activePanel(), 'toolbar', 'первый F6 — рамка текущей панели');
    nextPanel();
    assert.equal(activePanel(), 'canvas', 'скрытая поисковая строка пропущена');
    nextPanel();
    assert.equal(activePanel(), 'toolbar', 'цикл через видимые панели');
  });

  it('скрытие предком: inert и aria-hidden убирают панель из обхода (обещание карты lib/ui)', () => {
    const inertBox = makeElement('div');
    const inertRoot = makeElement('div');
    inertBox.append(inertRoot);
    inertBox.setAttribute('inert', '');
    declarePanel({ id: 'inert-panel', labelKey: LABEL_KEY, root: inertRoot });

    const ariaBox = makeElement('div');
    const ariaRoot = makeElement('div');
    ariaBox.append(ariaRoot);
    ariaBox.setAttribute('aria-hidden', 'true');
    declarePanel({ id: 'aria-panel', labelKey: LABEL_KEY, root: ariaRoot });

    makePanel('visible');
    assert.deepEqual(panelOrder(), ['visible'], 'панели в скрытом поддереве не посещаются');

    // Доступ вернули — панель снова в обходе (скрытие не «залипает»).
    inertBox.removeAttribute('inert');
    assert.deepEqual(panelOrder(), ['inert-panel', 'visible']);
  });

  it('цикл вперёд и назад с возвратом в исходную панель', () => {
    const panels = ['a', 'b', 'c'].map((id) => makePanel(id));
    for (const panel of panels) {
      panel.body.append(makeElement('button'));
    }

    nextPanel();
    assert.equal(activePanel(), 'a');
    nextPanel();
    assert.equal(activePanel(), 'b');
    nextPanel();
    assert.equal(activePanel(), 'c');
    nextPanel();
    assert.equal(activePanel(), 'a', 'последняя → первая');

    prevPanel();
    assert.equal(activePanel(), 'c', 'первая → последняя');
    prevPanel();
    assert.equal(activePanel(), 'b');
  });

  it('единственная панель: F6 и Shift+F6 остаются на ней', () => {
    makePanel('only');
    assert.equal(nextPanel(), true);
    assert.equal(activePanel(), 'only');
    assert.equal(nextPanel(), true);
    assert.equal(activePanel(), 'only');
    assert.equal(prevPanel(), true);
    assert.equal(activePanel(), 'only');
  });

  it('фокус в панели делает её текущей: первый F6 обрамляет её', () => {
    const a = makePanel('a');
    a.body.append(makeElement('button'));
    const b = makePanel('b');
    const button = makeElement('button');
    b.body.append(button);

    // Клик в тело второй панели без F6 — она активна.
    setDocument(button);
    assert.equal(prevPanel(), true);
    assert.equal(activePanel(), 'b', 'Shift+F6 с элементного уровня — рамка текущей панели');
    assert.equal(hasLevelFrame(b.root), true);
  });

  it('фокус внутри вложенной панели выбирает самую глубокую', () => {
    makePanel('editor');
    const tasks = makePanel('tasks', { parentId: 'editor', collapsible: true });
    const row = makeElement('div');
    tasks.body.append(row);

    shim(tasks.root).emit('focusin', { target: row });
    assert.equal(activePanel(), 'tasks');
    assert.equal(prevPanel(), true);
    assert.equal(activePanel(), 'tasks', 'рамка текущей (вложенной) панели');
    nextPanel();
    assert.equal(activePanel(), 'editor', 'цикл: следующий после вложенной — корень');
    prevPanel();
    assert.equal(activePanel(), 'tasks', 'и обратно в ребёнка');
  });

  it('без панелей нажатие не обработано (F6 не перехватывается)', () => {
    assert.equal(hasPanels(), false);
    assert.equal(nextPanel(), false);
    assert.equal(prevPanel(), false);
    assert.equal(activePanel(), null);
    assert.equal(isPanelLevelActive(), false);
  });

  it('родитель, объявленный после ребёнка, всё равно идёт первым; цикл parentId не теряет панели', () => {
    makePanel('child', { parentId: 'parent' });
    makePanel('parent');
    // Ошибка объявления: взаимные родители — панели остаются в обходе.
    makePanel('x', { parentId: 'y' });
    makePanel('y', { parentId: 'x' });

    const order = panelOrder();
    assert.deepEqual(order.slice(0, 2), ['parent', 'child']);
    assert.deepEqual([...order].sort(), ['child', 'parent', 'x', 'y']);
  });
});

describe('панельный уровень: рамка, фокус в body, снятие режима', () => {
  it('первый F6: рамка на текущей панели, DOM-фокус в body, каретка снята', () => {
    const body = makeElement('body');
    const a = makePanel('a');
    const button = makeElement('button');
    a.body.append(button);
    const b = makePanel('b');
    setDocument(button, body);

    assert.equal(nextPanel(), true);
    assert.equal(isPanelLevelActive(), true);
    assert.equal(activePanel(), 'a');
    assert.equal(hasLevelFrame(a.root), true);
    assert.equal(hasLevelFrame(b.root), false);
    assert.ok(activeElement() === body, 'печать никуда не попадает');
    assert.equal(isFocused(button), false, 'каретка/фокус изнутри сняты');
  });

  it('повторные F6/Shift+F6 двигают рамку по циклу; вход в режим — один раз', () => {
    const body = makeElement('body');
    const panels = ['a', 'b', 'c'].map((id) => makePanel(id));
    setDocument(panels[0]!.root, body);

    nextPanel();
    assert.equal(hasLevelFrame(panels[0]!.root), true);
    nextPanel();
    assert.equal(hasLevelFrame(panels[1]!.root), true);
    assert.equal(hasLevelFrame(panels[0]!.root), false, 'рамка одна');
    nextPanel();
    nextPanel();
    assert.equal(activePanel(), 'a', 'цикл');
    prevPanel();
    assert.equal(activePanel(), 'c');
  });

  it('снятие/скрытие панели с рамкой закрывает панельный уровень', () => {
    const body = makeElement('body');
    const a = makePanel('a');
    let hidden = false;
    const b = makePanel('b', { isHidden: () => hidden });
    setDocument(b.root, body);

    nextPanel();
    assert.equal(isPanelLevelActive(), true);
    assert.equal(activePanel(), 'b');
    hidden = true;
    nextPanel();
    assert.equal(isPanelLevelActive(), false, 'рамка была на скрытой панели');
    assert.equal(hasLevelFrame(b.root), false);
    assert.equal(hasLevelFrame(a.root), false);

    const c = makePanel('c');
    setDocument(c.root, body);
    nextPanel();
    assert.equal(activePanel(), 'c');
    removePanel('c');
    assert.equal(isPanelLevelActive(), false, 'снятая панель закрывает режим');
  });

  it('включение и выключение уровня уведомляет слушателей; снятие класса при выходе', () => {
    const body = makeElement('body');
    const a = makePanel('a');
    const button = makeElement('button');
    a.body.append(button);
    setDocument(button, body);
    const seen: Array<[boolean, string | null]> = [];
    const stop = onPanelLevelChange((active, id) => seen.push([active, id]));

    nextPanel();
    assert.deepEqual(seen, [[true, 'a']]);
    runAction('panel.enter');
    stop();
    assert.deepEqual(seen, [
      [true, 'a'],
      [false, 'a'],
    ]);
    assert.equal(hasLevelFrame(a.root), false);
    assert.ok(activeElement() === button, 'Enter вернул фокус внутрь панели');
  });

  it('клик мимо панелей снимает активную панель (следующий F6 — от первой)', () => {
    const body = makeElement('body');
    const listener: { listener?: (event: unknown) => void } = {};
    const doc = {
      activeElement: null as El | null,
      activeElementTracking: true,
      body,
      addEventListener(_type: string, listener: (event: unknown) => void): void {
        this.listener = listener;
      },
      listener: listener.listener,
    };
    (globalThis as unknown as { document: typeof doc }).document = doc;
    makePanel('a');
    const b = makePanel('b');
    doc.activeElement = b.root;

    nextPanel();
    assert.equal(activePanel(), 'b');
    doc.listener?.({ target: makeElement('div') });
    assert.equal(activePanel(), null, 'клик вне панелей');
    nextPanel();
    assert.equal(activePanel(), 'a', 'обход начинается с первой панели');
  });
});

describe('панельный уровень: цель входа', () => {
  it('сохранённый текущий элемент: каретка контейнера восстанавливается и получает фокус', () => {
    const root = makeElement('div');
    const rows = new Map([
      ['a', makeElement('div')],
      ['b', makeElement('div')],
    ]);
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root,
      keys: () => [...rows.keys()],
      elementOf: (key) => rows.get(key) ?? null,
      persist: { read: () => 'b', write: () => undefined },
    });
    const panel = makePanel('tasks', { root, caretContainerId: 'tasks' });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    assert.equal(runAction('panel.enter'), true);
    assert.equal(isPanelLevelActive(), false, 'вход закрывает панельный уровень');
    assert.deepEqual(currentCaret(), { containerId: 'tasks', key: 'b' });
    assert.equal(isFocused(rows.get('b')!), true);
    assert.equal(hasFrame(rows.get('b')!), true, 'рамка каретки на текущем элементе');
  });

  it('нет сохранённой позиции — первая строка непустого списка тела', () => {
    const root = makeElement('div');
    const rows = new Map([
      ['first', makeElement('div')],
      ['second', makeElement('div')],
    ]);
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root,
      keys: () => [...rows.keys()],
      elementOf: (key) => rows.get(key) ?? null,
    });
    const panel = makePanel('tasks', { root, caretContainerId: 'tasks', collapsible: true });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enter');
    assert.deepEqual(currentCaret(), { containerId: 'tasks', key: 'first' });
    assert.equal(isFocused(rows.get('first')!), true);
  });

  it('панель без контейнера каретки входит на последний узел, где был фокус', () => {
    const panel = makePanel('toolbar');
    const first = makeElement('button');
    const second = makeElement('button');
    panel.body.append(first, second);

    // Пользователь ушёл на вторую кнопку; панель это помнит.
    shim(panel.root).emit('focusin', { target: second });
    setDocument(panel.root, makeElement('body'));
    nextPanel();
    runAction('panel.enter');
    assert.equal(isFocused(second), true, 'возврат — на сохранённый текущий узел');
  });

  it('тело пусто, заголовок сворачиваемой панели — цель входа', () => {
    const panel = makePanel('editor', { collapsible: true });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enter');
    assert.equal(panel.header.getAttribute('role'), 'button');
    assert.equal(panel.header.getAttribute('aria-expanded'), 'true');
    assert.equal(isFocused(panel.header), true);
  });

  it('заголовок не интерактивен — первый фокусируемый элемент тела', () => {
    const panel = makePanel('toolbar');
    const first = makeElement('button');
    const second = makeElement('input');
    panel.body.append(makeElement('span'), first, second);
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enter');
    assert.equal(isFocused(first), true);
    assert.equal(isFocused(second), false);
    assert.equal(isFocused(panel.header), false);
  });

  it('панель без объявленного тела: цель входа — первый фокусируемый узел корня', () => {
    const panel = makePanel('toolbar');
    const button = makeElement('button');
    panel.root.append(button);
    declarePanel({ id: 'toolbar', labelKey: LABEL_KEY, root: panel.root });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enter');
    assert.equal(isFocused(button), true, 'вход встаёт на первую кнопку, а не на регион');
    assert.equal(isFocused(panel.root), false);
  });

  it('в панели нет фокусируемого — фокус на саму панель с tabindex=-1', () => {
    const panel = makePanel('empty');
    panel.body.append(makeElement('span'));
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enter');
    assert.equal(isFocused(panel.root), true);
    assert.equal(panel.root.tabIndex, -1, 'панель — не точка остановки Tab');
  });

  it('Tab входит с начала обхода и пропускает кнопку сворачивания', () => {
    const panel = makePanel('editor', { collapsible: true });
    const first = makeElement('button');
    const second = makeElement('input');
    panel.body.append(first, second);
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enterTab');
    assert.equal(isFocused(first), true, 'заголовок-кнопка сворачивания пропущен');
    assert.equal(isFocused(panel.header), false);
  });

  it('Shift+Tab входит с конца обхода', () => {
    const panel = makePanel('editor', { collapsible: true });
    const first = makeElement('button');
    const lastButton = makeElement('button');
    panel.body.append(first, lastButton);
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.enterTabPrev');
    assert.equal(isFocused(lastButton), true);
  });

  it('Enter на свёрнутой панели разворачивает её и входит на сохранённую строку', () => {
    const root = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'filters',
      mechanic: 'roving',
      root,
      keys: () => ['row'],
      elementOf: () => row,
      persist: { read: () => 'row', write: () => undefined },
    });
    const calls: boolean[] = [];
    let collapsed = true;
    const panel = makePanel('filters', {
      root,
      caretContainerId: 'filters',
      collapsible: true,
      getCollapsed: () => collapsed,
      setCollapsed: (next) => {
        collapsed = next;
        calls.push(next);
      },
    });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    assert.equal(hasLevelFrame(panel.root), true, 'свёрнутая панель в обходе');
    runAction('panel.enter');
    assert.deepEqual(calls, [false], 'Enter разворачивает панель');
    assert.equal(panel.body.hasAttribute('inert'), false);
    assert.deepEqual(currentCaret(), { containerId: 'filters', key: 'row' });
    assert.equal(isFocused(row), true);
  });

  it('Escape на свёрнутой панели не разворачивает её — фокус на заголовке', () => {
    const calls: boolean[] = [];
    const panel = makePanel('filters', {
      collapsible: true,
      getCollapsed: () => true,
      setCollapsed: (collapsed) => calls.push(collapsed),
    });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.escape');
    assert.deepEqual(calls, [], 'паттерн отмены: без разворота');
    assert.equal(isFocused(panel.header), true);
    assert.equal(panel.body.hasAttribute('inert'), true, 'тело осталось вне Tab');
  });

  it('Escape на развёрнутой панели возвращает фокус к сохранённому элементу', () => {
    const panel = makePanel('toolbar');
    const button = makeElement('button');
    panel.body.append(button);
    shim(panel.root).emit('focusin', { target: button });
    setDocument(panel.root, makeElement('body'));

    nextPanel();
    runAction('panel.escape');
    assert.equal(isFocused(button), true);
  });

  it('программный прыжок (F6+Enter) входит в панель и разворачивает свёрнутую', () => {
    const panel = makePanel('editor', { collapsible: true });
    const first = makeElement('button');
    panel.body.append(first);
    setDocument(null);

    assert.equal(jumpToPanel('editor'), true);
    assert.equal(isFocused(panel.header), true, 'заголовок-кнопка — первая цель входа');
    assert.equal(isPanelLevelActive(), false);

    panel.handle.setCollapsed(true);
    assert.equal(jumpToPanel('editor'), true);
    assert.equal(panel.handle.collapsed(), false, 'свёрнутая разворачивается');
    assert.equal(isFocused(panel.header), true);
    assert.equal(jumpToPanel('missing'), false);

    // Несворачиваемая панель без сохранённой позиции: первый фокусируемый тела
    // (так прыжок в редактор попадает в поле наименования, замечание 9f500b76).
    const plain = makePanel('plain');
    const target = makeElement('button');
    plain.body.append(target);
    assert.equal(jumpToPanel('plain'), true);
    assert.equal(isFocused(target), true);
  });
});

describe('панельный уровень: Space и Ctrl+↑/↓', () => {
  it('Space на рамке сворачивает и разворачивает панель, фокус остаётся в body', () => {
    const body = makeElement('body');
    let collapsed = false;
    const panel = makePanel('filters', {
      collapsible: true,
      getCollapsed: () => collapsed,
      setCollapsed: (next) => {
        collapsed = next;
      },
    });
    setDocument(panel.root, body);

    nextPanel();
    runAction('panel.toggle');
    assert.equal(collapsed, true);
    assert.equal(panel.header.getAttribute('aria-expanded'), 'false');
    assert.equal(hasLevelFrame(panel.root), true, 'рамка остаётся');
    assert.ok(activeElement() === body, 'фокус не уходит в панель');
    assert.equal(hasFrame(panel.body), false);

    runAction('panel.toggle');
    assert.equal(collapsed, false);
  });

  it('Ctrl+↑ сворачивает, Ctrl+↓ разворачивает; на несворачиваемой — нажатие гасится', () => {
    const body = makeElement('body');
    let collapsed = false;
    const panel = makePanel('filters', {
      collapsible: true,
      getCollapsed: () => collapsed,
      setCollapsed: (next) => {
        collapsed = next;
      },
    });
    const plain = makePanel('toolbar');
    setDocument(panel.root, body);

    nextPanel();
    assert.equal(runAction('panel.collapse'), true);
    assert.equal(collapsed, true);
    assert.equal(runAction('panel.expand'), true);
    assert.equal(collapsed, false);

    nextPanel();
    assert.equal(activePanel(), 'toolbar');
    assert.equal(runAction('panel.collapse'), true, 'событие проглочено — страница не прокрутится');
    assert.equal(isPanelLevelActive(), true);
    assert.equal(plain.header.getAttribute('aria-expanded'), null);
  });
});

describe('панельный уровень: стрелки-геометрия', () => {
  function frameAt(panel: { root: El; body: El }): void {
    const body = makeElement('body');
    setDocument(panel.root, body);
    nextPanel();
    assert.equal(isPanelLevelActive(), true);
  }

  it('два столбца: ←/→ выбирают панель в стороне; пустое направление не двигает рамку', () => {
    const left = makePanel('left');
    const right = makePanel('right');
    setRect(left.root, 0, 0, 100, 100);
    setRect(right.root, 200, 0, 100, 100);
    frameAt(left);

    assert.equal(runAction('panel.move.left'), true, 'слева ничего нет — нажатие проглочено');
    assert.equal(activePanel(), 'left');
    assert.equal(runAction('panel.move.right'), true);
    assert.equal(activePanel(), 'right');
    assert.equal(hasLevelFrame(right.root), true);
    assert.equal(hasLevelFrame(left.root), false);
  });

  it('два этажа и диагональ: ↑/↓ ведут по вертикали, диагональная панель не перебивает прямую', () => {
    const top = makePanel('top');
    const bottom = makePanel('bottom');
    const diagonal = makePanel('diagonal');
    setRect(top.root, 0, 0, 100, 100);
    setRect(bottom.root, 0, 200, 100, 100);
    setRect(diagonal.root, 300, 220, 100, 100);
    frameAt(top);

    assert.equal(runAction('panel.move.down'), true);
    assert.equal(activePanel(), 'bottom', 'панель прямо под текущей важнее диагональной');

    assert.equal(runAction('panel.move.up'), true);
    assert.equal(activePanel(), 'top');
  });

  it('полуплоскость: панель «позади» не выбирается стрелкой вперёд', () => {
    const center = makePanel('center');
    const behind = makePanel('behind');
    const ahead = makePanel('ahead');
    setRect(center.root, 100, 0, 100, 100);
    setRect(behind.root, 0, 0, 100, 100);
    setRect(ahead.root, 300, 0, 100, 100);
    frameAt(center);

    assert.equal(runAction('panel.move.right'), true);
    assert.equal(activePanel(), 'ahead');
  });

  it('скрытая панель не кандидат; свёрнутая участвует своим прямоугольником', () => {
    const center = makePanel('center');
    let hidden = true;
    const hiddenPanel = makePanel('hidden', { isHidden: () => hidden });
    const collapsed = makePanel('collapsed', { collapsible: true, getCollapsed: () => true });
    setRect(center.root, 0, 0, 100, 100);
    setRect(hiddenPanel.root, 200, 0, 100, 100);
    setRect(collapsed.root, 0, 200, 100, 20);
    frameAt(center);

    assert.equal(runAction('panel.move.right'), true);
    assert.equal(activePanel(), 'center', 'скрытая панель не выбрана');
    assert.equal(runAction('panel.move.down'), true);
    assert.equal(activePanel(), 'collapsed');
    hidden = false;
  });

  it('регресс bfe89e22: ← из закреплённого справа редактора выбирает плекс, не строку поиска', () => {
    // Раскладка «Основного» из живой пробы (1264×729): строка поиска тянется во
    // всю ширину НАД холстом и редактором, поэтому её центр ближе к центру
    // редактора, чем центр широкого плекса; полуплоскость шага её отсекает.
    const toolbar = makePanel('workspace.toolbar');
    const search = makePanel('workspace.search');
    const canvas = makePanel('workspace.canvas');
    const editor = makePanel('workspace.editor');
    setRect(toolbar.root, 0, 38, 1264, 46);
    setRect(search.root, 0, 84, 1264, 43);
    setRect(canvas.root, 0, 127, 924, 602);
    setRect(editor.root, 924, 127, 340, 602);
    frameAt(editor);

    assert.equal(runAction('panel.move.left'), true);
    assert.equal(activePanel(), 'workspace.canvas', '← из редактора ведёт в плекс');

    assert.equal(runAction('panel.move.left'), true);
    assert.equal(
      activePanel(),
      'workspace.canvas',
      'слева от плекса панелей нет — нажатие гасится',
    );

    assert.equal(runAction('panel.move.right'), true);
    assert.equal(activePanel(), 'workspace.editor');
    assert.equal(runAction('panel.move.up'), true);
    assert.equal(activePanel(), 'workspace.search', 'над редактором — строка поиска');
  });

  it('регресс 326617e8: строка поиска внутри холста — ← из редактора ведёт в плекс', () => {
    // Раскладка «Основного» после ADR d5430278 (задача 4c1d1fa6): строка
    // поиска физически вложена в контейнер холста, их правые края совпадают
    // с левым краем редактора. Порядок объявления (F6) прежний — строка
    // поиска раньше холста, поэтому равенство зазоров решает перпендикулярное
    // перекрытие: холст перекрывает редактор по вертикали целиком.
    const toolbar = makePanel('workspace.toolbar');
    const search = makePanel('workspace.search');
    const canvas = makePanel('workspace.canvas');
    const editor = makePanel('workspace.editor');
    setRect(toolbar.root, 0, 38, 1268, 46);
    setRect(search.root, 0, 84, 928, 43);
    setRect(canvas.root, 0, 84, 928, 650);
    setRect(editor.root, 928, 84, 340, 650);
    frameAt(editor);

    assert.equal(runAction('panel.move.left'), true);
    assert.equal(activePanel(), 'workspace.canvas', '← из редактора ведёт в плекс');
    assert.equal(runAction('panel.move.up'), true);
    assert.equal(activePanel(), 'workspace.toolbar', 'над холстом — переключатели');
    assert.equal(runAction('panel.move.down'), true);
    assert.equal(
      activePanel(),
      'workspace.search',
      '↓ из переключателей — строка поиска: перекрытия равны, порядок объявления прежний',
    );
  });
});

describe('панельный уровень: клавиатурный контекст', () => {
  it('Escape панельного уровня приоритетнее локального escape-перехватчика', () => {
    const body = makeElement('body');
    const panel = makePanel('a');
    const button = makeElement('button');
    panel.body.append(button);
    setDocument(button, body);

    let localEscaped = false;
    keymapInternals.reset();
    actionRegistryInternals.reset();
    defineActions(PANEL_ACTION_DEFS);
    defineKeyContext({
      id: 'search-panel-probe',
      bindings: [
        {
          command: 'search.panel.escape.probe',
          chord: 'Escape',
          run: () => {
            localEscaped = true;
            return true;
          },
        },
      ],
    });
    pushKeyContext('search-panel-probe');

    nextPanel();
    assert.equal(dispatchKeyEvent(keyEvent('Escape')), true);
    assert.equal(localEscaped, false, 'панельный уровень на вершине стека');
    assert.equal(isPanelLevelActive(), false, 'Escape вернул фокус внутрь панели');
    assert.ok(activeElement() === button);
  });

  it('при открытом модальном диалоге клавиши панельного уровня молчат', () => {
    const body = makeElement('body');
    const panel = makePanel('a');
    const button = makeElement('button');
    panel.body.append(button);
    setDocument(button, body);
    nextPanel();

    setGlobalBlockPredicate(() => true);
    try {
      assert.equal(dispatchKeyEvent(keyEvent('Enter')), false);
      assert.equal(isPanelLevelActive(), true, 'диалог не снимает рамку');
    } finally {
      setGlobalBlockPredicate(null);
    }
  });
});

describe('панельное дерево: заголовок-кнопка', () => {
  it('Space и Enter переключают свёрнутость и обновляют aria-expanded', () => {
    const calls: boolean[] = [];
    const panel = makePanel('editor', {
      collapsible: true,
      setCollapsed: (collapsed) => calls.push(collapsed),
    });

    let prevented = false;
    shim(panel.header).emit('keydown', {
      key: ' ',
      target: panel.header,
      preventDefault: () => (prevented = true),
    });
    assert.deepEqual(calls, [true]);
    assert.equal(prevented, true, 'Space не прокручивает страницу');
    assert.equal(panel.header.getAttribute('aria-expanded'), 'false');
    assert.equal(panel.body.hasAttribute('inert'), true);

    shim(panel.header).emit('keydown', {
      key: 'Enter',
      target: panel.header,
      preventDefault: () => undefined,
    });
    assert.deepEqual(calls, [true, false]);
    assert.equal(panel.header.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.body.hasAttribute('inert'), false);
  });

  it('Space/Enter с кнопки в заголовке панели не переключают панель', () => {
    const calls: boolean[] = [];
    const panel = makePanel('editor', {
      collapsible: true,
      setCollapsed: (collapsed) => calls.push(collapsed),
    });
    const action = makeElement('button');
    panel.header.append(action);

    let prevented = false;
    shim(action).emit('keydown', {
      key: 'Enter',
      target: action,
      preventDefault: () => (prevented = true),
    });
    assert.deepEqual(calls, [], 'кнопка заголовка обрабатывает клавишу сама');
    assert.equal(prevented, false);
    assert.equal(panel.header.getAttribute('aria-expanded'), 'true');
  });

  it('живое состояние getCollapsed перечитывается после внешнего сворачивания', () => {
    let collapsed = false;
    const panel = makePanel('editor', { collapsible: true, getCollapsed: () => collapsed });
    assert.equal(panel.header.getAttribute('aria-expanded'), 'true');

    collapsed = true;
    panel.handle.sync();
    assert.equal(panel.header.getAttribute('aria-expanded'), 'false');
    assert.equal(panel.body.hasAttribute('inert'), true);
  });

  it('клик по заголовку модуль не перехватывает', () => {
    const panel = makePanel('editor', { collapsible: true });
    assert.equal(shim(panel.header).listeners.click, undefined, 'клик остаётся владельцу');
  });

  it('несворачиваемая панель кнопкой не становится и aria-expanded не несёт', () => {
    const panel = makePanel('toolbar');
    assert.equal(panel.header.hasAttribute('role'), false);
    assert.equal(panel.header.hasAttribute('aria-expanded'), false);
    assert.equal(panel.header.hasAttribute('aria-controls'), false);
    assert.equal(panel.header.classList.contains(UI_PANEL_HEADER_CLASS), false);
  });

  it('перерегистрация несворачиваемой панели снимает заголовок-кнопку', () => {
    const panel = makePanel('editor', { collapsible: true });
    assert.equal(panel.header.classList.contains(UI_PANEL_HEADER_CLASS), true);
    declarePanel({
      id: 'editor',
      labelKey: LABEL_KEY,
      root: panel.root,
      header: panel.header,
      body: panel.body,
    });
    assert.equal(panel.header.hasAttribute('role'), false);
    assert.equal(panel.header.classList.contains(UI_PANEL_HEADER_CLASS), false);
  });
});

describe('панельное дерево: регион и снятие', () => {
  it('панель — region с подписью из словаря', () => {
    const panel = makePanel('toolbar');
    assert.equal(panel.root.getAttribute('role'), 'region');
    assert.equal(panel.root.getAttribute('aria-label'), t(LABEL_KEY));
    assert.equal(panel.root.classList.contains(UI_PANEL_CLASS), true);
  });

  it('перерегистрация с новым телом применяет inert к новому узлу', () => {
    const panel = makePanel('tasks', { collapsible: true, getCollapsed: () => true });
    assert.equal(panel.body.hasAttribute('inert'), true);
    const replacement = makeElement('div');
    declarePanel({
      id: 'tasks',
      labelKey: LABEL_KEY,
      root: panel.root,
      header: panel.header,
      body: replacement,
      collapsible: true,
      getCollapsed: () => true,
    });
    assert.equal(replacement.hasAttribute('inert'), true, 'новое тело снова вне Tab');
    assert.equal(replacement.getAttribute('aria-hidden'), 'true');
    assert.equal(panel.body.hasAttribute('inert'), false, 'с прежнего тела признаки модуля сняты');
    assert.equal(panel.body.hasAttribute('aria-hidden'), false);
  });

  it('чужой inert и aria-hidden переживают сворачивание и разворачивание', () => {
    const panel = makePanel('tasks', { collapsible: true });
    // Атрибуты поставил владелец до первого сворачивания.
    panel.body.setAttribute('inert', '');
    panel.body.setAttribute('aria-hidden', 'true');

    panel.handle.setCollapsed(true);
    assert.equal(panel.body.hasAttribute('inert'), true);
    panel.handle.setCollapsed(false);
    assert.equal(panel.body.hasAttribute('inert'), true, 'чужой inert модуль не снимает');
    assert.equal(panel.body.getAttribute('aria-hidden'), 'true', 'чужой aria-hidden цел');
  });

  it('перерегистрация свёрнутой панели как несворачиваемой снимает inert и aria-hidden', () => {
    const panel = makePanel('tasks', { collapsible: true, getCollapsed: () => true });
    assert.equal(panel.body.hasAttribute('inert'), true, 'свёрнутая панель ушла из Tab');
    assert.equal(panel.header.getAttribute('aria-expanded'), 'false');

    // Владелец переобъявил панель без сворачивания (например, режим экрана).
    declarePanel({
      id: 'tasks',
      labelKey: LABEL_KEY,
      root: panel.root,
      header: panel.header,
      body: panel.body,
    });

    assert.equal(panel.body.hasAttribute('inert'), false, 'тело снова доступно');
    assert.equal(panel.body.hasAttribute('aria-hidden'), false);
    assert.equal(panel.header.hasAttribute('aria-expanded'), false, 'заголовок больше не кнопка');
  });

  it('id тела уникальны для aria-controls', () => {
    const first = makePanel('editor', { collapsible: true });
    const second = makePanel('editor-tasks', { parentId: 'editor', collapsible: true });
    assert.notEqual(first.body.id, '', 'id тела выдан');
    assert.notEqual(second.body.id, '');
    assert.notEqual(first.body.id, second.body.id, 'дубли DOM-id запрещены');
    assert.equal(first.header.getAttribute('aria-controls'), first.body.id);
    assert.equal(second.header.getAttribute('aria-controls'), second.body.id);
  });

  it('снятие панели убирает её из обхода и сбрасывает активную', () => {
    makePanel('a');
    makePanel('b');
    nextPanel();
    assert.equal(activePanel(), 'a');

    removePanel('a');
    assert.deepEqual(panelOrder(), ['b']);
    assert.equal(activePanel(), null);
    nextPanel();
    assert.equal(activePanel(), 'b');
  });
});

describe('панельное дерево: прыжок в отборы (Ctrl+Shift+O, требование 0c1e12f6)', () => {
  it('вне экрана с панелью отбора действие недоступно и ничего не делает', () => {
    assert.equal(filterPanelsJumpAvailable(), false);
    assert.equal(jumpToFilterPanels(), false);
  });

  it('рукоятка экрана показывает скрытую панель и входит в неё (без toggle)', () => {
    let shown = 0;
    const panel = makePanel('filters');
    const target = makeElement('button');
    panel.body.append(target);
    setDocument(null);
    const release = registerFilterPanelsControl({
      isAvailable: () => true,
      show: () => {
        shown += 1;
        return true;
      },
      panelId: () => 'filters',
    });
    assert.equal(filterPanelsJumpAvailable(), true);
    assert.equal(jumpToFilterPanels(), true);
    assert.equal(shown, 1, 'прыжок показывает панель, а не переключает её');
    assert.equal(isFocused(target), true, 'вход — тот же путь, что F6+Enter');

    release();
    assert.equal(filterPanelsJumpAvailable(), false, 'экран размонтирован — действие молчит');
    assert.equal(jumpToFilterPanels(), false);
  });

  it('показать нельзя — прыжок возвращает false и фокус не трогает', () => {
    const panel = makePanel('filters');
    const release = registerFilterPanelsControl({
      isAvailable: () => true,
      show: () => false,
      panelId: () => 'filters',
    });
    assert.equal(jumpToFilterPanels(), false);
    assert.equal(isFocused(panel.header), false);
    release();
  });

  it('отписка старого экрана не снимает новую рукоятку', () => {
    const releaseOld = registerFilterPanelsControl({
      isAvailable: () => true,
      show: () => true,
      panelId: () => 'old',
    });
    const releaseNew = registerFilterPanelsControl({
      isAvailable: () => true,
      show: () => true,
      panelId: () => 'new',
    });
    releaseOld();
    assert.equal(filterPanelsJumpAvailable(), true, 'действует рукоятка нового экрана');
    releaseNew();
    assert.equal(filterPanelsJumpAvailable(), false);
  });
});

describe('панельное дерево: предикат и эквивалентность прыжка (требование 0c1e12f6)', () => {
  it('canJumpToPanel молчит для необъявленной и скрытой панели', () => {
    const visible = makePanel('visible');
    const hiddenPanel = makePanel('hidden-panel');
    hiddenPanel.root.hidden = true;
    setDocument(null);

    assert.equal(canJumpToPanel('visible'), true);
    assert.equal(canJumpToPanel('hidden-panel'), false, 'панель скрыта корнем (hidden)');
    assert.equal(canJumpToPanel('missing'), false, 'панели нет на экране');
    visible.handle.remove();
  });

  it('прыжок и F6+Enter ставят каретку в одну и ту же цель', () => {
    const panel = makePanel('editor', { collapsible: true });
    const target = makeElement('button');
    panel.body.append(target);
    setDocument(makeElement('body'));

    // F6 → рамка на панели, Enter → вход (свёрнутая разворачивается).
    panel.handle.setCollapsed(true);
    assert.equal(nextPanel(), true);
    runAction('panel.enter');
    const afterF6Enter = activeElement();
    assert.ok(afterF6Enter === panel.header, 'F6+Enter: первая цель входа');

    // Тот же вход программно: цель каретки совпадает, панельный уровень снят.
    panel.handle.setCollapsed(true);
    setDocument(makeElement('body'));
    assert.equal(jumpToPanel('editor'), true);
    assert.ok(activeElement() === afterF6Enter, 'прыжок эквивалентен F6+Enter');
    assert.equal(isPanelLevelActive(), false, 'промежуточная рамка не включается');
    assert.equal(hasLevelFrame(panel.root), false, 'рамка панельного уровня не рисуется');
  });
});

describe('панельное дерево: слушатели программного перехода (задача 02a99e32, круг 3)', () => {
  it('слушатель получает id панели ПОСЛЕ расстановки фокуса', () => {
    const first = makeElement('button');
    const second = makeElement('button');
    const seen: { id: string; firstFocused: boolean; secondFocused: boolean }[] = [];
    const stop = onPanelEnter((id) => {
      seen.push({
        id,
        firstFocused: activeElement() === first,
        secondFocused: activeElement() === second,
      });
    });
    makePanel('a', { firstFocusable: () => first });
    makePanel('b', { firstFocusable: () => second });

    jumpToPanel('a');
    jumpToPanel('b');
    stop();

    assert.deepEqual(
      seen,
      [
        { id: 'a', firstFocused: true, secondFocused: false },
        { id: 'b', firstFocused: false, secondFocused: true },
      ],
      'экран узнаёт о переходе уже с фокусом в целевой панели (поиск по нему решает, закрываться ли)',
    );
  });

  it('отписка и reset снимают слушателей перехода', () => {
    let calls = 0;
    const stop = onPanelEnter(() => {
      calls += 1;
    });
    makePanel('a', { firstFocusable: () => makeElement('button') });
    jumpToPanel('a');
    stop();
    jumpToPanel('a');
    assert.equal(calls, 1, 'после отписки переходы не приходят');

    onPanelEnter(() => {
      calls += 1;
    });
    panelNavInternals.reset();
    assert.equal(calls, 1, 'reset панельного дерева снимает и слушателей перехода');
  });
});

describe('панельное дерево: сброс режима', () => {
  it('reset снимает рамку, контекст и слушателей уровня', () => {
    const body = makeElement('body');
    const panel = makePanel('a');
    setDocument(panel.root, body);
    let calls = 0;
    onPanelLevelChange(() => {
      calls += 1;
    });
    nextPanel();
    assert.equal(calls, 1);
    assert.equal(hasLevelFrame(panel.root), true);

    panelNavInternals.reset();
    assert.equal(hasLevelFrame(panel.root), false);
    assert.equal(isPanelLevelActive(), false);
    assert.equal(PANEL_LEVEL_CONTEXT_ID.length > 0, true, 'контекст имеет стабильный id');
    assert.equal(isFocused(panel.root), false);
  });
});

describe('вход в свёрнутую панель: асинхронно пересобранное тело', () => {
  it('фокус повторяется после вставки тела (Enter — разворот и вход одним шагом)', async () => {
    const root = makeElement('div');
    let collapsed = true;
    let rowButton: El | null = null;
    const spec = {
      id: 'async-body',
      labelKey: LABEL_KEY,
      root,
      collapsible: true,
      getCollapsed: () => collapsed,
      setCollapsed: (value: boolean): void => {
        collapsed = value;
        if (value) return;
        // Тело сворачиваемой панели в клиенте вставляется промисом
        // (`collapsible.apply`): до микрозадачи узлов в документе нет.
        void Promise.resolve().then(() => {
          const body = makeElement('div');
          rowButton = makeElement('button');
          body.append(rowButton);
          declarePanel({ ...spec, body });
        });
      },
    } satisfies PanelSpec;
    declarePanel(spec);
    registerCaretContainer({
      id: 'async-body',
      mechanic: 'roving',
      root,
      keys: () => (rowButton === null ? [] : ['row']),
      elementOf: () => rowButton,
      persist: { read: () => 'row', write: () => undefined },
    });

    nextPanel();
    assert.equal(hasLevelFrame(root), true, 'первый F6 ставит рамку');
    runAction('panel.enter');
    assert.equal(isPanelLevelActive(), false, 'уровень снят сразу');
    assert.ok(activeElement() === root, 'синхронный вход попал в пустое тело');

    await Promise.resolve();
    await Promise.resolve();
    assert.ok(activeElement() === rowButton, 'повтор входа — на строку вставленного тела');
    assert.equal(isFocused(rowButton!), true);
  });
});
