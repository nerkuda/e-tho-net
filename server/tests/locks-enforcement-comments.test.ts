/**
 * Регрессионные тесты остатка 4ba7e788 (п.6): захват сущности `comment`
 * (требование f8d55c19 называет постоянный/хроно-комментарий объектом
 * захвата) обязан проверяться при правке и удалении комментария в REST и MCP
 * до сверки версии (`enforceLock(ndb, 'comment', commentId, actorUserId)`);
 * свой захват не блокирует. Захват мысли-владельца по-прежнему запрещает
 * добавление комментария к ней (существующее поведение `comment-service.ts`).
 *
 * Проверки идут через продуктовые пути (REST и MCP) на изолированных
 * временных БД. Skipped when the `better-sqlite3` native binding is
 * unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openNetworkDb } from '../src/db/network-db.js';
import { createComment } from '../src/domain/comment-service.js';
import { acquireLock } from '../src/domain/lock-service.js';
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
  upsertPermanentViaWrite,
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

/** Второй участник сети (не-администратор, член сети). */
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
  'захват (LOCKED) — комментарий (остаток 4ba7e788, п.6)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST: постоянный комментарий — чужой захват comment: PATCH/DELETE LOCKED до версии, свой проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'Мысль постоянного комментария');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${thought}/comments`, {
          kind: 'permanent',
          body_md: 'Исходный текст',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        await lock(ctx, ctx.adminKey, 'comment', commentId);

        // Захват проверяется раньше версии: устаревшая и актуальная If-Match.
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/comments/${commentId}`, { body_md: 'B' }, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/comments/${commentId}`, { body_md: 'B' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/comments/${commentId}`, undefined, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/comments/${commentId}`),
          ctx.adminId,
        );
        const stored = ctx.ndb
          .prepare('SELECT body_md, version FROM comments_v WHERE id = ?')
          .get(commentId) as { body_md: string; version: number };
        assert.equal(stored.body_md, 'Исходный текст', 'тело комментария не изменено');
        assert.equal(stored.version, version, 'версия комментария не изменилась');

        // Свой захват не блокирует: правка и удаление проходят.
        const ownPatch = await api(ctx, ctx.adminKey, 'PATCH', `/comments/${commentId}`, {
          body_md: 'Правка владельца',
        });
        assert.equal(ownPatch.statusCode, 200, JSON.stringify(ownPatch.raw));
        assert.equal(ownPatch.data.body_md, 'Правка владельца');
        const ownDelete = await api(ctx, ctx.adminKey, 'DELETE', `/comments/${commentId}`);
        assert.equal(ownDelete.statusCode, 204, JSON.stringify(ownDelete.raw));
        assert.equal(
          ctx.ndb.prepare('SELECT 1 AS x FROM comments_v WHERE id = ?').get(commentId),
          undefined,
          'комментарий удалён владельцем захвата',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: хронологический комментарий — чужой захват comment: PATCH/DELETE/targets LOCKED; захват мысли запрещает добавление', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'Мысль хроники');
        const other = await createThought(ctx, ctx.adminKey, 'Вторая мысль');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${thought}/comments`, {
          kind: 'chronological',
          body_md: 'Запись хроники',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        await lock(ctx, ctx.adminKey, 'comment', commentId);

        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/comments/${commentId}`, { body_md: 'B' }, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/comments/${commentId}`, { body_md: 'B' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/comments/${commentId}`),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'POST', `/comments/${commentId}/targets`, {
            owner_type: 'thought',
            owner_id: other,
          }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/comments/${commentId}/targets/thought/${thought}`),
          ctx.adminId,
        );
        const stored = ctx.ndb
          .prepare('SELECT body_md, version FROM comments_v WHERE id = ?')
          .get(commentId) as { body_md: string; version: number };
        assert.equal(stored.body_md, 'Запись хроники', 'тело не изменено');
        assert.equal(stored.version, version, 'версия не изменилась');
        const targets = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM comment_targets_v WHERE comment_id = ?')
          .get(commentId) as { c: number };
        assert.equal(targets.c, 1, 'привязки комментария не изменены');

        // Свой захват не блокирует.
        const own = await api(ctx, ctx.adminKey, 'PATCH', `/comments/${commentId}`, {
          body_md: 'Правка владельца',
        });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));

        // Существующее поведение (норма «связей с захваченной мыслью»):
        // добавление комментария к захваченной мысли — LOCKED.
        await lock(ctx, ctx.adminKey, 'thought', thought);
        expectLocked(
          await api(ctx, bob.key, 'POST', `/thoughts/${thought}/comments`, {
            kind: 'chronological',
            body_md: 'Новая запись',
          }),
          ctx.adminId,
        );
        const count = ctx.ndb
          .prepare("SELECT COUNT(*) AS c FROM comments_v WHERE owner_type = 'thought' AND owner_id = ?")
          .get(thought) as { c: number };
        assert.equal(count.c, 1, 'новый комментарий к захваченной мысли не создан');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP: etn.comments.update/edit и comments.delete под чужим захватом comment — LOCKED, свой проходит', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const tid = (
            await createThoughtViaWrite(handle.client, ctx.networkId, {
              title: 'Мысль MCP-комментария',
            })
          ).id;

          const permanent = await upsertPermanentViaWrite(
            handle.client,
            ctx.networkId,
            tid,
            '## Раздел\nисходный текст',
          );
          acquireLock(ndb, {
            entityType: 'comment',
            entityId: permanent.id,
            userId: 'foreign-holder',
            clientId: 'foreign-client',
          });

          // update: захват раньше версии (устаревшая и актуальная версия).
          const staleUpdate = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: permanent.id,
              changes: { body_md: 'чужое тело' },
              expected_version: permanent.version + 5,
            },
          });
          assert.equal(staleUpdate.isError, true, toolText(staleUpdate));
          const staleError = errorOf(toolText(staleUpdate));
          assert.equal(staleError.code, 'LOCKED');
          assert.equal(
            (staleError.details.holder as { user_id: string }).user_id,
            'foreign-holder',
            'LOCKED обязан указать держателя',
          );
          const freshUpdate = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: permanent.id,
              changes: { body_md: 'чужое тело' },
              expected_version: permanent.version,
            },
          });
          assert.equal(freshUpdate.isError, true, toolText(freshUpdate));
          assert.equal(errorOf(toolText(freshUpdate)).code, 'LOCKED');

          // edit (ops): тоже LOCKED.
          const edit = await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: permanent.id,
              expected_version: permanent.version,
              ops: [{ op: 'append', text: 'под захватом' }],
            },
          });
          assert.equal(edit.isError, true, toolText(edit));
          assert.equal(errorOf(toolText(edit)).code, 'LOCKED');

          // delete через etn.ops: тоже LOCKED.
          const del = await callOp(
            handle.client,
            'comments.delete',
            { network_id: ctx.networkId, comment_id: permanent.id },
            true,
          );
          assert.equal(del.isError, true, toolText(del));
          assert.equal(errorOf(toolText(del)).code, 'LOCKED');

          const stored = ndb
            .prepare('SELECT body_md, version FROM comments_v WHERE id = ?')
            .get(permanent.id) as { body_md: string; version: number } | undefined;
          assert.ok(stored !== undefined, 'комментарий не удалён');
          assert.equal(stored.body_md, '## Раздел\nисходный текст', 'тело не изменено');
          assert.equal(stored.version, permanent.version, 'версия не изменилась');

          // Хронологический комментарий: захват comment блокирует update/delete.
          const chrono = createComment(
            ndb,
            'thought',
            tid,
            { kind: 'chronological', body_md: 'запись хроники' },
            ctx.adminId,
          );
          acquireLock(ndb, {
            entityType: 'comment',
            entityId: chrono.id,
            userId: 'foreign-holder',
            clientId: 'foreign-client',
          });
          const chronoUpdate = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: chrono.id,
              changes: { body_md: 'чужое тело' },
            },
          });
          assert.equal(chronoUpdate.isError, true, toolText(chronoUpdate));
          assert.equal(errorOf(toolText(chronoUpdate)).code, 'LOCKED');
          const chronoDelete = await callOp(
            handle.client,
            'comments.delete',
            { network_id: ctx.networkId, comment_id: chrono.id },
            true,
          );
          assert.equal(chronoDelete.isError, true, toolText(chronoDelete));
          assert.equal(errorOf(toolText(chronoDelete)).code, 'LOCKED');
          assert.ok(
            ndb.prepare('SELECT 1 AS x FROM comments_v WHERE id = ?').get(chrono.id) !== undefined,
            'хроно-комментарий не удалён',
          );

          // Свой захват не блокирует.
          const own = createComment(
            ndb,
            'thought',
            tid,
            { kind: 'chronological', body_md: 'своя запись' },
            ctx.adminId,
          );
          acquireLock(ndb, {
            entityType: 'comment',
            entityId: own.id,
            userId: ctx.adminId,
            clientId: null,
          });
          const ownUpdate = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: own.id,
              changes: { body_md: 'правка владельца' },
            },
          });
          assert.equal(ownUpdate.isError, undefined, toolText(ownUpdate));
          const ownStored = ndb
            .prepare('SELECT body_md FROM comments_v WHERE id = ?')
            .get(own.id) as { body_md: string };
          assert.equal(ownStored.body_md, 'правка владельца');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
