/**
 * Импорт `.etnx`: проверка существования `parent_thought_id` до транзакции
 * (ошибка ab854c72-a6f7-4e16-83bb-e3ce408be824).
 *
 * REST-маршрут `POST /import/commit` проверял родителя до импорта, а MCP
 * `import.subgraph` передавал `parent_thought_id` в домен без проверки; FK на
 * `links` сняты миграциями слоёв и троек, поэтому импорт создавал живую связь
 * с несуществующим источником (висячее ребро). Проверка перенесена в домен
 * (`applyManifest` до `ndb.transaction`) — одна для обоих каналов:
 * отсутствующий родитель — `NOT_FOUND`, сеть не меняется.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import type { NetworkDb } from '../src/db/network-db.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

/** Собрать zip в память: временных файлов на диске не остаётся. */
async function buildZipBuffer(entries: Array<{ name: string; data: Buffer | string }>): Promise<Buffer> {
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
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  return await done;
}

/** Полный валидный манифест формата 1.2 с одной мыслью. */
function manifestWithOneThought(): Json {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'test', network_name: 'test', user_id: 'test' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title: `TEST ab854c72 ${randomUUID().slice(0, 8)}`,
        type_id: null,
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        marked_for_deletion: false,
        marked_for_deletion_at: null,
        marked_for_deletion_by: null,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: now,
        updated_at: now,
        created_by: 'test',
        updated_by: 'test',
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
}

/** Архив с одним `manifest.json`. */
async function archiveOf(manifest: Json): Promise<Buffer> {
  return await buildZipBuffer([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
  ]);
}

/** SHA-256 всех логических таблиц сети (все слои для ветвимых таблиц). */
function networkSnapshot(ndb: NetworkDb): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
    let rows: unknown[];
    if (name === 'layers') {
      rows = ndb.prepare('SELECT * FROM layers ORDER BY id').all();
    } else {
      rows = ndb.prepare(`SELECT * FROM "${name}"`).all();
    }
    const serialized = rows.map((row) => JSON.stringify(row)).sort();
    hash.update(`${name}\u0000${serialized.join('\u0001')}\u0002`);
  }
  return hash.digest('hex');
}

/** SHA-256 строк основы (как `baseSnapshot` в import-layer-write.test.ts). */
function baseSnapshot(ndb: NetworkDb): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
    const cols = (ndb.pragma(`table_info("${name}")`) as Array<{ name: string }>).map((c) => c.name);
    let rows: unknown[];
    if (cols.includes('layer_id')) {
      rows = ndb.prepare(`SELECT * FROM "${name}" WHERE layer_id = ?`).all(BASE_LAYER_ID);
    } else if (name === 'layers') {
      rows = ndb.prepare('SELECT * FROM layers WHERE id = ?').all(BASE_LAYER_ID);
    } else {
      rows = ndb.prepare(`SELECT * FROM "${name}"`).all();
    }
    const serialized = rows.map((row) => JSON.stringify(row)).sort();
    hash.update(`${name}\u0000${serialized.join('\u0001')}\u0002`);
  }
  return hash.digest('hex');
}

/** Число живых рёбер с источником `sourceId` (все слои — физическая проверка). */
function linksFrom(ndb: NetworkDb, sourceId: string): number {
  const row = ndb
    .prepare('SELECT COUNT(*) AS n FROM links WHERE source_id = ? AND deleted = 0')
    .get(sourceId) as { n: number };
  return row.n;
}

/** Число мыслей с указанным заголовком. */
function thoughtsWithTitle(ndb: NetworkDb, title: string): number {
  const row = ndb
    .prepare('SELECT COUNT(*) AS n FROM thoughts WHERE title = ?')
    .get(title) as { n: number };
  return row.n;
}

const jsonHeaders = (ctx: RestTestContext): Record<string, string> => ({
  ...authHeaders(ctx),
  'content-type': 'application/json',
});

describe(
  'импорт .etnx: parent_thought_id проверяется в домене до транзакции (ab854c72)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST commit: несуществующий родитель — NOT_FOUND, сеть не меняется', async () => {
      const ctx = await buildRestContext();
      try {
        const manifest = manifestWithOneThought();
        const title = (manifest.thoughts as Json[])[0]!.title as string;
        const archive = await archiveOf(manifest);
        const missingParent = randomUUID();
        const before = networkSnapshot(ctx.ndb);
        const beforeBase = baseSnapshot(ctx.ndb);

        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: jsonHeaders(ctx),
          payload: {
            archive_b64: archive.toString('base64'),
            parent_thought_id: missingParent,
          },
        });

        assert.equal(res.statusCode, 404, res.body);
        assert.equal((res.json().error as { code: string }).code, 'NOT_FOUND');
        assert.equal(thoughtsWithTitle(ctx.ndb, title), 0, 'мысль не создана');
        assert.equal(linksFrom(ctx.ndb, missingParent), 0, 'висячего ребра нет');
        assert.equal(networkSnapshot(ctx.ndb), before, 'снимок сети до и после совпадает');
        assert.equal(baseSnapshot(ctx.ndb), beforeBase, 'снимок основы до и после совпадает');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP import.subgraph: несуществующий родитель — NOT_FOUND, ни мыслей, ни висячего ребра', async () => {
      const ctx = await buildRestContext({
        config: {
          mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
        },
      });
      try {
        const manifest = manifestWithOneThought();
        const title = (manifest.thoughts as Json[])[0]!.title as string;
        const archive = await archiveOf(manifest);
        const missingParent = randomUUID();

        const init = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'import-parent-existence-test', version: '0.0.1' },
            },
          },
        });
        assert.equal(init.statusCode, 200, init.body.slice(0, 300));
        const sessionId = init.headers['mcp-session-id'];
        assert.equal(typeof sessionId, 'string');

        const before = networkSnapshot(ctx.ndb);
        const beforeBase = baseSnapshot(ctx.ndb);

        const res = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId as string,
          },
          payload: {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'etn.ops',
              arguments: {
                action: 'import.subgraph',
                confirm: true,
                params: {
                  network_id: ctx.networkId,
                  source: { kind: 'etnx_base64', content_base64: archive.toString('base64') },
                  parent_thought_id: missingParent,
                },
              },
            },
          },
        });
        assert.equal(res.statusCode, 200, res.body.slice(0, 300));
        const result = res.json().result as {
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        const text = result.content?.[0]?.text ?? '';
        assert.equal(result.isError, true, text.slice(0, 300));
        assert.match(text, /ETN error \[NOT_FOUND\]/, text.slice(0, 300));

        assert.equal(thoughtsWithTitle(ctx.ndb, title), 0, 'мысль не создана');
        assert.equal(linksFrom(ctx.ndb, missingParent), 0, 'висячего ребра нет');
        assert.equal(networkSnapshot(ctx.ndb), before, 'снимок сети до и после совпадает');
        assert.equal(baseSnapshot(ctx.ndb), beforeBase, 'снимок основы до и после совпадает');
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
