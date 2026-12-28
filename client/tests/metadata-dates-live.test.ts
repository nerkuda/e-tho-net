/**
 * Live-обработчики ручной правки дат метаданных (волна 24б, ошибка a1b2ea26,
 * требование 233d7c63): события `thought.updated`/`link.updated` несут ISO
 * `created_at`/`updated_at` в `changes`.
 *
 * Проверяет:
 *  - `dateChangeStamps` (@etn/shared) достраивает `created_at_ms`/`updated_at_ms`;
 *  - main-апплаер кладёт оба штампа в кэш мысли и связи;
 *  - `thoughtUpdateKeys` инвалидирует состав отбора холста (`viewComposition`),
 *    когда меняется дата создания/изменения;
 *  - редьюсер таймлапса переносит ручные даты в строки истории и требует
 *    ресинка (оба события, оба поля).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dateChangeStamps, type AnyRealtimeEvent, type Link, type Thought } from '@etn/shared';

import { RealtimeState, applyRealtimeEvent, type ApplierHooks } from '../src/main/realtime/applier.js';
import { thoughtUpdateKeys } from '../src/renderer/lib/live/event-router.js';
import { queryKeys } from '../src/renderer/lib/live/query-keys.js';
import { applyTimelapseLiveEvent } from '../src/renderer/lib/timelapse/live.js';

function makeHooks(): ApplierHooks {
  return {
    getCurrentUserId: () => 'u1',
    removeFromFocusHistoryEverywhere: () => {},
    getCurrentFocusId: () => null,
  };
}

function envelope(type: string, data: unknown): AnyRealtimeEvent {
  return {
    type,
    seq: 1,
    ts: '2026-12-28T00:00:00.000Z',
    actor: { user_id: 'u2', client_id: 'other-client' },
    network_id: 'net-1',
    audience: 'network',
    data,
  } as AnyRealtimeEvent;
}

function makeThought(version = 1): Thought {
  return {
    id: 't1',
    title: 'T',
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    synonyms: [],
    version,
    created_at: '2026-08-13T00:00:00.000Z',
    created_at_ms: Date.parse('2026-08-13T00:00:00.000Z'),
    created_by: 'u1',
    updated_at: '2026-08-13T00:00:00.000Z',
    updated_at_ms: Date.parse('2026-08-13T00:00:00.000Z'),
    updated_by: 'u1',
  } as Thought;
}

function makeLink(version = 1): Link {
  return {
    id: 'l1',
    source_id: 'a',
    target_id: 'b',
    type_id: null,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version,
    created_at: '2026-08-13T00:00:00.000Z',
    created_at_ms: Date.parse('2026-08-13T00:00:00.000Z'),
    created_by: 'u1',
    updated_at: '2026-08-13T00:00:00.000Z',
    updated_at_ms: Date.parse('2026-08-13T00:00:00.000Z'),
    updated_by: 'u1',
  } as Link;
}

describe('dateChangeStamps (волна 24б)', () => {
  it('ISO даты → миллисекундные штампы; отсутствие и мусор — пусто', () => {
    assert.deepEqual(
      dateChangeStamps({
        created_at: '2025-05-01T10:00:00.000Z',
        updated_at: '2025-06-02T11:00:00.000Z',
      }),
      {
        created_at_ms: Date.parse('2025-05-01T10:00:00.000Z'),
        updated_at_ms: Date.parse('2025-06-02T11:00:00.000Z'),
      },
    );
    assert.deepEqual(
      dateChangeStamps({ title: 'x' } as { created_at?: unknown; updated_at?: unknown }),
      {},
    );
    assert.deepEqual(dateChangeStamps({ created_at: 'не дата', updated_at: 42 }), {});
  });
});

describe('main-апплаер: ручные даты в кэше (волна 24б)', () => {
  it('thought.updated: created_at_ms/updated_at_ms обновляются вместе с ISO', () => {
    const state = new RealtimeState();
    state.setThought(makeThought(1));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.updated', {
        id: 't1',
        changes: {
          created_at: '2025-01-01T00:00:00.000Z',
          updated_at: '2025-02-01T03:04:05.000Z',
        },
        version: 2,
        updated_at: '2025-02-01T03:04:05.000Z',
        updated_at_ms: Date.parse('2025-02-01T03:04:05.000Z'),
        updated_by: 'u2',
      }),
    );
    const cached = state.getThought('t1');
    assert.equal(cached?.created_at, '2025-01-01T00:00:00.000Z');
    assert.equal(cached?.created_at_ms, Date.parse('2025-01-01T00:00:00.000Z'));
    assert.equal(cached?.updated_at, '2025-02-01T03:04:05.000Z');
    assert.equal(cached?.updated_at_ms, Date.parse('2025-02-01T03:04:05.000Z'));
    assert.equal(cached?.updated_by, 'u2');
  });

  it('link.updated: created_at_ms/updated_at_ms обновляются вместе с ISO', () => {
    const state = new RealtimeState();
    state.setLink(makeLink(1));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('link.updated', {
        id: 'l1',
        changes: { updated_at: '2025-02-01T03:04:05.000Z' },
        version: 2,
        updated_at: '2025-02-01T03:04:05.000Z',
        updated_at_ms: Date.parse('2025-02-01T03:04:05.000Z'),
        updated_by: 'u2',
      }),
    );
    const cached = state.getLink('l1');
    assert.equal(cached?.updated_at, '2025-02-01T03:04:05.000Z');
    assert.equal(cached?.updated_at_ms, Date.parse('2025-02-01T03:04:05.000Z'));
  });
});

describe('роутер запросов: даты инвалидируют состав отбора (волна 24б)', () => {
  it('created_at/updated_at в changes добавляют viewComposition, прочие поля — нет', () => {
    assert.ok(thoughtUpdateKeys('t1', { created_at: '2025-01-01T00:00:00.000Z' }).includes(queryKeys.viewComposition()));
    assert.ok(thoughtUpdateKeys('t1', { updated_at: '2025-01-01T00:00:00.000Z' }).includes(queryKeys.viewComposition()));
    assert.ok(!thoughtUpdateKeys('t1', { title: 'x' }).includes(queryKeys.viewComposition()));
  });
});

describe('таймлапс: ручные даты в снимке истории (волна 24б)', () => {
  const JAN1 = Date.UTC(2026, 0, 1);
  const JAN2 = Date.UTC(2026, 0, 2);
  const history = {
    thoughts: [['a', JAN1, JAN1, JAN1, true, false]],
    links: [['l', 'a', 'a', JAN1, JAN1, true, false, null, null, null, null]],
    diary: [],
  } as unknown as import('@etn/shared').TimelapseHistory;

  it('thought.updated: ручной updated_at ставит обе даты истории и требует ресинка', () => {
    const manual = Date.UTC(2025, 5, 1, 12);
    const result = applyTimelapseLiveEvent(
      history,
      envelope('thought.updated', {
        id: 'a',
        changes: { updated_at: new Date(manual).toISOString() },
        version: 2,
        updated_at: new Date(manual).toISOString(),
        updated_at_ms: manual,
      }),
    );
    assert.equal(result.changed, true);
    assert.equal(result.resync, true);
    assert.deepEqual(result.history.thoughts[0], ['a', JAN1, manual, manual, true, false]);
  });

  it('thought.updated: ручной created_at двигает рождение мысли, даты содержимого не трогает', () => {
    const born = Date.UTC(2025, 2, 4, 5);
    const result = applyTimelapseLiveEvent(
      history,
      envelope('thought.updated', {
        id: 'a',
        changes: { created_at: new Date(born).toISOString() },
        version: 2,
        updated_at_ms: JAN2,
      }),
    );
    assert.equal(result.changed, true);
    assert.equal(result.resync, true);
    assert.equal(result.history.thoughts[0]?.[1], born);
    assert.equal(result.history.thoughts[0]?.[2], JAN1, 'content_changed_at не сдвинут');
    assert.equal(result.history.thoughts[0]?.[3], JAN1, 'actuality_changed_at не сдвинут');
  });

  it('link.updated: ручные updated_at и created_at переносятся в строку связи, ресинк', () => {
    const manual = Date.UTC(2025, 7, 9, 10);
    const updated = applyTimelapseLiveEvent(
      history,
      envelope('link.updated', {
        id: 'l',
        changes: { updated_at: new Date(manual).toISOString() },
        version: 2,
        updated_at: new Date(manual).toISOString(),
        updated_at_ms: manual,
      }),
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.resync, true);
    assert.equal(updated.history.links[0]?.[3], JAN1, 'created_at_ms прежний');
    assert.equal(updated.history.links[0]?.[4], manual, 'actuality_changed_at_ms выбранный');

    const born = Date.UTC(2025, 1, 3, 4);
    const created = applyTimelapseLiveEvent(
      history,
      envelope('link.updated', {
        id: 'l',
        changes: { created_at: new Date(born).toISOString() },
        version: 2,
        updated_at_ms: JAN2,
      }),
    );
    assert.equal(created.resync, true);
    assert.equal(created.history.links[0]?.[3], born);
  });
});
