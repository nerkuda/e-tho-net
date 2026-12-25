/**
 * Юнит-тесты живого режима таймлапса (`lib/timelapse/live.ts`, волна 4 ТП
 * aa432b2b, задача ff013396; требования 60dba1e2, 7dcb8bf1, a6646f0f).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent, TimelapseHistory } from '@etn/shared';

import { applyTimelapseLiveEvent } from '../src/renderer/lib/timelapse/live.js';

function at(year: number, month: number, day: number, hour = 0): number {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
}

const JAN1 = at(2026, 1, 1);
const JAN2 = at(2026, 1, 2);

/** Минимальный конверт события для редьюсера. */
function event<T>(
  type: string,
  data: T,
  ts = '2026-01-02T00:00:00.000Z',
): AnyRealtimeEvent {
  return {
    type,
    seq: 1,
    ts,
    network_id: 'net',
    data,
  } as unknown as AnyRealtimeEvent;
}

function baseHistory(): TimelapseHistory {
  return {
    thoughts: [
      ['a', JAN1, JAN1, JAN1, true, false],
      ['b', JAN1, JAN1, JAN1, true, false],
    ],
    links: [['l', 'a', 'b', JAN1, JAN1, true, false, null, null, null, null]],
    diary: [['d', 'a', JAN2, at(2026, 1, 2, 12)]],
  };
}

describe('thought events', () => {
  it('thought.created добавляет мысль (и связь из события), снимок не мутируется', () => {
    const history = baseHistory();
    const updated = applyTimelapseLiveEvent(
      history,
      event('thought.created', {
        thought: {
          id: 'c',
          title: 'C',
          created_at_ms: JAN2,
          updated_at_ms: at(2026, 1, 2, 10),
          active: true,
          marked_for_deletion: false,
        },
        link: {
          id: 'lc',
          source_id: 'a',
          target_id: 'c',
          created_at_ms: JAN2,
          updated_at_ms: JAN2,
          active: true,
          marked_for_deletion: false,
        },
      }),
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.resync, false);
    assert.equal(updated.rangeAffected, true);
    assert.equal(updated.history.thoughts.length, 3);
    assert.deepEqual(updated.history.thoughts[2], [
      'c',
      JAN2,
      at(2026, 1, 2, 10),
      at(2026, 1, 2, 10),
      true,
      false,
    ]);
    assert.equal(updated.history.links.length, 2);
    assert.equal(history.thoughts.length, 2, 'исходный снимок не мутирован');
    // Дубликат игнорируется.
    const duplicate = applyTimelapseLiveEvent(
      updated.history,
      event('thought.created', {
        thought: { id: 'c', created_at_ms: JAN2, active: true, marked_for_deletion: false },
      }),
    );
    assert.equal(duplicate.changed, false);
  });

  it('thought.updated: актуальность/корзина двигают actuality_changed_at, правка содержимого — content_changed_at', () => {
    const history = baseHistory();
    const titleUpdated = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { title: 'Новое имя' },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 15),
      }),
    );
    assert.equal(titleUpdated.changed, true);
    assert.equal(titleUpdated.resync, false);
    assert.deepEqual(titleUpdated.history.thoughts[0], [
      'a',
      JAN1,
      at(2026, 1, 2, 15),
      JAN1,
      true,
      false,
    ]);

    const trashed = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { marked_for_deletion: true },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 16),
      }),
    );
    assert.deepEqual(trashed.history.thoughts[0], [
      'a',
      JAN1,
      JAN1,
      at(2026, 1, 2, 16),
      true,
      true,
    ]);

    const inactive = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'b',
        changes: { active: false },
        version: 2,
        updated_at: '2026-01-02T17:00:00.000Z',
      }),
    );
    assert.equal(inactive.history.thoughts[1]![4], false);
    assert.equal(inactive.history.thoughts[1]![3], Date.parse('2026-01-02T17:00:00.000Z'));
  });

  it('thought.updated: синонимы двигают content_changed_at (как на сервере)', () => {
    const history = baseHistory();
    const updated = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { synonyms: ['новый синоним'] },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 15),
      }),
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.resync, false);
    assert.deepEqual(updated.history.thoughts[0], [
      'a',
      JAN1,
      at(2026, 1, 2, 15),
      JAN1,
      true,
      false,
    ]);
  });

  it('thought.updated: смена типа двигает content_changed_at (как на сервере)', () => {
    const history = baseHistory();
    const updated = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { type_id: 'type-2' },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 15),
      }),
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.history.thoughts[0]![2], at(2026, 1, 2, 15));
    assert.equal(updated.history.thoughts[0]![3], JAN1);
  });

  it('thought.updated: визуальные поля (иконка, цвета, шрифт) содержимое не двигают — unchanged', () => {
    const history = baseHistory();
    const visual = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: {
          icon: '😀',
          icon_kind: 'emoji',
          icon_color: '#ff5500',
          icon_attachment_id: null,
          fg_color: '#111111',
          bg_color: '#eeeeee',
          font_bold: true,
          font_italic: true,
          font_underline: false,
          font_strike: false,
        },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 15),
      }),
    );
    assert.equal(visual.changed, false);
    assert.equal(visual.resync, false);
    assert.equal(visual.history, history, 'снимок не меняется и не копируется');
    assert.deepEqual(visual.history.thoughts[0], ['a', JAN1, JAN1, JAN1, true, false]);
    assert.deepEqual(visual.visualThoughtIds, ['a'], 'визуал — движок перечитывает детали');
  });

  it('ревизия 6: правка названия/типа даёт changed и visualThoughtIds; актуальность — без них', () => {
    const history = baseHistory();
    const renamed = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { title: 'Новое имя', type_id: 'type-2' },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 15),
      }),
    );
    assert.equal(renamed.changed, true);
    assert.deepEqual(renamed.visualThoughtIds, ['a']);
    assert.deepEqual(renamed.history.thoughts[0], [
      'a',
      JAN1,
      at(2026, 1, 2, 15),
      JAN1,
      true,
      false,
    ]);
    const deactivated = applyTimelapseLiveEvent(
      history,
      event('thought.updated', {
        id: 'a',
        changes: { active: false },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 16),
      }),
    );
    assert.equal(deactivated.changed, true);
    assert.equal(deactivated.visualThoughtIds, undefined, 'актуальность ведёт проекция, не кэш деталей');
  });

  it('thought.updated: смена родителя или неизвестная мысль требует перезагрузки', () => {
    const history = baseHistory();
    const parent = applyTimelapseLiveEvent(
      history,
      event('thought.updated', { id: 'a', changes: { parent_id: 'p' }, version: 2 }),
    );
    assert.equal(parent.resync, true);
    assert.equal(parent.changed, true);
    const unknown = applyTimelapseLiveEvent(
      history,
      event('thought.updated', { id: 'ghost', changes: { title: 'x' }, version: 2 }),
    );
    assert.equal(unknown.resync, true);
    assert.equal(unknown.changed, false);
  });

  it('thought.deleted убирает мысль, её связи и записи дневника', () => {
    const history = baseHistory();
    const result = applyTimelapseLiveEvent(history, event('thought.deleted', { id: 'b' }));
    assert.equal(result.changed, true);
    assert.equal(result.resync, false);
    assert.deepEqual(result.history.thoughts.map((row) => row[0]), ['a']);
    assert.equal(result.history.links.length, 0);
    assert.equal(result.history.diary.length, 1, 'дневник мысли a остаётся');
    assert.equal(applyTimelapseLiveEvent(history, event('thought.deleted', { id: 'ghost' })).changed, false);
  });
});

describe('link events', () => {
  it('link.created добавляет связь; связь с неизвестным концом — resync', () => {
    const history = baseHistory();
    const added = applyTimelapseLiveEvent(
      history,
      event('link.created', {
        link: {
          id: 'l2',
          source_id: 'a',
          target_id: 'b',
          created_at_ms: JAN2,
          updated_at_ms: JAN2,
          active: true,
          marked_for_deletion: false,
        },
      }),
    );
    assert.equal(added.changed, true);
    assert.equal(added.history.links.length, 2);
    assert.deepEqual(added.history.links[1], [
      'l2',
      'a',
      'b',
      JAN2,
      JAN2,
      true,
      false,
      null,
      null,
      null,
      null,
    ]);

    const unknownEndpoint = applyTimelapseLiveEvent(
      history,
      event('link.created', {
        link: { id: 'l3', source_id: 'a', target_id: 'ghost', created_at_ms: JAN2 },
      }),
    );
    assert.equal(unknownEndpoint.changed, false);
    assert.equal(unknownEndpoint.resync, true);
  });

  it('link.updated меняет актуальность/корзину; смена концов — resync', () => {
    const history = baseHistory();
    const trashed = applyTimelapseLiveEvent(
      history,
      event('link.updated', {
        id: 'l',
        changes: { marked_for_deletion: true },
        version: 2,
        updated_at_ms: at(2026, 1, 2, 18),
      }),
    );
    assert.equal(trashed.changed, true);
    assert.equal(trashed.resync, false);
    assert.deepEqual(trashed.history.links[0], [
      'l',
      'a',
      'b',
      JAN1,
      at(2026, 1, 2, 18),
      true,
      true,
      null,
      null,
      null,
      null,
    ]);

    const endpoints = applyTimelapseLiveEvent(
      history,
      event('link.updated', { id: 'l', changes: { target_id: 'a' }, version: 2 }),
    );
    assert.equal(endpoints.resync, true);
    const unknown = applyTimelapseLiveEvent(
      history,
      event('link.updated', { id: 'ghost', changes: { active: false }, version: 2 }),
    );
    assert.equal(unknown.resync, true);
    assert.equal(unknown.changed, false);
  });

  it('link.updated переносит визуальные свойства связи (тип, цвет, стиль, толщина)', () => {
    const history = baseHistory();
    const updated = applyTimelapseLiveEvent(
      history,
      event('link.updated', {
        id: 'l',
        changes: { type_id: 't1', color: '#ff0000', style: 'dashed', width: 3 },
        version: 2,
        updated_at_ms: JAN2,
      }),
    );
    assert.deepEqual(updated.history.links[0]?.slice(7), ['t1', '#ff0000', 'dashed', 3]);
    const cleared = applyTimelapseLiveEvent(
      updated.history,
      event('link.updated', {
        id: 'l',
        changes: { color: null, width: null },
        version: 3,
        updated_at_ms: JAN2,
      }),
    );
    assert.deepEqual(cleared.history.links[0]?.slice(7), ['t1', null, 'dashed', null]);
  });

  it('link.deleted убирает связь и её дневник', () => {
    const history = baseHistory();
    history.diary.push(['dl', 'l', JAN2, JAN2]);
    const result = applyTimelapseLiveEvent(history, event('link.deleted', { id: 'l' }));
    assert.equal(result.changed, true);
    assert.equal(result.history.links.length, 0);
    assert.deepEqual(result.history.diary.map((row) => row[0]), ['d']);
  });
});

describe('comment events', () => {
  it('comment.created: хронологическая запись даёт строки по целям (мысль и связь)', () => {
    const history = baseHistory();
    const result = applyTimelapseLiveEvent(
      history,
      event('comment.created', {
        comment: {
          id: 'c1',
          kind: 'chronological',
          valid_from: new Date(at(2026, 1, 2, 8)).toISOString(),
          valid_to: new Date(at(2026, 1, 2, 9)).toISOString(),
          targets: [
            { owner_type: 'thought', owner_id: 'b' },
            { owner_type: 'link', owner_id: 'l' },
          ],
        },
      }),
    );
    assert.equal(result.changed, true);
    assert.equal(result.history.diary.length, 3);
    const rows = result.history.diary.filter((row) => row[0] === 'c1');
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], ['c1', 'b', at(2026, 1, 2, 8), at(2026, 1, 2, 9)]);
    assert.deepEqual(rows[1], ['c1', 'l', at(2026, 1, 2, 8), at(2026, 1, 2, 9)]);
  });

  it('comment.created: пустой valid_to даёт запись-момент', () => {
    const history = baseHistory();
    const result = applyTimelapseLiveEvent(
      history,
      event('comment.created', {
        comment: {
          id: 'c2',
          kind: 'chronological',
          valid_from: '2026-01-02T10:00:00.000Z',
          valid_to: null,
          targets: [{ owner_type: 'thought', owner_id: 'b' }],
        },
      }),
    );
    const from = Date.parse('2026-01-02T10:00:00.000Z');
    assert.deepEqual(result.history.diary.find((row) => row[0] === 'c2'), ['c2', 'b', from, from]);
  });

  it('comment.updated перестраивает строки при смене периода/целей; comment.deleted удаляет', () => {
    const history = baseHistory();
    const moved = applyTimelapseLiveEvent(
      history,
      event('comment.updated', {
        id: 'd',
        owner_id: 'a',
        owner_type: 'thought',
        kind: 'chronological',
        version: 2,
        changes: { valid_from: '2026-01-03T00:00:00.000Z', valid_to: null },
      }),
    );
    assert.equal(moved.changed, true);
    const from = Date.parse('2026-01-03T00:00:00.000Z');
    assert.deepEqual(moved.history.diary.find((row) => row[0] === 'd'), ['d', 'a', from, from]);

    const retargeted = applyTimelapseLiveEvent(
      history,
      event('comment.updated', {
        id: 'd',
        owner_id: 'a',
        owner_type: 'thought',
        kind: 'chronological',
        version: 2,
        changes: { targets: [{ owner_type: 'link', owner_id: 'l' }] },
      }),
    );
    assert.deepEqual(
      retargeted.history.diary.filter((row) => row[0] === 'd').map((row) => row[1]),
      ['l'],
    );

    const noop = applyTimelapseLiveEvent(
      history,
      event('comment.updated', {
        id: 'd',
        owner_id: 'a',
        owner_type: 'thought',
        kind: 'chronological',
        version: 2,
        changes: { body_md: 'текст' },
      }),
    );
    assert.equal(noop.changed, false);

    const deleted = applyTimelapseLiveEvent(
      history,
      event('comment.deleted', { owner_type: 'thought', owner_id: 'a', id: 'd' }),
    );
    assert.equal(deleted.changed, true);
    assert.equal(deleted.history.diary.some((row) => row[0] === 'd'), false);
    assert.deepEqual(
      deleted.history.thoughts[0],
      ['a', JAN1, JAN1, JAN1, true, false],
      'удаление хронологической записи не двигает дату содержимого',
    );
    const unknownOwner = applyTimelapseLiveEvent(
      history,
      event('comment.deleted', { id: 'ghost', owner_id: 'ghost', owner_type: 'thought' }),
    );
    assert.equal(unknownOwner.changed, false);
    assert.equal(unknownOwner.resync, true);
  });

  it('comment.created: постоянный комментарий двигает content_changed_at, хронологический — нет', () => {
    const history = baseHistory();
    const permanent = applyTimelapseLiveEvent(
      history,
      event(
        'comment.created',
        {
          comment: {
            id: 'p1',
            kind: 'permanent',
            valid_from: '2026-01-02T11:30:00.000Z',
            valid_to: null,
            targets: [{ owner_type: 'thought', owner_id: 'a' }],
          },
        },
        '2026-01-02T11:30:00.000Z',
      ),
    );
    assert.equal(permanent.changed, true);
    assert.equal(permanent.resync, false);
    assert.deepEqual(permanent.history.thoughts[0], [
      'a',
      JAN1,
      Date.parse('2026-01-02T11:30:00.000Z'),
      JAN1,
      true,
      false,
    ]);
    assert.equal(permanent.history.diary.length, 1, 'дневник не затронут');

    const chronological = applyTimelapseLiveEvent(
      history,
      event(
        'comment.created',
        {
          comment: {
            id: 'c3',
            kind: 'chronological',
            valid_from: '2026-01-02T12:00:00.000Z',
            valid_to: null,
            targets: [{ owner_type: 'thought', owner_id: 'b' }],
          },
        },
        '2026-01-02T12:00:00.000Z',
      ),
    );
    assert.equal(chronological.changed, true, 'дневник получает строку');
    assert.deepEqual(
      chronological.history.thoughts[1],
      ['b', JAN1, JAN1, JAN1, true, false],
      'хронологическая запись не двигает content_changed_at',
    );
    assert.deepEqual(
      chronological.history.diary.find((row) => row[0] === 'c3'),
      ['c3', 'b', Date.parse('2026-01-02T12:00:00.000Z'), Date.parse('2026-01-02T12:00:00.000Z')],
    );
  });

  it('comment.updated/comment.deleted постоянного комментария двигают content_changed_at', () => {
    const history = baseHistory();
    const edited = applyTimelapseLiveEvent(
      history,
      event(
        'comment.updated',
        {
          id: 'p1',
          owner_id: 'a',
          owner_type: 'thought',
          kind: 'permanent',
          version: 2,
          changes: { body_md: 'новый текст' },
        },
        '2026-01-02T13:00:00.000Z',
      ),
    );
    assert.equal(edited.changed, true);
    assert.equal(edited.history.thoughts[0]![2], Date.parse('2026-01-02T13:00:00.000Z'));
    assert.equal(edited.history.thoughts[0]![3], JAN1);

    const deleted = applyTimelapseLiveEvent(
      history,
      event(
        'comment.deleted',
        { owner_type: 'thought', owner_id: 'a', id: 'p1' },
        '2026-01-02T14:00:00.000Z',
      ),
    );
    assert.equal(deleted.changed, true);
    assert.equal(deleted.history.thoughts[0]![2], Date.parse('2026-01-02T14:00:00.000Z'));
    assert.equal(deleted.history.thoughts[0]![3], JAN1);
    assert.equal(deleted.history.diary.length, 1, 'дневник не затронут');

    const linkPermanent = applyTimelapseLiveEvent(
      history,
      event('comment.created', {
        comment: {
          id: 'pl',
          kind: 'permanent',
          valid_from: '2026-01-02T15:00:00.000Z',
          targets: [{ owner_type: 'link', owner_id: 'l' }],
        },
      }),
    );
    assert.equal(linkPermanent.changed, false, 'в истории связи даты содержимого нет');
  });
});

describe('property-value events', () => {
  it('property-value.set/delete двигают content_changed_at мысли', () => {
    const history = baseHistory();
    const setTs = '2026-01-02T10:15:00.000Z';
    const set = applyTimelapseLiveEvent(
      history,
      event(
        'property-value.set',
        { owner_type: 'thought', owner_id: 'a', property_id: 'p', value: 'значение' },
        setTs,
      ),
    );
    assert.equal(set.changed, true);
    assert.equal(set.resync, false);
    assert.deepEqual(set.history.thoughts[0], [
      'a',
      JAN1,
      Date.parse(setTs),
      JAN1,
      true,
      false,
    ]);

    const deleteTs = '2026-01-02T10:45:00.000Z';
    const deleted = applyTimelapseLiveEvent(
      history,
      event(
        'property-value.deleted',
        { owner_type: 'thought', owner_id: 'a', property_id: 'p' },
        deleteTs,
      ),
    );
    assert.equal(deleted.changed, true);
    assert.equal(deleted.history.thoughts[0]![2], Date.parse(deleteTs));
    assert.equal(deleted.history.thoughts[0]![3], JAN1);
  });

  it('property-value.* связи не меняет историю (у связи нет даты содержимого); неизвестная мысль — resync', () => {
    const history = baseHistory();
    const link = applyTimelapseLiveEvent(
      history,
      event('property-value.set', {
        owner_type: 'link',
        owner_id: 'l',
        property_id: 'p',
        value: 1,
      }),
    );
    assert.equal(link.changed, false);
    assert.equal(link.resync, false);
    assert.equal(link.history, history);

    const unknown = applyTimelapseLiveEvent(
      history,
      event('property-value.deleted', {
        owner_type: 'thought',
        owner_id: 'ghost',
        property_id: 'p',
      }),
    );
    assert.equal(unknown.changed, false);
    assert.equal(unknown.resync, true);
  });
});

describe('other events', () => {
  it('layer.merged требует перезагрузки; неинтересные события не меняют снимок', () => {
    const history = baseHistory();
    const merged = applyTimelapseLiveEvent(history, event('layer.merged', {}));
    assert.equal(merged.resync, true);
    assert.equal(merged.changed, true);
    const ignored = applyTimelapseLiveEvent(
      history,
      event('thought-type.created', { thought_type: { id: 't' } }),
    );
    assert.equal(ignored.changed, false);
    assert.equal(ignored.resync, false);
  });
});
