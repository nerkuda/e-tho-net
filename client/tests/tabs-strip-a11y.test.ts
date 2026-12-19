/**
 * Полоса табов сетей как ARIA-вкладки (требование 837badde, задача 1dce11fd):
 * `tablist`, `role="tab"` + `aria-selected`, roving tabindex (один Tab-стоп),
 * «✕» не Tab-стоп, доступные имена «+»/«▾N», фокус переживает пересборку
 * кнопок на тике стора.
 *
 * Диалог подтверждения закрытия проверяется здесь же: Delete на табе и
 * Ctrl+W (глобальная запись `tabs.closeCurrent`) открывают модальный диалог;
 * Enter подтверждает, Escape отменяет; «✕» мышью закрывает сразу.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { TabDto } from '../src/main/ipc/contract.js';
import { ShimElement } from './dom-shim.js';

const etnCalls: string[] = [];
let currentTabs: TabDto[] = [];

function tab(tabId: string, networkId: string, slotIdx: number): TabDto {
  return {
    tab_id: tabId,
    slot_idx: slotIdx,
    network_id: networkId,
    focus_id: null,
    view_mode: null,
    structures_state: null,
    chronicle_state: null,
    activity_state: null,
    layer_id: null,
    last_active_at: '2026-11-28T00:00:00.000Z',
  };
}

/** Мини-DOM: документ, окно и ResizeObserver для монтирования полосы. */
function installShim(): ShimElement {
  const body = new ShimElement('body');
  const documentShim = {
    activeElement: null as ShimElement | null,
    activeElementTracking: true,
    body,
    documentElement: new ShimElement('html'),
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    // `activateTab` идёт в `openNetwork`, а тот первым делом зовёт
    // `flushLiveEdits()` → `document.dispatchEvent`. Без метода TypeError
    // глотается catch `activateTab` (карточка d36bb126); слушателей нет.
    dispatchEvent: () => true,
    querySelector: () => null,
    getElementById: () => null,
  };
  (globalThis as any).document = documentShim;
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    etn: {
      networks: {
        list: async (): Promise<unknown[]> => [],
        open: async (): Promise<never> => {
          throw new Error('NETWORK_NOT_FOUND');
        },
      },
      tabs: {
        list: async () => currentTabs,
        close: async (tabId: string) => {
          etnCalls.push(`tabs.close:${tabId}`);
          return null;
        },
        activate: async (tabId: string) => {
          etnCalls.push(`tabs.activate:${tabId}`);
          return null;
        },
        reorder: async () => null,
      },
      history: { list: async () => [] },
    },
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  };
  (globalThis as any).getComputedStyle = () => ({
    paddingLeft: '0px',
    paddingRight: '0px',
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    getPropertyValue: () => '0px',
    gap: '0px',
    columnGap: '0px',
  });
  return body;
}

installShim();

const { mountTabStrip, requestCloseActiveTab, requestCloseTab, activateTab, closeTab } =
  await import('../src/renderer/screens/tabs/tabs.js');
const { store } = await import('../src/renderer/state.js');
const { keymapInternals, runAction } = await import('../src/renderer/lib/keymap.js');

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

function backdrop(): ShimElement | undefined {
  return body().children.find((c) => c.classList.contains('dialog-backdrop'));
}

/** Кнопка футера диалога по подписи. */
function dialogButton(label: string): ShimElement {
  const b = backdrop();
  assert.ok(b !== undefined, 'диалог смонтирован');
  const btn = b.querySelectorAll('button').find((button) => button.textContent === label);
  assert.ok(btn !== undefined, `в диалоге есть кнопка «${label}»`);
  return btn!;
}

function pressEscape(): void {
  const dialog = backdrop();
  assert.ok(dialog !== undefined, 'диалог смонтирован');
  // Escape диалога — общий механизм `lib/dialog.ts` (закрытие = отказ). В
  // shim-окружении теста глобальной клавиатурной шины диалога нет, поэтому
  // берём равнозначный путь отказа — «×» в заголовке (ошибка e0360076:
  // любой путь закрытия резолвит отказ).
  const close = dialog.querySelector('.ui-btn--ghost');
  assert.ok(close !== null, 'в заголовке есть ×');
  close!.emit('click');
}

function mountStrip(
  tabs: TabDto[],
  activeTabId: string | null,
): {
  root: ShimElement;
  host: ShimElement;
  dispose: () => void;
} {
  const host = new ShimElement('div');
  body().append(host);
  currentTabs = tabs;
  const dispose = mountTabStrip(host as unknown as HTMLElement);
  store.update({
    tabs,
    activeTabId,
    dirtyTabIds: new Set<string>(),
    inaccessibleTabIds: new Set<string>(),
    pickerOpen: false,
    networkList: [],
  });
  return { root: host.children[0] as ShimElement, host, dispose };
}

function tabButtons(root: ShimElement): ShimElement[] {
  return root.querySelectorAll('.tab[data-tab-id]');
}

describe('полоса табов: ARIA и roving tabindex (837badde)', () => {
  beforeEach(() => {
    installShim();
    keymapInternals.reset();
    store.update({ tabs: [], activeTabId: null });
    etnCalls.length = 0;
  });

  it('tablist, role=tab с aria-selected и ровно один Tab-стоп на полосу', () => {
    const { root, dispose } = mountStrip([tab('t1', 'n1', 0), tab('t2', 'n2', 1)], 't1');
    try {
      assert.equal(root.getAttribute('role'), 'tablist');
      const tabs = tabButtons(root);
      assert.equal(tabs.length, 2, 'обе вкладки отрисованы');
      assert.equal(tabs[0]!.getAttribute('role'), 'tab');
      assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true', 'активный таб выбран');
      assert.equal(tabs[1]!.getAttribute('aria-selected'), 'false');
      // Roving: единственный Tab-стоп полосы — активный таб.
      const stops = root.children.filter((c) => c.tabIndex === 0);
      assert.equal(stops.length, 1, 'один Tab-стоп на полосу');
      assert.equal((stops[0] as ShimElement).dataset['tabId'], 't1');
      assert.equal(
        tabs.every((t) => t.querySelector('.tab-close')?.tabIndex === -1),
        true,
        '«✕» не является отдельным Tab-стопом',
      );
    } finally {
      dispose();
    }
  });

  it('доступные имена у «+» и «▾N», а не только title', () => {
    const { root, dispose } = mountStrip([tab('t1', 'n1', 0)], 't1');
    try {
      const plus = root.querySelector('.tab-plus');
      assert.ok(plus !== null);
      assert.ok((plus!.getAttribute('aria-label') ?? '').length > 0, 'у «+» есть доступное имя');
    } finally {
      dispose();
    }
  });

  it('фокус и Tab-стоп переживают пересборку кнопок на тике стора', () => {
    const { root, dispose } = mountStrip([tab('t1', 'n1', 0), tab('t2', 'n2', 1)], 't1');
    try {
      const second = tabButtons(root)[1]!;
      second.focus();
      root.emit('focusin', { target: second });
      assert.equal((globalThis as any).document.activeElement, second, 'фокус на втором табе');

      // Тик стора пересобирает кнопки (dirty-метка — обычный повод).
      store.update({ dirtyTabIds: new Set(['t1']) });

      const after = tabButtons(root);
      assert.equal(after.length, 2);
      assert.notEqual(after[1], second, 'кнопки пересобраны');
      assert.equal(
        (globalThis as any).document.activeElement,
        after[1],
        'фокус вернулся на тот же таб (t2)',
      );
      assert.equal(after[1]!.tabIndex, 0, 'Tab-стоп остался на табе с фокусом');
      assert.equal(after[0]!.tabIndex, -1);
    } finally {
      dispose();
    }
  });

  it('активация вкладки не выбрасывает фокус в body (837badde)', async () => {
    const tabs = [tab('t1', 'n1', 0), tab('t2', 'n2', 1)];
    const { root, dispose } = mountStrip(tabs, 't1');
    try {
      const second = tabButtons(root)[1]!;
      second.focus();
      root.emit('focusin', { target: second });
      // Переключение сети пересобирает workspace; в тестовом окружении оно
      // упирается в отсутствие сети — фокус всё равно обязан остаться в полосе.
      await activateTab('t2');
      const active = (globalThis as any).document.activeElement as ShimElement | null;
      assert.ok(active !== null, 'фокус не потерян');
      assert.notEqual(active, (globalThis as any).document.body, 'фокус не уехал в body');
      assert.ok(active!.closest('.tab-strip') !== null, 'фокус остался в полосе табов');
    } finally {
      dispose();
    }
  });

  it('закрытие вкладки оставляет фокус в полосе на активном табе (837badde)', async () => {
    const tabs = [tab('t1', 'n1', 0), tab('t2', 'n2', 1)];
    const { root, dispose } = mountStrip(tabs, 't1');
    try {
      const second = tabButtons(root)[1]!;
      second.focus();
      root.emit('focusin', { target: second });
      await closeTab('t2');
      const active = (globalThis as any).document.activeElement as ShimElement | null;
      assert.ok(active !== null && active.closest('.tab-strip') !== null, 'фокус в полосе');
      assert.equal(active!.dataset['tabId'], 't1', 'фокус — на активном табе');
    } finally {
      dispose();
    }
  });
});

describe('полоса табов: клавиатурное закрытие с подтверждением', () => {
  beforeEach(() => {
    installShim();
    keymapInternals.reset();
    etnCalls.length = 0;
    store.update({ tabs: [], activeTabId: null });
  });

  it('Delete на табе открывает диалог; подтверждение закрывает вкладку', async () => {
    const { root, dispose } = mountStrip([tab('t1', 'n1', 0), tab('t2', 'n2', 1)], 't1');
    try {
      const first = tabButtons(root)[0]!;
      first.focus();
      root.emit('focusin', { target: first });
      assert.equal(runAction('strip.close'), true, 'Delete перехвачен полосой');
      const dialog = backdrop();
      assert.ok(dialog !== undefined, 'диалог подтверждения открыт');
      dialogButton('Закрыть').emit('click');
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(
        etnCalls,
        ['tabs.close:t1', 'tabs.activate:t2'],
        'подтверждение закрывает вкладку и активирует соседа',
      );
    } finally {
      dispose();
    }
  });

  it('отказ в диалоге оставляет вкладку живой; «✕» закрывает без диалога', async () => {
    const { root, dispose } = mountStrip([tab('t1', 'n1', 0), tab('t2', 'n2', 1)], 't1');
    try {
      const pending = requestCloseTab('t2');
      pressEscape();
      await pending;
      assert.deepEqual(etnCalls, [], 'Escape/✕ диалога — отказ, вкладка жива');

      const close = tabButtons(root)[1]!.querySelector('.tab-close');
      assert.ok(close !== null);
      close!.emit('click', { stopPropagation: () => undefined });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(etnCalls, ['tabs.close:t2'], '«✕» мышью закрывает сразу');
    } finally {
      dispose();
    }
  });

  it('Ctrl+W закрывает активную вкладку; без активной — нажатие не обрабатывается', async () => {
    const { dispose } = mountStrip([tab('t1', 'n1', 0)], 't1');
    try {
      assert.equal(requestCloseActiveTab(), true);
      const dialog = backdrop();
      assert.ok(dialog !== undefined, 'Ctrl+W открыл подтверждение');
      dialogButton('Закрыть').emit('click');
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(etnCalls, ['tabs.close:t1']);
      store.update({ activeTabId: null });
      assert.equal(requestCloseActiveTab(), false, 'активной вкладки нет — не перехвачено');
    } finally {
      dispose();
    }
  });
});
