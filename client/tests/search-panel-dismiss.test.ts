/**
 * Закрытие выпадающей панели строки поиска карты (ошибка 72a06e01).
 *
 * Контракт (элемент интерфейса «Строка поиска вида «Карта мыслей»»):
 * при изменении отбора он применяется к результатам, а панель скрывается
 * ТОЛЬКО по `Escape` или клику вне панели — клик по всплывающему слою,
 * открытому из панели (общая выпадашка подсказок в `document.body`, модальный
 * диалог), панель не закрывает. Иначе нажатие на строку подсказки прячет
 * панель, поле теряет фокус, список подсказок исчезает до `click` — выбранный
 * тип (фокус, тип связи) не доезжает до отбора.
 *
 * Политика закрытия — чистая функция `searchPanelClosesOnTap`
 * (`lib/pure.ts`), поэтому её таблица истинности проверяется напрямую;
 * подключение слоёв в обработчике панели — по якорям исходника (клиентские
 * тесты идут без jsdom, см. конвенцию в соседних тестах).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { searchPanelClosesOnTap } from '../src/renderer/lib/pure.js';
import { isInsideMenu } from '../src/renderer/lib/menu.js';
import { declarePanel, nextPanel, panelNavInternals } from '../src/renderer/lib/ui/panel-nav.js';
import { ShimElement } from './dom-shim.js';

const SEARCH_TS = resolve(import.meta.dirname, '..', 'src', 'renderer', 'search', 'search.ts');

/** Сеть живого стенда: поиск существует только в открытой сети. */
const NET = '00000000-0000-4000-8000-00000000000a';

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('слой меню для панели поиска (задача 4b1cc3d4)', () => {
  it('isInsideMenu: строка меню и подменю — внутри слоя, посторонний узел — нет', () => {
    // Цель события — DOM-узел с `closest`; в тестах без jsdom подменяем его
    // минимальной заглушкой (та же конвенция, что у соседних проверок слоёв).
    const withClosest = (match: boolean): EventTarget =>
      ({
        closest: (sel: string): object | null => (match && sel === '.menu' ? {} : null),
      }) as unknown as EventTarget;
    assert.equal(isInsideMenu(withClosest(true)), true, 'строка меню — внутри слоя');
    assert.equal(isInsideMenu(withClosest(true)), true, 'строка подменю — внутри слоя');
    assert.equal(isInsideMenu(withClosest(false)), false, 'посторонний узел — вне слоя');
    assert.equal(isInsideMenu(null), false, 'нет цели — вне слоя');
  });
});

describe('политика закрытия панели поиска (ошибка 72a06e01)', () => {
  it('клик вне панели и вне всплывающих слоёв закрывает панель', () => {
    assert.equal(
      searchPanelClosesOnTap({ insidePanel: false, insideSuggest: false, insideDialog: false }),
      true,
    );
  });

  it('клик внутри панели, выпадашки подсказок или диалога панель не закрывает', () => {
    assert.equal(
      searchPanelClosesOnTap({ insidePanel: true, insideSuggest: false, insideDialog: false }),
      false,
      'сама панель (в т.ч. поле поиска и кнопка настроек)',
    );
    assert.equal(
      searchPanelClosesOnTap({ insidePanel: false, insideSuggest: true, insideDialog: false }),
      false,
      'строка общей выпадашки подсказок — выбор типа/фокуса/связи',
    );
    assert.equal(
      searchPanelClosesOnTap({ insidePanel: false, insideSuggest: false, insideDialog: true }),
      false,
      'модальный диалог, открытый из панели',
    );
    assert.equal(
      searchPanelClosesOnTap({
        insidePanel: false,
        insideSuggest: false,
        insideDialog: false,
        insideFloating: true,
      }),
      false,
      'всплывающая панель lib/ui — список выбора редактора отбора (ошибка 50d9bf4e п. B1)',
    );
    assert.equal(
      searchPanelClosesOnTap({
        insidePanel: false,
        insideSuggest: false,
        insideDialog: false,
        insideMenu: true,
      }),
      false,
      'строка МЕНЮ, открытого из панели (подменю «Добавить отбор…», задача 4b1cc3d4)',
    );
  });

  it('обработчик панели кормит политику всеми пятью слоями', () => {
    const src = readText(SEARCH_TS);
    assert.match(
      src,
      /searchPanelClosesOnTap\(\{[\s\S]*?insidePanel:[\s\S]*?insideSuggest: isInsideSuggestDropdown\(target\),[\s\S]*?insideDialog: isInsideDialog\(target\),[\s\S]*?insideFloating: isInsidePopover\(target\),[\s\S]*?insideMenu: isInsideMenu\(target\),/,
      'обработчик pointerdown обязан учитывать панель, выпадашку подсказок, диалог, всплывающие панели и меню',
    );
    assert.match(
      src,
      /import \{ isInsidePopover \} from '\.\.\/lib\/ui\/popover\.js';/,
      'слой всплывающих панелей берётся у их общего модуля, а не распознаётся классом на месте',
    );
    assert.match(
      src,
      /import \{ isInsideSuggestDropdown \} from '\.\.\/lib\/suggest-dropdown\.js';/,
      'слой выпадашки берётся у её общего модуля, а не распознаётся классом на месте',
    );
    assert.match(
      src,
      /import \{ isInsideDialog \} from '\.\.\/lib\/dialog\.js';/,
      'слой диалога берётся у общего модуля диалогов',
    );
    // Слой меню — у общего модуля меню (не распознаётся классом на месте):
    // самовольная проверка `.menu` в вызывающем коде разошлась бы с разметкой
    // меню (задача 4b1cc3d4).
    assert.match(
      src,
      /import \{ menuAction, isInsideMenu, showMenuAt \} from '\.\.\/lib\/menu\.js';/,
      'слой меню берётся у общего модуля меню',
    );
  });

  it('Escape остаётся вторым путём закрытия (в поле и вне него)', () => {
    const src = readText(SEARCH_TS);
    // Esc в поле поиска.
    assert.match(
      src,
      /else if \(event\.key === 'Escape'\) \{[\s\S]*?hidePanel\(\);[\s\S]*?input\.blur\(\);/,
      'Esc в поле прячет панель и снимает фокус',
    );
    // Esc при видимой панели, даже если фокус ушёл.
    assert.match(
      src,
      /if \(event\.key === 'Escape' && !host\.classList\.contains\('hidden'\)\) \{[\s\S]*?hidePanel\(\);/,
      'Esc при видимой панели закрывает её независимо от фокуса',
    );
  });

  it('закрытие слушает ПЕРЕХОД панелей, а не уход фокуса из строки (задача 02a99e32)', () => {
    const src = readText(SEARCH_TS);
    // Круг 3: `focusout` строки срабатывал на `mousedown` по фокусируемой цели
    // мимо панели (облачко карты в жесте «в условие отбора») и гасил панель до
    // `pointerup`-политики — жест терял цель (критерий 6 задачи 31b228f0).
    assert.ok(
      !src.includes('onRowFocusOut'),
      'уход фокуса из строки больше не закрывает панель — закрытие идёт по переходу панелей',
    );
    assert.match(
      src,
      /const stopPanelEnter = onPanelEnter\(\(\) => \{/,
      'панель подписана на программный переход F6/Shift+F6',
    );
    // Фокус, оказавшийся после перехода внутри панели (F6 вошёл в неё) или в её
    // строке, уходом не считается; уход из зоны настроек ловится (проверяется
    // весь хост, а не только строка ввода).
    assert.match(
      src,
      /input\.contains\(active\) \|\| searchRow\?\.contains\(active\) === true \|\| host\.contains\(active\)/,
      'исключение — фокус в строке поиска или в самой панели (зона настроек)',
    );
    assert.match(src, /stopPanelEnter\(\);/, 'подписка снимается вместе с панелью');
  });
});

describe('изменение отбора применяется к результатам (ошибка 72a06e01)', () => {
  it('корпусные поля зоны сняты, мыслевые — строки единого редактора', () => {
    const src = readText(SEARCH_TS);
    // Решение заказчика (2026-10-15, задача 4b1cc3d4): поля «Ограничения»
    // (тип связи), «Автор» и «Редактор» убраны с панели СОВСЕМ — их фильтрация
    // хитов объявлена осознанной потерей; чип-полей и селектов пользователей в
    // зоне больше нет.
    assert.equal(
      (src.match(/buildEntityChipField\(\{/g) ?? []).length,
      0,
      'чип-полей ограничений в зоне нет',
    );
    assert.ok(!src.includes('buildUserSelectWidget'), 'селектов «Автор»/«Редактор» нет');
    assert.ok(!src.includes("span('Ограничения:'"), 'строки «Ограничения» нет');
    assert.match(src, /buildFilterEditor\(\{/, 'мыслевые настройки монтирует единый редактор');
    // Места поиска (области FTS) — единственная плоская строка зоны; она
    // сохраняется и сразу применяется.
    assert.match(
      src,
      /onChange: \(checked\) => \{\s*options = \{ \.\.\.options, \[key\]: checked \};\s*persistState\(\);\s*refreshSearchIfVisible\(\);/,
      'флажки мест поиска пишутся в отбор и сразу применяются',
    );
  });

  it('остальные настройки применяются тем же путём (сохранение + перезапрос)', () => {
    const src = readText(SEARCH_TS);
    const applies = src.match(/persistState\(\);\s*refreshSearchIfVisible\(\);/g) ?? [];
    // Флажки мест поиска, правка мыслевых условий в редакторе (структурная и
    // значения) и быстрые команды «Добавить отбор…» (задача 4b1cc3d4) — все
    // сохраняются и перезапрашивают результаты.
    assert.ok(
      applies.length >= 4,
      `каждое изменение настройки обязано сохраняться и перезапрашивать результаты (найдено ${applies.length})`,
    );
  });
});

/* ------------------------------------------------------------------ *
 * Живое поведение: панель поиска на общем DOM-шиме и настоящий переход
 * панелей (`nextPanel` — тот же путь, что F6 в окне).
 * ------------------------------------------------------------------ */

/** Узел, который «держит фокус»: шим не двигает `document.activeElement` сам. */
function setActive(element: unknown): void {
  (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement =
    element;
}

/** Минимальное окружение окна: `document`, `window`, IPC-заглушки панели. */
function installShim(): void {
  const body = new ShimElement('body');
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
  (globalThis as unknown as { document: unknown }).document = {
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
  const win = ((globalThis as unknown as { window?: Record<string, unknown> }).window ??=
    {}) as Record<string, unknown>;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['setTimeout'] = (fn: () => void) => {
    fn();
    return 1;
  };
  win['clearTimeout'] = () => undefined;
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
  win['dispatchEvent'] = () => undefined;
  win['matchMedia'] = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  win['localStorage'] = {
    getItem: () => null,
    setItem: () => undefined,
  };
  win['getComputedStyle'] = () => ({ getPropertyValue: () => '' });
  win['etn'] = {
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
    ui: {
      getState: async () => null,
      setState: async () => undefined,
    },
  };
  // Строка поиска и панель наблюдают за размером контейнера.
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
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

interface LiveSearch {
  host: ShimElement;
  input: ShimElement;
  settings: ShimElement;
  teardown: () => void;
}

/** Смонтированная панель поиска: строка ввода, хост результатов и зона настроек. */
async function mountLiveSearch(): Promise<LiveSearch> {
  installShim();
  const { store } = await import('../src/renderer/state.js');
  store.update({ networkId: NET, activeTabId: null } as never);
  const searchMod = await import('../src/renderer/search/search.js');

  const host = new ShimElement('div', 'search-panel');
  const input = new ShimElement('input');
  const row = new ShimElement('div');
  row.append(input);
  // Раскладки в шиме нет: позиционирование панели выходит по пустому родителю.
  (row as unknown as { parentElement: null }).parentElement = null;

  const teardown = searchMod.mountSearch({
    host: host as unknown as HTMLElement,
    input: input as unknown as HTMLInputElement,
  });
  const settings = new ShimElement('div', 'search-settings');
  host.append(settings);
  return { host, input, settings, teardown };
}

/**
 * Настоящий переход панелей (`nextPanel`): целевая панель объявляется с
 * фокусируемым узлом, после `focus()` которого `document.activeElement`
 * становится `placed` — как в окне.
 */
function enterPanelWithFocusOn(placed: unknown): void {
  declarePanel({
    id: 'probe.after-search',
    labelKey: 'action.scope.global',
    root: new ShimElement('div') as unknown as HTMLElement,
    firstFocusable: () => {
      const button = new ShimElement('button');
      setActive(placed);
      return button as unknown as HTMLElement;
    },
  });
  nextPanel();
}

describe('панель поиска: F6 и mousedown по цели вне панели (задача 02a99e32, круг 3)', () => {
  let live: LiveSearch;

  beforeEach(async () => {
    panelNavInternals.reset();
    live = await mountLiveSearch();
  });

  afterEach(() => {
    live.teardown();
    live.teardown = () => undefined;
  });

  it('F6 из поля поиска закрывает панель', () => {
    setActive(live.input);
    enterPanelWithFocusOn(new ShimElement('button'));
    assert.equal(live.host.classList.contains('hidden'), true, 'панель ушла с экрана');
  });

  it('F6 из зоны настроек (фокус внутри хоста, не в строке) закрывает панель', () => {
    setActive(live.settings);
    assert.equal(live.host.classList.contains('hidden'), false, 'исходно панель открыта');
    enterPanelWithFocusOn(new ShimElement('button'));
    assert.equal(
      live.host.classList.contains('hidden'),
      true,
      'уход из зоны настроек — такой же уход из панели, как из строки ввода',
    );
  });

  it('F6 из строки поиска: панельный уровень закрывает поповер результатов', () => {
    setActive(live.input);
    enterPanelWithFocusOn(live.input);
    assert.equal(
      live.host.classList.contains('hidden'),
      true,
      'панельный уровень уводит фокус в body — открытый поповер не висит над рамкой',
    );
    assert.equal(live.input.hidden, false, 'сама строка поиска остаётся на экране');
  });

  it('F6 из зоны настроек панели тоже закрывает поповер', () => {
    setActive(live.settings);
    enterPanelWithFocusOn(live.settings);
    assert.equal(
      live.host.classList.contains('hidden'),
      true,
      'панельный уровень закрывает поповер независимо от того, где был фокус',
    );
  });

  it('mousedown по фокусируемой цели мимо панели (облачко карты) панель не закрывает', () => {
    const cloud = new ShimElement('div', 'cloud');
    // mousedown по облачку уводит фокус из поля: `focusout` с целью-облачком
    // приходит ДО `pointerup`. Панель обязана дожить до pointerup-политики,
    // иначе жест «облачко → условие отбора» теряет цель (критерий 6 задачи 31b228f0).
    setActive(cloud);
    live.input.dispatchEvent({
      type: 'focusout',
      bubbles: true,
      target: live.input,
      relatedTarget: cloud,
    });
    assert.equal(
      live.host.classList.contains('hidden'),
      false,
      'фокус ушёл к облачку, но панель жива до pointerup',
    );
  });

  it('размонтирование снимает подписку на переход', () => {
    live.teardown();
    live.teardown = () => undefined;
    setActive(new ShimElement('button'));
    enterPanelWithFocusOn(new ShimElement('button'));
    assert.equal(
      live.host.classList.contains('hidden'),
      false,
      'снятая панель переходы не слушает',
    );
  });
});
