/**
 * Юнит-тесты подписи сочетания в пункте меню (требование `3cc99fb8`,
 * ошибка 2029119a): строка с `actionId` показывает ОСНОВНОЕ действующее
 * сочетание действия реестра отдельной колонкой `.menu-item-chord`; подписи нет
 * у пункта без действия, у неизвестного действия, у жеста, вне контекста
 * исполнения и у команды без сочетаний. Пользовательское переназначение и
 * платформа видны сразу.
 *
 * Рендер идёт через `showMenuAt` на DOM-шиме (как `menu-content.test.ts`).
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { ActionDef } from '../src/renderer/lib/action-registry.js';
import {
  COMMENT_ACTION_SCOPE,
  actionRegistryInternals,
  defineActions,
} from '../src/renderer/lib/action-registry.js';
import { chordLabelInternals } from '../src/renderer/lib/chord-label.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): { body: ShimElement } {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    body,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  return { body };
}

const {
  MENU_SEPARATOR,
  closeMenu,
  menuAction,
  menuSubmenu,
  showMenuAt,
} = await import('../src/renderer/lib/menu.js');
const { menuActionChord } = await import('../src/renderer/lib/menu-chord.js');
const { defineKeyContext, pushKeyContext, setKeymapOverrides } = await import(
  '../src/renderer/lib/keymap.js'
);
const { store } = await import('../src/renderer/state.js');

/** Действие-команда мысли: панель карты, одно умолчание. */
const DELETE_DEF: ActionDef = {
  id: 'thought.delete',
  titleKey: 'actions.delete',
  scopeTitleKey: 'action.scope.panelMap',
  scope: 'panel-map',
  panels: ['map'],
  defaultChords: ['Ctrl+Alt+D'],
};

/** Команда поля комментария с платформенным двойником. */
const COPY_DEF: ActionDef = {
  id: 'comment.copy',
  titleKey: 'comment.cmd.copy',
  scopeTitleKey: 'comment.scope.field',
  scope: COMMENT_ACTION_SCOPE,
  defaultChords: ['Ctrl+C', 'Meta+C'],
};

/** Жестовое действие: назначаемого сочетания нет. */
const GESTURE_DEF: ActionDef = {
  id: 'test.gesture',
  titleKey: 'actions.delete',
  scopeTitleKey: 'action.scope.panelMap',
  scope: 'panel-map',
  panels: ['map'],
  defaultChords: ['Shift'],
  gesture: true,
};

let body: ShimElement;

beforeEach(() => {
  ({ body } = installShim());
  actionRegistryInternals.reset();
  setKeymapOverrides({});
  chordLabelInternals.setPlatform('win32');
  store.update({ activeView: 'map', focus: null, selection: [], editorTarget: null });
  defineActions([DELETE_DEF, COPY_DEF, GESTURE_DEF]);
});

afterEach(() => {
  closeMenu();
});

/** Последнее открытое меню на шиме. */
function lastMenu(): ShimElement | undefined {
  return body.children[body.children.length - 1];
}

/** Текст правой колонки сочетания у строки меню; пусто — колонки нет. */
function chordOf(row: ShimElement | undefined): string {
  const chord = row?.children.find((child) => child.className === 'menu-item-chord');
  return chord?.textContent ?? '';
}

/** Отрисовать одно меню и вернуть его первую строку. */
function renderRow(item: ReturnType<typeof menuAction>): ShimElement | undefined {
  showMenuAt(10, 10, [item]);
  return lastMenu()?.children[0];
}

describe('пункт меню: подпись сочетания действия реестра', () => {
  it('строка с actionId показывает основное сочетание отдельной колонкой', () => {
    const row = renderRow(menuAction('Удалить', () => undefined, { actionId: 'thought.delete' }));
    assert.equal(row?.dataset['actionId'], 'thought.delete', 'id действия — в разметке строки');
    assert.equal(chordOf(row), 'Ctrl+Alt+D');
  });

  it('пользовательское переназначение видно сразу (основное сочетание)', () => {
    setKeymapOverrides({ 'thought.delete': 'Ctrl+Q' });
    const row = renderRow(menuAction('Удалить', () => undefined, { actionId: 'thought.delete' }));
    assert.equal(chordOf(row), 'Ctrl+Q');
  });

  it('вне контекста исполнения подписи нет', () => {
    store.update({ activeView: 'chronicle' });
    const row = renderRow(menuAction('Удалить', () => undefined, { actionId: 'thought.delete' }));
    assert.equal(chordOf(row), '', '«Дневник» не исполняет thought.* — подписи нет');
    assert.equal(menuActionChord('thought.delete'), '');
  });

  it('пункт без actionId и неизвестное действие — без подписи', () => {
    assert.equal(chordOf(renderRow(menuAction('Экспорт…'))), '');
    const row = renderRow(
      menuAction('Неизвестно', () => undefined, { actionId: 'thought.unknown' }),
    );
    assert.equal(chordOf(row), '');
  });

  it('жестовое действие сочетания не показывает', () => {
    const row = renderRow(menuAction('Жест', () => undefined, { actionId: 'test.gesture' }));
    assert.equal(chordOf(row), '');
  });

  it('команда поля комментария — только при активном контексте правки, вид по платформе', () => {
    assert.equal(
      chordOf(renderRow(menuAction('Копировать', () => undefined, { actionId: 'comment.copy' }))),
      '',
      'вне правки контекста нет',
    );
    defineKeyContext({ id: COMMENT_ACTION_SCOPE, bindings: [] });
    const release = pushKeyContext(COMMENT_ACTION_SCOPE);
    try {
      assert.equal(
        chordOf(renderRow(menuAction('Копировать', () => undefined, { actionId: 'comment.copy' }))),
        'Ctrl+C',
      );
      chordLabelInternals.setPlatform('darwin');
      assert.equal(
        chordOf(renderRow(menuAction('Копировать', () => undefined, { actionId: 'comment.copy' }))),
        'Cmd+C',
        'платформенный двойник: остаётся форма macOS',
      );
    } finally {
      release();
    }
  });

  it('разделитель и подменю не ломают колонку', () => {
    showMenuAt(10, 10, [
      MENU_SEPARATOR,
      menuAction('Удалить', () => undefined, { actionId: 'thought.delete' }),
      menuSubmenu('Добавить', [menuAction('вниз')], {
        actionId: 'thought.addChild',
        disabled: true,
      }),
    ]);
    const rows = lastMenu()?.children ?? [];
    assert.equal(rows[0]?.className, 'menu-sep');
    assert.equal(chordOf(rows[1]), 'Ctrl+Alt+D');
  });
});
