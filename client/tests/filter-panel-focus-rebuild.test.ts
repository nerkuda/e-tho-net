/**
 * Каретка в панели отборов и поздняя пересборка её содержимого (ошибка
 * 81b328ce): первый `Ctrl+Shift+O` сразу после смены вида на «Структуры».
 *
 * Сценарий ошибки: смена вида монтирует панель и запускает чтение живого
 * справочника свойств; прыжок успевает поставить каретку в панель ДО ответа
 * чтения, а `.then(renderPanel)` пересобирает содержимое целиком
 * (`clear`/`replaceChildren`) и молча выбрасывает фокус. Для человека это
 * «прыжок не сработал», для набора в поле панели — оборванный ввод.
 *
 * Кейсы:
 *   1. регресс: после прыжка и позднего ответа реестра каретка остаётся в
 *      панели отборов (до фикса узел вынесен из дерева пересборкой);
 *   2. `captureFocusWithin` возвращает восстановление только при фокусе внутри
 *      контейнера — чужой фокус пересборка не перетягивает;
 *   3. структура после пересборки другая — запасная цель сама панель
 *      (`tabindex=-1`), каретка не оказывается в `body`.
 *   4. панель отбора «Дневника» (`mountChronicleFilterPanel`, свой
 *      `renderPanel`) — тот же поздний ответ реестра не отбирает каретку.
 *   5–6. baseline маркера ● при открытии сохранённого legacy-отбора: обе панели
 *      кладут в снимок НОРМАЛИЗОВАННОЕ определение (задача 89e389b3), поэтому
 *      только что открытый `link_types` + `{all:true}` не выглядит изменённым.
 *
 * Запуск: обычный прогон `npm -w @etn/client test` (DOM-шим, без jsdom).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

type Dict = Record<string, unknown>;

const NET = '00000000-0000-4000-8000-0000000000c1';

/** Сколько раз экран/панель запросили реестр свойств. */
let registryCalls = 0;
/** Разрешения отложенных чтений реестра (поздний ответ = гонка ошибки). */
let pendingReads: Array<() => void> = [];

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
  activeElement: null,
  // Подмена фокуса наблюдаема: `focus()` шима ведёт `document.activeElement`.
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
  // Чтение реестра держим в полёте: его ответ — событие «панель пересобралась».
  propertyRegistry: {
    list: async (): Promise<unknown[]> => {
      registryCalls += 1;
      await new Promise<void>((resolve) => pendingReads.push(resolve));
      return [];
    },
  },
  structures: {
    query: async () => ({ items: [], total: 0, directions: {}, next_cursor: null }),
  },
  savedFilters: {
    list: async () => [],
    create: async () => ({}),
    update: async () => ({}),
    remove: async () => undefined,
  },
  thoughts: { resolve: async () => [], findDuplicates: async () => [] },
  history: { list: async () => [] },
  // Панель «Дневника» перечитывает СВОИ сохранённые отборы при монтировании.
  chronicleFilters: {
    list: async () => [],
    create: async () => ({}),
    update: async () => ({}),
    remove: async () => undefined,
  },
  chronicle: { query: async () => ({ rows: [], total: 0, warnings: null }) },
};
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

const stateMod = await import('../src/renderer/state.js');
const panelMod = await import('../src/renderer/screens/structures/filter-panel.js');
const chroniclePanelMod = await import('../src/renderer/screens/chronicle/filter-panel.js');
const structuresMod = await import('../src/renderer/screens/structures/structures.js');
const catalogueMod = await import('../src/renderer/lib/property-catalogue.js');
const navMod = await import('../src/renderer/lib/ui/panel-nav.js');
const focusKeepMod = await import('../src/renderer/lib/focus-keep.js');

/** Дождаться асинхронных чтений и их продолжений. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** Прочитать текущий фокус окна. */
function activeElement(): HTMLElement | null {
  return ((globalThis as Dict).document as { activeElement: HTMLElement | null }).activeElement;
}

/** Отпустить все отложенные чтения реестра и дать продолжениям отработать. */
async function releaseRegistry(): Promise<void> {
  const reads = pendingReads;
  pendingReads = [];
  for (const resolve of reads) resolve();
  await flush();
}

/** Шим-элемент под видом `HTMLElement`. */
function make(tag: string, className?: string): ShimElement {
  return new ShimElement(tag, className);
}

let mountedStructures: (() => void) | null = null;

beforeEach(() => {
  pendingReads = [];
  registryCalls = 0;
  navMod.panelNavInternals.reset();
  catalogueMod.resetPropertyCatalogue();
});

afterEach(() => {
  if (mountedStructures !== null) {
    mountedStructures();
    mountedStructures = null;
  }
  panelMod.unmountFilterPanel();
  chroniclePanelMod.unmountChronicleFilterPanel();
  navMod.panelNavInternals.reset();
  catalogueMod.resetPropertyCatalogue();
});

describe('каретка в панели отборов при поздней пересборке (81b328ce)', () => {
  it('1. прыжок Ctrl+Shift+O после смены вида: поздний ответ реестра не отбирает каретку', async () => {
    stateMod.store.update({
      networkId: NET,
      network: null,
      activeView: 'structures',
      screen: 'workspace',
      tabs: [{ tab_id: 'tab-A', network_id: NET, structures_state: null }] as any,
      activeTabId: 'tab-A',
      rtStatusByNetwork: { [NET]: 'connected' },
    } as any);

    const host = make('div');
    mountedStructures = structuresMod.mountStructures(host as unknown as HTMLElement);
    // Экран показан (в продукте класс снимает переключатель видов).
    host.classList.remove('hidden');
    // Панель отборов (каркас добавил к полотну плавающую кнопку скрытия).
    const filtersPanel = host.querySelectorAll('.st-filter')[0] as unknown as HTMLElement;
    assert.ok(filtersPanel !== undefined, 'панель отборов смонтирована');
    assert.ok(
      navMod.filterPanelsJumpAvailable(),
      'сразу после смены вида прыжок доступен — панель объявлена',
    );
    // Чтение реестра свойств уже в полёте — его запустило монтирование панели.
    await flush();
    assert.ok(registryCalls > 0, 'чтение реестра запущено');

    // Быстрая последовательность сценария: вид → немедленно прыжок, без пауз.
    assert.equal(navMod.jumpToFilterPanels(), true, 'прыжок исполнен');
    const entered = activeElement();
    assert.ok(
      entered !== null && filtersPanel.contains(entered),
      'первый прыжок поставил каретку в панель отборов: active=' +
        String((entered as unknown as { className?: string })?.className) +
        ' tag=' +
        String((entered as unknown as { tagName?: string })?.tagName) +
        ' children=' +
        String((filtersPanel as unknown as { children?: { length: number } }).children?.length) +
        ' host=' +
        String(host.className),
    );

    // Поздний ответ реестра свойств: панель пересобирает содержимое целиком.
    await releaseRegistry();

    const after = activeElement();
    assert.ok(after !== null, 'каретка не ушла в body');
    assert.ok(
      filtersPanel.contains(after),
      'поздняя пересборка панели не выбросила каретку из панели отборов',
    );
  });

  it('2. чужой фокус вне контейнера пересборка не перетягивает', () => {
    const doc = (globalThis as Dict).document as { activeElement: HTMLElement | null };
    const container = make('div');
    const inside = make('button');
    container.append(inside as any);
    const outside = make('button');

    doc.activeElement = outside as unknown as HTMLElement;
    assert.equal(focusKeepMod.captureFocusWithin(container as unknown as HTMLElement), null);

    doc.activeElement = inside as unknown as HTMLElement;
    assert.equal(
      typeof focusKeepMod.captureFocusWithin(container as unknown as HTMLElement),
      'function',
      'фокус внутри — восстановление возвращается',
    );
  });

  it('3. структура пересобралась иначе: запасная цель — сама панель', () => {
    const doc = (globalThis as Dict).document as { activeElement: HTMLElement | null };
    const root = make('div');
    const leaf = make('button');
    root.append(make('div') as any, leaf as any);
    doc.activeElement = leaf as unknown as HTMLElement;

    const restore = focusKeepMod.captureFocusWithin(root as unknown as HTMLElement);
    assert.ok(restore !== null, 'фокус внутри — снимок сделан');

    // Пересборка потеряла прежнюю ветку: по пути узла больше нет.
    root.replaceChildren(make('div') as any);
    restore();

    assert.equal(activeElement(), root as unknown as HTMLElement, 'каретка встала в панель');
    assert.equal(root.tabIndex, -1, 'панель фокусируема программно');
  });

  it('4. панель отбора «Дневника»: поздний ответ реестра не отбирает каретку', async () => {
    stateMod.store.update({
      networkId: NET,
      network: null,
      activeView: 'chronicle',
      screen: 'workspace',
      tabs: [{ tab_id: 'tab-A', network_id: NET }] as any,
      activeTabId: 'tab-A',
      rtStatusByNetwork: { [NET]: 'connected' },
    } as any);

    // У «Дневника» свой renderPanel (screens/chronicle/filter-panel.ts): поздний
    // loadPropertyDefs тоже пересобирает содержимое целиком.
    const host = make('div');
    chroniclePanelMod.mountChronicleFilterPanel(host as unknown as HTMLElement, {
      apply: () => undefined,
    });
    await flush();
    assert.ok(registryCalls > 0, 'чтение реестра запущено');

    const control = host.findAll((node) => node.tagName.toLowerCase() === 'button')[0];
    assert.ok(control, 'в панели «Дневника» есть кнопка для каретки');
    (control as unknown as HTMLElement).focus();
    assert.equal(
      activeElement(),
      control as unknown as HTMLElement,
      'каретка стоит в панели «Дневника»',
    );

    await releaseRegistry();

    const after = activeElement();
    assert.ok(after !== null, 'каретка не ушла в body');
    assert.ok(host.contains(after as unknown as ShimElement), 'поздняя пересборка не выбросила каретку из панели «Дневника»');
  });
});

describe('открытие legacy-отбора не помечает его изменённым (89e389b3)', () => {
  /** Устаревшая запись отбора: `link_types` + `{all:true}` (эквивалент all_links). */
  const legacyHierarchy = {
    version: 1,
    filter: {
      entity: { kind: 'parents' },
      operator: 'in_hierarchy',
      mode: 'link_types',
      link_types: { all: true },
      value: ['t-1'],
    },
    sort: [],
  };

  /** Маркер ● «отбор изменён» в футере панели. */
  const changedMarker = (root: ShimElement): ShimElement | undefined =>
    root.findAll((node) => node.classList.contains('ff-changed'))[0];

  it('5. «Структуры»: baseline — нормализованное определение, маркер скрыт', async () => {
    stateMod.store.update({
      networkId: NET,
      network: null,
      activeView: 'structures',
      screen: 'workspace',
      tabs: [{ tab_id: 'tab-A', network_id: NET, structures_state: null }] as any,
      activeTabId: 'tab-A',
      rtStatusByNetwork: { [NET]: 'connected' },
    } as any);

    const host = make('div');
    panelMod.mountFilterPanel(host as unknown as HTMLElement, {
      onApply: () => undefined,
      onStatePersist: () => undefined,
      onCommands: () => undefined,
    });
    await flush();
    await releaseRegistry();

    panelMod.applySavedFilter({
      id: 'sf-legacy',
      name: 'Старый отбор',
      definition: legacyHierarchy,
    });

    const marker = changedMarker(host);
    assert.ok(marker !== undefined, 'маркер ● построен футером');
    assert.equal(marker!.hidden, true, 'только что открытый отбор не изменён');
  });

  it('6. «Дневник»: baseline — `{ast, order}`, маркер скрыт', async () => {
    stateMod.store.update({
      networkId: NET,
      network: null,
      activeView: 'chronicle',
      screen: 'workspace',
      tabs: [{ tab_id: 'tab-A', network_id: NET }] as any,
      activeTabId: 'tab-A',
      rtStatusByNetwork: { [NET]: 'connected' },
    } as any);

    const host = make('div');
    chroniclePanelMod.mountChronicleFilterPanel(host as unknown as HTMLElement, {
      apply: () => undefined,
    });
    await flush();
    await releaseRegistry();

    chroniclePanelMod.applySavedFilter({
      id: 'sf-legacy',
      name: 'Старый отбор',
      definition: { ast: legacyHierarchy, order: 'desc' },
    });

    const marker = changedMarker(host);
    assert.ok(marker !== undefined, 'маркер ● построен футером «Дневника»');
    assert.equal(marker!.hidden, true, 'только что открытый отбор не изменён');
  });
});
