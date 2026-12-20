/**
 * Вкладка «Упоминания» — пропорциональная раскладка групп (ошибка e47ed4f3,
 * ревизия 0.17.3 спецификации df62421a).
 *
 * DOM-тесты на общем шиме (`./dom-shim.js`): настоящий `buildLinksTab` с тремя
 * группами (`links.backlinks`, `links.text-mentions`, `links.publications`) и
 * двумя полосами `groupWeightSplitter`.
 *
 * Проверяется поведение на уровне элементов:
 *  • разделитель существует только между двумя соседними развёрнутыми
 *    группами, иначе скрыт (`hidden`) и бездействует для мыши, клавиатуры и
 *    программного пути;
 *  • развёрнутые группы делят высоту вкладки пропорционально весам (по
 *    умолчанию — поровну), одна — всё место, все свёрнуты — тел нет;
 *  • минимум 50 px и сжатие/перераспределение;
 *  • сворачивание/разворачивание любой группы восстанавливает доли;
 *  • перетаскивание 1:1 в обе стороны во время движения, сумма пары постоянна,
 *    без скачка при отпускании, при свёрнутой крайней группе вес свёрнутой не
 *    меняется, а группа без веса получает среднее настроенных;
 *  • клавиатурный контракт полосы (стрелки/Enter/Esc) сохранён;
 *  • веса пишутся в L4 `ui_state.editor_list_heights` под ключами групп;
 *    прежний ключ `links.mentions` не читается;
 *  • изменение размера окна сохраняет пропорции, повторная сборка — веса;
 *  • `lifecycle.onDispose` снимает наблюдатель размера.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { ShimElement, type ShimRect } from './dom-shim.js';

class ShimCustomEvent {
  readonly type: string;
  readonly detail: unknown;
  readonly bubbles: boolean;
  constructor(type: string, init: { detail?: unknown; bubbles?: boolean } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = init.bubbles === true;
  }
}

interface FakeObserver {
  callback: (entries: unknown[]) => void;
  observed: ShimElement[];
  disconnected: boolean;
}

const observers: FakeObserver[] = [];

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).ResizeObserver = class {
    private readonly entry: FakeObserver;
    constructor(callback: (entries: unknown[]) => void) {
      this.entry = { callback, observed: [], disconnected: false };
      observers.push(this.entry);
    }
    observe(element: ShimElement): void {
      this.entry.observed.push(element);
    }
    unobserve(): void {
      /* не требуется */
    }
    disconnect(): void {
      this.entry.disconnected = true;
    }
  };
  (globalThis as any).requestAnimationFrame = (callback: () => void): number => {
    callback();
    return 0;
  };
  const computed = () => ({
    paddingLeft: '0px',
    paddingRight: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
  });
  (globalThis as any).getComputedStyle = computed;
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body,
    head: new ShimElement('head'),
    activeElement: null,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<string, unknown>;
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.getComputedStyle = computed;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  win.innerWidth = 1200;
  win.innerHeight = 800;
}

function rect(width: number, height: number): ShimRect {
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

const GROUPS = ['links.backlinks', 'links.text-mentions', 'links.publications'] as const;
const CONTAINER_PX = 500;
const HEADER_PX = 30;
const SPLITTER_PX = 10;

interface UiWrite {
  networkId: string;
  key: string;
  value: string;
}

interface Harness {
  root: ShimElement;
  groups: ShimElement[];
  headers: ShimElement[];
  splitters: ShimElement[];
  disposers: Array<() => void>;
  writes: UiWrite[];
  dispose(): void;
  setExpanded(index: number, expanded: boolean): void;
  body(index: number): ShimElement | null;
  height(index: number): number | null;
  triggerResize(): void;
}

const state = {
  writes: [] as UiWrite[],
};

async function fresh(options: { weights?: Record<string, number> } = {}): Promise<Harness> {
  shimDom();
  observers.length = 0;
  state.writes = [];
  (globalThis as any).window.etn = {
    thoughts: {
      mentions: async () => [],
      backlinks: async () => [],
      resolve: async (_networkId: string, ids: string[]) =>
        ids.map((id) => ({
          id,
          title: `Мысль ${id}`,
          icon: null,
          icon_kind: 'emoji',
          active: true,
        })),
      get: async () => null,
    },
    publications: {
      usage: async () => ({ items: [], total: 0, has_more: false }),
    },
    comments: { list: async () => [], create: async () => undefined },
    links: { get: async () => null },
    ui: {
      getState: async () => null,
      setState: async (networkId: string, key: string, value: string) => {
        state.writes.push({ networkId, key, value });
        return undefined;
      },
    },
    realtime: {
      onStatusChange: () => undefined,
      onStale: () => undefined,
      onNetworkLost: () => undefined,
      onLayerControl: () => undefined,
      onLanguage: () => undefined,
      onEvent: () => undefined,
      notifyOnline: () => undefined,
    },
  };
  const { store } = await import('../src/renderer/state.js');
  store.update({ networkId: 'n1' } as any);
  (store.state as any).showInactive = false;
  (store.state as any).showTrash = false;
  (store.state as any).collapsedGroups = {};
  const live = await import('../src/renderer/lib/live/index.js');
  live.resetQueryRegistry();
  live.resetEventRouter();
  const keymap = await import('../src/renderer/lib/keymap.js');
  keymap.keymapInternals.reset();
  const heights = await import('../src/renderer/editor/list-heights.js');
  heights.initListClamps(options.weights ?? {});
  const { buildLinksTab } = await import('../src/renderer/editor/links-tab.js');
  const disposers: Array<() => void> = [];
  const lifecycle = {
    onDispose: (callback: () => void) => disposers.push(callback),
    onShow: () => undefined,
  };
  const root = buildLinksTab(
    { ownerType: 'thought', ownerId: 't1', thought: null, link: null } as any,
    lifecycle as any,
  ) as unknown as ShimElement;
  (globalThis as any).document.body.append(root);
  root.rect = rect(400, CONTAINER_PX);
  const groups = root.querySelectorAll(':scope > .group');
  assert.equal(groups.length, 3, 'три группы вкладки');
  for (const group of groups) {
    const header = group.querySelector(':scope > .group-header');
    assert.ok(header !== null, 'у группы есть заголовок');
    header!.rect = rect(380, HEADER_PX);
  }
  const splitters = root.querySelectorAll('.row-splitter');
  assert.equal(splitters.length, 2, 'две полосы-разделителя');
  for (const splitter of splitters) {
    splitter.rect = rect(380, SPLITTER_PX);
    (splitter as any).setPointerCapture = (): void => undefined;
    (splitter as any).releasePointerCapture = (): void => undefined;
  }
  const headers = groups.map((group) => group.querySelector(':scope > .group-header') as ShimElement);
  const harness: Harness = {
    root,
    groups,
    headers,
    splitters,
    disposers,
    get writes() {
      return state.writes;
    },
    dispose(): void {
      for (const callback of disposers) callback();
    },
    setExpanded(index: number, expanded: boolean): void {
      const { setGroupExpanded } = groupModule!;
      assert.equal(
        setGroupExpanded(groups[index] as unknown as HTMLElement, expanded),
        true,
        `группа ${GROUPS[index]} переключена`,
      );
    },
    body(index: number): ShimElement | null {
      return groups[index]!.querySelector(':scope > .group-body') as ShimElement | null;
    },
    height(index: number): number | null {
      const body = harness.body(index);
      if (body === null) return null;
      const raw = body.style.height;
      if (raw === undefined || raw === null || raw === '') return null;
      const value = Number.parseFloat(String(raw));
      return Number.isFinite(value) ? value : null;
    },
    triggerResize(): void {
      for (const observer of observers) {
        if (!observer.disconnected) observer.callback([]);
      }
    },
  };
  return harness;
}

let groupModule: typeof import('../src/renderer/editor/group.js') | null = null;

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function approx(actual: number | null, expected: number, message?: string): void {
  assert.notEqual(actual, null, `${message ?? 'высота'} не задана`);
  assert.ok(
    Math.abs((actual as number) - expected) < 1e-6,
    `${message ?? 'высота'} ${actual} ≠ ${expected}`,
  );
}

function approxRatio(actual: number | null, expected: number, message?: string): void {
  assert.notEqual(actual, null, `${message ?? 'высота'} не задана`);
  assert.ok(
    Math.abs((actual as number) - expected) < 0.05,
    `${message ?? 'высота'} ${actual} ≠ ${expected}`,
  );
}

function pointer(target: ShimElement, type: string, y: number, extra: Record<string, unknown> = {}): void {
  target.emit(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: 200,
    clientY: y,
    preventDefault: () => undefined,
    ...extra,
  });
}

/**
 * В шиме нет движка раскладки: `getBoundingClientRect` тела не следует за
 * инлайновым `style.height`. Перед стартом драга/клавиатурной сессии
 * синхронизируем прямоугольники тел с фактически применёнными высотами.
 */
function syncBodyRects(h: Harness): void {
  for (let index = 0; index < 3; index += 1) {
    const body = h.body(index);
    if (body === null) continue;
    const height = h.height(index);
    if (height !== null) body.rect = rect(380, height);
  }
}

async function press(target: ShimElement, key: string): Promise<boolean> {
  target.focus();
  const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
  return dispatchKeyEvent({
    key,
    code: key,
    target,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent);
}

beforeEach(async () => {
  groupModule = await import('../src/renderer/editor/group.js');
});

afterEach(async () => {
  await wait(360);
});

describe('links-tab: разделители и доли групп', () => {
  it('все свёрнуты по умолчанию — тел нет, полосы скрыты', async () => {
    const h = await fresh();
    assert.deepEqual(
      h.splitters.map((splitter) => splitter.hidden),
      [true, true],
      'разделители скрыты, пока нечего делить',
    );
    assert.deepEqual(
      h.groups.map((_, index) => h.body(index) !== null),
      [false, false, false],
      'тел нет',
    );
    h.dispose();
  });

  it('при нулевой высоте контейнера инлайн-высоты не ставятся (первый кадр)', async () => {
    const h = await fresh();
    h.root.rect = rect(400, 0);
    h.setExpanded(0, true);
    const body = h.body(0);
    assert.ok(body !== null, 'тело построено');
    assert.equal(body!.style.height ?? '', '', 'высота не задана до замера контейнера');
    h.dispose();
  });

  it('все три развёрнуты — равные доли всей доступной высоты и обе полосы видны', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    assert.deepEqual(
      h.splitters.map((splitter) => splitter.hidden),
      [false, false],
      'обе полосы видны',
    );
    // 500 − 3×30 заголовков − 2×10 полос = 390 → по 130.
    for (let index = 0; index < 3; index += 1) approx(h.height(index), 130, `тело ${index}`);
    const total =
      h.height(0)! + h.height(1)! + h.height(2)! + 3 * HEADER_PX + 2 * SPLITTER_PX;
    approx(total, CONTAINER_PX, 'сумма высот и заголовков равна высоте вкладки');
    const body = h.body(0)!;
    assert.equal(body.style.flexGrow, '0');
    assert.equal(body.style.flexShrink, '0');
    assert.equal(body.style.flexBasis, 'auto');
    assert.equal(body.style.maxHeight, 'none');
    assert.equal(h.groups[0]!.style.flexGrow, '0');
    h.dispose();
  });

  it('настроенные веса задают пропорции; сворачивание средней группы возвращает доли', async () => {
    const h = await fresh({
      weights: { 'links.backlinks': 100, 'links.text-mentions': 200, 'links.publications': 300 },
    });
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    // 390 × 100/600 = 65, 130, 195.
    approx(h.height(0), 65);
    approx(h.height(1), 130);
    approx(h.height(2), 195);

    h.setExpanded(1, false);
    assert.deepEqual(
      h.splitters.map((splitter) => splitter.hidden),
      [true, true],
      'при свёрнутой средней полос нет вовсе',
    );
    assert.equal(h.height(1), null, 'у свёрнутой средней тела нет');
    // 500 − 3×30 заголовков − 0 полос = 410; веса 100:300 → 102.5 и 307.5.
    approx(h.height(0), 102.5);
    approx(h.height(2), 307.5);
    approx(h.height(0)! + h.height(2)!, 410);
    const splitterHeights = h.splitters.map((splitter) =>
      splitter.hidden ? 0 : splitter.rect.height,
    );
    approx(
      h.height(0)! + h.height(2)! + 3 * HEADER_PX + splitterHeights[0]! + splitterHeights[1]!,
      CONTAINER_PX,
    );

    h.setExpanded(1, true);
    assert.deepEqual(
      h.splitters.map((splitter) => splitter.hidden),
      [false, false],
      'разворот средней возвращает обе полосы',
    );
    approx(h.height(0), 65, 'доля первой группы восстановлена');
    approx(h.height(1), 130, 'доля второй группы восстановлена');
    approx(h.height(2), 195, 'доля третьей группы восстановлена');
    h.dispose();
  });

  it('свёрнутая крайняя: полоса двух оставшихся видна, единственная — всё место, все — ничего', async () => {
    const h = await fresh();
    h.setExpanded(0, true);
    h.setExpanded(1, true);
    h.setExpanded(2, true);

    h.setExpanded(0, false);
    assert.deepEqual(h.splitters.map((splitter) => splitter.hidden), [true, false]);
    assert.equal(h.height(0), null);
    // 500 − 3×30 заголовков − 10 одной полосы = 400 → по 200.
    approx(h.height(1), 200);
    approx(h.height(2), 200);

    h.setExpanded(2, false);
    assert.deepEqual(h.splitters.map((splitter) => splitter.hidden), [true, true]);
    // Одна развёрнутая группа занимает всё место: 500 − 3×30 = 410.
    approx(h.height(1), 410);

    h.setExpanded(1, false);
    assert.deepEqual(
      h.groups.map((_, index) => h.body(index) !== null),
      [false, false, false],
    );
    assert.deepEqual(h.splitters.map((splitter) => splitter.hidden), [true, true]);
    h.dispose();
  });

  it('прежний ключ links.mentions не читается: весов нет — доли равные', async () => {
    const h = await fresh({ weights: { 'links.mentions': 600 } });
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    approx(h.height(0), 130);
    approx(h.height(1), 130);
    approx(h.height(2), 130);
    h.dispose();
  });
});

describe('links-tab: перетаскивание полос', () => {
  it('следует за курсором 1:1 в обе стороны во время движения, без скачка при отпускании', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    syncBodyRects(h);
    const splitter = h.splitters[0]!;

    pointer(splitter, 'pointerdown', 100);
    assert.equal(splitter.classList.contains('dragging'), true, 'драг начался');
    pointer(splitter, 'pointermove', 120);
    approx(h.height(0), 150, 'верхняя группа сразу выросла на 20');
    approx(h.height(1), 110, 'нижняя группа сразу уменьшилась на 20');
    approx(h.height(2), 130, 'третья группа неподвижна');
    approx(h.height(0)! + h.height(1)!, 260, 'сумма пары постоянна');

    pointer(splitter, 'pointermove', 140);
    approx(h.height(0), 170);
    approx(h.height(1), 90);
    approx(h.height(0)! + h.height(1)!, 260);

    // Назад (в противоположную сторону) — тоже 1:1.
    pointer(splitter, 'pointermove', 105);
    approx(h.height(0), 135);
    approx(h.height(1), 125);
    approx(h.height(2), 130);

    const beforeRelease = [h.height(0), h.height(1), h.height(2)];
    pointer(splitter, 'pointerup', 105);
    assert.equal(splitter.classList.contains('dragging'), false, 'драг завершён');
    assert.deepEqual(
      [h.height(0), h.height(1), h.height(2)],
      beforeRelease,
      'при отпускании скачка нет',
    );
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    assert.equal(getListClamp('links.backlinks'), 135);
    assert.equal(getListClamp('links.text-mentions'), 125);
    assert.equal(getListClamp('links.publications'), 130);
    h.dispose();
  });

  it('вторая полоса меняет только вторую и третью группы', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    syncBodyRects(h);
    const splitter = h.splitters[1]!;
    pointer(splitter, 'pointerdown', 300);
    pointer(splitter, 'pointermove', 270);
    approx(h.height(0), 130, 'первая группа не затронута');
    approx(h.height(1), 100, 'вторая уменьшилась на 30');
    approx(h.height(2), 160, 'третья выросла на 30');
    pointer(splitter, 'pointerup', 270);
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    assert.equal(getListClamp('links.backlinks'), 130);
    assert.equal(getListClamp('links.text-mentions'), 100);
    assert.equal(getListClamp('links.publications'), 160);
    h.dispose();
  });

  it('при свёрнутой крайней полоса двух оставшихся действует и не меняет вес свёрнутой', async () => {
    const h = await fresh({
      weights: { 'links.backlinks': 100, 'links.text-mentions': 200, 'links.publications': 300 },
    });
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    h.setExpanded(0, false);
    // 400 доступно, веса развёрнутых 200:300 → 160 и 240.
    approx(h.height(1), 160);
    approx(h.height(2), 240);
    syncBodyRects(h);

    const splitter = h.splitters[1]!;
    assert.equal(splitter.hidden, false, 'полоса между развёрнутыми видима');
    pointer(splitter, 'pointerdown', 300);
    pointer(splitter, 'pointermove', 340);
    approx(h.height(1), 200, 'вторая группа выросла на 40');
    approx(h.height(2), 200, 'третья уменьшилась на 40');
    pointer(splitter, 'pointerup', 340);

    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    assert.equal(getListClamp('links.backlinks'), 100, 'вес свёрнутой группы не тронут');
    assert.equal(getListClamp('links.text-mentions'), 200);
    assert.equal(getListClamp('links.publications'), 200);

    h.setExpanded(0, true);
    // Веса 100:200:200, сумма 500, доступно 390 → 78, 156, 156.
    approx(h.height(0), 78);
    approx(h.height(1), 156);
    approx(h.height(2), 156);
    h.dispose();
  });

  it('группа без веса при старте драга получает среднее настроенных и сохраняет долю', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    h.setExpanded(0, false);
    // Доступно 400, равные веса → по 200.
    approx(h.height(1), 200);
    approx(h.height(2), 200);
    syncBodyRects(h);
    const splitter = h.splitters[1]!;
    pointer(splitter, 'pointerdown', 300);
    pointer(splitter, 'pointermove', 330);
    pointer(splitter, 'pointerup', 330);
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    assert.equal(getListClamp('links.backlinks'), 200, 'свёрнутой назначено среднее 200');
    assert.equal(getListClamp('links.text-mentions'), 230);
    assert.equal(getListClamp('links.publications'), 170);

    h.setExpanded(0, true);
    // Веса 200:230:170, сумма 600, доступно 390.
    approxRatio(h.height(0), 390 * (200 / 600));
    approxRatio(h.height(1), 390 * (230 / 600));
    approxRatio(h.height(2), 390 * (170 / 600));
    h.dispose();
  });

  it('скрытый разделитель бездействует для мыши и программного пути', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    h.setExpanded(1, false);
    const hidden = h.splitters[0]!;
    assert.equal(hidden.hidden, true);
    pointer(hidden, 'pointerdown', 100);
    assert.equal(hidden.classList.contains('dragging'), false, 'драг не начинается');
    pointer(hidden, 'pointermove', 150);
    pointer(hidden, 'pointerup', 150);
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    assert.equal(getListClamp('links.backlinks'), null, 'веса не записаны');
    assert.equal(h.height(1), null);
    h.dispose();
  });

  it('клавиатурный контракт полосы сохранён: стрелки двигают 1:1, Enter коммитит, Esc отменяет', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    const splitter = h.splitters[0]!;
    syncBodyRects(h);
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');

    assert.equal(await press(splitter, 'ArrowDown'), true, 'ArrowDown обработан');
    approx(h.height(0), 138, 'верхняя выросла на шаг 8');
    approx(h.height(1), 122);
    approx(h.height(2), 130);

    assert.equal(await press(splitter, 'ArrowUp'), true);
    approx(h.height(0), 130);
    approx(h.height(1), 130);

    await press(splitter, 'ArrowDown');
    await press(splitter, 'ArrowDown');
    approx(h.height(0), 146);
    approx(h.height(1), 114);
    assert.equal(await press(splitter, 'Enter'), true, 'Enter завершил сессию');
    assert.equal(getListClamp('links.backlinks'), 146);
    assert.equal(getListClamp('links.text-mentions'), 114);
    assert.equal(getListClamp('links.publications'), 130);

    // Отмена: Esc возвращает стартовую метрику сессии и не сохраняет.
    syncBodyRects(h);
    await press(splitter, 'ArrowDown');
    assert.equal(await press(splitter, 'Escape'), true, 'Escape отменил сессию');
    approx(h.height(0), 146, 'высота вернулась к закоммиченной');
    approx(h.height(1), 114);
    assert.equal(getListClamp('links.backlinks'), 146);

    // Скрытая полоса не начинает клавиатурную сессию.
    h.setExpanded(1, false);
    const hidden = h.splitters[0]!;
    assert.equal(hidden.hidden, true);
    const beforeHidden = h.height(0);
    await press(hidden, 'ArrowDown');
    approx(h.height(0), beforeHidden!, 'скрытая полоса высоту не меняет');
    assert.equal(getListClamp('links.backlinks'), 146, 'скрытая полоса вес не меняет');
    h.dispose();
  });

  it('Esc возвращает и сохранённые веса свёрнутой группы: разворот после отмены видит их', async () => {
    const h = await fresh({
      weights: {
        'links.backlinks': 200,
        'links.text-mentions': 100,
        'links.publications': 500,
      },
    });
    h.setExpanded(0, true);
    h.setExpanded(1, true);
    // Развёрнуты 0 и 1: 500 − 3×30 заголовков − 1×10 полос = 400;
    // веса 200:100 → 266.67 / 133.33.
    syncBodyRects(h);
    const splitter = h.splitters[0]!;
    await press(splitter, 'ArrowDown');
    assert.equal(await press(splitter, 'Escape'), true, 'Escape отменил сессию');
    // Отмена вернула сохранённые веса всех групп, а не масштабированные
    // фактические высоты пары: после разворота третьей доли — 200:100:500.
    h.setExpanded(2, true);
    const h0 = h.height(0)!;
    const h2 = h.height(2)!;
    approxRatio(h0 / h2, 200 / 500, 'отношение весов 0 и 2 после отмены');
    h.dispose();
  });

  it('клавиатурные границы пары: не ниже 50 px на группу', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    syncBodyRects(h);
    const splitter = h.splitters[0]!;
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    // Равные доли 130/130, пара 260 → границы 50…210.
    await press(splitter, 'End');
    approx(h.height(0), 210);
    approx(h.height(1), 50);
    approx(h.height(2), 130);
    await press(splitter, 'Home');
    approx(h.height(0), 50);
    approx(h.height(1), 210);
    await press(splitter, 'Enter');
    assert.equal(getListClamp('links.backlinks'), 50);
    assert.equal(getListClamp('links.text-mentions'), 210);
    h.dispose();
  });
});

describe('links-tab: хранение, размер окна, повторная сборка', () => {
  it('веса пишутся в L4 editor_list_heights под ключами групп, прежнего ключа нет', async () => {
    const h = await fresh();
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    syncBodyRects(h);
    const splitter = h.splitters[0]!;
    pointer(splitter, 'pointerdown', 100);
    pointer(splitter, 'pointermove', 140);
    pointer(splitter, 'pointerup', 140);
    await wait(360);
    const writes = state.writes.filter((write) => write.key === 'editor_list_heights');
    assert.equal(writes.length, 1, 'одна запись editor_list_heights');
    const saved = JSON.parse(writes[0]!.value) as Record<string, number>;
    assert.deepEqual(
      Object.keys(saved).sort(),
      ['links.backlinks', 'links.publications', 'links.text-mentions'],
      'ровно ключи групп',
    );
    assert.equal(saved['links.mentions'], undefined, 'прежний ключ не пишется');
    assert.equal(saved['links.backlinks'], 170);
    assert.equal(saved['links.text-mentions'], 90);
    assert.equal(saved['links.publications'], 130);
    h.dispose();
  });

  it('изменение размера окна сохраняет пропорции весов', async () => {
    const h = await fresh({
      weights: { 'links.backlinks': 100, 'links.text-mentions': 200, 'links.publications': 300 },
    });
    for (let index = 0; index < 3; index += 1) h.setExpanded(index, true);
    approx(h.height(0), 65);
    approx(h.height(1), 130);
    approx(h.height(2), 195);

    h.root.rect = rect(400, 800);
    h.triggerResize();
    // 800 − 90 − 20 = 690 → 115, 230, 345.
    approx(h.height(0), 115);
    approx(h.height(1), 230);
    approx(h.height(2), 345);
    h.dispose();
  });

  it('повторная сборка вкладки (смена мысли) применяет сохранённые веса', async () => {
    const first = await fresh();
    for (let index = 0; index < 3; index += 1) first.setExpanded(index, true);
    syncBodyRects(first);
    const splitter = first.splitters[0]!;
    pointer(splitter, 'pointerdown', 100);
    pointer(splitter, 'pointermove', 165);
    pointer(splitter, 'pointerup', 165);
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    const saved: Record<string, number> = {};
    for (const key of GROUPS) {
      const value = getListClamp(key);
      assert.ok(value !== null, `вес ${key} сохранён в памяти`);
      saved[key] = value;
    }
    first.dispose();

    // Новая сборка на тех же сохранённых весах (как после смены мысли).
    const second = await fresh({ weights: saved });
    for (let index = 0; index < 3; index += 1) second.setExpanded(index, true);
    approx(second.height(0), 195, 'первая группа — сохранённый вес 130 + 65 = 195');
    approx(second.height(1), 65);
    approx(second.height(2), 130);
    second.dispose();
  });

  it('lifecycle.onDispose снимает наблюдатель ResizeObserver', async () => {
    const h = await fresh();
    assert.ok(observers.length > 0, 'наблюдатель создан');
    assert.ok(
      observers.some((observer) => observer.observed.includes(h.root)),
      'корень вкладки наблюдаем',
    );
    h.dispose();
    assert.ok(
      observers.every((observer) => observer.disconnected),
      'все наблюдатели вкладки отключены',
    );
  });

  it('saveGroupWeights отбрасывает невалидные веса, округляет до сотых и сливает ключи', async () => {
    const h = await fresh();
    const heights = await import('../src/renderer/editor/list-heights.js');
    heights.saveGroupWeights({
      'links.backlinks': 0,
      'links.text-mentions': -5,
      'links.publications': Number.NaN,
    });
    assert.equal(heights.getListClamp('links.backlinks'), null, 'ноль отброшен');
    assert.equal(heights.getListClamp('links.text-mentions'), null, 'отрицательное отброшено');
    assert.equal(heights.getListClamp('links.publications'), null, 'NaN отброшен');

    heights.saveGroupWeights({ 'links.backlinks': 100.126 });
    heights.saveGroupWeights({ 'links.text-mentions': 200.444 });
    assert.equal(heights.getListClamp('links.backlinks'), 100.13, 'округление до сотых');
    assert.equal(heights.getListClamp('links.text-mentions'), 200.44, 'округление до сотых');
    h.dispose();
    await wait(360);
    const writes = state.writes.filter((write) => write.key === 'editor_list_heights');
    assert.equal(writes.length, 1, 'быстрые вызовы объединены дебаунсом');
    const saved = JSON.parse(writes[0]!.value) as Record<string, number>;
    assert.equal(saved['links.backlinks'], 100.13);
    assert.equal(saved['links.text-mentions'], 200.44);
  });

  it('saveGroupWeights пишет в сеть, открытую в момент планирования', async () => {
    const h = await fresh();
    const heights = await import('../src/renderer/editor/list-heights.js');
    const { store } = await import('../src/renderer/state.js');
    heights.saveGroupWeights({ 'links.backlinks': 120 });
    store.update({ networkId: 'n2' } as any);
    h.dispose();
    await wait(360);
    const writes = state.writes.filter((write) => write.key === 'editor_list_heights');
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.networkId, 'n1', 'сеть захвачена при планировании записи');
    store.update({ networkId: 'n1' } as any);
  });
});
