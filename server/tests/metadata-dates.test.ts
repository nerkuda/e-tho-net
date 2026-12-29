/**
 * Ручные даты метаданных мысли и связи (волна 24б, ошибка a1b2ea26,
 * требование 233d7c63, сценарий 6ac31ba7; ревизия 27.12.2026 ADR b1a6fe13):
 *
 *   * `created_at`/`updated_at` в PATCH мысли и связи переопределяют
 *     `created_at`/`created_at_ms` и `updated_at`/`updated_at_ms`;
 *   * «Дата изменения» пишет даты истории `content_changed_at` (мысль) и
 *     `actuality_changed_at` (мысль и связь) выбранным значением — таймлапс
 *     переезжает; у связи `content_changed_at` следует за датой только при
 *     реальной смене содержимого тем же PATCH;
 *   * явная ручная дата перекрывает автоподстановку `edit_date`; следующая
 *     обычная правка снова ставит `updated_at = now`;
 *   * валидация: формат (полный ISO с явным поясом или голая дата
 *     `YYYY-MM-DD`), не в будущем, дата изменения ≥ даты создания —
 *     422 VALIDATION_ERROR; авторство не контролируется;
 *   * live-события `thought.updated` / `link.updated` несут ручные даты в
 *     `changes` и штампе `updated_at`/`updated_at_ms`;
 *   * снимок таймлапса и его ETag следуют за новыми датами (условный GET →
 *     304 только на новом ETag).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  type Link,
  type Thought,
  type TimelapseHistory,
  type TimelapseLinkRow,
  type TimelapseThoughtRow,
} from '@etn/shared';

import type { NetworkDb } from '../src/db/network-db.js';
import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import {
  assertMetadataDatesOrder,
  resolveMetadataDate,
  resolveMetadataDates,
} from '../src/domain/history-date.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { createThought, updateThought } from '../src/domain/thought-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const USER = 'u';
const USER2 = 'u2';

function pastIso(daysAgo: number): string {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, 12, 0, 0),
  ).toISOString();
}

function futureIso(offsetMs = 60_000): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function isValidationError(err: unknown, field?: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: string; details?: { field?: string } };
  if (e.code !== 'VALIDATION_ERROR') return false;
  return field === undefined || e.details?.field === field;
}

function assertValidationError(fn: () => unknown, field?: string, label?: string): void {
  assert.throws(
    fn,
    (err: unknown) => isValidationError(err, field),
    label ?? `ожидалась VALIDATION_ERROR${field === undefined ? '' : ` (field=${field})`}`,
  );
}

interface HistoryDates {
  content_changed_at: string;
  actuality_changed_at: string;
  created_at: string;
  created_at_ms: number;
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
      `SELECT content_changed_at, actuality_changed_at, created_at, created_at_ms,
              updated_at, updated_at_ms
         FROM ${table} WHERE id = ? AND layer_id = ?`,
    )
    .get(id, layerId) as HistoryDates | undefined;
  assert.ok(row !== undefined, `${table} ${id} отсутствует в слое ${layerId}`);
  return row;
}

function insertLayer(ndb: NetworkDb, layerId: string): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, ?, 0, 1, ?, ?, ?)`,
    )
    .run(layerId, BASE_LAYER_ID, 'Слой', USER, now, now);
}

const LAYER_ID = '11111111-1111-4111-8111-111111111111';

describe(
  'Ручные даты метаданных — домен (волна 24б)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('resolveMetadataDate/resolveMetadataDates: формат, голая дата, пусто, будущее', () => {
      assert.equal(resolveMetadataDate(undefined, 'created_at'), undefined);
      assert.equal(resolveMetadataDate(null, 'updated_at'), undefined);
      assert.equal(resolveMetadataDate('', 'created_at'), undefined);
      assert.equal(resolveMetadataDate('2024-03-05', 'created_at'), '2024-03-05T00:00:00.000Z');
      const iso = '2024-03-05T12:34:56.000Z';
      assert.equal(resolveMetadataDate(iso, 'updated_at'), iso);
      assert.equal(
        resolveMetadataDate('2024-03-05T14:34:56+02:00', 'updated_at'),
        iso,
        'пояс приводится к UTC',
      );
      assert.deepEqual(resolveMetadataDates({ created_at: iso, updated_at: '2024-03-05' }), {
        createdAt: iso,
        updatedAt: '2024-03-05T00:00:00.000Z',
      });
      assert.deepEqual(resolveMetadataDates({}), {});

      assertValidationError(
        () => resolveMetadataDate(futureIso(), 'created_at'),
        'created_at',
        'будущая created_at',
      );
      assertValidationError(
        () => resolveMetadataDate(futureIso(), 'updated_at'),
        'updated_at',
        'будущая updated_at',
      );
      assertValidationError(
        () => resolveMetadataDate('2024-03-05T12:00:00', 'created_at'),
        'created_at',
        'без пояса',
      );
      assertValidationError(
        () => resolveMetadataDate('2024-02-30', 'updated_at'),
        'updated_at',
        'невозможная дата',
      );
      assertValidationError(
        () => resolveMetadataDate(123 as unknown, 'created_at'),
        'created_at',
        'не строка',
      );
    });

    it('assertMetadataDatesOrder: дата изменения не раньше даты создания', () => {
      const d1 = pastIso(10);
      const d2 = pastIso(8);
      const d3 = pastIso(6);
      assert.doesNotThrow(() => assertMetadataDatesOrder({ createdAt: d1, updatedAt: d2 }, d3));
      assert.doesNotThrow(() =>
        assertMetadataDatesOrder({ createdAt: d2, updatedAt: d2 }, d3),
        'равные даты допустимы',
      );
      assert.doesNotThrow(() =>
        assertMetadataDatesOrder({ createdAt: d2 }, d1),
        'одна дата создания порядок не проверяет',
      );
      assert.doesNotThrow(() => assertMetadataDatesOrder({ updatedAt: d2 }, d1));
      assertValidationError(
        () => assertMetadataDatesOrder({ createdAt: d2, updatedAt: d1 }, d3),
        'updated_at',
        'явная дата изменения раньше явной даты создания',
      );
      assertValidationError(
        () => assertMetadataDatesOrder({ updatedAt: d1 }, d2),
        'updated_at',
        'явная дата изменения раньше текущей даты создания',
      );
    });

    it('updateThought: ручные created_at/updated_at пишут поля и историю; перекрытие edit_date; следующая правка — now', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(12);
        const d2 = pastIso(10);
        const d3 = pastIso(7);
        const d4 = pastIso(4);
        const thought = createThought(ndb, { title: 'A', edit_date: d1 }, USER);
        assert.equal(dates(ndb, 'thoughts', thought.id).created_at, d1);

        // Только «Дата создания»: created_at/created_at_ms; даты истории и
        // автоподстановка updated_at — как у обычной правки (момент сервера).
        const before1 = Date.now();
        const u1 = updateThought(ndb, thought.id, { created_at: d2 }, undefined, USER2);
        assert.equal(u1.created_at, d2);
        assert.equal(u1.created_at_ms, Date.parse(d2));
        assert.equal(u1.updated_by, USER2, 'авторство не контролируется');
        assert.ok((u1.updated_at_ms ?? 0) >= before1);
        let d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.created_at, d2);
        assert.equal(d.created_at_ms, Date.parse(d2));
        assert.equal(d.content_changed_at, d1, 'дата содержимого не тронута');
        assert.equal(d.actuality_changed_at, d1, 'дата актуальности не тронута');
        assert.ok(d.updated_at_ms >= before1);

        // Только «Дата изменения»: updated_at/updated_at_ms и обе даты истории.
        const u2 = updateThought(ndb, thought.id, { updated_at: d3 }, undefined, USER);
        assert.equal(u2.updated_at, d3);
        assert.equal(u2.updated_at_ms, Date.parse(d3));
        assert.equal(u2.version, u1.version + 1);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.updated_at, d3);
        assert.equal(d.updated_at_ms, Date.parse(d3));
        assert.equal(d.content_changed_at, d3, 'content_changed_at = выбранной дате');
        assert.equal(d.actuality_changed_at, d3, 'actuality_changed_at = выбранной дате');
        assert.equal(d.created_at, d2, 'дата создания не тронута');

        // Явная ручная дата перекрывает edit_date (и даёт updated_at = выбранной).
        const u3 = updateThought(
          ndb,
          thought.id,
          { title: 'A2', edit_date: d2, updated_at: d4 },
          undefined,
          USER,
        );
        assert.equal(u3.updated_at, d4);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.updated_at, d4);
        assert.equal(d.updated_at_ms, Date.parse(d4));
        assert.equal(d.content_changed_at, d4, 'ручная дата перекрывает edit_date');
        assert.equal(d.actuality_changed_at, d4);

        // Следующая обычная правка снова ставит updated_at = now.
        const before2 = Date.now();
        const u4 = updateThought(ndb, thought.id, { title: 'A3' }, undefined, USER);
        assert.ok((u4.updated_at_ms ?? 0) >= before2, 'обычная правка — момент сервера');
        assert.equal(u4.updated_at, new Date(u4.updated_at_ms ?? 0).toISOString());
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, d.updated_at, 'без ручных дат история — момент сервера');
        assert.equal(d.created_at, d2);

        // Ручная created_at — новая база clamp для edit_date.
        updateThought(
          ndb,
          thought.id,
          { title: 'A4', edit_date: d1, created_at: d3 },
          undefined,
          USER,
        );
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.created_at, d3);
        assert.equal(d.created_at_ms, Date.parse(d3));
        assert.equal(d.content_changed_at, d3, 'edit_date приведён к новой created_at');

        // Негативы домена: порядок, будущее, формат.
        assertValidationError(
          () => updateThought(ndb, thought.id, { updated_at: d1 }, undefined, USER),
          'updated_at',
          'updated_at раньше текущей created_at',
        );
        assertValidationError(
          () => updateThought(ndb, thought.id, { created_at: d4, updated_at: d1 }, undefined, USER),
          'updated_at',
          'updated_at раньше переданной created_at',
        );
        assertValidationError(
          () => updateThought(ndb, thought.id, { created_at: futureIso() }, undefined, USER),
          'created_at',
        );
        assertValidationError(
          () => updateThought(ndb, thought.id, { updated_at: futureIso() }, undefined, USER),
          'updated_at',
        );
        assertValidationError(
          () => updateThought(ndb, thought.id, { updated_at: 'вчера' }, undefined, USER),
          'updated_at',
        );
      } finally {
        ndb.close();
      }
    });

    it('updateLink: ручные created_at/updated_at, даты истории, перекрытие edit_date и репойнт в слое', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const d1 = pastIso(12);
        const d2 = pastIso(10);
        const d3 = pastIso(7);
        const d4 = pastIso(4);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id, edit_date: d1 }, USER);

        // Только «Дата создания».
        const before1 = Date.now();
        const u1 = updateLink(ndb, link.id, { created_at: d2 }, undefined, USER);
        assert.equal(u1.created_at, d2);
        assert.equal(u1.created_at_ms, Date.parse(d2));
        assert.ok((u1.updated_at_ms ?? 0) >= before1);
        let d = dates(ndb, 'links', link.id);
        assert.equal(d.created_at, d2);
        assert.equal(d.actuality_changed_at, d1);
        assert.equal(d.content_changed_at, d1);

        // Только «Дата изменения»: actuality = выбранной; content не тронут
        // (содержимое связи этим PATCH не менялось).
        const u2 = updateLink(ndb, link.id, { updated_at: d3 }, undefined, USER);
        assert.equal(u2.updated_at, d3);
        assert.equal(u2.updated_at_ms, Date.parse(d3));
        d = dates(ndb, 'links', link.id);
        assert.equal(d.updated_at, d3);
        assert.equal(d.actuality_changed_at, d3);
        assert.equal(d.content_changed_at, d1, 'content_changed_at связи без смены содержимого прежний');

        // Смена содержимого (концы, основа) + ручная дата: дата истории
        // содержимого тоже = выбранной.
        const u3 = updateLink(
          ndb,
          link.id,
          { source_id: a.id, target_id: c.id, updated_at: d4, edit_date: d2 },
          undefined,
          USER,
        );
        assert.equal(u3.target_id, c.id);
        assert.equal(u3.updated_at, d4);
        d = dates(ndb, 'links', link.id);
        assert.equal(d.content_changed_at, d4);
        assert.equal(d.actuality_changed_at, d4);

        // Следующая обычная правка — updated_at = now.
        const before2 = Date.now();
        const u4 = updateLink(ndb, link.id, { color: '#123456' }, undefined, USER);
        assert.ok((u4.updated_at_ms ?? 0) >= before2);
        assert.equal(u4.updated_at, new Date(u4.updated_at_ms ?? 0).toISOString());

        // Негативы.
        assertValidationError(
          () => updateLink(ndb, link.id, { updated_at: d1 }, undefined, USER),
          'updated_at',
          'updated_at раньше created_at',
        );
        assertValidationError(
          () => updateLink(ndb, link.id, { created_at: d3, updated_at: d2 }, undefined, USER),
          'updated_at',
        );
        assertValidationError(
          () => updateLink(ndb, link.id, { created_at: futureIso() }, undefined, USER),
          'created_at',
        );
        assertValidationError(
          () => updateLink(ndb, link.id, { updated_at: 'не дата' }, undefined, USER),
          'updated_at',
        );

        // Смена концов в рабочем слое (tombstone + insert): ручные даты
        // переезжают на новую строку связи.
        insertLayer(ndb, LAYER_ID);
        ndb.useLayer(LAYER_ID);
        const repointed = updateLink(
          ndb,
          link.id,
          { source_id: c.id, target_id: a.id, created_at: d2, updated_at: d4 },
          undefined,
          USER,
        );
        assert.notEqual(repointed.id, link.id, 'репойнт в слое даёт новый id');
        assert.equal(repointed.created_at, d2);
        assert.equal(repointed.created_at_ms, Date.parse(d2));
        assert.equal(repointed.updated_at, d4);
        assert.equal(repointed.updated_at_ms, Date.parse(d4));
        const row = dates(ndb, 'links', repointed.id, LAYER_ID);
        assert.equal(row.created_at, d2);
        assert.equal(row.created_at_ms, Date.parse(d2));
        assert.equal(row.updated_at, d4);
        assert.equal(row.updated_at_ms, Date.parse(d4));
        assert.equal(row.actuality_changed_at, d4);
        assert.equal(row.content_changed_at, d4);
      } finally {
        ndb.close();
      }
    });
  },
);

describe(
  'REST-контракт ручных дат метаданных (волна 24б)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;
    const base = (): string => `/api/v1/networks/${ctx.networkId}`;

    const init = async (): Promise<void> => {
      ctx = await buildRestContext();
    };
    const done = async (): Promise<void> => {
      await closeRestContext(ctx);
    };

    async function createThoughtViaRest(payload: Record<string, unknown>): Promise<string> {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `${base()}/thoughts`,
        headers: authHeaders(ctx),
        payload,
      });
      assert.equal(res.statusCode, 201, res.body);
      return (res.json().data as { id: string }).id;
    }

    function linkDates(id: string): HistoryDates {
      return dates(ctx.ndb, 'links', id);
    }

    it('мысль: PATCH created_at/updated_at → ответ, БД, событие, снимок таймлапса и ETag', async () => {
      await init();
      try {
        const d1 = pastIso(12);
        const d2 = pastIso(10);
        const d3 = pastIso(7);
        const d4 = pastIso(4);
        const id = await createThoughtViaRest({ title: 'M', edit_date: d1 });

        const hist0 = await ctx.app.inject({
          method: 'GET',
          url: `${base()}/timelapse-history`,
          headers: authHeaders(ctx),
        });
        assert.equal(hist0.statusCode, 200, hist0.body);
        const etag0 = String(hist0.headers['etag']);
        const snap0 = (hist0.json() as { data: TimelapseHistory }).data;
        const row0 = snap0.thoughts.find((r) => r[0] === id) as TimelapseThoughtRow | undefined;
        assert.ok(row0 !== undefined, 'мысль есть в снимке истории');
        assert.equal(row0[1], Date.parse(d1));

        const events: Array<{ type: string; data: Record<string, unknown> }> = [];
        const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (evt) => {
          events.push(evt as unknown as { type: string; data: Record<string, unknown> });
        });
        try {
          // «Дата создания»: created_at/created_at_ms; история не тронута.
          const p1 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/thoughts/${id}`,
            headers: authHeaders(ctx),
            payload: { created_at: d2 },
          });
          assert.equal(p1.statusCode, 200, p1.body);
          const t1 = p1.json().data as Thought;
          assert.equal(t1.created_at, d2);
          assert.equal(t1.created_at_ms, Date.parse(d2));
          let d = dates(ctx.ndb, 'thoughts', id);
          assert.equal(d.created_at, d2);
          assert.equal(d.created_at_ms, Date.parse(d2));
          assert.equal(d.content_changed_at, d1);
          assert.equal(d.actuality_changed_at, d1);
          const ev1 = events.filter(
            (e) => e.type === 'thought.updated' && e.data['id'] === id,
          ).at(-1);
          assert.ok(ev1 !== undefined, 'событие thought.updated');
          assert.equal(
            (ev1.data['changes'] as Record<string, unknown>)['created_at'],
            d2,
            'событие несёт changes.created_at',
          );

          // «Дата изменения»: updated_at/updated_at_ms и обе даты истории.
          const p2 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/thoughts/${id}`,
            headers: authHeaders(ctx),
            payload: { updated_at: d3 },
          });
          assert.equal(p2.statusCode, 200, p2.body);
          const t2 = p2.json().data as Thought;
          assert.equal(t2.updated_at, d3);
          assert.equal(t2.updated_at_ms, Date.parse(d3));
          d = dates(ctx.ndb, 'thoughts', id);
          assert.equal(d.updated_at, d3);
          assert.equal(d.updated_at_ms, Date.parse(d3));
          assert.equal(d.content_changed_at, d3);
          assert.equal(d.actuality_changed_at, d3);
          assert.equal(d.created_at, d2);
          const ev2 = events.filter(
            (e) => e.type === 'thought.updated' && e.data['id'] === id,
          ).at(-1);
          assert.ok(ev2 !== undefined);
          assert.equal(ev2.data['updated_at'], d3);
          assert.equal(ev2.data['updated_at_ms'], Date.parse(d3));
          assert.equal(ev2.data['updated_by'], ctx.adminId);
          const changes2 = ev2.data['changes'] as Record<string, unknown>;
          assert.equal(changes2['updated_at'], d3, 'событие несёт changes.updated_at');

          // Снимок таймлапса переезжает, ETag меняется.
          const hist1 = await ctx.app.inject({
            method: 'GET',
            url: `${base()}/timelapse-history`,
            headers: authHeaders(ctx),
          });
          assert.equal(hist1.statusCode, 200, hist1.body);
          const etag1 = String(hist1.headers['etag']);
          assert.notEqual(etag1, etag0, 'ручная дата меняет ETag снимка');
          const snap1 = (hist1.json() as { data: TimelapseHistory }).data;
          const row1 = snap1.thoughts.find((r) => r[0] === id) as TimelapseThoughtRow | undefined;
          assert.ok(row1 !== undefined);
          assert.equal(row1[1], Date.parse(d2), 'created_at_ms снимка');
          assert.equal(row1[2], Date.parse(d3), 'content_changed_at_ms снимка');
          assert.equal(row1[3], Date.parse(d3), 'actuality_changed_at_ms снимка');

          // Старый ETag — промах (200), новый — 304.
          const stale = await ctx.app.inject({
            method: 'GET',
            url: `${base()}/timelapse-history`,
            headers: { ...authHeaders(ctx), 'if-none-match': etag0 },
          });
          assert.equal(stale.statusCode, 200, 'старый ETag после ручной даты не даёт 304');
          const fresh = await ctx.app.inject({
            method: 'GET',
            url: `${base()}/timelapse-history`,
            headers: { ...authHeaders(ctx), 'if-none-match': etag1 },
          });
          assert.equal(fresh.statusCode, 304);

          // Ручная дата перекрывает edit_date, следующая обычная правка — now.
          const p3 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/thoughts/${id}`,
            headers: authHeaders(ctx),
            payload: { title: 'M2', edit_date: d1, updated_at: d4 },
          });
          assert.equal(p3.statusCode, 200, p3.body);
          d = dates(ctx.ndb, 'thoughts', id);
          assert.equal(d.updated_at, d4);
          assert.equal(d.content_changed_at, d4);
          assert.equal(d.actuality_changed_at, d4);

          const before = Date.now();
          const p4 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/thoughts/${id}`,
            headers: authHeaders(ctx),
            payload: { title: 'M3' },
          });
          assert.equal(p4.statusCode, 200, p4.body);
          const t4 = p4.json().data as Thought;
          assert.ok((t4.updated_at_ms ?? 0) >= before, 'обычная правка — updated_at = now');
        } finally {
          unsubscribe();
        }
      } finally {
        await done();
      }
    });

    it('мысль: негативы — формат, будущее, порядок (422 VALIDATION_ERROR)', async () => {
      await init();
      try {
        const created = pastIso(10);
        const id = await createThoughtViaRest({ title: 'Neg', edit_date: created });
        const cases: Array<{ payload: Record<string, unknown>; field: string; label: string }> = [
          { payload: { created_at: futureIso() }, field: 'created_at', label: 'будущее created_at' },
          { payload: { updated_at: futureIso() }, field: 'updated_at', label: 'будущее updated_at' },
          { payload: { created_at: 'не дата' }, field: 'created_at', label: 'формат created_at' },
          { payload: { updated_at: '2024-02-30' }, field: 'updated_at', label: 'невозможная дата' },
          {
            payload: { updated_at: '2024-03-05T12:00:00' },
            field: 'updated_at',
            label: 'без пояса',
          },
          {
            payload: { updated_at: pastIso(20) },
            field: 'updated_at',
            label: 'updated_at раньше текущей created_at',
          },
          {
            payload: { created_at: pastIso(5), updated_at: pastIso(8) },
            field: 'updated_at',
            label: 'updated_at раньше переданной created_at',
          },
        ];
        for (const c of cases) {
          const res = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/thoughts/${id}`,
            headers: authHeaders(ctx),
            payload: c.payload,
          });
          assert.equal(res.statusCode, 422, `${c.label}: ${res.body}`);
          const err = (res.json() as { error: { code: string; details?: { field?: string } } })
            .error;
          assert.equal(err.code, 'VALIDATION_ERROR', c.label);
          assert.equal(err.details?.field, c.field, `${c.label}: details.field`);
        }
        // Две даты в одном PATCH с корректным порядком — 200.
        const createdDay = pastIso(9);
        const updatedDay = pastIso(8);
        const ok = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/thoughts/${id}`,
          headers: authHeaders(ctx),
          payload: { created_at: createdDay, updated_at: updatedDay },
        });
        assert.equal(ok.statusCode, 200, ok.body);
        const d = dates(ctx.ndb, 'thoughts', id);
        assert.equal(d.created_at, createdDay);
        assert.equal(d.updated_at, updatedDay);
      } finally {
        await done();
      }
    });

    it('связь: PATCH created_at/updated_at → ответ, БД, событие, снимок и ETag; негативы', async () => {
      await init();
      try {
        const d1 = pastIso(12);
        const d2 = pastIso(10);
        const d3 = pastIso(7);
        const aId = await createThoughtViaRest({ title: 'A' });
        const bId = await createThoughtViaRest({ title: 'B' });
        const link = createLink(
          ctx.ndb,
          { source_id: aId, target_id: bId, edit_date: d1 },
          ctx.adminId,
        );
        assert.equal(linkDates(link.id).created_at, d1);

        const hist0 = await ctx.app.inject({
          method: 'GET',
          url: `${base()}/timelapse-history`,
          headers: authHeaders(ctx),
        });
        assert.equal(hist0.statusCode, 200, hist0.body);
        const etag0 = String(hist0.headers['etag']);

        const events: Array<{ type: string; data: Record<string, unknown> }> = [];
        const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (evt) => {
          events.push(evt as unknown as { type: string; data: Record<string, unknown> });
        });
        try {
          const p1 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/links/${link.id}`,
            headers: authHeaders(ctx),
            payload: { created_at: d2 },
          });
          assert.equal(p1.statusCode, 200, p1.body);
          const l1 = p1.json().data as Link;
          assert.equal(l1.created_at, d2);
          assert.equal(l1.created_at_ms, Date.parse(d2));
          let d = linkDates(link.id);
          assert.equal(d.created_at, d2);
          assert.equal(d.actuality_changed_at, d1);

          const p2 = await ctx.app.inject({
            method: 'PATCH',
            url: `${base()}/links/${link.id}`,
            headers: authHeaders(ctx),
            payload: { updated_at: d3 },
          });
          assert.equal(p2.statusCode, 200, p2.body);
          const l2 = p2.json().data as Link;
          assert.equal(l2.updated_at, d3);
          assert.equal(l2.updated_at_ms, Date.parse(d3));
          d = linkDates(link.id);
          assert.equal(d.updated_at, d3);
          assert.equal(d.updated_at_ms, Date.parse(d3));
          assert.equal(d.actuality_changed_at, d3);
          assert.equal(d.content_changed_at, d1, 'содержимое связи не менялось');

          const ev = events.filter((e) => e.type === 'link.updated' && e.data['id'] === link.id).at(-1);
          assert.ok(ev !== undefined, 'событие link.updated');
          assert.equal(ev.data['updated_at'], d3);
          assert.equal(ev.data['updated_at_ms'], Date.parse(d3));
          assert.equal(ev.data['updated_by'], ctx.adminId);
          assert.equal(
            (ev.data['changes'] as Record<string, unknown>)['updated_at'],
            d3,
            'событие несёт changes.updated_at',
          );

          const hist1 = await ctx.app.inject({
            method: 'GET',
            url: `${base()}/timelapse-history`,
            headers: authHeaders(ctx),
          });
          assert.equal(hist1.statusCode, 200, hist1.body);
          const etag1 = String(hist1.headers['etag']);
          assert.notEqual(etag1, etag0, 'ручная дата связи меняет ETag снимка');
          const snap1 = (hist1.json() as { data: TimelapseHistory }).data;
          const row1 = snap1.links.find((r) => r[0] === link.id) as TimelapseLinkRow | undefined;
          assert.ok(row1 !== undefined, 'связь есть в снимке истории');
          assert.equal(row1[3], Date.parse(d2), 'created_at_ms связи');
          assert.equal(row1[4], Date.parse(d3), 'actuality_changed_at_ms связи');
          const fresh = await ctx.app.inject({
            method: 'GET',
            url: `${base()}/timelapse-history`,
            headers: { ...authHeaders(ctx), 'if-none-match': etag1 },
          });
          assert.equal(fresh.statusCode, 304);

          // Негативы связи: формат, будущее, порядок.
          const bad: Array<{ payload: Record<string, unknown>; field: string }> = [
            { payload: { created_at: futureIso() }, field: 'created_at' },
            { payload: { updated_at: futureIso() }, field: 'updated_at' },
            { payload: { created_at: 'bad' }, field: 'created_at' },
            { payload: { updated_at: '2024-03-05T12:00:00' }, field: 'updated_at' },
            { payload: { updated_at: d1 }, field: 'updated_at' },
            { payload: { created_at: d3, updated_at: d2 }, field: 'updated_at' },
          ];
          for (const c of bad) {
            const res = await ctx.app.inject({
              method: 'PATCH',
              url: `${base()}/links/${link.id}`,
              headers: authHeaders(ctx),
              payload: c.payload,
            });
            assert.equal(res.statusCode, 422, `${JSON.stringify(c.payload)}: ${res.body}`);
            const err = (res.json() as { error: { code: string; details?: { field?: string } } })
              .error;
            assert.equal(err.code, 'VALIDATION_ERROR');
            assert.equal(err.details?.field, c.field);
          }
        } finally {
          unsubscribe();
        }
      } finally {
        await done();
      }
    });

    it('голая дата в PATCH — сутки UTC (начало суток)', async () => {
      await init();
      try {
        const id = await createThoughtViaRest({ title: 'Bare' });
        const res = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/thoughts/${id}`,
          headers: authHeaders(ctx),
          payload: { created_at: '2024-03-05', updated_at: '2024-03-06' },
        });
        assert.equal(res.statusCode, 200, res.body);
        const t = res.json().data as Thought;
        assert.equal(t.created_at, '2024-03-05T00:00:00.000Z');
        assert.equal(t.updated_at, '2024-03-06T00:00:00.000Z');
      } finally {
        await done();
      }
    });
  },
);
