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
import { describe, it } from 'node:test';

import { exportToEtnx } from '../src/domain/export-service.js';
import { importFromEtnx, readManifestFromBuffer } from '../src/domain/import-service.js';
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
  method: 'POST' | 'PUT' | 'PATCH',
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
  },
);
