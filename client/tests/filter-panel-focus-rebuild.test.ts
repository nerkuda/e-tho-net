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
 *   7–8. realtime-перезапрос отбора (ошибка 2cf05666): смена серверной
 *      диагностики не пересобирает редактор — поля ввода/чипы, фокус и
 *      открытая выпадашка живого поиска переживают ответ запроса; в «Дневнике»
 *      тот же путь.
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
  thoughts: {
    resolve: async () => [],
    // Живой поиск значения условия: непустой запрос даёт одну строку, чтобы
    // выпадашка действительно открылась (кейсы realtime-диагностики 2cf05666).
    findDuplicates: async (_networkId: string, title: string) =>
      title.trim() === ''
        ? []
        : [
            {
              id: '00000000-0000-4000-8000-0000000000aa',
              title: 'Васнецов',
              synonyms: [],
              matched_on: 'title',
              type_id: null,
              icon: null,
              icon_kind: 'emoji',
              fg_color: null,
              bg_color: null,
              font_bold: null,
              font_italic: null,
              font_underline: null,
              font_strike: null,
              parent_title: null,
            },
          ],
  },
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
const builderMod = await import('../src/renderer/lib/filter-builder.js');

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

/** Корень документа-шима (выпадашки подсказок живут в `document.body`). */
function bodyRoot(): ShimElement {
  return ((globalThis as Dict).document as { body: ShimElement }).body;
}

/** Открытая выпадашка живого поиска (общая `lib/suggest-dropdown.ts`). */
function bodyDropdown(): ShimElement | null {
  return bodyRoot().findAll((node) => node.classList.contains('type-combo-list'))[0] ?? null;
}

/** Поля живого поиска значения условия (одиночное комбо). */
function comboInputs(root: ShimElement): ShimElement[] {
  return root.findAll((node) => node.classList.contains('entity-combo-input'));
}

/** Своя (прямая дочерняя) строка диагностики узла, не вложенных строк. */
function ownIssue(node: ShimElement): ShimElement | null {
  return node.children.find((child) => child.classList.contains('ft-issue')) ?? null;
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
  // Выпадашки подсказок живут в `document.body` вне корня панели — снимаем,
  // иначе следующая проверка увидит список прошлого кейса.
  for (const node of bodyRoot().findAll((n) => n.classList.contains('type-combo-list'))) node.remove();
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

// ---------------------------------------------------------------------------
// Realtime-перезапрос отбора не пересобирает редактор (ошибка 2cf05666)
// ---------------------------------------------------------------------------

describe('realtime-диагностика не обрывает ввод в живом поиске (2cf05666)', () => {
  /** Строка-условие «Родители»: значение — одиночное комбо с живым поиском. */
  function parentsTree(): unknown {
    const state = builderMod.defaultFilterCriteriaState() as any;
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [builderMod.defaultFilterTreeLeaf({ kind: 'parents' } as any)],
    };
    return state;
  }

  /** Серверная красная запись по первой строке (адрес поля операнда). */
  const entityIssue = {
    severity: 'error' as const,
    source: 'server' as const,
    code: 'entity_deleted' as const,
    path: 'filter.children[0].entity',
    message: 'Мысль удалена — отбор нельзя применить.',
  };

  it('7. «Структуры»: пустая/та же диагностика — поле, фокус и выпадашка те же; изменилась — правится только запись', async () => {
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
    panelMod.setFilterState({
      ...(parentsTree() as any),
      savedFilterId: null,
      panelWidth: null,
    });
    await flush();
    await releaseRegistry();

    const input = comboInputs(host)[0];
    assert.ok(input !== undefined, 'поле живого поиска построено');
    input!.focus();
    input!.emit('focus');
    input!.value = 'Вас';
    input!.emit('input');
    await flush();
    const dropdown = bodyDropdown();
    assert.ok(dropdown !== null, 'выпадашка живого поиска открыта');
    assert.equal(dropdown!.isConnected, true);

    // Ответ realtime-запроса без диагностики: пусто → пусто, пересборки нет.
    panelMod.setFilterServerIssues([]);
    assert.equal(comboInputs(host)[0], input, 'поле ввода — тот же узел DOM');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус остался в поле');
    assert.equal(bodyDropdown(), dropdown, 'выпадашка не пересоздана');
    assert.equal(dropdown!.isConnected, true, 'выпадашка осталась в документе');

    // Диагностика появилась: правится только запись, поле и выпадашка живы.
    panelMod.setFilterServerIssues([entityIssue]);
    const row = host.findAll((node) => node.classList.contains('ft-row'))[0]!;
    assert.equal(comboInputs(host)[0], input, 'поле не заменено при появлении диагностики');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус не отобран');
    assert.equal(bodyDropdown(), dropdown, 'выпадашка пережила появление диагностики');
    assert.equal(row.dataset['severity'], 'error', 'строка подсвечена');
    const line = ownIssue(row);
    assert.ok(line !== null, 'у строки появилась запись диагностики');

    // Тот же набор другим массивом — DOM записи не пересобирается.
    panelMod.setFilterServerIssues([{ ...entityIssue }]);
    assert.equal(ownIssue(row), line, 'неизменная запись не пересобрана');
    assert.equal(comboInputs(host)[0], input, 'поле — тот же узел');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус в поле');
    assert.equal(bodyDropdown(), dropdown, 'выпадашка та же');

    // Запись изменилась — подпись обновляется, ввод не рвётся.
    panelMod.setFilterServerIssues([{ ...entityIssue, message: 'Другая причина отказа.' }]);
    assert.equal(comboInputs(host)[0], input, 'поле не заменено при смене текста записи');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус не отобран');
    assert.equal(bodyDropdown(), dropdown, 'выпадашка жива');
    assert.match(ownIssue(row)!.flatText(), /Другая причина отказа/);

    // Диагностика снята — серверная запись уходит, ввод продолжается. У пустого
    // значения остаётся конструкторская запись «условие без значения»: она
    // принадлежит строке и пересборкой не является.
    panelMod.setFilterServerIssues([]);
    assert.equal(ownIssue(row)!.dataset['path'], 'filter.children[0]', 'серверная запись снята, вернулась конструкторская');
    assert.equal(row.dataset['severity'], 'error', 'конструкторская запись по-прежнему красит строку');
    assert.equal(comboInputs(host)[0], input, 'поле — тот же узел DOM');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус не отобран');
    assert.equal(bodyDropdown(), dropdown, 'выпадашка осталась открытой');
  });

  it('8. «Дневник»: та же/пустая диагностика не пересобирает редактор', async () => {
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
    // «На кого» — операнд-мысль профиля «Дневника»: значение — то же комбо.
    const state = builderMod.defaultFilterCriteriaState() as any;
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [builderMod.defaultFilterTreeLeaf({ kind: 'targets' } as any)],
    };
    chroniclePanelMod.setFilterState(state);
    await flush();
    await releaseRegistry();

    const input = comboInputs(host)[0];
    assert.ok(input !== undefined, 'поле значения построено');
    input!.focus();

    chroniclePanelMod.setFilterServerIssues([]);
    assert.equal(comboInputs(host)[0], input, 'пусто → пусто: поле — тот же узел');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус в поле');

    chroniclePanelMod.setFilterServerIssues([entityIssue]);
    const row = host.findAll((node) => node.classList.contains('ft-row'))[0]!;
    assert.equal(comboInputs(host)[0], input, 'поле не пересобрано при появлении диагностики');
    assert.equal(activeElement(), input as unknown as HTMLElement, 'фокус не отобран');
    assert.equal(row.dataset['severity'], 'error');
    const line = ownIssue(row);
    assert.ok(line !== null, 'запись диагностики появилась');

    chroniclePanelMod.setFilterServerIssues([{ ...entityIssue }]);
    assert.equal(ownIssue(row), line, 'неизменный набор не пересобирает запись');
    assert.equal(comboInputs(host)[0], input, 'поле — тот же узел');
  });
});
