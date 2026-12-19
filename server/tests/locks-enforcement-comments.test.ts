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
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createInMemoryNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import { createComment } from '../src/domain/comment-service.js';
import { createLayer } from '../src/domain/layer-service.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { acquireLock, releaseLock } from '../src/domain/lock-service.js';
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
  toolJson,
  toolText,
  upsertPermanentViaWrite,
  type McpClientHandle,
  type McpTestContext,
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

/** Второй участник сети для MCP-клиента (не-администратор, член сети). */
async function addMcpMember(
  ctx: McpTestContext,
): Promise<{ userId: string; handle: McpClientHandle }> {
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
  return { userId, handle };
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

/** Домен: свежая in-memory БД с одним рабочим слоем. */
function inMemoryLayerDb(): { ndb: ReturnType<typeof createInMemoryNetworkDb>; layerId: string } {
  const ndb = createInMemoryNetworkDb();
  const layerId = '22222222-2222-4222-8222-222222222222';
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой переноса', 0, 1, 'u', ?, ?)`,
    )
    .run(layerId, BASE_LAYER_ID, now, now);
  return { ndb, layerId };
}

function expectLockedError(err: unknown, holderId: string): boolean {
  assert.ok(err instanceof EtnError, `ожидался EtnError, получено ${String(err)}`);
  assert.equal(err.code, 'LOCKED');
  const holder = (err.details as { holder?: { user_id?: string } } | undefined)?.holder;
  assert.equal(holder?.user_id, holderId, 'LOCKED обязан указать держателя');
  return true;
}

describe(
  'захват (LOCKED) — привязки комментария и перенос зависимостей связи в слое (блокеры А, В, Б)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'lock-user-4ba7';
    const HOLDER = 'lock-holder-4ba7';

    it('А REST: addCommentTarget к захваченной мысли — LOCKED, привязка не добавлена, активность мысли не тронута', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const owner = await createThought(ctx, ctx.adminKey, 'Мысль-владелец комментария');
        const locked = await createThought(ctx, ctx.adminKey, 'Захваченная цель привязки');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${owner}/comments`, {
          kind: 'chronological',
          body_md: 'запись для привязки',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        const lockId = await lock(ctx, ctx.adminKey, 'thought', locked);
        const before = ctx.ndb
          .prepare('SELECT updated_at, updated_by FROM thoughts_v WHERE id = ?')
          .get(locked) as { updated_at: string; updated_by: string };

        expectLocked(
          await api(ctx, bob.key, 'POST', `/comments/${commentId}/targets`, {
            owner_type: 'thought',
            owner_id: locked,
          }),
          ctx.adminId,
        );

        const after = ctx.ndb
          .prepare('SELECT updated_at, updated_by FROM thoughts_v WHERE id = ?')
          .get(locked) as { updated_at: string; updated_by: string };
        assert.equal(after.updated_at, before.updated_at, 'активность цели не изменена');
        assert.equal(after.updated_by, before.updated_by, 'редактор цели не изменён');
        const targets = ctx.ndb
          .prepare('SELECT owner_id FROM comment_targets_v WHERE comment_id = ?')
          .all(commentId) as { owner_id: string }[];
        assert.deepEqual(
          targets.map((row) => row.owner_id),
          [owner],
          'новая привязка не добавлена',
        );
        const stored = ctx.ndb
          .prepare('SELECT version FROM comments_v WHERE id = ?')
          .get(commentId) as { version: number };
        assert.equal(stored.version, version, 'версия комментария не изменилась');

        // Без чужого захвата привязка проходит штатно.
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${lockId}`)).statusCode, 204);
        const ok = await api(ctx, bob.key, 'POST', `/comments/${commentId}/targets`, {
          owner_type: 'thought',
          owner_id: locked,
        });
        assert.equal(ok.statusCode, 200, JSON.stringify(ok.raw));
        const attached = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM comment_targets_v WHERE comment_id = ? AND owner_id = ?')
          .get(commentId, locked) as { c: number };
        assert.equal(attached.c, 1, 'привязка добавлена после снятия захвата');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('В REST: removeCommentTarget последней цели при захваченной HOME — LOCKED, HOME и привязки не изменены', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'Мысль-владелец хроники');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${thought}/comments`, {
          kind: 'chronological',
          body_md: 'единственная цель',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        const lockId = await lock(ctx, ctx.adminKey, 'thought', ctx.homeId);
        const before = ctx.ndb
          .prepare('SELECT updated_at, updated_by FROM thoughts_v WHERE id = ?')
          .get(ctx.homeId) as { updated_at: string; updated_by: string };

        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/comments/${commentId}/targets/thought/${thought}`),
          ctx.adminId,
        );

        const after = ctx.ndb
          .prepare('SELECT updated_at, updated_by FROM thoughts_v WHERE id = ?')
          .get(ctx.homeId) as { updated_at: string; updated_by: string };
        assert.equal(after.updated_at, before.updated_at, 'активность HOME не изменена');
        assert.equal(after.updated_by, before.updated_by, 'редактор HOME не изменён');
        const targets = ctx.ndb
          .prepare('SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?')
          .all(commentId) as { owner_type: string; owner_id: string }[];
        assert.deepEqual(
          targets,
          [{ owner_type: 'thought', owner_id: thought }],
          'привязки комментария не изменены',
        );
        const stored = ctx.ndb
          .prepare('SELECT owner_type, owner_id, version FROM comments_v WHERE id = ?')
          .get(commentId) as { owner_type: string; owner_id: string; version: number };
        assert.equal(stored.owner_type, 'thought');
        assert.equal(stored.owner_id, thought, 'первичный владелец не изменён');
        assert.equal(stored.version, version, 'версия комментария не изменилась');

        // Без чужого захвата отвязка последней цели штатно переезжает на HOME.
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${lockId}`)).statusCode, 204);
        const moved = await api(
          ctx,
          bob.key,
          'DELETE',
          `/comments/${commentId}/targets/thought/${thought}`,
        );
        assert.equal(moved.statusCode, 200, JSON.stringify(moved.raw));
        const homeTarget = ctx.ndb
          .prepare(
            "SELECT 1 AS x FROM comment_targets_v WHERE comment_id = ? AND owner_type = 'thought' AND owner_id = ?",
          )
          .get(commentId, ctx.homeId);
        assert.ok(homeTarget !== undefined, 'комментарий переехал на HOME');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('Б: смена концов связи в слое с захваченным комментарием связи — LOCKED, комментарий и связь не тронуты', () => {
      const { ndb, layerId } = inMemoryLayerDb();
      try {
        const a = createThoughtDomain(ndb, { title: 'B-A' }, USER).id;
        const b = createThoughtDomain(ndb, { title: 'B-B' }, USER).id;
        const c = createThoughtDomain(ndb, { title: 'B-C' }, USER).id;
        const link = createLink(ndb, { source_id: a, target_id: b, type_id: null }, USER);
        const comment = createComment(
          ndb,
          'link',
          link.id,
          { kind: 'permanent', body_md: 'комментарий ребра' },
          USER,
        );
        const lockRow = acquireLock(ndb, {
          entityType: 'comment',
          entityId: comment.id,
          userId: HOLDER,
          clientId: 'holder-client',
        });
        ndb.useLayer(layerId);

        assert.throws(
          () => updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER),
          (err: unknown) => expectLockedError(err, HOLDER),
        );

        const row = ndb
          .prepare('SELECT owner_id, version FROM comments_v WHERE id = ?')
          .get(comment.id) as { owner_id: string; version: number } | undefined;
        assert.ok(row !== undefined, 'комментарий не исчез');
        assert.equal(row.owner_id, link.id, 'владелец комментария не изменён');
        assert.equal(row.version, 1, 'версия комментария не изменилась');
        const visible = ndb
          .prepare('SELECT id, version FROM links_v WHERE id = ?')
          .get(link.id) as { id: string; version: number } | undefined;
        assert.ok(visible !== undefined, 'исходная связь не надгроблена');
        assert.equal(visible.version, 1, 'версия связи не изменилась');
        const linksCount = ndb.prepare('SELECT COUNT(*) AS c FROM links_v').get() as { c: number };
        assert.equal(linksCount.c, 1, 'новая связь не вставлена (транзакция откатилась)');

        // Свой захват не блокирует: после снятия чужого перенос проходит.
        releaseLock(ndb, lockRow.id, HOLDER);
        const updated = updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER);
        assert.notEqual(updated.id, link.id, 'в слое смена концов даёт новый id связи');
        const moved = ndb
          .prepare('SELECT owner_id, version FROM comments_v WHERE id = ?')
          .get(comment.id) as { owner_id: string; version: number };
        assert.equal(moved.owner_id, updated.id, 'комментарий переехал за новым id связи');
        assert.equal(moved.version, 2, 'версия комментария выросла при переносе');
      } finally {
        ndb.close();
      }
    });

    it('Б-аналог: смена концов связи в слое с захваченным вложением связи — LOCKED, вложение не перенесено', () => {
      const { ndb, layerId } = inMemoryLayerDb();
      try {
        const a = createThoughtDomain(ndb, { title: 'ATT-A' }, USER).id;
        const b = createThoughtDomain(ndb, { title: 'ATT-B' }, USER).id;
        const c = createThoughtDomain(ndb, { title: 'ATT-C' }, USER).id;
        const link = createLink(ndb, { source_id: a, target_id: b, type_id: null }, USER);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/locked-link-attachment' },
          USER,
        );
        const lockRow = acquireLock(ndb, {
          entityType: 'attachment',
          entityId: attachment.id,
          userId: HOLDER,
          clientId: 'holder-client',
        });
        ndb.useLayer(layerId);

        assert.throws(
          () => updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER),
          (err: unknown) => expectLockedError(err, HOLDER),
        );

        const ownership = ndb
          .prepare('SELECT owner_id FROM attachment_owners_v WHERE attachment_id = ?')
          .get(attachment.id) as { owner_id: string } | undefined;
        assert.ok(ownership !== undefined, 'владение вложением не исчезло');
        assert.equal(ownership.owner_id, link.id, 'владение вложением не перенесено');
        const mirror = ndb
          .prepare('SELECT owner_id FROM attachments_v WHERE id = ?')
          .get(attachment.id) as { owner_id: string } | undefined;
        assert.ok(mirror !== undefined, 'вложение не исчезло');
        assert.equal(mirror.owner_id, link.id, 'зеркало владельца вложения не изменено');
        const linksCount = ndb.prepare('SELECT COUNT(*) AS c FROM links_v').get() as { c: number };
        assert.equal(linksCount.c, 1, 'новая связь не вставлена (транзакция откатилась)');

        // Свой захват не блокирует.
        releaseLock(ndb, lockRow.id, HOLDER);
        const updated = updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER);
        const moved = ndb
          .prepare('SELECT owner_id FROM attachment_owners_v WHERE attachment_id = ?')
          .get(attachment.id) as { owner_id: string };
        assert.equal(moved.owner_id, updated.id, 'вложение переехало за новым id связи');
      } finally {
        ndb.close();
      }
    });

    it('Б-аналог: смена концов связи в слое с захваченной вторичной привязкой комментария (comment_targets) — LOCKED', () => {
      const { ndb, layerId } = inMemoryLayerDb();
      try {
        const a = createThoughtDomain(ndb, { title: 'CT-A' }, USER).id;
        const b = createThoughtDomain(ndb, { title: 'CT-B' }, USER).id;
        const c = createThoughtDomain(ndb, { title: 'CT-C' }, USER).id;
        const t1 = createThoughtDomain(ndb, { title: 'CT-мысль' }, USER).id;
        const link = createLink(ndb, { source_id: a, target_id: b, type_id: null }, USER);
        const note = createComment(
          ndb,
          'thought',
          t1,
          { kind: 'chronological', body_md: 'запись с целью-связью' },
          USER,
        );
        // Легаси-строка m2m: новым записям хроника на связи запрещена (ADR),
        // но перенос существующих привязок обязан уважать захват комментария.
        ndb
          .prepare(
            "INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, 'link', ?, ?)",
          )
          .run(note.id, link.id, BASE_LAYER_ID);
        const lockRow = acquireLock(ndb, {
          entityType: 'comment',
          entityId: note.id,
          userId: HOLDER,
          clientId: 'holder-client',
        });
        ndb.useLayer(layerId);

        assert.throws(
          () => updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER),
          (err: unknown) => expectLockedError(err, HOLDER),
        );

        const target = ndb
          .prepare(
            "SELECT owner_id FROM comment_targets_v WHERE comment_id = ? AND owner_type = 'link'",
          )
          .get(note.id) as { owner_id: string } | undefined;
        assert.ok(target !== undefined, 'вторичная привязка не исчезла');
        assert.equal(target.owner_id, link.id, 'вторичная привязка не перенесена');
        const linksCount = ndb.prepare('SELECT COUNT(*) AS c FROM links_v').get() as { c: number };
        assert.equal(linksCount.c, 1, 'новая связь не вставлена (транзакция откатилась)');

        // Свой захват не блокирует.
        releaseLock(ndb, lockRow.id, HOLDER);
        const updated = updateLink(ndb, link.id, { source_id: a, target_id: c }, undefined, USER);
        const moved = ndb
          .prepare(
            "SELECT owner_id FROM comment_targets_v WHERE comment_id = ? AND owner_type = 'link'",
          )
          .get(note.id) as { owner_id: string };
        assert.equal(moved.owner_id, updated.id, 'вторичная привязка переехала за новым id связи');
      } finally {
        ndb.close();
      }
    });

    it('А порядок: захват новой цели раньше версии; без захвата устаревшая версия — VERSION_CONFLICT', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const owner = await createThought(ctx, ctx.adminKey, 'A-порядок: владелец');
        const target = await createThought(ctx, ctx.adminKey, 'A-порядок: цель');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${owner}/comments`, {
          kind: 'chronological',
          body_md: 'запись порядка А',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        const lockId = await lock(ctx, ctx.adminKey, 'thought', target);
        // Порядок «захват → версия»: устаревшая и актуальная If-Match при
        // чужом захвате цели дают LOCKED с держателем.
        expectLocked(
          await api(
            ctx,
            bob.key,
            'POST',
            `/comments/${commentId}/targets`,
            { owner_type: 'thought', owner_id: target },
            { 'If-Match': '99' },
          ),
          ctx.adminId,
        );
        expectLocked(
          await api(
            ctx,
            bob.key,
            'POST',
            `/comments/${commentId}/targets`,
            { owner_type: 'thought', owner_id: target },
            { 'If-Match': String(version) },
          ),
          ctx.adminId,
        );
        // Регресс в обратную сторону: без захвата устаревшая версия — VERSION_CONFLICT.
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${lockId}`)).statusCode, 204);
        const stale = await api(
          ctx,
          bob.key,
          'POST',
          `/comments/${commentId}/targets`,
          { owner_type: 'thought', owner_id: target },
          { 'If-Match': '99' },
        );
        assert.equal(stale.statusCode, 409, JSON.stringify(stale.raw));
        assert.equal(stale.errorCode, 'VERSION_CONFLICT');
        const targets = ctx.ndb
          .prepare('SELECT owner_id FROM comment_targets_v WHERE comment_id = ?')
          .all(commentId) as { owner_id: string }[];
        assert.deepEqual(targets.map((row) => row.owner_id), [owner], 'привязка не добавлена');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('А форма: цель-связь при чужом захвате — 422 link_chronology_not_supported до захвата (ADR 45f3d9a4)', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const owner = await createThought(ctx, ctx.adminKey, 'A-форма: владелец');
        const a = await createThought(ctx, ctx.adminKey, 'A-форма: a');
        const b = await createThought(ctx, ctx.adminKey, 'A-форма: b');
        const link = createLink(ctx.ndb, { source_id: a, target_id: b, type_id: null }, ctx.adminId);
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${owner}/comments`, {
          kind: 'chronological',
          body_md: 'запись для цели-связи',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        await lock(ctx, ctx.adminKey, 'link', link.id);
        // Порядок «валидация формы → захват»: хроника на связи отвергается
        // ADR независимо от захвата связи.
        const res = await api(ctx, bob.key, 'POST', `/comments/${commentId}/targets`, {
          owner_type: 'link',
          owner_id: link.id,
        });
        assert.equal(res.statusCode, 422, JSON.stringify(res.raw));
        assert.equal(res.errorCode, 'VALIDATION_ERROR');
        const details = (res.raw.error as { details?: { reason?: string } } | undefined)?.details;
        assert.equal(details?.reason, 'link_chronology_not_supported');
        const count = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM comment_targets_v WHERE comment_id = ?')
          .get(commentId) as { c: number };
        assert.equal(count.c, 1, 'привязка к связи не добавлена');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('В порядок: захват HOME раньше версии; без захвата устаревшая версия — VERSION_CONFLICT', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'В-порядок: последняя цель');
        const created = await api(ctx, ctx.adminKey, 'POST', `/thoughts/${thought}/comments`, {
          kind: 'chronological',
          body_md: 'единственная цель порядка В',
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created.raw));
        const commentId = created.data.id as string;
        const version = created.data.version as number;

        const lockId = await lock(ctx, ctx.adminKey, 'thought', ctx.homeId);
        expectLocked(
          await api(
            ctx,
            bob.key,
            'DELETE',
            `/comments/${commentId}/targets/thought/${thought}`,
            undefined,
            { 'If-Match': '99' },
          ),
          ctx.adminId,
        );
        expectLocked(
          await api(
            ctx,
            bob.key,
            'DELETE',
            `/comments/${commentId}/targets/thought/${thought}`,
            undefined,
            { 'If-Match': String(version) },
          ),
          ctx.adminId,
        );
        // Регресс в обратную сторону: без захвата устаревшая версия — VERSION_CONFLICT.
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${lockId}`)).statusCode, 204);
        const stale = await api(
          ctx,
          bob.key,
          'DELETE',
          `/comments/${commentId}/targets/thought/${thought}`,
          undefined,
          { 'If-Match': '99' },
        );
        assert.equal(stale.statusCode, 409, JSON.stringify(stale.raw));
        assert.equal(stale.errorCode, 'VERSION_CONFLICT');
        const target = ctx.ndb
          .prepare('SELECT 1 AS x FROM comment_targets_v WHERE comment_id = ? AND owner_id = ?')
          .get(commentId, thought);
        assert.ok(target !== undefined, 'строка цели осталась');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('Б REST порядок: смена концов связи в слое — захват зависимостей раньше версии; без захвата — VERSION_CONFLICT', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const a = await createThought(ctx, ctx.adminKey, 'B-порядок a');
        const b = await createThought(ctx, ctx.adminKey, 'B-порядок b');
        const c = await createThought(ctx, ctx.adminKey, 'B-порядок c');
        const link = createLink(ctx.ndb, { source_id: a, target_id: b, type_id: null }, ctx.adminId);
        const comment = createComment(
          ctx.ndb,
          'link',
          link.id,
          { kind: 'permanent', body_md: 'B-порядок: комментарий ребра' },
          ctx.adminId,
        );
        const layer = await api(ctx, ctx.adminKey, 'POST', '/layers', { title: 'B-порядок слой' });
        assert.equal(layer.statusCode, 201, JSON.stringify(layer.raw));
        const layerId = layer.data.id as string;
        const selected = await api(ctx, bob.key, 'POST', `/layers/${layerId}/select`, {});
        assert.equal(selected.statusCode, 200, JSON.stringify(selected.raw));

        const lockId = await lock(ctx, ctx.adminKey, 'comment', comment.id);
        expectLocked(
          await api(
            ctx,
            bob.key,
            'PATCH',
            `/links/${link.id}`,
            { source_id: a, target_id: c },
            { 'If-Match': '99' },
          ),
          ctx.adminId,
        );
        expectLocked(
          await api(
            ctx,
            bob.key,
            'PATCH',
            `/links/${link.id}`,
            { source_id: a, target_id: c },
            { 'If-Match': String(link.version) },
          ),
          ctx.adminId,
        );
        const layerLinks = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM links WHERE layer_id = ?')
          .get(layerId) as { c: number };
        assert.equal(layerLinks.c, 0, 'новая связь не вставлена');
        const layerComments = ctx.ndb
          .prepare('SELECT COUNT(*) AS c FROM comments WHERE layer_id = ?')
          .get(layerId) as { c: number };
        assert.equal(layerComments.c, 0, 'слоёных строк комментария нет');

        // Регресс в обратную сторону: без захвата устаревшая версия — VERSION_CONFLICT.
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${lockId}`)).statusCode, 204);
        const stale = await api(
          ctx,
          bob.key,
          'PATCH',
          `/links/${link.id}`,
          { source_id: a, target_id: c },
          { 'If-Match': '99' },
        );
        assert.equal(stale.statusCode, 409, JSON.stringify(stale.raw));
        assert.equal(stale.errorCode, 'VERSION_CONFLICT');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('Б MCP порядок: links.invert в слое — захват зависимостей раньше expected_version; без захвата — VERSION_CONFLICT', async () => {
      const ctx = await buildMcpContext();
      try {
        const member = await addMcpMember(ctx);
        try {
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const a = createThoughtDomain(base, { title: 'M-порядок a' }, USER).id;
          const b = createThoughtDomain(base, { title: 'M-порядок b' }, USER).id;
          const link = createLink(base, { source_id: a, target_id: b, type_id: null }, USER);
          const comment = createComment(
            base,
            'link',
            link.id,
            { kind: 'permanent', body_md: 'M-порядок комментарий' },
            USER,
          );
          const layer = createLayer(base, {
            parentId: BASE_LAYER_ID,
            title: 'M-порядок слой',
            createdBy: ctx.adminId,
          });
          const sel = await member.handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layer.id },
          });
          assert.equal(sel.isError, undefined, toolText(sel));
          const lockRow = acquireLock(base, {
            entityType: 'comment',
            entityId: comment.id,
            userId: ctx.adminId,
            clientId: 'admin-client',
          });

          const locked = await callOp(member.handle.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: link.id,
            expected_version: 99,
          });
          assert.equal(locked.isError, true, toolText(locked));
          const lockedErr = errorOf(toolText(locked));
          assert.equal(lockedErr.code, 'LOCKED');
          assert.equal(
            (lockedErr.details.holder as { user_id?: string } | undefined)?.user_id,
            ctx.adminId,
            'LOCKED обязан указать держателя',
          );
          assert.equal(lockedErr.details.entity_type, 'comment');
          assert.equal(lockedErr.details.entity_id, comment.id);

          const lockedFresh = await callOp(member.handle.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: link.id,
            expected_version: link.version,
          });
          assert.equal(lockedFresh.isError, true, toolText(lockedFresh));
          assert.equal(errorOf(toolText(lockedFresh)).code, 'LOCKED');

          // Регресс в обратную сторону: без захвата устаревшая версия — VERSION_CONFLICT.
          releaseLock(base, lockRow.id, ctx.adminId);
          const stale = await callOp(member.handle.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: link.id,
            expected_version: 99,
          });
          assert.equal(stale.isError, true, toolText(stale));
          assert.equal(errorOf(toolText(stale)).code, 'VERSION_CONFLICT');

          // Актуальная версия без захвата: инверсия проходит, комментарий переехал.
          const ok = await callOp(member.handle.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: link.id,
            expected_version: link.version,
          });
          assert.equal(ok.isError, undefined, toolText(ok));
          const out = toolJson<{ items: Array<{ link_id: string; new_link_id: string }> }>(ok);
          const item = out.items[0]!;
          assert.notEqual(item.new_link_id, link.id, 'в слое инверсия даёт новый id');
          const moved = base
            .prepare('SELECT owner_id, version FROM comments WHERE id = ? AND layer_id = ?')
            .get(comment.id, layer.id) as { owner_id: string; version: number } | undefined;
          assert.ok(moved !== undefined, 'слоёная строка комментария есть');
          assert.equal(moved.owner_id, item.new_link_id, 'комментарий переехал за новым id');
          assert.equal(moved.version, 2, 'версия комментария выросла');
        } finally {
          await member.handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
