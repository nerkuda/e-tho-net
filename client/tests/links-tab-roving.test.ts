/**
 * Вкладка «Упоминания» — roving-каретка обоих списков (стандарт 6136196f,
 * задача 9ccc567b).
 *
 * Контракт: `.mentions-body` «Ссылок/Упоминаний» и «Публикаций» и их строки —
 * ОДНА остановка Tab; остановка — строка (без каретки первая), фокусируемые
 * узлы строки (облачко, действия) выведены из Tab-обхода фасадом; ↑/↓ ведёт
 * общее ядро, DOM-фокус и каретка согласованы.
 *
 * Панель монтируется напрямую (`buildLinksTab`, публичный вход построителя
 * вкладки) под общим DOM-шимом; группы раскрываются общим `setGroupExpanded`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

class ShimCustomEvent {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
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
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body: new ShimElement('body'),
    head: new ShimElement('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
}

const MENTION_HITS = [
  { kind: 'owner', owner_type: 'thought', owner_id: 'm1', title: 'Упоминание M1', snippet: 'текст 1', active: true },
  { kind: 'owner', owner_type: 'thought', owner_id: 'm2', title: 'Упоминание M2', snippet: 'текст 2', active: true },
];

const PUBLICATION_ITEMS = [
  { publication_id: 'p1', title: 'Публикация P1', role: 'direct', property: 'раздел' },
  { publication_id: 'p2', title: 'Публикация P2', role: 'direct', property: 'раздел' },
];

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

function active(): ShimElement | null {
  return ((globalThis as any).document.activeElement ?? null) as ShimElement | null;
}

async function press(target: ShimElement, key: string): Promise<boolean> {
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

/** Монтирует вкладку и раскрывает обе группы-списка. */
async function mountLinksTab(): Promise<ShimElement> {
  shimDom();
  (globalThis as any).window.etn = {
    thoughts: {
      mentions: async () => MENTION_HITS.map((hit) => ({ ...hit })),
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
      usage: async () => ({ items: PUBLICATION_ITEMS.map((item) => ({ ...item })), total: 2, has_more: false }),
    },
    comments: { list: async () => [], create: async () => undefined },
    links: { get: async () => null },
    ui: { getState: async () => null, setState: async () => undefined },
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
  const { resetQueryRegistry, resetEventRouter } = await import('../src/renderer/lib/live/index.js');
  resetQueryRegistry();
  resetEventRouter();

  const disposers: Array<() => void> = [];
  const lifecycle = {
    onDispose: (callback: () => void) => disposers.push(callback),
    onShow: () => undefined,
  };
  const { buildLinksTab } = await import('../src/renderer/editor/links-tab.js');
  const root = buildLinksTab(
    { ownerType: 'thought', ownerId: 't1', thought: null, link: null } as any,
    lifecycle as any,
  ) as unknown as ShimElement;
  (globalThis as any).document.body.append(root);

  // Обе группы-списка ленивые: тело строится на раскрытии.
  const { setGroupExpanded } = await import('../src/renderer/editor/group.js');
  const headers = root.findAll((node) => node.classList.contains('group-header'));
  assert.equal(headers.length, 3, 'три группы вкладки');
  for (const header of [headers[1]!, headers[2]!]) {
    assert.equal(
      setGroupExpanded(header.closest('.group') as unknown as HTMLElement, true),
      true,
      'группа раскрыта',
    );
  }
  await flush();
  return root;
}

/** Проверить roving-контракт одного списка: остановка — строка, фокус ведёт каретку. */
async function assertRovingBody(body: ShimElement, rowClass: string): Promise<void> {
  const rows = body.findAll((node) => node.classList.contains(rowClass));
  assert.equal(rows.length, 2, `две строки ${rowClass}`);
  assert.equal(body.tabIndex, -1, 'корень списка вне Tab-обхода');
  const stops = rows.filter((row) => row.tabIndex === 0);
  assert.equal(stops.length, 1, 'ровно одна строка — остановка Tab');
  assert.ok(stops[0] === rows[0], 'без каретки остановка — первая строка');
  for (const row of rows) {
    for (const control of row.findAll(
      (node) => node.tagName === 'button' || node.hasAttribute('tabindex'),
    )) {
      assert.equal(control.tabIndex, -1, 'фокусируемые узлы строки выведены из Tab-обхода');
    }
  }

  rows[0]!.focus();
  body.emit('focusin', { target: rows[0] });
  assert.equal(await press(rows[0]!, 'ArrowDown'), true, 'ArrowDown обработан списком');
  assert.ok(active() === rows[1], 'DOM-фокус перешёл на вторую строку');
  assert.equal(rows[1]!.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
  assert.equal(rows[0]!.tabIndex, -1, 'прежняя строка выведена из Tab-обхода');
  assert.equal(rows[1]!.classList.contains('is-current'), true, 'каретка и фокус согласованы');
}

describe('вкладка «Упоминания»: roving-каретка списков (6136196f, задача 9ccc567b)', () => {
  it('«Упоминания в текстах»: одна остановка Tab на строке, ↓/↑ двигают каретку', async () => {
    const root = await mountLinksTab();
    const body = root.findAll((node) => node.classList.contains('mentions-body'))[1];
    assert.ok(body !== undefined, 'тело группы «Упоминания в текстах» построено');
    await assertRovingBody(body!, 'mention-item');
  });

  it('«Публикации»: одна остановка Tab на строке, ↓ двигает каретку', async () => {
    const root = await mountLinksTab();
    const bodies = root.findAll((node) => node.classList.contains('mentions-body'));
    const body = bodies[bodies.length - 1];
    assert.ok(body !== undefined, 'тело группы «Публикации» построено');
    await assertRovingBody(body!, 'mention-item');
  });
});
