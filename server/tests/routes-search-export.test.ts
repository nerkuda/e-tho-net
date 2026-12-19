/**
 * Integration tests for the /search, /export and /jobs routes (task D6, D8)
 * via app.inject: search across groups with the legacy `scope=thoughts`
 * mapping, export job lifecycle (202 → done → download) and PDF rejection.
 * Phase P (task P2) adds .etnx export coverage: zip signature, archive
 * entries, manifest shape.
 */

import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { describe, it } from 'node:test';
import yauzl from 'yauzl';

import { ETNX_VERSION } from '@etn/shared';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import { closeNetworkDb } from '../src/db/network-db.js';
import { createAttachment } from '../src/domain/attachment-service.js';

const yauzlFromBuffer = promisify<
  Buffer,
  yauzl.Options,
  yauzl.ZipFile
>(yauzl.fromBuffer);

interface ZipEntrySummary {
  fileName: string;
  uncompressedSize: number;
}

/** List file entries of a zip buffer (directories skipped). */
async function listZipEntries(buffer: Buffer): Promise<ZipEntrySummary[]> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  const out: ZipEntrySummary[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (!/\/$/.test(entry.fileName)) {
        out.push({ fileName: entry.fileName, uncompressedSize: entry.uncompressedSize });
      }
      zip.readEntry();
    });
    zip.on('end', () => resolve());
    zip.on('error', reject);
    zip.readEntry();
  });
  zip.close();
  return out;
}

/** Read one entry's contents from a zip buffer as a Buffer. */
async function readZipEntry(buffer: Buffer, fileName: string): Promise<Buffer> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  return new Promise<Buffer>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName === fileName) {
        zip.openReadStream(entry, (err, stream) => {
          if (err !== null) {
            reject(err);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => resolve(Buffer.concat(chunks)));
          stream.on('error', reject);
        });
      } else {
        zip.readEntry();
      }
    });
    zip.on('end', () => reject(new Error(`entry not found: ${fileName}`)));
    zip.on('error', reject);
    zip.readEntry();
  });
}

/**
 * Full archive integrity check (bug 21a3be38). Replaces the external
 * `unzip -t`, which only exists on POSIX hosts: on Windows CI the command was
 * missing and the test failed on ENOENT instead of checking the archive.
 *
 * Checks the same things `unzip -t` does: every file entry inflates without
 * errors, its uncompressed length and CRC-32 match the central directory.
 */
async function assertZipIntegrity(buffer: Buffer): Promise<void> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  let files = 0;
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (/\/$/.test(entry.fileName)) {
        zip.readEntry();
        return;
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err !== null) {
          reject(err);
          return;
        }
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', () => {
          const data = Buffer.concat(chunks);
          if (data.length !== entry.uncompressedSize) {
            reject(
              new Error(
                `${entry.fileName}: inflated ${data.length} bytes, ` +
                  `central directory declares ${entry.uncompressedSize}`,
              ),
            );
            return;
          }
          const actual = crc32(data);
          if (actual !== entry.crc32) {
            reject(
              new Error(
                `${entry.fileName}: CRC-32 ${actual.toString(16)} ≠ ` +
                  `${entry.crc32.toString(16)} from central directory`,
              ),
            );
            return;
          }
          files += 1;
          zip.readEntry();
        });
      });
    });
    zip.on('end', () => resolve());
    zip.on('error', reject);
    zip.readEntry();
  });
  zip.close();
  assert.ok(files > 0, 'archive contains at least one file entry');
}

/** Create a thought via the API and return its id. */
async function createThought(ctx: RestTestContext, title: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload: { title },
  });
  assert.equal(res.statusCode, 201);
  return (res.json().data as { id: string }).id;
}

describe(
  '/search, /export and /jobs routes',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('search finds names and comment texts; legacy scope=thoughts maps to names+texts', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = await createThought(ctx, 'Квантовая физика');

        const comment = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'permanent', body_md: 'Квантовая запутанность — явление.' },
        });
        assert.equal(comment.statusCode, 201);

        // Names group.
        const names = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent('квантовая')}&scope=names`,
          headers: authHeaders(ctx),
        });
        assert.equal(names.statusCode, 200);
        const namesData = names.json().data as {
          by_names: Array<{ thought_id: string }>;
          by_texts: unknown[];
        };
        assert.ok(namesData.by_names.some((h) => h.thought_id === thoughtId));
        assert.equal(namesData.by_texts.length, 0);

        // Texts group.
        const texts = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent('запутанность')}&scope=texts`,
          headers: authHeaders(ctx),
        });
        assert.equal(texts.statusCode, 200);
        assert.ok(
          (texts.json().data as { by_texts: Array<{ thought_id: string }> }).by_texts.some(
            (h) => h.thought_id === thoughtId,
          ),
        );

        // Legacy scope=thoughts → both groups populated.
        const legacy = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent('квантовая')}&scope=thoughts`,
          headers: authHeaders(ctx),
        });
        assert.equal(legacy.statusCode, 200);
        const legacyData = legacy.json().data as {
          by_names: unknown[];
          by_texts: unknown[];
        };
        assert.ok(legacyData.by_names.length > 0);
        assert.ok(legacyData.by_texts.length > 0);

        // Missing q → 422.
        const noQ = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search`,
          headers: authHeaders(ctx),
        });
        assert.equal(noQ.statusCode, 422);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('search by_names short capitalised prefix matches through the route (bug 6bba224b)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = await createThought(ctx, 'Новиков');

        // A 1–2 char prefix never reaches the trigram index: the route relies
        // on the LIKE fallback against the lowercase `title_norm`. Before the
        // fix a capitalised prefix built `%Н%` and returned nothing while the
        // lowercase one matched — the exact live-search symptom.
        for (const q of ['Н', 'Но']) {
          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent(q)}&scope=names`,
            headers: authHeaders(ctx),
          });
          assert.equal(res.statusCode, 200, `q=${q} must be accepted`);
          const data = res.json().data as { by_names: Array<{ thought_id: string }> };
          assert.ok(
            data.by_names.some((h) => h.thought_id === thoughtId),
            `q=${q}: a short capitalised prefix must find «Новиков»`,
          );
        }

        // Case must not change the result set.
        const lower = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent('н')}&scope=names`,
          headers: authHeaders(ctx),
        });
        const upper = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/search?q=${encodeURIComponent('Н')}&scope=names`,
          headers: authHeaders(ctx),
        });
        assert.deepEqual(
          (upper.json().data as { by_names: Array<{ thought_id: string }> }).by_names.map(
            (h) => h.thought_id,
          ),
          (lower.json().data as { by_names: Array<{ thought_id: string }> }).by_names.map(
            (h) => h.thought_id,
          ),
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('export: markdown job goes 202 → done → downloadable; pdf rejected (422)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = await createThought(ctx, 'Экспортируемая');

        const start = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [thoughtId], format: 'markdown' },
        });
        assert.equal(start.statusCode, 202);
        const jobId = (start.json().data as { job_id: string }).job_id;

        const status = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(status.statusCode, 200);
        const job = status.json().data as { status: string; download_url: string };
        assert.equal(job.status, 'done');
        assert.equal(job.download_url, `/api/v1/jobs/${jobId}/download`);

        const download = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}/download`,
          headers: authHeaders(ctx),
        });
        assert.equal(download.statusCode, 200);
        assert.match(String(download.headers['content-type'] ?? ''), /text\/markdown/);
        assert.ok(download.body.includes('# Экспорт мыслесети ETN'));
        assert.ok(download.body.includes('## Экспортируемая'));

        // HTML export carries an html content type.
        const htmlStart = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [thoughtId], format: 'html' },
        });
        assert.equal(htmlStart.statusCode, 202);
        const htmlJobId = (htmlStart.json().data as { job_id: string }).job_id;
        const htmlDownload = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${htmlJobId}/download`,
          headers: authHeaders(ctx),
        });
        assert.equal(htmlDownload.statusCode, 200);
        assert.match(String(htmlDownload.headers['content-type'] ?? ''), /text\/html/);

        // PDF is not implemented on MVP → 422.
        const pdf = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [thoughtId], format: 'pdf' },
        });
        assert.equal(pdf.statusCode, 422);

        // Unknown job → 404.
        const unknownJob = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/jobs/00000000-0000-0000-0000-000000000000',
          headers: authHeaders(ctx),
        });
        assert.equal(unknownJob.statusCode, 404);

        // Jobs require authentication.
        const noKey = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}`,
        });
        assert.equal(noKey.statusCode, 401);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('export: .etnx job produces a valid zip with manifest.json (phase P, P2)', async () => {
      const ctx = await buildRestContext();
      try {
        const rootId = await createThought(ctx, 'Корень экспорта');
        const childId = await createThought(ctx, 'Потомок');

        // Link parent → child so include_subtree has something to walk
        // (0.8.1: связь создаётся через структурное свойство «Потомки»).
        const link = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${rootId}/properties/${encodeURIComponent('Потомки')}`,
          headers: authHeaders(ctx),
          payload: { value: [childId] },
        });
        assert.equal(link.statusCode, 200);

        const start = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: {
            thought_ids: [rootId],
            format: 'etnx',
            etnx: {
              include_types: true,
              include_attachments: true,
              include_chronology: true,
              include_subtree: true,
              subtree_depth: 1,
            },
          },
        });
        assert.equal(start.statusCode, 202);
        const jobId = (start.json().data as { job_id: string }).job_id;

        const download = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}/download`,
          headers: authHeaders(ctx),
        });
        assert.equal(download.statusCode, 200);
        assert.match(String(download.headers['content-type'] ?? ''), /application\/zip/);
        assert.match(String(download.headers['content-disposition'] ?? ''), /\.etnx/);

        const raw = download.rawPayload;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string, 'binary');
        // Zip magic: PK\x03\x04
        assert.equal(buf[0], 0x50);
        assert.equal(buf[1], 0x4b);
        assert.equal(buf[2], 0x03);
        assert.equal(buf[3], 0x04);

        // Full archive integrity check, platform-neutral (bug 21a3be38): the
        // external `unzip` exists only on POSIX, so on Windows CI this test
        // failed on ENOENT instead of checking the archive. Verify exactly what
        // `unzip -t` verifies — every entry inflates without errors, its length
        // and CRC-32 match the central directory — across the whole
        // archiver → Buffer → HTTP → `app.inject` chain.
        await assertZipIntegrity(buf);

        const entries = await listZipEntries(buf);
        const names = entries.map((e) => e.fileName);
        assert.ok(names.includes('manifest.json'));

        const manifestRaw = await readZipEntry(buf, 'manifest.json');
        const manifest = JSON.parse(manifestRaw.toString('utf8')) as Record<string, unknown>;
        assert.equal(manifest['format'], 'etnx');
        assert.equal(manifest['version'], ETNX_VERSION);
        assert.equal(typeof manifest['exported_at'], 'string');
        // source.network_name — display_name сети, а не её id (ошибка b52caa66).
        const source = manifest['source'] as { network_id: string; network_name: string };
        assert.equal(source.network_id, ctx.networkId);
        assert.equal(source.network_name, 'Test Net', 'имя сети-источника — display_name');
        const thoughts = manifest['thoughts'] as Array<{ id: string; title: string }>;
        assert.ok(thoughts.some((t) => t.id === rootId && t.title === 'Корень экспорта'));
        assert.ok(thoughts.some((t) => t.id === childId && t.title === 'Потомок'));
        const links = manifest['links'] as Array<{ source_id: string; target_id: string }>;
        assert.ok(
          links.some((l) => l.source_id === rootId && l.target_id === childId),
        );

        // Missing format → 422.
        const bad = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [rootId] },
        });
        assert.equal(bad.statusCode, 422);

        // subtree_depth out of range → 422.
        const tooDeep = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: {
            thought_ids: [rootId],
            format: 'etnx',
            etnx: { include_subtree: true, subtree_depth: 99 },
          },
        });
        assert.equal(tooDeep.statusCode, 422);

        // Unknown root id → 404.
        const missing = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: ['00000000-0000-0000-0000-000000000000'], format: 'etnx' },
        });
        assert.equal(missing.statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    // Требование 55010a4c: по умолчанию вложения не выгружаются. REST-экспорт
    // без поля `etnx` берёт серверный дефолт — архив обязан быть без вложений
    // (ошибка bc6e3ee1).
    it('export без поля etnx: вложения не выгружаются (bc6e3ee1)', async () => {
      const ctx = await buildRestContext();
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'REST без etnx' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;
        createAttachment(
          ctx.ndb,
          'thought',
          thoughtId,
          { kind: 'url', url: 'https://example.com/rest-default' },
          ctx.adminId,
        );

        const start = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [thoughtId], format: 'etnx' },
        });
        assert.equal(start.statusCode, 202, start.body);
        const jobId = (start.json().data as { job_id: string }).job_id;

        const download = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}/download`,
          headers: authHeaders(ctx),
        });
        assert.equal(download.statusCode, 200, download.body);
        const archive = download.rawPayload;
        const manifest = JSON.parse(
          (await readZipEntry(archive, 'manifest.json')).toString('utf8'),
        ) as { attachments: unknown[] };
        assert.equal(manifest.attachments.length, 0, 'без etnx — манифест без вложений');
        const entries = await listZipEntries(archive);
        assert.ok(
          !entries.some((entry) => entry.fileName.startsWith('attachments/')),
          `без etnx — файлов вложений нет: ${entries.map((e) => e.fileName).join(', ')}`,
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    // Ошибка 175b2803: имя файла с кириллицей уходило в content-disposition
    // сырым → ERR_INVALID_CHAR в setHeader и падение процесса. Заголовок
    // обязан быть ASCII-only (RFC 5987 + fallback), скачивание — 200.
    it('download .etnx сети с кириллическим именем: ASCII-заголовок, сервер жив', async () => {
      const ctx = await buildRestContext();
      const extraNetworkId: string[] = [];
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: authHeaders(ctx),
          payload: { display_name: 'Кириллица-краш' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const networkId = (created.json().data as { id: string }).id;
        extraNetworkId.push(networkId);

        const thought = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Кириллица' },
        });
        assert.equal(thought.statusCode, 201, thought.body);
        const thoughtId = (thought.json().data as { id: string }).id;

        const start = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/export`,
          headers: authHeaders(ctx),
          payload: { thought_ids: [thoughtId], format: 'etnx' },
        });
        assert.equal(start.statusCode, 202, start.body);
        const jobId = (start.json().data as { job_id: string }).job_id;

        const download = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/jobs/${jobId}/download`,
          headers: authHeaders(ctx),
        });
        assert.equal(download.statusCode, 200, download.body);

        const cd = String(download.headers['content-disposition'] ?? '');
        assert.match(cd, /^[\x20-\x7e]+$/, `заголовок обязан быть ASCII-only: ${cd}`);
        assert.match(cd, /^attachment; filename="etn-.*\.etnx"; filename\*=UTF-8''etn-/, cd);
        assert.ok(cd.includes('%D0%9A'), 'кириллица должна быть percent-encoded в filename*');

        const fallback = /filename="([^"]+)"/.exec(cd)?.[1] ?? '';
        assert.match(fallback, /^[\x20-\x7e]+$/, `fallback обязан быть ASCII-only: ${fallback}`);

        // Процесс не упал: следующий запрос обслуживается тем же приложением.
        const alive = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/networks',
          headers: authHeaders(ctx),
        });
        assert.equal(alive.statusCode, 200);
      } finally {
        for (const id of extraNetworkId) closeNetworkDb(id);
        await closeRestContext(ctx);
      }
    });
  },
);
