/**
 * Юнит-тесты условия «мысль в иерархии выбранной мысли по всем типам связей»
 * (`lib/timelapse/filter-condition.ts`, задача 9a50e758, волна 7 приёмки;
 * решение 17 техпроекта aa432b2b).
 *
 * Условие строится в wire-AST профиля `thoughts` и читается обратно общей
 * моделью редактора (`parseFilterAstState`) — своего конвертера у панели нет.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FILTER_AST_VERSION } from '@etn/shared';

import {
  parseFilterAstState,
  type FilterTreeLeaf,
} from '../src/renderer/lib/filter-builder.js';
import {
  timelapseHierarchyFilter,
  timelapseHierarchyLeaf,
} from '../src/renderer/lib/timelapse/filter-condition.js';

describe('timelapse filter-condition: иерархия выбранной мысли', () => {
  it('лист: id в иерархии по всем связям со снапшотом имени', () => {
    assert.deepEqual(timelapseHierarchyLeaf('t-1', 'Мысль'), {
      entity: { kind: 'id' },
      operator: 'in_hierarchy',
      mode: 'all_links',
      value: ['t-1'],
      labels: { value: 'Мысль', values: { 't-1': 'Мысль' } },
    });
    assert.deepEqual(timelapseHierarchyLeaf('t-2'), {
      entity: { kind: 'id' },
      operator: 'in_hierarchy',
      mode: 'all_links',
      value: ['t-2'],
    });
    assert.equal(
      timelapseHierarchyLeaf('t-3', '   ').labels,
      undefined,
      'пустое имя не пишем в снапшот',
    );
  });

  it('определение — корневая группа И из одного листа', () => {
    assert.deepEqual(timelapseHierarchyFilter('t-1', 'Мысль'), {
      version: FILTER_AST_VERSION,
      filter: {
        op: 'and',
        children: [timelapseHierarchyLeaf('t-1', 'Мысль')],
      },
    });
  });

  it('общий парсер читает условие в дерево редактора', () => {
    const state = parseFilterAstState(timelapseHierarchyFilter('t-1', 'Мысль'), {
      profile: 'thoughts',
    });
    assert.equal(state.tree?.kind, 'group');
    const group = state.tree;
    assert.ok(group !== null && group.kind === 'group');
    assert.equal(group.op, 'and');
    assert.equal(group.children.length, 1);
    const leaf = group.children[0] as FilterTreeLeaf;
    assert.equal(leaf.kind, 'leaf');
    assert.deepEqual(leaf.entity, { kind: 'id' });
    assert.equal(leaf.operator, 'in_hierarchy');
    assert.equal(leaf.mode, 'all_links');
    assert.deepEqual(leaf.value, { kind: 'list', items: ['t-1'] });
    assert.deepEqual(leaf.labels, { value: 'Мысль', values: { 't-1': 'Мысль' } });
    assert.deepEqual(state.sortKeys, [], 'сортировки у условия таймлапса нет');
  });
});
