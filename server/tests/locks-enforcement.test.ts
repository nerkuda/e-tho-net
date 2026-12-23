/**
 * Регрессионные тесты ошибки 7f333e76: захват (`object_locks`, требование
 * f8d55c19) обязан проверяться в начале мутирующих доменных сервисов — для
 * связей, типов мысли/связи, свойств (реестр, привязки, значения) и вложений —
 * до проверки версии; свой захват не блокирует.
 *
 * Проверки идут через продуктовые пути (REST и MCP) на изолированных
 * временных БД. Именованные представления и слои в объём не входят: захват
 * для них спецификацией не предусмотрен (см. отчёт к карточке 7f333e76).
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createAttachmentFile } from '../src/domain/attachment-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createNetworkProperty } from '../src/domain/property-service.js';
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
  assert.equal(res.statusCode, 200);
  return res.data.id as string;
}

/** Второй участник сети (не-администратор, член сети). */
function addMember(ctx: RestTestContext): { userId: string; key: string } {
  const member = createPlainUser(ctx);
  ctx.sys.addNetworkMember(ctx.networkId, member.userId, 'member', ctx.adminId);
  return member;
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

async function createThought(ctx: RestTestContext, key: string, title: string): Promise<string> {
  const res = await api(ctx, key, 'POST', '/thoughts', { title });
  assert.equal(res.statusCode, 201, JSON.stringify(res.raw));
  return res.data.id as string;
}

async function createThoughtType(ctx: RestTestContext, key: string, name: string): Promise<{ id: string; version: number }> {
  const res = await api(ctx, key, 'POST', '/thought-types', { name });
  assert.equal(res.statusCode, 201, JSON.stringify(res.raw));
  return { id: res.data.id as string, version: res.data.version as number };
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
  'захват (LOCKED) — связи, типы, свойства, вложения (ошибка 7f333e76)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('связь: чужой захват связи и мысли-конца — LOCKED до версии; свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const source = await createThought(ctx, ctx.adminKey, 'Источник');
        const target = await createThought(ctx, ctx.adminKey, 'Цель');
        const link = createLink(
          ctx.ndb,
          { source_id: source, target_id: target, type_id: null },
          ctx.adminId,
        );

        // A захватывает саму связь.
        await lock(ctx, ctx.adminKey, 'link', link.id);

        // B с устаревшей версией: захват проверяется раньше версии.
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/links/${link.id}`, { color: '#ff0000' }, { 'If-Match': '99' }),
          ctx.adminId,
        );
        // B с актуальной версией — тоже LOCKED.
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/links/${link.id}`, { color: '#ff0000' }),
          ctx.adminId,
        );
        // Состояние не изменилось.
        const stored = ctx.ndb
          .prepare('SELECT color, version FROM links_v WHERE id = ?')
          .get(link.id) as { color: string | null; version: number };
        assert.equal(stored.color, null);
        assert.equal(stored.version, 1);

        // Свой захват не блокирует.
        const own = await api(ctx, ctx.adminKey, 'PATCH', `/links/${link.id}`, { color: '#00ff00' });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));

        // Снимаем захват связи; A захватывает мысль-цель.
        const locked = ctx.ndb.prepare('SELECT id FROM object_locks WHERE entity_type = ? AND entity_id = ?').get('link', link.id) as { id: string };
        assert.equal((await api(ctx, ctx.adminKey, 'DELETE', `/locks/${locked.id}`)).statusCode, 204);
        await lock(ctx, ctx.adminKey, 'thought', target);

        // Правка связи под чужим захватом конца — LOCKED (связь с захваченной мыслью).
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/links/${link.id}`, { color: '#0000ff' }),
          ctx.adminId,
        );
        // Создание связи с захваченной мыслью (через свойство-связь «Потомки») — LOCKED.
        const extra = await createThought(ctx, ctx.adminKey, 'Третий');
        assert.throws(
          () => createLink(ctx.ndb, { source_id: extra, target_id: target, type_id: null }, bob.userId),
          (err: unknown) => (err as { code?: string }).code === 'LOCKED',
          'createLink обязан отвергать ребро к захваченной мысли',
        );
        expectLocked(
          await api(ctx, bob.key, 'PUT', `/thoughts/${extra}/properties/${encodeURIComponent('Потомки')}`, {
            value: [target],
          }),
          ctx.adminId,
        );
        const edgeCount = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM links_v WHERE source_id = ? AND target_id = ?')
            .get(extra, target) as { c: number }
        ).c;
        assert.equal(edgeCount, 0, 'ребро к захваченной мысли не создано');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тип мысли: чужой захват — LOCKED до версии (PATCH, DELETE); свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const type = await createThoughtType(ctx, ctx.adminKey, 'Тип для захвата');
        await lock(ctx, ctx.adminKey, 'thought_type', type.id);

        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/thought-types/${type.id}`, { description: 'B' }, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/thought-types/${type.id}`, { description: 'B' }, { 'If-Match': String(type.version) }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${type.id}`, undefined, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${type.id}`, undefined, { 'If-Match': String(type.version) }),
          ctx.adminId,
        );
        // Тип на месте.
        const still = await api(ctx, bob.key, 'GET', `/thought-types/${type.id}`);
        assert.equal(still.statusCode, 200);

        // Свой захват не блокирует.
        const own = await api(ctx, ctx.adminKey, 'PATCH', `/thought-types/${type.id}`, { description: 'A' });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тип связи: чужой захват — LOCKED (PATCH); свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const type = createLinkType(
          ctx.ndb,
          { name_forward: 'ведёт', name_reverse: 'ведут' },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'link_type', type.id);

        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/link-types/${type.id}`, { color: '#123456' }, { 'If-Match': '99' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/link-types/${type.id}`, { color: '#123456' }, { 'If-Match': String(type.version) }),
          ctx.adminId,
        );
        const stored = ctx.ndb
          .prepare('SELECT color, version FROM link_types_v WHERE id = ?')
          .get(type.id) as { color: string | null; version: number };
        assert.equal(stored.color, null);
        assert.equal(stored.version, type.version);

        const own = await api(ctx, ctx.adminKey, 'PATCH', `/link-types/${type.id}`, { color: '#abcdef' });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('свойство реестра: чужой захват — LOCKED (PATCH, DELETE); свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const prop = await createProperty(ctx, ctx.adminKey, { name: 'вес', value_type: 'number' });
        await lock(ctx, ctx.adminKey, 'property', prop.id);

        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/properties/${prop.id}`, { description: 'B' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/properties/${prop.id}`),
          ctx.adminId,
        );
        const still = await api(ctx, bob.key, 'GET', `/properties/${prop.id}`);
        assert.equal(still.statusCode, 200);
        assert.equal(still.data.description, null);

        const own = await api(ctx, ctx.adminKey, 'PATCH', `/properties/${prop.id}`, { description: 'A' });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('значение свойства и привязка типа: чужой захват владельца — LOCKED', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'Владелец значения');
        const prop = await createProperty(ctx, ctx.adminKey, { name: 'вес', value_type: 'number' });

        await lock(ctx, ctx.adminKey, 'thought', thought);
        expectLocked(
          await api(ctx, bob.key, 'PUT', `/thoughts/${thought}/properties/${prop.name}`, { value: 7 }),
          ctx.adminId,
        );
        const stored = ctx.ndb
          .prepare("SELECT COUNT(*) AS c FROM property_values_v WHERE owner_type = 'thought' AND owner_id = ?")
          .get(thought) as { c: number };
        assert.equal(stored.c, 0);

        const type = await createThoughtType(ctx, ctx.adminKey, 'Тип с привязкой');
        await lock(ctx, ctx.adminKey, 'thought_type', type.id);
        expectLocked(
          await api(ctx, bob.key, 'POST', `/thought-types/${type.id}/properties`, {
            property_id: prop.id,
            required: false,
          }),
          ctx.adminId,
        );
        const bindings = ctx.ndb
          .prepare("SELECT COUNT(*) AS c FROM type_properties_v WHERE owner_type = 'thought_type' AND owner_id = ?")
          .get(type.id) as { c: number };
        assert.equal(bindings.c, 0);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('вложение: чужой захват вложения и мысли-владельца — LOCKED; свой захват проходит', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const thought = await createThought(ctx, ctx.adminKey, 'Владелец вложения');
        const file = createAttachmentFile(
          ctx.ndb,
          'thought',
          thought,
          {
            title: 'doc',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('# hi').toString('base64'),
          },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'attachment', file.id);

        expectLocked(
          await api(ctx, bob.key, 'PATCH', `/attachments/${file.id}`, { title: 'B' }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'PUT', `/attachments/${file.id}/content`, {
            data_base64: Buffer.from('# changed').toString('base64'),
          }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/attachments/${file.id}/owners`, {
            owner_type: 'thought',
            owner_id: thought,
          }),
          ctx.adminId,
        );
        const row = ctx.ndb
          .prepare('SELECT title FROM attachments_v WHERE id = ?')
          .get(file.id) as { title: string | null };
        assert.equal(row.title, 'doc');
        const content = (
          ctx.ndb.prepare('SELECT file_path FROM attachments_v WHERE id = ?').get(file.id) as {
            file_path: string;
          }
        ).file_path;
        const { readFileSync } = await import('node:fs');
        assert.equal(readFileSync(content, 'utf8'), '# hi');

        // Свой захват не блокирует.
        const own = await api(ctx, ctx.adminKey, 'PATCH', `/attachments/${file.id}`, { title: 'A' });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));

        // Создание вложения на захваченной мысли — LOCKED (до записи файла).
        await lock(ctx, ctx.adminKey, 'thought', thought);
        expectLocked(
          await api(ctx, bob.key, 'POST', `/thoughts/${thought}/attachments/file`, {
            mime_type: 'text/plain',
            data_base64: Buffer.from('new').toString('base64'),
          }),
          ctx.adminId,
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP: links.delete под чужим захватом связи — LOCKED', async () => {
      const ctx = await buildMcpContext();
      try {
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thoughtId = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T' })).id;
          const thoughtId2 = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'T2' })).id;
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          const link = createLink(
            ndb,
            { source_id: thoughtId, target_id: thoughtId2, type_id: null },
            ctx.adminId,
          );

          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'link',
            entity_id: link.id,
          });
          assert.equal(acq.isError, undefined, toolText(acq));

          // Второй участник сети.
          const bobId = randomUUID();
          ctx.sys.createUser({ id: bobId, username: 'bob', displayName: null });
          const gen = generateApiKey();
          ctx.sys.createApiKey({
            id: randomUUID(),
            userId: bobId,
            label: 'bob',
            keyHash: hashApiKey(gen.key),
            keyPrefix: gen.keyPrefix,
          });
          ctx.sys.addNetworkMember(ctx.networkId, bobId, 'member', ctx.adminId);
          const bob: McpClientHandle = await connectMcpClient(ctx, gen.key);
          try {
            const res = await callOp(
              bob.client,
              'links.delete',
              { network_id: ctx.networkId, link_id: link.id },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            const still = ndb.prepare('SELECT 1 FROM links_v WHERE id = ?').get(link.id);
            assert.ok(still !== undefined, 'связь не удалена');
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

    it('P1/P2: POST /thoughts с parent_id и create_link на захваченную мысль — LOCKED, ребро не создано', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const parent = await createThought(ctx, ctx.adminKey, 'Захваченный родитель');
        await lock(ctx, ctx.adminKey, 'thought', parent);

        expectLocked(
          await api(ctx, bob.key, 'POST', '/thoughts', { title: 'Ребёнок 1', parent_id: parent }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'POST', '/thoughts', {
            title: 'Ребёнок 2',
            create_link: { target_thought_id: parent, direction: 'parent' },
          }),
          ctx.adminId,
        );
        const links = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM links_v WHERE source_id = ? OR target_id = ?')
            .get(parent, parent) as { c: number }
        ).c;
        assert.equal(links, 0, 'ребро к захваченной мысли не создано');
        const children = (
          ctx.ndb
            .prepare("SELECT COUNT(*) AS c FROM thoughts_v WHERE title IN ('Ребёнок 1', 'Ребёнок 2')")
            .get() as { c: number }
        ).c;
        assert.equal(children, 0, 'новые мысли откатились вместе с ребром');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('P1/P2 MCP: etn.thoughts.write с «Родители» на захваченную мысль — LOCKED, ребро не создано', async () => {
      const ctx = await buildMcpContext();
      try {
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const parent = (await createThoughtViaWrite(admin.client, ctx.networkId, { title: 'P' }))
            .id;
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'thought',
            entity_id: parent,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const res = await bob.client.callTool({
              name: 'etn.thoughts.write',
              arguments: {
                network_id: ctx.networkId,
                thoughts: [
                  {
                    ref: 'c',
                    thought: { title: 'Ребёнок MCP' },
                    properties: { Родители: [parent] },
                  },
                ],
              },
            });
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
            const links = (
              ndb
                .prepare('SELECT COUNT(*) AS c FROM links_v WHERE source_id = ? OR target_id = ?')
                .get(parent, parent) as { c: number }
            ).c;
            assert.equal(links, 0, 'ребро к захваченной мысли не создано');
            const created = (
              ndb
                .prepare("SELECT COUNT(*) AS c FROM thoughts_v WHERE title = 'Ребёнок MCP'")
                .get() as { c: number }
            ).c;
            assert.equal(created, 0, 'новая мысль откатилась вместе с ребром');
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

    it('P3 MCP: ontology.delete property (скаляр) под чужим захватом — LOCKED, свойство на месте', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(ndb, { name: 'вес', value_type: 'number' }, ctx.adminId);
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'property',
            entity_id: prop.id,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const res = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'property', id: prop.id },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            const still = ndb.prepare('SELECT 1 AS x FROM properties_v WHERE id = ?').get(prop.id);
            assert.ok(still !== undefined, 'свойство не удалено');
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

    it('поддерево типа мысли: захваченный потомок — LOCKED до версии (force=1, актуальная и устаревшая If-Match)', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const parentRes = await api(ctx, ctx.adminKey, 'POST', '/thought-types', {
          name: 'Родитель захвата',
        });
        assert.equal(parentRes.statusCode, 201, JSON.stringify(parentRes.raw));
        const parent = parentRes.data.id as string;
        const childRes = await api(ctx, ctx.adminKey, 'POST', '/thought-types', {
          name: 'Потомок захвата',
          parent_id: parent,
        });
        assert.equal(childRes.statusCode, 201, JSON.stringify(childRes.raw));
        const child = childRes.data.id as string;
        await lock(ctx, ctx.adminKey, 'thought_type', child);

        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${parent}?force=1`, undefined, {
            'If-Match': '99',
          }),
          ctx.adminId,
        );
        expectLocked(
          await api(ctx, bob.key, 'DELETE', `/thought-types/${parent}?force=1`, undefined, {
            'If-Match': String(parentRes.data.version),
          }),
          ctx.adminId,
        );
        assert.equal((await api(ctx, bob.key, 'GET', `/thought-types/${parent}`)).statusCode, 200);
        assert.equal((await api(ctx, bob.key, 'GET', `/thought-types/${child}`)).statusCode, 200);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('M14: deleteLinkType под чужим захватом — MCP ontology.delete link_type LOCKED, тип на месте', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const lt = createLinkType(
          ndb,
          { name_forward: 'ведёт', name_reverse: 'ведут' },
          ctx.adminId,
        );
        const admin = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const acq = await callOp(admin.client, 'locks.acquire', {
            network_id: ctx.networkId,
            entity_type: 'link_type',
            entity_id: lt.id,
          });
          assert.equal(acq.isError, undefined, toolText(acq));
          const bob = await addMcpMember(ctx);
          try {
            const res = await callOp(
              bob.client,
              'ontology.delete',
              { network_id: ctx.networkId, kind: 'link_type', id: lt.id },
              true,
            );
            assert.notEqual(res.isError, undefined, 'ожидалась ошибка LOCKED');
            assert.match(toolText(res), /ETN error \[LOCKED\]/);
            assert.ok(
              ndb.prepare('SELECT 1 AS x FROM link_types_v WHERE id = ?').get(lt.id) !== undefined,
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

    it('M16: addOwners (POST /attachments/:id/owners) под чужим захватом вложения — LOCKED', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const owner = await createThought(ctx, ctx.adminKey, 'Владелец 1');
        const other = await createThought(ctx, ctx.adminKey, 'Владелец 2');
        const file = createAttachmentFile(
          ctx.ndb,
          'thought',
          owner,
          {
            title: 'doc',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('# hi').toString('base64'),
          },
          ctx.adminId,
        );
        await lock(ctx, ctx.adminKey, 'attachment', file.id);
        expectLocked(
          await api(ctx, bob.key, 'POST', `/attachments/${file.id}/owners`, {
            owner_type: 'thought',
            owner_ids: [other],
          }),
          ctx.adminId,
        );
        const owners = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM attachment_owners_v WHERE attachment_id = ?')
            .get(file.id) as { c: number }
        ).c;
        assert.equal(owners, 1, 'владелец не добавлен');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('остаток 4ba7e788: PUT /thoughts/:id/properties/order под чужим захватом мысли — LOCKED, порядок не изменён', async () => {
      const ctx = await buildRestContext();
      try {
        const bob = addMember(ctx);
        const prop = await createProperty(ctx, ctx.adminKey, {
          name: 'порядок-свойство',
          value_type: 'text',
        });
        const t = await createThought(ctx, ctx.adminKey, 'T-порядок');
        const put = await api(
          ctx,
          ctx.adminKey,
          'PUT',
          `/thoughts/${t}/properties/${encodeURIComponent(prop.name)}`,
          { value: 'x' },
        );
        assert.equal(put.statusCode, 200, JSON.stringify(put.raw));
        await lock(ctx, ctx.adminKey, 'thought', t);

        expectLocked(
          await api(ctx, bob.key, 'PUT', `/thoughts/${t}/properties/order`, {
            items: [{ property_id: prop.id, position: 0 }],
          }),
          ctx.adminId,
        );
        // Пустой набор — тоже запись порядка: захват проверяется до валидации.
        expectLocked(
          await api(ctx, bob.key, 'PUT', `/thoughts/${t}/properties/order`, { items: [] }),
          ctx.adminId,
        );
        const rows = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM thought_property_order_v WHERE thought_id = ?')
            .get(t) as { c: number }
        ).c;
        assert.equal(rows, 0, 'порядок захваченной мысли не изменён');

        // Свой захват проходит.
        const own = await api(ctx, ctx.adminKey, 'PUT', `/thoughts/${t}/properties/order`, {
          items: [{ property_id: prop.id, position: 0 }],
        });
        assert.equal(own.statusCode, 200, JSON.stringify(own.raw));
        const stored = ctx.ndb
          .prepare(
            'SELECT position FROM thought_property_order_v WHERE thought_id = ? AND property_id = ?',
          )
          .get(t, prop.id) as { position: number } | undefined;
        assert.ok(stored !== undefined, 'порядок записан владельцем захвата');
        assert.equal(stored.position, 0);
      } finally {
        await closeRestContext(ctx);
      }
    });

  },
);
