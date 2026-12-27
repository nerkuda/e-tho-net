/**
 * Юнит-тесты команд экранных панелей в реестре действий (задача `d08bb4b0`,
 * ревизия элемента `659a4261` п. 3).
 *
 * Проверяется то, что можно проверить без GUI: состав записей (каждая несёт
 * панель и прежнее тело), предикаты доступности по состоянию рабочего стола,
 * безопасный отказ тел при отсутствии текущей мысли и делегирование в прежние
 * функции панелей (второго экземпляра логики нет). Исполнение через диспетчер и
 * реальные диалоги проверяются живым сценарием стенда.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

import ts from 'typescript';

import type { FocusResponse } from '@etn/shared';
import { ACTION_PANELS, panelActionScope } from '../src/renderer/lib/action-registry.js';
import { currentThoughtIdForView, panelCommandInternals } from '../src/renderer/lib/panel-commands.js';
import { setMenuAddressee } from '../src/renderer/lib/menu-addressee.js';
import {
  registerFilterPanelCommands,
  unregisterFilterPanelCommands,
} from '../src/renderer/lib/filter-panel-commands.js';
import {
  setScreenThoughtSource,
  setScreenThoughtTitle,
} from '../src/renderer/lib/screen-thought-source.js';
import { initKbdNav, resetCanvasCursor, setCursor } from '../src/renderer/canvas/kbd-nav.js';
import {
  declarePanel,
  isPanelLevelActive,
  jumpToPanel,
  nextPanel,
  panelNavInternals,
  resetPanelLevel,
} from '../src/renderer/lib/ui/panel-nav.js';
import { store } from '../src/renderer/state.js';
import { ShimElement } from './dom-shim.js';

const DEFS = panelCommandInternals.defs;
const BY_ID = new Map(DEFS.map((def) => [def.id, def]));

/** Мысль-фикстура: достаточно полей, которые читают предикаты и тела. */
const FOCUS = {
  focused: { id: 'thought-1', title: 'Мысль', type_id: null },
  parents: [],
  children: [],
  siblings: [],
  edges: [],
  sorts: {
    parents: { sort: 'alpha', order: 'asc' },
    children: { sort: 'alpha', order: 'asc' },
    siblings: { sort: 'alpha', order: 'asc' },
  },
} as unknown as FocusResponse;

/** Пустое состояние рабочего стола перед каждой проверкой. */
function resetState(): void {
  setMenuAddressee(null);
  store.update({
    networkId: null,
    focus: null,
    structuresActiveThoughtId: null,
    editorTarget: null,
    activeView: 'map',
  });
}

function enabledOf(id: string): boolean {
  const def = BY_ID.get(id);
  assert.ok(def !== undefined, `запись ${id} объявлена`);
  assert.ok(def.enabled !== undefined, `у записи ${id} есть предикат доступности`);
  return def.enabled();
}

/** Команды экрана «Таймлапс» (волна 23): enabled — делегаты состояния экрана. */
const TIMELAPSE_SCREEN_COMMANDS = [
  'timelapse.jumpStart',
  'timelapse.jumpEnd',
  'timelapse.recordToggle',
  'timelapse.screenshot',
  'timelapse.settings',
  'timelapse.fitNetwork',
] as const;

/** Команды мысли на карте: доступны только при выбранной мысли. */
const THOUGHT_COMMANDS = [
  'thought.addParent',
  'thought.addChild',
  'thought.toggleActive',
  'thought.changeType',
  'thought.changeIcon',
  'thought.addAttachment',
  'thought.showEvents',
  'thought.togglePinned',
  'thought.delete',
  'filter.newCustom',
] as const;

beforeEach(resetState);
after(resetState);

/** Гейты состояния и ленивая загрузка — не делегаты тела команды. */
const GATE_CALLS = new Set(['currentThought', 'currentNetworkId', 'structuresThoughtId', 'import', 'then']);

/** Ожидаемый делегат тела каждой записи: прежняя функция панели. */
const DELEGATES: Readonly<Record<string, string>> = {
  'thought.addParent': 'openAddDialog',
  'thought.addChild': 'openAddDialog',
  'thought.toggleActive': 'toggleThoughtActive',
  'thought.changeType': 'pickTypeForThought',
  'thought.changeIcon': 'changeThoughtIcon',
  'thought.addAttachment': 'openThoughtInEditor',
  'thought.showEvents': 'showThoughtEvents',
  'thought.togglePinned': 'togglePinned',
  'thought.delete': 'deleteThought',
  'filter.newTyped': 'createFocusView',
  'filter.newCustom': 'createFocusView',
  'thought.findOnMap': 'focusThoughtOnMap',
  'publication.create': 'createPublication',
  'publication.createShelf': 'createShelf',
  'chronicle.addRecord': 'createChronicleRecord',
  'activity.rollup': 'rollupActivityJournal',
  'activity.truncate': 'truncateActivityJournal',
  'timelapse.play': 'toggleTimelapsePlayback',
  'timelapse.jumpStart': 'jumpTimelapseToEdge',
  'timelapse.jumpEnd': 'jumpTimelapseToEdge',
  'timelapse.recordToggle': 'toggleTimelapseRecord',
  'timelapse.screenshot': 'takeTimelapseScreenshot',
  'timelapse.settings': 'openTimelapseSettings',
  'timelapse.fitNetwork': 'fitTimelapseNetwork',
  'timelapse.toggleHideInactive': 'toggleTimelapseHideInactive',
  'timelapse.toggleShowDiary': 'toggleTimelapseShowDiary',
  'filter.apply': 'runFilterPanelAction',
  'filter.clear': 'runFilterPanelAction',
  'filter.save': 'runFilterPanelAction',
  'filter.saved': 'runFilterPanelAction',
  'filter.commands': 'runFilterPanelAction',
};

/** Объект тел `PANEL_COMMAND_HANDLERS` в AST (развёрнутый из `Object.freeze`). */
function handlersObject(sf: ts.SourceFile): ts.ObjectLiteralExpression {
  let found: ts.ObjectLiteralExpression | null = null;
  const visit = (node: ts.Node): void => {
    if (found !== null) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'PANEL_COMMAND_HANDLERS'
    ) {
      let init = node.initializer;
      if (init !== undefined && ts.isCallExpression(init) && init.arguments.length === 1) {
        init = init.arguments[0];
      }
      if (init !== undefined && ts.isObjectLiteralExpression(init)) found = init;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(found !== null, 'объект тел PANEL_COMMAND_HANDLERS найден в исходнике');
  return found;
}

/** Имена вызовов-делегатов внутри тела: гейты состояния отброшены. */
function delegateCalls(node: ts.Node, sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (current: ts.Node): void => {
    if (ts.isCallExpression(current)) {
      const callee = current.expression.getText(sf).split('.').pop() ?? '';
      if (!GATE_CALLS.has(callee)) out.push(callee);
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return out.sort();
}

describe('panel-commands: состав записей', () => {
  it('у каждой записи есть тело, id не повторяются, панель — из словаря видов', () => {
    const ids = DEFS.map((def) => def.id);
    assert.deepEqual(ids.length, new Set(ids).size, 'id команд не повторяются');
    assert.deepEqual(
      [...panelCommandInternals.handlerIds()].sort(),
      [...ids].sort(),
      'каждая запись имеет тело, лишних тел нет',
    );
    for (const def of DEFS) {
      // Запись может принадлежать нескольким панелям (команды мысли живут на
      // карте и «Структурах», ошибки 6267e254/609f65a0): область записи —
      // контекст ОДНОЙ из её панелей, привязка кладётся в контекст каждой.
      const panels = def.panels ?? [];
      assert.ok(panels.length >= 1, `${def.id}: хотя бы одна панель`);
      for (const panel of panels) {
        assert.ok(ACTION_PANELS.includes(panel), `${def.id}: панель из ACTION_PANELS`);
      }
      assert.ok(
        panels.map((panel) => panelActionScope(panel)).includes(def.scope),
        `${def.id}: область — контекст одной из панелей записи`,
      );
      assert.ok(def.defaultChords.length > 0, `${def.id}: умолчание сочетания задано`);
    }
    assert.deepEqual(
      [...new Set(DEFS.flatMap((def) => def.panels ?? []))].sort(),
      [...ACTION_PANELS].sort(),
      'каждая панель имеет хотя бы одну команду',
    );
  });

  it('тела вызывают прежние функции панелей, второго экземпляра логики нет', () => {
    // Проверка по AST, не по тексту: делегат должен быть ВЫЗВАН внутри тела
    // записи. Иначе удаление вызова (тело-заглушка) остаётся зелёным — импорт
    // в шапке модуля даёт то же имя в тексте исходника.
    const source = fs.readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'panel-commands.ts'),
      'utf8',
    );
    const sf = ts.createSourceFile(
      'panel-commands.ts',
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const handlers = new Map<string, string[]>();
    for (const prop of handlersObject(sf).properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const key = ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText(sf);
      handlers.set(key, delegateCalls(prop.initializer, sf));
    }
    assert.deepEqual(
      [...handlers.keys()].sort(),
      [...DEFS.map((def) => def.id)].sort(),
      'у каждой записи есть тело, лишних тел нет',
    );
    assert.deepEqual(
      [...Object.keys(DELEGATES)].sort(),
      [...handlers.keys()].sort(),
      'карта ожидаемых делегатов покрывает все тела',
    );
    for (const [id, expected] of Object.entries(DELEGATES)) {
      assert.deepEqual(
        handlers.get(id),
        [expected],
        `${id}: тело делегирует в ${expected} и не содержит своей логики`,
      );
    }
  });
});

/** Фокус-ответ на одну мысль: id достаточно для предикатов и адресата. */
function focusOf(id: string): FocusResponse {
  return { ...FOCUS, focused: { ...FOCUS.focused, id, title: id } } as unknown as FocusResponse;
}

/** Цель редактора — открытая мысль (полную сущность адресату не читают). */
function editorThought(id: string): never {
  return { kind: 'thought', id, thought: { id, title: id } } as never;
}

/** Цель редактора — открытая связь: мысли в редакторе нет. */
function editorLink(id: string): never {
  return { kind: 'link', id, link: { id } } as never;
}

/** Минимальный DOM холста: документ, HTMLElement/CSS и фабрика узлов. */
function installCanvasDom(): void {
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
  (globalThis as unknown as { CSS: unknown }).CSS = { escape: (value: string) => value };
  const body = new ShimElement('body');
  (globalThis as unknown as { document: unknown }).document = {
    // `document.activeElement` ведёт шим по согласию документа: продуктовый
    // путь ухода каретки — смена активного узла (поле, body панельного уровня).
    activeElement: null,
    activeElementTracking: true,
    body,
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

/** Холст с облачками мыслей (фокусное облачко в этих проверках не нужно). */
function makeCanvasHost(ids: readonly string[]): {
  host: ShimElement;
  cloudOf: (id: string) => ShimElement;
} {
  const host = new ShimElement('div', 'canvas-host');
  const clouds = new Map<string, ShimElement>();
  for (const id of ids) {
    const cloud = new ShimElement('div', 'cloud');
    cloud.setAttribute('data-id', id);
    host.append(cloud);
    clouds.set(id, cloud);
  }
  return { host, cloudOf: (id: string) => clouds.get(id)! };
}

/** id облачков, на которых показана пунктирная рамка каретки. */
function cursorIds(host: ShimElement): string[] {
  return [...host.querySelectorAll('.cloud.kbd-cursor')].map(
    (el) => el.getAttribute('data-id') ?? '',
  );
}

describe('panel-commands: доступность по состоянию', () => {
  it('без мысли и сети команды панелей недоступны', () => {
    for (const id of THOUGHT_COMMANDS) {
      assert.equal(enabledOf(id), false, `${id}: нужна текущая мысль`);
    }
    assert.equal(enabledOf('filter.newTyped'), false, 'нужна мысль с типом');
    assert.equal(enabledOf('thought.findOnMap'), false, 'нет мысли структур');
    assert.equal(enabledOf('publication.create'), false, 'нет сети');
    assert.equal(enabledOf('publication.createShelf'), false, 'нет сети');
    assert.equal(enabledOf('chronicle.addRecord'), false, 'нет сети');
    assert.equal(enabledOf('timelapse.play'), false, 'нет сети');
    for (const id of TIMELAPSE_SCREEN_COMMANDS) {
      assert.equal(enabledOf(id), false, `${id}: нет сети`);
    }
    assert.equal(enabledOf('timelapse.toggleHideInactive'), false, 'нет сети');
    assert.equal(enabledOf('timelapse.toggleShowDiary'), false, 'нет сети');
  });

  it('мысль в фокусе открывает команды мысли; типовой отбор — только с типом', () => {
    store.update({ networkId: 'net-1', focus: FOCUS, activeView: 'map' });
    for (const id of THOUGHT_COMMANDS) {
      assert.equal(enabledOf(id), true, `${id}: текущая мысль есть`);
    }
    assert.equal(enabledOf('filter.newTyped'), false, 'мысль без типа — типовой отбор недоступен');
    assert.equal(enabledOf('publication.create'), true, 'сеть открыта');
    assert.equal(enabledOf('chronicle.addRecord'), true, 'сеть открыта');
    // Волна 23: тогглы таймлапса доступны по одной сети (экран не нужен);
    // команды экрана спрашивают состояние смонтированного экрана — его нет.
    assert.equal(enabledOf('timelapse.toggleHideInactive'), true, 'сеть открыта');
    assert.equal(enabledOf('timelapse.toggleShowDiary'), true, 'сеть открыта');
    for (const id of TIMELAPSE_SCREEN_COMMANDS) {
      assert.equal(enabledOf(id), false, `${id}: экран таймлапса не смонтирован`);
    }

    const typed = {
      ...FOCUS,
      focused: { ...FOCUS.focused, type_id: 'type-1' },
    } as unknown as FocusResponse;
    store.update({ focus: typed });
    assert.equal(enabledOf('filter.newTyped'), true, 'мысль с типом — типовой отбор доступен');
  });

  it('команда структур работает по выбранной мысли дерева', () => {
    store.update({
      networkId: 'net-1',
      activeView: 'structures',
      structuresActiveThoughtId: 'thought-tree',
    });
    assert.equal(enabledOf('thought.findOnMap'), true, 'выбрана мысль в дереве структур');
  });

  it('адресат команд без каретки — открытая в редакторе, иначе фокус карты (6267e254)', () => {
    store.update({ networkId: 'net-1', focus: FOCUS });
    assert.equal(panelCommandInternals.currentThoughtId(), 'thought-1', 'фокус карты');

    // Каретки нет (в unit-тесте холст не смонтирован) — текущая мысль вида:
    // открытая в редакторе, даже если фокус карты на другой.
    store.update({ editorTarget: editorThought('thought-editor') });
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'thought-editor',
      'без каретки открытая в редакторе мысль сильнее фокуса',
    );

    store.update({
      activeView: 'structures',
      structuresActiveThoughtId: 'thought-tree',
    });
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'thought-tree',
      'на «Структурах» — текущая мысль экрана',
    );

    store.update({ selection: ['thought-selected'] });
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'thought-selected',
      'выделение «Структур» сильнее последней открытой',
    );
  });

  it('экспортированный резолвер fd1ed139 — тот же адресат (единая реализация)', () => {
    // Глобальные переходы к комментарию/дневнику мысли (задача fd1ed139, п. 2
    // DoD) берут адресата ТЕМ ЖЕ правилом, что команды панелей: отбора нет.
    setScreenThoughtSource('structures', null);
    store.update({ networkId: 'net-1', focus: FOCUS });
    assert.equal(currentThoughtIdForView(), 'thought-1', 'карта: фокус без каретки');

    store.update({ editorTarget: editorThought('thought-editor') });
    assert.equal(currentThoughtIdForView(), 'thought-editor', 'редактор: открытая мысль');

    store.update({ editorTarget: editorLink('link-1') });
    assert.equal(currentThoughtIdForView(), null, 'редактор: связь — текущей мысли нет');

    store.update({
      activeView: 'structures',
      editorTarget: null,
      structuresActiveThoughtId: 'thought-tree',
      selection: [],
    });
    assert.equal(currentThoughtIdForView(), 'thought-tree', '«Структуры»: последняя открытая');

    store.update({ selection: ['thought-selected'] });
    assert.equal(currentThoughtIdForView(), 'thought-selected', '«Структуры»: выделение сильнее');
  });

  it('открытое меню мысли задаёт адресата раньше экранных приоритетов (2029119a)', () => {
    store.update({
      activeView: 'structures',
      editorTarget: null,
      structuresActiveThoughtId: 'thought-tree',
      selection: ['thought-selected'],
    });
    setMenuAddressee('thought-menu');
    try {
      assert.equal(
        currentThoughtIdForView(),
        'thought-menu',
        'пункт меню и сочетание — одна мысль, выделение не перебивает',
      );
    } finally {
      setMenuAddressee(null);
    }
    assert.equal(currentThoughtIdForView(), 'thought-selected', 'меню закрыто — прежнее правило');
  });

  it('команды мысли доступны и на «Структурах» (609f65a0)', () => {
    store.update({
      networkId: 'net-1',
      activeView: 'structures',
      structuresActiveThoughtId: 'thought-tree',
    });
    for (const id of THOUGHT_COMMANDS) {
      if (id === 'filter.newCustom') continue;
      assert.equal(enabledOf(id), true, `${id}: текущая мысль «Структур» есть`);
    }
  });
});

describe('panel-commands: адресат — каретка карты, иначе открытая мысль (6267e254)', () => {
  it('каретка на облачке сильнее мысли, открытой в редакторе', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorThought('A'),
    });

    setCursor('B');
    assert.deepEqual(cursorIds(host), ['B'], 'пунктир стоит на облачке каретки');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'B',
      'адресат команд мысли — каретка, а не открытая в редакторе мысль',
    );
    resetCanvasCursor();
  });

  it('уход каретки в поле: рамка осталась, адресат — открытая мысль (круг 1)', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorThought('A'),
    });

    setCursor('B');
    // Продуктовый путь ухода каретки: фокус перешёл в поле строки поиска
    // каркаса (клик по `.search-input`). Пунктир продукт при этом не снимает —
    // устаревшая рамка адресатом быть не должна (ошибка 6267e254).
    const field = new ShimElement('input', 'search-input');
    field.focus();

    assert.deepEqual(cursorIds(host), ['B'], 'пунктир визуально остался');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'A',
      'фокус в поле — каретка не текущая, адресат — открытая в редакторе',
    );
    resetCanvasCursor();
  });

  it('панельный уровень: возврат рамки адресата не возвращает (случай 4)', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    declarePanel({
      id: 'workspace.canvas',
      labelKey: 'action.scope.global',
      root: host as unknown as HTMLElement,
    });
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorThought('A'),
    });

    setCursor('B');
    // Продуктовый путь ухода каретки: F6 включает панельный уровень (фокус в
    // body), пунктир снимается.
    assert.equal(nextPanel(), true, 'F6 встал на панельный уровень');
    assert.equal(isPanelLevelActive(), true);
    assert.deepEqual(cursorIds(host), [], 'панельный уровень снимает пунктир');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'A',
      'панельный уровень — каретка не текущая',
    );

    // Выход с панельного уровня возвращает рамку (прежнее визуальное
    // поведение), но не признак активной каретки: адресат — открытая мысль.
    resetPanelLevel();
    assert.deepEqual(cursorIds(host), ['B'], 'рамка восстановлена при выходе');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'A',
      'восстановленная рамка адресатом не считается',
    );

    panelNavInternals.reset();
    resetCanvasCursor();
  });

  it('вход в холст через F6+Enter снова активирует каретку', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    declarePanel({
      id: 'workspace.canvas',
      labelKey: 'action.scope.global',
      root: host as unknown as HTMLElement,
    });
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorThought('A'),
    });

    setCursor('B');
    nextPanel();
    assert.equal(panelCommandInternals.currentThoughtId(), 'A', 'панельный уровень — не каретка');

    assert.equal(jumpToPanel('workspace.canvas'), true, 'вход в панель холста');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'B',
      'фокус в холсте — каретка снова текущий элемент',
    );

    panelNavInternals.reset();
    resetCanvasCursor();
  });

  it('каретка прежде связи в редакторе; без каретки и мысли — адресата нет', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorLink('L'),
    });

    setCursor('B');
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'B',
      'каретка на облачке — адресат даже при связи в редакторе',
    );

    resetCanvasCursor();
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      null,
      'ни каретки, ни открытой мысли — команды недоступны',
    );
  });

  it('карта не активна — устаревшая рамка адресатом не считается', () => {
    installCanvasDom();
    resetCanvasCursor();
    const { host } = makeCanvasHost(['A', 'B']);
    initKbdNav(host as unknown as HTMLElement);
    store.update({
      networkId: 'net-1',
      activeView: 'map',
      focus: focusOf('A'),
      editorTarget: editorThought('A'),
    });
    setCursor('B');

    store.update({ activeView: 'chronicle' });
    assert.equal(
      panelCommandInternals.currentThoughtId(),
      'A',
      'на другом экране каретка скрытого холста не адресат',
    );
    store.update({ activeView: 'map' });
    resetCanvasCursor();
  });
});

describe('panel-commands: команды панелей отбора (ошибка 9bdf8ce3)', () => {
  it('без смонтированной панели команды недоступны, тела отказывают', () => {
    store.update({ networkId: 'net-1', activeView: 'structures' });
    assert.equal(enabledOf('filter.apply'), false, 'панель не смонтирована');
    assert.equal(panelCommandInternals.run('filter.apply'), false, 'тело без набора — отказ');
  });

  it('набор панели делает все её кнопки командами палитры', () => {
    const calls: string[] = [];
    store.update({ networkId: 'net-1', activeView: 'structures' });
    registerFilterPanelCommands('structures', {
      apply: () => calls.push('apply'),
      clear: () => calls.push('clear'),
      save: () => calls.push('save'),
      openSaved: () => calls.push('saved'),
      commands: () => calls.push('commands'),
    });
    try {
      for (const id of [
        'filter.apply',
        'filter.clear',
        'filter.save',
        'filter.saved',
        'filter.commands',
      ]) {
        assert.equal(enabledOf(id), true, `${id}: панель смонтирована`);
        assert.equal(panelCommandInternals.run(id), true, `${id}: тело исполнено`);
      }
      assert.deepEqual(calls, ['apply', 'clear', 'save', 'saved', 'commands']);
    } finally {
      unregisterFilterPanelCommands('structures');
    }
    assert.equal(enabledOf('filter.apply'), false, 'после размонтирования недоступна');
  });

  it('набор панели «Таймлапс» делает фильтр-команды доступными (волна 23)', () => {
    store.update({ networkId: 'net-1', activeView: 'timelapse' });
    const calls: string[] = [];
    registerFilterPanelCommands('timelapse', {
      apply: () => calls.push('apply'),
      clear: () => calls.push('clear'),
      save: () => calls.push('save'),
      openSaved: () => calls.push('saved'),
    });
    try {
      for (const id of ['filter.apply', 'filter.clear', 'filter.save', 'filter.saved']) {
        assert.equal(enabledOf(id), true, `${id}: панель таймлапса смонтирована`);
        assert.equal(panelCommandInternals.run(id), true, `${id}: тело исполнено`);
      }
      assert.deepEqual(calls, ['apply', 'clear', 'save', 'saved']);
      assert.equal(enabledOf('filter.commands'), false, 'массовых команд у таймлапса нет');
    } finally {
      unregisterFilterPanelCommands('timelapse');
    }
    assert.equal(enabledOf('filter.apply'), false, 'после размонтирования недоступна');
  });

  it('«Команды ▾» — только у «Структур»', () => {
    store.update({ networkId: 'net-1', activeView: 'chronicle' });
    registerFilterPanelCommands('chronicle', {
      apply: () => undefined,
      clear: () => undefined,
      save: () => undefined,
      openSaved: () => undefined,
    });
    try {
      assert.equal(enabledOf('filter.apply'), true, 'кнопки «Дневника» — команды');
      assert.equal(enabledOf('filter.commands'), false, 'массовых команд у «Дневника» нет');
    } finally {
      unregisterFilterPanelCommands('chronicle');
    }
  });
});

describe('panel-commands: безопасный отказ тел', () => {
  it('без текущей мысли тела команд возвращают false и не открывают диалогов', () => {
    for (const id of [...THOUGHT_COMMANDS, 'filter.newTyped', 'thought.findOnMap']) {
      assert.equal(panelCommandInternals.run(id), false, `${id}: отказ до побочного эффекта`);
    }
  });

  it('команды таймлапса без смонтированного экрана возвращают false', () => {
    for (const id of [
      'timelapse.jumpStart',
      'timelapse.jumpEnd',
      'timelapse.recordToggle',
      'timelapse.screenshot',
      'timelapse.settings',
      'timelapse.fitNetwork',
      'timelapse.toggleHideInactive',
      'timelapse.toggleShowDiary',
    ]) {
      assert.equal(panelCommandInternals.run(id), false, `${id}: экран не смонтирован — отказ`);
    }
  });
});

describe('panel-commands: имя адресата из кэша строк «Структур» (4c0204f6)', () => {
  /** Мысль под кареткой дерева — ВНЕ фокуса карты; имя ≠ идентификатор. */
  const TARGET_ID = '6f0d4d4c-0000-4000-8000-0000000004c0';
  const TARGET_NAME = 'Цель 4c0204f6';

  afterEach(() => {
    setScreenThoughtSource('structures', null);
    setScreenThoughtTitle('structures', null);
  });

  /** Состояние: «Структуры» активны, фокус карты — ДРУГАЯ мысль. */
  function structuresWithCaretOn(targetId: string): void {
    store.update({
      networkId: 'net-1',
      activeView: 'structures',
      focus: FOCUS,
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
      editorTarget: null,
      selection: [],
    } as never);
    setScreenThoughtSource('structures', () => targetId);
  }

  it('каретка на мысли вне фокуса карты: подпись — имя из дерева, а не id', () => {
    structuresWithCaretOn(TARGET_ID);
    // Смонтированный экран «Структуры» зарегистрировал геттер имён строк.
    setScreenThoughtTitle('structures', (id) => (id === TARGET_ID ? TARGET_NAME : null));

    assert.equal(panelCommandInternals.currentThoughtId(), TARGET_ID, 'адресат — каретка');
    assert.equal(
      panelCommandInternals.currentThoughtTitle(),
      TARGET_NAME,
      'диалог команды обязан назвать мысль её именем',
    );
    assert.notEqual(panelCommandInternals.currentThoughtTitle(), TARGET_ID, 'id именем не подставляется');
    assert.notEqual(
      panelCommandInternals.currentThoughtTitle(),
      FOCUS.focused.title,
      'имя фокуса карты (другой мысли) не подставляется',
    );
  });

  it('кэш дерева мысль не знает — остаётся id, имя чужой мысли фокуса не берётся', () => {
    structuresWithCaretOn(TARGET_ID);
    setScreenThoughtTitle('structures', () => null);

    assert.equal(
      panelCommandInternals.currentThoughtTitle(),
      TARGET_ID,
      'неизвестное имя подписывается id (контракт 89964a9b)',
    );
    assert.notEqual(panelCommandInternals.currentThoughtTitle(), FOCUS.focused.title);
  });
});
