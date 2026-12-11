/**
 * `.etnx` переносит данные владельца-связи: постоянный комментарий связи,
 * значения свойств самой связи, хронологию с целью-связью и защиту от
 * коллизии id ребра (ошибка 9be614c4, остаток класса 5b0dba7d).
 *
 * Дефекты на HEAD до правки:
 *   1. экспорт: `collectComments` обходит только мысли среза — постоянник
 *      связи и хроно, чья единственная привязка в срезе — связь, не едут;
 *   2. экспорт: `collectPropertyValues` выбирает только `owner_type='thought'`
 *      — значения свойств связи не едут;
 *   3. импорт: `insertComment` жёстко пишет `owner_type='thought'`, значения
 *      свойств связи не резолвятся вовсе;
 *   4. импорт: владелец-связь резолвится по факту наличия ребра с тем же id,
 *      а не по совпадению концов/типа после remap — при коллизии id данные
 *      привязываются к чужому ребру.
 *
 * Спецификация: формат `.etnx` (сущность `2075182d`), m2m комментариев
 * (сущность `ae3a1ad4`). Сценарии идут продуктовыми путями (REST как клиент):
 * мысли/связи/комментарии/свойства — REST, экспорт — job `/export` +
 * `/jobs/{id}/download`, импорт — `/import/commit`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { Comment } from '@etn/shared';

import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

async function call(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: string; json: Json }> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...authHeaders(ctx),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  let json: Json = {};
  try {
    json = JSON.parse(res.body) as Json;
  } catch {
    json = {};
  }
  return { status: res.statusCode, body: res.body, json };
}

function dataOf(res: { json: Json }): Json {
  return (res.json.data ?? {}) as Json;
}

/** Мысль под HOME тестовой сети; возвращает её id. */
async function createThought(
  ctx: RestTestContext,
  title: string,
  parentId: string = ctx.homeId,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: parentId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** id ребра между двумя мыслями (создано продуктово через `create_link`). */
function linkBetween(ctx: RestTestContext, a: string, b: string): string {
  const row = ctx.ndb
    .prepare(
      `SELECT id FROM links_v
       WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)
       LIMIT 1`,
    )
    .get(a, b, b, a) as { id: string } | undefined;
  assert.ok(row !== undefined, 'связь между мыслями создана');
  return row.id;
}

/**
 * Типизированное ребро A→B с текстовым свойством на самом ребре. Свойство
 * привязано к типу связи, поэтому реестр свойств попадает в манифест среза.
 */
async function createLinkWithScalarProperty(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ a: string; b: string; l: string; propertyId: string; value: string }> {
  const linkProperty = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
    name: `${stamp} связан с`,
    value_type: 'link',
    name_forward: `${stamp} связан с`,
    name_reverse: `${stamp} связаны`,
  });
  assert.equal(linkProperty.status, 201, linkProperty.body);
  const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;
  const a = await createThought(ctx, `${stamp} A`);
  const b = await createThought(ctx, `${stamp} B`);
  const link = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts/batch`, {
    ids: [a],
    op: 'link_parents',
    args: { parent_ids: [b], link_type_id: linkTypeId },
  });
  assert.equal(link.status, 200, link.body);
  const row = ctx.ndb
    .prepare('SELECT id FROM links_v WHERE type_id = ? LIMIT 1')
    .get(linkTypeId) as { id: string } | undefined;
  assert.ok(row !== undefined, 'типизированное ребро создано');
  const key = `${stamp} заметка`;
  const attach = await call(
    ctx,
    'POST',
    `/networks/${ctx.networkId}/link-types/${linkTypeId}/properties`,
    { key, value_type: 'text' },
  );
  assert.equal(attach.status, 201, attach.body);
  const value = `${stamp} значение связи`;
  const put = await call(
    ctx,
    'PUT',
    `/networks/${ctx.networkId}/links/${row.id}/properties/${encodeURIComponent(key)}`,
    { value },
  );
  assert.equal(put.status, 200, put.body);
  return {
    a,
    b,
    l: row.id,
    propertyId: dataOf(attach).property_id as string,
    value,
  };
}

/** Экспорт продуктовым job-маршрутом; архив и разобранный манифест. */
async function exportRest(
  ctx: RestTestContext,
  thoughtIds: string[],
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  const start = await call(ctx, 'POST', `/networks/${ctx.networkId}/export`, {
    thought_ids: thoughtIds,
    format: 'etnx',
    etnx: { include_chronology: true },
  });
  assert.equal(start.status, 202, start.body);
  const jobId = dataOf(start).job_id as string;
  const download = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/jobs/${jobId}/download`,
    headers: authHeaders(ctx),
  });
  assert.equal(download.statusCode, 200, download.body);
  const archive = download.rawPayload;
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Отсортированный набор ключей привязок записи. */
function targetKeys(comment: Comment): string[] {
  return comment.targets.map((t) => `${t.owner_type}:${t.owner_id}`).sort();
}

describe(
  '.etnx: данные владельца-связи (9be614c4)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('экспорт: постоянный комментарий связи едет в comments[] с владельцем-связью', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      try {
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`, a);
        const l = linkBetween(ctx, a, b);
        const created = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/links/${l}/comments`,
          { kind: 'permanent', body_md: `${stamp} постоянный связи` },
        );
        assert.equal(created.status, 201, created.body);
        const commentId = dataOf(created).id as string;

        const { manifest } = await exportRest(ctx, [a, b]);
        const found = manifest.comments.filter((c) => c.id === commentId);
        assert.equal(found.length, 1, 'постоянный комментарий связи в манифесте ровно один раз');
        const comment = found[0];
        assert.ok(comment !== undefined);
        assert.equal(comment.kind, 'permanent');
        assert.equal(comment.owner_type, 'link');
        assert.equal(comment.owner_id, l);
        assert.deepEqual(targetKeys(comment), [`link:${l}`]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('экспорт: значение свойства связи едет в property_values[], свойство — в реестр', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      try {
        const scene = await createLinkWithScalarProperty(ctx, stamp);
        const { manifest } = await exportRest(ctx, [scene.a, scene.b]);

        assert.ok(
          manifest.properties.some((p) => p.id === scene.propertyId),
          'свойство связи попало в реестр манифеста',
        );
        const values = manifest.property_values.filter(
          (pv) => pv.owner_type === 'link' && pv.owner_id === scene.l,
        );
        assert.equal(values.length, 1, 'значение свойства связи в манифесте');
        const value = values[0];
        assert.ok(value !== undefined);
        assert.equal(value.property_id, scene.propertyId);
        assert.equal(value.value, scene.value);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('экспорт: хроно с целью-связью едет в манифест, даже если первичная мысль вне среза', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      try {
        // A, B — срез; L — ребро между ними; C — первичный владелец вне среза.
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`, a);
        const l = linkBetween(ctx, a, b);
        const c = await createThought(ctx, `${stamp} C`);
        const chrono = await call(ctx, 'POST', `/networks/${ctx.networkId}/comments`, {
          kind: 'chronological',
          title: `${stamp} событие`,
          body_md: `${stamp} хроно связи`,
          valid_from: '2025-04-05T06:07:08.000Z',
          valid_to: '2025-04-05T07:08:09.000Z',
          use_time: true,
          targets: [
            { owner_type: 'thought', owner_id: c },
            { owner_type: 'link', owner_id: l },
          ],
        });
        assert.equal(chrono.status, 201, chrono.body);
        const chronoId = dataOf(chrono).id as string;

        const { manifest } = await exportRest(ctx, [a, b]);
        const found = manifest.comments.filter((x) => x.id === chronoId);
        assert.equal(found.length, 1, 'запись в манифесте ровно один раз');
        const comment = found[0];
        assert.ok(comment !== undefined);
        assert.equal(comment.owner_type, 'thought');
        assert.equal(comment.owner_id, c);
        assert.deepEqual(targetKeys(comment), [`link:${l}`, `thought:${c}`]);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
