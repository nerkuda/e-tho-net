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
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createLink } from '../src/domain/link-service.js';
import {
  createNetworkProperty,
  createTypeProperty,
  setPropertyValue,
} from '../src/domain/property-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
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

/** Второй участник сети для MCP-контекста (отдельный ключ и пользователь). */
async function addMcpMember(
  ctx: McpTestContext,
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

    it('каскад ontology.delete property force (основа): захваченная мысль со значением — LOCKED, значение и свойство целы', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(ndb, { name: 'вес-каскад', value_type: 'number' }, ctx.adminId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const t = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T-значение' })).id;
          setPropertyValue(ndb, 'thought', t, 'вес-каскад', 5, ctx.adminId);
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: t,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const res = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id, force: true },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM properties_v WHERE id = ?').get(prop.id) !== undefined,
              'свойство не удалено',
            );
            assert.equal(
              (
                ndb
                  .prepare('SELECT COUNT(*) AS c FROM property_values_v WHERE property_id = ? AND owner_id = ?')
                  .get(prop.id, t) as { c: number }
              ).c,
              1,
              'значение на захваченной мысли не удалено',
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

    it('каскад ontology.delete property force (основа): захваченный тип с привязкой — LOCKED, привязка и свойство целы', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(ndb, { name: 'ранг-каскад', value_type: 'number' }, ctx.adminId);
        const tt = createThoughtType(ndb, { name: 'Тип-каскад-свойства' }, ctx.adminId);
        const binding = createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          { key: 'ранг-каскад', value_type: 'number' },
          ctx.adminId,
        );
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'thought_type',
            entity_id: tt.id,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const res = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id, force: true },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM type_properties_v WHERE id = ?').get(binding.id) !== undefined,
              'привязка захваченного типа не удалена',
            );
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM properties_v WHERE id = ?').get(prop.id) !== undefined,
              'свойство не удалено',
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

    it('каскад ontology.delete property force (рабочий слой): захваченная мысль со значением — LOCKED, слой не тронут', async () => {
      const ctx = await buildMcpContext();
      try {
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await callOp(admin.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой-свойства',
          });
          assert.equal(created.isError, undefined, toolText(created));
          const layer = toolJson<{ id: string }>(created);
          const sel = await admin.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layer.id },
          });
          assert.equal(sel.isError, undefined, toolText(sel));
          const written = await admin.client.callTool({
            name: 'etn.ontology.write',
            arguments: {
              network_id: ctx.networkId,
              properties: [{ ref: 'p', name: 'вес-слой', value_type: 'number' }],
            },
          });
          assert.equal(written.isError, undefined, toolText(written));
          const propId = toolJson<{ properties: { id: string }[] }>(written).properties[0]!.id;
          const t = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T-слой' })).id;
          const setRes = await admin.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ thought_id: t, properties: { 'вес-слой': 7 } }],
            },
          });
          assert.equal(setRes.isError, undefined, toolText(setRes));
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: t,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const bobSel = await bob.client.callTool({
              name: 'etn.layers.select',
              arguments: { network_id: ctx.networkId, layer_id: layer.id },
            });
            assert.equal(bobSel.isError, undefined, toolText(bobSel));
            const res = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: propId, force: true },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
            const valueRow = ndb
              .prepare('SELECT deleted FROM property_values WHERE property_id = ? AND layer_id = ?')
              .get(propId, layer.id) as { deleted: number } | undefined;
            assert.ok(valueRow !== undefined, 'значение слоя не удалено');
            assert.equal(valueRow.deleted, 0, 'значение слоя не помечено надгробием');
            const propRow = ndb
              .prepare('SELECT deleted FROM properties WHERE id = ? AND layer_id = ?')
              .get(propId, layer.id) as { deleted: number } | undefined;
            assert.ok(propRow !== undefined && propRow.deleted === 0, 'свойство слоя не удалено');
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

    it('ontology.delete без force: захваченное свойство со значением — LOCKED до pre-check использования', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(
          ndb,
          { name: 'вес-порядок', value_type: 'number' },
          ctx.adminId,
        );
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const t = (
            await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T-порядок' })
          ).id;
          setPropertyValue(ndb, 'thought', t, 'вес-порядок', 5, ctx.adminId);
          const bob = await addMcpMember(ctx);
          try {
            // Без захвата — прежний отказ по использованию (VALIDATION_ERROR).
            const before = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id },
              true,
            );
            assert.notEqual(before.isError, undefined, 'ожидался отказ in use');
            const beforeErr = errorOf(toolText(before));
            assert.equal(beforeErr.code, 'VALIDATION_ERROR');
            assert.equal(beforeErr.details.property_values_count, 1);

            // Чужой захват свойства — LOCKED с держателем, а не VALIDATION_ERROR.
            const acq = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'property',
              entity_id: prop.id,
            });
            assert.equal(acq.isError, undefined, toolText(acq));
            const locked = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id },
              true,
            );
            assert.notEqual(locked.isError, undefined, 'ожидалась ошибка LOCKED');
            const lockedErr = errorOf(toolText(locked));
            assert.equal(lockedErr.code, 'LOCKED');
            assert.equal(
              (lockedErr.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
              'LOCKED обязан указать держателя',
            );

            // Свой захват не блокирует — доходит до прежнего отказа in use.
            const own = await callOp(
              admin.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id },
              true,
            );
            assert.notEqual(own.isError, undefined, 'ожидался отказ in use');
            assert.equal(errorOf(toolText(own)).code, 'VALIDATION_ERROR');

            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM properties_v WHERE id = ?').get(prop.id) !== undefined,
              'свойство не удалено',
            );
            assert.equal(
              (
                ndb
                  .prepare(
                    'SELECT COUNT(*) AS c FROM property_values_v WHERE property_id = ? AND owner_id = ?',
                  )
                  .get(prop.id, t) as { c: number }
              ).c,
              1,
              'значение не удалено',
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

    it('ontology.delete без force: захваченный тип мысли — LOCKED до pre-check использования', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const tt = createThoughtType(ndb, { name: 'Тип-порядок-удаления' }, ctx.adminId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          await createThoughtViaWrite(admin.client, ctx.networkId, {
            title: 'Мысль типа-порядка',
            type_id: tt.id,
          });
          const bob = await addMcpMember(ctx);
          try {
            const before = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'thought_type', id: tt.id },
              true,
            );
            assert.notEqual(before.isError, undefined, 'ожидался отказ in use');
            const beforeErr = errorOf(toolText(before));
            assert.equal(beforeErr.code, 'VALIDATION_ERROR');
            assert.ok((beforeErr.details.thoughts_count as number) >= 1);

            const acq = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'thought_type',
              entity_id: tt.id,
            });
            assert.equal(acq.isError, undefined, toolText(acq));
            const locked = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'thought_type', id: tt.id },
              true,
            );
            assert.notEqual(locked.isError, undefined, 'ожидалась ошибка LOCKED');
            const lockedErr = errorOf(toolText(locked));
            assert.equal(lockedErr.code, 'LOCKED');
            assert.equal(
              (lockedErr.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
              'LOCKED обязан указать держателя',
            );

            const own = await callOp(
              admin.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'thought_type', id: tt.id },
              true,
            );
            assert.notEqual(own.isError, undefined, 'ожидался отказ in use');
            assert.equal(errorOf(toolText(own)).code, 'VALIDATION_ERROR');
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM thought_types_v WHERE id = ?').get(tt.id) !== undefined,
              'тип не удалён',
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

    it('ontology.delete без force: захваченный тип связи — LOCKED до pre-check использования', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'связь-порядок',
            value_type: 'link',
            name_forward: 'Порядок-вперёд',
            name_reverse: 'Порядок-назад',
          },
          ctx.adminId,
        );
        const propRow = ndb
          .prepare('SELECT config FROM properties_v WHERE id = ?')
          .get(prop.id) as { config: string };
        const linkTypeId = (JSON.parse(propRow.config) as { link_type_id: string }).link_type_id;
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const src = (
            await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'Связь-источник' })
          ).id;
          const dst = (
            await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'Связь-цель' })
          ).id;
          createLink(ndb, { source_id: src, target_id: dst, type_id: linkTypeId }, ctx.adminId);
          const bob = await addMcpMember(ctx);
          try {
            const before = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'link_type', id: linkTypeId },
              true,
            );
            assert.notEqual(before.isError, undefined, 'ожидался отказ in use');
            assert.equal(errorOf(toolText(before)).code, 'VALIDATION_ERROR');

            const acq = await callOp(admin.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'link_type',
              entity_id: linkTypeId,
            });
            assert.equal(acq.isError, undefined, toolText(acq));
            const locked = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'link_type', id: linkTypeId },
              true,
            );
            assert.notEqual(locked.isError, undefined, 'ожидалась ошибка LOCKED');
            const lockedErr = errorOf(toolText(locked));
            assert.equal(lockedErr.code, 'LOCKED');
            assert.equal(
              (lockedErr.details.holder as { user_id?: string } | undefined)?.user_id,
              ctx.adminId,
              'LOCKED обязан указать держателя',
            );

            const own = await callOp(
              admin.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'link_type', id: linkTypeId },
              true,
            );
            assert.notEqual(own.isError, undefined, 'ожидался отказ in use');
            assert.equal(errorOf(toolText(own)).code, 'VALIDATION_ERROR');
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM link_types_v WHERE id = ?').get(linkTypeId) !==
                undefined,
              'тип связи не удалён',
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
