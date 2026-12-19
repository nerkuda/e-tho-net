/**
 * Регрессионные тесты остатка 4ba7e788 (п.2): смена HOME сети — изменение
 * мысли, поэтому `PATCH /networks/:id` и MCP `networks.write` обязаны
 * проверять захват ОБЕИХ мыслей (прежней и новой HOME) до записи; чужой
 * захват — `LOCKED` с держателем и ничего не изменено; свой захват проходит
 * (требование f8d55c19, задача 1013b281).
 *
 * Проверки идут через продуктовые пути (REST и MCP) на изолированных
 * временных БД. Skipped when the `better-sqlite3` native binding is
 * unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { openNetworkDb } from '../src/db/network-db.js';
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
): Promise<ApiResult> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1/networks/${ctx.networkId}${url}`,
    headers: { authorization: `Bearer ${key}` },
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

/** Текущая HOME мысли сети (по представлению основы). */
function homeIdOf(ctx: RestTestContext): string | null {
  const row = ctx.ndb.prepare('SELECT id FROM thoughts_v WHERE is_root = 1 LIMIT 1').get() as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

function flagsOf(
  ctx: RestTestContext,
  thoughtId: string,
): { is_root: number; is_protected: number } {
  return ctx.ndb
    .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ?')
    .get(thoughtId, BASE_LAYER_ID) as { is_root: number; is_protected: number };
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

describe(
  'захват (LOCKED) — смена HOME сети (остаток 4ba7e788, п.2)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST: чужой захват новой и прежней HOME — LOCKED, ничего не изменено; свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const holder = addMember(ctx);
        const one = await createThought(ctx, ctx.adminKey, 'Новая HOME');
        const initialHome = ctx.homeId;

        // Чужой захват новой HOME.
        const lockNew = await lock(ctx, holder.key, 'thought', one);
        expectLocked(
          await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: one }),
          holder.userId,
        );
        assert.equal(homeIdOf(ctx), initialHome, 'HOME не изменилась при захвате новой');
        assert.deepEqual(flagsOf(ctx, one), { is_root: 0, is_protected: 0 });
        assert.deepEqual(flagsOf(ctx, initialHome), { is_root: 1, is_protected: 1 });
        assert.equal((await api(ctx, holder.key, 'DELETE', `/locks/${lockNew}`)).statusCode, 204);

        // Чужой захват прежней HOME.
        const lockPrev = await lock(ctx, holder.key, 'thought', initialHome);
        expectLocked(
          await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: one }),
          holder.userId,
        );
        assert.equal(homeIdOf(ctx), initialHome, 'HOME не изменилась при захвате прежней');
        assert.deepEqual(flagsOf(ctx, one), { is_root: 0, is_protected: 0 });
        assert.deepEqual(flagsOf(ctx, initialHome), { is_root: 1, is_protected: 1 });
        assert.equal((await api(ctx, holder.key, 'DELETE', `/locks/${lockPrev}`)).statusCode, 204);

        // Свой захват новой HOME не блокирует.
        await lock(ctx, ctx.adminKey, 'thought', one);
        const own = await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: one });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));
        assert.equal(homeIdOf(ctx), one, 'HOME назначена');
        assert.deepEqual(flagsOf(ctx, one), { is_root: 1, is_protected: 1 });
        assert.deepEqual(flagsOf(ctx, initialHome), { is_root: 0, is_protected: 0 });

        // Свой захват прежней HOME тоже не блокирует (обратная смена).
        await lock(ctx, ctx.adminKey, 'thought', initialHome);
        const back = await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: initialHome });
        assert.equal(back.statusCode, 200, JSON.stringify(back.raw));
        assert.equal(homeIdOf(ctx), initialHome);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: аномалия «два корня» — захват лишнего корня тоже LOCKED, признаки не тронуты', async () => {
      const ctx = await buildRestContext();
      try {
        const holder = addMember(ctx);
        const one = await createThought(ctx, ctx.adminKey, 'Цель HOME');
        const extra = await createThought(ctx, ctx.adminKey, 'Лишний корень');
        // Детерминированность аномалии: `getHomeThoughtId` выбирает корень
        // `ORDER BY id ASC LIMIT 1`, поэтому лишний корень получает заведомо
        // старший id — тогда при аномалии `previous` всегда HOME, и проверка
        // захвата лишнего корня не может опираться на `previous` (мутация
        // снятия сбора лишних корней краснеет стабильно).
        const extraRootId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        ctx.ndb
          .prepare('UPDATE thoughts SET id = ? WHERE id = ?')
          .run(extraRootId, extra);
        // Аномалия: два is_root=1 в основе (прямая запись — вне API).
        ctx.ndb
          .prepare('UPDATE thoughts SET is_root = 1, is_protected = 1 WHERE id = ?')
          .run(extraRootId);
        const lockExtra = await lock(ctx, holder.key, 'thought', extraRootId);

        expectLocked(
          await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: one }),
          holder.userId,
        );
        assert.deepEqual(flagsOf(ctx, extraRootId), { is_root: 1, is_protected: 1 }, 'лишний корень не снят');
        assert.deepEqual(flagsOf(ctx, one), { is_root: 0, is_protected: 0 }, 'цель не стала HOME');
        assert.equal((await api(ctx, holder.key, 'DELETE', `/locks/${lockExtra}`)).statusCode, 204);

        // Без чужого захвата аномалия устраняется штатно.
        const fixed = await api(ctx, ctx.adminKey, 'PATCH', '', { home_thought_id: one });
        assert.equal(fixed.statusCode, 200, JSON.stringify(fixed.raw));
        assert.equal(homeIdOf(ctx), one);
        assert.deepEqual(flagsOf(ctx, extraRootId), { is_root: 0, is_protected: 0 });
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP: networks.write — чужой захват новой и прежней HOME LOCKED, свой проходит', async () => {
      const ctx = await buildMcpContext();
      try {
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const one = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'Новая HOME MCP' })).id;
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          const initialHome = ctx.homeId;
          const bob = await addMcpMember(ctx);
          try {
            const acqNew = await callOp(bob.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'thought',
              entity_id: one,
            });
            assert.equal(acqNew.isError, undefined, toolText(acqNew));
            const lockNew = toolJson<{ id: string }>(acqNew).id;

            const resNew = await callOp(admin.client, 'networks.write', {
              network_id: ctx.networkId,
              home_thought_id: one,
            });
            assert.notEqual(resNew.isError, undefined, 'ожидалась ошибка LOCKED');
            const errNew = errorOf(toolText(resNew));
            assert.equal(errNew.code, 'LOCKED');
            assert.equal(
              (errNew.details.holder as { user_id?: string } | undefined)?.user_id,
              bob.userId,
              'LOCKED обязан указать держателя',
            );
            assert.equal(
              (ndb.prepare('SELECT id FROM thoughts_v WHERE is_root = 1 LIMIT 1').get() as { id: string }).id,
              initialHome,
              'HOME не изменилась при захвате новой',
            );

            const relNew = await callOp(bob.client, 'locks.release', {
              network_id: ctx.networkId,
              lock_id: lockNew,
            });
            assert.equal(relNew.isError, undefined, toolText(relNew));

            const acqPrev = await callOp(bob.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'thought',
              entity_id: initialHome,
            });
            assert.equal(acqPrev.isError, undefined, toolText(acqPrev));
            const lockPrev = toolJson<{ id: string }>(acqPrev).id;

            const resPrev = await callOp(admin.client, 'networks.write', {
              network_id: ctx.networkId,
              home_thought_id: one,
            });
            assert.notEqual(resPrev.isError, undefined, 'ожидалась ошибка LOCKED');
            const errPrev = errorOf(toolText(resPrev));
            assert.equal(errPrev.code, 'LOCKED');
            assert.equal(
              (errPrev.details.holder as { user_id?: string } | undefined)?.user_id,
              bob.userId,
            );
            assert.equal(
              (ndb.prepare('SELECT id FROM thoughts_v WHERE is_root = 1 LIMIT 1').get() as { id: string }).id,
              initialHome,
              'HOME не изменилась при захвате прежней',
            );
            const relPrev = await callOp(bob.client, 'locks.release', {
              network_id: ctx.networkId,
              lock_id: lockPrev,
            });
            assert.equal(relPrev.isError, undefined, toolText(relPrev));

            // Свой захват проходит.
            const acqOwn = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'thought',
              entity_id: one,
            });
            assert.equal(acqOwn.isError, undefined, toolText(acqOwn));
            const resOwn = await callOp(admin.client, 'networks.write', {
              network_id: ctx.networkId,
              home_thought_id: one,
            });
            assert.equal(resOwn.isError, undefined, toolText(resOwn));
            assert.equal(
              (ndb.prepare('SELECT id FROM thoughts_v WHERE is_root = 1 LIMIT 1').get() as { id: string }).id,
              one,
              'HOME назначена под своим захватом',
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
