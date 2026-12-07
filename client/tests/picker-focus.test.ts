/**
 * Фокус пикера сетей (замечание верификатора к задаче 611d47d1): оверлей
 * перекрывает рабочее пространство, поэтому при открытии фокус обязан уйти в
 * его дефолтный элемент — первую карточку сети (раньше первая карточка была
 * 36-м Tab-стопом документа, и Tab шёл по элементам под оверлеем), а при
 * закрытии — вернуться владельцу, кнопке «+».
 *
 * Монтирование настоящее (`mountPicker`), DOM — шим проекта; `document`
 * ведёт `activeElement` (`activeElementTracking`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const networks = [
  {
    id: 'net-1',
    display_name: 'Сеть A',
    role: 'owner',
    owner: { id: 'u1', display_name: 'Владелец' },
    members_count: 3,
  },
  {
    id: 'net-2',
    display_name: 'Сеть B',
    role: 'member',
    owner: { id: 'u2', display_name: 'Участник' },
    members_count: 5,
  },
];

function installShim(): void {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    activeElement: null as ShimElement | null,
    activeElementTracking: true,
    body,
    documentElement: new ShimElement('html'),
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    getElementById: () => null,
  };
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    etn: {
      networks: { list: async () => networks },
      tabs: { list: async () => [] },
    },
  };
}

/** Дождаться цепочки `load()` (два awaits: список + `finally` с фокусом). */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let host: ShimElement;
let plus: ShimElement;
let store: (typeof import('../src/renderer/state.js'))['store'];

beforeEach(async () => {
  installShim();
  const { mountPicker } = await import('../src/renderer/screens/tabs/picker.js');
  store = (await import('../src/renderer/state.js')).store;
  store.update({ pickerOpen: false, networkList: [], tabs: [], activeTabId: null });

  host = new ShimElement('div');
  host.className = 'workspace-picker hidden';
  (globalThis as any).document.body.append(host);

  plus = new ShimElement('button');
  plus.className = 'tab-plus';
  (globalThis as any).document.body.append(plus);

  mountPicker(host as unknown as HTMLElement);
});

describe('фокус пикера сетей (611d47d1)', () => {
  it('при открытии фокус — в списке сетей (каретка на первой), а не на кнопке «+»', async () => {
    plus.focus();
    store.update({ pickerOpen: true });
    await flush();

    const cards = host.querySelectorAll('.network-item');
    assert.equal(cards.length, 2, 'список сетей отрисован');
    // Список — одна таб-остановка (стандарт b6b2821d): фокус на корне
    // списка, каретка — класс `is-current` на первой строке.
    assert.equal(
      (globalThis as any).document.activeElement,
      host.querySelector('.picker-list'),
      'фокус входит в список одной таб-остановкой (.picker-list)',
    );
    assert.ok(
      cards[0]?.classList.contains('is-current'),
      'каретка на первой карточке сети',
    );
    assert.notEqual(
      (globalThis as any).document.activeElement,
      plus,
      'фокус не остался на кнопке «+» под оверлеем',
    );
  });

  it('при закрытии фокус возвращается на кнопку «+»', async () => {
    plus.focus();
    store.update({ pickerOpen: true });
    await flush();
    assert.notEqual(
      (globalThis as any).document.activeElement,
      plus,
      'перед закрытием фокус в оверлее',
    );

    store.update({ pickerOpen: false });
    await flush();

    assert.equal((globalThis as any).document.activeElement, plus, 'фокус вернулся владельцу');
  });

  it('без сетей дефолтный элемент — кнопка «Создать сеть»', async () => {
    (globalThis as any).window.etn.networks.list = async () => [];
    plus.focus();
    store.update({ pickerOpen: true });
    await flush();

    const active = (globalThis as any).document.activeElement as ShimElement | null;
    const card = host.querySelector('.picker-card');
    assert.ok(active !== null && card !== null && card.contains(active), 'фокус внутри оверлея');
    assert.equal(host.querySelectorAll('.network-item').length, 0, 'карточек нет');
    assert.equal(active?.tagName, 'button', 'фокус на кнопке создания сети');
  });
});
