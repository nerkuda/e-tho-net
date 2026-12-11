/**
 * Битый `.etnx` — доменная ошибка вместо 500 (ошибка be6ffad6).
 *
 * Дефект: `readArchive` оборачивал в `EtnError('VALIDATION_ERROR')` только
 * часть дефектов архива (нет манифеста, несколько манифестов, невалидный
 * JSON, подозрительный путь), а ошибки `yauzl.fromBuffer` и чтения потока
 * (`readEntryToBuffer`) уходили сырыми. Следствия: `preview` отвечал
 * 500 «Internal server error», `commit` — 500 «Failed to apply the .etnx
 * archive.» с сырым текстом yauzl в `details.cause`, MCP-импорт — «Unexpected
 * error: End of central directory…».
 *
 * Тест закрепляет: битый не-zip и повреждённый архив на `preview`, `commit`
 * и в MCP-импорте — `VALIDATION_ERROR` (422) с понятным текстом, без 500 и
 * без сырого текста библиотеки на проводе; повторная проверка уже
 * обработанных случаев (нет манифеста, несколько манифестов, невалидный JSON,
 * путь с `..`, архив сверх 50 МиБ) — прежние коды.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import archiver from 'archiver';

import { ETNX_MAX_BYTES, ETNX_VERSION } from '@etn/shared';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Канонический текст отказа «архив не .etnx / повреждён». */
const INVALID_ARCHIVE_MESSAGE =
  'The archive is not a valid .etnx (zip) file or it is corrupted.';

/** Сырой текст yauzl, который не должен попадать на провод. */
const RAW_YAUZL_FRAGMENT = 'End of central directory record signature not found';

const jsonHeaders = (ctx: RestTestContext): Record<string, string> => ({
  ...authHeaders(ctx),
  'content-type': 'application/json',
});

/** Собрать zip из перечня записей `{ name, data }`. */
async function writeZip(outPath: string, entries: Array<{ name: string; data: Buffer }>): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  await done;
  return readFileSync(outPath);
}

/** Минимальный манифест с одной мыслью и (опционально) вложением по `rel`. */
function manifestJson(options: { attachmentRel?: string } = {}): Buffer {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  const attachments =
    options.attachmentRel === undefined
      ? []
      : [
          {
            id: randomUUID(),
            owner_type: 'thought',
            owner_id: thoughtId,
            kind: 'file',
            url: null,
            file_path: options.attachmentRel,
            file_size: 4,
            mime_type: 'text/plain',
            title: 'blob',
            description: null,
            icon: null,
            position: 0,
            created_at: now,
            created_by: 'test',
          },
        ];
  return Buffer.from(
    JSON.stringify({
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
          title: 'Битый архив be6ffad6',
          type_id: null,
          icon: null,
          icon_kind: 'emoji',
          active: true,
          marked_for_deletion: false,
          marked_for_deletion_at: null,
          marked_for_deletion_by: null,
          created_at: now,
          created_by: 'test',
        },
      ],
      thought_synonyms: [],
      links: [],
      comments: [],
      comment_targets: [],
      property_values: [],
      attachments,
    }),
  );
}

/** Универсальная проверка отказа «архив повреждён» на маршруте. */
function assertInvalidArchive(
  res: { statusCode: number; body: string; headers: Record<string, unknown> },
): void {
  assert.equal(res.statusCode, 422, res.body.slice(0, 400));
  assert.ok(
    !res.body.includes(RAW_YAUZL_FRAGMENT),
    'сырой текст yauzl не должен попадать в тело ответа',
  );
  const error = (JSON.parse(res.body) as {
    error?: { code?: string; message?: string; details?: { reason?: string; cause?: unknown } };
  }).error;
  assert.equal(error?.code, 'VALIDATION_ERROR');
  assert.equal(error?.message, INVALID_ARCHIVE_MESSAGE);
  assert.equal(error?.details?.reason, 'invalid_zip');
  assert.equal(error?.details?.cause, undefined, 'сырой cause не уходит на провод');
}

/** POST preview с base64-архивом. */
async function preview(
  ctx: RestTestContext,
  buffer: Buffer,
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: jsonHeaders(ctx),
    payload: Buffer.from(JSON.stringify({ archive_b64: buffer.toString('base64') })),
  });
}

/** POST commit с base64-архивом. */
async function commit(
  ctx: RestTestContext,
  buffer: Buffer,
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: jsonHeaders(ctx),
    payload: Buffer.from(
      JSON.stringify({ archive_b64: buffer.toString('base64'), parent_thought_id: ctx.homeId }),
    ),
  });
}

describe(
  'битый .etnx — VALIDATION_ERROR вместо 500 (be6ffad6)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('не-zip base64 до 1 МиБ: preview и commit — 422 с понятным текстом', async () => {
      const ctx = await buildRestContext();
      try {
        const broken = Buffer.from('A'.repeat(900_000), 'base64'); // 675 000 Б нулей
        assertInvalidArchive(await preview(ctx, broken));
        assertInvalidArchive(await commit(ctx, broken));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('обрезанный zip: preview и commit — 422 без сырого yauzl', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-truncated-${randomUUID()}.zip`);
      try {
        const valid = await writeZip(outPath, [
          { name: 'manifest.json', data: manifestJson() },
        ]);
        const truncated = valid.subarray(0, valid.length - 20);
        assertInvalidArchive(await preview(ctx, truncated));
        assertInvalidArchive(await commit(ctx, truncated));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('повреждённые данные записи (сбой чтения потока) — 422', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-corrupt-entry-${randomUUID()}.zip`);
      try {
        const valid = await writeZip(outPath, [
          { name: 'manifest.json', data: manifestJson({ attachmentRel: 'blob.bin' }) },
          { name: 'attachments/blob.bin', data: Buffer.from('data') },
        ]);
        // Центральный каталог цел; ломаем сигнатуру локального заголовка
        // второй записи — `openReadStream` обязан отказать.
        const corrupted = Buffer.from(valid);
        const secondHeader = corrupted.indexOf(Buffer.from('PK\x03\x04'), 4);
        assert.ok(secondHeader > 0, 'в архиве должна быть вторая запись');
        corrupted.writeUInt32LE(0, secondHeader);
        assertInvalidArchive(await preview(ctx, corrupted));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('уже обработанные случаи сохраняют прежние коды (таблица)', async () => {
      const ctx = await buildRestContext();
      const dir = tmpdir();
      try {
        const cases: Array<{ name: string; buffer?: Buffer; outPath?: string; message: string }> = [
          { name: 'нет manifest.json', message: 'The archive has no manifest.json.' },
          { name: 'несколько manifest.json', message: 'The archive contains several manifest.json files.' },
          { name: 'manifest.json не JSON', message: 'manifest.json is not valid JSON.' },
          { name: 'путь с ..', message: INVALID_ARCHIVE_MESSAGE },
        ];
        const build = {
          'нет manifest.json': async () =>
            await writeZip(path.join(dir, `etnx-no-manifest-${randomUUID()}.zip`), [
              { name: 'readme.txt', data: Buffer.from('x') },
            ]),
          'несколько manifest.json': async () =>
            await writeZip(path.join(dir, `etnx-two-manifest-${randomUUID()}.zip`), [
              { name: 'manifest.json', data: manifestJson() },
              { name: 'manifest.json', data: manifestJson() },
            ]),
          'manifest.json не JSON': async () =>
            await writeZip(path.join(dir, `etnx-bad-json-${randomUUID()}.zip`), [
              { name: 'manifest.json', data: Buffer.from('{not json') },
            ]),
          'путь с ..': async () =>
            await writeZip(path.join(dir, `etnx-traversal-${randomUUID()}.zip`), [
              { name: 'manifest.json', data: manifestJson({ attachmentRel: '../evil.bin' }) },
              { name: 'attachments/../evil.bin', data: Buffer.from('x') },
            ]),
        } as const;

        for (const testCase of cases) {
          const buffer = await build[testCase.name as keyof typeof build]();
          const res = await preview(ctx, buffer);
          assert.equal(res.statusCode, 422, `${testCase.name}: ${res.body.slice(0, 300)}`);
          const error = (JSON.parse(res.body) as { error?: { code?: string; message?: string } })
            .error;
          assert.equal(error?.code, 'VALIDATION_ERROR', testCase.name);
          assert.equal(error?.message, testCase.message, testCase.name);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('архив сверх ETNX_MAX_BYTES — 422 с details.limit/actual (до yauzl)', async () => {
      await assert.rejects(
        () => readManifestFromBuffer(Buffer.alloc(ETNX_MAX_BYTES + 1), logger),
        (err: unknown) => {
          const error = err as { code?: string; message?: string; details?: { limit?: number; actual?: number } };
          assert.equal(error.code, 'VALIDATION_ERROR');
          assert.equal(error.details?.limit, ETNX_MAX_BYTES);
          assert.ok((error.details?.actual ?? 0) > ETNX_MAX_BYTES);
          return true;
        },
      );
    });

    it('MCP-импорт битого base64 — доменная ошибка, не «Unexpected error»', async () => {
      const ctx = await buildRestContext({
        config: {
          mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
        },
      });
      try {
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
              clientInfo: { name: 'import-broken-test', version: '0.0.1' },
            },
          },
        });
        assert.equal(init.statusCode, 200, init.body.slice(0, 300));
        const sessionId = init.headers['mcp-session-id'];
        assert.equal(typeof sessionId, 'string');

        const call = await ctx.app.inject({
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
                action: 'import.dry_run',
                params: {
                  network_id: ctx.networkId,
                  source: {
                    kind: 'etnx_base64',
                    content_base64: Buffer.from('A'.repeat(900_000)).toString('base64'),
                  },
                },
              },
            },
          },
        });
        assert.equal(call.statusCode, 200, call.body.slice(0, 300));
        const result = call.json().result as {
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        assert.equal(result.isError, true, 'битый архив — ошибка инструмента');
        const text = result.content?.[0]?.text ?? '';
        assert.match(text, /ETN error \[VALIDATION_ERROR\]/, text.slice(0, 300));
        assert.ok(!text.includes(RAW_YAUZL_FRAGMENT), 'сырой текст yauzl не уходит агенту');
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
