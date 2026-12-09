/**
 * Сторож массовых команд зоны карты (задача 10f61d81, версия 0.17.2;
 * сценарий `e0acdfe2` «Зона: добавить/удалить всё»).
 *
 * Правила, которые держит файл:
 * 1. Контекстное меню пустого места ВСЕХ трёх зон (родители, родственники, низ)
 *    содержит пункты «Добавить все к выделению» и «Удалить все из выделения».
 * 2. Подписи — из словаря `t()` (guard-i18n-parity держит полноту ru/en/zh),
 *    а `actionId` у пунктов НЕТ: у команд нет клавиатурного сочетания, реестр
 *    действий их не выражает (требование 1 постановки).
 * 3. Доступность считается по снимку состава зоны и выделению: пустая зона,
 *    идущая догрузка, недоступный отбор, «всё уже выделено» и отсутствие
 *    выделенных мыслей зоны гасят соответствующий пункт.
 * 4. Существующие пункты меню зоны не изменились: «Добавить мысль» есть у
 *    родителей/потомков и нет у родственников, «Сортировка» есть всегда.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Ставит шим DOM, нужный импорту меню (как guard-menu-action-chord). */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    body: new ShimElement('body'),
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1024;
  win.innerHeight = 768;
}

installShim();

const { menuInternals } = await import('../src/renderer/canvas/context-menu.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const { EMPTY_ZONE_BULK } = await import('../src/renderer/canvas/zone-bulk.js');

type ZoneDir = 'parents' | 'siblings' | 'children';
type MenuItem = ReturnType<typeof menuInternals.buildZoneMenuItems>[number];
type Snapshot = typeof EMPTY_ZONE_BULK;

/** Полный вход меню зоны с переопределяемым снимком и выделением. */
function build(
  dir: ZoneDir,
  over: {
    bulk?: Snapshot;
    selection?: readonly string[];
    viewResultActive?: boolean;
  } = {},
): MenuItem[] {
  return menuInternals.buildZoneMenuItems({
    networkId: 'net',
    dir,
    focusId: 'focus',
    focusTitle: 'Фокус',
    currentSort: { sort: 'alpha', order: 'asc' },
    viewResultActive: over.viewResultActive ?? false,
    bulk: over.bulk ?? {
      total: 5,
      mode: 'neighbors',
      collecting: false,
      viewUnavailable: false,
      knownIds: ['a', 'b'],
      completeIds: null,
    },
    selection: over.selection ?? [],
  });
}

/** Пункт по точной подписи. */
function item(items: MenuItem[], label: string): MenuItem {
  const found = items.find((entry) => entry.label === label);
  assert.ok(found !== undefined, `в меню зоны нет пункта «${label}»`);
  return found;
}

const ADD_ALL = t('contextMenu.zoneBulkAddAll');
const REMOVE_ALL = t('contextMenu.zoneBulkRemoveAll');

describe('сторож: массовые команды в меню зоны', () => {
  it('все три зоны получают оба пункта', () => {
    for (const dir of ['parents', 'siblings', 'children'] as const) {
      const items = build(dir);
      assert.equal(item(items, ADD_ALL).disabled, false, `${dir}: «Добавить все» доступен`);
      assert.equal(item(items, REMOVE_ALL).disabled, true, `${dir}: «Удалить все» без выделения`);
    }
  });

  it('подписи — из словаря, actionId не задан', () => {
    const items = build('parents');
    assert.equal(item(items, ADD_ALL).label, t('contextMenu.zoneBulkAddAll'));
    assert.equal(item(items, REMOVE_ALL).label, t('contextMenu.zoneBulkRemoveAll'));
    assert.equal(item(items, ADD_ALL).actionId, undefined, 'у зонной команды нет сочетания');
    assert.equal(item(items, REMOVE_ALL).actionId, undefined, 'у зонной команды нет сочетания');
  });

  it('пустая зона — оба пункта недоступны', () => {
    const items = build('children', {
      bulk: { ...EMPTY_ZONE_BULK, total: 0, viewUnavailable: false },
    });
    assert.equal(item(items, ADD_ALL).disabled, true);
    assert.equal(item(items, REMOVE_ALL).disabled, true);
  });

  it('идёт догрузка — оба пункта недоступны', () => {
    const items = build('children', {
      bulk: {
        total: 120,
        mode: 'view',
        collecting: true,
        viewUnavailable: false,
        knownIds: ['a', 'b'],
        completeIds: null,
      },
      selection: ['a'],
    });
    assert.equal(item(items, ADD_ALL).disabled, true);
    assert.equal(item(items, REMOVE_ALL).disabled, true);
  });

  it('отбор не разрешён или ещё не прогнан — оба пункта недоступны', () => {
    const items = build('children', {
      bulk: {
        total: -1,
        mode: 'view',
        collecting: false,
        viewUnavailable: true,
        knownIds: [],
        completeIds: null,
      },
    });
    assert.equal(item(items, ADD_ALL).disabled, true);
    assert.equal(item(items, REMOVE_ALL).disabled, true);
  });

  it('«Удалить все» доступен только при выделенной мысли этой зоны', () => {
    assert.equal(item(build('parents', { selection: ['a'] }), REMOVE_ALL).disabled, false);
    assert.equal(
      item(build('parents', { selection: ['outside'] }), REMOVE_ALL).disabled,
      true,
      'выделенное вне зоны не делает пункт доступным',
    );
  });

  it('полностью выделенная зона гасит «Добавить все», но оставляет «Удалить все»', () => {
    const complete = build('siblings', {
      bulk: {
        total: 3,
        mode: 'neighbors',
        collecting: false,
        viewUnavailable: false,
        knownIds: [],
        completeIds: ['a', 'b', 'c'],
      },
      selection: ['a', 'b', 'c', 'outside'],
    });
    assert.equal(item(complete, ADD_ALL).disabled, true);
    assert.equal(item(complete, REMOVE_ALL).disabled, false);
  });

  it('существующие пункты зоны не изменились', () => {
    for (const dir of ['parents', 'children'] as const) {
      const items = build(dir);
      assert.equal(item(items, t('contextMenu.addThought')).disabled, undefined, `${dir}: добавить мысль`);
      assert.ok(
        items.some((entry) => entry.submenu !== undefined),
        `${dir}: подменю сортировки на месте`,
      );
    }
    const siblings = build('siblings');
    assert.equal(
      siblings.some((entry) => entry.label === t('contextMenu.addThought')),
      false,
      'у родственников «Добавить мысль» нет',
    );
    assert.ok(siblings.some((entry) => entry.submenu !== undefined), 'сортировка у родственников есть');
  });

  it('при активном отборе подменю сортировки недоступно (поведение не изменилось)', () => {
    const items = build('children', { viewResultActive: true });
    const sort = items.find((entry) => entry.submenu !== undefined);
    assert.ok(sort !== undefined);
    assert.equal(sort.disabled, true);
  });
});
