/**
 * Крестик очистки строки поиска карты (0.17.2, задача `5e4b3ddb`).
 *
 * Контракт элемента «Строка поиска вида «Карта мыслей»»: у непустого поля
 * видна кнопка очистки; клик и клавиатура (Tab до кнопки, Enter/Space на
 * нативной кнопке) очищают значение; фокус возвращается в поле; событие
 * `input` уходит тем же путём, что при ручном стирании (debounce поиска и
 * подсказка списка — существующий функционал); подпись/aria-label
 * локализованы ru/en/zh. Контрол — фасад `lib/ui` (`wrapClearable`), своего
 * крестика и классов у поиска нет.
 *
 * Панель поиска целиком в клиентских тестах не монтируется (нужен jsdom):
 * живое поведение проверяется на помощнике `attachSearchClear` с общим
 * DOM-шимом, а его подключение к `mountSearch` и восстановлению
 * `search_state` — якорями исходника (конвенция соседних тестов панели).
 * Настоящие Tab/Enter/Space гоняет стенд-сценарий
 * `ui-probe.5e4b3ddb-search-clear`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { setLang, t } from '../src/renderer/lib/i18n.js';
import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import { ShimElement } from './dom-shim.js';

const SEARCH_TS = resolve(import.meta.dirname, '..', 'src', 'renderer', 'search', 'search.ts');

type SearchModule = typeof import('../src/renderer/search/search.js');
let searchMod: SearchModule;

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Минимальное окружение окна: импорт панели поиска и фасадов полей. */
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

/** Строка поиска: поле и кнопка-воронка, как в `workspace.ts`. */
function makeRow(): { row: ShimElement; input: ShimElement; funnel: ShimElement } {
  const row = new ShimElement('div', 'search-row');
  const input = new ShimElement('input', 'search-input');
  const funnel = new ShimElement('button', 'search-row-filter');
  row.append(input, funnel);
  return { row, input, funnel };
}

/** Поле в объёме `HTMLInputElement` (шим структурно тот же). */
const asInput = (element: ShimElement): HTMLInputElement => element as unknown as HTMLInputElement;

/** Обёртка и её кнопка очистки (второй ребёнок `wrapClearable`). */
function clearButton(field: HTMLElement): ShimElement {
  const wrap = field as unknown as ShimElement;
  const btn = wrap.children[1];
  assert.ok(btn !== undefined, 'в обёртке есть кнопка очистки');
  return btn;
}

before(async () => {
  installShim();
  searchMod = await import('../src/renderer/search/search.js');
});

after(() => {
  setLang('ru');
});

describe('строка поиска: крестик очистки (задача 5e4b3ddb)', () => {
  it('обёртка встаёт на место поля, поле — внутрь, воронка остаётся следующей', () => {
    const { row, input, funnel } = makeRow();
    const field = searchMod.attachSearchClear(asInput(input));
    assert.ok(row.children[0] === field as unknown as ShimElement, 'обёртка на месте поля');
    assert.ok(row.children[1] === funnel, 'воронка осталась следующей в строке');
    assert.ok((field as unknown as ShimElement).children[0] === input, 'поле внутри обёртки');
    assert.ok(
      (field as unknown as ShimElement).classList.contains('ui-clearable'),
      'обёртка — фасад `wrapClearable`, своих классов нет',
    );
  });

  it('крестик появляется у непустого поля и скрыт у пустого', () => {
    const { input } = makeRow();
    const btn = clearButton(searchMod.attachSearchClear(asInput(input)));
    assert.equal(btn.hidden, true, 'пустое поле — очищать нечего');
    input.value = 'мысль';
    input.emit('input');
    assert.equal(btn.hidden, false, 'непустое — кнопка видна');
    input.value = 'мысль стенда';
    input.emit('change');
    assert.equal(btn.hidden, false, 'видимость следит и за `change`');
    input.value = '';
    input.emit('input');
    assert.equal(btn.hidden, true, 'очищенное поле — кнопка снова скрыта');
  });

  it('кнопка — нативная `button` в Tab-порядке (Enter/Space синтезируют click)', () => {
    const { input } = makeRow();
    const btn = clearButton(searchMod.attachSearchClear(asInput(input)));
    assert.equal(btn.tagName, 'button');
    assert.equal(btn.type, 'button', 'кнопка не отправляет форму');
    assert.equal(btn.disabled, false, 'кнопка доступна');
    assert.equal(btn.tabIndex, 0, 'Tab доводит фокус до кнопки');
  });

  it('клик очищает значение, шлёт `input` и возвращает фокус в поле', () => {
    const { input } = makeRow();
    const btn = clearButton(searchMod.attachSearchClear(asInput(input)));
    let inputs = 0;
    input.addEventListener('input', () => {
      inputs += 1;
    });
    input.value = 'лента';
    btn.click();
    assert.equal(input.value, '', 'значение очищено');
    assert.equal(inputs, 1, 'уходит ровно одно событие `input` — путь ручного стирания');
    assert.equal(input.focused, true, 'фокус после очистки — в поле ввода');
    assert.equal(btn.hidden, true, 'крестик скрылся вместе со значением');
  });

  it('подпись и aria-label крестика локализованы ru/en/zh', () => {
    const expected: Record<string, string> = {
      ru: ru['actions.reset'],
      en: en['actions.reset'],
      zh: zh['actions.reset'],
    };
    for (const lang of ['ru', 'en', 'zh']) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      const { input } = makeRow();
      const btn = clearButton(searchMod.attachSearchClear(asInput(input)));
      assert.equal(btn.title, expected[lang], `${lang}: подсказка из словаря`);
      assert.equal(btn.getAttribute('aria-label'), expected[lang], `${lang}: доступное имя`);
      assert.equal(btn.title, t('actions.reset'), `${lang}: тот же ключ словаря`);
    }
  });

  it('mountSearch подключает крестик и считает его частью панели', () => {
    const src = readText(SEARCH_TS);
    assert.match(
      src,
      /const searchField = attachSearchClear\(input\);/,
      'поле обёрнуто крестиком при монтировании панели',
    );
    assert.match(
      src,
      /insidePanel: host\.contains\(target\) \|\| searchField\.contains\(target\)/,
      'клик по крестику — не «клик вне панели»: список результатов не закрывается',
    );
    assert.match(
      src,
      /const row = chrome\.input\.closest\('\.search-row'\) \?\? chrome\.input\.parentElement;/,
      'панель считается от строки, а не от обёртки поля',
    );
    assert.match(
      src,
      /const searchRow = input\.closest\('\.search-row'\) \?\? input\.parentElement;/,
      'F6 считает строку классом, а не родителем поля',
    );
  });

  it('восстановление search_state синхронизирует крестик без второго поиска', () => {
    const restore =
      readText(SEARCH_TS).match(/async function restoreState\(\)[\s\S]*?\n\}/)?.[0] ?? '';
    assert.ok(restore !== '', 'restoreState объявлена');
    assert.match(
      restore,
      /chrome\.input\.value = parsed\.q;[\s\S]*?chrome\.input\.dispatchEvent\(new Event\('input'\)\);/,
      'сохранённый запрос ставится событием `input` — крестик виден сразу',
    );
    assert.match(
      restore,
      /window\.clearTimeout\(searchTimer\);\s*searchTimer = null;/,
      'debounce от синхронизации снят — поиск ниже идёт сразу, как прежде',
    );
  });
});
