/**
 * Регресс ошибки 01dd88f4: «Заглушка недоступной сети: кнопка «Закрыть таб» не
 * закрывает вкладку».
 *
 * Маршрут кнопки заглушки «Нет доступа к сети» обязан идти штатным локальным
 * закрытием `closeTab` (tab-state → removeTab, активация соседа либо пикер), а
 * не прямым `etn.tabs.close`: прямой IPC менял только local.db, оставляя в
 * полосе бледный таб и активным удалённый, а заглушку — на экране.
 *
 * Проверяется настоящая проводка: `mountInaccessiblePlaceholder` (workspace.ts)
 * монтируется в шим-DOM, кнопка находится по словарю `ui-btn` и нажимается.
 * `closeTab` после IPC-сбоя обязан довести локальное закрытие до конца (вкладка
 * уходит, сосед активируется, заглушка скрывается) — ошибка IPC не ломает
 * UI-поток.
 *
 * `window`/`document` ставятся ДО импорта модулей: `lib/etn.js` захватывает
 * глобал при вычислении модуля (конвенция `tab-close-neighbor.test.ts`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { NetworkListItem } from '@etn/shared';
import type { TabDto } from '../src/main/ipc/contract.js';
import { ShimElement } from './dom-shim.js';

const etnCalls: string[] = [];
/** Когда true, `etn.tabs.close` падает — проверка устойчивости UI-потока. */
let closeFails = false;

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
    last_active_at: '2026-12-16T00:00:00.000Z',
  };
}

const networks: NetworkListItem[] = [
  { id: 'n-live', display_name: 'Живая сеть' } as NetworkListItem,
];

const documentShim = {
  activeElement: null as ShimElement | null,
  activeElementTracking: true,
  body: new ShimElement('body'),
  documentElement: new ShimElement('html'),
  createElement: (tag: string) => new ShimElement(tag),
  createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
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
      list: async (): Promise<NetworkListItem[]> => networks,
      // `openNetwork` падает на первом ожидании — дальше идти незачем
      // (тот же приём, что в `tab-close-neighbor.test.ts`).
      open: async (networkId: string): Promise<never> => {
        etnCalls.push(`networks.open:${networkId}`);
        throw new Error('NETWORK_NOT_FOUND');
      },
    },
    tabs: {
      close: async (tabId: string): Promise<null> => {
        etnCalls.push(`tabs.close:${tabId}`);
        if (closeFails) throw new Error('IPC_FAILED');
        return null;
      },
      activate: async (tabId: string): Promise<null> => {
        etnCalls.push(`tabs.activate:${tabId}`);
        return null;
      },
    },
  },
};

const { mountInaccessiblePlaceholder } = await import(
  '../src/renderer/screens/workspace.js'
);
const { store } = await import('../src/renderer/state.js');

function resetStore(patch: { tabs: TabDto[]; activeTabId: string | null; inaccessible: string[] }): void {
  store.update({
    tabs: patch.tabs,
    activeTabId: patch.activeTabId,
    inaccessibleTabIds: new Set(patch.inaccessible),
    pickerOpen: false,
    networkId: null,
    networkList: networks,
  });
  etnCalls.length = 0;
  closeFails = false;
}

/** Монтирует заглушку и возвращает её хост и кнопку «Закрыть таб». */
function mount(): { host: ShimElement; closeBtn: ShimElement } {
  const host = new ShimElement('div');
  mountInaccessiblePlaceholder(host as any);
  const closeBtn = host.children.find((child) => child.classList.contains('ui-btn'));
  assert.ok(closeBtn !== undefined, 'кнопка «Закрыть таб» смонтирована');
  return { host, closeBtn };
}

/** Даёт отработать цепочке `closeTab` (IPC → store → активация соседа). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('заглушка недоступной сети: кнопка «Закрыть таб» (ошибка 01dd88f4)', () => {
  beforeEach(() => {
    resetStore({
      tabs: [tab('t-live', 'n-live', 0), tab('t-dead', 'n-gone', 1)],
      activeTabId: 't-dead',
      inaccessible: ['t-dead'],
    });
  });

  it('клик закрывает вкладку штатным путём: таб уходит, сосед активен, заглушка скрыта', async () => {
    const { host, closeBtn } = mount();
    // До клика заглушка видима — активен недоступный таб.
    assert.equal(host.classList.contains('hidden'), false);

    closeBtn.emit('click', { preventDefault: () => undefined, stopPropagation: () => undefined });
    await flush();

    assert.ok(etnCalls.includes('tabs.close:t-dead'), `закрытие через IPC: ${etnCalls.join(', ')}`);
    assert.equal(
      store.state.tabs.some((candidate) => candidate.tab_id === 't-dead'),
      false,
      'вкладка снята из store/полосы локально',
    );
    assert.notEqual(store.state.activeTabId, 't-dead', 'удалённый таб больше не активен');
    assert.ok(etnCalls.includes('tabs.activate:t-live'), 'сосед активирован через IPC');
    assert.equal(host.classList.contains('hidden'), true, 'заглушка скрыта сразу');
    assert.equal(store.state.inaccessibleTabIds.has('t-dead'), false, 'метка недоступности снята');
  });

  it('сбой IPC не ломает UI-поток: вкладка всё равно снимается, сосед активируется', async () => {
    closeFails = true;
    const { host, closeBtn } = mount();

    closeBtn.emit('click', { preventDefault: () => undefined, stopPropagation: () => undefined });
    await flush();

    assert.ok(etnCalls.includes('tabs.close:t-dead'));
    assert.equal(
      store.state.tabs.some((candidate) => candidate.tab_id === 't-dead'),
      false,
      'локальное закрытие выполнено несмотря на сбой IPC',
    );
    assert.notEqual(store.state.activeTabId, 't-dead');
    assert.ok(etnCalls.includes('tabs.activate:t-live'), 'сосед активирован');
    assert.equal(host.classList.contains('hidden'), true, 'заглушка скрыта');
  });
});

describe('заглушка недоступной сети: последний таб (ошибка 01dd88f4)', () => {
  it('закрытие единственного таба открывает пикер сетей и скрывает заглушку', async () => {
    resetStore({
      tabs: [tab('t-dead', 'n-gone', 0)],
      activeTabId: 't-dead',
      inaccessible: ['t-dead'],
    });
    const { host, closeBtn } = mount();

    closeBtn.emit('click', { preventDefault: () => undefined, stopPropagation: () => undefined });
    await flush();

    assert.deepEqual(etnCalls, ['tabs.close:t-dead']);
    assert.equal(store.state.tabs.length, 0);
    assert.equal(store.state.activeTabId, null);
    assert.equal(store.state.pickerOpen, true, 'пикер сетей открыт вместо пустого экрана');
    assert.equal(host.classList.contains('hidden'), true);
  });
});
