/**
 * Строка поиска: блокирующая запись отбора останавливает запрос (замечание
 * проверки 2026-12-16 по задаче 98d81a46, п. 2).
 *
 * У строки поиска нет футера единого редактора (`footer: false`), поэтому гейт
 * «Применить»/«Сохранить» здесь не срабатывает. Пустой набор типов связей
 * режима «в иерархии по выбранным типам» сервер отвергает формой (422) — запрос
 * не должен уходить: пользователь видит диагностику конструктора вместо
 * серверной ошибки. Тот же путь — сохранённое состояние с неприменимым режимом:
 * wire его уже не пишет (блокер проверки), поэтому запрос исполним.
 *
 * Панель поиска монтируется по конвенции `search-panel-dismiss.test.ts`
 * (только там, где проверяется её живое поведение); живой путь «нажатие →
 * строка поиска → запрос» гоняет стенд-сценарий.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const NET = '00000000-0000-4000-8000-00000000000a';

/** Минимальное окружение окна: панель поиска и фасады полей. */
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
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<string, unknown>;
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
  win['localStorage'] = { getItem: () => null, setItem: () => undefined };
  win['getComputedStyle'] = () => ({ getPropertyValue: () => '' });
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

const { UI_STATE_KEY, FILTER_AST_VERSION } = await import('@etn/shared');
const { defaultSearchCriteriaState, searchCriteriaToStored } = await import(
  '../src/renderer/lib/filter-builder.js'
);
const { mountSearch } = await import('../src/renderer/search/search.js');
const { store } = await import('../src/renderer/state.js');

/** Снимок для L4 `search_state`: запрос и отбор. */
interface SeededState {
  q: string;
  options: unknown;
}

/** Отбор с одним условием «Родители в иерархии». */
function hierarchyState(linkTypes: { type_ids: string[]; include_untyped: boolean } | { all: true }) {
  const state = defaultSearchCriteriaState();
  state.tree = {
    kind: 'group',
    op: 'and',
    children: [
      {
        kind: 'leaf',
        entity: { kind: 'parents' },
        operator: 'in_hierarchy',
        value: { kind: 'list', items: ['t-1'] },
        mode: 'link_types',
        link_types: linkTypes,
      } as any,
    ],
  } as any;
  return state;
}

interface Mounted {
  host: ShimElement;
  teardown: () => void;
  searchCalls: () => number;
}

/** Панель поиска с подставленным сохранённым состоянием и счётчиком запросов. */
async function mountWith(seeded: SeededState, text = 'слово'): Promise<Mounted> {
  let calls = 0;
  const emptyResponse = {
    by_names: [],
    by_texts: [],
    by_links: [],
    by_chrono: [],
    meta: { total_in_group: { names: 0, texts: 0, links: 0, chronology: 0 } },
  };
  const win = (globalThis as any).window as Record<string, any>;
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
      getState: async (_networkId: string, key: string) =>
        key === UI_STATE_KEY.SEARCH_STATE ? JSON.stringify(seeded) : null,
      setState: async () => undefined,
    },
    thoughts: {
      search: async () => {
        calls += 1;
        return emptyResponse;
      },
      // Кэш имён мыслей догружает подписи после рендера — вне теста тоже.
      resolve: async () => [],
    },
    networks: { structure: async () => null },
  };
  store.update({ networkId: NET, activeTabId: null } as never);
  const host = new ShimElement('div', 'search-panel');
  const input = new ShimElement('INPUT', 'search-input');
  const row = new ShimElement('div', 'search-row');
  row.append(input);
  const teardown = mountSearch({
    host: host as unknown as HTMLElement,
    input: input as unknown as HTMLInputElement,
  });
  // Фокус поля восстанавливает L4-состояние (запрос в снимке пустой — поиск не
  // стартует). Набор текста ниже — уже с разобранным отбором: так гейт виден
  // без гонки «сохранённый запрос раньше сохранённого отбора».
  (input as unknown as { focus: () => void }).focus();
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  input.value = text;
  (input as unknown as { emit: (type: string) => void }).emit('input');
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  return { host, teardown, searchCalls: () => calls };
}

/** Тексты предупреждений диагностики в результатах. */
function diagnosticTexts(host: ShimElement): string[] {
  return host
    .findAll((el) => el.classList.contains('search-diagnostic-warning'))
    .map((el) => el.textContent ?? '');
}

describe('поиск: блокирующая запись отбора не отправляет запрос', () => {
  it('пустой набор типов связей: запрос не ушёл, показана диагностика', async () => {
    const mounted = await mountWith({
      q: '',
      options: searchCriteriaToStored(hierarchyState({ type_ids: [], include_untyped: false })),
    });
    try {
      assert.equal(mounted.searchCalls(), 0, 'запрос не отправлен — сервер не ответит 422');
      const texts = diagnosticTexts(mounted.host);
      assert.equal(texts.length, 1, 'диагностика конструктора видна в результатах');
      assert.match(texts[0]!, /типы связей не выбраны/i, 'текст записи пустого набора');
    } finally {
      mounted.teardown();
    }
  });

  it('исполнимый набор: запрос уходит, диагностики нет', async () => {
    const mounted = await mountWith({
      q: '',
      options: searchCriteriaToStored(hierarchyState({ type_ids: ['lt-1'], include_untyped: true })),
    });
    try {
      assert.ok(mounted.searchCalls() > 0, 'запрос ушёл — набор непустой');
      assert.deepEqual(diagnosticTexts(mounted.host), [], 'блокирующей диагностики нет');
    } finally {
      mounted.teardown();
    }
  });

  it('сохранённый неприменимый режим не попадает в wire и не блокирует поиск', async () => {
    // Снимок старого клиента: `eq` с остатками режима «в иерархии». Блокер
    // проверки (смена оператора) такой формы в wire не пишет — запрос исполним.
    const seed = hierarchyState({ type_ids: [], include_untyped: false }) as any;
    seed.tree.children[0].operator = 'eq';
    const stored = searchCriteriaToStored(seed);
    const ast = (stored as { ast?: { filter?: { children?: Array<Record<string, unknown>> } } }).ast;
    const leafWire = ast?.filter?.children?.[0];
    assert.equal(leafWire?.['mode'], undefined, 'wire без устаревшего режима');
    assert.equal(leafWire?.['link_types'], undefined, 'wire без набора');
    const mounted = await mountWith({ q: '', options: stored });
    try {
      assert.ok(mounted.searchCalls() > 0, 'запрос ушёл');
      assert.deepEqual(diagnosticTexts(mounted.host), [], 'диагностики нет');
    } finally {
      mounted.teardown();
    }
  });
});

// Версия AST в снимке не проверяется отдельно: `searchCriteriaToStored` пишет
// текущую (`FILTER_AST_VERSION`), а читает сохранённый снимок общий конвертер.
void FILTER_AST_VERSION;
