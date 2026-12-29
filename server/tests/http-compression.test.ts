/**
 * Сжатие ответов сервера (0.18.1, задача ad25a8b4; ADR `3d8f580c`): gzip/br
 * по `Accept-Encoding` через `@fastify/compress` (`server/src/http/server.ts`).
 *
 * Покрытие:
 *   * согласование `Accept-Encoding` и q-весов: `br` при равенстве, большее q
 *     побеждает, `identity` без заголовка / с `q=0` / с неизвестным кодеком;
 *   * заголовки сжатого ответа: `content-encoding`, `vary: accept-encoding`,
 *     снятый `content-length`, тело восстанавливается побайтово;
 *   * порог 1024 Б: короткий ответ не сжимается;
 *   * не сжимаются: `application/zip`, `text/event-stream`, маршрут с
 *     `compress: false` — и реальная бинарная отдача вложения `text/plain`;
 *   * реальный REST-маршрут (чтение комментария) отдаётся сжатым;
 *   * замер снимка timelapse-history 30k/300k (генератор профиля бенчмарка
 *     `client/scripts/timelapse-bench/dataset.mjs` — только данные) через
 *     конвейер сервера: `br` и `gzip`, размер до/после, время.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';

import { SystemDb } from '../src/db/system-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { createServer } from '../src/http/server.js';
import { HTTP_COMPRESSION_THRESHOLD_BYTES } from '../src/http/server.js';
import { createLogger } from '../src/logger.js';
import { systemMigrationsDir } from '../src/paths.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  testServerConfig,
  type RestTestContext,
} from './rest-helpers.js';

/** Маркер в теле большого JSON — по нему проверяем восстановление. */
const BIG_MARKER = 'compress-marker-ok';

/** Большой JSON-ответ: ~10 КБ (больше порога). */
const bigJsonObject = { data: 'abcdefghij'.repeat(1024), marker: BIG_MARKER };
const bigJsonBody = JSON.stringify(bigJsonObject);

/** Текст вложения: ~6,4 КБ, `text/plain` (был бы сжат, если бы не `compress: false`). */
const attachmentText = 'attachment-line-0123456789\n'.repeat(200);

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

/**
 * Представительный снимок `GET /timelapse-history` по контракту 31f2bcdc:
 * `thoughts[]`, `links[]`, `diary[]` компактными массивами без имён полей.
 * Профиль 30 000 мыслей / 299 945 связей (бенчмарк 9afc5bb2).
 */
function buildTimelapseSnapshotJson(): { json: string; thoughts: number; links: number } {
  const graph = dataset.generateGraph(dataset.PROFILES.full);
  const base = Date.UTC(2020, 0, 1);
  const span = 6 * 365 * 24 * 3600 * 1000;
  const nodeIds = makeIds(graph.nodeCount, 0x12345678);
  const thoughts = new Array<unknown[]>(graph.nodeCount);
  for (let i = 0; i < graph.nodeCount; i += 1) {
    const created = base + Math.floor(graph.nodeT[i]! * span);
    const content =
      i % 3 === 0 ? created + Math.floor((span / 20) * ((i % 7) / 7)) : created;
    const actuality = i % 13 === 12 ? created + Math.floor(span / 5) : created;
    thoughts[i] = [
      nodeIds[i],
      created,
      content,
      actuality,
      graph.nodeActive[i] === 1,
      i % 97 === 0,
    ];
  }
  const linkIds = makeIds(graph.edgeCount, 0x9abcdef0);
  const links = new Array<unknown[]>(graph.edgeCount);
  for (let e = 0; e < graph.edgeCount; e += 1) {
    const created = base + Math.floor(graph.edgeT[e]! * span);
    links[e] = [
      linkIds[e],
      nodeIds[graph.edgeSource[e]!],
      nodeIds[graph.edgeTarget[e]!],
      created,
      e % 41 === 0 ? created + Math.floor(span / 30) : created,
      e % 53 !== 0,
      e % 211 === 0,
    ];
  }
  const diaryIds = makeIds(3000, 0xdecafbad);
  const diary = new Array<unknown[]>(3000);
  for (let i = 0; i < 3000; i += 1) {
    const from = base + Math.floor((i / 3000) * span);
    diary[i] = [diaryIds[i], nodeIds[(i * 7) % graph.nodeCount], from, from + 86_400_000];
  }
  const json = JSON.stringify({ thoughts, links, diary });
  return { json, thoughts: thoughts.length, links: links.length };
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Регистрирует тестовые маршруты (подключаются к тому же Fastify-инстансу). */
function registerProbeRoutes(app: FastifyInstance, getSnapshot: () => string): void {
  app.get('/api/v1/test/compress/json', async () => bigJsonObject);
  app.get('/api/v1/test/compress/small', async () => ({ ok: true }));
  app.get('/api/v1/test/compress/binary', async (_req, reply) =>
    reply.header('content-type', 'application/zip').send(Buffer.alloc(4096, 7)),
  );
  app.get('/api/v1/test/compress/sse', async (_req, reply) =>
    reply.header('content-type', 'text/event-stream').send(`data: ${'x'.repeat(4000)}\n\n`),
  );
  app.get('/api/v1/test/compress/opt-out', { compress: false }, async () => bigJsonObject);
  app.delete('/api/v1/test/compress/no-content', async (_req, reply) =>
    reply.code(204).send(),
  );
  app.get('/api/v1/test/compress/snapshot', async (_req, reply) =>
    reply.header('content-type', 'application/json; charset=utf-8').send(getSnapshot()),
  );
}

describe(
  'сжатие ответов сервера (задача ad25a8b4)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    describe('согласование Accept-Encoding, заголовки и замер', () => {
      let app: FastifyInstance;
      let sys: SystemDb;
      let dataDir: string;
      let snapshotJson = '';

      const inject = (
        url: string,
        acceptEncoding?: string,
        headers: Record<string, string> = {},
      ) =>
        app.inject({
          method: 'GET',
          url,
          headers: {
            ...headers,
            ...(acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding }),
          },
        });

      before(async () => {
        const db: Database.Database = new DatabaseConstructor(':memory:');
        db.pragma('foreign_keys = ON');
        runMigrations(db, systemMigrationsDir());
        sys = new SystemDb(db);
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-compress-'));
        // Маршруты-пробы должны быть добавлены ДО первого запроса: после
        // `ready()` Fastify маршруты не принимает.
        app = await createServer({
          config: testServerConfig(dataDir),
          systemDb: sys,
          logger: createLogger('silent'),
          dbHealth: async () => 'ok',
        });
        registerProbeRoutes(app, () => snapshotJson);
      });

      after(async () => {
        await app.close();
        sys.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
      });

      it('gzip: content-encoding, vary, снятый content-length, тело восстанавливается', async () => {
        const res = await inject('/api/v1/test/compress/json', 'gzip');
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-encoding'], 'gzip');
        assert.match(String(res.headers['vary'] ?? ''), /accept-encoding/i);
        assert.equal(res.headers['content-length'], undefined, 'content-length снят при сжатии');
        assert.ok(res.rawPayload.length < Buffer.byteLength(bigJsonBody));
        assert.deepEqual(
          JSON.parse(zlib.gunzipSync(res.rawPayload).toString('utf8')),
          bigJsonObject,
        );
      });

      it('br: brotli-поток восстанавливается', async () => {
        const res = await inject('/api/v1/test/compress/json', 'br');
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-encoding'], 'br');
        assert.match(String(res.headers['vary'] ?? ''), /accept-encoding/i);
        assert.deepEqual(
          JSON.parse(zlib.brotliDecompressSync(res.rawPayload).toString('utf8')),
          bigJsonObject,
        );
      });

      it('br и gzip в равных весах — выбирается br', async () => {
        const res = await inject('/api/v1/test/compress/json', 'gzip, br');
        assert.equal(res.headers['content-encoding'], 'br');
      });

      it('q-веса: большее q побеждает', async () => {
        const gzip = await inject('/api/v1/test/compress/json', 'gzip;q=0.9, br;q=0.1');
        assert.equal(gzip.headers['content-encoding'], 'gzip');
        const br = await inject('/api/v1/test/compress/json', 'gzip;q=0.2, br;q=0.9');
        assert.equal(br.headers['content-encoding'], 'br');
      });

      it('identity: нет заголовка, identity, q=0 и неизвестный кодек — без сжатия', async () => {
        for (const accept of [undefined, 'identity', 'gzip;q=0, br;q=0', 'deflate', 'zstd']) {
          const res = await inject('/api/v1/test/compress/json', accept);
          assert.equal(res.statusCode, 200, String(accept));
          assert.equal(res.headers['content-encoding'], undefined, String(accept));
          assert.equal(res.rawPayload.toString('utf8'), bigJsonBody, String(accept));
        }
      });

      it('x-no-compression отключает сжатие', async () => {
        const res = await inject('/api/v1/test/compress/json', 'gzip', {
          'x-no-compression': '1',
        });
        assert.equal(res.headers['content-encoding'], undefined);
        assert.equal(res.rawPayload.toString('utf8'), bigJsonBody);
      });

      it('порог: ответ короче 1024 Б с gzip не сжимается', async () => {
        assert.ok(Buffer.byteLength('{"ok":true}') < HTTP_COMPRESSION_THRESHOLD_BYTES);
        const res = await inject('/api/v1/test/compress/small', 'gzip');
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-encoding'], undefined);
        assert.deepEqual(JSON.parse(res.rawPayload.toString('utf8')), { ok: true });
      });

      it('application/zip и text/event-stream не сжимаются', async () => {
        const binary = await inject('/api/v1/test/compress/binary', 'gzip, br');
        assert.equal(binary.headers['content-encoding'], undefined);
        assert.equal(binary.rawPayload.length, 4096);

        const sse = await inject('/api/v1/test/compress/sse', 'gzip, br');
        assert.equal(sse.headers['content-encoding'], undefined);
        assert.equal(sse.rawPayload.toString('utf8'), `data: ${'x'.repeat(4000)}\n\n`);
      });

      it('маршрут с compress: false отвечает без сжатия даже на gzip', async () => {
        const res = await inject('/api/v1/test/compress/opt-out', 'gzip, br');
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-encoding'], undefined);
        assert.equal(res.rawPayload.toString('utf8'), bigJsonBody);
      });

      it('204 без тела (первый send(undefined)) не ломается защитой wrapThenable', async () => {
        const res = await app.inject({
          method: 'DELETE',
          url: '/api/v1/test/compress/no-content',
          headers: { 'accept-encoding': 'gzip, br' },
        });
        assert.equal(res.statusCode, 204);
        assert.equal(res.headers['content-encoding'], undefined);
        assert.equal(res.rawPayload.length, 0);
      });

      it('замер снимка timelapse-history 30k/300k: br и gzip, размер до/после, время', async (t) => {
        const snapshot = buildTimelapseSnapshotJson();
        snapshotJson = snapshot.json;
        const rawBytes = Buffer.byteLength(snapshot.json, 'utf8');
        const rawHash = sha256(snapshot.json);
        assert.equal(snapshot.thoughts, 30_000);
        assert.ok(snapshot.links > 299_000 && snapshot.links < 300_000);

        const gzipStart = performance.now();
        const gzipRes = await inject('/api/v1/test/compress/snapshot', 'gzip');
        const gzipMs = Math.round(performance.now() - gzipStart);
        assert.equal(gzipRes.statusCode, 200);
        assert.equal(gzipRes.headers['content-encoding'], 'gzip');
        const gzipBytes = zlib.gunzipSync(gzipRes.rawPayload);
        assert.equal(gzipBytes.length, rawBytes);
        assert.equal(sha256(gzipBytes), rawHash);

        const brStart = performance.now();
        const brRes = await inject('/api/v1/test/compress/snapshot', 'br');
        const brMs = Math.round(performance.now() - brStart);
        assert.equal(brRes.statusCode, 200);
        assert.equal(brRes.headers['content-encoding'], 'br');
        const brBytes = zlib.brotliDecompressSync(brRes.rawPayload);
        assert.equal(brBytes.length, rawBytes);
        assert.equal(sha256(brBytes), rawHash);

        const gzipSize = gzipRes.rawPayload.length;
        const brSize = brRes.rawPayload.length;
        const summary =
          `снимок ${snapshot.thoughts} мыслей / ${snapshot.links} связей: до ${rawBytes} Б; ` +
          `gzip-5 → ${gzipSize} Б (${((gzipSize / rawBytes) * 100).toFixed(1)} %, ${gzipMs} мс); ` +
          `br-4 → ${brSize} Б (${((brSize / rawBytes) * 100).toFixed(1)} %, ${brMs} мс)`;
        t.diagnostic(summary);
        assert.ok(gzipSize < rawBytes * 0.35, `gzip-коэффициент вне ожиданий: ${summary}`);
        assert.ok(brSize < rawBytes * 0.3, `br-коэффициент вне ожиданий: ${summary}`);
        assert.ok(brSize < gzipSize, `br должен быть меньше gzip: ${summary}`);
      });
    });

    describe('реальные маршруты', () => {
      let ctx: RestTestContext;
      let commentId: string;
      let attachmentFilePath: string;

      const inject = (
        url: string,
        acceptEncoding?: string,
        headers: Record<string, string> = {},
      ) =>
        ctx.app.inject({
          method: 'GET',
          url,
          headers: {
            ...headers,
            ...(acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding }),
          },
        });

      before(async () => {
        ctx = await buildRestContext();
        const thought = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Носитель комментария' },
        });
        assert.equal(thought.statusCode, 201, thought.body);
        const thoughtId = (thought.json().data as { id: string }).id;

        // Реальный REST-маршрут для проверки: постоянный комментарий 6 КБ.
        const comment = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/comments`,
          headers: authHeaders(ctx),
          payload: {
            kind: 'permanent',
            body_md: 'Постоянный комментарий для сжатия. '.repeat(200),
          },
        });
        assert.equal(comment.statusCode, 201, comment.body);
        commentId = (comment.json().data as { id: string }).id;

        // Реальное вложение text/plain, у маршрута отдачи — `compress: false`.
        const upload = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments/file`,
          headers: authHeaders(ctx),
          payload: {
            title: 'заметка.txt',
            mime_type: 'text/plain',
            data_base64: Buffer.from(attachmentText).toString('base64'),
          },
        });
        assert.equal(upload.statusCode, 201, upload.body);
        attachmentFilePath = (upload.json().data as { file_path: string }).file_path;
      });

      after(async () => {
        await closeRestContext(ctx);
      });

      it('чтение комментария отдаётся сжатым (gzip) и восстанавливается', async () => {
        const url = `/api/v1/networks/${ctx.networkId}/comments/${commentId}`;
        const plain = await inject(url, undefined, authHeaders(ctx));
        assert.equal(plain.statusCode, 200, plain.body);
        assert.equal(plain.headers['content-encoding'], undefined);
        assert.ok(plain.rawPayload.length > HTTP_COMPRESSION_THRESHOLD_BYTES);

        const gzip = await inject(url, 'gzip', authHeaders(ctx));
        assert.equal(gzip.statusCode, 200, gzip.body);
        assert.equal(gzip.headers['content-encoding'], 'gzip');
        assert.ok(gzip.rawPayload.length < plain.rawPayload.length);
        const restored = zlib.gunzipSync(gzip.rawPayload);
        assert.equal(restored.toString('utf8'), plain.rawPayload.toString('utf8'));
        assert.match(restored.toString('utf8'), /Постоянный комментарий для сжатия/);
      });

      it('мутирующий ответ: эхо слоя (meta.layer) попадает в тело до сжатия', async () => {
        const thought = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Носитель эха слоя' },
        });
        assert.equal(thought.statusCode, 201, thought.body);
        const thoughtId = (thought.json().data as { id: string }).id;
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/comments`,
          headers: { ...authHeaders(ctx), 'accept-encoding': 'gzip' },
          payload: {
            kind: 'chronological',
            body_md: 'Запись для эха слоя. '.repeat(200),
          },
        });
        assert.equal(res.statusCode, 201, res.body);
        assert.equal(res.headers['content-encoding'], 'gzip');
        const body = JSON.parse(zlib.gunzipSync(res.rawPayload).toString('utf8')) as {
          data: { body_md: string };
          meta?: { layer?: { id?: string; title?: string } };
        };
        assert.match(body.data.body_md, /Запись для эха слоя/);
        assert.equal(typeof body.meta?.layer?.id, 'string', 'meta.layer сохранён после сжатия');
        assert.equal(typeof body.meta?.layer?.title, 'string');
      });

      it('бинарная отдача вложения (compress: false) не сжимается и сохраняет content-length', async () => {
        const url =
          `/api/v1/networks/${ctx.networkId}/attachments/raw` +
          `?path=${encodeURIComponent(attachmentFilePath)}`;
        const res = await inject(url, 'gzip, br', authHeaders(ctx));
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-type'], 'text/plain');
        assert.equal(res.headers['content-encoding'], undefined);
        assert.equal(res.headers['content-length'], String(Buffer.byteLength(attachmentText)));
        assert.equal(res.rawPayload.toString('utf8'), attachmentText);
      });
    });
  },
);
