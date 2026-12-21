/**
 * «Структуры мыслей»: приклеенная строка итогов и кнопка «Вниз» (задача
 * 62ad518e).
 *
 * Проверяется продуктовый путь на DOM-шиме (экран монтируется целиком):
 *   1. строка итогов — сиблинг `.st-results` внутри обёртки, вне прокрутки
 *      (`.st-results` не содержит строку), счётчик «Показано 0 из 0», кнопка
 *      «Вниз» недоступна, индикатор масштаба берёт начальный `canvasZoom`;
 *   2. с результатами счётчик считает `resultIds` и `total`, кнопка активна,
 *      «Показать ещё» остаётся внизу `.st-results` (не в строке итогов);
 *   3. кнопка «Вниз» прокручивает последнюю строку, ставит курсор на её ключ
 *      (`data-key`), фокус уходит на хост дерева, мысль не открывается;
 *   4. «Показать ещё» догружает страницу: счётчик и число строк растут,
 *      кнопка листания исчезает, строка итогов остаётся вне прокрутки;
 *   5. индикатор масштаба обновляется по `canvasZoom` независимо от дерева и
 *      вида, в том числе при смене сети; клик по строке итогов не сбрасывает
 *      выделение (слушатель — только на скролл-хосте).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import type { NetworkProperty } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

type Dict = Record<string, unknown>;
type StructuresQueryResult = {
  items: Array<Record<string, unknown>>;
  total: number;
  directions: Record<string, unknown>;
  next_cursor: string | null;
};

const NET_A = '00000000-0000-4000-8000-0000000000a1';
const NET_B = '00000000-0000-4000-8000-0000000000b2';

/** Ответы `etn.structures.query` по вызову: тест задаёт сценарий страницы. */
let queryImpl: (filter: any) => StructuresQueryResult = () => emptyPage();
/** Запросы страницы — журнал кейсов (сеть, курсор). */
const queries: Array<{ networkId: string; cursor: unknown }> = [];

function emptyPage(): StructuresQueryResult {
  return { items: [], total: 0, directions: {}, next_cursor: null };
}

/** Минимальная ссылка на мысль для строки дерева. */
function thought(index: number): Record<string, unknown> {
  return {
    id: `thought-${index}`,
    title: `Мысль ${index}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

function installShims(): void {
  (globalThis as Dict).HTMLElement = ShimElement;
  (globalThis as Dict).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body: new ShimElement('body'),
    documentElement: { style: {}, classList: new ShimElement('html').classList },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
    getSelection: () => null,
  } satisfies Dict;
  const win = ((globalThis as Dict).window ?? ((globalThis as Dict).window = {})) as Dict;
  win.innerWidth = 1400;
  win.innerHeight = 900;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.setInterval = setInterval;
  win.clearInterval = clearInterval;
  win.requestAnimationFrame = (fn: () => void) => {
    fn();
    return 1;
  };
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  win.etn = {
    ui: { getState: async () => null, setState: async () => undefined },
    tabs: { updateState: async () => undefined, list: async () => [] },
    propertyRegistry: {
      list: async (): Promise<NetworkProperty[]> => [],
    },
    structures: {
      query: async (networkId: string, filter: any) => {
        queries.push({ networkId, cursor: filter?.cursor });
        return queryImpl(filter);
      },
    },
    savedFilters: {
      list: async () => [],
      create: async () => ({}),
      update: async () => ({}),
      remove: async () => undefined,
    },
    thoughts: { resolve: async () => [], findDuplicates: async () => [] },
    history: { list: async () => [] },
  } satisfies Dict;
  (globalThis as Dict).ResizeObserver = class {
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
  (globalThis as Dict).requestAnimationFrame = win.requestAnimationFrame;
  (globalThis as Dict).localStorage = win.localStorage;
}

installShims();

const stateMod = await import('../src/renderer/state.js');
const panelMod = await import('../src/renderer/screens/structures/filter-panel.js');
const structuresMod = await import('../src/renderer/screens/structures/structures.js');
const kbdNavMod = await import('../src/renderer/screens/structures/kbd-nav.js');
const catalogueMod = await import('../src/renderer/lib/property-catalogue.js');

/** Дождаться асинхронных чтений и их продолжений. */
async function flush(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
}

let mounted: (() => void) | null = null;
let mountSeq = 0;

afterEach(() => {
  if (mounted !== null) {
    mounted();
    mounted = null;
  }
  panelMod.unmountFilterPanel();
  catalogueMod.resetPropertyCatalogue();
  queries.length = 0;
});

/** Смонтировать экран «Структуры» в свежей паре «сеть + вкладка». */
async function mountStructures(overrides: Record<string, unknown> = {}): Promise<{
  host: ShimElement;
  summary: ShimElement;
  counter: ShimElement;
  down: ShimElement;
  zoom: ShimElement;
  results: ShimElement;
  wrap: ShimElement;
}> {
  mountSeq += 1;
  const tabId = `tab-summary-${mountSeq}`;
  stateMod.store.update({
    network: null,
    networkId: NET_A,
    activeView: 'structures',
    screen: 'workspace',
    activeTabId: tabId,
    tabs: [{ tab_id: tabId, network_id: NET_A }],
    rtStatusByNetwork: { [NET_A]: 'connected' },
    canvasZoom: 1,
    selection: [],
    selectedLinkId: null,
    structuresActiveThoughtId: null,
    structuresActiveThought: null,
    ...overrides,
  } as any);
  const host = new ShimElement('div');
  mounted = structuresMod.mountStructures(host as unknown as HTMLElement);
  await flush();
  const wrap = host.querySelector('.st-results-wrap');
  const summary = host.querySelector('.st-summary');
  const results = host.querySelector('.st-results');
  const counter = summary?.querySelector('.st-summary-count') ?? null;
  const down = summary?.querySelector('.st-summary-down') ?? null;
  const zoom = summary?.querySelector('.st-summary-zoom') ?? null;
  assert.ok(wrap && summary && results && counter && down && zoom, 'строка итогов и дерево смонтированы');
  return { host, summary, counter, down, zoom, results, wrap };
}

function zoomText(zoom: ShimElement): string {
  return zoom.querySelector('.ui-zoom-value')?.textContent ?? zoom.textContent;
}

describe('«Структуры»: приклеенная строка итогов и кнопка «Вниз» (62ad518e)', () => {
  it('1. строка итогов вне прокрутки; при 0 результатов — «Показано 0 из 0» и кнопка disabled', async () => {
    queryImpl = () => emptyPage();
    const { summary, counter, down, zoom, results, wrap } = await mountStructures({
      canvasZoom: 1.25,
      selectedLinkId: 'link-selected',
    });

    // Геометрия DOM: обёртка → строка → скролл-хост; строка — сиблинг, а не
    // потомок прокручиваемого дерева.
    assert.ok(summary.parent === wrap, 'строка итогов — ребёнок обёртки');
    assert.ok(results.parent === wrap, 'дерево — ребёнок обёртки');
    assert.equal(results.contains(summary), false, 'строка итогов не внутри прокрутки');
    assert.equal(summary.contains(results), false);
    assert.ok(wrap.children[0] === summary, 'строка итогов идёт перед деревом');
    assert.ok(wrap.children[1] === results);

    assert.equal(counter.textContent, 'Показано 0 из 0');
    assert.equal(down.disabled, true, 'при нуле строк кнопка недоступна');
    assert.equal((down as any).title, 'Вниз');
    assert.equal(down.getAttribute('aria-label'), 'Вниз');
    assert.ok(down.classList.contains('ui-btn--icon'), 'кнопка — фасад iconButton');
    assert.equal(zoomText(zoom), ' 125%', 'индикатор берёт начальный canvasZoom');

    // Клик по строке итогов не доходит до слушателя скролл-хоста и не сбрасывает выделение.
    summary.dispatchEvent({ type: 'click', target: summary, bubbles: true });
    assert.equal(stateMod.store.state.selectedLinkId, 'link-selected');
    // А клик по пустому месту дерева — штатный сброс.
    results.dispatchEvent({ type: 'click', target: results, bubbles: true });
    assert.equal(stateMod.store.state.selectedLinkId, null);
  });

  it('2. счётчик n/total, кнопка «Вниз» прокручивает последнюю строку и ставит на неё курсор', async () => {
    queryImpl = () => ({
      items: [thought(1), thought(2), thought(3)],
      total: 10,
      directions: {},
      next_cursor: 'cursor-2',
    });
    const { summary, counter, down, results } = await mountStructures();
    assert.equal(counter.textContent, 'Показано 3 из 10');
    assert.equal(down.disabled, false);

    const rows = results.querySelectorAll('.st-row');
    assert.equal(rows.length, 3, 'три строки результата');
    const lastRow = rows[rows.length - 1]!;
    const lastCloud = lastRow.querySelector('.st-cloud.cloud');
    assert.ok(lastCloud, 'облачко последней строки');
    assert.equal(lastRow.dataset['key'], 'thought-3');
    assert.equal(lastCloud.dataset['id'], 'thought-3');

    // «Показать ещё» — внизу прокручиваемого дерева, не в строке итогов.
    assert.ok(summary.querySelector('.st-more') === null);
    const more = results.querySelector('.st-more');
    assert.ok(more, 'кнопка «Показать ещё» остаётся в дереве');
    assert.ok(
      results.children[results.children.length - 1] === more,
      '«Показать ещё» — внизу списка',
    );

    let scrolled: { block?: string; inline?: string } | null = null;
    (lastCloud as any).scrollIntoView = (options: { block?: string; inline?: string }) => {
      scrolled = options;
    };
    // Редактор при клике «Вниз» не открывается: текущая мысль не меняется.
    const beforeTarget = stateMod.store.state.structuresActiveThoughtId;
    down.click();

    assert.deepEqual(scrolled, { block: 'nearest', inline: 'nearest' });
    assert.ok(lastCloud.classList.contains('kbd-cursor'), 'курсор на последней строке');
    assert.equal(stateMod.store.state.structuresActiveThoughtId, beforeTarget);
    assert.equal(kbdNavMod.getStructuresCaretThought(), 'thought-3');
    const active = (globalThis as Dict).document as { activeElement: unknown };
    assert.ok(active.activeElement === results, 'DOM-фокус на скролл-хосте дерева');
  });

  it('3. «Показать ещё» догружает страницу: счётчик и строки растут, строка итогов на месте', async () => {
    queryImpl = (filter) =>
      filter?.cursor === 'cursor-2'
        ? {
            items: [thought(4), thought(5)],
            total: 5,
            directions: {},
            next_cursor: null,
          }
        : {
            items: [thought(1), thought(2), thought(3)],
            total: 5,
            directions: {},
            next_cursor: 'cursor-2',
          };
    const { counter, results, summary, wrap } = await mountStructures();
    assert.equal(counter.textContent, 'Показано 3 из 5');
    const more = results.querySelector('.st-more');
    assert.ok(more, 'есть следующая страница');
    more.click();
    await flush();

    assert.equal(results.querySelectorAll('.st-row').length, 5, 'строки второй страницы добавлены');
    assert.equal(counter.textContent, 'Показано 5 из 5');
    assert.ok(results.querySelector('.st-more') === null, 'листание завершено');
    assert.equal(results.contains(summary), false, 'строка итогов осталась вне прокрутки');
    assert.ok(wrap.children[0] === summary);
    assert.ok(wrap.children[1] === results);
  });

  it('4. индикатор масштаба обновляется независимо от дерева и вида, в том числе при смене сети', async () => {
    queryImpl = () => emptyPage();
    const { zoom } = await mountStructures({ canvasZoom: 1 });
    assert.equal(zoomText(zoom), ' 100%');

    // Масштаб меняется на активном виде — индикатор обновляется.
    stateMod.store.update({ canvasZoom: 1.5 } as any);
    assert.equal(zoomText(zoom), ' 150%');

    // Вид скрыт (ранний return подписчика, renderTree не идёт) — индикатор
    // всё равно обновляется.
    stateMod.store.update({ activeView: 'map', canvasZoom: 0.95 } as any);
    assert.equal(zoomText(zoom), ' 95%');

    // Смена сети меняет масштаб — значение снова применяется.
    stateMod.store.update({
      activeView: 'structures',
      networkId: NET_B,
      activeTabId: 'tab-summary-net-b',
      tabs: [{ tab_id: 'tab-summary-net-b', network_id: NET_B }],
      canvasZoom: 1.1,
    } as any);
    await flush();
    assert.equal(zoomText(zoom), ' 110%');
  });
});
