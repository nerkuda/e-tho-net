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
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';

import type { Attachment, Comment, EtnxManifest, PropertyValue } from '@etn/shared';
import { BASE_LAYER_ID, ETNX_VERSION, EtnError } from '@etn/shared';
import pino from 'pino';

import { applyManifest, importFromEtnx, readManifestFromBuffer } from '../src/domain/import-service.js';
import { createComment } from '../src/domain/comment-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createPublication, setPublicationOrder } from '../src/domain/publication-service.js';
import { createThought as createThoughtDomain, getThought } from '../src/domain/thought-service.js';
import {
  closeNetworkDb,
  createInMemoryNetworkDb,
  openNetworkDb,
  type NetworkDb,
} from '../src/db/network-db.js';
import { logger, type Logger } from '../src/logger.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';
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
  return createThoughtIn(ctx, ctx.networkId, parentId, title);
}

/** Мысль в указанной сети (для сети-приёмника в тестах коллизии). */
async function createThoughtIn(
  ctx: RestTestContext,
  netId: string,
  parentId: string,
  title: string,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${netId}/thoughts`, {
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
    // Вложения включены явно: по умолчанию они выключены (требование
    // 55010a4c, ошибка bc6e3ee1), а сценарий проверяет перенос вложения
    // владельца-связи.
    etnx: { include_chronology: true, include_attachments: true },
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

/** Свежая сеть через продуктовый REST и импорт архива продуктовым маршрутом. */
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
  const summary = await importIntoNetwork(ctx, netId, homeId, archive);
  return { netId, homeId, summary };
}

/** Повторный импорт того же архива в уже существующую сеть. */
async function importIntoNetwork(
  ctx: RestTestContext,
  netId: string,
  homeId: string,
  archive: Buffer,
): Promise<Json> {
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeId,
  });
  assert.equal(commit.status, 200, commit.body);
  return dataOf(commit);
}

/** Комментарии владельца через REST (мысль или связь). */
async function commentsOf(
  ctx: RestTestContext,
  netId: string,
  ownerKind: 'thoughts' | 'links',
  ownerId: string,
): Promise<Comment[]> {
  const res = await call(ctx, 'GET', `/networks/${netId}/${ownerKind}/${ownerId}/comments`);
  assert.equal(res.status, 200, res.body);
  return (res.json.data as Comment[] | undefined) ?? [];
}

/** Значения свойств владельца-связи через REST. */
async function linkPropertyValues(
  ctx: RestTestContext,
  netId: string,
  linkId: string,
): Promise<PropertyValue[]> {
  const res = await call(ctx, 'GET', `/networks/${netId}/links/${linkId}/properties`);
  assert.equal(res.status, 200, res.body);
  return (res.json.data as PropertyValue[] | undefined) ?? [];
}

/** pino-логгер, копящий строки: нужен для проверки предупреждений импорта. */
function captureLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb): void {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { log: pino({ level: 'warn' }, stream), lines };
}

/** Вложения владельца-связи через REST. */
async function attachmentsOf(
  ctx: RestTestContext,
  netId: string,
  linkId: string,
): Promise<Attachment[]> {
  const res = await call(ctx, 'GET', `/networks/${netId}/links/${linkId}/attachments`);
  assert.equal(res.status, 200, res.body);
  return (res.json.data as Attachment[] | undefined) ?? [];
}

/** Предупреждение итога импорта по коду (и адресу, если задан). */
function findWarning(
  summary: Json,
  code: string,
  entityId?: string,
): Record<string, unknown> | undefined {
  const warnings = (summary.warnings as Array<Record<string, unknown>> | undefined) ?? [];
  return warnings.find(
    (w) => w.code === code && (entityId === undefined || w.entity_id === entityId),
  );
}

/** Фактический id ребра между мыслями с заголовками (для remap по тройке). */
function linkIdByTitles(
  ndb: NetworkDb,
  sourceTitle: string,
  targetTitle: string,
): string {
  const row = ndb
    .prepare(
      `SELECT l.id FROM links_v l
         JOIN thoughts_v s ON s.id = l.source_id
         JOIN thoughts_v t ON t.id = l.target_id
        WHERE (s.title = ? AND t.title = ?) OR (s.title = ? AND t.title = ?)
        LIMIT 1`,
    )
    .get(sourceTitle, targetTitle, targetTitle, sourceTitle) as { id: string } | undefined;
  assert.ok(row !== undefined, `ребро ${sourceTitle} → ${targetTitle} существует`);
  return row.id;
}

/**
 * Источник для сценария коллизии: типизированное ребро с постоянным
 * комментарием, значением свойства и вложением; архив среза A+B.
 */
async function buildCollisionSource(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ archive: Buffer; l: string }> {
  const scene = await createLinkWithScalarProperty(ctx, stamp);
  const permanent = await call(
    ctx,
    'POST',
    `/networks/${ctx.networkId}/links/${scene.l}/comments`,
    { kind: 'permanent', body_md: `${stamp} постоянный связи` },
  );
  assert.equal(permanent.status, 201, permanent.body);
  const attachment = await call(
    ctx,
    'POST',
    `/networks/${ctx.networkId}/links/${scene.l}/attachments`,
    { kind: 'url', url: 'https://example.com/link-collision', title: `${stamp} вложение` },
  );
  assert.equal(attachment.status, 201, attachment.body);
  const { archive, manifest } = await exportRest(ctx, [scene.a, scene.b]);
  assert.ok(
    manifest.attachments.some(
      (a) => a.owner_type === 'link' && a.owner_id === scene.l,
    ),
    'вложение связи вошло в архив',
  );
  assert.ok(
    manifest.comments.some(
      (c) => c.kind === 'permanent' && c.owner_type === 'link' && c.owner_id === scene.l,
    ),
    'постоянник связи вошёл в архив',
  );
  assert.ok(
    manifest.property_values.some(
      (pv) => pv.owner_type === 'link' && pv.owner_id === scene.l,
    ),
    'значение свойства связи вошло в архив',
  );
  return { archive, l: scene.l };
}

/**
 * Сеть-приёмник, в которой уже есть «чужое» живое ребро с id манифестного:
 * другая пара концов и другой тип. Именно так проявляется коллизия id —
 * `INSERT OR IGNORE` ребро манифеста пропускает, но данные владельца-связи
 * обязаны не привязаться к чужому ребру.
 */
async function receiverWithForeignLink(
  ctx: RestTestContext,
  stamp: string,
  linkId: string,
): Promise<{ netId: string; homeId: string; foreignSource: string; foreignTarget: string }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} R` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndbHome = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndbHome.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
        id: string;
      }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const foreignSource = await createThoughtIn(ctx, netId, homeId, `${stamp} X`);
  const foreignTarget = await createThoughtIn(ctx, netId, homeId, `${stamp} Y`);
  const ndb = openNetworkDb(ctx.dataDir, netId);
  try {
    const now = new Date().toISOString();
    ndb
      .prepare(
        `INSERT INTO links (
           id, layer_id, source_id, target_id, type_id, active, version,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, NULL, 1, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        linkId,
        BASE_LAYER_ID,
        foreignSource,
        foreignTarget,
        now,
        now,
        ctx.adminId,
        ctx.adminId,
        Date.parse(now),
        Date.parse(now),
      );
  } finally {
    closeNetworkDb(netId);
  }
  return { netId, homeId, foreignSource, foreignTarget };
}

/**
 * Сеть-приёмник, где id манифестного ребра занят надгробием (`deleted = 1`,
 * тот же слой): в `links_v` строки нет, а `UNIQUE (id, layer_id)` не даёт
 * вставить ребро манифеста. Восстанавливать ребро из надгробия импорт не
 * должен — данные владельца-связи не привязываются, но пропуск считается
 * (доработка 12в ошибки 9be614c4).
 */
async function receiverWithTombstoneLink(
  ctx: RestTestContext,
  stamp: string,
  linkId: string,
): Promise<{ netId: string; homeId: string }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} T` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndbHome = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndbHome.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
        id: string;
      }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const foreignSource = await createThoughtIn(ctx, netId, homeId, `${stamp} TX`);
  const foreignTarget = await createThoughtIn(ctx, netId, homeId, `${stamp} TY`);
  const ndb = openNetworkDb(ctx.dataDir, netId);
  try {
    const now = new Date().toISOString();
    ndb
      .prepare(
        `INSERT INTO links (
           id, layer_id, deleted, source_id, target_id, type_id, active, version,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 1, ?, ?, NULL, 1, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        linkId,
        BASE_LAYER_ID,
        foreignSource,
        foreignTarget,
        now,
        now,
        ctx.adminId,
        ctx.adminId,
        Date.parse(now),
        Date.parse(now),
      );
  } finally {
    closeNetworkDb(netId);
  }
  return { netId, homeId };
}

/** Пустая сеть-приёмник (HOME известен) — для доменных проверок импорта. */
async function freshReceiver(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ netId: string; homeId: string }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} F` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndb = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as { id: string }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  return { netId, homeId };
}

/**
 * Сеть-приёмник, где уже есть ребро с той же живой тройкой
 * `(source, target, type)`, но другим id: `insertLink` манифеста не вставит
 * ребро (UNIQUE тройки), и данные владельца-связи не должны потеряться тихо.
 * Мысли совпадают по title — импорт переиспользует их.
 */
async function receiverWithDuplicateTriple(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ netId: string; homeId: string; existingLink: string }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} D` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndbHome = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndbHome.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
        id: string;
      }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const ra = await createThoughtIn(ctx, netId, homeId, `${stamp} A`);
  const rb = await createThoughtIn(ctx, netId, homeId, `${stamp} B`);
  const linkProperty = await call(ctx, 'POST', `/networks/${netId}/properties`, {
    name: `${stamp} связан с`,
    value_type: 'link',
    name_forward: `${stamp} связан с`,
    name_reverse: `${stamp} связаны`,
  });
  assert.equal(linkProperty.status, 201, linkProperty.body);
  const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;
  const link = await call(ctx, 'POST', `/networks/${netId}/thoughts/batch`, {
    ids: [ra],
    op: 'link_parents',
    args: { parent_ids: [rb], link_type_id: linkTypeId },
  });
  assert.equal(link.status, 200, link.body);
  const ndb = openNetworkDb(ctx.dataDir, netId);
  try {
    const row = ndb
      .prepare('SELECT id FROM links_v WHERE type_id = ? LIMIT 1')
      .get(linkTypeId) as { id: string } | undefined;
    assert.ok(row !== undefined, 'ребро-дубль создано');
    return { netId, homeId, existingLink: row.id };
  } finally {
    closeNetworkDb(netId);
  }
}

/**
 * Источник для порядка публикации: типизированное ребро A→B и публикация,
 * в локальном порядке которой узел — само ребро.
 */
async function buildOrderSource(
  ctx: RestTestContext,
  stamp: string,
): Promise<{
  archive: Buffer;
  manifest: Awaited<ReturnType<typeof readManifestFromBuffer>>;
  l: string;
  publicationId: string;
}> {
  const scene = await createLinkWithScalarProperty(ctx, stamp);
  const publication = createPublication(
    ctx.ndb,
    {
      title: `${stamp} Публикация`,
      title_recipe: { keywords: `${stamp} A`, sort: 'alpha', order: 'asc' },
      text_sources: [],
      extra_properties: [],
    },
    ctx.adminId,
  );
  setPublicationOrder(
    ctx.ndb,
    publication.id,
    [{ node_key: scene.l, position: 7 }],
    ctx.adminId,
  );
  const { archive, manifest } = await exportRest(ctx, [scene.a, scene.b]);
  assert.ok(
    manifest.publication_order.some(
      (r) => r.publication_id === publication.id && r.node_key === scene.l,
    ),
    'порядок с узлом-ребром вошёл в архив',
  );
  return { archive, manifest, l: scene.l, publicationId: publication.id };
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
        // Хроно с целью-связью — ЛЕГАСИ (ADR 45f3d9a4, ошибка 4fecb0c6):
        // домен создаёт хронику только у мыслей; предмет теста — перенос
        // существующей записи.
        const chronoId = seedLegacyLinkChronology(
          openNetworkDb(ctx.dataDir, ctx.networkId),
          [
            { owner_type: 'thought', owner_id: c },
            { owner_type: 'link', owner_id: l },
          ],
          {
            title: `${stamp} событие`,
            body_md: `${stamp} хроно связи`,
            valid_from: '2025-04-05T06:07:08.000Z',
            valid_to: '2025-04-05T07:08:09.000Z',
            use_time: true,
          },
          ctx.adminId,
        );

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

    it('импорт: постоянный комментарий связи переносится, повтор даёт ровно один', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`, a);
        const l = linkBetween(ctx, a, b);
        const body = `${stamp} постоянный связи`;
        const created = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/links/${l}/comments`,
          { kind: 'permanent', body_md: body },
        );
        assert.equal(created.status, 201, created.body);

        const { archive } = await exportRest(ctx, [a, b]);
        const imported = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = imported.netId;
        const comments = await commentsOf(ctx, imported.netId, 'links', l);
        const permanents = comments.filter((c) => c.kind === 'permanent');
        assert.equal(permanents.length, 1, 'у ребра ровно один постоянный комментарий');
        const permanent = permanents[0];
        assert.ok(permanent !== undefined);
        assert.equal(permanent.body_md, body);
        assert.deepEqual(targetKeys(permanent), [`link:${l}`]);

        // Повторный импорт: запись не плодится, совпавший текст не переписывается
        // (слияние 2.3 — тело дописывается только при различии).
        const summary = await importIntoNetwork(ctx, imported.netId, imported.homeId, archive);
        assert.equal(summary.permanent_comments_updated, 0);
        const afterRepeat = await commentsOf(ctx, imported.netId, 'links', l);
        const repeatPermanents = afterRepeat.filter((c) => c.kind === 'permanent');
        assert.equal(repeatPermanents.length, 1, 'повторный импорт не плодит постоянник связи');
        assert.equal(repeatPermanents[0]?.body_md, body, 'тело постоянника не задваивается');
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('импорт: значение свойства связи переносится и читается у ребра', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const scene = await createLinkWithScalarProperty(ctx, stamp);
        const { archive } = await exportRest(ctx, [scene.a, scene.b]);
        const imported = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = imported.netId;

        const values = await linkPropertyValues(ctx, imported.netId, scene.l);
        const found = values.filter((v) => v.property_name === `${stamp} заметка`);
        assert.equal(found.length, 1, 'значение свойства связи импортировано');
        const value = found[0];
        assert.ok(value !== undefined);
        assert.equal(value.value, scene.value);
        assert.equal(value.owner_type, 'link');
        assert.equal(value.owner_id, scene.l);
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('импорт: хроно без мысли-владельца (только связь) не переносится — счётчик и предупреждение', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      let netId: string | null = null;
      try {
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`, a);
        const l = linkBetween(ctx, a, b);
        const c = await createThought(ctx, `${stamp} C`);
        const title = `${stamp} событие связи`;
        // Легаси-запись с целью-связью (ADR 45f3d9a4, ошибка 4fecb0c6):
        // предмет теста — пропуск такой записи при импорте.
        const legacyId = seedLegacyLinkChronology(
          openNetworkDb(ctx.dataDir, ctx.networkId),
          [
            { owner_type: 'thought', owner_id: c },
            { owner_type: 'link', owner_id: l },
          ],
          {
            title,
            body_md: `${stamp} хроно связи`,
            valid_from: '2025-05-06T07:08:09.000Z',
            valid_to: '2025-05-06T08:09:10.000Z',
            use_time: true,
          },
          ctx.adminId,
        );

        // Срез A+B: мысль C (первичный владелец) вне среза, резолвится только
        // связь L. Новых строк хронологии с владельцем-связью импорт не создаёт
        // (спецификация f009d46e: «Хроника остаётся у мыслей») — запись
        // пропускается со счётчиком и предупреждением (норма 07f44e0b, 12г).
        const { archive } = await exportRest(ctx, [a, b]);
        const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} N` });
        assert.equal(created.status, 201, created.body);
        netId = dataOf(created).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netId);
        const captured = captureLogger();
        try {
          const homeId = (
            ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
              id: string;
            }
          ).id;
          const result = await importFromEtnx(
            ndbB,
            archive,
            { actorUserId: ctx.adminId, parentThoughtId: homeId },
            captured.log,
          );
          assert.equal(result.chronological_comments_added, 0, 'строка не создана');
          assert.equal(result.chronological_comments_skipped, 1, 'пропуск посчитан');
          assert.equal(
            result.chronological_link_targets_skipped ?? 0,
            0,
            'пропуск записи целиком не учитывается в счётчике целей-связей',
          );
          const noThoughtWarning = result.warnings.find(
            (w) => w.code === 'chronology_link_target_skipped' && w.entity_id === legacyId,
          );
          assert.ok(noThoughtWarning !== undefined, 'Q11: warning для записи, пропущенной целиком');
          assert.equal(noThoughtWarning.entity_type, 'comment');
          assert.equal(noThoughtWarning.details?.link_id, l);
          assert.equal(noThoughtWarning.details?.reason, 'no_thought_target');
          const rows = ndbB
            .prepare(
              `SELECT COUNT(*) AS n FROM comments_v
                WHERE kind = 'chronological' AND owner_type = 'link'`,
            )
            .get() as { n: number };
          assert.equal(rows.n, 0, 'хронологии с владельцем-связью нет');
          assert.ok(
            captured.lines.join('').includes('without a thought owner'),
            'пропуск отмечен предупреждением в журнале',
          );
        } finally {
          closeNetworkDb(netId);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('импорт: хроно с первичным владельцем-связью пропускается с предупреждением', async () => {
      const ctx = await buildRestContext();
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      let netId: string | null = null;
      try {
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`, a);
        const l = linkBetween(ctx, a, b);
        // Легаси-запись с первичным владельцем-связью (ADR 45f3d9a4,
        // ошибка 4fecb0c6): предмет теста — её пропуск при импорте.
        const legacyId = seedLegacyLinkChronology(
          openNetworkDb(ctx.dataDir, ctx.networkId),
          [{ owner_type: 'link', owner_id: l }],
          {
            title: `${stamp} события ребра`,
            body_md: `${stamp} хроно ребра`,
            valid_from: '2025-06-07T08:09:10.000Z',
            use_time: true,
          },
          ctx.adminId,
        );
        const { archive } = await exportRest(ctx, [a, b]);

        const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} C` });
        assert.equal(created.status, 201, created.body);
        netId = dataOf(created).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netId);
        const captured = captureLogger();
        try {
          const homeId = (
            ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
              id: string;
            }
          ).id;
          const result = await importFromEtnx(
            ndbB,
            archive,
            { actorUserId: ctx.adminId, parentThoughtId: homeId },
            captured.log,
          );
          assert.equal(result.chronological_comments_added, 0);
          assert.equal(result.chronological_comments_skipped, 1, 'пропуск посчитан');
          const primaryLinkWarning = result.warnings.find(
            (w) => w.code === 'chronology_link_target_skipped' && w.entity_id === legacyId,
          );
          assert.ok(primaryLinkWarning !== undefined, 'Q11: warning с адресом записи');
          assert.equal(primaryLinkWarning.entity_type, 'comment');
          assert.deepEqual(primaryLinkWarning.details, { link_id: l });
          const row = ndbB
            .prepare(
              "SELECT COUNT(*) AS n FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
            )
            .get(l) as { n: number };
          assert.equal(row.n, 0, 'хроно ребра не создана');
          assert.ok(
            captured.lines.join('').includes('link primary owner'),
            'пропуск отмечен предупреждением в журнале',
          );
        } finally {
          closeNetworkDb(netId);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('Q8: коллизия id ребра — новое ребро с новым UUID, постоянник перепривязан, чужое ребро не тронуто', async () => {
      const ctx = await buildRestContext();
      const stamp = `COL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithForeignLink(ctx, stamp, l);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.link_collisions, 1, 'коллизия посчитана в итоге импорта');
        const comments = await commentsOf(ctx, receiver.netId, 'links', l);
        assert.equal(comments.length, 0, 'постоянник не привязан к чужому ребру');

        const check = openNetworkDb(ctx.dataDir, receiver.netId);
        let newLinkId = '';
        try {
          const live = check
            .prepare('SELECT source_id, target_id FROM links_v WHERE id = ?')
            .get(l) as { source_id: string; target_id: string } | undefined;
          assert.deepEqual(
            live,
            { source_id: receiver.foreignSource, target_id: receiver.foreignTarget },
            'чужое ребро не переписано',
          );
          newLinkId = linkIdByTitles(check, `${stamp} A`, `${stamp} B`);
          assert.notEqual(newLinkId, l, 'создано ребро с новым UUID');
        } finally {
          closeNetworkDb(receiver.netId);
        }
        const collisionWarning = findWarning(summary, 'link_id_collision', newLinkId);
        assert.ok(collisionWarning !== undefined, 'предупреждение link_id_collision с адресом нового ребра');
        assert.deepEqual(collisionWarning.details, { manifest_id: l });
        const linkedComments = await commentsOf(ctx, receiver.netId, 'links', newLinkId);
        assert.equal(linkedComments.length, 1, 'постоянник перепривязан к новому ребру');
        assert.ok(
          linkedComments[0]?.body_md.includes(`${stamp} постоянный связи`),
          'текст постоянника сохранён',
        );
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('Q8: коллизия id ребра — значение свойства перепривязано к новому ребру, не к чужому', async () => {
      const ctx = await buildRestContext();
      const stamp = `COL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithForeignLink(ctx, stamp, l);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.link_collisions, 1, 'коллизия посчитана в итоге импорта');
        const values = await linkPropertyValues(ctx, receiver.netId, l);
        assert.equal(values.length, 0, 'значение не привязано к чужому ребру');
        const check = openNetworkDb(ctx.dataDir, receiver.netId);
        let newLinkId = '';
        try {
          newLinkId = linkIdByTitles(check, `${stamp} A`, `${stamp} B`);
        } finally {
          closeNetworkDb(receiver.netId);
        }
        const linkedValues = await linkPropertyValues(ctx, receiver.netId, newLinkId);
        assert.equal(linkedValues.length, 1, 'значение свойства привязано к новому ребру');
        assert.ok(linkedValues[0]?.value !== undefined, 'значение свойства сохранено');
        assert.ok(findWarning(summary, 'link_id_collision', newLinkId) !== undefined);
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('Q8/Q18: коллизия id ребра — вложение связи пропущено (link_attachment_skipped), чужое ребро не тронуто', async () => {
      const ctx = await buildRestContext();
      const stamp = `COL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithForeignLink(ctx, stamp, l);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.link_collisions, 1, 'коллизия посчитана в итоге импорта');
        assert.equal(summary.attachments_imported, 0, 'вложение связи не импортировано (Q18)');
        assert.equal(summary.attachments_skipped, 1, 'пропуск вложения связи посчитан');
        const attachments = await attachmentsOf(ctx, receiver.netId, l);
        assert.equal(attachments.length, 0, 'вложение не привязано к чужому ребру');
        const check = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          const newLinkId = linkIdByTitles(check, `${stamp} A`, `${stamp} B`);
          assert.equal(
            (check.prepare('SELECT COUNT(*) AS n FROM attachments_v').get() as { n: number }).n,
            0,
            'строка вложения связи не создана',
          );
          const skipped = findWarning(summary, 'link_attachment_skipped');
          assert.ok(skipped !== undefined, 'предупреждение link_attachment_skipped');
          assert.equal(skipped.entity_type, 'attachment');
          assert.deepEqual(skipped.details, { link_id: newLinkId });
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('коллизия id ребра: collision_policy=fail отвергает импорт целиком', async () => {
      const ctx = await buildRestContext();
      const stamp = `COL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithForeignLink(ctx, stamp, l);
        netB = receiver.netId;

        const ndb = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          await assert.rejects(
            importFromEtnx(
              ndb,
              archive,
              {
                actorUserId: ctx.adminId,
                parentThoughtId: receiver.homeId,
                collisionPolicy: 'fail',
              },
              logger,
            ),
            (err: unknown) => {
              assert.ok(err instanceof EtnError, 'доменная ошибка импорта');
              assert.equal(err.code, 'VALIDATION_ERROR');
              const details = (err.details ?? {}) as Json;
              const conflicts = details.link_conflicts as Json[] | undefined;
              assert.equal(conflicts?.length, 1, 'коллизия ребра в деталях отказа');
              assert.equal(conflicts?.[0]?.id, l);
              return true;
            },
          );
          // Транзакция откатилась: данные владельца-связи не появились.
          const comments = ndb
            .prepare(
              "SELECT COUNT(*) AS n FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
            )
            .get(l) as { n: number };
          assert.equal(comments.n, 0, 'отказ не оставил привязок');
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('Q8: коллизия id ребра — элемент порядка публикации перепривязан к новому ребру', async () => {
      const ctx = await buildRestContext();
      const stamp = `ORD ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l, publicationId } = await buildOrderSource(ctx, stamp);
        const receiver = await receiverWithForeignLink(ctx, stamp, l);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.publication_order_skipped, 0, 'порядок не пропущен — адресует новое ребро');
        assert.equal(summary.link_collisions, 1, 'коллизия посчитана');
        const ndb = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          const newLinkId = linkIdByTitles(ndb, `${stamp} A`, `${stamp} B`);
          const foreignOrder = ndb
            .prepare(
              `SELECT COUNT(*) AS n FROM publication_order_v
                WHERE publication_id = ? AND node_key = ?`,
            )
            .get(publicationId, l) as { n: number };
          assert.equal(foreignOrder.n, 0, 'порядок не адресует чужое ребро');
          const remapped = ndb
            .prepare(
              `SELECT position FROM publication_order_v
                WHERE publication_id = ? AND node_key = ?`,
            )
            .get(publicationId, newLinkId) as { position: number } | undefined;
          assert.ok(remapped !== undefined, 'порядок адресует новое ребро UUID');
          assert.equal(remapped.position, 7);
          assert.ok(findWarning(summary, 'link_id_collision', newLinkId) !== undefined);
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('Q8/Q9: дубль тройки ребра — данные владельца-связи слиты в существующее ребро, вложение пропущено', async () => {
      const ctx = await buildRestContext();
      const stamp = `DUP ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithDuplicateTriple(ctx, stamp);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.link_duplicates, 1, 'дубль тройки посчитан');
        assert.equal(summary.links_created, 0, 'второе ребро не создано');

        // Q9: совпавшее ребро получает постоянник и значения свойств архива;
        // Q18: вложение связи не переносится, предупреждение с адресом ребра.
        const comments = await commentsOf(ctx, receiver.netId, 'links', receiver.existingLink);
        const permanents = comments.filter((c) => c.kind === 'permanent');
        assert.equal(permanents.length, 1, 'постоянник привязан к существующему ребру');
        assert.ok(
          permanents[0]?.body_md.includes(`${stamp} постоянный связи`),
          'текст постоянника сохранён',
        );
        const values = await linkPropertyValues(ctx, receiver.netId, receiver.existingLink);
        assert.equal(values.length, 1, 'значение свойства привязано к существующему ребру');
        const attachments = await attachmentsOf(ctx, receiver.netId, receiver.existingLink);
        assert.equal(attachments.length, 0, 'вложение связи не перенесено');
        assert.equal(summary.attachments_skipped, 1, 'пропуск вложения связи посчитан');
        const skipped = findWarning(summary, 'link_attachment_skipped');
        assert.ok(skipped !== undefined, 'предупреждение link_attachment_skipped');
        assert.deepEqual(skipped.details, { link_id: receiver.existingLink });
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('порядок публикации: collision_policy=fail отвергает импорт при неподтверждённом ребре', async () => {
      const ctx = await buildRestContext();
      const stamp = `ORD ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { manifest, l } = await buildOrderSource(ctx, stamp);
        // Архив, у которого ребро манифеста не резолвится по концам: ребро не
        // создаётся, а порядок публикации адресует именно его.
        const broken = structuredClone(manifest);
        const manifestLink = broken.links.find((x) => x.id === l);
        assert.ok(manifestLink !== undefined);
        manifestLink.source_id = randomUUID();

        const receiver = await freshReceiver(ctx, stamp);
        netB = receiver.netId;
        const ndb = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          assert.throws(
            () =>
              applyManifest(
                ndb,
                broken,
                new Map(),
                {
                  actorUserId: ctx.adminId,
                  parentThoughtId: receiver.homeId,
                  collisionPolicy: 'fail',
                },
                logger,
              ),
            (err: unknown) => {
              assert.ok(err instanceof EtnError, 'доменная ошибка импорта');
              assert.equal(err.code, 'VALIDATION_ERROR');
              const details = (err.details ?? {}) as Json;
              const order = details.publication_order as Json[] | undefined;
              assert.equal(order?.length, 1, 'неподтверждённый порядок в деталях отказа');
              assert.equal(order?.[0]?.node_key, l);
              return true;
            },
          );
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('Q6/Q8: надгробие ребра с id манифеста — ребро восстановлено с данными владельца-связи', async () => {
      const ctx = await buildRestContext();
      const stamp = `TOMB ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const receiver = await receiverWithTombstoneLink(ctx, stamp, l);
        netB = receiver.netId;

        const summary = await importIntoNetwork(ctx, receiver.netId, receiver.homeId, archive);
        assert.equal(summary.link_tombstones, 0, 'надгробие не считается пропуском — восстановление');
        assert.equal(summary.link_collisions, 0, 'коллизии нет');
        assert.equal(
          summary.links_created,
          1,
          'ребро восстановлено из надгробия, а не создано; links_created — только привязка корня к HOME',
        );
        const restored = findWarning(summary, 'id_tombstone_restored', l);
        assert.ok(restored !== undefined, 'информационное id_tombstone_restored');
        assert.equal(restored.entity_type, 'link');
        assert.ok(findWarning(summary, 'link_attachment_skipped') !== undefined, 'Q18: вложение связи пропущено');

        const ndb = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          const live = ndb
            .prepare('SELECT COUNT(*) AS n FROM links_v WHERE id = ?')
            .get(l) as { n: number };
          assert.equal(live.n, 1, 'ребро восстановлено из надгробия');
          const comments = await commentsOf(ctx, receiver.netId, 'links', l);
          assert.equal(comments.length, 1, 'постоянник привязан к восстановленному ребру');
          const values = ndb
            .prepare(
              `SELECT COUNT(*) AS n FROM property_values_v
                WHERE owner_type = 'link' AND owner_id = ?`,
            )
            .get(l) as { n: number };
          assert.equal(values.n, 1, 'значение свойства привязано к восстановленному ребру');
          const ownership = ndb
            .prepare(
              `SELECT COUNT(*) AS n FROM attachment_owners
                WHERE owner_type = 'link' AND owner_id = ? AND deleted = 0`,
            )
            .get(l) as { n: number };
          assert.equal(ownership.n, 0, 'Q18: вложение связи не привязано');
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('надгробие ребра: collision_policy=fail отвергает импорт', async () => {
      const ctx = await buildRestContext();
      const stamp = `TOMB ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { archive, l } = await buildCollisionSource(ctx, stamp);
        const manifest = await readManifestFromBuffer(archive, logger);
        const receiver = await receiverWithTombstoneLink(ctx, stamp, l);
        netB = receiver.netId;
        const ndb = openNetworkDb(ctx.dataDir, receiver.netId);
        try {
          assert.throws(
            () =>
              applyManifest(
                ndb,
                manifest,
                new Map(),
                {
                  actorUserId: ctx.adminId,
                  parentThoughtId: receiver.homeId,
                  collisionPolicy: 'fail',
                },
                logger,
              ),
            (err: unknown) => {
              assert.ok(err instanceof EtnError, 'доменная ошибка импорта');
              assert.equal(err.code, 'VALIDATION_ERROR');
              const details = (err.details ?? {}) as Json;
              const tombstones = details.link_tombstones as string[] | undefined;
              assert.deepEqual(tombstones, [l], 'надгробие в деталях отказа');
              return true;
            },
          );
        } finally {
          closeNetworkDb(receiver.netId);
        }
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);

/**
 * Слой: ветка неудачной вставки ребра обязана читать тот же контекст, куда
 * физически пишет `insertLink` (основа). До правки `liveLinkRow` и
 * `liveLinkIdByTriple` читали `links_v` в контексте сессии: надгробие слоя
 * скрывало живое ребро основы, и данные владельца-связи пропускались молча
 * (доработка 12г ошибки 9be614c4, проба проверяющего `layer-probe.test.ts`).
 */
describe(
  'слой: контекст чтения ветки ребра = контекст записи (9be614c4)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const LAYER_A = '33333333-3333-4333-8333-333333333333';
    const USER = 'import-layer-test';

    /** Слой A (база → A) — форма, как в layers-s4. */
    function insertLayerA(ndb: NetworkDb): void {
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
           VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
        )
        .run(LAYER_A, BASE_LAYER_ID, now, now);
    }

    /** Надгробие ребра в слое A: физическая строка `deleted = 1`. */
    function insertLayerTombstone(
      ndb: NetworkDb,
      linkId: string,
      sourceId: string,
      targetId: string,
    ): void {
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO links (
             id, layer_id, deleted, source_id, target_id, type_id, active, version,
             created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
           ) VALUES (?, ?, 1, ?, ?, NULL, 1, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          linkId,
          LAYER_A,
          sourceId,
          targetId,
          now,
          now,
          USER,
          USER,
          Date.parse(now),
          Date.parse(now),
        );
    }

    /** Надгробие мысли в слое A: физическая строка `deleted = 1` (layers-s3). */
    function insertThoughtTombstone(ndb: NetworkDb, id: string, title: string): void {
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, layer_id, title, title_norm, active, deleted, version,
             created_at, created_by, updated_at, updated_by)
           VALUES (?, ?, ?, ?, 1, 1, 2, ?, 'u', ?, 'u')`,
        )
        .run(id, LAYER_A, title, title.toLowerCase(), now, now);
    }

    function layerManifest(
      thoughts: EtnxManifest['thoughts'],
      link: EtnxManifest['links'][number],
      comments: EtnxManifest['comments'],
    ): EtnxManifest {
      const now = new Date().toISOString();
      return {
        format: 'etnx',
        version: ETNX_VERSION,
        exported_at: now,
        source: { network_id: 'src', network_name: 'src', user_id: USER },
        thought_types: [],
        link_types: [],
        properties: [],
        type_properties: [],
        thoughts,
        thought_synonyms: [],
        links: [link],
        comments,
        comment_targets: [],
        property_values: [],
        attachments: [],
        publications: [],
        publication_order: [],
        publication_exclusions: [],
        shelves: [],
        shelf_items: [],
      };
    }

    function permanentForLink(
      linkId: string,
      id: string,
      body: string,
    ): EtnxManifest['comments'][number] {
      const now = new Date().toISOString();
      return {
        id,
        owner_type: 'link',
        owner_id: linkId,
        targets: [{ owner_type: 'link', owner_id: linkId }],
        kind: 'permanent',
        title: null,
        body_md: body,
        body_html: `<p>${body}</p>`,
        valid_from: now,
        valid_to: null,
        use_time: false,
        version: 1,
        created_at: now,
        updated_at: now,
        created_by: USER,
        updated_by: USER,
      };
    }

    it('повтор в слое с надгробием ребра: ребро основы найдено — постоянник обновлён', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const a = createThoughtDomain(ndb, { title: 'A' }, USER);
        const b = createThoughtDomain(ndb, { title: 'B' }, USER);
        const l = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const perm = createComment(ndb, 'link', l.id, { kind: 'permanent', body_md: 'base' }, USER);
        const aT = getThought(ndb, a.id);
        const bT = getThought(ndb, b.id);
        assert.ok(aT !== null && bT !== null);
        insertLayerTombstone(ndb, l.id, a.id, b.id);
        ndb.useLayer(LAYER_A);

        const res = applyManifest(
          ndb,
          layerManifest(
            [aT, bT],
            { ...l } as unknown as EtnxManifest['links'][number],
            [permanentForLink(l.id, perm.id, 'imported')],
          ),
          new Map(),
          { actorUserId: USER, parentThoughtId: a.id },
          logger,
        );
        assert.equal(res.permanent_comments_updated, 1, 'постоянник связи обновлён, а не пропущен');
        assert.equal(res.link_collisions ?? 0, 0, 'коллизии нет — ребро совпало по тройке');
        assert.equal(res.link_tombstones ?? 0, 0, 'надгробие основы не выдумано');
        // Слой-осознанность импорта (d9db372a): постоянник в сессии слоя
        // пишется в строку слоя, основа сохраняет свою редакцию.
        const layerRow = ndb
          .prepare(
            "SELECT body_md FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
          )
          .get(l.id) as { body_md: string } | undefined;
        assert.equal(layerRow?.body_md, 'base\n\nimported', 'слой получил тело импорта дописанным в конец');
        ndb.useLayer(BASE_LAYER_ID);
        const row = ndb
          .prepare(
            "SELECT body_md FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
          )
          .get(l.id) as { body_md: string } | undefined;
        assert.equal(row?.body_md, 'base', 'основа сохранила своё тело');
      } finally {
        ndb.close();
      }
    });

    it('надгробие слоя над живым ребром основы: надгробие оживает данными архива, основа не тронута', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const a = createThoughtDomain(ndb, { title: 'A' }, USER);
        const b = createThoughtDomain(ndb, { title: 'B' }, USER);
        const c = createThoughtDomain(ndb, { title: 'C' }, USER);
        const foreign = createLink(ndb, { source_id: a.id, target_id: c.id }, USER);
        const aT = getThought(ndb, a.id);
        const bT = getThought(ndb, b.id);
        assert.ok(aT !== null && bT !== null);
        insertLayerTombstone(ndb, foreign.id, a.id, c.id);
        ndb.useLayer(LAYER_A);

        const captured = captureLogger();
        const res = applyManifest(
          ndb,
          layerManifest(
            [aT, bT],
            { ...foreign, target_id: b.id } as unknown as EtnxManifest['links'][number],
            [permanentForLink(foreign.id, randomUUID(), 'imported')],
          ),
          new Map(),
          { actorUserId: USER, parentThoughtId: a.id },
          captured.log,
        );
        // Q6/Q8: в сессии слоя видимой строки нет (надгробие слоя скрывает
        // основу), совпавшее по ID надгробие собственной строки слоя оживает
        // данными архива — коллизии нет, основа не меняется.
        assert.equal(res.link_collisions, 0, 'коллизии с основой нет');
        assert.equal(res.link_tombstones, 0, 'надгробие не пропуск');
        assert.ok(
          (res.warnings ?? []).some(
            (w) => w.code === 'id_tombstone_restored' && w.entity_id === foreign.id && w.entity_type === 'link',
          ),
          'id_tombstone_restored с адресом ребра',
        );
        assert.ok(
          captured.lines.join('').includes('link restored from layer tombstone'),
          'восстановление надгробия отмечено в журнале',
        );
        const row = ndb
          .prepare(
            "SELECT COUNT(*) AS n FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
          )
          .get(foreign.id) as { n: number };
        assert.equal(row.n, 1, 'постоянник привязан к ребру слоя');
        const layerLink = ndb
          .prepare('SELECT source_id, target_id, deleted FROM links WHERE id = ? AND layer_id = ?')
          .get(foreign.id, LAYER_A) as { source_id: string; target_id: string; deleted: number };
        assert.equal(layerLink.deleted, 0, 'строка слоя оживлена');
        assert.equal(layerLink.target_id, b.id, 'тройка из архива');
        ndb.useLayer(BASE_LAYER_ID);
        const baseLink = ndb
          .prepare('SELECT source_id, target_id, deleted FROM links WHERE id = ? AND layer_id = ?')
          .get(foreign.id, BASE_LAYER_ID) as { source_id: string; target_id: string; deleted: number };
        assert.deepEqual(
          baseLink,
          { source_id: a.id, target_id: c.id, deleted: 0 },
          'ребро основы не тронуто',
        );
      } finally {
        ndb.close();
      }
    });

    it('чужое живое ребро основы: collision_policy=fail отвергает импорт', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const a = createThoughtDomain(ndb, { title: 'A' }, USER);
        const c = createThoughtDomain(ndb, { title: 'C' }, USER);
        const foreign = createLink(ndb, { source_id: a.id, target_id: c.id }, USER);
        const aT = getThought(ndb, a.id);
        assert.ok(aT !== null);
        // Мысли манифеста — НОВЫЕ (без конфликта по id/title): иначе политика
        // `fail` отвергнет импорт раньше, на коллизии мыслей, и до ветки
        // рёбер дело не дойдёт.
        const mA = { ...aT, id: randomUUID(), title: 'MA' };
        const mB = { ...aT, id: randomUUID(), title: 'MB' };
        insertLayerTombstone(ndb, foreign.id, a.id, c.id);
        ndb.useLayer(LAYER_A);

        assert.throws(
          () =>
            applyManifest(
              ndb,
              layerManifest(
                [mA, mB],
                { ...foreign, source_id: mA.id, target_id: mB.id } as unknown as EtnxManifest['links'][number],
                [permanentForLink(foreign.id, randomUUID(), 'imported')],
              ),
              new Map(),
              { actorUserId: USER, parentThoughtId: a.id, collisionPolicy: 'fail' },
              logger,
            ),
          (err: unknown) => {
            assert.ok(err instanceof EtnError, 'доменная ошибка импорта');
            assert.equal(err.code, 'VALIDATION_ERROR');
            const details = (err.details ?? {}) as Json;
            const conflicts = details.link_conflicts as Json[] | undefined;
            assert.equal(conflicts?.length, 1, 'коллизия в деталях отказа');
            assert.equal(conflicts?.[0]?.id, foreign.id);
            return true;
          },
        );
      } finally {
        ndb.close();
      }
    });

    it('legacy thought_ref: цель скрыта надгробием слоя — ребро не материализуется, основа не меняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const t1 = createThoughtDomain(ndb, { title: 'LEG1' }, USER);
        const t2 = createThoughtDomain(ndb, { title: 'LEG2' }, USER);
        const t1T = getThought(ndb, t1.id);
        assert.ok(t1T !== null);
        insertThoughtTombstone(ndb, t2.id, 'LEG2');
        ndb.useLayer(LAYER_A);

        // Архив до 0.8.1: значение свойства `thought_ref` материализуется
        // ребром (фаза 8) в контексте слоя сессии (b84c7351). Цель скрыта
        // надгробием слоя в `thoughts_v`, поэтому ребро не создаётся ни в слое,
        // ни в основе — основа из сессии слоя не меняется.
        const now = new Date().toISOString();
        const propId = randomUUID();
        const manifest = {
          format: 'etnx',
          version: ETNX_VERSION,
          exported_at: now,
          source: { network_id: 'src', network_name: 'src', user_id: USER },
          thought_types: [],
          link_types: [],
          properties: [
            {
              id: propId,
              name: `LEG ${randomUUID().slice(0, 6)} ссылка`,
              value_type: 'thought_ref',
              config: { multiple: true },
              description: null,
              created_at: now,
              updated_at: now,
              created_by: USER,
            },
          ],
          type_properties: [],
          thoughts: [t1T],
          thought_synonyms: [],
          links: [],
          comments: [],
          comment_targets: [],
          property_values: [
            {
              owner_type: 'thought',
              owner_id: t1.id,
              property_id: propId,
              value: [t2.id],
              updated_at: now,
            },
          ],
          attachments: [],
          publications: [],
          publication_order: [],
          publication_exclusions: [],
          shelves: [],
          shelf_items: [],
        } as unknown as EtnxManifest;
        applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: t1.id },
          logger,
        );

        const edges = ndb
          .prepare(
            `SELECT layer_id FROM links -- layers:physical-read
              WHERE source_id = ? AND target_id = ? AND deleted = 0`,
          )
          .all(t1.id, t2.id) as Array<{ layer_id: string }>;
        assert.equal(
          edges.length,
          0,
          'ребро из legacy-значения не создано: цель скрыта в слое; основа из сессии слоя не изменилась',
        );
      } finally {
        ndb.close();
      }
    });
  },
);
