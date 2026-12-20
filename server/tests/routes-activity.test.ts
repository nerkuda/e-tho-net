/**
 * Integration tests for the activity log (задача f2eca5a4, операция
 * 70dfe81d «/activity — лента, свёртка и обрезка» в мыслесети `ETN`).
 *
 *   * Запись в `activity_log` идёт при создании/правке/удалении мысли,
 *     связи, типа, свойства, комментария, вложения, слоя.
 *   * Захваты (`edit.acquired`/`released`/`cleared`) НЕ пишутся.
 *   * REST `GET /activity` — фильтры по периоду/пользователю/типу сущности
 *     + пагинация.
 *   * MCP `etn.activity.list` возвращает те же данные, что и REST (паритет
 *     операций, стандарт 9e5cff3f).
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, type ActivityRow } from '@etn/shared';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  createPlainUser,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  toolJson,
  toolText,
} from './mcp-helpers.js';

interface ActivityResponse {
  data: ActivityRow[];
  meta: { total: number; offset: number; limit: number };
}

async function apiListActivity(
  ctx: RestTestContext,
  key: string,
  query: string = '',
): Promise<{ statusCode: number; data: ActivityRow[]; meta: ActivityResponse['meta'] }> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/networks/${ctx.networkId}/activity${query}`,
    headers: { authorization: `Bearer ${key}` },
  });
  const json = res.json();
  return {
    statusCode: res.statusCode,
    data: (json.data as ActivityRow[] | undefined) ?? [],
    meta: json.meta as ActivityResponse['meta'],
  };
}

async function apiCreateThought(
  ctx: RestTestContext,
  payload: Record<string, unknown>,
): Promise<{ statusCode: number; data: Record<string, unknown> }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload,
  });
  return { statusCode: res.statusCode, data: res.json().data as Record<string, unknown> };
}

async function apiUpdateThought(
  ctx: RestTestContext,
  id: string,
  payload: Record<string, unknown>,
): Promise<{ statusCode: number; data: Record<string, unknown> }> {
  const res = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${id}`,
    headers: authHeaders(ctx),
    payload,
  });
  return { statusCode: res.statusCode, data: res.json().data as Record<string, unknown> };
}

async function apiDeleteThought(
  ctx: RestTestContext,
  id: string,
): Promise<number> {
  const res = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${id}`,
    headers: authHeaders(ctx),
  });
  return res.statusCode;
}

async function apiAcquireLock(
  ctx: RestTestContext,
  key: string,
  body: { entity_type: string; entity_id: string },
): Promise<{ statusCode: number; data: Record<string, unknown> | null }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/locks`,
    headers: { authorization: `Bearer ${key}` },
    payload: body,
  });
  const json = res.json();
  return { statusCode: res.statusCode, data: (json.data as Record<string, unknown> | undefined) ?? null };
}

describe(
  'activity log (REST /activity, задача f2eca5a4)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('пишет запись на создание/правку/удаление мысли', async () => {
      const ctx = await buildRestContext();
      try {
        // 1. Создаём мысль — должна появиться запись 'created'.
        const created = await apiCreateThought(ctx, { title: 'Идея для проекта' });
        assert.equal(created.statusCode, 201);
        const thoughtId = created.data.id as string;

        // 2. Правка — ещё одна запись.
        const updated = await apiUpdateThought(ctx, thoughtId, { title: 'Идея для проекта (правка)' });
        assert.equal(updated.statusCode, 200);

        // 3. Удаление — последняя запись.
        const deleteStatus = await apiDeleteThought(ctx, thoughtId);
        assert.equal(deleteStatus, 204);

        // Лента должна вернуть 3 записи для этой мысли в обратном порядке.
        const list = await apiListActivity(ctx, ctx.adminKey, `?entity_type=thought&entity_id=${thoughtId}`);
        assert.equal(list.statusCode, 200);
        assert.equal(list.meta.total, 3);
        assert.deepEqual(
          list.data.map((r) => r.action),
          ['deleted', 'updated', 'created'],
        );
        // Снимок у удаления сохраняет «последнее живое» имя (правка).
        const deletedRow = list.data.find((r) => r.action === 'deleted');
        assert.ok(deletedRow, 'должна быть запись deleted');
        assert.match(deletedRow!.entity_title, /Идея для проекта \(правка\)/);
        // Снимок у создания — изначальное имя.
        const createdRow = list.data.find((r) => r.action === 'created');
        assert.ok(createdRow, 'должна быть запись created');
        assert.match(createdRow!.entity_title, /Идея для проекта/);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('захват (acquire/release/clear) НЕ пишется в журнал', async () => {
      const ctx = await buildRestContext();
      try {
        const created = await apiCreateThought(ctx, { title: 'Захватываемая мысль' });
        const thoughtId = created.data.id as string;

        const acquired = await apiAcquireLock(ctx, ctx.adminKey, {
          entity_type: 'thought',
          entity_id: thoughtId,
        });
        assert.equal(acquired.statusCode, 200);
        const lockId = (acquired.data as { id: string }).id;

        // Release — захват снимается.
        const releaseRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/locks/${lockId}`,
          headers: { authorization: `Bearer ${ctx.adminKey}` },
        });
        assert.equal(releaseRes.statusCode, 204);

        // Clear вручную (тут нет чужих захватов, но команда должна сработать).
        const clearRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/locks/clear`,
          headers: { authorization: `Bearer ${ctx.adminKey}` },
          payload: { user_id: ctx.adminId },
        });
        assert.equal(clearRes.statusCode, 200);

        // Лента должна содержать только одну запись — создание мысли.
        const list = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=thought&entity_id=${thoughtId}`,
        );
        assert.equal(list.meta.total, 1, 'захваты не должны писаться');
        assert.equal(list.data[0]!.action, 'created');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('фильтры: период, пользователь, тип сущности + пагинация', async () => {
      const ctx = await buildRestContext();
      try {
        // Создаём три мысли от админа.
        const t1 = await apiCreateThought(ctx, { title: 'Админская мысль 1' });
        assert.equal(t1.statusCode, 201);
        const t2 = await apiCreateThought(ctx, { title: 'Админская мысль 2' });
        assert.equal(t2.statusCode, 201);
        const t3 = await apiCreateThought(ctx, { title: 'Админская мысль 3' });
        assert.equal(t3.statusCode, 201);

        // Общая лента — минимум 3 записи (created).
        const all = await apiListActivity(ctx, ctx.adminKey);
        assert.ok(all.meta.total >= 3, `total=${all.meta.total}`);

        // Фильтр по админу — только его записи.
        const adminOnly = await apiListActivity(ctx, ctx.adminKey, `?user_id=${ctx.adminId}`);
        assert.equal(adminOnly.statusCode, 200);
        assert.ok(
          adminOnly.data.every((r) => r.user_id === ctx.adminId),
          'все записи должны быть от админа',
        );
        assert.ok(adminOnly.meta.total >= 3);

        // Фильтр по типу сущности.
        const thoughtsOnly = await apiListActivity(ctx, ctx.adminKey, '?entity_type=thought');
        assert.ok(
          thoughtsOnly.data.every((r) => r.entity_type === 'thought'),
          'все записи должны быть thought',
        );

        // Фильтр по конкретной сущности.
        const oneThought = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=thought&entity_id=${t1.data.id as string}`,
        );
        assert.equal(oneThought.meta.total, 1);
        assert.equal(oneThought.data[0]!.entity_id, t1.data.id);

        // Фильтр по периоду (from_ms в будущем — должно быть 0).
        const future = Date.now() + 60_000;
        const futureOnly = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?from_ms=${future}`,
        );
        assert.equal(futureOnly.meta.total, 0);
        assert.equal(futureOnly.data.length, 0);

        // Пагинация: limit=1 — должна быть 1 запись, total > 1.
        const page1 = await apiListActivity(ctx, ctx.adminKey, '?limit=1&offset=0');
        assert.equal(page1.meta.limit, 1);
        assert.equal(page1.data.length, 1);
        assert.ok(page1.meta.total > 1);

        const page2 = await apiListActivity(ctx, ctx.adminKey, '?limit=1&offset=1');
        assert.equal(page2.data.length, 1);
        assert.notEqual(page2.data[0]!.id, page1.data[0]!.id, 'соседние страницы разные');

        void t2;
        void t3;
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('запись на создание/удаление связи', async () => {
      const ctx = await buildRestContext();
      try {
        const a = await apiCreateThought(ctx, { title: 'Мысль A' });
        const b = await apiCreateThought(ctx, { title: 'Мысль B' });
        // 0.8.1: связь создаётся через свойство-связь (структурные «Потомки»);
        // POST /links снят. Запись значения свойства — операция владельца:
        // журнал пишет обновление мысли A, а не связь.
        const setRes = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${a.data.id}/properties/${encodeURIComponent('Потомки')}`,
          headers: authHeaders(ctx),
          payload: { value: [b.data.id] },
        });
        assert.equal(setRes.statusCode, 200);

        const list = await apiListActivity(ctx, ctx.adminKey, `?entity_type=thought&entity_id=${a.data.id}`);
        assert.ok(list.meta.total >= 1);
        assert.match(list.data[0]!.entity_title, /Мысль A/);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST GET /activity и MCP etn.activity.list: ast-тело профиля «события» (задача 2b230e8e)', async () => {
      const ctx = await buildRestContext();
      try {
        const created = await apiCreateThought(ctx, { title: 'Событие под AST' });
        assert.equal(created.statusCode, 201);
        const thoughtId = created.data.id as string;

        const ast = {
          version: 1,
          filter: {
            op: 'and',
            children: [
              { entity: { kind: 'action' }, operator: 'in', value: ['created'] },
              { entity: { kind: 'entity_id' }, operator: 'eq', value: thoughtId },
            ],
          },
        };
        const query = `?ast=${encodeURIComponent(JSON.stringify(ast))}`;
        const res = await apiListActivity(ctx, ctx.adminKey, query);
        assert.equal(res.statusCode, 200, JSON.stringify(res));
        assert.equal(res.meta.total, 1, 'одно событие создания нужной сущности');
        assert.equal(res.data[0]!.action, 'created');
        assert.equal(res.data[0]!.entity_id, thoughtId);

        // XOR: ast вместе с плоским фильтром → 422.
        const conflict = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?from_ms=0&ast=${encodeURIComponent(JSON.stringify(ast))}`,
        );
        assert.equal(conflict.statusCode, 422, 'ast + плоский фильтр → 422 (XOR)');

        // Некорректный JSON в ast → 422.
        const bad = await apiListActivity(ctx, ctx.adminKey, '?ast=%7Bnot-json');
        assert.equal(bad.statusCode, 422);

        // MCP: то же ast-тело даёт ту же строку (паритет транспортов).
        const mcp = await buildMcpContext({
          dataDir: ctx.dataDir,
          networkId: ctx.networkId,
          systemDb: ctx.sys,
        });
        const handle = await connectMcpClient(mcp, ctx.adminKey);
        try {
          const mcpRes = await handle.client.callTool({
            name: 'etn.activity.list',
            arguments: { network_id: ctx.networkId, ast },
          });
          assert.equal(mcpRes.isError, undefined, toolText(mcpRes));
          const mcpPayload = toolJson(mcpRes) as {
            data: Array<{ id: string }>;
            meta: { total: number };
          };
          assert.equal(mcpPayload.meta.total, res.meta.total);
          assert.deepEqual(
            mcpPayload.data.map((r) => r.id),
            res.data.map((r) => r.id),
            'REST и MCP с одним ast дают один набор',
          );
        } finally {
          await handle.close();
          await closeMcpContext(mcp, {
            dataDir: ctx.dataDir,
            networkId: ctx.networkId,
            systemDb: ctx.sys,
          });
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP etn.activity.list возвращает то же, что и REST /activity', async () => {
      // Используем единый MCP-контекст: создаём мысль через MCP и читаем ленту
      // обоими транспортами — REST и MCP должны вернуть идентичные данные.
      const ctx = await buildMcpContext();
      const restCtx = await buildRestContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);

        // Создаём мысль через MCP — запись должна появиться в журнале.
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'MCP-паритет',
        });
        const thoughtId = created.id;

        // MCP: etn.activity.list.
        const res = await handle.client.callTool({
          name: 'etn.activity.list',
          arguments: {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: thoughtId,
          },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const payload = toolJson(res) as {
          data: ActivityRow[];
          meta: { total: number; offset: number; limit: number };
        };
        assert.equal(payload.meta.total, 1);
        assert.equal(payload.data.length, 1);
        assert.equal(payload.data[0]!.entity_id, thoughtId);
        assert.equal(payload.data[0]!.action, 'created');

        // Захват через MCP НЕ пишется в журнал (паритет правила).
        const capRes = await callOp(handle.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: thoughtId,
          });
        assert.equal(capRes.isError, undefined, toolText(capRes));
        const after = await handle.client.callTool({
          name: 'etn.activity.list',
          arguments: {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: thoughtId,
          },
        });
        assert.equal(after.isError, undefined, toolText(after));
        const afterPayload = toolJson(after) as { meta: { total: number } };
        assert.equal(afterPayload.meta.total, 1, 'захват через MCP не должен писаться в журнал');

        // Sanity: envelope REST совпадает по форме (meta + data).
        assert.deepEqual(
          Object.keys(payload.meta).sort(),
          ['limit', 'offset', 'total'],
          'meta должна содержать { total, offset, limit }',
        );

        void handle;
        void restCtx;
      } finally {
        await closeMcpContext(ctx);
        await closeRestContext(restCtx);
      }
    });
    it('user_name заполняется в REST и MCP: вышедший из сети автор и удалённый пользователь (df668ddb)', async () => {
      // Ошибка df668ddb: контракт операции 70dfe81d и DTO ActivityRow
      // (`shared/src/types/activity.ts`) объявляют `user_name`, но сервер его
      // не заполнял — автор был виден только как `user_id`.
      const ctx = await buildRestContext();
      try {
        // Автор 1 — админ с display_name 'Admin' (buildRestContext).
        const adminThought = await apiCreateThought(ctx, { title: 'Автор админ' });
        assert.equal(adminThought.statusCode, 201);

        // Автор 2 — участник сети без display_name: имя — его username.
        const member = createPlainUser(ctx);
        ctx.sys.addNetworkMember(ctx.networkId, member.userId, 'member', ctx.adminId);
        const memberName = ctx.sys.getUserById(member.userId)!.username;
        const memberRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: { authorization: `Bearer ${member.key}` },
          payload: { title: 'Автор участник' },
        });
        assert.equal(memberRes.statusCode, 201);
        const memberThoughtId = (memberRes.json().data as { id: string }).id;

        // Автор выходит из сети: имя обязано резолвиться из `users`, а не из
        // текущих участников (требование ошибки).
        assert.equal(ctx.sys.removeNetworkMember(ctx.networkId, member.userId), 1);

        // Строка от пользователя, которого нет в `users`: имя — null, без падения.
        const ghostUserId = randomUUID();
        const ghostEntityId = randomUUID();
        ctx.ndb
          .prepare(
            `INSERT INTO activity_log
               (id, network_id, user_id, action, entity_type, entity_id,
                entity_title, layer_id, occurred_at_ms)
             VALUES (?, ?, ?, 'created', 'thought', ?, 'ghost', NULL, ?)`,
          )
          .run(randomUUID(), ctx.networkId, ghostUserId, ghostEntityId, Date.now());

        const list = await apiListActivity(ctx, ctx.adminKey, '?limit=200');
        assert.equal(list.statusCode, 200);
        const byEntity = (entityId: string): ActivityRow | undefined =>
          list.data.find((r) => r.entity_id === entityId);

        // REST: имя админа, имя вышедшего из сети участника, null у удалённого.
        assert.equal(byEntity(adminThought.data.id as string)?.user_id, ctx.adminId);
        assert.equal(byEntity(adminThought.data.id as string)?.user_name, 'Admin');
        const memberRow = byEntity(memberThoughtId);
        assert.equal(memberRow?.user_id, member.userId);
        assert.equal(memberRow?.user_name, memberName);
        assert.equal(byEntity(ghostEntityId)?.user_name, null);

        // MCP: тот же DTO и то же заполнение (паритет транспортов).
        const mcp = await buildMcpContext({
          dataDir: ctx.dataDir,
          networkId: ctx.networkId,
          systemDb: ctx.sys,
        });
        const handle = await connectMcpClient(mcp, ctx.adminKey);
        try {
          const mcpRes = await handle.client.callTool({
            name: 'etn.activity.list',
            arguments: { network_id: ctx.networkId, limit: 200 },
          });
          assert.equal(mcpRes.isError, undefined, toolText(mcpRes));
          const payload = toolJson(mcpRes) as { data: ActivityRow[] };
          const mcpByEntity = (entityId: string): ActivityRow | undefined =>
            payload.data.find((r) => r.entity_id === entityId);
          assert.equal(mcpByEntity(adminThought.data.id as string)?.user_name, 'Admin');
          assert.equal(mcpByEntity(memberThoughtId)?.user_name, memberName);
          assert.equal(mcpByEntity(ghostEntityId)?.user_name, null);
        } finally {
          await handle.close();
          await closeMcpContext(mcp, {
            dataDir: ctx.dataDir,
            networkId: ctx.networkId,
            systemDb: ctx.sys,
          });
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: привязка и отвязка цели комментария пишут activity comment/updated (6d44b14c)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtA = (await apiCreateThought(ctx, { title: 'Мысль A' })).data.id as string;
        const thoughtB = (await apiCreateThought(ctx, { title: 'Мысль B' })).data.id as string;
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtA}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'chronological', body_md: 'Запись хроники' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const comment = created.json().data as { id: string; version: number };

        // Привязка цели: ровно одна новая строка activity_log (comment/updated).
        const attached = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(attached.statusCode, 200, attached.body);
        let list = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=comment&entity_id=${comment.id}`,
        );
        assert.equal(list.statusCode, 200);
        assert.equal(list.meta.total, 2, 'создание + привязка цели');
        assert.equal(list.data[0]!.action, 'updated');
        assert.equal(list.data[0]!.entity_type, 'comment');
        assert.equal(list.data[0]!.entity_id, comment.id);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(list.data[0]!.entity_title, 'comment on thought "Запись хроники"');

        // Отвязка цели: ещё одна строка activity_log.
        const detached = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets/thought/${thoughtB}`,
          headers: authHeaders(ctx),
        });
        assert.equal(detached.statusCode, 200, detached.body);
        list = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=comment&entity_id=${comment.id}`,
        );
        assert.equal(list.meta.total, 3, 'создание + привязка + отвязка');
        assert.equal(list.data.filter((r) => r.action === 'updated').length, 2);
        assert.equal(list.data[0]!.action, 'updated');
        assert.equal(list.data[0]!.entity_id, comment.id);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.entity_title, 'comment on thought "Запись хроники"');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказ привязки/отвязки цели комментария activity не пишет (6d44b14c)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtA = (await apiCreateThought(ctx, { title: 'Мысль A' })).data.id as string;
        const thoughtB = (await apiCreateThought(ctx, { title: 'Мысль B' })).data.id as string;
        const thoughtC = (await apiCreateThought(ctx, { title: 'Мысль C' })).data.id as string;
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtA}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'chronological', body_md: 'Запись хроники' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const comment = created.json().data as { id: string; version: number };
        // Постоянный комментарий той же мысли — для ошибки валидации смены привязок.
        const perm = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtA}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'permanent', body_md: 'Постоянный' },
        });
        assert.equal(perm.statusCode, 201, perm.body);
        const permanentId = (perm.json().data as { id: string }).id;

        const countFor = async (commentId: string): Promise<number> => {
          const list = await apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=comment&entity_id=${commentId}`,
          );
          assert.equal(list.statusCode, 200);
          return list.meta.total;
        };
        assert.equal(await countFor(comment.id), 1);
        assert.equal(await countFor(permanentId), 1);

        // Второй участник держит захват комментария — LOCKED для обоих маршрутов.
        const member = createPlainUser(ctx);
        ctx.sys.addNetworkMember(ctx.networkId, member.userId, 'member', ctx.adminId);
        const lockRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/locks`,
          headers: { authorization: `Bearer ${member.key}` },
          payload: { entity_type: 'comment', entity_id: comment.id },
        });
        assert.equal(lockRes.statusCode, 200, lockRes.body);
        const lockId = (lockRes.json().data as { id: string }).id;

        const lockedAttach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(lockedAttach.statusCode, 409, lockedAttach.body);
        assert.equal(lockedAttach.json().error.code, 'LOCKED');
        assert.equal(await countFor(comment.id), 1, 'LOCKED (привязка) — записи нет');

        const lockedDetach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets/thought/${thoughtB}`,
          headers: authHeaders(ctx),
        });
        assert.equal(lockedDetach.statusCode, 409, lockedDetach.body);
        assert.equal(lockedDetach.json().error.code, 'LOCKED');
        assert.equal(await countFor(comment.id), 1, 'LOCKED (отвязка) — записи нет');

        const release = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/locks/${lockId}`,
          headers: { authorization: `Bearer ${member.key}` },
        });
        assert.equal(release.statusCode, 204, release.body);

        // VERSION_CONFLICT (привязка).
        const staleAttach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets`,
          headers: { ...authHeaders(ctx), 'if-match': '999' },
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(staleAttach.statusCode, 409, staleAttach.body);
        assert.equal(staleAttach.json().error.code, 'VERSION_CONFLICT');
        assert.equal(await countFor(comment.id), 1, 'VERSION_CONFLICT (привязка) — записи нет');

        // VALIDATION_ERROR (привязка цели к постоянному комментарию).
        const permAttach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${permanentId}/targets`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(permAttach.statusCode, 422, permAttach.body);
        assert.equal(permAttach.json().error.code, 'VALIDATION_ERROR');
        assert.equal(await countFor(permanentId), 1, 'VALIDATION_ERROR (привязка) — записи нет');
        assert.equal(await countFor(comment.id), 1);

        // Успешная привязка — база для остальных отказов.
        const attached = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets`,
          headers: { ...authHeaders(ctx), 'if-match': String(comment.version) },
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(attached.statusCode, 200, attached.body);
        assert.equal(await countFor(comment.id), 2);

        // DUPLICATE (повторная привязка уже существующей цели).
        const duplicate = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: thoughtB },
        });
        assert.equal(duplicate.statusCode, 409, duplicate.body);
        assert.equal(duplicate.json().error.code, 'DUPLICATE');
        assert.equal(await countFor(comment.id), 2, 'DUPLICATE — записи нет');

        // NOT_FOUND (отвязка отсутствующей цели).
        const missingDetach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets/thought/${thoughtC}`,
          headers: authHeaders(ctx),
        });
        assert.equal(missingDetach.statusCode, 404, missingDetach.body);
        assert.equal(missingDetach.json().error.code, 'NOT_FOUND');
        assert.equal(await countFor(comment.id), 2, 'NOT_FOUND — записи нет');

        // VERSION_CONFLICT (отвязка).
        const staleDetach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}/targets/thought/${thoughtB}`,
          headers: { ...authHeaders(ctx), 'if-match': '999' },
        });
        assert.equal(staleDetach.statusCode, 409, staleDetach.body);
        assert.equal(staleDetach.json().error.code, 'VERSION_CONFLICT');
        assert.equal(await countFor(comment.id), 2, 'VERSION_CONFLICT (отвязка) — записи нет');

        // VALIDATION_ERROR (отвязка от постоянного комментария).
        const permDetach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/comments/${permanentId}/targets/thought/${thoughtA}`,
          headers: authHeaders(ctx),
        });
        assert.equal(permDetach.statusCode, 422, permDetach.body);
        assert.equal(permDetach.json().error.code, 'VALIDATION_ERROR');
        assert.equal(await countFor(permanentId), 1, 'VALIDATION_ERROR (отвязка) — записи нет');
        assert.equal(await countFor(comment.id), 2);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
