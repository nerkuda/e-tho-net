/**
 * FLIP-переход при перестановке порядка в зоне карты (ошибка 4b14b468).
 *
 * Живой путь перестановки — не только сам модуль перехода:
 *   `reorderZone` (drag-cloud.ts, за ним стоят Alt+↑/↓ из kbd-nav.ts,
 *   Ctrl+Shift-drag и пункты меню) пишет порядок на сервер, зовёт
 *   `requestZoneAnimation()` и `scheduleRefresh()`; слой данных перечитывает
 *   окрестность фокуса, и переход обязан сыграть на рендере с НОВЫМ порядком.
 *
 * Проверка идёт на РЕАЛЬНОМ `mountCanvas` и РЕАЛЬНОМ слое запросов
 * (`activateFocusQuery` → `invalidateQueries` → реестр), а не на вызовах
 * модуля перехода: дефект был именно в стыке — рендер без новых данных
 * расходовал одноразовый запрос анимации, и рендер с новым порядком шёл
 * мгновенно. Подменён только сетевой мост `etn` и `Element.animate`
 * (в Node нет движка анимаций).
 *
 * Красная фаза (до фикса): после смены порядка transform-анимаций облачков нет.
 *
 * Здесь же проверяется критерий ошибки 101f8831 — число входов `render()` на
 * ту же перестановку (`canvasInternals.renderEnterCount`): лишняя проекция
 * неизменённого ответа фокуса давала рендер СТАРОГО расклада между
 * оптимистичной записью порядка и подтверждёнными данными.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it, before, beforeEach } from 'node:test';

import type { FocusNeighbor, FocusResponse, Thought } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

const NETWORK = '00000000-0000-4000-8000-0000000000aa';
const TYPE_ID = '00000000-0000-4000-8000-000000000010';
const FOCUS = '00000000-0000-4000-8000-0000000001f0';
const CHILD_A = '00000000-0000-4000-8000-0000000001a1';
const CHILD_B = '00000000-0000-4000-8000-0000000001b1';
const CHILD_C = '00000000-0000-4000-8000-0000000001c1';
const CHILD_D = '00000000-0000-4000-8000-0000000001d1';

/** Значения токенов, которые «возвращает» getComputedStyle. */
const ANIM_TOKENS: Record<string, string> = {
  '--anim-focus-flight': '5000ms',
  '--anim-focus-settle': '5000ms',
  '--anim-focus-fade': '5000ms',
  '--anim-focus-ease': 'cubic-bezier(0.2, 0.7, 0.3, 1)',
  '--anim-network-reveal': '5000ms',
};

interface FakeAnimation {
  el: ShimElement;
  keyframes: any[];
  options: any;
  cancelled: boolean;
  cancel(): void;
}

let currentHost: ShimElement | null = null;
let created: FakeAnimation[] = [];
/** Порядок детей на «сервере» (детерминированная замена бэкенда). */
let childrenOrder: string[] = [];
/** `prefers-reduced-motion` текущего кейса. */
let reducedMotion = false;
let canvas: typeof import('../src/renderer/canvas/canvas.js');
let layerResync: typeof import('../src/renderer/lib/layer-resync.js');
let dragCloud: typeof import('../src/renderer/canvas/drag-cloud.js');
let stateModule: typeof import('../src/renderer/state.js');

function thought(id: string, title: string): Thought {
  return {
    id,
    title,
    type_id: TYPE_ID,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    synonyms: [],
    version: 1,
    created_at: '',
    updated_at: '',
  };
}

function neighbor(id: string, title: string, position: number): FocusNeighbor {
  return {
    id,
    title,
    type_id: TYPE_ID,
    icon: null,
    active: true,
    link_id: `link-${id}`,
    link_type_id: null,
    link_active: true,
    link_marked_for_deletion: false,
    has_incoming: false,
    has_outgoing: false,
    manual_position: position,
  };
}

/** Ответ фокуса в ТЕКУЩЕМ серверном порядке детей. */
function focusResponse(): FocusResponse {
  return {
    focused: thought(FOCUS, 'Фокус'),
    parents: [],
    children: childrenOrder.map((id, index) => neighbor(id, `Потомок ${id.slice(-2)}`, index)),
    siblings: [],
    edges: [],
    sorts: {
      parents: { sort: 'manual', order: 'asc' },
      children: { sort: 'manual', order: 'asc' },
      siblings: { sort: 'alpha', order: 'asc' },
    },
  };
}

function installFakeApi(): any {
  return {
    ui: { getState: async () => null, setState: async () => undefined },
    thoughts: {
      get: async (id: string) => ({ ...thought(id, 'фокус'), meta: { views: [] } }),
      resolve: async (_n: string, ids: string[]) => ids.map((id) => thought(id, `Мысль ${id}`)),
      neighborsPage: async () => ({ total: 0, items: [] }),
      focus: async () => focusResponse(),
      setFocusOrder: async (_n: string, _f: string, input: { dir: string; ordered_ids: string[] }) => {
        if (input.dir === 'children') childrenOrder = [...input.ordered_ids];
      },
      setFocusPreferences: async () => undefined,
    },
    thoughtTypeViews: {
      list: async () => ({ data: [], meta: { effective: [] } }),
      run: async () => ({
        data: [],
        meta: {
          total: 0,
          limit: 50,
          offset: 0,
          directions: {},
          view: { id: 'v', name: 'v', type_id: TYPE_ID },
          unresolved: [],
        },
      }),
    },
    comments: { list: async () => [] },
    attachments: { list: async () => [] },
    propertyRegistry: { list: async () => [] },
    structures: { edges: async () => [] },
  };
}

function installEtn(): void {
  const api = installFakeApi();
  (globalThis as any).etn = api;
  (globalThis as any).window.etn = api;
}

function installGlobals(): void {
  Object.defineProperty(ShimElement.prototype, 'clientWidth', {
    get: () => 1000,
    configurable: true,
  });
  Object.defineProperty(ShimElement.prototype, 'clientHeight', {
    get: () => 1000,
    configurable: true,
  });
  Object.defineProperty(ShimElement.prototype, 'offsetHeight', {
    get: () => 34,
    configurable: true,
  });
  (ShimElement.prototype as any).animate = function animate(
    this: ShimElement,
    keyframes: any[],
    options: any,
  ): FakeAnimation {
    const rec: FakeAnimation = {
      el: this,
      keyframes,
      options,
      cancelled: false,
      cancel(): void {
        rec.cancelled = true;
      },
    };
    created.push(rec);
    return rec;
  };
  /**
   * Раскладка шима: облачко стоит на своей видимой позиции в сетке зоны.
   * Настоящий DOM меряет по CSS Grid (порядок строк = порядок детей, спека
   * 08-ui-spec §2.1.1), шим позицию не считает — подставляем её по индексу
   * среди облачков-соседей, иначе FLIP не увидит движения при перестановке.
   */
  (ShimElement.prototype as any).getBoundingClientRect = function rect(this: ShimElement) {
    if (!this.classList.contains('cloud')) return this.rect;
    const parent = this.parent;
    const siblings =
      parent === null
        ? []
        : [...parent.children].filter(
            (node): node is ShimElement =>
              node instanceof ShimElement && node.classList.contains('cloud'),
          );
    const index = Math.max(0, siblings.indexOf(this));
    const isFocus = this.classList.contains('focus-cloud');
    const dir = isFocus ? 'focus' : (this.dataset['dir'] ?? 'children');
    const row = dir === 'focus' ? 0 : dir === 'parents' ? 1 : dir === 'children' ? 2 : 3;
    const left = isFocus ? 400 : 100 + index * 200;
    const top = 40 + row * 300;
    return { left, top, right: left + 180, bottom: top + 34, width: 180, height: 34 };
  };

  const documentElement = new ShimElement('html');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement,
    body: new ShimElement('body'),
    querySelector: (sel: string) => (sel === '.canvas-host' ? currentHost : null),
    querySelectorAll: () => [] as ShimElement[],
    elementFromPoint: () => null,
  };
  const raf = (cb: (t: number) => void): ReturnType<typeof setTimeout> =>
    setTimeout(() => cb(Date.now()), 0);
  const computedStyle = (elx: { style?: { getPropertyValue?: (n: string) => string } }) => ({
    getPropertyValue: (name: string): string =>
      name in ANIM_TOKENS ? ANIM_TOKENS[name]! : (elx?.style?.getPropertyValue?.(name) ?? ''),
  });
  (globalThis as any).requestAnimationFrame = raf;
  (globalThis as any).getComputedStyle = computedStyle;
  (globalThis as any).window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getComputedStyle: computedStyle,
    matchMedia: (query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    requestAnimationFrame: raf,
    setTimeout: (cb: (...a: unknown[]) => void, ms?: number) => setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

async function waitFor(what: string, cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline) assert.fail(`не дождались: ${what} (${timeoutMs}ms)`);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function makeHost(): ShimElement {
  const host = new ShimElement('section', 'canvas-host');
  currentHost = host;
  return host;
}

/** Идентификаторы облачков зоны «Потомки» в порядке DOM (= порядок расклада). */
function childIdsInDom(): string[] {
  const host = currentHost;
  if (host === null) return [];
  const zone = host.querySelectorAll('.zone-children')[0];
  if (zone === undefined) return [];
  const grid = zone.querySelectorAll('.zone-grid')[0];
  if (grid === undefined) return [];
  return grid.children
    .filter((node): node is ShimElement => node instanceof ShimElement)
    .filter((node) => node.classList.contains('cloud'))
    .map((node) => node.dataset['id'] ?? '');
}

/** Анимации переезда: transform-кадры на облачках (FLIP реальных элементов). */
function movedCloudAnimations(): FakeAnimation[] {
  return created.filter(
    (a) =>
      a.el.classList.contains('cloud') &&
      a.keyframes.some((frame) => frame.transform !== undefined),
  );
}

async function mountMap(): Promise<ShimElement> {
  const host = makeHost();
  canvas.mountCanvas(host as unknown as HTMLElement);
  layerResync.activateFocusQuery(NETWORK, FOCUS);
  await waitFor('расклад с тремя детьми собран', () => childIdsInDom().length === 3);
  return host;
}

before(async () => {
  installGlobals();
  installEtn();
  stateModule = await import('../src/renderer/state.js');
  layerResync = await import('../src/renderer/lib/layer-resync.js');
  canvas = await import('../src/renderer/canvas/canvas.js');
  dragCloud = await import('../src/renderer/canvas/drag-cloud.js');
});

beforeEach(() => {
  installEtn();
  reducedMotion = false;
  created = [];
  childrenOrder = [CHILD_A, CHILD_B, CHILD_C];
  layerResync.resetZoneOrderTrackingForTests();
  layerResync.deactivateFocusQuery();
  stateModule.store.update({
    networkId: NETWORK,
    focus: null,
    canvasZoom: 1,
    cloudWidth: 180,
    cloudGap: 16,
    layerOverrides: { thought_ids: [], link_ids: [] },
  });
});

describe('перестановка порядка в зоне: FLIP на живом пути (ошибка 4b14b468)', () => {
  it('Ctrl+Shift-перестановка: рендер с новым порядком играет переезд облачков', async () => {
    await mountMap();
    assert.deepEqual(childIdsInDom(), [CHILD_A, CHILD_B, CHILD_C], 'исходный порядок — серверный');
    created = [];

    // Живой путь целиком: запись порядка → запрос анимации → отложенное
    // перечитывание окрестности (scheduleRefresh, 200 мс) → рендер с новым
    // порядком. `reorderZone` — та же функция, что зовут Alt+↑/↓
    // (kbd-nav.ts), Ctrl+Shift-drag и пункты меню.
    await dragCloud.reorderZone(CHILD_C, 'children', 0);
    await waitFor(
      'зона перечитана и показала новый порядок',
      () => childIdsInDom().join(',') === [CHILD_C, CHILD_A, CHILD_B].join(','),
    );

    const moved = movedCloudAnimations();
    assert.ok(
      moved.length > 0,
      'рендер с новым порядком обязан играть FLIP-переход, а облачка «прыгнули» мгновенно',
    );
    // Переехать обязаны именно сдвинувшиеся облачка: C уехал с третьего слота
    // на первый, A и B — на слот вправо.
    const animatedIds = new Set(moved.map((a) => a.el.dataset['id']));
    assert.ok(animatedIds.has(CHILD_C), 'переставляемое облачко переезжает через переход');
    assert.ok(
      animatedIds.has(CHILD_A) || animatedIds.has(CHILD_B),
      'сдвинувшиеся соседи тоже переезжают, а не прыгают',
    );
    for (const animation of moved) {
      const frames = animation.keyframes.map((frame) => String(frame.transform));
      assert.ok(
        frames.some((frame) => /^translate\(-?[\d.]+px, -?[\d.]+px\)$/.test(frame)),
        `переезд — чистый перенос (кадры: ${frames.join(' → ')})`,
      );
    }
  });

  it('prefers-reduced-motion: перестановка мгновенная, без переезда', async () => {
    reducedMotion = true;
    await mountMap();
    created = [];

    await dragCloud.reorderZone(CHILD_C, 'children', 0);
    await waitFor(
      'зона перечитана и показала новый порядок',
      () => childIdsInDom().join(',') === [CHILD_C, CHILD_A, CHILD_B].join(','),
    );

    assert.equal(
      movedCloudAnimations().length,
      0,
      'при prefers-reduced-motion переход не играется — порядок меняется мгновенно',
    );
  });

  it('после перестановки постороннее изменение расклада не анимируется', async () => {
    // Медленный сервер (проба верификатора, «ПРОБА 4»): перечитывание фокуса
    // отвечает через 50 мс — ответ приходит на штатный путь «ответ → подписчик →
    // рендер». Подписчик (`syncZoneTotalsWithFreshFocus`) сверяет сектора и
    // поглощает ответ ДО рендера, поэтому сравнение идентичности объекта ответа
    // в рендере новых данных не видит и одноразовый запрос анимации не гасит:
    // он остаётся взведённым для следующего постороннего изменения расклада.
    (globalThis as any).etn.thoughts.focus = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return focusResponse();
    };
    await mountMap();
    // Кэш слоя и холст переживают предыдущие кейсы файла (монтирование не
    // сбрасывает запомненный расклад): возвращаем окрестность к исходному
    // серверному порядку, иначе перестановка C на первое место — no-op.
    layerResync.publishFocusResponse(focusResponse());
    await waitFor(
      'исходный порядок — серверный',
      () => childIdsInDom().join(',') === [CHILD_A, CHILD_B, CHILD_C].join(','),
    );
    created = [];

    await dragCloud.reorderZone(CHILD_C, 'children', 0);
    await waitFor(
      'зона перечитана и показала новый порядок',
      () => childIdsInDom().join(',') === [CHILD_C, CHILD_A, CHILD_B].join(','),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(
      movedCloudAnimations().length > 0,
      'перестановка обязана сыграть FLIP-переход и на медленном ответе сервера',
    );

    // Постороннее изменение расклада БЕЗ запроса анимации: в фокусе появляется
    // четвёртый ребёнок, первые три сдвигаются на слот вправо. Запрос анимации
    // уже исполнен перестановкой — второй переход играть нечем.
    created = [];
    childrenOrder = [CHILD_C, CHILD_A, CHILD_B, CHILD_D];
    layerResync.publishFocusResponse(focusResponse());
    await waitFor('четвёртый ребёнок в раскладке', () => childIdsInDom().length === 4);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      movedCloudAnimations().length,
      0,
      'постороннее изменение расклада не должно играть FLIP-переход',
    );
  });
});

describe('критерий 101f8831: рендеры одной перестановки', () => {
  it('перестановка без realtime-события: два входа render(), лишней проекции неизменённого ответа нет', async () => {
    // Слой запросов живёт между кейсами файла — начинаем с чистого кэша и
    // серверного порядка, иначе первый ответ подписки будет прежним снимком.
    const registry = await import('../src/renderer/lib/live/query-registry.js');
    registry.resetQueryRegistry();
    stateModule.store.update({
      focus: null,
      zoneOrder: { parents: [], children: [CHILD_A, CHILD_B, CHILD_C] },
    });
    await mountMap();
    await waitFor(
      'исходный порядок — серверный',
      () => childIdsInDom().join(',') === [CHILD_A, CHILD_B, CHILD_C].join(','),
    );

    const base = canvas.canvasInternals.renderEnterCount();
    await dragCloud.reorderZone(CHILD_C, 'children', 0);
    // Рендер №1 — оптимистичная локальная запись порядка (`drag-cloud.ts`
    // пишет `zoneOrder` до подтверждения сервером; `zoneOrder` входит в
    // `canvasRenderKey`). Это не проекция фокуса и не наша ветка.
    await waitFor(
      'локальная запись порядка дала рендер',
      () => canvas.canvasInternals.renderEnterCount() - base === 1,
    );
    await waitFor(
      'сервер подтвердил порядок',
      () => childIdsInDom().join(',') === [CHILD_C, CHILD_A, CHILD_B].join(','),
    );
    // Дать отработать хвосту debounce/сети: до фикса 101f8831 здесь было ещё
    // два входа — `stale`-проекция откатывала порядок (рендер СТАРОГО
    // расклада) и лишь затем приходили подтверждённые данные.
    await new Promise((resolve) => setTimeout(resolve, 400));

    const total = canvas.canvasInternals.renderEnterCount() - base;
    assert.equal(
      total,
      2,
      `входов render() на одну перестановку: ${total}; ожидалось 2 — оптимистичная запись порядка + подтверждённые данные (новый порядок), без рендера неизменённого ответа`,
    );
  });
});
