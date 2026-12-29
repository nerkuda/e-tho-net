/**
 * REST-канал даты правки истории из таймлапса (0.18.1, задача a9928f79;
 * ADR 5f1e4ad0): `edit_date` в телах POST/PATCH/PUT, query DELETE и теле
 * батча; будущее отвергается 422; даты ложатся в поля истории.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

import type { NetworkDb } from '../src/db/network-db.js';
import { createLink } from '../src/domain/link-service.js';
import { createNetworkProperty } from '../src/domain/property-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

function pastIso(daysAgo: number): string {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, 12, 0, 0),
  ).toISOString();
}

function futureIso(): string {
  return new Date(Date.now() + 60_000).toISOString();
}

function dates(
  ndb: NetworkDb,
  table: 'thoughts' | 'links',
  id: string,
): {
  content_changed_at: string;
  actuality_changed_at: string;
  created_at: string;
  updated_at_ms: number;
} {
  const row = ndb
    .prepare(
      `SELECT content_changed_at, actuality_changed_at, created_at, updated_at_ms
         FROM ${table} WHERE id = ? AND layer_id = ?`,
    )
    .get(id, BASE_LAYER_ID) as
    | {
        content_changed_at: string;
        actuality_changed_at: string;
        created_at: string;
        updated_at_ms: number;
      }
    | undefined;
  assert.ok(row !== undefined, `${table} ${id} отсутствует`);
  return row;
}

function commentRow(
  ndb: NetworkDb,
  id: string,
): { valid_from: string; valid_to: string | null; created_at: string } {
  const row = ndb
    .prepare('SELECT valid_from, valid_to, created_at FROM comments WHERE id = ?')
    .get(id) as
    | { valid_from: string; valid_to: string | null; created_at: string }
    | undefined;
  assert.ok(row !== undefined, `comment ${id} отсутствует`);
  return row;
}

describe(
  'edit_date через REST (ADR 5f1e4ad0)',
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

    it('мысль, комментарий, свойство, связь и батч передают edit_date из тела/query', async () => {
      await init();
      try {
        const d1 = pastIso(10);
        const d2 = pastIso(8);
        const d3 = pastIso(6);
        const d4 = pastIso(4);
        const d5 = pastIso(2);
        const d6 = pastIso(1);
        const d7 = new Date(Date.now() - 60_000).toISOString();
        const created = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'A', edit_date: d1 },
        });
        assert.equal(created.statusCode, 201, created.body);
        const id = (created.json().data as { id: string }).id;
        let d = dates(ctx.ndb, 'thoughts', id);
        assert.equal(d.created_at, d1);
        assert.equal(d.content_changed_at, d1);
        assert.equal(d.actuality_changed_at, d1);
        assert.ok(d.updated_at_ms > Date.parse(d1), 'updated_at — сервер');

        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/thoughts/${id}`,
          headers: authHeaders(ctx),
          payload: { title: 'A2', edit_date: d2 },
        });
        assert.equal(patched.statusCode, 200, patched.body);
        d = dates(ctx.ndb, 'thoughts', id);
        assert.equal(d.content_changed_at, d2);

        // Хронологическая запись: valid_from = edit_date, операционные даты сервера.
        const chrono = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts/${id}/comments`,
          headers: authHeaders(ctx),
          payload: {
            kind: 'chronological',
            body_md: 'запись',
            valid_from: d2,
            valid_to: d2,
            edit_date: d3,
          },
        });
        assert.equal(chrono.statusCode, 201, chrono.body);
        const chronoId = (chrono.json().data as { id: string }).id;
        const chronoRow = commentRow(ctx.ndb, chronoId);
        assert.equal(chronoRow.valid_from, d3);
        assert.equal(chronoRow.valid_to, d3);
        assert.ok(Date.parse(chronoRow.created_at) > Date.parse(d3));

        // Постоянный комментарий датирует content_changed_at владельца.
        const perm = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts/${id}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'permanent', body_md: 'текст', edit_date: d3 },
        });
        assert.equal(perm.statusCode, 201, perm.body);
        assert.equal(dates(ctx.ndb, 'thoughts', id).content_changed_at, d3);
        const permId = (perm.json().data as { id: string }).id;

        // PATCH постоянного комментария с edit_date датирует содержимое владельца.
        const permPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/comments/${permId}`,
          headers: authHeaders(ctx),
          payload: { body_md: 'текст изменён', edit_date: d4 },
        });
        assert.equal(permPatch.statusCode, 200, permPatch.body);
        assert.equal(dates(ctx.ndb, 'thoughts', id).content_changed_at, d4);

        // DELETE комментария — edit_date в query.
        const permDel = await ctx.app.inject({
          method: 'DELETE',
          url: `${base()}/comments/${permId}?edit_date=${encodeURIComponent(d5)}`,
          headers: authHeaders(ctx),
        });
        assert.equal(permDel.statusCode, 204, permDel.body);
        assert.equal(dates(ctx.ndb, 'thoughts', id).content_changed_at, d5);

        // Свойство: PUT edit_date в теле, DELETE — query.
        createNetworkProperty(ctx.ndb, { name: 'Статус', value_type: 'text' }, ctx.adminId);
        const propPut = await ctx.app.inject({
          method: 'PUT',
          url: `${base()}/thoughts/${id}/properties/${encodeURIComponent('Статус')}`,
          headers: authHeaders(ctx),
          payload: { value: 'готово', edit_date: d6 },
        });
        assert.equal(propPut.statusCode, 200, propPut.body);
        assert.equal(dates(ctx.ndb, 'thoughts', id).content_changed_at, d6);
        const propDel = await ctx.app.inject({
          method: 'DELETE',
          url: `${base()}/thoughts/${id}/properties/${encodeURIComponent('Статус')}?edit_date=${encodeURIComponent(d7)}`,
          headers: authHeaders(ctx),
        });
        assert.equal(propDel.statusCode, 204, propDel.body);
        assert.equal(dates(ctx.ndb, 'thoughts', id).content_changed_at, d7);

        // Связь: PATCH edit_date датирует content_changed_at.
        const bRes = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'B', edit_date: d1 },
        });
        assert.equal(bRes.statusCode, 201, bRes.body);
        const bId = (bRes.json().data as { id: string }).id;
        const link = createLink(
          ctx.ndb,
          { source_id: id, target_id: bId, edit_date: d1 },
          ctx.adminId,
        );
        const linkPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/links/${link.id}`,
          headers: authHeaders(ctx),
          payload: { color: '#123456', edit_date: d3 },
        });
        assert.equal(linkPatch.statusCode, 200, linkPatch.body);
        assert.equal(dates(ctx.ndb, 'links', link.id).content_changed_at, d3);

        // Батч: set_inactive с edit_date.
        const batch = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts/batch`,
          headers: authHeaders(ctx),
          payload: { ids: [bId], op: 'set_inactive', edit_date: d4 },
        });
        assert.equal(batch.statusCode, 200, batch.body);
        const bDates = dates(ctx.ndb, 'thoughts', bId);
        assert.equal(bDates.actuality_changed_at, d4);
        assert.equal(bDates.content_changed_at, d1);
      } finally {
        await done();
      }
    });

    it('будущее edit_date — 422 VALIDATION_ERROR (мысль, комментарий, свойство)', async () => {
      await init();
      try {
        const future = futureIso();
        const thought = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'A', edit_date: future },
        });
        assert.equal(thought.statusCode, 422, thought.body);
        assert.match(thought.body, /edit_date/);

        const created = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'A2' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const id = (created.json().data as { id: string }).id;

        const patch = await ctx.app.inject({
          method: 'PATCH',
          url: `${base()}/thoughts/${id}`,
          headers: authHeaders(ctx),
          payload: { title: 'A3', edit_date: future },
        });
        assert.equal(patch.statusCode, 422, patch.body);
        assert.match(patch.body, /edit_date/);

        const comment = await ctx.app.inject({
          method: 'POST',
          url: `${base()}/thoughts/${id}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'chronological', body_md: 'x', edit_date: future },
        });
        assert.equal(comment.statusCode, 422, comment.body);
        assert.match(comment.body, /edit_date/);

        createNetworkProperty(ctx.ndb, { name: 'Статус', value_type: 'text' }, ctx.adminId);
        const prop = await ctx.app.inject({
          method: 'PUT',
          url: `${base()}/thoughts/${id}/properties/${encodeURIComponent('Статус')}`,
          headers: authHeaders(ctx),
          payload: { value: 'v', edit_date: future },
        });
        assert.equal(prop.statusCode, 422, prop.body);
        assert.match(prop.body, /edit_date/);
      } finally {
        await done();
      }
    });
  },
);
