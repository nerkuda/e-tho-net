/**
 * REST-маршруты обмена файлами по токену действия (0.17.2, задача 0ba37e4d;
 * операции 1f0f3d55 / 2a6d41ad; ревизия 2026-12-15).
 *
 * Проверяется: raw-by-id по ключу API (заголовки, побайтовая отдача), маршрут
 * не отдаёт внешний путь и URL-вложение; токен скачивания работает только на
 * raw-by-id и ровно 3 раза; токен загрузки — только multipart, расход
 * атомарный (413/422 расходуют, JSON/415 — нет); отказы матрицы; ограничитель
 * частоты отказов по токену; слой токена побеждает `Client-Id`; аудит без
 * значения токена.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { BASE_LAYER_ID, type Attachment } from '@etn/shared';

import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import {
  createAttachment,
  createAttachmentFileResult,
  getAttachment,
} from '../src/domain/attachment-service.js';
import {
  issueAttachmentToken,
  type AttachmentTokenServiceDeps,
} from '../src/domain/attachment-token-service.js';
import { createLayer, deleteLayer, setSessionLayer } from '../src/domain/layer-service.js';
import { networkDir } from '../src/paths.js';
import {
  authHeaders,
  buildRestContext,
  clientHeaders,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** TTL и применения — константы токена, повторяются в ожиданиях. */
const DOWNLOAD_USES = 3;

/** Собрать `multipart/form-data` тело с одной файловой частью `file`. */
function multipartBody(
  file: { filename: string; content: Buffer; mime: string },
  fields: Record<string, string> = {},
): { payload: Buffer; contentType: string } {
  const boundary = `----etn-test-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
        `Content-Type: ${file.mime}\r\n\r\n`,
    ),
    file.content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** Тело multipart без файловой части (проверка 422). */
function multipartWithoutFile(): { payload: Buffer; contentType: string } {
  const boundary = `----etn-test-${randomUUID()}`;
  const payload = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\nNo file\r\n--${boundary}--\r\n`,
  );
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` };
}

describe(
  'routes: обмен файлами вложений по токену действия (0ba37e4d)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;
    let keyId: string;

    before(async () => {
      ctx = await buildRestContext();
      keyId = ctx.sys.listApiKeysByUser(ctx.adminId)[0]!.id;
    });

    after(async () => {
      await closeRestContext(ctx);
    });

    function deps(): AttachmentTokenServiceDeps {
      return { systemDb: ctx.sys, dataDir: ctx.dataDir };
    }

    /** Серверная копия файла HOME-мысли (8 МиБ — побайтовое равенство). */
    function storedFile(content: Buffer, title: string): Attachment {
      return createAttachmentFileResult(
        ctx.ndb,
        'thought',
        ctx.homeId,
        { title, mime_type: 'application/octet-stream', data_base64: content.toString('base64') },
        ctx.adminId,
      ).attachment;
    }

    function issueDownload(attachmentId: string, layerId: string = BASE_LAYER_ID): string {
      return issueAttachmentToken(deps(), {
        action: 'download',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId,
        attachmentId,
      }).token;
    }

    function issueUpload(ownerId: string, layerId: string = BASE_LAYER_ID): string {
      return issueAttachmentToken(deps(), {
        action: 'upload',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId,
        ownerType: 'thought',
        ownerId,
      }).token;
    }

    /** URL скачивания по идентификатору вложения. */
    function rawUrl(attachmentId: string): string {
      return `/api/v1/networks/${ctx.networkId}/attachments/${attachmentId}/raw`;
    }

    /** URL загрузки на мысль. */
    function uploadUrl(ownerId: string): string {
      return `/api/v1/networks/${ctx.networkId}/thoughts/${ownerId}/attachments`;
    }

    it('raw по id ключом API: поток, заголовки и побайтовое равенство (8 МиБ)', async () => {
      const content = Buffer.alloc(8 * 1024 * 1024);
      for (let i = 0; i < content.length; i += 4096) content.writeUInt32LE(i, i);
      const attachment = storedFile(content, 'отчёт.txt');
      const res = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(attachment.id),
        headers: authHeaders(ctx),
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['content-type'], 'application/octet-stream');
      assert.equal(res.headers['content-length'], String(content.length));
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      const disposition = String(res.headers['content-disposition']);
      assert.match(disposition, /^attachment; /);
      assert.match(disposition, /filename\*=UTF-8''%D0%BE%D1%82%D1%87%D1%91%D1%82\.txt/);
      assert.deepEqual(res.rawPayload, content);
      // Копия на диске не тронута.
      assert.deepEqual(readFileSync(attachment.file_path!), content);
    });

    it('raw по id: нет вложения — not_found, URL-вложение и внешний путь — no_file', async () => {
      const missing = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(randomUUID()),
        headers: authHeaders(ctx),
      });
      assert.equal(missing.statusCode, 404);
      assert.equal(missing.json().error.details.reason, 'not_found');

      const url = createAttachment(
        ctx.ndb,
        'thought',
        ctx.homeId,
        { kind: 'url', url: 'https://example.com/p', title: 'P' },
        ctx.adminId,
      );
      const urlRes = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(url.id),
        headers: authHeaders(ctx),
      });
      assert.equal(urlRes.statusCode, 404);
      assert.equal(urlRes.json().error.details.reason, 'no_file');

      const externalDir = mkdtempSync(path.join(os.tmpdir(), 'etn-route-ext-'));
      try {
        const external = path.join(externalDir, 'outside.txt');
        writeFileSync(external, 'external secret');
        const externalAttachment = createAttachment(
          ctx.ndb,
          'thought',
          ctx.homeId,
          { kind: 'file', file_path: external, mime_type: 'text/plain' },
          ctx.adminId,
        );
        const res = await ctx.app.inject({
          method: 'GET',
          url: rawUrl(externalAttachment.id),
          headers: authHeaders(ctx),
        });
        assert.equal(res.statusCode, 404);
        assert.equal(res.json().error.details.reason, 'no_file');
        assert.ok(!res.body.includes('outside.txt'));
        assert.ok(!res.body.includes(externalDir));
      } finally {
        rmSync(externalDir, { recursive: true, force: true });
      }
    });

    it('raw по id при ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS=1: внешний путь всё равно no_file', async () => {
      const flagCtx = await buildRestContext({ config: { allowExternalAttachmentPaths: true } });
      const externalDir = mkdtempSync(path.join(os.tmpdir(), 'etn-route-ext-flag-'));
      try {
        const external = path.join(externalDir, 'outside.txt');
        writeFileSync(external, 'external secret');
        const attachment = createAttachment(
          flagCtx.ndb,
          'thought',
          flagCtx.homeId,
          { kind: 'file', file_path: external, mime_type: 'text/plain' },
          flagCtx.adminId,
        );
        const res = await flagCtx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${flagCtx.networkId}/attachments/${attachment.id}/raw`,
          headers: authHeaders(flagCtx),
        });
        assert.equal(res.statusCode, 404);
        assert.equal(res.json().error.details.reason, 'no_file');
        assert.ok(!res.body.includes('outside.txt'));
      } finally {
        rmSync(externalDir, { recursive: true, force: true });
        await closeRestContext(flagCtx);
      }
    });

    it('токен download: 3 применения, 4-е — token_exhausted; значение не в ответе', async () => {
      const attachment = storedFile(Buffer.from('token payload'), 'token.txt');
      const token = issueDownload(attachment.id);
      for (let i = 0; i < DOWNLOAD_USES; i++) {
        const res = await ctx.app.inject({
          method: 'GET',
          url: rawUrl(attachment.id),
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(res.statusCode, 200, `применение ${i + 1}`);
        assert.deepEqual(res.rawPayload, Buffer.from('token payload'));
        assert.ok(!res.body.includes(token));
      }
      const exhausted = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(attachment.id),
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(exhausted.statusCode, 401);
      assert.equal(exhausted.json().error.details.reason, 'token_exhausted');
      assert.ok(!exhausted.body.includes(token));
    });

    it('токен download не принимается на raw?path=, на /me и на загрузке', async () => {
      const attachment = storedFile(Buffer.from('scope'), 'scope.txt');
      const token = issueDownload(attachment.id);
      const rawPath = await ctx.app.inject({
        method: 'GET',
        url:
          `/api/v1/networks/${ctx.networkId}/attachments/raw?path=` +
          encodeURIComponent(attachment.file_path!),
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(rawPath.statusCode, 401);
      assert.equal(rawPath.json().error.details.reason, 'wrong_action');

      const me = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(me.statusCode, 401);
      assert.equal(me.json().error.details.reason, 'wrong_action');

      const uploadBody = multipartBody({
        filename: 'x.txt',
        content: Buffer.from('x'),
        mime: 'text/plain',
      });
      const upload = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': uploadBody.contentType },
        payload: uploadBody.payload,
      });
      // Загрузка с токеном скачивания — wrong_action (тело даже не разбирается).
      assert.equal(upload.statusCode, 401);
      assert.equal(upload.json().error.details.reason, 'wrong_action');
    });

    it('токен download на чужое вложение — wrong_object, применение не сгорает', async () => {
      const first = storedFile(Buffer.from('first'), 'first.txt');
      const second = storedFile(Buffer.from('second'), 'second.txt');
      const token = issueDownload(first.id);
      const wrong = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(second.id),
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(wrong.statusCode, 401);
      assert.equal(wrong.json().error.details.reason, 'wrong_object');
      // Отказ существующего токена корзину/расход не трогает: три применения целы.
      for (let i = 0; i < DOWNLOAD_USES; i++) {
        const ok = await ctx.app.inject({
          method: 'GET',
          url: rawUrl(first.id),
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(ok.statusCode, 200);
      }
    });

    it('токен upload: multipart с title/description — 201, второе применение — token_exhausted', async () => {
      const token = issueUpload(ctx.homeId);
      const body = multipartBody(
        { filename: 'up.txt', content: Buffer.from('uploaded bytes'), mime: 'text/plain' },
        { title: 'Uploaded title', description: 'From a command' },
      );
      const res = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(res.statusCode, 201);
      const created = res.json().data as { id: string; title: string; description: string };
      assert.equal(created.title, 'Uploaded title');
      assert.equal(created.description, 'From a command');
      const stored = getAttachment(ctx.ndb, created.id);
      assert.equal(stored?.kind, 'file');
      assert.equal(readFileSync(stored!.file_path!).toString('utf8'), 'uploaded bytes');

      const second = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(second.statusCode, 401);
      assert.equal(second.json().error.details.reason, 'token_exhausted');
      assert.ok(!second.body.includes(token));
    });

    it('токен upload: JSON — wrong_action без расхода, multipart после него проходит', async () => {
      const token = issueUpload(ctx.homeId);
      const json = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: { kind: 'url', url: 'https://example.com/evil' },
      });
      assert.equal(json.statusCode, 401);
      assert.equal(json.json().error.details.reason, 'wrong_action');

      const body = multipartBody({
        filename: 'after-json.txt',
        content: Buffer.from('still usable'),
        mime: 'text/plain',
      });
      const res = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(res.statusCode, 201, 'JSON-отказ израсходовал применение токена');
    });

    it('токен upload: 415 по Content-Type без расхода, 422 без файла расходует', async () => {
      const token = issueUpload(ctx.homeId);
      const unsupported = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
        payload: 'plain text',
      });
      assert.equal(unsupported.statusCode, 415);

      // 415 не израсходовал: multipart ещё проходит.
      const body = multipartBody({
        filename: 'after-415.txt',
        content: Buffer.from('ok'),
        mime: 'text/plain',
      });
      const first = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(first.statusCode, 201);

      // Новый токен: 422 (нет файла) расходует единственное применение.
      const secondToken = issueUpload(ctx.homeId);
      const noFile = multipartWithoutFile();
      const rejected = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${secondToken}`, 'content-type': noFile.contentType },
        payload: noFile.payload,
      });
      assert.equal(rejected.statusCode, 422);
      const after = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${secondToken}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(after.statusCode, 401);
      assert.equal(after.json().error.details.reason, 'token_exhausted');
    });

    it('токен upload: 413 (файл больше 10 МиБ) расходует применение', async () => {
      const token = issueUpload(ctx.homeId);
      const body = multipartBody({
        filename: 'big.bin',
        content: Buffer.alloc(10 * 1024 * 1024 + 1024, 1),
        mime: 'application/octet-stream',
      });
      const tooLarge = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(tooLarge.statusCode, 413);
      const small = multipartBody({
        filename: 'small.txt',
        content: Buffer.from('small'),
        mime: 'text/plain',
      });
      const retry = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': small.contentType },
        payload: small.payload,
      });
      assert.equal(retry.statusCode, 401);
      assert.equal(retry.json().error.details.reason, 'token_exhausted');
    });

    it('токен upload на другую сеть/владельца — network_mismatch / wrong_object', async () => {
      const token = issueUpload(ctx.homeId);
      const other = createAttachment(
        ctx.ndb,
        'thought',
        ctx.homeId,
        { kind: 'url', url: 'https://example.com/o', title: 'O' },
        ctx.adminId,
      );
      const body = multipartBody({
        filename: 'o.txt',
        content: Buffer.from('o'),
        mime: 'text/plain',
      });
      const wrongOwner = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(other.id),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(wrongOwner.statusCode, 401);
      assert.equal(wrongOwner.json().error.details.reason, 'wrong_object');

      const wrongNetwork = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${randomUUID()}/thoughts/${ctx.homeId}/attachments`,
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      // Сеть сверяется с токеном до открытия БД и до членства.
      assert.equal(wrongNetwork.statusCode, 401);
      assert.equal(wrongNetwork.json().error.details.reason, 'network_mismatch');
    });

    it('сеть удалена после выпуска токена: 404 not_found, каталог и БД не создаются', async () => {
      // Своя сеть: удаление общей сломало бы остальные кейсы файла.
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/networks',
        headers: authHeaders(ctx),
        payload: { display_name: 'Deleted Net' },
      });
      assert.equal(created.statusCode, 201);
      const networkId = (created.json().data as { id: string }).id;
      const dir = networkDir(ctx.dataDir, networkId);
      let attachmentId: string;
      let ownerId: string;
      let downloadToken: string;
      let uploadToken: string;
      try {
        const ndb = openNetworkDb(ctx.dataDir, networkId);
        const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        ownerId = home.id;
        attachmentId = createAttachmentFileResult(
          ndb,
          'thought',
          ownerId,
          {
            title: 'gone.txt',
            mime_type: 'text/plain',
            data_base64: Buffer.from('gone').toString('base64'),
          },
          ctx.adminId,
        ).attachment.id;
        downloadToken = issueAttachmentToken(deps(), {
          action: 'download',
          networkId,
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          attachmentId,
        }).token;
        uploadToken = issueAttachmentToken(deps(), {
          action: 'upload',
          networkId,
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          ownerType: 'thought',
          ownerId,
        }).token;
      } finally {
        closeNetworkDb(networkId);
      }

      const deleted = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/networks/${networkId}`,
        headers: authHeaders(ctx),
      });
      assert.equal(deleted.statusCode, 204, deleted.body);
      assert.equal(existsSync(dir), false, 'каталог удалённой сети должен быть удалён');

      // Аудит отказа по удалённой сети: записи `attachment_token.rejected`
      // (категория `auth`) этой сети ищутся по `details.network_id` — строковой
      // колонки сети у записи нет. Ожидание — ровно одна запись на отказ.
      type RejectionDetails = { reason?: string; action?: string; network_id?: string };
      const rejectionsForNetwork = () =>
        ctx.sys.queryAudit({ category: 'auth', limit: 500 }).filter((entry) => {
          if (entry.action !== 'attachment_token.rejected') return false;
          const details = entry.details as RejectionDetails | null;
          return details?.network_id === networkId;
        });

      const download = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/networks/${networkId}/attachments/${attachmentId}/raw`,
        headers: { authorization: `Bearer ${downloadToken}` },
      });
      assert.equal(download.statusCode, 404);
      const downloadError = download.json().error as {
        details: { reason: string; entity: string };
      };
      assert.equal(downloadError.details.reason, 'not_found');
      assert.equal(downloadError.details.entity, 'network');
      const afterDownload = rejectionsForNetwork();
      assert.equal(afterDownload.length, 1, 'на отказ download — ровно одна запись аудита');
      assert.equal(afterDownload[0]!.category, 'auth');
      assert.equal(
        (afterDownload[0]!.details as RejectionDetails).reason,
        'not_found',
        'причина отказа по удалённой сети — not_found',
      );
      assert.equal(
        existsSync(dir),
        false,
        'проверка токена пересоздала каталог и БД удалённой сети (ошибка 2c3a42cd)',
      );

      // Отказ случился до атомарного расхода: токен ещё жив и снова упирается
      // в отсутствие сети, а не в `token_exhausted`.
      const again = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/networks/${networkId}/attachments/${attachmentId}/raw`,
        headers: { authorization: `Bearer ${downloadToken}` },
      });
      assert.equal(again.statusCode, 404);
      const againError = again.json().error as { details: { reason: string; entity: string } };
      assert.equal(againError.details.reason, 'not_found');
      assert.equal(againError.details.entity, 'network');
      assert.equal(
        rejectionsForNetwork().length,
        2,
        'на повторный отказ download — ещё ровно одна запись аудита',
      );

      // Ветка загрузки — тот же класс: сеть проверяется до открытия БД.
      const body = multipartBody({
        filename: 'x.txt',
        content: Buffer.from('x'),
        mime: 'text/plain',
      });
      const upload = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${networkId}/thoughts/${ownerId}/attachments`,
        headers: { authorization: `Bearer ${uploadToken}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(upload.statusCode, 404);
      const uploadError = upload.json().error as { details: { reason: string; entity: string } };
      assert.equal(uploadError.details.reason, 'not_found');
      assert.equal(uploadError.details.entity, 'network');
      assert.equal(existsSync(dir), false, 'проверка upload-токена пересоздала каталог сети');

      const rejections = rejectionsForNetwork();
      assert.equal(rejections.length, 3, 'по одной записи аудита на каждый из трёх отказов');
      // Действие в записи различает ветки: две неудачи download и одна upload.
      assert.deepEqual(
        rejections.map((entry) => (entry.details as RejectionDetails).action).sort(),
        ['download', 'download', 'upload'],
      );
      const auditText = JSON.stringify(rejections);
      assert.ok(!auditText.includes(downloadToken), 'значение download-токена попало в audit_log');
      assert.ok(!auditText.includes(uploadToken), 'значение upload-токена попало в audit_log');
    });

    it('слой: токен читает и пишет в своём слое, Client-Id другого слоя не влияет', async () => {
      const layerA = createLayer(ctx.ndb, {
        parentId: BASE_LAYER_ID,
        title: 'Layer A',
        createdBy: ctx.adminId,
      });
      const layerB = createLayer(ctx.ndb, {
        parentId: BASE_LAYER_ID,
        title: 'Layer B',
        createdBy: ctx.adminId,
      });
      const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layerA.id);
      let attachment: Attachment;
      try {
        attachment = createAttachmentFileResult(
          layerNdb,
          'thought',
          ctx.homeId,
          { title: 'layer-a.bin', mime_type: 'text/plain', data_base64: Buffer.from('layer A').toString('base64') },
          ctx.adminId,
        ).attachment;
      } finally {
        closeNetworkDb(ctx.networkId, layerA.id);
      }
      const clientId = `client-${randomUUID()}`;
      setSessionLayer(ctx.ndb, ctx.adminId, clientId, layerB.id, 0);

      const token = issueDownload(attachment.id, layerA.id);
      const viaToken = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(attachment.id),
        headers: { authorization: `Bearer ${token}`, ...clientHeaders(clientId) },
      });
      assert.equal(viaToken.statusCode, 200);
      assert.deepEqual(viaToken.rawPayload, Buffer.from('layer A'));

      // Ключом в том же Client-Id (слой B) вложение не видно — токен его не
      // наследует, он работает в слое выпуска.
      const viaKey = await ctx.app.inject({
        method: 'GET',
        url: rawUrl(attachment.id),
        headers: { ...authHeaders(ctx), ...clientHeaders(clientId) },
      });
      assert.equal(viaKey.statusCode, 404);
      assert.equal(viaKey.json().error.details.reason, 'not_found');

      // Запись по токену тоже идёт в слой A.
      const uploadToken = issueUpload(ctx.homeId, layerA.id);
      const body = multipartBody({
        filename: 'layer-a-upload.txt',
        content: Buffer.from('written in A'),
        mime: 'text/plain',
      });
      const created = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: {
          authorization: `Bearer ${uploadToken}`,
          'content-type': body.contentType,
          ...clientHeaders(clientId),
        },
        payload: body.payload,
      });
      assert.equal(created.statusCode, 201);
      const createdId = (created.json().data as { id: string }).id;
      const a = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layerA.id);
      try {
        assert.ok(getAttachment(a, createdId) !== null, 'запись токена не попала в слой A');
      } finally {
        closeNetworkDb(ctx.networkId, layerA.id);
      }
      const b = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layerB.id);
      try {
        assert.equal(getAttachment(b, createdId), null, 'запись токена просочилась в слой B');
      } finally {
        closeNetworkDb(ctx.networkId, layerB.id);
      }
    });

    it('ограничитель частоты: серия неверных токенов — 429 с retry-after, корзина ключей не задета', async () => {
      const limited = await buildRestContext();
      const attachment = createAttachmentFileResult(
        limited.ndb,
        'thought',
        limited.homeId,
        { title: 'limit.txt', mime_type: 'text/plain', data_base64: Buffer.from('x').toString('base64') },
        limited.adminId,
      ).attachment;
      try {
        let lastStatus = 0;
        let lastBody: { error?: { code?: string; details?: { retry_after_seconds?: number } } } = {};
        for (let i = 0; i < 11; i++) {
          const res = await limited.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${limited.networkId}/attachments/${attachment.id}/raw`,
            headers: { authorization: `Bearer etn_at_bogus_${i}` },
          });
          lastStatus = res.statusCode;
          lastBody = res.json();
        }
        assert.equal(lastStatus, 429, 'серия неверных токенов не заблокировала корзину');
        assert.equal(lastBody.error?.code, 'RATE_LIMITED');
        assert.ok((lastBody.error?.details?.retry_after_seconds ?? 0) > 0);

        // Корзина `etn_at_` не влияет на ключи API: обычный запрос проходит.
        const keyOk = await limited.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${limited.networkId}/attachments/${attachment.id}/raw`,
          headers: authHeaders(limited),
        });
        assert.equal(keyOk.statusCode, 200);

        // Отказы invalid_token записаны в аудит без значения токена.
        const failures = limited.sys
          .queryAudit({ category: 'auth', limit: 500 })
          .filter((entry) => entry.action === 'login_failed');
        assert.ok(failures.some((entry) => (entry.details as { reason?: string }).reason === 'invalid_token'));
        assert.ok(!JSON.stringify(failures).includes('etn_at_bogus'));
      } finally {
        await closeRestContext(limited);
      }
    });

    it('отсутствующий слой после выпуска — layer_missing', async () => {
      const layer = createLayer(ctx.ndb, {
        parentId: BASE_LAYER_ID,
        title: 'Temporary',
        createdBy: ctx.adminId,
      });
      const token = issueUpload(ctx.homeId, layer.id);
      deleteLayer(ctx.ndb, layer.id, undefined, 0);
      const body = multipartBody({
        filename: 'gone.txt',
        content: Buffer.from('gone'),
        mime: 'text/plain',
      });
      const res = await ctx.app.inject({
        method: 'POST',
        url: uploadUrl(ctx.homeId),
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      });
      assert.equal(res.statusCode, 401);
      assert.equal(res.json().error.details.reason, 'layer_missing');
    });
  },
);
