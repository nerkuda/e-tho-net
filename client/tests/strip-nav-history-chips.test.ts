/**
 * Полоса истории статус-бара (требование ea1f9ac0, задача 1dce11fd):
 * чипы — облачка фабрики (`div[tabindex="0"]`) с обычным кликом, полоса
 * подключает к ним общую механику `bindStripNav`: Enter/Space открывают
 * мысль штатным кликом, ←/→ двигают фокус по чипам без заворота, «▾N» —
 * кнопка полосы. Своих keydown-обработчиков полоса не заводит.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { bindStripNav } from '../src/renderer/lib/ui/strip-nav.js';
import { dispatchKeyEvent, keymapInternals, runAction } from '../src/renderer/lib/keymap.js';

/** Стрелка через диспетчер: `runAction` не несёт клавишу события. */
function press(key: string): boolean {
  return dispatchKeyEvent({
    key,
    target: null,
    preventDefault: (): void => undefined,
  } as unknown as KeyboardEvent);
}

function installShim(): void {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    activeElement: null as ShimElement | null,
    activeElementTracking: true,
    body,
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
  };
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).window = {
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

/** Чип истории в том виде, в каком его отдаёт фабрика облачка. */
function chip(id: string, opened: string[]): ShimElement {
  const el = new ShimElement('div');
  el.classList.add('history-cloud');
  el.tabIndex = 0;
  el.dataset['id'] = id;
  el.addEventListener('click', () => opened.push(id));
  return el;
}

describe('полоса истории: чипы и «▾N» (ea1f9ac0)', () => {
  let host: ShimElement;
  let opened: string[];
  let dispose: () => void;

  beforeEach(() => {
    installShim();
    keymapInternals.reset();
    opened = [];
    host = new ShimElement('div');
    const a = chip('a', opened);
    const b = chip('b', opened);
    const more = new ShimElement('button');
    more.classList.add('history-more');
    more.tabIndex = 0;
    host.append(a, b, more);
    dispose = bindStripNav({
      root: host as unknown as HTMLElement,
      items: () =>
        host.querySelectorAll('.history-cloud, .history-more') as unknown as HTMLElement[],
    });
    a.focus();
    host.emit('focusin', { target: a });
  });

  it('Enter открывает мысль чипа под фокусом штатным кликом', () => {
    assert.equal(runAction('strip.activate'), true, 'Enter перехвачен полосой');
    assert.deepEqual(opened, ['a'], 'чип под фокусом открыт');
  });

  it('облачко с собственным клавиатурным жестом полоса не кликает (0d64d860)', () => {
    // Фабрика облачка ставит `data-cloud-keys`: Enter/Space обрабатывает сам
    // компонент, повторный `click()` полосы дал бы вторую активацию.
    host.children[0]!.setAttribute('data-cloud-keys', '1');
    assert.equal(runAction('strip.activate'), true, 'нажатие остаётся обработанным');
    assert.deepEqual(opened, [], 'клика полосы нет — активирует компонент');
  });

  it('←/→ переводят фокус по чипам без заворота на краях', () => {
    assert.equal(press('ArrowRight'), true);
    assert.equal(
      (globalThis as any).document.activeElement,
      host.children[1],
      'фокус на втором чипе',
    );
    assert.equal(press('ArrowRight'), true);
    assert.equal((globalThis as any).document.activeElement, host.children[2], 'фокус на «▾N»');
    assert.equal(press('ArrowRight'), false, 'за последним чипом полоса молчит');
    assert.equal((globalThis as any).document.activeElement, host.children[2], 'фокус не уехал');
    assert.equal(press('ArrowLeft'), true);
    assert.equal(press('ArrowLeft'), true);
    assert.equal((globalThis as any).document.activeElement, host.children[0]);
    assert.equal(press('ArrowLeft'), false, 'перед первым чипом полоса молчит');
    dispose();
  });
});
