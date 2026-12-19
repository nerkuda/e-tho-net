/**
 * Регрессионные тесты остатка 4ba7e788 (п.7): каскад физического удаления
 * мысли/связи обязан проверять захват дочерних объектов (связи, комментарии,
 * вложения, концы удаляемых связей — требование f8d55c19) до изменения:
 * чужой захват любого из них — `LOCKED` с держателем, ничего не удалено.
 *
 * Покрыты F1 (`DELETE /thoughts/A` удалял захваченную инцидентную связь) и
 * F2 (`POST /trash/purge` связи удалял захваченное вложение связи), а также
 * аналоги: удаление мысли с захваченным комментарием/вложением/концом связи,
 * удаление связи с захваченным вложением/комментарием (MCP `links.delete`,
 * `thoughts.delete`, `trash.purge`). Проверки идут через продуктовые пути
 * (REST и MCP) на изолированных временных БД. Skipped when the
 * `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createInMemoryNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { createAttachment, createAttachmentFile } from '../src/domain/attachment-service.js';
import { createComment } from '../src/domain/comment-service.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import { removeLinkTargets } from '../src/domain/link-target-removal.js';
import { acquireLock } from '../src/domain/lock-service.js';
import { createThought as createThoughtDomain } from '../src/domain/thought-service.js';
import {
  buildRestContext,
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
  createThoughtViaWrite,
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

async function createThought(ctx: RestTestContext, key: string, title: string): Promise<string> {
  const res = await api(ctx, key, 'POST', '/thoughts', { title });
  assert.equal(res.statusCode, 201, JSON.stringify(res.raw));
  return res.data.id as string;
}

/** Вложение-файл у объекта-владельца (через домен — фикстура). */
function attach(
  ctx: RestTestContext,
  ownerType: 'thought' | 'link',
  ownerId: string,
  title = 'doc',
): string {
  const file = createAttachmentFile(
    ctx.ndb,
    ownerType,
    ownerId,
    {
      title,
      mime_type: 'text/plain',
      data_base64: Buffer.from(`# ${title}`).toString('base64'),
    },
    ctx.adminId,
  );
  return file.id;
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

describe(
  'захват (LOCKED) — каскад физического удаления мысли и связи (остаток 4ba7e788, п.7)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('F1 REST: DELETE /thoughts/A с захваченной инцидентной связью — LOCKED, мысль и связь целы', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const a = await createThought(ctx, ctx.adminKey, 'A-каскад');
        const b = await createThought(ctx, ctx.adminKey, 'B-каскад');
        const link = createLink(
          ctx.ndb,
          { source_id: a, target_id: b, type_id: null },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'link', link.id);

        // Захват дочерней связи проверяется раньше сверки версии.
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thoughts/${a}`, undefined, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(await api(ctx, bob.key, 'DELETE', `/thoughts/${a}`), ctx.adminId);

        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(a) !== undefined,
          'мысль A не удалена',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(link.id) !== undefined,
          'захваченная связь не удалена',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('F2 REST: POST /trash/purge связи с захваченным вложением — LOCKED, связь и вложение целы', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const a = await createThought(ctx, ctx.adminKey, 'A-корзина');
        const b = await createThought(ctx, ctx.adminKey, 'B-корзина');
        const link = createLink(
          ctx.ndb,
          { source_id: a, target_id: b, type_id: null },
          ctx.adminId,
        );
        const fileId = attach(ctx, 'link', link.id, 'вложение-связи');
        const marked = await api(ctx, ctx.adminKey, 'PATCH', `/links/${link.id}`, {
          marked_for_deletion: true,
        });
        assert.equal(marked.statusCode, 200, JSON.stringify(marked.raw));
        await lock(ctx, ctx.adminKey, 'attachment', fileId);

        expectLocked(
          await api(ctx, bob.key, 'POST', '/trash/purge', { ids: [link.id] }),
          ctx.adminId,
        );

        const linkRow = ctx.ndb
          .prepare('SELECT marked_for_deletion FROM links_v WHERE id = ?')
          .get(link.id) as { marked_for_deletion: number } | undefined;
        assert.ok(linkRow !== undefined, 'связь не удалена');
        assert.equal(linkRow.marked_for_deletion, 1, 'связь осталась в корзине');
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(fileId) !== undefined,
          'захваченное вложение не удалено',
        );
        const owners = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM attachment_owners_v WHERE attachment_id = ?')
          .get(fileId) as { c: number };
        assert.equal(owners.c, 1, 'владение вложением не снято');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST-аналоги: удаление мысли с захваченным комментарием, вложением, концом связи и комментарием-целью — LOCKED', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);

        // (а) Захваченный постоянный комментарий самой мысли.
        const withComment = await createThought(ctx, ctx.adminKey, 'Мысль с комментарием');
        const comment = createComment(
          ctx.ndb,
          'thought',
          withComment,
          { kind: 'permanent', body_md: 'Текст' },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'comment', comment.id);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/thoughts/${withComment}`), ctx.adminId);
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(withComment) !== undefined,
          'мысль с захваченным комментарием не удалена',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM comments_v WHERE id = ?').get(comment.id) !== undefined,
          'захваченный комментарий не удалён',
        );

        // (б) Захваченное вложение мысли.
        const withFile = await createThought(ctx, ctx.adminKey, 'Мысль с вложением');
        const fileId = attach(ctx, 'thought', withFile, 'вложение-мысли');
        await lock(ctx, ctx.adminKey, 'attachment', fileId);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/thoughts/${withFile}`), ctx.adminId);
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(withFile) !== undefined,
          'мысль с захваченным вложением не удалена',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(fileId) !== undefined,
          'захваченное вложение не удалено',
        );

        // (в) Захваченный конец инцидентной связи (мысль-сосед).
        const center = await createThought(ctx, ctx.adminKey, 'Центр');
        const neighbor = await createThought(ctx, ctx.adminKey, 'Захваченный сосед');
        const edge = createLink(
          ctx.ndb,
          { source_id: center, target_id: neighbor, type_id: null },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'thought', neighbor);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/thoughts/${center}`), ctx.adminId);
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(center) !== undefined,
          'мысль-центр не удалена',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(edge.id) !== undefined,
          'связь с захваченной мыслью не удалена',
        );

        // (г) Комментарий чужой мысли с вторичной привязкой к удаляемой
        // (comment_targets): его захват тоже блокирует каскад.
        const owner = await createThought(ctx, ctx.adminKey, 'Владелец хроники');
        const target = await createThought(ctx, ctx.adminKey, 'Цель хроники');
        const shared = createComment(
          ctx.ndb,
          'thought',
          owner,
          { kind: 'chronological', body_md: 'Общая запись' },
          ctx.adminId,
        );
        ctx.ndb
          .prepare('INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, ?, ?, ?)')
          .run(shared.id, 'thought', target, ctx.ndb.layerId);
        await lock(ctx, ctx.adminKey, 'comment', shared.id);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/thoughts/${target}`), ctx.adminId);
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(target) !== undefined,
          'цель хроники не удалена',
        );
        const targetRow = ctx.ndb
          .prepare("SELECT 1 AS x FROM comment_targets_v WHERE comment_id = ? AND owner_type = 'thought' AND owner_id = ?")
          .get(shared.id, target);
        assert.ok(targetRow !== undefined, 'привязка захваченного комментария не тронута');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP: links.delete с захваченным вложением/комментарием связи — LOCKED, свой захват проходит', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const bob = await addMcpMember(ctx);
          try {
            const s = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'S-связь' })).id;
            const t = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T-связь' })).id;

            // (а) Захваченное вложение связи.
            const linkA = createLink(ndb, { source_id: s, target_id: t, type_id: null }, ctx.adminId);
            const fileId = createAttachmentFile(
              ndb,
              'link',
              linkA.id,
              {
                title: 'вложение-связи',
                mime_type: 'text/plain',
                data_base64: Buffer.from('link attachment').toString('base64'),
              },
              ctx.adminId,
            ).id;
            const acqFile = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'attachment',
              entity_id: fileId,
            });
            assert.equal(acqFile.isError, undefined, toolText(acqFile));
            const delA = await callOp(
              bob.client,
              'links.delete',
              { network_id: ctx.networkId, link_id: linkA.id },
              true,
            );
            assert.notEqual(delA.isError, undefined, 'ожидалась ошибка LOCKED');
            const errA = errorOf(toolText(delA));
            assert.equal(errA.code, 'LOCKED');
            assert.equal(
              (errA.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(linkA.id) !== undefined,
              'связь не удалена при захваченном вложении',
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(fileId) !== undefined,
              'захваченное вложение не удалено',
            );

            // (б) Захваченный комментарий связи.
            const linkB = createLink(ndb, { source_id: t, target_id: s, type_id: null }, ctx.adminId);
            const comment = createComment(
              ndb,
              'link',
              linkB.id,
              { kind: 'permanent', body_md: 'Комментарий связи' },
              ctx.adminId,
            );
            const acqComment = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'comment',
              entity_id: comment.id,
            });
            assert.equal(acqComment.isError, undefined, toolText(acqComment));
            const delB = await callOp(
              bob.client,
              'links.delete',
              { network_id: ctx.networkId, link_id: linkB.id },
              true,
            );
            assert.notEqual(delB.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.equal(errorOf(toolText(delB)).code, 'LOCKED');
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(linkB.id) !== undefined,
              'связь не удалена при захваченном комментарии',
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM comments_v WHERE id = ?').get(comment.id) !== undefined,
              'захваченный комментарий не удалён',
            );

            // (в) Свой захват не блокирует: владелец захвата удаляет связь.
            const own = await callOp(
              admin.client,
              'links.delete',
              { network_id: ctx.networkId, link_id: linkA.id },
              true,
            );
            assert.equal(own.isError, undefined, toolText(own));
            assert.equal(
              ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(linkA.id),
              undefined,
              'связь удалена владельцем захвата',
            );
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

    it('MCP: thoughts.delete и trash.purge под чужим захватом дочерних объектов — LOCKED', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const bob = await addMcpMember(ctx);
          try {
            // thoughts.delete: инцидентная связь захвачена.
            const a = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'A-MCP' })).id;
            const b = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'B-MCP' })).id;
            const link = createLink(ndb, { source_id: a, target_id: b, type_id: null }, ctx.adminId);
            const acqLink = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'link',
              entity_id: link.id,
            });
            assert.equal(acqLink.isError, undefined, toolText(acqLink));
            const delThought = await callOp(
              bob.client,
              'thoughts.delete',
              { network_id: ctx.networkId, thought_id: a },
              true,
            );
            assert.notEqual(delThought.isError, undefined, 'ожидалась ошибка LOCKED');
            const errDelete = errorOf(toolText(delThought));
            assert.equal(errDelete.code, 'LOCKED');
            assert.equal(
              (errDelete.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM thoughts_v WHERE id = ?').get(a) !== undefined,
              'мысль не удалена при захваченной связи',
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM links_v WHERE id = ?').get(link.id) !== undefined,
              'захваченная связь не удалена',
            );

            // trash.purge: помеченная мысль с захваченным вложением.
            const trashed = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'Корзина-MCP' })).id;
            const trashedFile = createAttachmentFile(
              ndb,
              'thought',
              trashed,
              {
                title: 'вложение-корзины',
                mime_type: 'text/plain',
                data_base64: Buffer.from('trash attachment').toString('base64'),
              },
              ctx.adminId,
            ).id;
            const trashRes = await callOp(
              admin.client,
              'thoughts.trash',
              { network_id: ctx.networkId, thought_id: trashed, trashed: true },
            );
            assert.equal(trashRes.isError, undefined, toolText(trashRes));
            const acqFile = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'attachment',
              entity_id: trashedFile,
            });
            assert.equal(acqFile.isError, undefined, toolText(acqFile));
            const purge = await callOp(
              bob.client,
              'trash.purge',
              { network_id: ctx.networkId },
              true,
            );
            assert.notEqual(purge.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.equal(errorOf(toolText(purge)).code, 'LOCKED');
            const row = ndb
              .prepare('SELECT marked_for_deletion FROM thoughts_v WHERE id = ?')
              .get(trashed) as { marked_for_deletion: number } | undefined;
            assert.ok(row !== undefined, 'мысль не удалена из корзины');
            assert.equal(row.marked_for_deletion, 1, 'мысль осталась в корзине');
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(trashedFile) !== undefined,
              'захваченное вложение не удалено',
            );

            // trash.purge: помеченная связь с захваченным вложением (F2 MCP).
            const s2 = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'S2-MCP' })).id;
            const t2 = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T2-MCP' })).id;
            const markedLink = createLink(ndb, { source_id: s2, target_id: t2, type_id: null }, ctx.adminId);
            const linkFile = createAttachmentFile(
              ndb,
              'link',
              markedLink.id,
              {
                title: 'вложение-связи-корзина',
                mime_type: 'text/plain',
                data_base64: Buffer.from('trash link attachment').toString('base64'),
              },
              ctx.adminId,
            ).id;
            updateLink(ndb, markedLink.id, { marked_for_deletion: true }, undefined, ctx.adminId);
            const acqLinkFile = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'attachment',
              entity_id: linkFile,
            });
            assert.equal(acqLinkFile.isError, undefined, toolText(acqLinkFile));
            const purge2 = await callOp(
              bob.client,
              'trash.purge',
              { network_id: ctx.networkId },
              true,
            );
            assert.notEqual(purge2.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.equal(errorOf(toolText(purge2)).code, 'LOCKED');
            const linkRow = ndb
              .prepare('SELECT marked_for_deletion FROM links_v WHERE id = ?')
              .get(markedLink.id) as { marked_for_deletion: number } | undefined;
            assert.ok(linkRow !== undefined, 'связь не удалена из корзины');
            assert.equal(linkRow.marked_for_deletion, 1);
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(linkFile) !== undefined,
              'захваченное вложение связи не удалено',
            );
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
  },
);

describe(
  'захват (LOCKED) — слойный путь removeLinkTargets уважает захват дочерних объектов (п.7)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'layer-user';
    const HOLDER = 'layer-holder';
    const LAYER_A = '11111111-1111-4111-8111-111111111111';

    it('свежая связь слоя с захваченным вложением или комментарием — LOCKED, строка слоя цела', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const now = new Date().toISOString();
        ndb
          .prepare(
            `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
             VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
          )
          .run(LAYER_A, BASE_LAYER_ID, now, now);
        const a = createThoughtDomain(ndb, { title: 'A' }, USER).id;
        const b = createThoughtDomain(ndb, { title: 'B' }, USER).id;
        const c = createThoughtDomain(ndb, { title: 'C' }, USER).id;
        ndb.useLayer(LAYER_A);
        const linkWithAttachment = createLink(
          ndb,
          { source_id: a, target_id: b, type_id: null },
          USER,
        );
        const att = createAttachment(
          ndb,
          'link',
          linkWithAttachment.id,
          { kind: 'url', url: 'https://example.com/layer-att' },
          USER,
        );
        const linkWithComment = createLink(ndb, { source_id: a, target_id: c, type_id: null }, USER);
        const note = createComment(
          ndb,
          'link',
          linkWithComment.id,
          { kind: 'permanent', body_md: 'комментарий связи слоя' },
          USER,
        );
        acquireLock(ndb, {
          entityType: 'attachment',
          entityId: att.id,
          userId: HOLDER,
          clientId: 'holder-client',
        });
        acquireLock(ndb, {
          entityType: 'comment',
          entityId: note.id,
          userId: HOLDER,
          clientId: 'holder-client',
        });
        for (const linkId of [linkWithAttachment.id, linkWithComment.id]) {
          assert.throws(
            () => removeLinkTargets(ndb, linkId, USER),
            (err: unknown) => {
              assert.ok(err instanceof EtnError);
              assert.equal(err.code, 'LOCKED');
              const holder = (err.details as { holder?: { user_id?: string } }).holder;
              assert.equal(holder?.user_id, HOLDER);
              return true;
            },
          );
        }
        assert.notEqual(getLink(ndb, linkWithAttachment.id), null, 'связь слоя не удалена');
        assert.notEqual(getLink(ndb, linkWithComment.id), null, 'связь слоя не удалена');
        assert.ok(
          ndb.prepare('SELECT 1 AS x FROM attachments_v WHERE id = ?').get(att.id) !== undefined,
          'вложение слоя не удалено',
        );
        assert.ok(
          ndb.prepare('SELECT 1 AS x FROM comments_v WHERE id = ?').get(note.id) !== undefined,
          'комментарий слоя не удалён',
        );
      } finally {
        ndb.close();
      }
    });
  },
);
