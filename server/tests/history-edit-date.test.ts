/**
 * Дата правки истории из таймлапса (0.18.1, задача a9928f79; ADR 5f1e4ad0):
 * необязательное поле `edit_date` мутаций датирует поля истории
 * (`created_at`/`content_changed_at`/`actuality_changed_at`, `valid_from/to`
 * хроно-записи) датой позиции ползунка; операционные даты остаются моментом
 * сервера, без поля — прежнее поведение, будущее отвергается, дата правки
 * существующего объекта приводится к его `created_at`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import {
  createComment,
  createCommentWithTargets,
  deleteComment,
  updateComment,
} from '../src/domain/comment-service.js';
import { resolveEditDate, withEditDate } from '../src/domain/history-date.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import {
  createNetworkProperty,
  deletePropertyValue,
  setPropertyValue,
} from '../src/domain/property-service.js';
import { createThought, updateThought } from '../src/domain/thought-service.js';
import { composeThoughtBatch } from '../src/domain/write-ops.js';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const USER = 'u';

interface HistoryDates {
  content_changed_at: string;
  actuality_changed_at: string;
  created_at: string;
  updated_at: string;
  updated_at_ms: number;
}

function dates(
  ndb: NetworkDb,
  table: 'thoughts' | 'links',
  id: string,
  layerId: string = BASE_LAYER_ID,
): HistoryDates {
  const row = ndb
    .prepare(
      `SELECT content_changed_at, actuality_changed_at, created_at, updated_at, updated_at_ms
         FROM ${table} WHERE id = ? AND layer_id = ?`,
    )
    .get(id, layerId) as HistoryDates | undefined;
  assert.ok(row !== undefined, `${table} ${id} отсутствует в слое ${layerId}`);
  return row;
}

function futureIso(offsetMs = 60_000): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function pastIso(daysAgo: number): string {
  // Полдень UTC минувших суток — детерминированно раньше «сейчас» и не
  // совпадает с моментом операции.
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, 12, 0, 0),
  ).toISOString();
}

function commentRow(
  ndb: NetworkDb,
  id: string,
): { valid_from: string; valid_to: string | null; created_at: string; updated_at: string } {
  const row = ndb
    .prepare('SELECT valid_from, valid_to, created_at, updated_at FROM comments WHERE id = ?')
    .get(id) as
    | { valid_from: string; valid_to: string | null; created_at: string; updated_at: string }
    | undefined;
  assert.ok(row !== undefined, `comment ${id} отсутствует`);
  return row;
}

describe(
  'edit_date — дата правки истории (ADR 5f1e4ad0)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('resolveEditDate: формат, пустое значение, будущее и голая дата', () => {
      const day = '2024-03-05';
      assert.equal(resolveEditDate(undefined), undefined);
      assert.equal(resolveEditDate(null), undefined);
      assert.equal(resolveEditDate(''), undefined);
      assert.equal(resolveEditDate(`${day}`), '2024-03-05T00:00:00.000Z');
      const iso = '2024-03-05T12:34:56.000Z';
      assert.equal(resolveEditDate(iso), iso);
      const offset = resolveEditDate('2024-03-05T14:34:56+02:00');
      assert.equal(offset, iso);
      assert.throws(
        () => resolveEditDate(futureIso()),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: string }).code === 'VALIDATION_ERROR',
      );
      assert.throws(
        () => resolveEditDate('2024-03-05T12:00:00'),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: string }).code === 'VALIDATION_ERROR',
      );
    });

    it('создание мысли и связи с edit_date датирует created_at/историю, updated_at — сервер', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(9);
        const before = Date.now();
        const target = createThought(ndb, { title: 'Цель', edit_date: d1 }, USER);
        const created = createThought(
          ndb,
          {
            title: 'Новая',
            edit_date: d2,
            create_link: { direction: 'parent', target_thought_id: target.id, type_id: null },
          },
          USER,
        );
        const thoughtDates = dates(ndb, 'thoughts', created.id);
        assert.equal(thoughtDates.created_at, d2);
        assert.equal(thoughtDates.content_changed_at, d2);
        assert.equal(thoughtDates.actuality_changed_at, d2);
        assert.ok(thoughtDates.updated_at_ms >= before, 'updated_at — момент сервера');
        assert.equal(thoughtDates.updated_at, new Date(thoughtDates.updated_at_ms).toISOString());

        const link = ndb
          .prepare('SELECT id FROM links_v WHERE source_id = ? AND target_id = ? LIMIT 1')
          .get(target.id, created.id) as { id: string };
        const linkDates = dates(ndb, 'links', link.id);
        assert.equal(linkDates.created_at, d2);
        assert.equal(linkDates.content_changed_at, d2);
        assert.equal(linkDates.actuality_changed_at, d2);
        assert.ok(linkDates.updated_at_ms >= before, 'updated_at связи — момент сервера');

        // Без edit_date — даты сервера, как раньше.
        const plain = createThought(ndb, { title: 'Обычная' }, USER);
        const plainDates = dates(ndb, 'thoughts', plain.id);
        assert.ok(Date.parse(plainDates.created_at) >= before);
        assert.equal(plainDates.content_changed_at, plainDates.created_at);
      } finally {
        ndb.close();
      }
    });

    it('правка мысли с edit_date датирует content/actuality и приводит дату к created_at', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(7);
        const d3 = pastIso(5);
        const d4 = pastIso(3);
        const d0 = pastIso(20);
        const thought = createThought(ndb, { title: 'A', edit_date: d1 }, USER);

        updateThought(ndb, thought.id, { title: 'A2', edit_date: d2 }, undefined, USER);
        let d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, d2);
        assert.equal(d.actuality_changed_at, d1);
        assert.ok(Date.parse(d.updated_at) > Date.parse(d2), 'updated_at — сервер');

        // Дата правки раньше created_at — clamp к created_at.
        updateThought(ndb, thought.id, { title: 'A3', edit_date: d0 }, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, d1, 'clamp к created_at');

        // Актуальность — своя дата; content не двигается; marked_at — сервер.
        const before = Date.now();
        updateThought(
          ndb,
          thought.id,
          { active: false, marked_for_deletion: true, edit_date: d3 },
          undefined,
          USER,
        );
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.actuality_changed_at, d3);
        assert.equal(d.content_changed_at, d1);
        const marked = ndb
          .prepare('SELECT marked_for_deletion_at FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(thought.id, BASE_LAYER_ID) as { marked_for_deletion_at: string };
        assert.ok(Date.parse(marked.marked_for_deletion_at) >= before);

        // Визуальное поле с edit_date датирует content_changed_at.
        updateThought(ndb, thought.id, { bg_color: '#112233', edit_date: d4 }, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, d4);
        // Визуальное поле без edit_date content_changed_at не двигает.
        updateThought(ndb, thought.id, { bg_color: '#445566' }, undefined, USER);
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d4);
      } finally {
        ndb.close();
      }
    });

    it('правка связи: content/actuality с edit_date, визуальные только с датой, clamp', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(8);
        const d3 = pastIso(6);
        const d0 = pastIso(20);
        const a = createThought(ndb, { title: 'A', edit_date: d1 }, USER);
        const b = createThought(ndb, { title: 'B', edit_date: d1 }, USER);
        const link = createLink(
          ndb,
          { source_id: a.id, target_id: b.id, edit_date: d2 },
          USER,
        );
        let d = dates(ndb, 'links', link.id);
        assert.equal(d.created_at, d2);
        assert.equal(d.content_changed_at, d2);
        assert.equal(d.actuality_changed_at, d2);

        updateLink(ndb, link.id, { color: '#abcdef', edit_date: d3 }, undefined, USER);
        d = dates(ndb, 'links', link.id);
        assert.equal(d.content_changed_at, d3);
        assert.equal(d.actuality_changed_at, d2);
        assert.ok(Date.parse(d.updated_at) > Date.parse(d3));

        updateLink(ndb, link.id, { color: '#000000' }, undefined, USER);
        d = dates(ndb, 'links', link.id);
        assert.equal(d.content_changed_at, d3, 'без edit_date стиль не датирует content');

        updateLink(ndb, link.id, { type_id: null, edit_date: d0 }, undefined, USER);
        // type_id уже null — принудительно сменим активность.
        updateLink(ndb, link.id, { active: false, edit_date: d0 }, undefined, USER);
        d = dates(ndb, 'links', link.id);
        assert.equal(d.actuality_changed_at, d2, 'clamp фактической смены к created_at');
        assert.equal(d.content_changed_at, d3);
      } finally {
        ndb.close();
      }
    });

    it('свойство и постоянный комментарий с edit_date датируют content_changed_at владельца', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(8);
        const d3 = pastIso(6);
        const d4 = pastIso(4);
        const thought = createThought(ndb, { title: 'A', edit_date: d1 }, USER);
        createNetworkProperty(ndb, { name: 'Статус', value_type: 'text' }, USER);
        withEditDate(ndb, d2, () => {
          setPropertyValue(ndb, 'thought', thought.id, 'Статус', 'готово', USER);
        });
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d2);

        withEditDate(ndb, d3, () => {
          deletePropertyValue(ndb, 'thought', thought.id, 'Статус', USER);
        });
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d3);

        const permanent = withEditDate(ndb, d2, () =>
          createComment(
            ndb,
            'thought',
            thought.id,
            { kind: 'permanent', title: null, body_md: 'текст' },
            USER,
          ),
        );
        const cRow = commentRow(ndb, permanent.id);
        assert.ok(Date.parse(cRow.created_at) > Date.parse(d2), 'created_at комментария — сервер');
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d2);

        updateComment(
          ndb,
          permanent.id,
          { body_md: 'новый текст', edit_date: d3 },
          undefined,
          USER,
        );
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d3);

        withEditDate(ndb, d4, () => deleteComment(ndb, permanent.id, undefined, USER));
        assert.equal(dates(ndb, 'thoughts', thought.id).content_changed_at, d4);
      } finally {
        ndb.close();
      }
    });

    it('хронологическая запись: valid_from = edit_date, дефолт valid_to, явный и точечный случай', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const thought = createThought(ndb, { title: 'A', edit_date: d1 }, USER);

        // Дефолт: valid_to = valid_from = edit_date.
        const plain = withEditDate(ndb, d1, () =>
          createComment(
            ndb,
            'thought',
            thought.id,
            { kind: 'chronological', title: null, body_md: 'запись', use_time: false },
            USER,
          ),
        );
        let row = commentRow(ndb, plain.id);
        assert.equal(row.valid_from, d1);
        assert.equal(row.valid_to, d1);
        assert.ok(Date.parse(row.created_at) > Date.parse(d1), 'created_at записи — сервер');

        // Явный иной valid_to сохраняется.
        const explicitTo = pastIso(5);
        const explicit = createCommentWithTargets(
          ndb,
          [{ owner_type: 'thought', owner_id: thought.id }],
          {
            kind: 'chronological',
            title: null,
            body_md: 'период',
            valid_from: pastIso(9),
            valid_to: explicitTo,
            edit_date: pastIso(8),
          },
          USER,
        );
        row = commentRow(ndb, explicit.id);
        assert.equal(row.valid_from, pastIso(8));
        assert.equal(row.valid_to, explicitTo);

        // Точечная запись (явный valid_to = явный valid_from) сдвигается целиком.
        const point = pastIso(7);
        const pointComment = createCommentWithTargets(
          ndb,
          [{ owner_type: 'thought', owner_id: thought.id }],
          {
            kind: 'chronological',
            title: null,
            body_md: 'точка',
            valid_from: point,
            valid_to: point,
            edit_date: pastIso(6),
          },
          USER,
        );
        row = commentRow(ndb, pointComment.id);
        assert.equal(row.valid_from, pastIso(6));
        assert.equal(row.valid_to, pastIso(6));

        // Без edit_date — прежнее поведение.
        const plainNoEdit = createComment(
          ndb,
          'thought',
          thought.id,
          { kind: 'chronological', title: null, body_md: 'без даты' },
          USER,
        );
        row = commentRow(ndb, plainNoEdit.id);
        assert.equal(row.valid_to, row.valid_from);
      } finally {
        ndb.close();
      }
    });

    it('батч с edit_date: актуальность и создание связи датируются датой правки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(6);
        const focus = createThought(ndb, { title: 'Фокус', edit_date: d1 }, USER);
        const item = createThought(ndb, { title: 'A', edit_date: d1 }, USER);
        const outcome = composeThoughtBatch(ndb, {
          actorUserId: USER,
          ids: [item.id],
          op: 'set_inactive',
          edit_date: d2,
        });
        assert.equal(outcome.result.affected, 1);
        let d = dates(ndb, 'thoughts', item.id);
        assert.equal(d.actuality_changed_at, d2);
        assert.equal(d.content_changed_at, d1);

        const linkOutcome = composeThoughtBatch(ndb, {
          actorUserId: USER,
          ids: [item.id],
          op: 'link_to_focus',
          focus: {
            direction: 'child',
            focus_thought_id: focus.id,
            link_type_id: null,
          },
          edit_date: d2,
        });
        assert.equal(linkOutcome.result.affected, 1);
        const link = ndb
          .prepare('SELECT id FROM links_v WHERE source_id = ? AND target_id = ? LIMIT 1')
          .get(focus.id, item.id) as { id: string };
        d = dates(ndb, 'links', link.id);
        assert.equal(d.created_at, d2);
        assert.equal(d.content_changed_at, d2);
        assert.equal(d.actuality_changed_at, d2);
      } finally {
        ndb.close();
      }
    });
  },
);
