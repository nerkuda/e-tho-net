/**
 * Регрессионные тесты ошибки 42f46f27 (находка п.9 ошибки 4ba7e788): каскад
 * физического удаления публикации (`purgePublication`) обязан проверять
 * захват вложений публикации (требование f8d55c19) до изменения и получать
 * актора от всех пользовательских каналов — чистка корзины (REST и MCP),
 * REST `DELETE /publications/:id`, MCP `publications.delete`.
 *
 * Покрытие: чужой захват вложения-обложки (и другого вложения публикации, и
 * общего вложения с мыслью) → `LOCKED` с держателем на каждом канале, ничего
 * не удалено; собственный захват проходит; без захватов — прежнее поведение
 * (публикация и осиротевшее вложение удаляются). Проверки идут через
 * продуктовые пути (REST и MCP) на изолированных временных БД. Skipped when
 * the `better-sqlite3` native binding is unavailable.
 *
 * Слой-осознанность сбора (доработка круга 2): в основе владения собираются по
 * СЫРОЙ `attachment_owners` всех слоёв — владение, записанное в сеансе слоя,
 * защищено и при удалении публикации из основы; в сеансе слоя — через
 * `attachment_owners_v` (видима цепочка текущего слоя: own/основа дают
 * `LOCKED`, чужая ветка не даёт ложного `LOCKED` до `purge_base_only`).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { openNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { createAttachmentFile } from '../src/domain/attachment-service.js';
import { updatePublication } from '../src/domain/publication-service.js';
import {
  buildRestContext,
  clientHeaders,
  closeRestContext,
  createPlainUser,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  toolJson,
  toolText,
  type McpClientHandle,
} from './mcp-helpers.js';

interface ApiResult {
  statusCode: number;
  data: Record<string, unknown>;
  errorCode?: string;
  raw: Record<string, unknown>;
}

async function api(
  ctx: RestTestContext,
  key: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<ApiResult> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1/networks/${ctx.networkId}${url}`,
    headers: { authorization: `Bearer ${key}`, ...headers },
    ...(payload === undefined ? {} : { payload }),
  });
  const json = (res.body.trim() === ''
    ? {}
    : res.json()) as {
    data?: unknown;
    error?: { code?: string };
  };
  return {
    statusCode: res.statusCode,
    data: (json.data as Record<string, unknown> | undefined) ?? {},
    errorCode: json.error?.code,
    raw: json as Record<string, unknown>,
  };
}

function expectLocked(res: ApiResult, holderId: string): void {
  assert.equal(res.statusCode, 409, `ожидался 409 LOCKED, получено ${res.statusCode}`);
  assert.equal(res.errorCode, 'LOCKED');
  const details = (res.raw.error as { details?: { holder?: { user_id?: string } } } | undefined)
    ?.details;
  assert.equal(details?.holder?.user_id, holderId, 'LOCKED обязан указать держателя');
}

/** `details` канонического тела ошибки REST. */
function errorDetails(res: ApiResult): Record<string, unknown> {
  return ((res.raw.error as { details?: Record<string, unknown> } | undefined)?.details ?? {});
}

/** Ожидать `VALIDATION_ERROR` с доменным подкодом (`purge_base_only`/`deletion_blocked`). */
function expectValidationCode(res: ApiResult, code: string): void {
  assert.equal(res.statusCode, 422, `ожидался 422 ${code}, получено ${res.statusCode}`);
  assert.equal(res.errorCode, 'VALIDATION_ERROR');
  assert.equal(errorDetails(res).code, code, `ожидался подкод ${code}`);
}

/** Создать рабочий слой (ребёнок основы) через REST. */
async function createLayerRest(ctx: RestTestContext, title: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/layers`,
    headers: { authorization: `Bearer ${ctx.adminKey}` },
    payload: { title },
  });
  assert.equal(res.statusCode, 201, res.body);
  return (res.json().data as { id: string }).id;
}

/** Выбрать сеансовый слой пары (пользователь, Client-Id). */
async function selectLayerRest(
  ctx: RestTestContext,
  key: string,
  layerId: string,
  clientId: string,
): Promise<void> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
    headers: { authorization: `Bearer ${key}`, ...clientHeaders(clientId) },
    payload: {},
  });
  assert.equal(res.statusCode, 200, res.body);
}

async function lock(
  ctx: RestTestContext,
  key: string,
  entityType: string,
  entityId: string,
): Promise<string> {
  const res = await api(ctx, key, 'POST', '/locks', {
    entity_type: entityType,
    entity_id: entityId,
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.raw));
  return res.data.id as string;
}

function addMember(ctx: RestTestContext): { userId: string; key: string } {
  const member = createPlainUser(ctx);
  ctx.sys.addNetworkMember(ctx.networkId, member.userId, 'member', ctx.adminId);
  return member;
}

async function createPublicationRest(
  ctx: RestTestContext,
  key: string,
  title: string,
): Promise<string> {
  const res = await api(ctx, key, 'POST', '/publications', { title });
  assert.equal(res.statusCode, 201, JSON.stringify(res.raw));
  return res.data.id as string;
}

/** Уникальные байты файла: дедупликация по хэшу не должна склеивать вложения. */
function uniqueFileBase64(tag: string): string {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(tag)]).toString(
    'base64',
  );
}

/** Загрузить файл-обложку публикации через REST и назначить его обложкой. */
async function attachCoverRest(
  ctx: RestTestContext,
  key: string,
  publicationId: string,
  tag: string,
): Promise<string> {
  const upload = await api(ctx, key, 'POST', `/publications/${publicationId}/attachments/file`, {
    mime_type: 'image/png',
    data_base64: uniqueFileBase64(tag),
    title: tag,
  });
  assert.equal(upload.statusCode, 201, JSON.stringify(upload.raw));
  const attachmentId = upload.data.id as string;
  const cover = await api(ctx, key, 'PATCH', `/publications/${publicationId}`, {
    cover_attachment_id: attachmentId,
  });
  assert.equal(cover.statusCode, 200, JSON.stringify(cover.raw));
  return attachmentId;
}

interface PublicationSnapshot {
  id: string;
  cover_attachment_id: string | null;
  marked_for_deletion: number;
}

function publicationRow(ndb: NetworkDb, id: string): PublicationSnapshot | undefined {
  return ndb
    .prepare('SELECT id, cover_attachment_id, marked_for_deletion FROM publications_v WHERE id = ?')
    .get(id) as PublicationSnapshot | undefined;
}

function attachmentExists(ndb: NetworkDb, id: string): boolean {
  return ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(id) !== undefined;
}

function ownershipCount(ndb: NetworkDb, attachmentId: string): number {
  return (
    ndb
      .prepare('SELECT COUNT(*) AS c FROM attachment_owners_v WHERE attachment_id = ?')
      .get(attachmentId) as { c: number }
  ).c;
}

function attachmentFilePath(ndb: NetworkDb, id: string): string | null {
  const row = ndb.prepare('SELECT file_path FROM attachments WHERE id = ?').get(id) as
    | { file_path: string | null }
    | undefined;
  return row?.file_path ?? null;
}

/** Сырая строка вложения (все слои) — `attachments_v` в основе слой не видит. */
function rawAttachmentExists(ndb: NetworkDb, id: string): boolean {
  return ndb.prepare('SELECT 1 AS x FROM attachments WHERE id = ?').get(id) !== undefined;
}

/** Живых строк владения (сырая таблица, все слои) для пары вложение-владелец. */
function rawOwnershipCount(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: string,
  ownerId: string,
): number {
  return (
    ndb
      .prepare(
        `SELECT COUNT(*) AS c FROM attachment_owners
          WHERE attachment_id = ? AND owner_type = ? AND owner_id = ? AND deleted = 0`,
      )
      .get(attachmentId, ownerType, ownerId) as { c: number }
  ).c;
}

/** Второй участник сети для MCP-контекста (отдельный ключ и пользователь). */
async function addMcpMember(
  ctx: Awaited<ReturnType<typeof buildMcpContext>>,
): Promise<McpClientHandle & { userId: string }> {
  const userId = randomUUID();
  ctx.sys.createUser({ id: userId, username: `member-${userId.slice(0, 8)}`, displayName: null });
  const gen = generateApiKey();
  ctx.sys.createApiKey({
    id: randomUUID(),
    userId,
    label: 'member',
    keyHash: hashApiKey(gen.key),
    keyPrefix: gen.keyPrefix,
  });
  ctx.sys.addNetworkMember(ctx.networkId, userId, 'member', ctx.adminId);
  const handle = await connectMcpClient(ctx, gen.key);
  return { ...handle, userId };
}

/** Каноническая ошибка MCP: код и `Details`-объект. */
function errorOf(text: string): { code: string; details: Record<string, unknown> } {
  const match = /^ETN error \[([A-Z_]+)\]:/.exec(text);
  assert.notEqual(match, null, `не канонический текст ошибки: ${text}`);
  const marker = text.indexOf('Details: ');
  const details =
    marker === -1
      ? {}
      : (JSON.parse(text.slice(marker + 'Details: '.length)) as Record<string, unknown>);
  return { code: match![1]!, details };
}

/** Создать публикацию и файл-обложку в MCP-контексте (фикстура через домен). */
function seedPublicationWithCover(
  ndb: NetworkDb,
  userId: string,
  publicationId: string,
  tag: string,
): string {
  const attachmentId = createAttachmentFile(
    ndb,
    'publication',
    publicationId,
    {
      title: tag,
      mime_type: 'image/png',
      data_base64: uniqueFileBase64(tag),
    },
    userId,
  ).id;
  updatePublication(ndb, publicationId, { cover_attachment_id: attachmentId }, userId);
  return attachmentId;
}

describe(
  'захват (LOCKED) — удаление публикации уважает захват вложений (ошибка 42f46f27)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST: DELETE и чистка корзины при чужом захвате обложки — LOCKED, ничего не удалено; свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const pub = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-захват');
        const cover = await attachCoverRest(ctx, ctx.adminKey, pub, 'обложка-rest');
        const filePath = attachmentFilePath(ctx.ndb, cover);
        assert.ok(filePath !== null && fs.existsSync(filePath), 'файл обложки создан');
        await lock(ctx, ctx.adminKey, 'attachment', cover);

        // REST DELETE чужим участником — LOCKED до каскада.
        expectLocked(await api(ctx, bob.key, 'DELETE', `/publications/${pub}`), ctx.adminId);
        let row = publicationRow(ctx.ndb, pub);
        assert.ok(row !== undefined, 'публикация не удалена при чужом захвате');
        assert.equal(row.marked_for_deletion, 0);
        assert.equal(row.cover_attachment_id, cover, 'обложка публикации не сброшена');
        assert.ok(attachmentExists(ctx.ndb, cover), 'захваченное вложение не удалено');
        assert.equal(ownershipCount(ctx.ndb, cover), 1, 'владение вложением не снято');
        assert.ok(fs.existsSync(filePath), 'файл вложения не удалён');

        // Чистка корзины чужим участником — LOCKED, ничего не удалено.
        const trashed = await api(ctx, ctx.adminKey, 'POST', `/publications/${pub}/trash`);
        assert.equal(trashed.statusCode, 200, JSON.stringify(trashed.raw));
        expectLocked(await api(ctx, bob.key, 'POST', '/trash/purge', { ids: [pub] }), ctx.adminId);
        row = publicationRow(ctx.ndb, pub);
        assert.ok(row !== undefined, 'публикация не удалена из корзины при чужом захвате');
        assert.equal(row.marked_for_deletion, 1, 'публикация осталась в корзине');
        assert.equal(row.cover_attachment_id, cover);
        assert.ok(attachmentExists(ctx.ndb, cover), 'захваченное вложение не удалено');
        assert.equal(ownershipCount(ctx.ndb, cover), 1);
        assert.ok(fs.existsSync(filePath), 'файл вложения не удалён');

        // Собственный захват не блокирует: держатель удаляет публикацию.
        const own = await api(ctx, ctx.adminKey, 'DELETE', `/publications/${pub}`);
        assert.equal(own.statusCode, 204, JSON.stringify(own.raw));
        assert.equal(publicationRow(ctx.ndb, pub), undefined, 'публикация удалена держателем');
        assert.equal(attachmentExists(ctx.ndb, cover), false, 'осиротевшее вложение удалено');
        assert.equal(ownershipCount(ctx.ndb, cover), 0, 'владение снято');
        assert.equal(fs.existsSync(filePath), false, 'файл вложения удалён');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: захват другого вложения публикации (не обложки) тоже даёт LOCKED', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const pub = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-2');
        const cover = await attachCoverRest(ctx, ctx.adminKey, pub, 'обложка-2');
        const extra = await api(ctx, ctx.adminKey, 'POST', `/publications/${pub}/attachments`, {
          kind: 'url',
          url: 'https://example.com/extra.png',
          title: 'доп. вложение',
        });
        assert.equal(extra.statusCode, 201, JSON.stringify(extra.raw));
        const extraId = extra.data.id as string;
        await lock(ctx, ctx.adminKey, 'attachment', extraId);

        expectLocked(await api(ctx, bob.key, 'DELETE', `/publications/${pub}`), ctx.adminId);
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация не удалена');
        assert.ok(attachmentExists(ctx.ndb, cover), 'обложка не удалена');
        assert.ok(attachmentExists(ctx.ndb, extraId), 'захваченное вложение не удалено');
        assert.equal(ownershipCount(ctx.ndb, extraId), 1, 'владение не снято');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: общее вложение (мысль + обложка) при чужом захвате — LOCKED; свой захват удаляет только владение публикации', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const pub = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-общая');
        const cover = await attachCoverRest(ctx, ctx.adminKey, pub, 'обложка-общая');
        const thought = await api(ctx, ctx.adminKey, 'POST', '/thoughts', { title: 'Мысль-владелец' });
        assert.equal(thought.statusCode, 201, JSON.stringify(thought.raw));
        const thoughtId = thought.data.id as string;
        const copied = await api(ctx, ctx.adminKey, 'POST', `/attachments/${cover}/copy`, {
          target_owner_type: 'thought',
          target_owner_ids: [thoughtId],
        });
        assert.equal(copied.statusCode, 200, JSON.stringify(copied.raw));
        assert.equal(ownershipCount(ctx.ndb, cover), 2, 'вложение общее: публикация и мысль');

        await lock(ctx, ctx.adminKey, 'attachment', cover);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/publications/${pub}`), ctx.adminId);
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация не удалена');
        assert.equal(ownershipCount(ctx.ndb, cover), 2, 'владения общего вложения целы');

        const own = await api(ctx, ctx.adminKey, 'DELETE', `/publications/${pub}`);
        assert.equal(own.statusCode, 204, JSON.stringify(own.raw));
        assert.equal(attachmentExists(ctx.ndb, cover), true, 'общее вложение не удалено');
        assert.equal(ownershipCount(ctx.ndb, cover), 1, 'снято только владение публикации');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: без захватов — прежнее поведение (DELETE и чистка корзины удаляют публикацию и осиротевшее вложение)', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const pubA = await createPublicationRest(ctx, ctx.adminKey, 'Без захвата A');
        const coverA = await attachCoverRest(ctx, ctx.adminKey, pubA, 'обложка-без-захвата-a');
        const fileA = attachmentFilePath(ctx.ndb, coverA);
        const delA = await api(ctx, bob.key, 'DELETE', `/publications/${pubA}`);
        assert.equal(delA.statusCode, 204, JSON.stringify(delA.raw));
        assert.equal(publicationRow(ctx.ndb, pubA), undefined);
        assert.equal(attachmentExists(ctx.ndb, coverA), false);
        assert.equal(ownershipCount(ctx.ndb, coverA), 0);
        assert.ok(fileA !== null && !fs.existsSync(fileA), 'файл осиротевшего вложения удалён');

        const pubB = await createPublicationRest(ctx, ctx.adminKey, 'Без захвата B');
        const coverB = await attachCoverRest(ctx, ctx.adminKey, pubB, 'обложка-без-захвата-b');
        const trashB = await api(ctx, ctx.adminKey, 'POST', `/publications/${pubB}/trash`);
        assert.equal(trashB.statusCode, 200, JSON.stringify(trashB.raw));
        const purgeB = await api(ctx, bob.key, 'POST', '/trash/purge', { ids: [pubB] });
        assert.equal(purgeB.statusCode, 200, JSON.stringify(purgeB.raw));
        assert.equal(purgeB.data.purged, 1);
        assert.equal(publicationRow(ctx.ndb, pubB), undefined);
        assert.equal(attachmentExists(ctx.ndb, coverB), false);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP: publications.delete и trash.purge при чужом захвате обложки — LOCKED, ничего не удалено; свой захват и без захвата — прежнее поведение', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const bob = await addMcpMember(ctx);
          try {
            // (а) publications.delete под чужим захватом обложки.
            const pub1 = toolJson<{ id: string }>(
              await callOp(admin.client, 'publications.create', {
                network_id: ctx.networkId,
                title: 'MCP-захват',
              }),
            );
            const cover1 = seedPublicationWithCover(ndb, ctx.adminId, pub1.id, 'обложка-mcp');
            const acq1 = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'attachment',
              entity_id: cover1,
            });
            assert.equal(acq1.isError, undefined, toolText(acq1));

            const del1 = await callOp(
              bob.client,
              'publications.delete',
              { network_id: ctx.networkId, publication_id: pub1.id },
              true,
            );
            assert.notEqual(del1.isError, undefined, 'ожидалась ошибка LOCKED');
            const errDel = errorOf(toolText(del1));
            assert.equal(errDel.code, 'LOCKED');
            assert.equal(
              (errDel.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
              'LOCKED обязан указать держателя',
            );
            assert.ok(publicationRow(ndb, pub1.id) !== undefined, 'публикация не удалена');
            assert.ok(attachmentExists(ndb, cover1), 'захваченное вложение не удалено');
            assert.equal(ownershipCount(ndb, cover1), 1, 'владение не снято');

            // (б) trash.purge под чужим захватом обложки.
            const trash1 = await callOp(admin.client, 'publications.trash', {
              network_id: ctx.networkId,
              publication_id: pub1.id,
            });
            assert.equal(trash1.isError, undefined, toolText(trash1));
            const purge1 = await callOp(
              bob.client,
              'trash.purge',
              { network_id: ctx.networkId },
              true,
            );
            assert.notEqual(purge1.isError, undefined, 'ожидалась ошибка LOCKED');
            const errPurge = errorOf(toolText(purge1));
            assert.equal(errPurge.code, 'LOCKED');
            assert.equal(
              (errPurge.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
            );
            const row1 = publicationRow(ndb, pub1.id);
            assert.ok(row1 !== undefined, 'публикация не удалена из корзины');
            assert.equal(row1.marked_for_deletion, 1, 'публикация осталась в корзине');
            assert.ok(attachmentExists(ndb, cover1), 'захваченное вложение не удалено');
            assert.equal(ownershipCount(ndb, cover1), 1);

            // (в) Свой захват не блокирует: держатель удаляет публикацию.
            const own = await callOp(
              admin.client,
              'publications.delete',
              { network_id: ctx.networkId, publication_id: pub1.id },
              true,
            );
            assert.equal(own.isError, undefined, toolText(own));
            assert.equal(publicationRow(ndb, pub1.id), undefined, 'публикация удалена');
            assert.equal(attachmentExists(ndb, cover1), false, 'осиротевшее вложение удалено');
            assert.equal(ownershipCount(ndb, cover1), 0);

            // (г) Без захватов — прежнее поведение через publications.delete.
            const pub2 = toolJson<{ id: string }>(
              await callOp(admin.client, 'publications.create', {
                network_id: ctx.networkId,
                title: 'MCP-без-захвата',
              }),
            );
            const cover2 = seedPublicationWithCover(ndb, ctx.adminId, pub2.id, 'обложка-mcp-2');
            const del2 = await callOp(
              bob.client,
              'publications.delete',
              { network_id: ctx.networkId, publication_id: pub2.id },
              true,
            );
            assert.equal(del2.isError, undefined, toolText(del2));
            assert.equal(publicationRow(ndb, pub2.id), undefined);
            assert.equal(attachmentExists(ndb, cover2), false);

            // (д) Без захватов — прежнее поведение через trash.purge.
            const pub3 = toolJson<{ id: string }>(
              await callOp(admin.client, 'publications.create', {
                network_id: ctx.networkId,
                title: 'MCP-корзина-без-захвата',
              }),
            );
            const cover3 = seedPublicationWithCover(ndb, ctx.adminId, pub3.id, 'обложка-mcp-3');
            const trash3 = await callOp(admin.client, 'publications.trash', {
              network_id: ctx.networkId,
              publication_id: pub3.id,
            });
            assert.equal(trash3.isError, undefined, toolText(trash3));
            const purge3 = await callOp(
              bob.client,
              'trash.purge',
              { network_id: ctx.networkId },
              true,
            );
            assert.equal(purge3.isError, undefined, toolText(purge3));
            assert.equal(publicationRow(ndb, pub3.id), undefined);
            assert.equal(attachmentExists(ndb, cover3), false);
          } finally {
            await bob.close();
          }
        } finally {
          await admin.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('слой: владение вложением записано в сеансе слоя; из основы чужой захват — LOCKED (сырой сбор всех слоёв), без захвата и свой — прежний отказ удерживающего слоя', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        // Публикация — в основе; владение вложением администратор записывает
        // в сеансе рабочего слоя (отдельная пара user + Client-Id).
        const layerId = await createLayerRest(ctx, 'Слой-владение');
        const layerClient = 'layer-owner-client';
        await selectLayerRest(ctx, ctx.adminKey, layerId, layerClient);

        const pub = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-слой-владение');
        const upload = await api(
          ctx,
          ctx.adminKey,
          'POST',
          `/publications/${pub}/attachments/file`,
          {
            mime_type: 'image/png',
            data_base64: uniqueFileBase64('обложка-слой'),
            title: 'обложка-слой',
          },
          clientHeaders(layerClient),
        );
        assert.equal(upload.statusCode, 201, JSON.stringify(upload.raw));
        const cover = upload.data.id as string;

        // Владение — живая строка слоя (не основы).
        const ownerRows = ctx.ndb
          .prepare(
            `SELECT layer_id, deleted FROM attachment_owners
              WHERE attachment_id = ? AND owner_type = 'publication' AND owner_id = ?`,
          )
          .all(cover, pub) as Array<{ layer_id: string; deleted: number }>;
        assert.equal(ownerRows.length, 1, 'одна строка владения публикации');
        assert.equal(ownerRows[0]!.layer_id, layerId, 'владение записано в слое, не в основе');
        assert.equal(ownerRows[0]!.deleted, 0);
        // В контексте основы через слойное представление владение слоя не видно —
        // поэтому сбор в основе обязан читать сырую таблицу всех слоёв.
        const visibleInBase = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM attachment_owners_v WHERE attachment_id = ?')
            .get(cover) as { c: number }
        ).c;
        assert.equal(visibleInBase, 0, 'в основе владение из слоя через attachment_owners_v не видно');
        const filePath = attachmentFilePath(ctx.ndb, cover);
        assert.ok(filePath !== null && fs.existsSync(filePath), 'файл обложки создан');

        // Без захватов — прежнее поведение: публикация удерживается слоем
        // (deletion_blocked), до LOCKED дело не доходит.
        const noLock = await api(ctx, bob.key, 'DELETE', `/publications/${pub}`);
        expectValidationCode(noLock, 'deletion_blocked');
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация цела');
        assert.equal(rawAttachmentExists(ctx.ndb, cover), true);
        assert.equal(rawOwnershipCount(ctx.ndb, cover, 'publication', pub), 1);

        // Чужой захват из основы: сырой сбор всех слоёв видит владение слоя → LOCKED.
        await lock(ctx, ctx.adminKey, 'attachment', cover);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/publications/${pub}`), ctx.adminId);
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация не удалена при чужом захвате');
        assert.equal(rawAttachmentExists(ctx.ndb, cover), true, 'захваченное вложение не удалено');
        assert.equal(rawOwnershipCount(ctx.ndb, cover, 'publication', pub), 1, 'владение не снято');
        assert.ok(filePath !== null && fs.existsSync(filePath), 'файл вложения не удалён');

        // Свой захват проходит проверку захвата: отказ даёт удерживающий слой, не LOCKED.
        const own = await api(ctx, ctx.adminKey, 'DELETE', `/publications/${pub}`);
        expectValidationCode(own, 'deletion_blocked');
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация цела');
        assert.equal(rawAttachmentExists(ctx.ndb, cover), true);
        assert.equal(rawOwnershipCount(ctx.ndb, cover, 'publication', pub), 1);
        assert.ok(filePath !== null && fs.existsSync(filePath), 'файл вложения не удалён');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой: сеанс слоя собирает владения через attachment_owners_v — цепочка слоя даёт LOCKED, чужая ветка не даёт ложного LOCKED (purge_base_only)', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const layerA = await createLayerRest(ctx, 'Ветка A');
        const layerB = await createLayerRest(ctx, 'Ветка B');
        const bobA = 'bob-layer-a';
        const bobB = 'bob-layer-b';
        const adminB = 'admin-layer-b';
        await selectLayerRest(ctx, bob.key, layerA, bobA);
        await selectLayerRest(ctx, bob.key, layerB, bobB);
        await selectLayerRest(ctx, ctx.adminKey, layerB, adminB);

        // Публикация — в основе; владение вложением записано в ветке B.
        const pub = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-ветка');
        const upload = await api(
          ctx,
          ctx.adminKey,
          'POST',
          `/publications/${pub}/attachments/file`,
          {
            mime_type: 'image/png',
            data_base64: uniqueFileBase64('обложка-ветка-b'),
            title: 'обложка-ветка-b',
          },
          clientHeaders(adminB),
        );
        assert.equal(upload.statusCode, 201, JSON.stringify(upload.raw));
        const coverB = upload.data.id as string;
        const ownerRow = ctx.ndb
          .prepare(
            `SELECT layer_id FROM attachment_owners
              WHERE attachment_id = ? AND owner_type = 'publication' AND owner_id = ? AND deleted = 0`,
          )
          .get(coverB, pub) as { layer_id: string } | undefined;
        assert.equal(ownerRow?.layer_id, layerB, 'владение записано в слое B');
        await lock(ctx, ctx.adminKey, 'attachment', coverB);

        // Сеанс ветки A: владение из ветки B невидимо через attachment_owners_v —
        // отказ по основе (purge_base_only), а не ложный LOCKED.
        const inA = await api(ctx, bob.key, 'DELETE', `/publications/${pub}`, undefined, clientHeaders(bobA));
        expectValidationCode(inA, 'purge_base_only');
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация цела');
        assert.equal(rawAttachmentExists(ctx.ndb, coverB), true, 'вложение цело');
        assert.equal(rawOwnershipCount(ctx.ndb, coverB, 'publication', pub), 1, 'владение цело');

        // Сеанс ветки B: собственное владение слоя видимо — чужой захват даёт LOCKED.
        const inB = await api(ctx, bob.key, 'DELETE', `/publications/${pub}`, undefined, clientHeaders(bobB));
        expectLocked(inB, ctx.adminId);
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация цела');
        assert.equal(rawAttachmentExists(ctx.ndb, coverB), true);
        assert.equal(rawOwnershipCount(ctx.ndb, coverB, 'publication', pub), 1);

        // Свой захват проходит проверку захвата и упирается в запрет удаления в слое.
        const ownInB = await api(
          ctx,
          ctx.adminKey,
          'DELETE',
          `/publications/${pub}`,
          undefined,
          clientHeaders(adminB),
        );
        expectValidationCode(ownInB, 'purge_base_only');
        assert.ok(publicationRow(ctx.ndb, pub) !== undefined, 'публикация цела');

        // Без захватов в сеансе слоя — прежний отказ purge_base_only.
        const pub2 = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-ветка-без-захвата');
        const plainInA = await api(ctx, bob.key, 'DELETE', `/publications/${pub2}`, undefined, clientHeaders(bobA));
        expectValidationCode(plainInA, 'purge_base_only');
        assert.ok(publicationRow(ctx.ndb, pub2) !== undefined, 'публикация цела');

        // Владение в ОСНОВЕ видно из сеанса слоя через цепочку (attachment_owners_v):
        // чужой захват обложки основы даёт LOCKED и в сеансе ветки A.
        const pub3 = await createPublicationRest(ctx, ctx.adminKey, 'Публикация-основа-обложка');
        const cover3 = await attachCoverRest(ctx, ctx.adminKey, pub3, 'обложка-основа-слой');
        await lock(ctx, ctx.adminKey, 'attachment', cover3);
        const baseInA = await api(ctx, bob.key, 'DELETE', `/publications/${pub3}`, undefined, clientHeaders(bobA));
        expectLocked(baseInA, ctx.adminId);
        assert.ok(publicationRow(ctx.ndb, pub3) !== undefined, 'публикация цела');
        assert.equal(rawAttachmentExists(ctx.ndb, cover3), true);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
