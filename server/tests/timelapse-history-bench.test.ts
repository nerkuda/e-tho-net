/**
 * Замер выдачи метаданных истории таймлапса на профиле 30k/300k (0.18.1,
 * задача 3ebe4827; контракт `31f2bcdc`, требование `00ef739e`).
 *
 * Профиль генератора бенчмарка (`client/scripts/timelapse-bench/dataset.mjs` —
 * только генератор данных, клиентские файлы не трогаются): 30 000 мыслей,
 * 299 945 связей, дневниковые записи с целями. Замер идёт через реальный
 * маршрут `GET /api/v1/networks/:id/timelapse-history` с процессным
 * reader-пулом (таймаут задачи 30 с — укладка с запасом), затем повторный 200
 * из кэша, 304 по If-None-Match и сжатый ответ (`br`).
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BASE_LAYER_ID, type TimelapseHistory } from '@etn/shared';

import { closeReaderPool, configureReaderPool } from '../src/db/reader-pool.js';
import { resetViewResultCache } from '../src/domain/view-result-cache.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Данные бенчмарка: только генератор, клиентские файлы не трогаем. */
interface DatasetModule {
  PROFILES: { full: unknown };
  generateGraph(profile: unknown): {
    nodeCount: number;
    edgeCount: number;
    nodeT: Float32Array;
    nodeActive: Uint8Array;
    edgeSource: Uint32Array;
    edgeTarget: Uint32Array;
    edgeT: Float32Array;
  };
  mulberry32(seed: number): () => number;
}

const dataset = createRequire(import.meta.url)(
  '../../client/scripts/timelapse-bench/dataset.mjs',
) as DatasetModule;

/** Таймаут задачи reader-пула по умолчанию (контракт 00ef739e / пул 30 с). */
const POOL_TASK_TIMEOUT_MS = 30_000;
/** Требуемый запас к таймауту: укладка не более половины бюджета. */
const BUDGET_MS = POOL_TASK_TIMEOUT_MS / 2;

/** Детерминированные UUID-подобные строки (псевдослучайные 32 hex). */
function makeIds(count: number, seed: number): string[] {
  const rng = dataset.mulberry32(seed);
  const hex8 = (n: number): string => (n >>> 0).toString(16).padStart(8, '0');
  const ids = new Array<string>(count);
  for (let i = 0; i < count; i += 1) {
    const a = Math.floor(rng() * 0x100000000) >>> 0;
    const b = Math.floor(rng() * 0x100000000) >>> 0;
    const c = Math.floor(rng() * 0x100000000) >>> 0;
    const d = Math.floor(rng() * 0x100000000) >>> 0;
    ids[i] =
      `${hex8(a)}-${hex8(b & 0xffff)}-4${hex8((b >>> 16) & 0xfff).slice(1)}` +
      `-a${hex8(c & 0xfff).slice(1)}-${hex8(c >>> 12)}${hex8(d).slice(0, 4)}`.slice(0, 36);
  }
  return ids;
}

const BASE_MS = Date.UTC(2020, 0, 1);
const SPAN_MS = 6 * 365 * 24 * 3600 * 1000;
const DIARY_COUNT = 3_000;

describe(
  'замер timelapse-history 30k/300k (операция 31f2bcdc)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;

    beforeEach(async () => {
      resetViewResultCache();
      await closeReaderPool();
      ctx = await buildRestContext();
    });

    afterEach(async () => {
      await closeReaderPool();
      await closeRestContext(ctx);
    });

    it('снимок 30k мыслей / ~300k связей укладывается в таймаут пула с запасом; кэш и 304 работают', async (t) => {
      const ndb = ctx.ndb;
      const graph = dataset.generateGraph(dataset.PROFILES.full);
      const nodeIds = makeIds(graph.nodeCount, 0x12345678);
      const linkIds = makeIds(graph.edgeCount, 0x9abcdef0);
      const diaryIds = makeIds(DIARY_COUNT, 0xdecafbad);
      const targetIds = makeIds(DIARY_COUNT * 2, 0xfeedface);
      const iso = (ms: number): string => new Date(ms).toISOString();

      const insertStart = performance.now();
      const insertThought = ndb.prepare(
        `INSERT INTO thoughts
           (id, layer_id, title, title_norm, created_at, created_by, updated_at, updated_by,
            content_changed_at, actuality_changed_at, active, marked_for_deletion, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, 'u', ?, 'u', ?, ?, ?, ?, 0, 0)`,
      );
      const insertLink = ndb.prepare(
        `INSERT INTO links
           (id, layer_id, source_id, target_id, created_at, updated_at,
            created_by, updated_by, content_changed_at, actuality_changed_at,
            active, marked_for_deletion, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, 'u', 'u', ?, ?, ?, ?, 0, 0)`,
      );
      ndb.transaction(() => {
        for (let i = 0; i < graph.nodeCount; i += 1) {
          const created = BASE_MS + Math.floor(graph.nodeT[i]! * SPAN_MS);
          const content =
            i % 3 === 0 ? created + Math.floor((SPAN_MS / 20) * ((i % 7) / 7)) : created;
          const actuality = i % 13 === 12 ? created + Math.floor(SPAN_MS / 5) : created;
          const createdIso = iso(created);
          insertThought.run(
            nodeIds[i]!,
            BASE_LAYER_ID,
            `T${i}`,
            `t${i}`,
            createdIso,
            createdIso,
            iso(content),
            iso(actuality),
            graph.nodeActive[i] === 1 ? 1 : 0,
            i % 97 === 0 ? 1 : 0,
          );
        }
        for (let e = 0; e < graph.edgeCount; e += 1) {
          const created = BASE_MS + Math.floor(graph.edgeT[e]! * SPAN_MS);
          const actuality = e % 41 === 0 ? created + Math.floor(SPAN_MS / 30) : created;
          const createdIso = iso(created);
          insertLink.run(
            linkIds[e]!,
            BASE_LAYER_ID,
            nodeIds[graph.edgeSource[e]!]!,
            nodeIds[graph.edgeTarget[e]!]!,
            createdIso,
            createdIso,
            createdIso,
            iso(actuality),
            e % 53 !== 0 ? 1 : 0,
            e % 211 === 0 ? 1 : 0,
          );
        }
      });

      const insertComment = ndb.prepare(
        `INSERT INTO comments
           (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
            valid_from, valid_to, version, created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms, use_time)
         VALUES (?, ?, 'thought', ?, 'chronological', NULL, 'x', '<p>x</p>', ?, ?, 1, ?, ?, 'u', 'u', 0, 0, 0)`,
      );
      const insertTarget = ndb.prepare(
        `INSERT INTO comment_targets (id, layer_id, comment_id, owner_type, owner_id)
         VALUES (?, ?, ?, 'thought', ?)`,
      );
      const layerBase = BASE_LAYER_ID;
      let targetCursor = 0;
      ndb.transaction(() => {
        for (let i = 0; i < DIARY_COUNT; i += 1) {
          const from = BASE_MS + Math.floor((i / DIARY_COUNT) * SPAN_MS);
          const owner = nodeIds[(i * 7) % graph.nodeCount]!;
          insertComment.run(
            diaryIds[i]!,
            layerBase,
            owner,
            iso(from),
            iso(from + 86_400_000),
            iso(from),
            iso(from),
          );
          insertTarget.run(targetIds[targetCursor++]!, layerBase, diaryIds[i]!, owner);
          if (i % 3 === 0) {
            insertTarget.run(
              targetIds[targetCursor++]!,
              layerBase,
              diaryIds[i]!,
              nodeIds[(i * 13 + 5) % graph.nodeCount]!,
            );
          }
        }
      });
      const insertMs = Math.round(performance.now() - insertStart);
      const expectedDiaryRows = targetCursor;
      const expectedThoughts = graph.nodeCount + 1; // + HOME сети

      // Процессный пул с таймаутом по умолчанию (30 с) — как на сервере.
      configureReaderPool({ size: 1, taskTimeoutMs: POOL_TASK_TIMEOUT_MS });
      const url = `/api/v1/networks/${ctx.networkId}/timelapse-history`;

      const firstStart = performance.now();
      const first = await ctx.app.inject({
        method: 'GET',
        url,
        headers: authHeaders(ctx),
      });
      const firstMs = Math.round(performance.now() - firstStart);
      assert.equal(first.statusCode, 200, `статус первого ответа: ${first.statusCode}`);
      const etag = String(first.headers['etag']);
      assert.match(etag, /^"[0-9a-f]{64}"$/);
      const rawBytes = first.rawPayload.length;

      let parsed: { data: TimelapseHistory } | null = JSON.parse(first.body) as {
        data: TimelapseHistory;
      };
      assert.equal(parsed.data.thoughts.length, expectedThoughts, 'thoughts в снимке');
      assert.equal(parsed.data.links.length, graph.edgeCount, 'links в снимке');
      assert.equal(parsed.data.diary.length, expectedDiaryRows, 'diary в снимке');
      const sampleThought = parsed.data.thoughts[1]!;
      assert.equal(sampleThought.length, 6);
      const sampleLink = parsed.data.links[0]!;
      assert.equal(sampleLink.length, 11);
      parsed = null;

      const cachedStart = performance.now();
      const cached = await ctx.app.inject({
        method: 'GET',
        url,
        headers: authHeaders(ctx),
      });
      const cachedMs = Math.round(performance.now() - cachedStart);
      assert.equal(cached.statusCode, 200);
      assert.equal(cached.headers['etag'], etag);
      assert.equal(cached.rawPayload.length, rawBytes);

      const notModifiedStart = performance.now();
      const notModified = await ctx.app.inject({
        method: 'GET',
        url,
        headers: { ...authHeaders(ctx), 'if-none-match': etag },
      });
      const notModifiedMs = Math.round(performance.now() - notModifiedStart);
      assert.equal(notModified.statusCode, 304);
      assert.equal(notModified.rawPayload.length, 0);

      const brStart = performance.now();
      const br = await ctx.app.inject({
        method: 'GET',
        url,
        headers: { ...authHeaders(ctx), 'accept-encoding': 'br' },
      });
      const brMs = Math.round(performance.now() - brStart);
      assert.equal(br.statusCode, 200);
      assert.equal(br.headers['content-encoding'], 'br');
      const brBytes = br.rawPayload.length;
      const restored = zlib.brotliDecompressSync(br.rawPayload);
      const restoredParsed = JSON.parse(restored.toString('utf8')) as {
        data: TimelapseHistory;
      };
      assert.equal(restoredParsed.data.thoughts.length, expectedThoughts);
      assert.equal(restoredParsed.data.links.length, graph.edgeCount);
      assert.equal(restoredParsed.data.diary.length, expectedDiaryRows);

      const summary =
        `timelapse-history 30k/300k: строки thoughts=${expectedThoughts}, links=${graph.edgeCount}, diary=${expectedDiaryRows}; ` +
        `вставка ${insertMs} мс; снимок JSON ${rawBytes} Б; ` +
        `первый ответ через пул (таймаут ${POOL_TASK_TIMEOUT_MS} мс) ${firstMs} мс; ` +
        `кэш-попадание ${cachedMs} мс; 304 ${notModifiedMs} мс; ` +
        `br → ${brBytes} Б (${((brBytes / rawBytes) * 100).toFixed(1)} %), ${brMs} мс`;
      t.diagnostic(summary);

      // Укладка в таймаут пула с запасом (не более половины бюджета).
      assert.ok(
        firstMs < BUDGET_MS,
        `первый ответ не уложился в запас к таймауту пула (${BUDGET_MS} мс): ${summary}`,
      );
    });
  },
);
