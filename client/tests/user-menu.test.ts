/**
 * Состав меню пользователя после компоновки верхних меню (задача a0cdd731),
 * возврата пункта «О программе» (ошибка 0e623d4c) и переноса в него команд
 * открытия/создания мыслесети (задача a9cb53dd, решение пользователя
 * 2026-09-29: это команды уровня пользователя).
 *
 * Состав: «Открыть мыслесеть (список)» и «Создать мыслесеть» — перед
 * «Настройки», за разделителем; «Администрирование» (пользователю с правами
 * админа сервера); «Настройки» (объединённый диалог на вкладке «Пользователь»),
 * «Сочетания клавиш» (ревизия 2026-11-28, п. 9 — публичный вход редактора),
 * «О программе» и «Отключиться».
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { closeDialog } from '../src/renderer/lib/dialog.js';
import { t } from '../src/renderer/lib/i18n.js';
import { buildUserMenuItems } from '../src/renderer/screens/workspace-menus.js';
import { store } from '../src/renderer/state.js';
import type { CurrentUser } from '@etn/shared';

/**
 * Минимальный DOM-шим для проверки реального открытия диалога (как в
 * `shortcut-editor.test.ts`): каркасу нужны `body`/`createElement`, компоненту
 * списка — слушатели и `activeElement`.
 */
function installShim(): void {
  const html = new ShimElement('html');
  const bodyEl = new ShimElement('body');
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: html,
    body: bodyEl,
    activeElement: bodyEl,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  (globalThis as unknown as { window: unknown }).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ShimElement;
}

function body(): ShimElement {
  return (globalThis as unknown as { document: { body: ShimElement } }).document.body;
}

function me(isAdmin: boolean): CurrentUser {
  return {
    id: 'u1',
    username: 'tester',
    display_name: 'Tester',
    is_admin: isAdmin,
  } as CurrentUser;
}

afterEach(() => {
  closeDialog();
  store.update({ me: null });
});

describe('меню пользователя — состав (a0cdd731, 0e623d4c, a9cb53dd)', () => {
  it('обычный пользователь: открытие/создание мыслесети, разделитель, «Настройки», «О программе», «Отключиться»', () => {
    store.update({ me: me(false) });
    assert.deepEqual(
      buildUserMenuItems().map((i) => i.label),
      [
        'Открыть мыслесеть (список)',
        'Создать мыслесеть',
        '—',
        'Настройки',
        'Сочетания клавиш',
        'О программе',
        'Отключиться',
      ],
    );
  });

  it('пункт «Сочетания клавиш» РЕАЛЬНО открывает редактор (ревизия 2026-11-28, п. 9)', () => {
    store.update({ me: me(false) });
    const item = buildUserMenuItems().find((i) => i.label === 'Сочетания клавиш');
    assert.ok(item !== undefined, 'пункт есть в меню пользователя');
    installShim();

    item.onClick?.();

    const backdrop = body().children.find((child) => child.classList.contains('dialog-backdrop'));
    assert.ok(
      backdrop !== undefined,
      'пункт открыл диалог, а не остался пунктом «в никуда» (проверка вызова openShortcutEditor)',
    );
    assert.equal(
      backdrop!.querySelector('.dialog-title')?.textContent,
      t('shortcutEditor.title'),
      'открыт именно редактор сочетаний клавиш',
    );
  });

  it('админ: «Администрирование» и «Обновление сервера», разделитель, затем открытие/создание мыслесети и остальные пункты', () => {
    store.update({ me: me(true) });
    assert.deepEqual(
      buildUserMenuItems().map((i) => i.label),
      [
        'Администрирование',
        'Обновление сервера',
        '—',
        'Открыть мыслесеть (список)',
        'Создать мыслесеть',
        '—',
        'Настройки',
        'Сочетания клавиш',
        'О программе',
        'Отключиться',
      ],
    );
  });

  it('«Обновление сервера» видит только администратор (ca26c59d)', () => {
    store.update({ me: me(false) });
    assert.equal(
      buildUserMenuItems().some((i) => i.label === 'Обновление сервера'),
      false,
      'обычному пользователю пункт недоступен',
    );
    store.update({ me: me(true) });
    const item = buildUserMenuItems().find((i) => i.label === 'Обновление сервера');
    assert.ok(item !== undefined, 'администратору пункт доступен');
    assert.equal(typeof item?.onClick, 'function', 'пункт открывает диалог');
  });

  it('команды открытия/создания мыслесети стоят перед «Настройки» за разделителем (a9cb53dd)', () => {
    for (const isAdmin of [false, true]) {
      store.update({ me: me(isAdmin) });
      const labels = buildUserMenuItems().map((i) => i.label);
      const settings = labels.indexOf('Настройки');
      assert.equal(labels[settings - 1], '—', 'перед «Настройки» — разделитель');
      assert.equal(labels[settings - 2], 'Создать мыслесеть');
      assert.equal(labels[settings - 3], 'Открыть мыслесеть (список)');
    }
  });

  it('«Отключиться» — разрушающее действие и последний пункт', () => {
    store.update({ me: me(false) });
    const items = buildUserMenuItems();
    const last = items[items.length - 1];
    assert.equal(last?.label, 'Отключиться');
    assert.equal(last?.danger, true);
  });
});
