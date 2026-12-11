/**
 * Аудит-поля сущностей `.etnx` в цикле «экспорт → импорт в свежую сеть»
 * (ошибка 28be05e9, остаток класса 5b0dba7d).
 *
 * Дефекты:
 *   1. комментарии — `created_at_ms`/`updated_at_ms` не пишутся (колонки
 *      остаются 0 → 1970 год), хотя DTO `Comment` объявляет «сервер всегда
 *      возвращает»;
 *   2. реестр свойств — `insertProperty` писал время импорта и пустых авторов
 *      вместо манифеста и актора (требование 55010a4c: авторство — текущий
 *      пользователь целевой сети);
 *   3. типы мыслей и связей — не пишутся `updated_by` и `*_ms`;
 *   4. значения свойств — не пишутся `created_at_ms`/`updated_at_ms` и авторы.
 *
 * Тесты фиксируют перенос времени из манифеста и подстановку актора импорта;
 * каждый красный на HEAD до соответствующей правки.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { exportToEtnx } from '../src/domain/export-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { listComments } from '../src/domain/comment-service.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import {
  addPublicationExclusion,
  createPublication,
  createShelf,
} from '../src/domain/publication-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
  typeId?: string,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
    title,
    ...(typeId === undefined ? {} : { type_id: typeId }),
    create_link: { direction: 'parent', target_thought_id: ctx.homeId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** Экспорт продуктовым кодом в файл и чтение архива. */
async function exportSlice(
  ctx: RestTestContext,
  thoughtIds: string[],
  outPath: string,
  options: { attachments?: boolean } = {},
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  await exportToEtnx(
    ctx.ndb,
    thoughtIds,
    {
      include_types: true,
      include_attachments: options.attachments === true,
      include_chronology: true,
    },
    { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test' },
    outPath,
  );
  const archive = readFileSync(outPath);
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Свежая сеть через продуктовый REST и импорт архива в неё продуктовым маршрутом. */
async function importIntoFreshNetwork(
  ctx: RestTestContext,
  archive: Buffer,
  stamp: string,
): Promise<{ netId: string; homeId: string; summary: Json }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  // Читаем HOME и сразу закрываем соединение: иначе, если import/commit
  // упадёт, утёкший handle сети B залочит `data.db` и `closeRestContext`
  // упадёт на rimraf с EBUSY, замаскировав настоящую ошибку импорта.
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as { id: string }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeId,
  });
  assert.equal(commit.status, 200, commit.body);
  return { netId, homeId, summary: dataOf(commit) };
}

describe(
  'аудит-поля .etnx: экспорт → импорт в свежую сеть (28be05e9)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('метки времени комментариев: ms равны своим created_at/updated_at', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-meta-comments-${randomUUID()}.etnx`);
      const stamp = `METAC ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const tId = await createThought(ctx, `${stamp} мысль`);

        const permanent = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/comments`,
          { kind: 'permanent', body_md: `${stamp} постоянный` },
        );
        assert.equal(permanent.status, 201, permanent.body);
        const permanentId = dataOf(permanent).id as string;

        const chrono = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/comments`,
          {
            kind: 'chronological',
            body_md: `${stamp} хроно`,
            valid_from: '2025-03-04T05:06:07.000Z',
            valid_to: '2025-03-04T06:07:08.000Z',
          },
        );
        assert.equal(chrono.status, 201, chrono.body);
        const chronoId = dataOf(chrono).id as string;

        // Источник без ms (старая строка/архив): ms обязан восстановиться из ISO.
        const permanentCreated = '2024-05-01T10:00:00.000Z';
        const permanentUpdated = '2024-06-02T11:30:00.000Z';
        const chronoCreated = '2024-07-03T12:34:56.000Z';
        const chronoUpdated = '2024-08-04T13:45:01.000Z';
        ctx.ndb
          .prepare(
            'UPDATE comments SET created_at = ?, updated_at = ?, created_at_ms = 0, updated_at_ms = 0 WHERE id = ?',
          )
          .run(permanentCreated, permanentUpdated, permanentId);
        ctx.ndb
          .prepare(
            'UPDATE comments SET created_at = ?, updated_at = ?, created_at_ms = 0, updated_at_ms = 0 WHERE id = ?',
          )
          .run(chronoCreated, chronoUpdated, chronoId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const permanentRow = manifest.comments.find((c) => c.id === permanentId);
        const chronoRow = manifest.comments.find((c) => c.id === chronoId);
        assert.ok(permanentRow !== undefined, 'постоянный комментарий в манифесте');
        assert.ok(chronoRow !== undefined, 'хронологический комментарий в манифесте');
        assert.equal(permanentRow.created_at, permanentCreated);
        assert.equal(permanentRow.updated_at, permanentUpdated);

        const { netId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const thoughtB = ndbB
          .prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1')
          .get(`${stamp} мысль`) as { id: string } | undefined;
        assert.ok(thoughtB, 'мысль импортирована');

        const commentsB = listComments(ndbB, 'thought', thoughtB.id);
        const permanentB = commentsB.find((c) => c.id === permanentId);
        const chronoB = commentsB.find((c) => c.id === chronoId);
        assert.ok(permanentB !== undefined, 'постоянный комментарий импортирован');
        assert.ok(chronoB !== undefined, 'хронологический комментарий импортирован');
        assert.equal(permanentB.created_at_ms, Date.parse(permanentCreated), 'created_at_ms постоянного');
        assert.equal(permanentB.updated_at_ms, Date.parse(permanentUpdated), 'updated_at_ms постоянного');
        assert.equal(chronoB.created_at_ms, Date.parse(chronoCreated), 'created_at_ms хронологического');
        assert.equal(chronoB.updated_at_ms, Date.parse(chronoUpdated), 'updated_at_ms хронологического');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('реестр свойств: время и метки из манифеста, автор — актор импорта', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-meta-props-${randomUUID()}.etnx`);
      const stamp = `METAP ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const type = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, {
          name: `${stamp} тип`,
        });
        assert.equal(type.status, 201, type.body);
        const typeId = dataOf(type).id as string;

        const property = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
          name: `${stamp} свойство`,
          value_type: 'text',
        });
        assert.equal(property.status, 201, property.body);
        const propertyId = dataOf(property).id as string;
        const attach = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
          { property_id: propertyId, required: false },
        );
        assert.equal(attach.status, 201, attach.body);

        const propertyCreated = '2024-01-05T01:02:03.000Z';
        const propertyUpdated = '2024-02-06T04:05:06.000Z';
        ctx.ndb
          .prepare(
            `UPDATE properties SET created_at = ?, updated_at = ?,
               created_at_ms = 0, updated_at_ms = 0,
               created_by = 'source-author', updated_by = 'source-author'
             WHERE id = ?`,
          )
          .run(propertyCreated, propertyUpdated, propertyId);

        // Свойство едет в срез через привязку к типу экспортируемой мысли.
        const tId = await createThought(ctx, `${stamp} мысль`, typeId);
        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const propertyRow = manifest.properties.find((p) => p.id === propertyId);
        assert.ok(propertyRow !== undefined, 'свойство в манифесте');
        assert.equal(propertyRow.created_at, propertyCreated);
        assert.equal(propertyRow.updated_at, propertyUpdated);

        const { netId, homeId: homeB } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const row = ndbB
          .prepare(
            `SELECT created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
               FROM properties_v WHERE name_key = type_name_key(?)`,
          )
          .get(`${stamp} свойство`) as
          | {
              created_at: string;
              updated_at: string;
              created_by: string;
              updated_by: string;
              created_at_ms: number;
              updated_at_ms: number;
            }
          | undefined;
        assert.ok(row !== undefined, 'свойство импортировано');
        assert.equal(row.created_at, propertyCreated, 'created_at из манифеста');
        assert.equal(row.updated_at, propertyUpdated, 'updated_at из манифеста');
        assert.equal(row.created_at_ms, Date.parse(propertyCreated), 'created_at_ms из ISO');
        assert.equal(row.updated_at_ms, Date.parse(propertyUpdated), 'updated_at_ms из ISO');
        assert.equal(row.created_by, ctx.adminId, 'created_by — актор импорта');
        assert.equal(row.updated_by, ctx.adminId, 'updated_by — актор импорта');

        // Повторный импорт не затирает время создания (INSERT OR IGNORE).
        const repeat = await call(ctx, 'POST', `/networks/${netB}/import/commit`, {
          archive_b64: archive.toString('base64'),
          parent_thought_id: homeB,
        });
        assert.equal(repeat.status, 200, repeat.body);
        const afterRepeat = ndbB
          .prepare('SELECT created_at, updated_at FROM properties_v WHERE name_key = type_name_key(?)')
          .get(`${stamp} свойство`) as { created_at: string; updated_at: string } | undefined;
        assert.ok(afterRepeat !== undefined);
        assert.equal(afterRepeat.created_at, propertyCreated, 'повторный импорт сохранил created_at');
        assert.equal(afterRepeat.updated_at, propertyUpdated, 'повторный импорт сохранил updated_at');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('типы мыслей и связей: updated_by и метки времени переносятся', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-meta-types-${randomUUID()}.etnx`);
      const stamp = `METAT ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const type = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, {
          name: `${stamp} тип`,
        });
        assert.equal(type.status, 201, type.body);
        const typeId = dataOf(type).id as string;

        // Тип связи создаётся свойством-связью (0.8.1).
        const linkProperty = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProperty.status, 201, linkProperty.body);
        const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;

        const t1 = await createThought(ctx, `${stamp} A`, typeId);
        const t2 = await createThought(ctx, `${stamp} B`, typeId);
        const link = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts/batch`, {
          ids: [t1],
          op: 'link_parents',
          args: { parent_ids: [t2], link_type_id: linkTypeId },
        });
        assert.equal(link.status, 200, link.body);

        const typeCreated = '2024-09-01T09:00:00.000Z';
        const typeUpdated = '2024-09-02T10:00:00.000Z';
        const linkTypeCreated = '2024-10-01T11:00:00.000Z';
        const linkTypeUpdated = '2024-10-02T12:00:00.000Z';
        ctx.ndb
          .prepare(
            `UPDATE thought_types SET created_at = ?, updated_at = ?,
               created_at_ms = 0, updated_at_ms = 0, updated_by = 'source-author'
             WHERE id = ?`,
          )
          .run(typeCreated, typeUpdated, typeId);
        ctx.ndb
          .prepare(
            `UPDATE link_types SET created_at = ?, updated_at = ?,
               created_at_ms = 0, updated_at_ms = 0, updated_by = 'source-author'
             WHERE id = ?`,
          )
          .run(linkTypeCreated, linkTypeUpdated, linkTypeId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, t1, t2], outPath);
        const thoughtTypeRow = manifest.thought_types.find((t) => t.id === typeId);
        const linkTypeRow = manifest.link_types.find((t) => t.id === linkTypeId);
        assert.ok(thoughtTypeRow !== undefined, 'тип мысли в манифесте');
        assert.ok(linkTypeRow !== undefined, 'тип связи в манифесте');
        assert.equal(thoughtTypeRow.updated_at, typeUpdated);
        assert.equal(thoughtTypeRow.updated_by, 'source-author');
        assert.equal(linkTypeRow.updated_at, linkTypeUpdated);
        assert.equal(linkTypeRow.updated_by, 'source-author');

        const { netId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const thoughtTypeB = ndbB
          .prepare(
            `SELECT created_by, updated_by, created_at_ms, updated_at_ms FROM thought_types_v
              WHERE name = ? LIMIT 1`,
          )
          .get(`${stamp} тип`) as
          | { created_by: string; updated_by: string; created_at_ms: number; updated_at_ms: number }
          | undefined;
        assert.ok(thoughtTypeB !== undefined, 'тип мысли импортирован');
        // Авторство переписано на актора импорта (f6210ab6, 55010a4c),
        // время и метки — из манифеста.
        assert.equal(thoughtTypeB.created_by, ctx.adminId, 'thought_types.created_by — актор');
        assert.equal(thoughtTypeB.updated_by, ctx.adminId, 'thought_types.updated_by — актор');
        assert.equal(thoughtTypeB.created_at_ms, Date.parse(typeCreated), 'thought_types.created_at_ms');
        assert.equal(thoughtTypeB.updated_at_ms, Date.parse(typeUpdated), 'thought_types.updated_at_ms');

        const linkTypeB = ndbB
          .prepare(
            `SELECT created_by, updated_by, created_at_ms, updated_at_ms FROM link_types_v
              WHERE name_forward = ? LIMIT 1`,
          )
          .get(`${stamp} связан с`) as
          | { created_by: string; updated_by: string; created_at_ms: number; updated_at_ms: number }
          | undefined;
        assert.ok(linkTypeB !== undefined, 'тип связи импортирован');
        assert.equal(linkTypeB.created_by, ctx.adminId, 'link_types.created_by — актор');
        assert.equal(linkTypeB.updated_by, ctx.adminId, 'link_types.updated_by — актор');
        assert.equal(linkTypeB.created_at_ms, Date.parse(linkTypeCreated), 'link_types.created_at_ms');
        assert.equal(linkTypeB.updated_at_ms, Date.parse(linkTypeUpdated), 'link_types.updated_at_ms');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('значения свойств: created_at_ms/updated_at_ms и авторы', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-meta-values-${randomUUID()}.etnx`);
      const stamp = `METAV ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const type = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, {
          name: `${stamp} тип`,
        });
        assert.equal(type.status, 201, type.body);
        const typeId = dataOf(type).id as string;
        const property = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
          name: `${stamp} свойство`,
          value_type: 'text',
        });
        assert.equal(property.status, 201, property.body);
        const propertyId = dataOf(property).id as string;
        const attach = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
          { property_id: propertyId, required: false },
        );
        assert.equal(attach.status, 201, attach.body);
        const tId = await createThought(ctx, `${stamp} мысль`, typeId);
        const put = await call(
          ctx,
          'PUT',
          `/networks/${ctx.networkId}/thoughts/${tId}/properties/${encodeURIComponent(`${stamp} свойство`)}`,
          { value: 'значение' },
        );
        assert.equal(put.status, 200, put.body);

        const valueCreatedMs = Date.parse('2024-11-01T01:02:03.000Z');
        const valueUpdated = '2024-12-02T04:05:06.000Z';
        ctx.ndb
          .prepare(
            `UPDATE property_values SET created_at_ms = ?, updated_at = ?,
               updated_at_ms = 0, created_by = 'source-author', updated_by = 'source-author'
             WHERE owner_id = ? AND property_id = ?`,
          )
          .run(valueCreatedMs, valueUpdated, tId, propertyId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const valueRow = manifest.property_values.find(
          (v) => v.owner_id === tId && v.property_id === propertyId,
        );
        assert.ok(valueRow !== undefined, 'значение в манифесте');
        assert.equal(valueRow.created_at_ms, valueCreatedMs);
        assert.equal(valueRow.updated_at, valueUpdated);

        const { netId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const row = ndbB
          .prepare(
            `SELECT pv.created_at, pv.created_at_ms, pv.updated_at, pv.updated_at_ms,
                    pv.created_by, pv.updated_by
               FROM property_values_v pv
               JOIN thoughts_v t ON t.id = pv.owner_id
              WHERE t.title = ? AND pv.property_id = ?`,
          )
          .get(`${stamp} мысль`, propertyId) as
          | {
              created_at: string;
              created_at_ms: number;
              updated_at: string;
              updated_at_ms: number;
              created_by: string;
              updated_by: string;
            }
          | undefined;
        assert.ok(row !== undefined, 'значение импортировано');
        assert.equal(row.created_at, new Date(valueCreatedMs).toISOString(), 'created_at из ms');
        assert.equal(row.created_at_ms, valueCreatedMs, 'created_at_ms из манифеста');
        assert.equal(row.updated_at, valueUpdated, 'updated_at из манифеста');
        assert.equal(row.updated_at_ms, Date.parse(valueUpdated), 'updated_at_ms из ISO');
        assert.equal(row.created_by, ctx.adminId, 'created_by — актор импорта');
        assert.equal(row.updated_by, ctx.adminId, 'updated_by — актор импорта');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('мысли: created_at_ms/updated_at_ms согласованы с ISO (время импорта)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-meta-thoughts-${randomUUID()}.etnx`);
      const stamp = `METAT ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const tId = await createThought(ctx, `${stamp} мысль`);
        const { archive } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const { netId, homeId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const readRow = (): {
          created_at: string;
          created_at_ms: number;
          updated_at: string;
          updated_at_ms: number;
        } => {
          const row = ndbB
            .prepare(
              `SELECT created_at, created_at_ms, updated_at, updated_at_ms
                 FROM thoughts_v WHERE title = ? LIMIT 1`,
            )
            .get(`${stamp} мысль`) as
            | {
                created_at: string;
                created_at_ms: number;
                updated_at: string;
                updated_at_ms: number;
              }
            | undefined;
          assert.ok(row !== undefined, 'мысль импортирована');
          return row;
        };

        // Политика импорта (задание 28be05e9): `thoughts.created_at` не
        // переносится — это время появления мысли в целевой сети. Парные
        // `*_ms` обязаны следовать собственным ISO-меткам, а не оставаться 0.
        const first = readRow();
        assert.ok(first.created_at_ms > 0, 'created_at_ms после импорта не 0');
        assert.equal(first.created_at_ms, Date.parse(first.created_at), 'created_at_ms = created_at');
        assert.equal(first.updated_at_ms, Date.parse(first.updated_at), 'updated_at_ms = updated_at');

        // Повторный импорт обновляет мысль по заголовку (title-match):
        // created_at не меняется, updated_at_ms следует за новым updated_at.
        const again = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
          archive_b64: archive.toString('base64'),
          parent_thought_id: homeId,
        });
        assert.equal(again.status, 200, again.body);
        const second = readRow();
        assert.equal(second.created_at, first.created_at, 'created_at не меняется повторным импортом');
        assert.equal(second.created_at_ms, Date.parse(second.created_at), 'created_at_ms повторного импорта');
        assert.equal(second.updated_at_ms, Date.parse(second.updated_at), 'updated_at_ms повторного импорта');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);

describe(
  'авторство импорта: актор, а не автор манифеста (f6210ab6)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('created_by/updated_by всех сущностей — актор; UPDATE-ветки не трогают created_by', async () => {
      const ctx = await buildRestContext(); // B — актор импорта
      const outPath = path.join(tmpdir(), `etnx-meta-author-${randomUUID()}.etnx`);
      const stamp = `METAA ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        // --- источник: сущности всех видов, автор A = 'source-author' ---
        const typeRes = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, {
          name: `${stamp} тип`,
        });
        assert.equal(typeRes.status, 201, typeRes.body);
        const typeId = dataOf(typeRes).id as string;

        const linkProp = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProp.status, 201, linkProp.body);
        const linkTypeId = (dataOf(linkProp).config as Json).link_type_id as string;

        const tId = await createThought(ctx, `${stamp} мысль`, typeId);
        // Ребро типизированной связью: без использования тип связи не попадает
        // в срез экспорта (include_types собирает типы по мыслям и связям).
        const t2 = await createThought(ctx, `${stamp} цель`);
        const link = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts/batch`, {
          ids: [tId],
          op: 'link_parents',
          args: { parent_ids: [t2], link_type_id: linkTypeId },
        });
        assert.equal(link.status, 200, link.body);
        const permanent = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/comments`,
          { kind: 'permanent', body_md: `${stamp} постоянный` },
        );
        assert.equal(permanent.status, 201, permanent.body);
        const permanentId = dataOf(permanent).id as string;
        const chrono = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/comments`,
          { kind: 'chronological', body_md: `${stamp} хроно` },
        );
        assert.equal(chrono.status, 201, chrono.body);
        const chronoId = dataOf(chrono).id as string;

        const attachment = createAttachment(
          ctx.ndb,
          'thought',
          tId,
          { kind: 'url', url: `https://example.com/${stamp.replace(' ', '-')}.png` },
          ctx.adminId,
        );
        const publication = createPublication(
          ctx.ndb,
          {
            title: `${stamp} публикация`,
            title_recipe: { keywords: `${stamp} мысль`, sort: 'alpha', order: 'asc' },
          },
          ctx.adminId,
        );
        const shelf = createShelf(ctx.ndb, { title: `${stamp} полка` }, ctx.adminId);
        addPublicationExclusion(ctx.ndb, publication.id, tId, ctx.adminId);

        // Автор в источнике — A (манифест обязан нести именно его).
        ctx.ndb
          .prepare('UPDATE thought_types SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', typeId);
        ctx.ndb
          .prepare('UPDATE link_types SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', linkTypeId);
        ctx.ndb
          .prepare('UPDATE comments SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', permanentId);
        ctx.ndb
          .prepare('UPDATE comments SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', chronoId);
        ctx.ndb
          .prepare('UPDATE attachments SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', attachment.id);
        ctx.ndb
          .prepare('UPDATE attachment_owners SET created_by = ? WHERE attachment_id = ?')
          .run('source-author', attachment.id);
        ctx.ndb
          .prepare('UPDATE publications SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', publication.id);
        ctx.ndb
          .prepare('UPDATE shelves SET created_by = ?, updated_by = ? WHERE id = ?')
          .run('source-author', 'source-author', shelf.id);
        ctx.ndb
          .prepare('UPDATE publication_exclusions SET created_by = ? WHERE publication_id = ?')
          .run('source-author', publication.id);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId, t2], outPath, {
          attachments: true,
        });
        // Манифест несёт автора источника — это история, его не теряем.
        assert.equal(
          manifest.thought_types.find((t) => t.id === typeId)?.created_by,
          'source-author',
          'тип мысли: автор в манифесте',
        );
        assert.equal(
          manifest.link_types.find((t) => t.id === linkTypeId)?.created_by,
          'source-author',
          'тип связи: автор в манифесте',
        );
        assert.equal(
          manifest.comments.find((c) => c.id === permanentId)?.created_by,
          'source-author',
          'постоянный комментарий: автор в манифесте',
        );
        assert.equal(
          manifest.comments.find((c) => c.id === chronoId)?.created_by,
          'source-author',
          'хронологический комментарий: автор в манифесте',
        );
        assert.equal(
          manifest.attachments.find((a) => a.id === attachment.id)?.created_by,
          'source-author',
          'вложение: автор в манифесте',
        );
        assert.equal(
          manifest.publications.find((p) => p.id === publication.id)?.created_by,
          'source-author',
          'публикация: автор в манифесте',
        );
        assert.equal(
          manifest.shelves.find((s) => s.id === shelf.id)?.created_by,
          'source-author',
          'полка: автор в манифесте',
        );
        assert.equal(
          manifest.publication_exclusions[0]?.created_by,
          'source-author',
          'исключение: автор в манифесте',
        );

        const { netId, homeId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const thoughtB = ndbB
          .prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1')
          .get(`${stamp} мысль`) as { id: string } | undefined;
        assert.ok(thoughtB !== undefined, 'мысль импортирована');

        // --- B: автор у всех сущностей — актор импорта ---
        const typeB = ndbB
          .prepare('SELECT created_by, updated_by FROM thought_types_v WHERE name = ?')
          .get(`${stamp} тип`) as { created_by: string; updated_by: string };
        assert.equal(typeB.created_by, ctx.adminId, 'тип мысли created_by — актор');
        assert.equal(typeB.updated_by, ctx.adminId, 'тип мысли updated_by — актор');

        const linkTypeB = ndbB
          .prepare(
            'SELECT created_by, updated_by FROM link_types_v WHERE name_forward = ? LIMIT 1',
          )
          .get(`${stamp} связан с`) as { created_by: string; updated_by: string };
        assert.equal(linkTypeB.created_by, ctx.adminId, 'тип связи created_by — актор');
        assert.equal(linkTypeB.updated_by, ctx.adminId, 'тип связи updated_by — актор');

        const commentsB = listComments(ndbB, 'thought', thoughtB.id);
        const permanentB = commentsB.find((c) => c.id === permanentId);
        const chronoB = commentsB.find((c) => c.id === chronoId);
        assert.ok(permanentB !== undefined, 'постоянный комментарий импортирован');
        assert.ok(chronoB !== undefined, 'хронологический комментарий импортирован');
        assert.equal(permanentB.created_by, ctx.adminId, 'постоянный created_by — актор');
        assert.equal(permanentB.updated_by, ctx.adminId, 'постоянный updated_by — актор');
        assert.equal(chronoB.created_by, ctx.adminId, 'хроно created_by — актор');
        assert.equal(chronoB.updated_by, ctx.adminId, 'хроно updated_by — актор');

        const attachmentB = ndbB
          .prepare('SELECT created_by, updated_by FROM attachments WHERE id = ?')
          .get(attachment.id) as { created_by: string; updated_by: string };
        assert.equal(attachmentB.created_by, ctx.adminId, 'вложение created_by — актор');
        assert.equal(attachmentB.updated_by, ctx.adminId, 'вложение updated_by — актор');

        const ownershipB = ndbB
          .prepare('SELECT created_by FROM attachment_owners WHERE attachment_id = ?')
          .get(attachment.id) as { created_by: string };
        assert.equal(ownershipB.created_by, ctx.adminId, 'владение вложением created_by — актор');

        const publicationB = ndbB
          .prepare('SELECT created_by, updated_by FROM publications_v WHERE id = ?')
          .get(publication.id) as { created_by: string; updated_by: string };
        assert.equal(publicationB.created_by, ctx.adminId, 'публикация created_by — актор');
        assert.equal(publicationB.updated_by, ctx.adminId, 'публикация updated_by — актор');

        const shelfB = ndbB
          .prepare('SELECT created_by, updated_by FROM shelves_v WHERE id = ?')
          .get(shelf.id) as { created_by: string; updated_by: string };
        assert.equal(shelfB.created_by, ctx.adminId, 'полка created_by — актор');
        assert.equal(shelfB.updated_by, ctx.adminId, 'полка updated_by — актор');

        const exclusionB = ndbB
          .prepare('SELECT created_by FROM publication_exclusions_v WHERE publication_id = ?')
          .get(publication.id) as { created_by: string };
        assert.equal(exclusionB.created_by, ctx.adminId, 'исключение created_by — актор');

        // --- повторный импорт: UPDATE-ветки не меняют created_by приёмника ---
        ndbB
          .prepare(
            `UPDATE comments SET created_by = 'receiver-author'
              WHERE pk = (SELECT pk FROM comments_v
                           WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'permanent')`,
          )
          .run(thoughtB.id);
        ndbB
          .prepare("UPDATE publications SET created_by = 'receiver-author' WHERE id = ?")
          .run(publication.id);
        ndbB
          .prepare("UPDATE shelves SET created_by = 'receiver-author' WHERE id = ?")
          .run(shelf.id);

        const again = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
          archive_b64: archive.toString('base64'),
          parent_thought_id: homeId,
        });
        assert.equal(again.status, 200, again.body);

        const permanentAgain = listComments(ndbB, 'thought', thoughtB.id).find(
          (c) => c.kind === 'permanent',
        );
        assert.ok(permanentAgain !== undefined, 'постоянный комментарий на месте');
        assert.equal(
          permanentAgain.created_by,
          'receiver-author',
          'повторный импорт не переписывает created_by комментария',
        );
        assert.equal(permanentAgain.updated_by, ctx.adminId, 'комментарий updated_by — актор');

        const publicationAgain = ndbB
          .prepare('SELECT created_by, updated_by FROM publications_v WHERE id = ?')
          .get(publication.id) as { created_by: string; updated_by: string };
        assert.equal(
          publicationAgain.created_by,
          'receiver-author',
          'повторный импорт не переписывает created_by публикации',
        );
        assert.equal(publicationAgain.updated_by, ctx.adminId, 'публикация updated_by — актор');

        const shelfAgain = ndbB
          .prepare('SELECT created_by, updated_by FROM shelves_v WHERE id = ?')
          .get(shelf.id) as { created_by: string; updated_by: string };
        assert.equal(
          shelfAgain.created_by,
          'receiver-author',
          'повторный импорт не переписывает created_by полки',
        );
        assert.equal(shelfAgain.updated_by, ctx.adminId, 'полка updated_by — актор');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);
