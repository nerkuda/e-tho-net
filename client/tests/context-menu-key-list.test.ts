/**
 * Поведение общего ядра списков: `Shift+F10`/клавиша `ContextMenu` открывают
 * контекст-меню ТЕКУЩЕЙ сущности (требование `07ab244c`, задача `62032bf9`).
 *
 * Проверяем контракт ядра, которым пользуются экраны (вложения, дневник,
 * публикации): экран отдаёт вызов меню через `onMenu`, ядро само ловит
 * сочетание и передаёт текущую сущность; без `onMenu` клавиша не
 * перехватывается.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import * as keymap from '../src/renderer/lib/keymap.js';
import { createListNav, type ListNavHandle } from '../src/renderer/lib/ui/list.js';
import { ShimElement } from './dom-shim.js';

beforeEach(() => keymap.keymapInternals.reset());

interface Mounted {
  nav: ListNavHandle<string>;
  menu: string[];
}

function mount(withMenu: boolean): Mounted {
  const root = new ShimElement('div', 'list-root');
  const entries = ['alpha', 'beta'];
  const menu: string[] = [];
  const nav = createListNav<string>(root as unknown as HTMLElement, {
    entries: () => entries,
    tokenOf: (entry) => entry,
    elementOf: () => null,
    applyHighlight: () => undefined,
    ...(withMenu
      ? {
          onMenu: (entry: string): boolean => {
            menu.push(entry);
            return true;
          },
        }
      : {}),
  });
  return { nav, menu };
}

describe('ядро списка: Shift+F10 — контекст-меню текущей сущности', () => {
  it('Shift+F10 открывает меню текущей строки', () => {
    const { nav, menu } = mount(true);
    nav.setCurrent('beta');
    assert.equal(nav.handleKey('F10', { shiftKey: true }), true);
    assert.deepEqual(menu, ['beta']);
    nav.destroy();
  });

  it('клавиша ContextMenu делает то же самое', () => {
    const { nav, menu } = mount(true);
    nav.setCurrent('alpha');
    assert.equal(nav.handleKey('ContextMenu'), true);
    assert.deepEqual(menu, ['alpha']);
    nav.destroy();
  });

  it('без текущей строки или без onMenu клавиша не перехватывается', () => {
    const withoutMenu = mount(false);
    withoutMenu.nav.setCurrent('alpha');
    assert.equal(withoutMenu.nav.handleKey('F10', { shiftKey: true }), false);
    withoutMenu.nav.destroy();

    const empty = mount(true);
    assert.equal(empty.nav.handleKey('ContextMenu'), false);
    assert.deepEqual(empty.menu, []);
    empty.nav.destroy();
  });

  it('F10 без Shift остаётся чужой клавишей', () => {
    const { nav, menu } = mount(true);
    nav.setCurrent('alpha');
    assert.equal(nav.handleKey('F10'), false);
    assert.deepEqual(menu, []);
    nav.destroy();
  });
});
