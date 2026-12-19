/**
 * Временная мера до техпроекта `6d4161de-1751-4a9a-992d-4042c55c07e1`
 * (задача 8d7ba446): импорт `.etnx` в сессии небазового слоя отклоняется
 * доменной ошибкой до записи.
 *
 * Писатели `applyManifest` адресуют физические таблицы основы независимо от
 * слоя соединения (ошибка 49450704), поэтому в сессии слоя импорт менял бы
 * основу, а на надгробиях слоя давал бы дубль мысли, молчаливый пропуск
 * комментария или сырую `SQLITE_CONSTRAINT_UNIQUE`. Мера закрывает весь класс
 * на входе — REST `preview`/`commit` и MCP-импорт через те же доменные
 * функции — и снимается вместе с техпроектом.
 *
 * Проверяется:
 *   * в сессии слоя `preview` и `commit` отвечают `VALIDATION_ERROR` с
 *     `details.code = import_layer_unsupported`, называют текущий слой и
 *     подсказывают переключиться на основу; ни одна таблица сети не меняется —
 *     ни основа, ни слой;
 *   * в сессии основы импорт работает как раньше (превью и commit);
 *   * MCP-фасад (`dry_run`/`subgraph` → `planImportFromBuffer`, импорт →
 *     `importFromBuffer`) отклоняется до чтения архива.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError, ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import {
  assertEtnxImportInBaseLayer,
  previewFromEtnx,
} from '../src/domain/import-service.js';
import {
  importFromBuffer,
  planImportFromBuffer,
} from '../src/domain/import-service-mcp.js';
import { createLogger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const LAYER_TITLE = 'Слой импорта';
const LAYER_A = '77777777-7777-4777-8777-777777777777';
const USER = 'user-import-layer';
const log = createLogger('silent');

/** Минимальный валидный манифест 1.1 с одной мыслью и без вложений. */
function buildManifest(networkId: string): { manifest: unknown; thoughtId: string; title: string } {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  const title = `TEST 8d7ba446 — импорт в слой ${randomUUID().slice(0, 8)}`;
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: networkId, network_name: networkId, user_id: 'seed' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title,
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
    property_values: [],
    attachments: [],
    publications: [],
    publication_order: [],
    publication_exclusions: [],
    shelves: [],
    shelf_items: [],
  };
  return { manifest, thoughtId, title };
}

/** Собрать zip в память: архив не касается диска. */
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

/** Создать слой через REST; возвращает его DTO. */
async function createLayer(
  ctx: RestTestContext,
  title: string,
): Promise<{ id: string; title: string }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/layers`,
    headers: authHeaders(ctx),
    payload: { title },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  const data = res.json().data as { id: string; title: string };
  return data;
}

/** Выбрать слой сессии текущим (без `Client-Id` — та же сессия, что у импорта). */
async function selectLayer(ctx: RestTestContext, layerId: string): Promise<void> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
    headers: authHeaders(ctx),
    payload: {},
  });
  assert.equal(res.statusCode, 200, res.body?.toString());
}

/** `POST /import/preview` с архивом в теле. */
async function preview(ctx: RestTestContext, archive: Buffer) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(JSON.stringify({ archive_b64: archive.toString('base64') })),
  });
}

/** `POST /import/commit` с архивом в теле; родитель — HOME сети. */
async function commit(ctx: RestTestContext, archive: Buffer) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(
      JSON.stringify({ archive_b64: archive.toString('base64'), parent_thought_id: ctx.homeId }),
    ),
  });
}

/**
 * Снимок числа строк всех таблиц сети (физические строки всех слоёв сразу):
 * отказ импорта не имеет права менять ни одну таблицу — ни основу, ни слой.
 */
function tableCounts(ndb: NetworkDb): Record<string, number> {
  const tables = ndb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const row = ndb.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c: number };
    counts[name] = row.c;
  }
  return counts;
}

/** Проверка формы отказа импорта в слой (общая для REST и домена). */
function assertLayerRefusal(err: EtnError): true {
  assert.equal(err.code, 'VALIDATION_ERROR');
  assert.deepEqual(err.details, {
    code: 'import_layer_unsupported',
    layer_id: LAYER_A,
    layer_title: LAYER_TITLE,
  });
  assert.match(err.message, new RegExp(`"${LAYER_TITLE}"`));
  assert.match(err.message, /is not supported yet/);
  assert.match(err.message, /base layer/);
  return true;
}

describe(
  'импорт .etnx: временный отказ в сессии небазового слоя (8d7ba446)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST: preview и commit в сессии слоя отклонены, ни одна таблица не меняется', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = await createLayer(ctx, LAYER_TITLE);
        await selectLayer(ctx, layer.id);

        const { manifest, title } = buildManifest(ctx.networkId);
        const archive = await archiveOf(manifest);
        const before = tableCounts(ctx.ndb);

        const previewRes = await preview(ctx, archive);
        assert.equal(previewRes.statusCode, 422, previewRes.body?.toString());
        const previewErr = previewRes.json().error as {
          code: string;
          message: string;
          details: unknown;
        };
        assert.equal(previewErr.code, 'VALIDATION_ERROR');
        assert.deepEqual(previewErr.details, {
          code: 'import_layer_unsupported',
          layer_id: layer.id,
          layer_title: LAYER_TITLE,
        });
        assert.match(previewErr.message, /Слой импорта/);
        assert.match(previewErr.message, /is not supported yet/);
        assert.match(previewErr.message, /base layer/);

        const commitRes = await commit(ctx, archive);
        assert.equal(commitRes.statusCode, 422, commitRes.body?.toString());
        const commitErr = commitRes.json().error as {
          code: string;
          message: string;
          details: unknown;
        };
        assert.equal(commitErr.code, 'VALIDATION_ERROR');
        assert.deepEqual(commitErr.details, {
          code: 'import_layer_unsupported',
          layer_id: layer.id,
          layer_title: LAYER_TITLE,
        });

        // Основа и слой без изменений: физические строки всех таблиц сети.
        assert.deepEqual(tableCounts(ctx.ndb), before);
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM thoughts WHERE title = ?').get(title),
          undefined,
          'мысль манифеста не должна появиться ни в одном слое',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: в сессии основы preview и commit работают как раньше', async () => {
      const ctx = await buildRestContext();
      try {
        const { manifest, title } = buildManifest(ctx.networkId);
        const archive = await archiveOf(manifest);

        const previewRes = await preview(ctx, archive);
        assert.equal(previewRes.statusCode, 200, previewRes.body?.toString());
        const previewData = previewRes.json().data as { counts: { thoughts: number } };
        assert.equal(previewData.counts.thoughts, 1);

        const commitRes = await commit(ctx, archive);
        assert.equal(commitRes.statusCode, 200, commitRes.body?.toString());
        const summary = commitRes.json().data as { thoughts_created: number };
        assert.equal(summary.thoughts_created, 1);

        const row = ctx.ndb
          .prepare('SELECT layer_id FROM thoughts WHERE title = ?')
          .get(title) as { layer_id: string } | undefined;
        assert.ok(row !== undefined, 'мысль манифеста импортирована в основу');
        assert.equal(row.layer_id, BASE_LAYER_ID);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP-фасад: план и импорт отклоняются до чтения архива', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const now = new Date().toISOString();
        ndb
          .prepare(
            `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
             VALUES (?, ?, ?, 0, 1, 'u', ?, ?)`,
          )
          .run(LAYER_A, BASE_LAYER_ID, LAYER_TITLE, now, now);
        ndb.useLayer(LAYER_A);

        // Пустой буфер доказывает, что отказ срабатывает до разбора архива:
        // путь `etn.import.dry_run`/`etn.import.subgraph`.
        await assert.rejects(
          () => planImportFromBuffer(ndb, Buffer.alloc(0), undefined, log),
          assertLayerRefusal,
        );
        // Путь фактического импорта `etn.import.subgraph`.
        await assert.rejects(
          () =>
            importFromBuffer(
              ndb,
              Buffer.alloc(0),
              { actorUserId: USER, parentThoughtId: randomUUID() },
              log,
              undefined,
            ),
          assertLayerRefusal,
        );
        // Доменное превью (REST-точка `preview`) — та же проверка.
        await assert.rejects(
          () => previewFromEtnx(ndb, Buffer.alloc(0), log),
          assertLayerRefusal,
        );

        // В основе проверка пропускает импорт дальше — отказ даёт уже разбор
        // пустого архива, а не слой (мера не задевает основу).
        ndb.useLayer(BASE_LAYER_ID);
        assert.doesNotThrow(() => assertEtnxImportInBaseLayer(ndb));
        await assert.rejects(
          () => previewFromEtnx(ndb, Buffer.alloc(0), log),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.notDeepEqual(err.details, {
              code: 'import_layer_unsupported',
              layer_id: LAYER_A,
              layer_title: LAYER_TITLE,
            });
            return true;
          },
        );
      } finally {
        ndb.close();
      }
    });
  },
);
