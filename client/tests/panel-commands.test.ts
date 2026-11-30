/**
 * Юнит-тесты команд экранных панелей в реестре действий (задача `d08bb4b0`,
 * ревизия элемента `659a4261` п. 3).
 *
 * Проверяется то, что можно проверить без GUI: состав записей (каждая несёт
 * панель и прежнее тело), предикаты доступности по состоянию рабочего стола,
 * безопасный отказ тел при отсутствии текущей мысли и делегирование в прежние
 * функции панелей (второго экземпляра логики нет). Исполнение через диспетчер и
 * реальные диалоги проверяются живым сценарием стенда.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import type { FocusResponse } from '@etn/shared';
import { ACTION_PANELS, panelActionScope } from '../src/renderer/lib/action-registry.js';
import { panelCommandInternals } from '../src/renderer/lib/panel-commands.js';
import { store } from '../src/renderer/state.js';

const DEFS = panelCommandInternals.defs;
const BY_ID = new Map(DEFS.map((def) => [def.id, def]));

/** Мысль-фикстура: достаточно полей, которые читают предикаты и тела. */
const FOCUS = {
  focused: { id: 'thought-1', title: 'Мысль', type_id: null },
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

/** Пустое состояние рабочего стола перед каждой проверкой. */
function resetState(): void {
  store.update({
    networkId: null,
    focus: null,
    structuresActiveThoughtId: null,
    editorTarget: null,
    activeView: 'map',
  });
}

function enabledOf(id: string): boolean {
  const def = BY_ID.get(id);
  assert.ok(def !== undefined, `запись ${id} объявлена`);
  assert.ok(def.enabled !== undefined, `у записи ${id} есть предикат доступности`);
  return def.enabled();
}

/** Команды мысли на карте: доступны только при выбранной мысли. */
const THOUGHT_COMMANDS = [
  'thought.addParent',
  'thought.addChild',
  'thought.toggleActive',
  'thought.changeType',
  'thought.changeIcon',
  'thought.addAttachment',
  'thought.showEvents',
  'thought.togglePinned',
  'thought.delete',
  'filter.newCustom',
] as const;

beforeEach(resetState);
after(resetState);

describe('panel-commands: состав записей', () => {
  it('у каждой записи есть тело, id не повторяются, панель — из словаря видов', () => {
    const ids = DEFS.map((def) => def.id);
    assert.deepEqual(ids.length, new Set(ids).size, 'id команд не повторяются');
    assert.deepEqual(
      [...panelCommandInternals.handlerIds()].sort(),
      [...ids].sort(),
      'каждая запись имеет тело, лишних тел нет',
    );
    for (const def of DEFS) {
      assert.equal(def.panels?.length, 1, `${def.id}: одна панель`);
      const panel = def.panels?.[0];
      assert.ok(
        panel !== undefined && ACTION_PANELS.includes(panel),
        `${def.id}: панель из ACTION_PANELS`,
      );
      assert.equal(def.scope, panelActionScope(panel!), `${def.id}: область — контекст панели`);
      assert.ok(def.defaultChords.length > 0, `${def.id}: умолчание сочетания задано`);
    }
    assert.deepEqual(
      [...new Set(DEFS.flatMap((def) => def.panels ?? []))].sort(),
      [...ACTION_PANELS].sort(),
      'каждая панель имеет хотя бы одну команду',
    );
  });

  it('тела вызывают прежние функции панелей, второго экземпляра логики нет', () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'panel-commands.ts'),
      'utf8',
    );
    for (const name of [
      'openAddDialog',
      'toggleThoughtActive',
      'pickTypeForThought',
      'changeThoughtIcon',
      'showThoughtEvents',
      'togglePinned',
      'deleteThought',
      'createFocusView',
      'focusThoughtOnMap',
      'focusFromUi',
    ]) {
      assert.ok(source.includes(name), `тело делегирует в ${name}`);
    }
  });
});

describe('panel-commands: доступность по состоянию', () => {
  it('без мысли и сети команды панелей недоступны', () => {
    for (const id of THOUGHT_COMMANDS) {
      assert.equal(enabledOf(id), false, `${id}: нужна текущая мысль`);
    }
    assert.equal(enabledOf('filter.newTyped'), false, 'нужна мысль с типом');
    assert.equal(enabledOf('thought.findOnMap'), false, 'нет мысли структур');
    assert.equal(enabledOf('publication.create'), false, 'нет сети');
    assert.equal(enabledOf('publication.createShelf'), false, 'нет сети');
    assert.equal(enabledOf('chronicle.addRecord'), false, 'нет сети');
  });

  it('мысль в фокусе открывает команды мысли; типовой отбор — только с типом', () => {
    store.update({ networkId: 'net-1', focus: FOCUS, activeView: 'map' });
    for (const id of THOUGHT_COMMANDS) {
      assert.equal(enabledOf(id), true, `${id}: текущая мысль есть`);
    }
    assert.equal(enabledOf('filter.newTyped'), false, 'мысль без типа — типовой отбор недоступен');
    assert.equal(enabledOf('publication.create'), true, 'сеть открыта');
    assert.equal(enabledOf('chronicle.addRecord'), true, 'сеть открыта');

    const typed = {
      ...FOCUS,
      focused: { ...FOCUS.focused, type_id: 'type-1' },
    } as unknown as FocusResponse;
    store.update({ focus: typed });
    assert.equal(enabledOf('filter.newTyped'), true, 'мысль с типом — типовой отбор доступен');
  });

  it('команда структур работает по выбранной мысли дерева', () => {
    store.update({ networkId: 'net-1', structuresActiveThoughtId: 'thought-tree' });
    assert.equal(enabledOf('thought.findOnMap'), true, 'выбрана мысль в дереве структур');
  });
});

describe('panel-commands: безопасный отказ тел', () => {
  it('без текущей мысли тела команд возвращают false и не открывают диалогов', () => {
    for (const id of [...THOUGHT_COMMANDS, 'filter.newTyped', 'thought.findOnMap']) {
      assert.equal(panelCommandInternals.run(id), false, `${id}: отказ до побочного эффекта`);
    }
  });
});
