/**
 * Метка корзины ребра в цикле «экспорт → импорт» `.etnx` (класс ошибки
 * 5b0dba7d: экспорт отдаёт строку `links_v` целиком, а импорт читает не все
 * её поля).
 *
 * `collectLinks` берёт `SELECT * FROM links_v`, поэтому `marked_for_deletion`,
 * `marked_for_deletion_at` и `marked_for_deletion_by` едут в манифест.
 * `insertLink` писал только id/концы/тип/active/version/время, и после импорта
 * в свежую сеть помеченное ребро «оживало» (метка терялась). Тест закрепляет
 * перенос метки — как у мыслей, публикаций и полок.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { exportToEtnx } from '../src/domain/export-service.js';
import { importFromEtnx, readManifestFromBuffer } from '../src/domain/import-service.js';
import { getLink } from '../src/domain/link-service.js';
import { listNetworkProperties } from '../src/domain/property-service.js';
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

/** Ответ продуктового маршрута в тестовом приложении. */
async function call(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: string }> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...authHeaders(ctx),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: res.statusCode, body: res.body };
}

function dataOf(res: { body: string }): Json {
  return ((JSON.parse(res.body) as Json).data ?? {}) as Json;
}

/** Собрать .etnx в память: манифест — единственная запись архива. */
async function archiveOf(manifest: unknown): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  await archive.finalize();
  return await done;
}

describe(
  'метка корзины ребра в .etnx (5b0dba7d)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('импорт в свежую сеть сохраняет marked_for_deletion ребра', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-link-trash-${randomUUID()}.etnx`);
      const stamp = `LNK ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const nid = ctx.networkId;

        // Свойство-связь: один POST создаёт и свойство, и тип связи.
        const linkProperty = await call(ctx, 'POST', `/networks/${nid}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProperty.status, 201, linkProperty.body);
        const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;

        const t1 = await call(ctx, 'POST', `/networks/${nid}/thoughts`, {
          title: `${stamp} мысль один`,
          create_link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        assert.equal(t1.status, 201, t1.body);
        const t1Id = dataOf(t1).id as string;
        const t2 = await call(ctx, 'POST', `/networks/${nid}/thoughts`, {
          title: `${stamp} мысль два`,
          create_link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        assert.equal(t2.status, 201, t2.body);
        const t2Id = dataOf(t2).id as string;

        const link = await call(ctx, 'POST', `/networks/${nid}/thoughts/batch`, {
          ids: [t1Id],
          op: 'link_parents',
          args: { parent_ids: [t2Id], link_type_id: linkTypeId },
        });
        assert.equal(link.status, 200, link.body);
        const linkRow = ctx.ndb
          .prepare('SELECT id FROM links_v WHERE type_id = ? LIMIT 1')
          .get(linkTypeId) as { id: string } | undefined;
        assert.ok(linkRow, 'ребро создано');
        const linkId = linkRow.id;

        const trash = await call(ctx, 'PATCH', `/networks/${nid}/links/${linkId}`, {
          marked_for_deletion: true,
        });
        assert.equal(trash.status, 200, trash.body);
        const markedAt = (
          ctx.ndb
            .prepare('SELECT marked_for_deletion_at FROM links_v WHERE id = ?')
            .get(linkId) as { marked_for_deletion_at: string }
        ).marked_for_deletion_at;
        assert.equal(typeof markedAt, 'string', 'метка времени корзины выставлена');

        await exportToEtnx(
          ctx.ndb,
          [ctx.homeId, t1Id, t2Id],
          {
            include_types: true,
            include_attachments: true,
            include_chronology: true,
            include_subtree: true,
            subtree_depth: 2,
          },
          { network_id: nid, network_name: nid, user_id: 'test' },
          outPath,
        );
        const archive = readFileSync(outPath);

        // Манифест несёт метку корзины: она пришла из `links_v` как есть.
        const manifest = await readManifestFromBuffer(archive, logger);
        const manifestLink = manifest.links.find((l) => l.id === linkId);
        assert.ok(manifestLink, 'ребро в манифесте');
        assert.equal(manifestLink.marked_for_deletion, true);

        // Свежая сеть: строка ребра вставляется, а не пропускается по id.
        const createdB = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
        assert.equal(createdB.status, 201, createdB.body);
        netB = dataOf(createdB).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        const result = await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );
        assert.ok(result.links_created >= 1, 'ребро импортировано');

        const importedId = result.thoughtIdRemap.get(t1Id);
        assert.equal(typeof importedId, 'string');
        const imported = ndbB
          .prepare(
            `SELECT marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by, version
               FROM links_v WHERE id = ?`,
          )
          .get(linkId) as
          | {
              marked_for_deletion: number;
              marked_for_deletion_at: string | null;
              marked_for_deletion_by: string | null;
              version: number;
            }
          | undefined;
        assert.ok(imported !== undefined, 'импортированное ребро существует');
        assert.equal(imported.marked_for_deletion, 1, 'метка корзины перенесена');
        assert.equal(imported.marked_for_deletion_at, markedAt, 'время метки перенесено');
        assert.equal(typeof imported.marked_for_deletion_by, 'string');
        assert.equal(imported.version, manifestLink.version, 'версия ребра перенесена');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('импорт в свежую сеть сохраняет оформление ребра (color/style/width)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-link-style-${randomUUID()}.etnx`);
      const stamp = `LNKST ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const nid = ctx.networkId;

        const linkProperty = await call(ctx, 'POST', `/networks/${nid}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProperty.status, 201, linkProperty.body);
        const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;

        const createThought = async (title: string): Promise<string> => {
          const res = await call(ctx, 'POST', `/networks/${nid}/thoughts`, {
            title,
            create_link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          assert.equal(res.status, 201, res.body);
          return dataOf(res).id as string;
        };
        const t1Id = await createThought(`${stamp} A`);
        const t2Id = await createThought(`${stamp} B`);
        const t3Id = await createThought(`${stamp} C`);

        const linkTo = async (parentId: string): Promise<void> => {
          const res = await call(ctx, 'POST', `/networks/${nid}/thoughts/batch`, {
            ids: [t1Id],
            op: 'link_parents',
            args: { parent_ids: [parentId], link_type_id: linkTypeId },
          });
          assert.equal(res.status, 200, res.body);
        };
        const linkIdFor = (otherId: string): string => {
          const row = ctx.ndb
            .prepare(
              `SELECT id FROM links_v
                WHERE type_id = ? AND (source_id = ? OR target_id = ?)
                LIMIT 1`,
            )
            .get(linkTypeId, otherId, otherId) as { id: string } | undefined;
          assert.ok(row, 'ребро построено');
          return row.id;
        };
        await linkTo(t2Id);
        await linkTo(t3Id);
        const explicitLinkId = linkIdFor(t2Id);
        const inheritedLinkId = linkIdFor(t3Id);

        // Явный оверрайд на одном ребре; второе остаётся наследовать тип.
        const patch = await call(ctx, 'PATCH', `/networks/${nid}/links/${explicitLinkId}`, {
          color: '#ff0000',
          style: 'dashed',
          width: 3,
        });
        assert.equal(patch.status, 200, patch.body);
        const styledId = (dataOf(patch).id as string | undefined) ?? explicitLinkId;

        type StyleRow = { color: string | null; style: string | null; width: number | null };
        const readSource = (id: string): StyleRow | undefined =>
          ctx.ndb.prepare('SELECT color, style, width FROM links_v WHERE id = ?').get(id) as
            | StyleRow
            | undefined;
        const sourceStyled = readSource(styledId);
        assert.ok(sourceStyled, 'ребро с оверрайдом в источнике');
        assert.deepEqual(
          { color: sourceStyled.color, style: sourceStyled.style, width: sourceStyled.width },
          { color: '#ff0000', style: 'dashed', width: 3 },
        );
        const sourceInherited = readSource(inheritedLinkId);
        assert.ok(sourceInherited, 'ребро без оверрайда в источнике');
        assert.deepEqual(
          {
            color: sourceInherited.color,
            style: sourceInherited.style,
            width: sourceInherited.width,
          },
          { color: null, style: null, width: null },
        );

        await exportToEtnx(
          ctx.ndb,
          [ctx.homeId, t1Id, t2Id, t3Id],
          {
            include_types: true,
            include_attachments: true,
            include_chronology: true,
            include_subtree: true,
            subtree_depth: 2,
          },
          { network_id: nid, network_name: nid, user_id: 'test' },
          outPath,
        );
        const archive = readFileSync(outPath);

        // Манифест несёт оформление как есть: экспорт отдаёт DTO `Link`.
        const manifest = await readManifestFromBuffer(archive, logger);
        const manifestStyled = manifest.links.find((l) => l.id === styledId);
        assert.ok(manifestStyled, 'ребро с оверрайдом в манифесте');
        assert.equal(manifestStyled.color, '#ff0000');
        assert.equal(manifestStyled.style, 'dashed');
        assert.equal(manifestStyled.width, 3);
        const manifestInherited = manifest.links.find((l) => l.id === inheritedLinkId);
        assert.ok(manifestInherited, 'ребро без оверрайда в манифесте');
        assert.equal(manifestInherited.color, null);
        assert.equal(manifestInherited.style, null);
        assert.equal(manifestInherited.width, null);

        const createdB = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
        assert.equal(createdB.status, 201, createdB.body);
        netB = dataOf(createdB).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        const result = await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );
        assert.ok(result.links_created >= 2, 'оба ребра импортированы');

        const readStyles = (): Record<string, StyleRow | undefined> => {
          const rows = ndbB
            .prepare(`SELECT id, color, style, width FROM links_v WHERE id IN (?, ?)`)
            .all(styledId, inheritedLinkId) as ({ id: string } & StyleRow)[];
          return {
            styled: rows.find((r) => r.id === styledId),
            inherited: rows.find((r) => r.id === inheritedLinkId),
          };
        };
        const imported = readStyles();
        assert.deepEqual(
          {
            color: imported.styled?.color ?? null,
            style: imported.styled?.style ?? null,
            width: imported.styled?.width ?? null,
          },
          { color: '#ff0000', style: 'dashed', width: 3 },
          'оверрайд перенесён в физические колонки',
        );
        assert.deepEqual(
          {
            color: imported.inherited?.color ?? null,
            style: imported.inherited?.style ?? null,
            width: imported.inherited?.width ?? null,
          },
          { color: null, style: null, width: null },
          'наследование осталось наследованием',
        );

        // Доменное чтение ребра в приёмнике совпадает с источником.
        const domainStyled = getLink(ndbB, styledId);
        assert.ok(domainStyled !== null, 'доменное ребро с оверрайдом');
        assert.equal(domainStyled.color, '#ff0000');
        assert.equal(domainStyled.style, 'dashed');
        assert.equal(domainStyled.width, 3);
        const domainInherited = getLink(ndbB, inheritedLinkId);
        assert.ok(domainInherited !== null, 'доменное ребро без оверрайда');
        assert.equal(domainInherited.color, null);
        assert.equal(domainInherited.style, null);
        assert.equal(domainInherited.width, null);

        // REST-чтение ребра в приёмнике: та же картина.
        const restStyled = await call(ctx, 'GET', `/networks/${netB}/links/${styledId}`);
        assert.equal(restStyled.status, 200, restStyled.body);
        const restStyledData = dataOf(restStyled);
        assert.equal(restStyledData.color, '#ff0000');
        assert.equal(restStyledData.style, 'dashed');
        assert.equal(restStyledData.width, 3);
        const restInherited = await call(ctx, 'GET', `/networks/${netB}/links/${inheritedLinkId}`);
        assert.equal(restInherited.status, 200, restInherited.body);
        const restInheritedData = dataOf(restInherited);
        assert.equal(restInheritedData.color, null);
        assert.equal(restInheritedData.style, null);
        assert.equal(restInheritedData.width, null);

        // Повторный импорт того же архива не затирает оформление.
        await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );
        const reimported = readStyles();
        assert.deepEqual(
          {
            color: reimported.styled?.color ?? null,
            style: reimported.styled?.style ?? null,
            width: reimported.styled?.width ?? null,
          },
          { color: '#ff0000', style: 'dashed', width: 3 },
          'повторный импорт не затирает оверрайд',
        );
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('импорт в свежую сеть сохраняет ms-метки ребра', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-link-ms-${randomUUID()}.etnx`);
      const stamp = `LNKMS ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const nid = ctx.networkId;

        const linkProperty = await call(ctx, 'POST', `/networks/${nid}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProperty.status, 201, linkProperty.body);
        const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;

        const createThought = async (title: string): Promise<string> => {
          const res = await call(ctx, 'POST', `/networks/${nid}/thoughts`, {
            title,
            create_link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          assert.equal(res.status, 201, res.body);
          return dataOf(res).id as string;
        };
        const t1Id = await createThought(`${stamp} A`);
        const t2Id = await createThought(`${stamp} B`);
        const link = await call(ctx, 'POST', `/networks/${nid}/thoughts/batch`, {
          ids: [t1Id],
          op: 'link_parents',
          args: { parent_ids: [t2Id], link_type_id: linkTypeId },
        });
        assert.equal(link.status, 200, link.body);
        const linkId = (
          ctx.ndb.prepare('SELECT id FROM links_v WHERE type_id = ? LIMIT 1').get(linkTypeId) as {
            id: string;
          }
        ).id;
        // Правка двигает `updated_at_ms`, чтобы пара меток была содержательной.
        const patch = await call(ctx, 'PATCH', `/networks/${nid}/links/${linkId}`, { width: 2 });
        assert.equal(patch.status, 200, patch.body);

        type MsRow = { created_at_ms: number; updated_at_ms: number };
        const source = ctx.ndb
          .prepare('SELECT created_at_ms, updated_at_ms FROM links_v WHERE id = ?')
          .get(linkId) as MsRow;
        assert.ok(typeof source.created_at_ms === 'number' && source.created_at_ms > 0);
        assert.ok(typeof source.updated_at_ms === 'number' && source.updated_at_ms > 0);

        await exportToEtnx(
          ctx.ndb,
          [ctx.homeId, t1Id, t2Id],
          {
            include_types: true,
            include_attachments: true,
            include_chronology: true,
            include_subtree: true,
            subtree_depth: 2,
          },
          { network_id: nid, network_name: nid, user_id: 'test' },
          outPath,
        );
        const archive = readFileSync(outPath);

        // `collectLinks` отдаёт DTO `Link` — ms едут в манифест как есть.
        const manifest = await readManifestFromBuffer(archive, logger);
        const manifestLink = manifest.links.find((l) => l.id === linkId);
        assert.ok(manifestLink, 'ребро в манифесте');
        assert.equal(manifestLink.created_at_ms, source.created_at_ms);
        assert.equal(manifestLink.updated_at_ms, source.updated_at_ms);

        const createdB = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
        assert.equal(createdB.status, 201, createdB.body);
        netB = dataOf(createdB).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );

        const readMs = (): MsRow | undefined =>
          ndbB
            .prepare('SELECT created_at_ms, updated_at_ms FROM links_v WHERE id = ?')
            .get(linkId) as MsRow | undefined;
        const imported = readMs();
        assert.ok(imported !== undefined, 'ребро импортировано');
        assert.equal(imported.created_at_ms, source.created_at_ms, 'created_at_ms перенесён');
        assert.equal(imported.updated_at_ms, source.updated_at_ms, 'updated_at_ms перенесён');

        // REST-карточка ребра несёт ненулевые ms: по ним клиент рисует даты
        // на вкладке «Метаданные» (fallback `?? created_at` не срабатывает
        // на 0).
        const rest = await call(ctx, 'GET', `/networks/${netB}/links/${linkId}`);
        assert.equal(rest.status, 200, rest.body);
        const restData = dataOf(rest);
        assert.equal(restData.created_at_ms, source.created_at_ms);
        assert.equal(restData.updated_at_ms, source.updated_at_ms);
        const domain = getLink(ndbB, linkId);
        assert.ok(domain !== null);
        assert.equal(domain.created_at_ms, source.created_at_ms);
        assert.equal(domain.updated_at_ms, source.updated_at_ms);

        // Повторный импорт того же архива не затирает метки.
        await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );
        const reimported = readMs();
        assert.ok(reimported !== undefined);
        assert.equal(reimported.created_at_ms, source.created_at_ms);
        assert.equal(reimported.updated_at_ms, source.updated_at_ms);
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('технические рёбра импорта несут ms, согласованные с ISO', async () => {
      const ctx = await buildRestContext();
      const stamp = `TECH ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const now = new Date().toISOString();
        const propId = randomUUID();
        const t1Id = randomUUID();
        const t2Id = randomUUID();
        // Легаси `thought_ref` (архив до 0.8.1): импорт конвертирует свойство
        // в свойство-связь и материализует ребро из значения (import-service,
        // фаза 8), а не строку property_values.
        const manifest = {
          format: 'etnx',
          version: ETNX_VERSION,
          exported_at: now,
          source: { network_id: 'src', network_name: 'src', user_id: 'seed' },
          thought_types: [],
          link_types: [],
          properties: [
            {
              id: propId,
              name: `${stamp} ссылка`,
              value_type: 'thought_ref',
              config: { multiple: true },
              description: null,
              created_at: now,
              updated_at: now,
              created_by: 'seed',
            },
          ],
          type_properties: [],
          // Обе мысли — корни (входящих links нет): импорт создаст им
          // корневые рёбра к parent_thought_id (фаза 10).
          thoughts: [
            {
              id: t1Id,
              title: `${stamp} источник`,
              type_id: null,
              icon: null,
              icon_kind: 'emoji',
              active: true,
              created_at: now,
              created_by: 'seed',
            },
            {
              id: t2Id,
              title: `${stamp} цель`,
              type_id: null,
              icon: null,
              icon_kind: 'emoji',
              active: true,
              created_at: now,
              created_by: 'seed',
            },
          ],
          thought_synonyms: [],
          links: [],
          comments: [],
          comment_targets: [],
          property_values: [
            {
              owner_type: 'thought',
              owner_id: t1Id,
              property_id: propId,
              value: [t2Id],
              updated_at: now,
            },
          ],
          attachments: [],
        };
        const archive = await archiveOf(manifest);

        const createdB = await call(ctx, 'POST', '/networks', {
          display_name: `${stamp} B`,
        });
        assert.equal(createdB.status, 201, createdB.body);
        netB = dataOf(createdB).id as string;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        const result = await importFromEtnx(
          ndbB,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: homeB.id },
          logger,
        );
        assert.ok(result.links_created >= 3, 'legacy-ребро и корневые рёбра импортированы');

        type LinkMsRow = {
          id: string;
          created_at: string;
          updated_at: string;
          created_at_ms: number;
          updated_at_ms: number;
        };
        const assertMs = (row: LinkMsRow, label: string): void => {
          assert.ok(row.created_at_ms > 0, `${label}: created_at_ms не 0`);
          assert.ok(row.updated_at_ms > 0, `${label}: updated_at_ms не 0`);
          assert.equal(row.created_at_ms, Date.parse(row.created_at), `${label}: created_at_ms ↔ created_at`);
          assert.equal(row.updated_at_ms, Date.parse(row.updated_at), `${label}: updated_at_ms ↔ updated_at`);
        };

        // (а) ребро, материализованное из значения свойства-связи.
        const prop = listNetworkProperties(ndbB).find((p) => p.name === `${stamp} ссылка`);
        assert.ok(prop, 'свойство-связь импортировано');
        const legacyTypeId = (prop.config as unknown as Json).link_type_id as string;
        const legacyLink = ndbB
          .prepare(
            `SELECT id, created_at, updated_at, created_at_ms, updated_at_ms
               FROM links_v WHERE type_id = ?`,
          )
          .get(legacyTypeId) as LinkMsRow | undefined;
        assert.ok(legacyLink, 'ребро из значения свойства создано');
        assertMs(legacyLink, 'ребро из значения свойства');
        const legacyDomain = getLink(ndbB, legacyLink.id);
        assert.ok(legacyDomain !== null);
        assert.equal(legacyDomain.created_at_ms, Date.parse(legacyDomain.created_at));
        const legacyRest = await call(ctx, 'GET', `/networks/${netB}/links/${legacyLink.id}`);
        assert.equal(legacyRest.status, 200, legacyRest.body);
        const legacyRestData = dataOf(legacyRest);
        assert.equal(legacyRestData.created_at_ms, Date.parse(legacyRestData.created_at as string));

        // (б) корневое ребро импорта (мысль → parent_thought_id).
        const resolvedT1 = result.thoughtIdRemap.get(t1Id);
        assert.equal(typeof resolvedT1, 'string');
        const rootLink = ndbB
          .prepare(
            `SELECT id, created_at, updated_at, created_at_ms, updated_at_ms
               FROM links_v WHERE source_id = ? AND target_id = ? AND type_id IS NULL`,
          )
          .get(homeB.id, resolvedT1) as LinkMsRow | undefined;
        assert.ok(rootLink, 'корневое ребро импорта создано');
        assertMs(rootLink, 'корневое ребро');
        const rootDomain = getLink(ndbB, rootLink.id);
        assert.ok(rootDomain !== null);
        assert.equal(rootDomain.created_at_ms, Date.parse(rootDomain.created_at));
        const rootRest = await call(ctx, 'GET', `/networks/${netB}/links/${rootLink.id}`);
        assert.equal(rootRest.status, 200, rootRest.body);
        const rootRestData = dataOf(rootRest);
        assert.equal(rootRestData.created_at_ms, Date.parse(rootRestData.created_at as string));
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);
