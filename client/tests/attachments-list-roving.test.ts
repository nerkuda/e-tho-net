/**
 * Вкладка «Вложения» — roving-каретка списка (стандарт 6136196f, задача
 * 9ccc567b).
 *
 * Контракт: `.attachments-list` и его строки — ОДНА остановка Tab; остановка —
 * строка вложения (без каретки первая), кнопки строки (переименовать, снять
 * владение) выведены из Tab-обхода фасадом; ↑/↓ ведёт общее ядро, Enter на
 * строке выбирает вложение, DOM-фокус и каретка согласованы.
 *
 * Панель монтируется напрямую (`buildAttachmentsPane`, приём
 * `renderer-attachments-owners.test.ts`) под общим DOM-шимом.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Attachment, Thought } from '@etn/shared';
import { ShimElement } from './dom-shim.js';
import { dispatchKeyEvent } from '../src/renderer/lib/keymap.js';

const documentListeners = new Map<string, Set<(event: any) => void>>();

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
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body,
    addEventListener: (type: string, handler: (event: any) => void) => {
      const set = documentListeners.get(type) ?? new Set();
      set.add(handler);
      documentListeners.set(type, set);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      documentListeners.get(type)?.delete(handler);
    },
    dispatchEvent: (event: any): boolean => {
      for (const handler of [...(documentListeners.get(event.type) ?? [])]) handler(event);
      return true;
    },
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
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

function makeThought(): Thought {
  return {
    id: 't1',
    title: 'T1',
    type_id: null,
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
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeAttachment(id: string, title: string): Attachment {
  return {
    id,
    owner_type: 'thought',
    owner_id: 't1',
    kind: 'url',
    url: `https://example.test/${id}`,
    file_path: null,
    file_size: null,
    mime_type: null,
    title,
    icon: null,
    description: null,
    position: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u1',
    owner_count: 1,
  } as Attachment;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

function active(): ShimElement | null {
  return ((globalThis as any).document.activeElement ?? null) as ShimElement | null;
}

function press(target: ShimElement, key: string): boolean {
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

async function mountPane(rows: Attachment[]): Promise<ShimElement> {
  shimDom();
  (globalThis as any).window.etn = {
    attachments: {
      list: async () => rows.map((row) => ({ ...row })),
      getContent: async () => ({ text: null, html: null, truncated: false }),
      removeOwner: async () => ({ removed: true, attachment_deleted: false }),
    },
    thoughts: { get: async () => null },
    comments: { list: async () => [], create: async () => undefined },
    properties: { get: async () => [] },
    admin: { listUsers: async () => [] },
    system: {
      openAttachmentFile: async () => ({ status: 'ok' }),
      openExternal: async () => ({ status: 'ok' }),
      pickFile: async () => ({ status: 'cancelled' }),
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
  const { resetQueryRegistry, resetEventRouter } = await import('../src/renderer/lib/live/index.js');
  resetQueryRegistry();
  resetEventRouter();

  const { buildAttachmentsPane } = await import('../src/renderer/editor/attachments.js');
  const pane = buildAttachmentsPane({
    ownerType: 'thought',
    ownerId: 't1',
    thought: makeThought(),
  }) as unknown as ShimElement;
  (globalThis as any).document.body.append(pane);
  await flush();
  return pane;
}

describe('вкладка «Вложения»: roving-каретка списка (6136196f, задача 9ccc567b)', () => {
  it('одна остановка Tab на строке; стрелки и Enter работают, кнопки строк вне Tab', async () => {
    const pane = await mountPane([
      makeAttachment('a1', 'первое'),
      makeAttachment('a2', 'второе'),
      makeAttachment('a3', 'третье'),
    ]);
    const list = pane.querySelector('.attachments-list');
    assert.ok(list !== null, 'список вложений собран');
    const rows = list!.querySelectorAll('.attachment-item');
    assert.equal(rows.length, 3, 'три строки вложений');
    assert.equal(list!.tabIndex, -1, 'корень списка вне Tab-обхода');
    const stops = rows.filter((row) => row.tabIndex === 0);
    assert.equal(stops.length, 1, 'ровно одна строка — остановка Tab');
    assert.equal(stops[0], rows[0], 'без каретки остановка — первая строка');
    for (const row of rows) {
      for (const control of row.findAll((node) => node.tagName === 'button')) {
        assert.equal(control.tabIndex, -1, 'кнопки строки выведены из Tab-обхода');
      }
    }

    rows[0]!.focus();
    list!.emit('focusin', { target: rows[0] });
    assert.equal(press(rows[0]!, 'ArrowDown'), true, 'ArrowDown обработан списком');
    assert.equal(active(), rows[1], 'DOM-фокус перешёл на вторую строку');
    assert.equal(rows[1]!.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
    assert.equal(rows[0]!.tabIndex, -1, 'прежняя строка выведена из Tab-обхода');
    assert.equal(rows[1]!.classList.contains('is-current'), true, 'каретка и фокус согласованы');

    assert.equal(press(rows[1]!, 'Enter'), true, 'Enter на строке обработан списком');
    await flush();
    assert.equal(rows[1]!.classList.contains('selected'), true, 'Enter выбрал текущее вложение');
    assert.equal(rows[0]!.classList.contains('selected'), false, 'прежнее вложение не выбрано');
  });

  it('Home/End ходят на границы списка', async () => {
    const pane = await mountPane([
      makeAttachment('a1', 'первое'),
      makeAttachment('a2', 'второе'),
      makeAttachment('a3', 'третье'),
    ]);
    const list = pane.querySelector('.attachments-list');
    const rows = list!.querySelectorAll('.attachment-item');
    rows[1]!.focus();
    list!.emit('focusin', { target: rows[1] });
    assert.equal(press(rows[1]!, 'End'), true, 'End обработан');
    assert.equal(active(), rows[2], 'End — последняя строка');
    assert.equal(press(rows[2]!, 'Home'), true, 'Home обработан');
    assert.equal(active(), rows[0], 'Home — первая строка');
  });
});
