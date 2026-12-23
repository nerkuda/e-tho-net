/**
 * Дерево условий — roving-каретка по строкам (стандарт 6136196f, задача
 * 9ccc567b; уточнение b0be323e от 2026-12-09).
 *
 * Контракт:
 *  • дерево — ОДНА остановка Tab: `.ft` и контролы строк вне Tab-обхода,
 *    `tabindex=0` ровно у одной строки `.ft-item` (без каретки — у первой);
 *  • ход по строкам и Home/End — правила общего ядра через фасад списка
 *    (`lib/ui/list.ts`), своего разбора стрелок дерево не заводит; команды
 *    переноса `Alt+↑/↓/←/→` не меняются;
 *  • Enter/Space на строке — вход в неё: фокус в первый фокусируемый контрол
 *    строки; Tab из контрола идёт по контролам ЭТОЙ строки (включая фразу
 *    диагностики) и только с последнего покидает дерево;
 *  • DOM-фокус и каретка (`is-current`) согласованы.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`), как у
 * `filter-tree-drag.test.ts`.
 */

import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

import type { LinkType, NetworkProperty } from '@etn/shared';

import * as keymap from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    // Шим ведёт `activeElement` по согласию теста: проверяем согласованность
    // каретки и DOM-фокуса.
    activeElementTracking: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = ShimElement;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['setTimeout'] = () => 1;
  win['clearTimeout'] = () => undefined;
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
  win['matchMedia'] = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
}

const CITY = {
  id: 'p-city',
  name: 'Город',
  value_type: 'text',
  config: { options: ['Москва'], multiple: false },
  description: null,
  created_at: '',
  updated_at: '',
} as unknown as NetworkProperty;

const DATE = {
  id: 'p-date',
  name: 'Дата',
  value_type: 'date',
  config: null,
  description: null,
  created_at: '',
  updated_at: '',
} as unknown as NetworkProperty;

const LINK_TYPE = {
  id: 'lt-1',
  name_forward: 'Место покупки',
  name_reverse: 'Покупки здесь',
} as unknown as LinkType;

const DATA = {
  registry: new Map<string, NetworkProperty>([
    [CITY.id, CITY],
    [DATE.id, DATE],
  ]),
  linkTypes: [LINK_TYPE],
};

let builder: any;
let leafOf: (entity: Record<string, unknown>) => any = () => null;

before(async () => {
  installShim();
  builder = await import('../src/renderer/lib/filter-builder.js');
  leafOf = (entity) => builder.defaultFilterTreeLeaf(entity as any);
});

beforeEach(() => keymap.keymapInternals.reset());

/** Все элементы с точным классом. */
function exact(root: ShimElement, cls: string): ShimElement[] {
  return root.findAll((node) => node.classList.contains(cls));
}

/** Строка `.ft-item` по ключу пути. */
function itemAt(root: ShimElement, path: string): ShimElement {
  const found = exact(root, 'ft-item').find((node) => node.dataset['path'] === path);
  assert.ok(found !== undefined, `есть строка с путём ${path}`);
  return found;
}

/** Класс контрола строки (для последовательности Tab). */
function controlClass(node: ShimElement): string {
  for (const cls of ['ft-row__what', 'ft-row__op', 'ft-row__remove', 'ft-issue__text']) {
    if (node.classList.contains(cls)) return cls;
  }
  return node.className;
}

/** Отправить клавишу через общеклиентский диспетчер; вернуть «обработано». */
function press(target: ShimElement, key: string, modifiers: Record<string, boolean> = {}): boolean {
  return keymap.dispatchKeyEvent({
    key,
    target,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent);
}

/** Ввести фокус в дерево на строке (push контекстов обоих видов). */
function focusRow(root: ShimElement, item: ShimElement): void {
  (item as any).focus();
  root.emit('focusin', { target: item });
}

function active(): ShimElement | null {
  return ((globalThis as any).document.activeElement ?? null) as ShimElement | null;
}

describe('дерево условий: roving-каретка (6136196f, задача 9ccc567b)', () => {
  it('дерево — одна остановка Tab; без каретки стоп у первой строки', async () => {
    const mod = await import('../src/renderer/lib/filter-tree.js');
    const state = builder.defaultFilterCriteriaState();
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [
        leafOf({ kind: 'property', property_id: CITY.id }),
        leafOf({ kind: 'property', property_id: DATE.id }),
      ],
    };
    const tree = mod.buildFilterTree({ profile: 'thoughts', getState: () => state, data: DATA });
    try {
      const root = tree.root as unknown as ShimElement;
      assert.equal(root.tabIndex, -1, 'корень дерева вне Tab-обхода');
      const items = exact(root, 'ft-item');
      assert.equal(items.length, 2, 'две строки условий');
      const stops = items.filter((item) => item.tabIndex === 0);
      assert.equal(stops.length, 1, 'ровно одна строка — остановка Tab');
      assert.ok(stops[0] === items[0], 'без каретки остановка — первая строка');
      assert.equal(items[1]!.tabIndex, -1, 'вторая строка вне Tab-обхода');
      for (const item of items) {
        for (const control of item.findAll(
          (node) => node.classList.contains('ft-row__what') || node.classList.contains('ft-row__op'),
        )) {
          assert.equal(control.tabIndex, -1, 'контролы строки выведены из Tab-обхода');
        }
      }
    } finally {
      tree.destroy();
    }
  });

  it('стрелки ходят по строкам, Alt+↑/↓ по-прежнему переносят узел', async () => {
    const mod = await import('../src/renderer/lib/filter-tree.js');
    const state = builder.defaultFilterCriteriaState();
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [
        leafOf({ kind: 'property', property_id: CITY.id }),
        leafOf({ kind: 'property', property_id: DATE.id }),
      ],
    };
    const tree = mod.buildFilterTree({ profile: 'thoughts', getState: () => state, data: DATA });
    try {
      const root = tree.root as unknown as ShimElement;
      const first = itemAt(root, '0');
      const second = itemAt(root, '1');
      focusRow(root, first);
      assert.equal(first.classList.contains('is-current'), true, 'каретка встала на первую строку');

      assert.equal(press(first, 'ArrowDown'), true, 'ArrowDown обработан навигацией списка');
      assert.ok(active() === second, 'DOM-фокус перешёл на вторую строку');
      assert.equal(second.tabIndex, 0, 'Tab-стоп переехал вместе с кареткой');
      assert.equal(first.tabIndex, -1, 'прежняя строка выведена из Tab-обхода');
      assert.equal(second.classList.contains('is-current'), true, 'каретка и фокус согласованы');

      assert.equal(press(second, 'ArrowUp'), true, 'ArrowUp обработан');
      assert.ok(active() === first, 'фокус вернулся на первую строку');

      // Перенос — только с Alt: обычная стрелка модель не меняет.
      assert.deepEqual(
        state.tree.children.map((node: any) => node.entity.property_id),
        [CITY.id, DATE.id],
        'ход по строкам не меняет порядок модели',
      );
      assert.equal(press(first, 'ArrowDown', { altKey: true }), true, 'Alt+↓ — команда переноса');
      assert.deepEqual(
        state.tree.children.map((node: any) => node.entity.property_id),
        [DATE.id, CITY.id],
        'Alt+↓ переставил условие, а не курсор',
      );
    } finally {
      tree.destroy();
    }
  });

  it('Enter на строке входит в первый контрол строки; фраза диагностики достижима Tab', async () => {
    const mod = await import('../src/renderer/lib/filter-tree.js');
    const state = builder.defaultFilterCriteriaState();
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [leafOf({ kind: 'property', property_id: CITY.id })],
    };
    const fixes: string[] = [];
    const tree = mod.buildFilterTree({
      profile: 'thoughts',
      getState: () => state,
      data: DATA,
      issues: () => [
        {
          severity: 'error',
          source: 'constructor',
          code: 'condition_without_value',
          path: 'filter.children[0]',
          message: 'Условию нужно значение',
        } as any,
      ],
      onFixPath: (path: string) => fixes.push(path),
    });
    try {
      const root = tree.root as unknown as ShimElement;
      const item = itemAt(root, '0');
      focusRow(root, item);

      assert.equal(press(item, 'Enter'), true, 'Enter на строке обработан списком');
      const what = item.findAll((node) => node.classList.contains('ft-row__what'))[0];
      assert.ok(what !== undefined, 'кнопка «Что» есть в строке');
      assert.ok(active() === what, 'Enter перевёл фокус в первый контрол строки');
      assert.equal(item.classList.contains('is-current'), true, 'каретка осталась на строке');

      // Tab из контрола идёт по контролам этой же строки: опа → удаление →
      // фраза диагностики, затем клавиша уходит платформе (событие не гасим).
      const seen: string[] = [];
      let current = what;
      for (let step = 0; step < 6; step += 1) {
        const handled = press(current, 'Tab');
        if (!handled) break;
        const next = active();
        assert.ok(next !== null, 'Tab внутри строки переводит фокус');
        seen.push(controlClass(next!));
        current = next!;
      }
      assert.deepEqual(
        seen,
        ['ft-row__op', 'ft-row__remove', 'ft-issue__text'],
        'Tab обходит контролы строки, включая фразу диагностики',
      );
      assert.ok(
        active() === current,
        'с последнего контрола Tab покидает дерево, а не ходит по кругу',
      );
      const issueText = active();
      assert.equal(issueText!.tabIndex, -1, 'фраза диагностики — не отдельная остановка Tab');

      // Сам переход по фразе — прежний обработчик элемента (Enter/Space).
      let fixed = false;
      const issue = item;
      const text = issue.findAll((node) => node.classList.contains('ft-issue__text'))[0];
      assert.ok(text !== undefined, 'фраза диагностики построена');
      text!.emit('keydown', {
        key: 'Enter',
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      fixed = fixes.length > 0;
      assert.equal(fixed, true, 'Enter на фразе исполняет переход к строке');
    } finally {
      tree.destroy();
    }
  });

  it('destroy снимает оба клавиатурных контекста дерева', async () => {
    const mod = await import('../src/renderer/lib/filter-tree.js');
    const state = builder.defaultFilterCriteriaState();
    state.tree = {
      kind: 'group',
      op: 'and',
      children: [leafOf({ kind: 'property', property_id: CITY.id })],
    };
    const tree = mod.buildFilterTree({ profile: 'thoughts', getState: () => state, data: DATA });
    const ids = keymap.keymapInternals.contextIds();
    assert.ok(
      ids.some((id) => id.startsWith(mod.FILTER_TREE_KEY_CONTEXT_ID)),
      'контекст дерева объявлен',
    );
    assert.ok(
      ids.some((id) => id.startsWith('ui-list-')),
      'контекст roving-списка объявлен',
    );
    tree.destroy();
    assert.deepEqual(
      keymap.keymapInternals.contextIds().filter(
        (id) => id.startsWith(mod.FILTER_TREE_KEY_CONTEXT_ID) || id.startsWith('ui-list-'),
      ),
      [],
      'destroy снимает контексты дерева и списка',
    );
  });
});
