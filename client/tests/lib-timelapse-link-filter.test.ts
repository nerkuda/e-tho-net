/**
 * Юнит-тесты фильтра типов связей таймлапса (`lib/timelapse/link-filter.ts`,
 * задача 9a50e758, волна 7 приёмки; решение 17 техпроекта aa432b2b).
 *
 * Чистая модель: дефолт «все типы связей», раскрытие подтипов по иерархии
 * `link_types` (L21), нормализация «выбраны все» → `null`, срез истории связей
 * и дневниковых записей (мысли не меняются).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { LinkType, TimelapseHistory } from '@etn/shared';

import {
  allTimelapseLinkTypesFilter,
  expandTimelapseLinkTypeIds,
  filterTimelapseHistoryByLinkTypes,
  isTimelapseLinkFilterActive,
  normalizeTimelapseLinkFilter,
  timelapseLinkFilterSelectionCount,
} from '../src/renderer/lib/timelapse/link-filter.js';

function linkType(id: string, parentId: string | null = null, isRoot = false): LinkType {
  return {
    id,
    name_forward: id,
    name_reverse: id,
    parent_id: parentId,
    is_root: isRoot,
    color: null,
    style: null,
    width: null,
    description: null,
    version: 1,
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-01T00:00:00.000Z',
    created_by: 'u1',
  };
}

const LINK_TYPES: readonly LinkType[] = [
  linkType('root', null, true),
  linkType('parent', 'root'),
  linkType('child', 'parent'),
  linkType('grandchild', 'child'),
  linkType('other', 'root'),
];

function historyOf(): TimelapseHistory {
  return {
    thoughts: [
      ['a', 1, 2, 3, true, false],
      ['b', 2, 2, 2, true, false],
    ],
    links: [
      ['l-parent', 'a', 'b', 4, 4, true, false, 'parent', null, null, null],
      ['l-child', 'a', 'b', 5, 5, true, false, 'child', null, null, null],
      ['l-other', 'a', 'b', 6, 6, true, false, 'other', null, null, null],
      ['l-structural', 'a', 'b', 7, 7, true, false, null, null, null, null],
    ],
    diary: [
      ['d-a', 'a', 8, 9],
      ['d-parent', 'l-parent', 9, 10],
      ['d-child', 'l-child', 10, 11],
      ['d-other', 'l-other', 11, 12],
      ['d-structural', 'l-structural', 12, 13],
    ],
  };
}

describe('timelapse link-filter: дефолт и нормализация', () => {
  it('дефолт таймлапса — все типы связей плюс структурные', () => {
    assert.deepEqual(allTimelapseLinkTypesFilter(LINK_TYPES), {
      include_structural: true,
      type_ids: ['parent', 'child', 'grandchild', 'other'],
    });
    assert.deepEqual(allTimelapseLinkTypesFilter([linkType('root', null, true)]), {
      include_structural: true,
    });
  });

  it('выбранный родитель раскрывается вместе со всеми потомками (L21)', () => {
    const expanded = expandTimelapseLinkTypeIds(LINK_TYPES, ['parent']);
    assert.deepEqual([...expanded].sort(), ['child', 'grandchild', 'parent']);
    assert.deepEqual(
      [...expandTimelapseLinkTypeIds(LINK_TYPES, ['other'])],
      ['other'],
      'выбор листа не тянет соседей',
    );
  });

  it('«выбраны все типы» и пустой набор нормализуются в null', () => {
    assert.equal(normalizeTimelapseLinkFilter(null, LINK_TYPES), null);
    assert.equal(normalizeTimelapseLinkFilter(undefined, LINK_TYPES), null);
    assert.equal(normalizeTimelapseLinkFilter({}, LINK_TYPES), null);
    assert.equal(
      normalizeTimelapseLinkFilter({ type_ids: [], include_structural: false }, LINK_TYPES),
      null,
    );
    assert.equal(
      normalizeTimelapseLinkFilter(allTimelapseLinkTypesFilter(LINK_TYPES), LINK_TYPES),
      null,
      'все типы + структурные — дефолт таймлапса',
    );
    assert.equal(
      normalizeTimelapseLinkFilter(
        { type_ids: ['parent', 'other'], include_structural: true },
        LINK_TYPES,
      ),
      null,
      'родитель покрывает своих потомков, other — соседа; вместе со структурными это все виды связей',
    );
  });

  it('частичный фильтр сохраняется, дубли и пустые id убираются', () => {
    assert.deepEqual(
      normalizeTimelapseLinkFilter({ type_ids: ['other', '', 'other'], include_structural: true }, LINK_TYPES),
      { include_structural: true, type_ids: ['other'] },
    );
    assert.deepEqual(
      normalizeTimelapseLinkFilter({ include_structural: true }, LINK_TYPES),
      { include_structural: true },
    );
    assert.deepEqual(
      normalizeTimelapseLinkFilter({ type_ids: ['parent'], include_structural: false }, LINK_TYPES),
      { include_structural: false, type_ids: ['parent'] },
    );
  });

  it('активность и счётчик выбранных источников', () => {
    assert.equal(isTimelapseLinkFilterActive(null), false);
    assert.equal(isTimelapseLinkFilterActive({}), false);
    assert.equal(isTimelapseLinkFilterActive({ include_structural: true }), true);
    assert.equal(isTimelapseLinkFilterActive({ type_ids: ['parent'] }), true);
    assert.equal(timelapseLinkFilterSelectionCount(null), 0);
    assert.equal(timelapseLinkFilterSelectionCount({ type_ids: ['parent', 'other'] }), 2);
    assert.equal(
      timelapseLinkFilterSelectionCount({ type_ids: ['parent'], include_structural: true }),
      2,
      'структурная строка считается отдельным источником',
    );
  });
});

describe('timelapse link-filter: срез истории', () => {
  it('без фильтра история не меняется', () => {
    const history = historyOf();
    assert.equal(filterTimelapseHistoryByLinkTypes(history, null, LINK_TYPES), history);
  });

  it('скрытые типы связей не попадают в links; их дневниковые записи уходят, мысли остаются', () => {
    const history = historyOf();
    const filtered = filterTimelapseHistoryByLinkTypes(
      history,
      { type_ids: ['parent'], include_structural: false },
      LINK_TYPES,
    );
    assert.deepEqual(
      filtered.links.map((row) => row[0]),
      ['l-parent', 'l-child'],
      'родитель раскрывается потомком; «other» и структурные скрыты',
    );
    assert.deepEqual(
      filtered.diary.map((row) => row[0]),
      ['d-a', 'd-parent', 'd-child'],
      'запись мысли остаётся, записи скрытых связей уходят',
    );
    assert.equal(filtered.thoughts, history.thoughts, 'мысли срез не трогает');
  });

  it('структурные связи включаются флагом include_structural', () => {
    const filtered = filterTimelapseHistoryByLinkTypes(
      historyOf(),
      { include_structural: true },
      LINK_TYPES,
    );
    assert.deepEqual(
      filtered.links.map((row) => row[0]),
      ['l-structural'],
    );
    assert.deepEqual(
      filtered.diary.map((row) => row[0]),
      ['d-a', 'd-structural'],
    );
  });

  it('если ни одна связь не скрыта — возвращается та же история', () => {
    const history = historyOf();
    assert.equal(
      filterTimelapseHistoryByLinkTypes(
        history,
        { type_ids: ['parent', 'other'], include_structural: true },
        LINK_TYPES,
      ),
      history,
    );
  });
});
