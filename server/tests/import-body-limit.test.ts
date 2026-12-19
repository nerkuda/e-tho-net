/**
 * Предел тела маршрутов импорта `.etnx` (ошибка 02c97661-0796-4f0f-95e5-50ec31929014).
 *
 * Дефект: `POST /networks/:id/import/preview` и `…/import/commit` были
 * зарегистрированы без опции `bodyLimit`, поэтому действовал глобальный предел
 * Fastify 1 МиБ. Архив передаётся base64 в JSON-конверте, и валидный `.etnx`
 * уже от ~786 КиБ (base64 ≈ 1 МиБ) получал 413 — при документированном пределе
 * архива `ETNX_MAX_BYTES` = 50 МиБ (спека `c5dd7642`).
 *
 * Тест закрепляет три границы правки:
 *   1. тело ~1 МиБ (валидный архив) проходит и на `preview`, и на `commit` —
 *      регресс исходного дефекта;
 *   2. тело ровно в предел маршрута `ETNX_JSON_BODY_MAX_BYTES` (68 МиБ,
 *      base64 от 50 МиБ + JSON-обвязка) проходит;
 *   3. тело сверх предела — 413 `VALIDATION_ERROR` с понятным текстом о
 *      пределе и base64-архиве, `request_id` в теле и заголовке.
 *
 * Доменная проверка 50 МиБ (422 с `details.limit/actual`) остаётся второй
 * линией и проверяется отдельно в `import-service`/маршрутах.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import archiver from 'archiver';

import { ETNX_JSON_BODY_MAX_BYTES, ETNX_MAX_BYTES, ETNX_VERSION } from '@etn/shared';

import { etnxBodyTooLargeMessage } from '../src/routes/import.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
} from './rest-helpers.js';

const MIB = 1024 * 1024;

/**
 * Тело запроса, добитое пробелами до точного размера в байтах (ASCII):
 * завершающий пробел — допустимый для JSON хвост, `content-length` точный.
 */
function paddedBody(payload: Record<string, unknown>, size: number): Buffer {
  const core = Buffer.from(JSON.stringify(payload));
  assert.ok(core.length <= size, `полезная нагрузка ${core.length} Б больше ${size} Б`);
  return Buffer.concat([core, Buffer.alloc(size - core.length, 0x20)]);
}

/** Минимальный валидный `.etnx` с одним файловым вложением заданного размера. */
async function writeArchive(
  outPath: string,
  attachmentBytes: number,
  title: string,
): Promise<Buffer> {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  const attId = randomUUID();
  const rel = 'blob.bin';
  const manifest = {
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
        title,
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
    attachments: [
      {
        id: attId,
        owner_type: 'thought',
        owner_id: thoughtId,
        kind: 'file',
        url: null,
        file_path: rel,
        file_size: attachmentBytes,
        mime_type: 'application/octet-stream',
        title: 'blob',
        description: null,
        icon: null,
        position: 0,
        created_at: now,
        created_by: 'test',
      },
    ],
  };
  const archive = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  // Случайные байты не сжимаются: размер архива ≈ размеру вложения.
  archive.append(randomBytes(attachmentBytes), { name: `attachments/${rel}` });
  await archive.finalize();
  await done;
  return readFileSync(outPath);
}

/** Ошибка отказа по пределу тела — единая форма для обоих маршрутов. */
function assertPayloadTooLarge(
  res: { statusCode: number; json(): unknown; headers: Record<string, unknown> },
  bodyBytes: number,
): void {
  const body = res.json() as {
    error?: { code?: string; message?: string; request_id?: string };
  };
  assert.equal(res.statusCode, 413, `тело ${bodyBytes} Б: ${JSON.stringify(body.error)}`);
  assert.equal(body.error?.code, 'VALIDATION_ERROR');
  assert.equal(body.error?.message, etnxBodyTooLargeMessage());
  assert.equal(typeof body.error?.request_id, 'string');
  assert.notEqual(body.error?.request_id, '');
  // Идентификатор тот же, что уходит клиенту заголовком (общий конвейер).
  assert.equal(body.error?.request_id, res.headers['x-request-id']);
}

describe(
  'предел тела маршрутов импорта .etnx (02c97661)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    /** Тело ~1 МиБ: архив ~800 КБ в base64 — исходный дефект. */
    it('тело ~1 МиБ с валидным архивом проходит на preview и commit', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-body-1mib-${randomUUID()}.zip`);
      try {
        const buffer = await writeArchive(outPath, 800_000, 'Тело ~1 МиБ 02c97661');
        const archiveB64 = buffer.toString('base64');
        const previewBody = Buffer.from(JSON.stringify({ archive_b64: archiveB64 }));
        const commitBody = Buffer.from(
          JSON.stringify({ archive_b64: archiveB64, parent_thought_id: ctx.homeId }),
        );
        // Регресс исходного дефекта: тело больше глобального предела 1 МиБ.
        assert.ok(previewBody.length > MIB, `тело preview ${previewBody.length} Б должно быть > 1 МиБ`);
        assert.ok(commitBody.length > MIB, `тело commit ${commitBody.length} Б должно быть > 1 МиБ`);

        const preview = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/preview`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: previewBody,
        });
        assert.equal(preview.statusCode, 200, preview.body.slice(0, 500));
        const previewData = preview.json().data as { counts?: { thoughts?: number } };
        assert.equal(previewData.counts?.thoughts, 1, 'превью показывает мысль архива');

        const commit = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: commitBody,
        });
        assert.equal(commit.statusCode, 200, commit.body.slice(0, 500));
        const summary = commit.json().data as { thoughts_created?: number };
        assert.equal(summary.thoughts_created, 1, 'импорт создал мысль архива');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тело ровно в предел маршрута (68 МиБ) проходит на preview и commit', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-body-limit-${randomUUID()}.zip`);
      try {
        const buffer = await writeArchive(outPath, 1024, 'Ровно на пределе 02c97661');
        const archiveB64 = buffer.toString('base64');

        const preview = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/preview`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: paddedBody({ archive_b64: archiveB64 }, ETNX_JSON_BODY_MAX_BYTES),
        });
        assert.equal(preview.statusCode, 200, preview.body.slice(0, 500));

        const commit = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: paddedBody(
            { archive_b64: archiveB64, parent_thought_id: ctx.homeId },
            ETNX_JSON_BODY_MAX_BYTES,
          ),
        });
        assert.equal(commit.statusCode, 200, commit.body.slice(0, 500));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тело сверх предела маршрута — 413 с текстом о пределе и base64-архиве', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-body-over-${randomUUID()}.zip`);
      try {
        const buffer = await writeArchive(outPath, 1024, 'Сверх предела 02c97661');
        const archiveB64 = buffer.toString('base64');
        const overSize = ETNX_JSON_BODY_MAX_BYTES + 1;

        const preview = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/preview`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: paddedBody({ archive_b64: archiveB64 }, overSize),
        });
        assertPayloadTooLarge(preview, overSize);

        const commit = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: paddedBody(
            { archive_b64: archiveB64, parent_thought_id: ctx.homeId },
            overSize,
          ),
        });
        assertPayloadTooLarge(commit, overSize);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('доменная проверка 50 МиБ остаётся второй линией: 422 с details.limit/actual', async () => {
      const ctx = await buildRestContext();
      try {
        // Декодированный архив синтетически больше ETNX_MAX_BYTES: base64-строка
        // длиной «чуть больше 50 МиБ», но тело укладывается в предел маршрута.
        const overDomainB64 = 'A'.repeat(Math.ceil((ETNX_MAX_BYTES + 1) / 3) * 4);
        const body = Buffer.from(JSON.stringify({ archive_b64: overDomainB64 }));
        assert.ok(
          body.length <= ETNX_JSON_BODY_MAX_BYTES,
          'синтетическое тело должно быть меньше предела маршрута',
        );
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/preview`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: body,
        });
        assert.equal(res.statusCode, 422, res.body.slice(0, 300));
        const error = res.json().error as {
          code?: string;
          details?: { limit?: number; actual?: number };
        };
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.details?.limit, ETNX_MAX_BYTES);
        assert.ok((error.details?.actual ?? 0) > ETNX_MAX_BYTES);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
