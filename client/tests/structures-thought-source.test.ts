/**
 * Адресат команд мысли на экране «Структуры» (решение заказчика 2026-12-05,
 * ошибка 6267e254): каретка дерева прежде мысли, открытой в редакторе; явное
 * выделение Ctrl+кликом остаётся первым — оно и есть явный выбор пользователя.
 *
 * Источник текущей мысли экрана один (`structuresThoughtSource`) и кормит оба
 * потребителя: команды панелей через `screenThoughtSource('structures')` и
 * Ctrl+C/V. Проверяется продуктовый путь на DOM-шиме: клик по строке ставит
 * каретку дерева (пунктир `.kbd-cursor`), редактор при этом показывает другую
 * мысль.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { FocusResponse } from '@etn/shared';

import { store } from '../src/renderer/state.js';
import { ShimElement } from './dom-shim.js';

type StructuresModule = typeof import('../src/renderer/screens/structures/structures.js');

let structures: StructuresModule;
let host: ShimElement;
let rowOf: (key: string) => ShimElement;

/** Минимальный DOM: документ, классы и фабрика узлов для шима. */
function installDom(): void {
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
  (globalThis as unknown as { CSS: unknown }).CSS = { escape: (value: string) => value };
  const body = new ShimElement('body');
  (globalThis as unknown as { document: unknown }).document = {
    activeElement: null,
    body,
    documentElement: new ShimElement('html'),
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = (callback: (time: number) => void) => setTimeout(callback, 0);
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
}

/** Дерево из двух строк: HOME (A) и её дочерняя мысль (B). */
function makeTree(): void {
  host = new ShimElement('div', 'st-results');
  const rows = new Map<string, ShimElement>();
  for (const [key, id] of [
    ['root', 'A'],
    ['root/child', 'B'],
  ] as const) {
    const rowEl = new ShimElement('div', 'st-row');
    rowEl.setAttribute('data-key', key);
    rowEl.setAttribute('data-root', 'A');
    const cloud = new ShimElement('div', 'st-cloud cloud');
    cloud.setAttribute('data-id', id);
    rowEl.append(cloud);
    host.append(rowEl);
    rows.set(key, rowEl);
  }
  rowOf = (key: string) => rows.get(key)!;
}

/** Клик по строке дерева — продуктовый путь постановки каретки (kbd-nav). */
function clickRow(key: string): void {
  const row = rowOf(key);
  row.dispatchEvent({ type: 'click', bubbles: true, target: row });
}

/** Облачка с показанной рамкой каретки дерева. */
function caretIds(): string[] {
  return [...host.querySelectorAll('.st-cloud.kbd-cursor')].map(
    (el) => el.getAttribute('data-id') ?? '',
  );
}

function focusOf(id: string): FocusResponse {
  return {
    focused: { id, title: id, type_id: null },
    parents: [],
    children: [],
    siblings: [],
    edges: [],
    sorts: {
      parents: { sort: 'alpha', order: 'asc' },
      children: { sort: 'alpha', order: 'asc' },
      siblings: { sort: 'alpha', order: 'asc' },
    },
  } as unknown as FocusResponse;
}

/** Состояние: в редакторе открыта мысль `openId`, каретки ещё нет. */
function openEditor(openId: string): void {
  store.update({
    networkId: 'net-1',
    activeView: 'structures',
    selection: [],
    structuresActiveThoughtId: openId,
    editorTarget: { kind: 'thought', id: openId, thought: { id: openId, title: openId } },
    focus: focusOf(openId),
  } as any);
}

beforeEach(async () => {
  installDom();
  makeTree();
  const kbdNav = await import('../src/renderer/screens/structures/kbd-nav.js');
  kbdNav.initStructuresKbdNav(host as unknown as HTMLElement, {
    openThought: () => undefined,
    toggleExpand: () => undefined,
  });
  structures = await import('../src/renderer/screens/structures/structures.js');
});

describe('structuresThoughtSource: каретка дерева прежде открытой мысли (6267e254)', () => {
  it('каретка на строке сильнее мысли, открытой в редакторе', () => {
    openEditor('A');
    clickRow('root/child');
    assert.deepEqual(caretIds(), ['B'], 'пунктир стоит на строке каретки');
    assert.equal(
      structures.structuresThoughtSource(),
      'B',
      'адресат — каретка дерева, а не открытая в редакторе мысль',
    );
  });

  it('без видимой рамки каретки текущая — открытая в редакторе', () => {
    openEditor('A');
    clickRow('root/child');
    // Рамку снял панельный уровень/перерисовка: ключ каретки устарел.
    host.querySelector('.st-cloud.kbd-cursor')?.classList.remove('kbd-cursor');
    assert.equal(
      structures.structuresThoughtSource(),
      'A',
      'рамки нет — текущая мысль открыта в редакторе',
    );
  });

  it('явное выделение Ctrl+кликом остаётся первым', () => {
    openEditor('A');
    clickRow('root/child');
    store.update({ selection: ['S'] } as any);
    assert.equal(
      structures.structuresThoughtSource(),
      'S',
      'выделение — явный выбор пользователя, оно сильнее каретки',
    );
    store.update({ selection: [] } as any);
  });
});
