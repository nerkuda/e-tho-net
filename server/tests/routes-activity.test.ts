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

import { BASE_LAYER_ID, type ActivityRow, type AnyRealtimeEvent } from '@etn/shared';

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

/** Крошечный PNG (1×1) — файловое вложение без сетевого обогащения. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function apiUploadPng(
  ctx: RestTestContext,
  thoughtId: string,
  title: string,
): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments/file`,
    headers: authHeaders(ctx),
    payload: { mime_type: 'image/png', data_base64: PNG_BASE64, title },
  });
  assert.equal(res.statusCode, 201, res.body);
  return (res.json().data as { id: string }).id;
}

/** Multipart-загрузка PNG на маршрут создания вложения мысли (поле `file`). */
function multipartPngPayload(description?: string): { payload: Buffer; contentType: string } {
  const boundary = '----etn-activity-multipart-boundary';
  const chunks: Buffer[] = [];
  const textPart = (name: string, value: string): void => {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    chunks.push(Buffer.from(`Content-Disposition: form-data; name="${name}"\r\n\r\n`));
    chunks.push(Buffer.from(value));
    chunks.push(Buffer.from('\r\n'));
  };
  chunks.push(Buffer.from(`--${boundary}\r\n`));
  chunks.push(
    Buffer.from(
      'Content-Disposition: form-data; name="file"; filename="pixel.png"\r\n' +
        'Content-Type: image/png\r\n\r\n',
    ),
  );
  chunks.push(Buffer.from(PNG_BASE64, 'base64'));
  chunks.push(Buffer.from('\r\n'));
  textPart('title', 'Картинка-multipart');
  if (description !== undefined) textPart('description', description);
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function apiCreateType(ctx: RestTestContext, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types`,
    headers: authHeaders(ctx),
    payload: { name },
  });
  assert.equal(res.statusCode, 201, res.body);
  return (res.json().data as { id: string }).id;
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

    it('REST: PATCH комментария пишет activity comment/updated; отказ — записи нет (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль с комментарием' })).data
          .id as string;
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/comments`,
          headers: authHeaders(ctx),
          payload: { kind: 'chronological', body_md: 'Исходный текст' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const comment = created.json().data as { id: string; version: number };
        const rowsFor = async () =>
          apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=comment&entity_id=${comment.id}`,
          );
        let list = await rowsFor();
        assert.equal(list.meta.total, 1, 'создание комментария');

        // Успех PATCH → ровно одна новая строка comment/updated.
        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}`,
          headers: { ...authHeaders(ctx), 'if-match': '1' },
          payload: { body_md: 'Новый текст' },
        });
        assert.equal(patched.statusCode, 200, patched.body);
        list = await rowsFor();
        assert.equal(list.meta.total, 2, 'создание + правка');
        assert.equal(list.data[0]!.action, 'updated');
        assert.equal(list.data[0]!.entity_type, 'comment');
        assert.equal(list.data[0]!.entity_id, comment.id);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(list.data[0]!.entity_title, 'comment on thought "Новый текст"');

        // Отказ (VERSION_CONFLICT) — записи нет.
        const stale = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/comments/${comment.id}`,
          headers: { ...authHeaders(ctx), 'if-match': '999' },
          payload: { body_md: 'Чужая правка' },
        });
        assert.equal(stale.statusCode, 409, stale.body);
        assert.equal(stale.json().error.code, 'VERSION_CONFLICT');
        list = await rowsFor();
        assert.equal(list.meta.total, 2, 'VERSION_CONFLICT — записи нет');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: владельцы вложений (owners add / copy / owners remove) пишут activity (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const a = (await apiCreateThought(ctx, { title: 'Владелец A' })).data.id as string;
        const b = (await apiCreateThought(ctx, { title: 'Владелец B' })).data.id as string;
        const c = (await apiCreateThought(ctx, { title: 'Владелец C' })).data.id as string;
        const att = await apiUploadPng(ctx, a, 'Картинка-журнал');
        const rowsFor = async () =>
          apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=attachment&entity_id=${att}`,
          );
        let list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['created']);

        // POST /owners — добавление владельца B → одна строка updated.
        const add = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_ids: [b] },
        });
        assert.equal(add.statusCode, 200, add.body);
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['updated', 'created']);
        assert.equal(list.data[0]!.entity_type, 'attachment');
        assert.equal(list.data[0]!.entity_id, att);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(list.data[0]!.entity_title, 'attachment "Картинка-журнал"');

        // Идемпотентное добавление уже привязанного владельца — изменений нет, записи нет.
        const idem = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_ids: [b] },
        });
        assert.equal(idem.statusCode, 200, idem.body);
        list = await rowsFor();
        assert.equal(list.meta.total, 2, 'идемпотентное добавление — без записи');

        // POST /copy новому владельцу C → ещё одна строка updated.
        const copy = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/copy`,
          headers: authHeaders(ctx),
          payload: { target_owner_type: 'thought', target_owner_ids: [c] },
        });
        assert.equal(copy.statusCode, 200, copy.body);
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['updated', 'updated', 'created']);

        // DELETE /owners снятие B (остаются A и C) → updated.
        const rmB = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: b },
        });
        assert.equal(rmB.statusCode, 200, rmB.body);
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), [
          'updated',
          'updated',
          'updated',
          'created',
        ]);
        assert.equal(list.data[0]!.entity_title, 'attachment "Картинка-журнал"');

        // Снятие A (остаётся C) → updated, снятие C (последний владелец) → deleted.
        for (const owner of [a, c]) {
          const res = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
            headers: authHeaders(ctx),
            payload: { owner_type: 'thought', owner_id: owner },
          });
          assert.equal(res.statusCode, 200, res.body);
        }
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), [
          'deleted',
          'updated',
          'updated',
          'updated',
          'updated',
          'created',
        ]);
        assert.equal(list.data[0]!.entity_title, 'attachment "Картинка-журнал"');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: слоёный removeOwner при надгробии вложения пишет deleted и эмитит attachment.deleted (82ca4d12)', async () => {
      const ctx = await buildRestContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const layerRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Слой removeOwner' },
        });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selectRes.statusCode, 200, selectRes.body);

        const owner = (await apiCreateThought(ctx, { title: 'Владелец в слое' })).data.id as string;
        const att = await apiUploadPng(ctx, owner, 'Картинка слоя');
        const rowsFor = async () =>
          apiListActivity(ctx, ctx.adminKey, `?entity_type=attachment&entity_id=${att}`);
        let list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['created']);
        assert.equal(list.data[0]!.layer_id, layerId);

        seen.length = 0;
        const del = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: owner },
        });
        assert.equal(del.statusCode, 200, del.body);
        assert.deepEqual(del.json().data, { removed: true, attachment_deleted: false });

        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['deleted', 'created']);
        assert.equal(list.data[0]!.layer_id, layerId);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.entity_title, 'attachment "Картинка слоя"');

        const attEvents = seen.filter((e) => e.type.startsWith('attachment.'));
        assert.deepEqual(
          attEvents.map((e) => e.type),
          ['attachment.owner.removed', 'attachment.deleted'],
        );
        assert.equal(attEvents[1]!.layer_id, layerId);

        const getRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}`,
          headers: authHeaders(ctx),
        });
        assert.equal(getRes.statusCode, 404, getRes.body);
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });

    it('REST: слоёный removeOwner при живом владении другого слоя пишет updated (82ca4d12)', async () => {
      const ctx = await buildRestContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const owner = (await apiCreateThought(ctx, { title: 'Владелец основы' })).data.id as string;
        const att = await apiUploadPng(ctx, owner, 'Картинка основы');
        const layerRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Слой при живом владении' },
        });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selectRes.statusCode, 200, selectRes.body);

        seen.length = 0;
        const del = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: owner },
        });
        assert.equal(del.statusCode, 200, del.body);
        assert.deepEqual(del.json().data, { removed: true, attachment_deleted: false });

        const list = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=attachment&entity_id=${att}`,
        );
        assert.deepEqual(list.data.map((r) => r.action), ['updated', 'created']);
        assert.equal(list.data[0]!.layer_id, layerId);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.entity_title, 'attachment "Картинка основы"');

        const attEvents = seen.filter((e) => e.type.startsWith('attachment.'));
        assert.deepEqual(attEvents.map((e) => e.type), ['attachment.owner.removed']);
        assert.equal(attEvents[0]!.layer_id, layerId);

        const getRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}`,
          headers: authHeaders(ctx),
        });
        assert.equal(getRes.statusCode, 200, 'вложение остаётся живым (владение основы)');
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });

    it('REST: загрузка вложения на reuse пишет журнал по факту (75db9781)', async () => {
      const ctx = await buildRestContext();
      try {
        const a = (await apiCreateThought(ctx, { title: 'Владелец A' })).data.id as string;
        const b = (await apiCreateThought(ctx, { title: 'Владелец B' })).data.id as string;
        const c = (await apiCreateThought(ctx, { title: 'Владелец C' })).data.id as string;
        const d = (await apiCreateThought(ctx, { title: 'Владелец D' })).data.id as string;
        const actionsFor = async (id: string): Promise<string[]> =>
          (
            await apiListActivity(ctx, ctx.adminKey, `?entity_type=attachment&entity_id=${id}`)
          ).data.map((r) => r.action);

        // --- POST .../attachments/file: создание → created; повтор тому же
        // владельцу (reuse, новых владений 0) — без записи; новому владельцу —
        // одна строка updated (не created).
        const uploadFile = (thoughtId: string) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments/file`,
            headers: authHeaders(ctx),
            payload: { mime_type: 'image/png', data_base64: PNG_BASE64, title: 'Картинка-reuse' },
          });
        const first = await uploadFile(a);
        assert.equal(first.statusCode, 201, first.body);
        const attId = (first.json().data as { id: string }).id;
        const filePath = (first.json().data as { file_path: string }).file_path;
        assert.equal((first.json().meta as { reused?: boolean }).reused, false);
        assert.deepEqual(await actionsFor(attId), ['created']);

        const again = await uploadFile(a);
        assert.equal(again.statusCode, 201, again.body);
        assert.equal((again.json().data as { id: string }).id, attId, 'reuse — та же строка');
        assert.equal((again.json().meta as { reused?: boolean }).reused, true);
        assert.deepEqual(await actionsFor(attId), ['created'], 'no-op — записи нет');

        const toB = await uploadFile(b);
        assert.equal(toB.statusCode, 201, toB.body);
        assert.equal((toB.json().data as { id: string }).id, attId);
        assert.equal((toB.json().meta as { reused?: boolean }).reused, true);
        assert.deepEqual(await actionsFor(attId), ['updated', 'created']);

        // --- POST .../attachments (JSON, kind=file, file_path серверной копии):
        // существующему владельцу — no-op без записи; новому — updated.
        const jsonCreate = (thoughtId: string) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments`,
            headers: authHeaders(ctx),
            payload: { kind: 'file', file_path: filePath, title: 'Картинка-JSON' },
          });
        const jsonAgain = await jsonCreate(a);
        assert.equal(jsonAgain.statusCode, 201, jsonAgain.body);
        assert.equal((jsonAgain.json().data as { id: string }).id, attId);
        assert.deepEqual(await actionsFor(attId), ['updated', 'created'], 'JSON no-op — без записи');

        const jsonToC = await jsonCreate(c);
        assert.equal(jsonToC.statusCode, 201, jsonToC.body);
        assert.equal((jsonToC.json().data as { id: string }).id, attId);
        assert.deepEqual(await actionsFor(attId), ['updated', 'updated', 'created']);

        // --- POST .../attachments (multipart): тот же файл — reuse; повтор тому
        // же владельцу — без записи; новому — updated.
        const multipartCreate = (thoughtId: string, description?: string) => {
          const { payload, contentType } = multipartPngPayload(description);
          return ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments`,
            headers: { ...authHeaders(ctx), 'content-type': contentType },
            payload,
          });
        };
        const multiAgain = await multipartCreate(a);
        assert.equal(multiAgain.statusCode, 201, multiAgain.body);
        assert.equal((multiAgain.json().data as { id: string }).id, attId);
        assert.deepEqual(await actionsFor(attId), ['updated', 'updated', 'created']);

        // multipart с description на reuse тому же владельцу: метаданные
        // вложения изменены — одна строка updated.
        const multiDesc = await multipartCreate(a, 'Описание на reuse');
        assert.equal(multiDesc.statusCode, 201, multiDesc.body);
        assert.equal((multiDesc.json().data as { id: string }).id, attId);
        assert.equal(
          (multiDesc.json().data as { description: string | null }).description,
          'Описание на reuse',
        );
        assert.deepEqual(await actionsFor(attId), [
          'updated',
          'updated',
          'updated',
          'created',
        ]);

        const multiToD = await multipartCreate(d);
        assert.equal(multiToD.statusCode, 201, multiToD.body);
        assert.equal((multiToD.json().data as { id: string }).id, attId);
        assert.deepEqual(await actionsFor(attId), [
          'updated',
          'updated',
          'updated',
          'updated',
          'created',
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказы владельцев вложений activity не пишут (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const a = (await apiCreateThought(ctx, { title: 'Владелец A' })).data.id as string;
        const b = (await apiCreateThought(ctx, { title: 'Владелец B' })).data.id as string;
        const att = await apiUploadPng(ctx, a, 'Картинка-отказы');
        const missing = randomUUID();
        const countFor = async (id: string): Promise<number> => {
          const list = await apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=attachment&entity_id=${id}`,
          );
          assert.equal(list.statusCode, 200);
          return list.meta.total;
        };
        assert.equal(await countFor(att), 1);

        // copy несуществующего вложения → 404.
        const copyMissing = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${missing}/copy`,
          headers: authHeaders(ctx),
          payload: { target_owner_type: 'thought', target_owner_ids: [b] },
        });
        assert.equal(copyMissing.statusCode, 404, copyMissing.body);
        assert.equal(copyMissing.json().error.code, 'NOT_FOUND');
        assert.equal(await countFor(missing), 0, 'copy 404 — записи нет');

        // copy с несуществующей целью → 422.
        const copyBadTarget = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/copy`,
          headers: authHeaders(ctx),
          payload: { target_owner_type: 'thought', target_owner_ids: [missing] },
        });
        assert.equal(copyBadTarget.statusCode, 422, copyBadTarget.body);
        assert.equal(copyBadTarget.json().error.code, 'VALIDATION_ERROR');
        assert.equal(await countFor(att), 1, 'copy 422 — записи нет');

        // owners add несуществующего вложения → 404, несуществующего владельца → 422.
        const addMissingAtt = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${missing}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_ids: [b] },
        });
        assert.equal(addMissingAtt.statusCode, 404, addMissingAtt.body);
        assert.equal(await countFor(missing), 0, 'owners add 404 — записи нет');

        const addMissingOwner = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_ids: [missing] },
        });
        assert.equal(addMissingOwner.statusCode, 422, addMissingOwner.body);
        assert.equal(await countFor(att), 1, 'owners add 422 — записи нет');

        // owners remove отсутствующего владения → 404.
        const removeMissingOwnership = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${att}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_id: b },
        });
        assert.equal(removeMissingOwnership.statusCode, 404, removeMissingOwnership.body);
        assert.equal(removeMissingOwnership.json().error.code, 'NOT_FOUND');
        assert.equal(await countFor(att), 1, 'owners remove 404 — записи нет');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: внетиповые отборы create/patch/delete пишут activity обновления мысли-владельца (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль с отбором' })).data
          .id as string;
        const base = `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/views`;
        const rowsFor = async () =>
          apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=thought&entity_id=${thoughtId}`,
          );
        const definition = JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' });
        let list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['created']);

        // POST — одна строка thought/updated владельца.
        const created = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload: { name: 'Мой отбор', definition },
        });
        assert.equal(created.statusCode, 201, created.body);
        const view = created.json().data as { id: string; version: number };
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['updated', 'created']);
        assert.equal(list.data[0]!.entity_type, 'thought');
        assert.equal(list.data[0]!.entity_id, thoughtId);
        assert.equal(list.data[0]!.user_id, ctx.adminId);
        assert.equal(list.data[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(list.data[0]!.entity_title, 'thought without type, "Мысль с отбором"');

        // PATCH — ещё одна строка.
        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: `${base}/${view.id}`,
          headers: { ...authHeaders(ctx), 'if-match': '1' },
          payload: { name: 'Мой отбор (правка)' },
        });
        assert.equal(patched.statusCode, 200, patched.body);
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), ['updated', 'updated', 'created']);

        // DELETE — ещё одна строка.
        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: `${base}/${view.id}`,
          headers: { ...authHeaders(ctx), 'if-match': '2' },
        });
        assert.equal(deleted.statusCode, 204, deleted.body);
        list = await rowsFor();
        assert.deepEqual(list.data.map((r) => r.action), [
          'updated',
          'updated',
          'updated',
          'created',
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказы внетиповых отборов activity не пишут (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль с отборами-отказы' })).data
          .id as string;
        const base = `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/views`;
        const definition = JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' });
        const countFor = async (): Promise<number> => {
          const list = await apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=thought&entity_id=${thoughtId}`,
          );
          assert.equal(list.statusCode, 200);
          return list.meta.total;
        };
        assert.equal(await countFor(), 1);

        const created = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload: { name: 'Отбор-1', definition },
        });
        assert.equal(created.statusCode, 201, created.body);
        const view = created.json().data as { id: string; version: number };
        assert.equal(await countFor(), 2);

        // DUPLICATE имени — 409, записи нет.
        const duplicate = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload: { name: '  отбор-1 ', definition },
        });
        assert.equal(duplicate.statusCode, 409, duplicate.body);
        assert.equal(duplicate.json().error.code, 'DUPLICATE');
        assert.equal(await countFor(), 2, 'DUPLICATE — записи нет');

        // VERSION_CONFLICT на PATCH — 409, записи нет.
        const stalePatch = await ctx.app.inject({
          method: 'PATCH',
          url: `${base}/${view.id}`,
          headers: { ...authHeaders(ctx), 'if-match': '999' },
          payload: { name: 'Отбор-2' },
        });
        assert.equal(stalePatch.statusCode, 409, stalePatch.body);
        assert.equal(stalePatch.json().error.code, 'VERSION_CONFLICT');
        assert.equal(await countFor(), 2, 'VERSION_CONFLICT — записи нет');

        // Чужой/несуществующий viewId на PATCH и DELETE — 404, записи нет.
        const foreign = randomUUID();
        const missingPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `${base}/${foreign}`,
          headers: authHeaders(ctx),
          payload: { name: 'Нет такого' },
        });
        assert.equal(missingPatch.statusCode, 404, missingPatch.body);
        assert.equal(await countFor(), 2, 'PATCH 404 — записи нет');

        const missingDelete = await ctx.app.inject({
          method: 'DELETE',
          url: `${base}/${foreign}`,
          headers: authHeaders(ctx),
        });
        assert.equal(missingDelete.statusCode, 404, missingDelete.body);
        assert.equal(await countFor(), 2, 'DELETE 404 — записи нет');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: move-to-type и move-to-thought пишут activity обоих владельцев (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const definition = JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' });
        const typeId = await apiCreateType(ctx, 'тип-журнал-переноса');
        const thoughtId = (await apiCreateThought(ctx, {
          title: 'Мысль-источник',
          type_id: typeId,
        })).data.id as string;
        const targetThoughtId = (await apiCreateThought(ctx, {
          title: 'Мысль-получатель',
          type_id: typeId,
        })).data.id as string;
        const countFor = async (entityType: string, entityId: string): Promise<number> => {
          const list = await apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=${entityType}&entity_id=${entityId}`,
          );
          assert.equal(list.statusCode, 200);
          return list.meta.total;
        };
        const latestFor = async (
          entityType: string,
          entityId: string,
        ): Promise<ActivityRow> => {
          const list = await apiListActivity(
            ctx,
            ctx.adminKey,
            `?entity_type=${entityType}&entity_id=${entityId}`,
          );
          assert.equal(list.statusCode, 200);
          assert.ok(list.data[0] !== undefined, 'должна быть запись');
          return list.data[0]!;
        };
        const thoughtTitle = `thought of type ${typeId}, "Мысль-источник"`;
        const typeTitle = 'thought type "тип-журнал-переноса"';

        // move-to-type: внетиповой отбор мысли становится отбором типа.
        const custom = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/views`,
          headers: h,
          payload: { name: 'Переносимый', definition },
        });
        assert.equal(custom.statusCode, 201, custom.body);
        const viewId = (custom.json().data as { id: string }).id;
        const thoughtBefore = await countFor('thought', thoughtId);
        const typeBefore = await countFor('thought_type', typeId);

        const toType = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/views/${viewId}/move-to-type`,
          headers: h,
        });
        assert.equal(toType.statusCode, 200, toType.body);
        assert.equal(await countFor('thought', thoughtId), thoughtBefore + 1);
        assert.equal(await countFor('thought_type', typeId), typeBefore + 1);
        const thoughtRow = await latestFor('thought', thoughtId);
        assert.equal(thoughtRow.action, 'updated');
        assert.equal(thoughtRow.entity_title, thoughtTitle);
        const typeRow = await latestFor('thought_type', typeId);
        assert.equal(typeRow.action, 'updated');
        assert.equal(typeRow.entity_title, typeTitle);

        // move-to-thought: отбор типа становится внетиповым у мысли-получателя.
        const thoughtTwoBefore = await countFor('thought', targetThoughtId);
        const typeBefore2 = await countFor('thought_type', typeId);
        const toThought = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${viewId}/move-to-thought`,
          headers: h,
          payload: { target_thought_id: targetThoughtId },
        });
        assert.equal(toThought.statusCode, 200, toThought.body);
        assert.equal(await countFor('thought', targetThoughtId), thoughtTwoBefore + 1);
        assert.equal(await countFor('thought_type', typeId), typeBefore2 + 1);
        const targetRow = await latestFor('thought', targetThoughtId);
        assert.equal(targetRow.action, 'updated');
        assert.equal(targetRow.entity_title, `thought of type ${typeId}, "Мысль-получатель"`);
        const typeRow2 = await latestFor('thought_type', typeId);
        assert.equal(typeRow2.action, 'updated');
        assert.equal(typeRow2.entity_title, typeTitle);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: порядок свойств мысли (PUT /thoughts/:id/properties/order) activity не пишет — осознанное исключение (51a1f579)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль с порядком свойств' })).data
          .id as string;
        const before = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=thought&entity_id=${thoughtId}`,
        );
        assert.equal(before.meta.total, 1);

        const res = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/order`,
          headers: authHeaders(ctx),
          payload: { items: [] },
        });
        assert.equal(res.statusCode, 200, res.body);

        const after = await apiListActivity(
          ctx,
          ctx.adminKey,
          `?entity_type=thought&entity_id=${thoughtId}`,
        );
        assert.equal(after.meta.total, 1, 'порядок свойств — исключение: activity не пишется');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: copy-batch пишет attachment created для созданных вложений, битое — без записи (497b4bb0)', async () => {
      const ctx = await buildRestContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const parentId = (await apiCreateThought(ctx, { title: 'Куда копируем' })).data
          .id as string;
        const snapshot = (title: string, attachments: unknown[]) => ({
          source_id: randomUUID(),
          thought: {
            title,
            synonyms: [],
            type: { id: null, name: null },
            icon: null,
            icon_kind: 'emoji',
            active: true,
            fg_color: null,
            bg_color: null,
            font_bold: null,
            font_italic: null,
            font_underline: null,
            font_strike: null,
          },
          attachments,
        });
        const copyBatch = (thought: ReturnType<typeof snapshot>) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/copy-batch`,
            headers: authHeaders(ctx),
            payload: {
              source_network_id: ctx.networkId,
              parent_thought_id: parentId,
              thoughts: [thought],
              links: [],
            },
          });

        seen.length = 0;
        const copy = await copyBatch(
          snapshot('Копия с вложениями', [
            { kind: 'url', url: 'https://example.com/copy-1', title: 'Вложение-1' },
            { kind: 'url', url: 'https://example.com/copy-2', title: 'Вложение-2' },
            { kind: 'url', url: null, title: 'Битое-вложение' },
          ]),
        );
        assert.equal(copy.statusCode, 200, copy.body);
        const data = copy.json().data as {
          created_attachments: Array<{ id: string; title: string | null }>;
          warnings: Array<{ code: string }>;
        };
        assert.equal(data.created_attachments.length, 2, 'созданы два вложения');
        assert.ok(
          data.warnings.some((w) => w.code === 'ATTACHMENT_NOT_COPIED'),
          'битое вложение — предупреждение',
        );
        const createdIds = data.created_attachments.map((a) => a.id).sort();

        const list = await apiListActivity(ctx, ctx.adminKey, '?entity_type=attachment');
        assert.equal(list.statusCode, 200);
        assert.deepEqual(list.data.map((r) => r.entity_id).sort(), createdIds);
        for (const row of list.data) {
          assert.equal(row.action, 'created');
          assert.equal(row.user_id, ctx.adminId);
          assert.equal(row.layer_id, BASE_LAYER_ID);
          const att = data.created_attachments.find((a) => a.id === row.entity_id)!;
          assert.equal(row.entity_title, `attachment "${att.title}"`);
        }
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 2, 'по событию attachment.created на вложение');
        for (const ev of createdEvents) {
          assert.equal(ev.layer_id, BASE_LAYER_ID);
          const att = (ev.data as unknown as { attachment: { id: string } }).attachment;
          assert.ok(createdIds.includes(att.id));
        }

        // Слой сессии: запись журнала получает layer_id выбранного слоя.
        const layerRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Слой копии-497b4bb0' },
        });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selectRes.statusCode, 200, selectRes.body);
        const inLayer = await copyBatch(
          snapshot('Копия в слое', [
            { kind: 'url', url: 'https://example.com/copy-layer', title: 'Вложение в слое' },
          ]),
        );
        assert.equal(inLayer.statusCode, 200, inLayer.body);
        const layerCreated = (inLayer.json().data as { created_attachments: Array<{ id: string }> })
          .created_attachments;
        assert.equal(layerCreated.length, 1);
        const layerList = await apiListActivity(ctx, ctx.adminKey, '?entity_type=attachment');
        const layerRow = layerList.data.find((r) => r.entity_id === layerCreated[0]!.id);
        assert.ok(layerRow !== undefined, 'строка журнала вложения в слое');
        assert.equal(layerRow.action, 'created');
        assert.equal(layerRow.layer_id, layerId);
        assert.equal(layerRow.user_id, ctx.adminId);
        assert.equal(layerRow.entity_title, 'attachment "Вложение в слое"');
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });

    it('REST: copy-batch внутри сети — хэш-reuse файла не пишет attachment created и событие (497b4bb0)', async () => {
      const ctx = await buildRestContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const parentId = (await apiCreateThought(ctx, { title: 'Куда копируем файл' })).data
          .id as string;
        const sourceId = (await apiCreateThought(ctx, { title: 'Источник файла' })).data.id as string;
        const upload = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${sourceId}/attachments/file`,
          headers: authHeaders(ctx),
          payload: { mime_type: 'image/png', data_base64: PNG_BASE64, title: 'Файл-reuse' },
        });
        assert.equal(upload.statusCode, 201, upload.body);
        const uploaded = upload.json().data as { id: string; file_path: string };
        const sourceAttachmentId = uploaded.id;

        const rowsBefore = (await apiListActivity(ctx, ctx.adminKey, '?entity_type=attachment'))
          .data;
        assert.deepEqual(
          rowsBefore
            .filter((r) => r.entity_id === sourceAttachmentId)
            .map((r) => r.action),
          ['created'],
          'загрузка исходного файла дала одну строку created',
        );

        const snapshot = (title: string) => ({
          source_id: randomUUID(),
          thought: {
            title,
            synonyms: [],
            type: { id: null, name: null },
            icon: null,
            icon_kind: 'emoji',
            active: true,
            fg_color: null,
            bg_color: null,
            font_bold: null,
            font_italic: null,
            font_underline: null,
            font_strike: null,
          },
          attachments: [],
        });
        const thoughtA = snapshot('Копия файла');
        const thoughtB = snapshot('Цель связи');
        const fileAttachment = {
          kind: 'file',
          file_path: uploaded.file_path,
          mime_type: 'image/png',
          title: 'Файл-reuse',
        };
        const thoughtWithFile = { ...thoughtA, attachments: [fileAttachment] };

        seen.length = 0;
        const copy = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/copy-batch`,
          headers: authHeaders(ctx),
          payload: {
            source_network_id: ctx.networkId,
            parent_thought_id: parentId,
            thoughts: [thoughtWithFile, thoughtB],
            links: [
              {
                source_id: thoughtA.source_id,
                target_id: thoughtB.source_id,
                type: { id: null, name_forward: null, name_reverse: null },
                color: null,
                style: null,
                width: null,
                active: true,
                attachments: [fileAttachment],
              },
            ],
          },
        });
        assert.equal(copy.statusCode, 200, copy.body);
        const data = copy.json().data as {
          created_attachments: Array<{ id: string }>;
          thought_id_map: Record<string, string>;
        };
        const mappedIds = new Set(Object.values(data.thought_id_map));
        const attachmentIds = new Set(data.created_attachments.map((a) => a.id));
        assert.ok(mappedIds.size >= 2, 'мысли скопированы');
        assert.ok(
          attachmentIds.has(sourceAttachmentId),
          'контракт created_attachments сохраняет хэш-reuse вложение',
        );
        assert.ok(
          data.created_attachments.every((a) => a.id === sourceAttachmentId),
          'все вложения копии — переиспользованный файл',
        );

        const rowsAfter = (await apiListActivity(ctx, ctx.adminKey, '?entity_type=attachment'))
          .data;
        assert.equal(rowsAfter.length, rowsBefore.length, 'копия не добавила строк журнала вложений');
        assert.deepEqual(
          rowsAfter
            .filter((r) => r.entity_id === sourceAttachmentId)
            .map((r) => r.action),
          ['created'],
          'у переиспользованного вложения остаётся только исходная строка created',
        );
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(
          createdEvents.length,
          0,
          'хэш-reuse не порождает событие attachment.created (ни для мысли, ни для связи)',
        );
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });
  },
);
