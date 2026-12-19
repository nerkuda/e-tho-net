/**
 * Регрессионные тесты ошибки 7f333e76 (круг 1): force-каскады удаления типов
 * и чистка корзины уважают захват (`object_locks`, требование f8d55c19) —
 * затрагиваемые строки собираются до изменения, чужой захват даёт `LOCKED` с
 * держателем и ничего не меняет; проход корзины транзакционен.
 *
 * Проверки идут через продуктовые пути (REST) на изолированных временных БД.
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createLink } from '../src/domain/link-service.js';
import {
  buildRestContext,
  closeRestContext,
  createPlainUser,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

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
  assert.equal(res.statusCode, 200);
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

async function createProperty(
  ctx: RestTestContext,
  key: string,
  payload: Record<string, unknown>,
): Promise<{ id: string; name: string }> {
  const res = await api(ctx, key, 'POST', '/properties', payload);
  assert.equal(res.statusCode, 201, JSON.stringify(res.raw));
  return { id: res.data.id as string, name: res.data.name as string };
}

describe(
  'захват (LOCKED) — каскады типов и чистка корзины (ошибка 7f333e76)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('каскад force=1 типа мысли: захваченная мысль — LOCKED, type_id и тип не тронуты', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const typeRes = await api(ctx, ctx.adminKey, 'POST', '/thought-types', {
          name: 'Тип-каскад',
        });
        assert.equal(typeRes.statusCode, 201, JSON.stringify(typeRes.raw));
        const typeId = typeRes.data.id as string;
        const thoughtRes = await api(ctx, ctx.adminKey, 'POST', '/thoughts', {
          title: 'Мысль типа',
          type_id: typeId,
        });
        assert.equal(thoughtRes.statusCode, 201, JSON.stringify(thoughtRes.raw));
        const thoughtId = thoughtRes.data.id as string;
        await lock(ctx, ctx.adminKey, 'thought', thoughtId);

        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${typeId}?force=1`, undefined, {
            'If-Match': '99',
          }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${typeId}?force=1`),
          ctx.adminId,
        );
        const row = ctx.ndb
          .prepare('SELECT type_id FROM thoughts_v WHERE id = ?')
          .get(thoughtId) as { type_id: string | null };
        assert.equal(row.type_id, typeId, 'type_id захваченной мысли не обнулён');
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM thought_types_v WHERE id = ?').get(typeId) !==
            undefined,
          'тип не удалён',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('каскад force удаления типа связи: захваченное ребро и конец — LOCKED, type_id не обнулён', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const prop = await createProperty(ctx, ctx.adminKey, {
          name: 'связь-каскад',
          value_type: 'link',
          name_forward: 'ведёт',
          name_reverse: 'ведут',
        });
        const propRow = ctx.ndb
          .prepare('SELECT config FROM properties_v WHERE id = ?')
          .get(prop.id) as { config: string };
        const linkTypeId = (JSON.parse(propRow.config) as { link_type_id: string }).link_type_id;
        const src = await createThought(ctx, ctx.adminKey, 'Источник связи');
        const dst = await createThought(ctx, ctx.adminKey, 'Цель связи');
        const link = createLink(
          ctx.ndb,
          { source_id: src, target_id: dst, type_id: linkTypeId },
          ctx.adminId,
        );

        const linkLock = await lock(ctx, ctx.adminKey, 'link', link.id);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/properties/${prop.id}`), ctx.adminId);
        assert.equal(
          (await api(ctx, ctx.adminKey, 'DELETE', `/locks/${linkLock}`)).statusCode,
          204,
        );

        await lock(ctx, ctx.adminKey, 'thought', src);
        expectLocked(await api(ctx, bob.key, 'DELETE', `/properties/${prop.id}`), ctx.adminId);
        const row = ctx.ndb.prepare('SELECT type_id FROM links_v WHERE id = ?').get(link.id) as {
          type_id: string | null;
        };
        assert.equal(row.type_id, linkTypeId, 'type_id захваченного ребра не обнулён');
        assert.ok(
          ctx.ndb.prepare('SELECT 1 AS x FROM link_types_v WHERE id = ?').get(linkTypeId) !==
            undefined,
          'тип связи не удалён',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('purgeTrash: захваченная мысль и связь в корзине — LOCKED, корзина не тронута', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const a = await createThought(ctx, ctx.adminKey, 'Корзина A');
        const b = await createThought(ctx, ctx.adminKey, 'Корзина B');
        for (const id of [a, b]) {
          const marked = await api(ctx, ctx.adminKey, 'PATCH', `/thoughts/${id}`, {
            marked_for_deletion: true,
          });
          assert.equal(marked.statusCode, 200, JSON.stringify(marked.raw));
        }
        await lock(ctx, ctx.adminKey, 'thought', b);
        expectLocked(
          await api(ctx, bob.key, 'POST', '/trash/purge', { ids: [a, b] }),
          ctx.adminId,
        );
        for (const id of [a, b]) {
          const row = ctx.ndb
            .prepare('SELECT marked_for_deletion FROM thoughts_v WHERE id = ?')
            .get(id) as { marked_for_deletion: number } | undefined;
          assert.ok(row !== undefined, 'мысль осталась в корзине');
          assert.equal(row.marked_for_deletion, 1);
        }

        const p = await createThought(ctx, ctx.adminKey, 'Корзина P');
        const c = await createThought(ctx, ctx.adminKey, 'Корзина C');
        const link = createLink(
          ctx.ndb,
          { source_id: p, target_id: c, type_id: null },
          ctx.adminId,
        );
        const markedLink = await api(ctx, ctx.adminKey, 'PATCH', `/links/${link.id}`, {
          marked_for_deletion: true,
        });
        assert.equal(markedLink.statusCode, 200, JSON.stringify(markedLink.raw));
        await lock(ctx, ctx.adminKey, 'link', link.id);
        expectLocked(
          await api(ctx, bob.key, 'POST', '/trash/purge', { ids: [link.id] }),
          ctx.adminId,
        );
        const lrow = ctx.ndb
          .prepare('SELECT marked_for_deletion FROM links_v WHERE id = ?')
          .get(link.id) as { marked_for_deletion: number } | undefined;
        assert.ok(lrow !== undefined, 'связь осталась в корзине');
        assert.equal(lrow.marked_for_deletion, 1);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
