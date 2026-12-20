/**
 * Вкладка «Свойства»: полоса-разделитель между «Свойствами типа» и
 * «Свойствами вне типа» (ошибка 763b1eb8, класс e47ed4f3).
 *
 * DOM-тесты на шиме: настоящий `buildPropertiesTab` с двумя сворачиваемыми
 * группами и `rowSplitter`. Полоса и фиксированные высоты действуют, только
 * когда ОБЕ группы развёрнуты:
 *  • обе развёрнуты — полоса видна (`hidden=false`), сохранённый кламп
 *    `properties.type` применён;
 *  • свёрнута любая группа — полоса скрыта (`hidden`), вне Tab-обхода,
 *    бездействует для мыши и клавиатуры, кламп с единственной развёрнутой
 *    группы снят (инлайн `height`/`flexGrow`/`flexBasis`/`maxHeight` пусты —
 *    группа растягивается на вкладку), сохранённая высота не теряется и
 *    возвращается вместе с полосой при развороте;
 *  • обе развёрнуты снова — перетаскивание работает как прежде (1:1 до
 *    курсора, коммит в L4 `editor_list_heights`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { Thought } from '@etn/shared';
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

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (callback: () => void): number => {
    callback();
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({
    paddingLeft: '0px',
    paddingRight: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
  });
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
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.getComputedStyle = (globalThis as any).getComputedStyle;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  win.innerWidth = 1200;
  win.innerHeight = 800;
}

function rect(width: number, height: number): ShimRect {
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

function makeThought(): Thought {
  return {
    id: 't1',
    title: 'T1',
    type_id: 'ta',
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  } as unknown as Thought;
}

function installEtn(): void {
  const api = {
    ui: { getState: async () => null, setState: async () => undefined },
    comments: { list: async () => [], create: async () => undefined },
    attachments: { list: async () => [] },
    thoughts: { get: async () => makeThought(), resolve: async () => [] },
    properties: { get: async () => [], set: async () => undefined, remove: async () => undefined },
    propertyRegistry: { list: async () => [] },
    types: { listTypeProperties: async () => [] },
    links: { get: async () => null },
    system: { openExternal: async () => ({ status: 'ok' }) },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

interface Harness {
  box: ShimElement;
  groups: ShimElement[];
  splitter: ShimElement;
  body(index: number): ShimElement | null;
  setExpanded(index: number, expanded: boolean): void;
  dispose(): void;
}

async function buildTab(weights: Record<string, number> = {}): Promise<Harness> {
  shimDom();
  installEtn();
  const { store } = await import('../src/renderer/state.js');
  store.update({ networkId: 'n1', collapsedGroups: {} } as any);
  const keymap = await import('../src/renderer/lib/keymap.js');
  keymap.keymapInternals.reset();
  const heights = await import('../src/renderer/editor/list-heights.js');
  heights.initListClamps(weights);
  const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
  const disposers: Array<() => void> = [];
  const box = propertiesInternals.buildPropertiesTab(
    { ownerType: 'thought', ownerId: 't1', thought: makeThought(), link: null } as any,
    {
      onDispose: (callback: () => void) => disposers.push(callback),
      onShow: () => undefined,
    } as any,
  ) as unknown as ShimElement;
  (globalThis as any).document.body.append(box);
  const children = box.children as unknown as ShimElement[];
  const groups = children.filter((node) => node.classList.contains('group'));
  assert.equal(groups.length, 2, 'две группы вкладки «Свойства»');
  const splitter = children.find((node) => node.classList.contains('row-splitter'));
  assert.ok(splitter !== undefined, 'между группами есть полоса-разделитель');
  (splitter as any).setPointerCapture = (): void => undefined;
  (splitter as any).releasePointerCapture = (): void => undefined;
  const body = (index: number): ShimElement | null =>
    groups[index]!.querySelector(':scope > .group-body') as unknown as ShimElement | null;
  return {
    box,
    groups,
    splitter: splitter!,
    body,
    setExpanded(index: number, expanded: boolean): void {
      const { setGroupExpanded } = groupModule!;
      assert.equal(
        setGroupExpanded(groups[index] as unknown as HTMLElement, expanded),
        true,
        `группа ${index} переключена`,
      );
    },
    dispose(): void {
      for (const callback of disposers) callback();
    },
  };
}

let groupModule: typeof import('../src/renderer/editor/group.js') | null = null;

function pointer(target: ShimElement, type: string, y: number): void {
  target.emit(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: 10,
    clientY: y,
    preventDefault: () => undefined,
  });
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

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(async () => {
  groupModule = await import('../src/renderer/editor/group.js');
});

describe('вкладка «Свойства»: полоса только между двумя развёрнутыми группами (763b1eb8)', () => {
  it('обе группы развёрнуты: полоса видна, кламп `properties.type` применён', async () => {
    const h = await buildTab({ 'properties.type': 220 });
    await flush();
    assert.equal(h.splitter.hidden, false, 'обе группы развёрнуты — полоса видна');
    assert.equal(h.splitter.getAttribute('role'), 'separator');
    assert.equal(h.splitter.getAttribute('tabindex'), '0');
    assert.equal(h.body(0)!.style.height, '220px', 'сохранённая высота применена');
    h.dispose();
  });

  it('сворачивание и разворачивание каждой группы скрывает и возвращает полосу', async () => {
    const h = await buildTab({ 'properties.type': 220 });
    await flush();
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');

    h.setExpanded(0, false);
    assert.equal(h.splitter.hidden, true, 'свёрнута «Свойства типа» — полоса скрыта');
    assert.equal(h.body(0), null, 'тело типовой группы снято');
    assert.equal(getListClamp('properties.type'), 220, 'сохранённая высота не потеряна');
    h.setExpanded(0, true);
    assert.equal(h.splitter.hidden, false, 'типовая развёрнута — полоса вернулась');
    assert.equal(h.body(0)!.style.height, '220px', 'высота применена снова');

    h.setExpanded(1, false);
    assert.equal(h.splitter.hidden, true, 'свёрнута «Свойства вне типа» — полоса скрыта');
    assert.equal(h.body(1), null, 'тело внетиповой группы снято');
    assert.equal(getListClamp('properties.type'), 220, 'высота по-прежнему сохранена');
    h.setExpanded(1, true);
    assert.equal(h.splitter.hidden, false, 'внетиповая развёрнута — полоса вернулась');
    assert.equal(h.body(0)!.style.height, '220px', 'высота применена снова');

    // Обе свёрнуты → полоса скрыта; разворот одной — всё ещё скрыта.
    h.setExpanded(0, false);
    h.setExpanded(1, false);
    assert.equal(h.splitter.hidden, true, 'обе свёрнуты — полосы нет');
    h.setExpanded(1, true);
    assert.equal(h.splitter.hidden, true, 'развёрнута одна — полосы нет');
    h.setExpanded(0, true);
    assert.equal(h.splitter.hidden, false, 'развёрнуты обе — полоса вернулась');
    h.dispose();
  });

  it('свёрнута одна группа: кламп снят, развёрнуты обе — сохранённые высоты возвращаются', async () => {
    const h = await buildTab({ 'properties.type': 220, 'properties.outside': 180 });
    await flush();
    assert.equal(h.body(0)!.style.height, '220px', 'типовая группа зафиксирована до сворачивания');
    assert.equal(h.body(1)!.style.height, '180px', 'внетиповая группа зафиксирована до сворачивания');
    assert.equal(h.body(0)!.style.flexGrow, '0', 'кламп обеих групп держит flex-grow: 0');
    assert.equal(h.body(1)!.style.flexGrow, '0');

    h.setExpanded(1, false);
    assert.equal(h.splitter.hidden, true, 'свёрнута внетиповая — полоса скрыта');
    const typeBody = h.body(0)!;
    assert.equal(typeBody.style.height, '', 'единственная развёрнутая группа растягивается: высота снята');
    assert.equal(typeBody.style.flexGrow, '', 'flex-grow снят — группа занимает вкладку');
    assert.equal(typeBody.style.flexBasis, '', 'flex-basis снят');
    assert.equal(typeBody.style.maxHeight, '', 'max-height снят');
    assert.equal(h.groups[0]!.style.flexGrow, '', 'родительская группа не зафиксирована');
    assert.equal(h.groups[0]!.style.flexBasis, '');
    h.setExpanded(1, true);
    assert.equal(h.body(0)!.style.height, '220px', 'высота типовой группы вернулась');
    assert.equal(h.body(1)!.style.height, '180px', 'высота внетиповой группы вернулась');
    assert.equal(h.body(0)!.style.flexGrow, '0', 'фиксация flex вернулась');
    assert.equal(h.body(1)!.style.flexGrow, '0');

    h.setExpanded(0, false);
    assert.equal(h.splitter.hidden, true, 'свёрнута типовая — полоса скрыта');
    const outsideBody = h.body(1)!;
    assert.equal(outsideBody.style.height, '', 'внетиповая растягивается: высота снята');
    assert.equal(outsideBody.style.flexGrow, '', 'flex-grow снят');
    assert.equal(outsideBody.style.flexBasis, '', 'flex-basis снят');
    assert.equal(outsideBody.style.maxHeight, '', 'max-height снят');
    assert.equal(h.groups[1]!.style.flexGrow, '', 'родительская группа не зафиксирована');
    assert.equal(h.groups[1]!.style.flexBasis, '');
    h.setExpanded(0, true);
    assert.equal(h.body(0)!.style.height, '220px', 'высота типовой вернулась после второй пары');
    assert.equal(h.body(1)!.style.height, '180px', 'высота внетиповой вернулась после второй пары');
    assert.equal(h.splitter.hidden, false, 'обе развёрнуты — полоса снова видна');
    h.dispose();
  });

  it('скрытая полоса бездействует для мыши и клавиатуры при свёрнутой любой группе', async () => {
    const h = await buildTab({ 'properties.type': 220 });
    await flush();
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    const body0 = h.body(0)!;
    body0.rect = rect(380, 220);

    for (const collapsed of [0, 1]) {
      h.setExpanded(collapsed, false);
      assert.equal(h.splitter.hidden, true, `группа ${collapsed} свёрнута — полоса скрыта`);
      const heightBefore = h.body(0)?.style.height ?? '';

      pointer(h.splitter, 'pointerdown', 100);
      assert.equal(
        h.splitter.classList.contains('dragging'),
        false,
        'драг не начинается: тело для дележа неполное',
      );
      pointer(h.splitter, 'pointermove', 150);
      pointer(h.splitter, 'pointerup', 150);

      assert.equal(await press(h.splitter, 'ArrowDown'), false, 'клавиатура полосу не задействует');
      assert.equal(getListClamp('properties.type'), 220, 'вес/высота не перезаписаны');
      assert.equal(
        h.body(0)?.style.height ?? '',
        heightBefore,
        'инлайн-высота не тронута бездействующей полосой',
      );
      h.setExpanded(collapsed, true);
    }
    h.dispose();
  });

  it('обе развёрнуты: перетаскивание полосы снова меняет высоту и пишет L4', async () => {
    const h = await buildTab({ 'properties.type': 220 });
    await flush();
    const { getListClamp } = await import('../src/renderer/editor/list-heights.js');
    const body0 = h.body(0)!;
    body0.rect = rect(380, 220);
    assert.equal(h.splitter.hidden, false);

    pointer(h.splitter, 'pointerdown', 200);
    assert.equal(h.splitter.classList.contains('dragging'), true, 'драг начат');
    pointer(h.splitter, 'pointermove', 235);
    pointer(h.splitter, 'pointerup', 235);

    assert.equal(getListClamp('properties.type'), 255, 'высота 220 + 35 = 255 сохранена');
    assert.equal(body0.style.height, '255px', 'высота применена сразу');
    assert.equal(h.splitter.hidden, false, 'полоса осталась видимой');
    await new Promise((resolve) => setTimeout(resolve, 340));
    h.dispose();
  });
});
