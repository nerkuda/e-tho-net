/**
 * Панельное дерево рабочего стола — регионы окна и обход F6 (ТП 5, ADR
 * `5480424c`, элемент `af1b8485`, требования `cced8e02`/`dbd411e1`/`7cf92fd8`/
 * `6d842f7c`/`0f4d4571`/`80b15fe0`, задача 59271539): `lib/ui/panel-nav.ts`.
 *
 * Проверяем то, за что отвечает модуль, а не экраны:
 *   • порядок обхода — pre-order по объявлению (`parentId`), скрытые панели вне
 *     обхода, цикл вперёд/назад, единственная панель;
 *   • все ветви цели входа: текущий элемент (каретка), заголовок, первый
 *     фокусируемый элемент тела, сама панель;
 *   • свёрнутая панель остаётся в обходе, тело вне Tab (`inert`/`aria-hidden`),
 *     каретка из тела переезжает на заголовок;
 *   • заголовок-кнопка: `role="button"`, `aria-expanded`, `aria-controls`,
 *     Space/Enter переключают, клик модуль не трогает, несворачиваемая панель
 *     кнопкой не становится;
 *   • регион: `role="region"` и подпись из словаря.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`); фокус окна
 * подставляется глобальным `document.activeElement`.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { t } from '../src/renderer/lib/i18n.js';
import {
  CARET_FRAME_CLASS,
  applyCaretFrame,
  currentCaret,
  currentElementInternals,
  registerCaretContainer,
  setCurrent,
} from '../src/renderer/lib/ui/current-element.js';
import {
  UI_PANEL_CLASS,
  UI_PANEL_HEADER_CLASS,
  activePanel,
  declarePanel,
  filterPanelsToggleAvailable,
  hasPanels,
  nextPanel,
  onPanelEnter,
  panelNavInternals,
  panelOrder,
  prevPanel,
  registerFilterPanelsToggle,
  removePanel,
  toggleFilterPanels,
  type PanelSpec,
} from '../src/renderer/lib/ui/panel-nav.js';

type El = HTMLElement;

/** Подпись региона: любой существующий ключ словаря (подпись — забота словаря). */
const LABEL_KEY = 'action.scope.global';

/** Заглушка окна: модуль читает `document.activeElement`. */
function setActive(element: El | null): void {
  (globalThis as unknown as { document: { activeElement: El | null } }).document = {
    activeElement: element,
  };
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
  const root = makeElement('div');
  const header = makeElement('div');
  const body = makeElement('div');
  root.append(header, body);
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

beforeEach(() => {
  // Модуль различает вложенные контролы через `instanceof HTMLElement`.
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
  panelNavInternals.reset();
  currentElementInternals.reset();
  setActive(null);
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

    // Обход идёт по видимым: search не становится целью.
    nextPanel();
    assert.equal(activePanel(), 'toolbar');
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

  it('фокус в панели делает её активной: следующий обход идёт от неё', () => {
    const a = makePanel('a');
    a.body.append(makeElement('button'));
    const b = makePanel('b');
    const button = makeElement('button');
    b.body.append(button);

    // Клик в тело второй панели без F6 — она активна.
    setActive(button);
    assert.equal(prevPanel(), true);
    assert.equal(activePanel(), 'a', 'Shift+F6 из b ведёт в a, а не замыкает на b');
  });

  it('фокус внутри вложенной панели выбирает самую глубокую', () => {
    makePanel('editor');
    const tasks = makePanel('tasks', { parentId: 'editor', collapsible: true });
    const row = makeElement('div');
    tasks.body.append(row);

    shim(tasks.root).emit('focusin', { target: row });
    assert.equal(activePanel(), 'tasks');
    assert.equal(prevPanel(), true);
    assert.equal(activePanel(), 'editor', 'родитель вложенной панели');
    assert.equal(nextPanel(), true);
    assert.equal(activePanel(), 'tasks', 'и обратно в ребёнка');
  });

  it('панель без контейнера входит на последний узел, где был фокус', () => {
    const panel = makePanel('toolbar');
    const first = makeElement('button');
    const second = makeElement('button');
    panel.body.append(first, second);

    nextPanel();
    assert.equal(isFocused(first), true, 'первый вход — первый фокусируемый');
    // Пользователь ушёл на вторую кнопку; панель это помнит.
    shim(panel.root).emit('focusin', { target: second });
    assert.equal(activePanel(), 'toolbar');

    makePanel('other');
    nextPanel();
    assert.equal(activePanel(), 'other');
    prevPanel();
    assert.equal(activePanel(), 'toolbar');
    assert.equal(isFocused(second), true, 'возврат — на сохранённый текущий узел');
  });

  it('без панелей нажатие не обработано (F6 не перехватывается)', () => {
    assert.equal(hasPanels(), false);
    assert.equal(nextPanel(), false);
    assert.equal(prevPanel(), false);
    assert.equal(activePanel(), null);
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

describe('панельное дерево: цель входа', () => {
  it('сохранённый текущий элемент панели: каретка восстанавливается и получает фокус', () => {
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
    makePanel('tasks', { root, caretContainerId: 'tasks' });

    assert.equal(nextPanel(), true);
    assert.deepEqual(currentCaret(), { containerId: 'tasks', key: 'b' });
    assert.equal(isFocused(rows.get('b')!), true, 'каретка ставится до перехода');
    assert.equal(hasFrame(rows.get('b')!), true, 'рамка каретки на текущем элементе');
  });

  it('текущий элемент в памяти контейнера (без персиста) тоже восстанавливается', () => {
    const root = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'panel-list',
      mechanic: 'roving',
      root,
      keys: () => ['only'],
      elementOf: () => row,
    });
    setCurrent('panel-list', 'only');
    makePanel('panel-list', { root });

    nextPanel();
    assert.deepEqual(currentCaret(), { containerId: 'panel-list', key: 'only' });
    assert.equal(isFocused(row), true);
  });

  it('панель-список без сохранённой позиции встаёт на первую строку, а не на заголовок', () => {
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
    makePanel('tasks', { root, caretContainerId: 'tasks', collapsible: true });

    // Сценарий «Основное без мыши»: F6 из комментария — каретка на строке задач.
    nextPanel();
    assert.deepEqual(currentCaret(), { containerId: 'tasks', key: 'first' });
    assert.equal(isFocused(rows.get('first')!), true);
    assert.equal(hasFrame(rows.get('first')!), true);
  });

  it('заголовок интерактивен — фокус на него; у сворачиваемой панели он кнопка', () => {
    const panel = makePanel('editor', { collapsible: true });
    panel.body.append(makeElement('button'));

    nextPanel();
    assert.equal(panel.header.getAttribute('role'), 'button');
    assert.equal(panel.header.tabIndex, 0);
    assert.equal(panel.header.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.header.getAttribute('aria-controls'), panel.body.id);
    assert.equal(isFocused(panel.header), true, 'заголовок важнее первого элемента тела');
  });

  it('заголовок не интерактивен — первый фокусируемый элемент тела', () => {
    const panel = makePanel('toolbar');
    const first = makeElement('button');
    const second = makeElement('input');
    panel.body.append(makeElement('span'), first, second);

    nextPanel();
    assert.equal(isFocused(first), true);
    assert.equal(isFocused(second), false);
    assert.equal(isFocused(panel.header), false);
  });

  it('панель без объявленного тела: цель входа — первый фокусируемый узел корня', () => {
    const panel = makePanel('toolbar');
    const button = makeElement('button');
    panel.root.append(button);
    // Панель-полоса (виды, строка поиска) тела не объявляет: переобъявление без `body`.
    declarePanel({ id: 'toolbar', labelKey: LABEL_KEY, root: panel.root });

    nextPanel();
    assert.equal(isFocused(button), true, 'F6 встаёт на первую кнопку, а не на регион');
    assert.equal(isFocused(panel.root), false);
  });

  it('запасной поиск по корню не заходит во вложенную панель', () => {
    const editor = makePanel('editor');
    declarePanel({ id: 'editor', labelKey: LABEL_KEY, root: editor.root });
    const tasksRoot = makeElement('div');
    declarePanel({ id: 'tasks', parentId: 'editor', labelKey: LABEL_KEY, root: tasksRoot });
    const nestedButton = makeElement('button');
    tasksRoot.append(nestedButton);
    const ownButton = makeElement('button');
    editor.root.append(tasksRoot, ownButton);

    nextPanel();
    assert.equal(activePanel(), 'editor');
    assert.equal(isFocused(ownButton), true, 'фокус — в разметке своей панели');
    assert.equal(isFocused(nestedButton), false, 'чужая панель имеет свою цель входа');
  });

  it('первого фокусируемого можно отдать колбэком владельца (виртуализация)', () => {
    const panel = makePanel('canvas');
    const target = makeElement('div');
    declarePanel({
      id: 'canvas',
      labelKey: LABEL_KEY,
      root: panel.root,
      header: panel.header,
      body: panel.body,
      firstFocusable: () => target,
    });

    nextPanel();
    assert.equal(isFocused(target), true);
  });

  it('в панели нет фокусируемого — фокус на саму панель с tabindex=-1', () => {
    const panel = makePanel('empty');
    panel.body.append(makeElement('span'));

    nextPanel();
    assert.equal(isFocused(panel.root), true);
    assert.equal(panel.root.tabIndex, -1, 'панель — не точка остановки Tab');
  });

  it('свёрнутая панель: цель — заголовок, тело вне Tab, каретка из тела на заголовке', () => {
    const panel = makePanel('tasks', { collapsible: true, getCollapsed: () => true });
    const button = makeElement('button');
    panel.body.append(button);

    nextPanel();
    assert.equal(isFocused(panel.header), true);
    assert.equal(panel.header.getAttribute('aria-expanded'), 'false');
    assert.equal(panel.body.hasAttribute('inert'), true, 'тело свёрнутой панели вне Tab');
    assert.equal(panel.body.getAttribute('aria-hidden'), 'true');
    assert.equal(isFocused(button), false);
  });

  it('сворачивание панели с кареткой в теле переводит её на заголовок', () => {
    const listRoot = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root: listRoot,
      keys: () => ['r'],
      elementOf: () => row,
      persist: { read: () => 'r', write: () => undefined },
    });
    const panel = makePanel('tasks', { collapsible: true, caretContainerId: 'tasks' });
    nextPanel();
    assert.deepEqual(currentCaret(), { containerId: 'tasks', key: 'r' });
    assert.equal(hasFrame(row), true);

    panel.handle.setCollapsed(true);
    assert.equal(isFocused(panel.header), true);
    assert.equal(hasFrame(row), false, 'рамка каретки в скрытом теле снята');
    assert.equal(currentCaret(), null, 'каретка ушла на заголовок — позиции в теле нет');
  });

  it('сворачивание фоновой панели не забирает фокус и не воскрешает каретку', () => {
    const listRoot = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root: listRoot,
      keys: () => ['r'],
      elementOf: () => row,
      persist: { read: () => 'r', write: () => undefined },
    });
    const tasks = makePanel('tasks', { collapsible: true, caretContainerId: 'tasks' });
    const toolbar = makePanel('toolbar');
    const button = makeElement('button');
    toolbar.body.append(button);

    nextPanel();
    assert.equal(activePanel(), 'tasks');
    nextPanel();
    assert.equal(activePanel(), 'toolbar');
    assert.equal(isFocused(button), true);
    assert.equal(currentCaret(), null, 'переход в не-контейнерную цель отпускает позицию');

    tasks.handle.setCollapsed(true);
    assert.equal(isFocused(button), true, 'фокус остался в активной панели');
    assert.equal(isFocused(tasks.header), false, 'заголовок фоновой панели фокус не берёт');

    applyCaretFrame();
    assert.equal(hasFrame(row), false, 'рамка на прежней строке не воскресает');
  });

  it('клик в тело: сворачивание переводит фокус и каретку на заголовок', () => {
    const listRoot = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root: listRoot,
      keys: () => ['r'],
      elementOf: () => row,
    });
    const tasks = makePanel('tasks', { collapsible: true, caretContainerId: 'tasks' });
    tasks.body.append(row);
    const input = makeElement('input');
    tasks.body.append(input);
    const toolbar = makePanel('toolbar');
    toolbar.body.append(makeElement('button'));

    nextPanel();
    assert.equal(activePanel(), 'tasks');
    nextPanel();
    assert.equal(activePanel(), 'toolbar');
    // В браузере фокус уходит с заголовка сам; шим флаги не сбрасывает.
    shim(tasks.header).blur();

    // Клик в список без F6: каретка на строке, фокус — в поле тела панели.
    setCurrent('tasks', 'r');
    setActive(input);
    assert.equal(hasFrame(row), true, 'каретка на строке вне фокуса');

    tasks.handle.setCollapsed(true);
    assert.equal(isFocused(tasks.header), true, 'фокус из inert-тела переехал на заголовок');
    assert.equal(currentCaret(), null, 'каретка в свёрнутой панели снята');
    applyCaretFrame();
    assert.equal(hasFrame(row), false, 'рамка в inert-теле не рисуется');
  });

  it('каретка числится в неактивной панели без фокуса в теле — фокус не забираем', () => {
    const listRoot = makeElement('div');
    const row = makeElement('div');
    registerCaretContainer({
      id: 'tasks',
      mechanic: 'roving',
      root: listRoot,
      keys: () => ['r'],
      elementOf: () => row,
    });
    const tasks = makePanel('tasks', { collapsible: true, caretContainerId: 'tasks' });
    tasks.body.append(row);
    const toolbar = makePanel('toolbar');
    const button = makeElement('button');
    toolbar.body.append(button);

    nextPanel();
    nextPanel();
    assert.equal(activePanel(), 'toolbar');
    shim(tasks.header).blur();
    setActive(button);

    // Позиция каретки осталась в панели с прошлого захода, фокуса в её теле нет.
    setCurrent('tasks', 'r');
    tasks.handle.setCollapsed(true);
    assert.equal(isFocused(tasks.header), false, 'место работы активной панели не тронуто');
    assert.deepEqual(
      currentCaret(),
      { containerId: 'tasks', key: 'r' },
      'каретку неактивной панели без фокуса в теле модуль не трогает',
    );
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

describe('панельное дерево: панели отборов (Ctrl+Shift+O)', () => {
  it('вне экрана с панелью отбора действие недоступно и ничего не делает', () => {
    assert.equal(filterPanelsToggleAvailable(), false);
    assert.equal(toggleFilterPanels(), false);
  });

  it('рукоятка экрана включает действие и исполняет показ/скрытие', () => {
    let toggled = 0;
    const release = registerFilterPanelsToggle({
      isAvailable: () => true,
      toggle: () => {
        toggled += 1;
        return true;
      },
    });
    assert.equal(filterPanelsToggleAvailable(), true);
    assert.equal(toggleFilterPanels(), true);
    assert.equal(toggled, 1);

    release();
    assert.equal(filterPanelsToggleAvailable(), false, 'экран размонтирован — действие молчит');
    assert.equal(toggleFilterPanels(), false);
  });

  it('отписка старого экрана не снимает новую рукоятку', () => {
    const releaseOld = registerFilterPanelsToggle({ isAvailable: () => true, toggle: () => true });
    const releaseNew = registerFilterPanelsToggle({ isAvailable: () => true, toggle: () => true });
    releaseOld();
    assert.equal(filterPanelsToggleAvailable(), true, 'действует рукоятка нового экрана');
    releaseNew();
    assert.equal(filterPanelsToggleAvailable(), false);
  });
});

describe('панельное дерево: слушатели программного перехода (задача 02a99e32, круг 3)', () => {
  it('слушатель получает id панели ПОСЛЕ расстановки фокуса', () => {
    const first = makeElement('button');
    const second = makeElement('button');
    const seen: { id: string; firstFocused: boolean; secondFocused: boolean }[] = [];
    const stop = onPanelEnter((id) => {
      seen.push({ id, firstFocused: isFocused(first), secondFocused: isFocused(second) });
    });
    makePanel('a', { firstFocusable: () => first });
    makePanel('b', { firstFocusable: () => second });

    nextPanel();
    nextPanel();
    stop();

    assert.deepEqual(
      seen,
      [
        { id: 'a', firstFocused: true, secondFocused: false },
        { id: 'b', firstFocused: true, secondFocused: true },
      ],
      'экран узнаёт о переходе уже с фокусом в целевой панели (поиск по нему решает, закрываться ли)',
    );
  });

  it('отписка и reset снимают слушателей перехода', () => {
    let calls = 0;
    const stop = onPanelEnter(() => {
      calls += 1;
    });
    makePanel('a');
    nextPanel();
    stop();
    nextPanel();
    assert.equal(calls, 1, 'после отписки переходы не приходят');

    onPanelEnter(() => {
      calls += 1;
    });
    panelNavInternals.reset();
    assert.equal(calls, 1, 'reset панельного дерева снимает и слушателей перехода');
  });
});
