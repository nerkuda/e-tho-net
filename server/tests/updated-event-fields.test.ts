/**
 * Поля последней правки в событиях `thought.updated` / `link.updated`
 * (0.17.3, ошибка 046cd76a).
 *
 * Решение заказчика: события `thought.updated` и `link.updated` дополнительно
 * несут `updated_at` (ISO-8601 UTC), `updated_at_ms` (Unix-миллисекунды) и
 * `updated_by` (id последнего редактора) — те же поля и значения, что в DTO
 * сущности и теле REST-ответа этой же записи. Тесты покрывают каждый эмиттер:
 * REST-маршруты мыслей и связей, изменения значений свойств, композицию
 * батч-записи `etn.thoughts.write`, общие групповые операции и операции MCP
 * (`thoughts.trash`, `links.restore`, `links.delete`, `links.invert`,
 * `properties.remove`). События читаются из `event_log` (как они сохраняются
 * журналом), поэтому проверяется и отсутствие потерь полей при записи.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  EtnError,
  type Layer,
  type Link,
  type McpThoughtWriteParams,
  type Thought,
} from '@etn/shared';

import {
  createInMemoryNetworkDb,
  openNetworkDb,
  type NetworkDb,
} from '../src/db/network-db.js';
import type { SystemDb } from '../src/db/system-db.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import {
  createNetworkProperty,
  getLinkPropertyValues,
  setPropertyValue,
} from '../src/domain/property-service.js';
import { createThought, getThought } from '../src/domain/thought-service.js';
import { composeThoughtsWrite } from '../src/domain/write-ops.js';
import { linkUpdatedData, thoughtUpdatedData } from '../src/realtime/updated-event.js';
import { runWriteCore } from '../src/domain/write-wrapper.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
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
  type McpTestContext,
} from './mcp-helpers.js';

const USER = 'test-user';
const LAYER_A = '12121212-1212-4121-8121-121212121212';

/** Поля DTO, которые событие обновления обязано повторить. */
interface UpdatedDto {
  updated_at: string;
  updated_at_ms?: number;
  updated_by?: string;
}

/** Структурный минимум для чтения журнала событий из любого тест-контекста. */
interface EventLogCtx {
  sys: SystemDb;
  networkId: string;
}

/** События из `event_log` после курсора. */
function eventsAfter(
  ctx: EventLogCtx,
  cursor: number,
): Array<{ seq: number; type: string; data: Record<string, unknown> }> {
  return ctx.sys
    .readEventsAfter(ctx.networkId, cursor, 200)
    .map((event) => ({ seq: event.seq, type: event.type, data: event.data as Record<string, unknown> }));
}

/** Номер последнего события сети — точка отсчёта для выборки новых. */
function eventCursor(ctx: EventLogCtx): number {
  return ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;
}

/** События указанного типа после курсора (ожидается ровно одно). */
function singleEvent(
  ctx: EventLogCtx,
  cursor: number,
  type: 'thought.updated' | 'link.updated',
): Record<string, unknown> {
  const events = eventsAfter(ctx, cursor).filter((event) => event.type === type);
  assert.equal(events.length, 1, `${type}: ожидалось ровно одно событие`);
  return events[0]!.data;
}

/** Три поля события обязаны быть заполнены и равны полям DTO сущности. */
function assertUpdatedEvent(
  data: Record<string, unknown>,
  dto: UpdatedDto,
  label: string,
): void {
  assert.equal(typeof data.updated_at, 'string', `${label}: updated_at — ISO-строка`);
  assert.equal(data.updated_at, dto.updated_at, `${label}: updated_at равен DTO`);
  assert.equal(typeof data.updated_at_ms, 'number', `${label}: updated_at_ms — число`);
  assert.equal(data.updated_at_ms, dto.updated_at_ms, `${label}: updated_at_ms равен DTO`);
  assert.equal(typeof data.updated_by, 'string', `${label}: updated_by — строка`);
  assert.equal(data.updated_by, dto.updated_by, `${label}: updated_by равен DTO`);
}

/** Один пользовательский слой A (ребёнок основы). */
function insertLayer(ndb: NetworkDb, id = LAYER_A): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
    )
    .run(id, BASE_LAYER_ID, now, now);
}

/** Создать мысль через REST и вернуть DTO ответа. */
async function createThoughtRest(ctx: RestTestContext, title: string): Promise<Thought> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload: { title },
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().data as Thought;
}

/** URL значения свойства мысли в REST. */
function thoughtPropertyUrl(ctx: RestTestContext, thoughtId: string, key: string): string {
  return `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(key)}`;
}

/** Прочитать DTO связи через REST GET (в текущем контексте запроса). */
async function getLinkRest(ctx: RestTestContext, linkId: string): Promise<Link> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/networks/${ctx.networkId}/links/${linkId}`,
    headers: authHeaders(ctx),
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().data as Link;
}

/**
 * Свойство-связь + мысль-владелец + две цели; одна цель уже записана.
 * Возвращает id созданного ребра в основе.
 */
function seedLinkProperty(
  ndb: NetworkDb,
  actor: string,
  name: string,
): { ownerId: string; t1Id: string; t2Id: string; key: string; linkTypeId: string; linkId: string } {
  const property = createNetworkProperty(
    ndb,
    {
      name,
      value_type: 'link',
      name_forward: name,
      name_reverse: `${name}-обратно`,
    },
    actor,
  );
  const owner = createThought(ndb, { title: `Владелец ${name}` }, actor);
  const t1 = createThought(ndb, { title: `Цель 1 ${name}` }, actor);
  const t2 = createThought(ndb, { title: `Цель 2 ${name}` }, actor);
  setPropertyValue(ndb, 'thought', owner.id, property.name, [t1.id], actor);
  const linkTypeId = (property.config?.link_type_id ?? '') as string;
  const linkId = getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out').find(
    (value) => value.target_id === t1.id,
  )?.link_id;
  assert.ok(linkId !== undefined, `ребро свойства ${name} создано`);
  return {
    ownerId: owner.id,
    t1Id: t1.id,
    t2Id: t2.id,
    key: property.name,
    linkTypeId,
    linkId,
  };
}

/** Полный DTO мысли через MCP `etn.thoughts.get { view: "full" }`. */
async function getThoughtMcp(
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  ctx: McpTestContext,
  thoughtId: string,
): Promise<Thought> {
  const card = await client.callTool({
    name: 'etn.thoughts.get',
    arguments: { network_id: ctx.networkId, thought_id: thoughtId, view: 'full' },
  });
  assert.equal(card.isError, undefined, toolText(card));
  return toolJson<Thought>(card);
}

/** Переключить MCP-сессию в свежий рабочий слой и вернуть его. */
async function createAndSelectLayer(
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  ctx: McpTestContext,
  title: string,
): Promise<Layer> {
  const created = await callOp(client, 'layers.create', {
    network_id: ctx.networkId,
    title,
  });
  assert.equal(created.isError, undefined, toolText(created));
  const layer = toolJson<Layer>(created);
  const selected = await client.callTool({
    name: 'etn.layers.select',
    arguments: { network_id: ctx.networkId, layer_id: layer.id },
  });
  assert.equal(selected.isError, undefined, toolText(selected));
  return layer;
}

describe(
  'события обновления несут updated_at, updated_at_ms и updated_by (046cd76a)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST PATCH /thoughts/:id — поля равны DTO ответа и сохранены в event_log', async () => {
      const ctx = await buildRestContext();
      try {
        const created = await createThoughtRest(ctx, 'Мысль до правки');
        const cursor = eventCursor(ctx);
        const res = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${created.id}`,
          headers: authHeaders(ctx),
          payload: { title: 'Мысль после правки' },
        });
        assert.equal(res.statusCode, 200, res.body);
        const dto = res.json().data as Thought;
        const data = singleEvent(ctx, cursor, 'thought.updated');
        assert.equal(data.id, created.id);
        assert.deepEqual(data.changes, { title: 'Мысль после правки' });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'PATCH /thoughts/:id');
        assert.equal(data.updated_by, ctx.adminId);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST PATCH /links/:id — поля равны DTO ответа и сохранены в event_log', async () => {
      const ctx = await buildRestContext();
      try {
        const child = await createThoughtRest(ctx, 'Цель связи');
        const set = await ctx.app.inject({
          method: 'PUT',
          url: thoughtPropertyUrl(ctx, ctx.homeId, 'Потомки'),
          headers: authHeaders(ctx),
          payload: { value: [child.id] },
        });
        assert.equal(set.statusCode, 200, set.body);
        const grouped = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/links?group=type`,
          headers: authHeaders(ctx),
        });
        assert.equal(grouped.statusCode, 200, grouped.body);
        const linkId = (
          grouped.json().data as { untyped_children: Array<{ link: { id: string } }> }
        ).untyped_children[0]!.link.id;

        const cursor = eventCursor(ctx);
        const res = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/links/${linkId}`,
          headers: { ...authHeaders(ctx), 'if-match': '1' },
          payload: { active: false },
        });
        assert.equal(res.statusCode, 200, res.body);
        const dto = res.json().data as Link;
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, linkId);
        assert.deepEqual(data.changes, { active: false });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'PATCH /links/:id');
        assert.equal(data.updated_by, ctx.adminId);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST PUT свойства (слой) — link.updated корзины несёт поля строки', async () => {
      const ctx = await buildRestContext();
      try {
        const seeded = seedLinkProperty(ctx.ndb, ctx.adminId, 'rel-rest-set');
        insertLayer(ctx.ndb);
        ctx.ndb.useLayer(LAYER_A);
        const cursor = eventCursor(ctx);
        const res = await ctx.app.inject({
          method: 'PUT',
          url: thoughtPropertyUrl(ctx, seeded.ownerId, seeded.key),
          headers: authHeaders(ctx),
          payload: { value: [seeded.t2Id] },
        });
        assert.equal(res.statusCode, 200, res.body);
        const dto = await getLinkRest(ctx, seeded.linkId);
        assert.equal(dto.marked_for_deletion, true, 'ребро основы помечено корзиной в слое');
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, seeded.linkId);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'REST PUT свойства');
      } finally {
        ctx.ndb.useLayer(BASE_LAYER_ID);
        await closeRestContext(ctx);
      }
    });

    it('REST DELETE свойства (слой) — link.updated корзины несёт поля строки', async () => {
      const ctx = await buildRestContext();
      try {
        const seeded = seedLinkProperty(ctx.ndb, ctx.adminId, 'rel-rest-del');
        insertLayer(ctx.ndb);
        ctx.ndb.useLayer(LAYER_A);
        const cursor = eventCursor(ctx);
        const res = await ctx.app.inject({
          method: 'DELETE',
          url: thoughtPropertyUrl(ctx, seeded.ownerId, seeded.key),
          headers: authHeaders(ctx),
        });
        assert.equal(res.statusCode, 204, res.body);
        const dto = await getLinkRest(ctx, seeded.linkId);
        assert.equal(dto.marked_for_deletion, true, 'ребро основы помечено корзиной в слое');
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, seeded.linkId);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'REST DELETE свойства');
      } finally {
        ctx.ndb.useLayer(BASE_LAYER_ID);
        await closeRestContext(ctx);
      }
    });

    it('composeThoughtsWrite (etn.thoughts.write): thought.updated несёт поля записанной строки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thought = createThought(ndb, { title: 'Мысль батча' }, USER);
        const payload: McpThoughtWriteParams = {
          network_id: ndb.networkId,
          thoughts: [{ thought_id: thought.id, title: 'Мысль батча (новая)' }],
        };
        const outcome = runWriteCore(
          ndb,
          { networkId: ndb.networkId, userId: USER, layerId: ndb.layerId },
          () => composeThoughtsWrite(ndb, { input: payload, actorUserId: USER }),
        );
        const event = (outcome.events ?? []).find((e) => e.type === 'thought.updated');
        assert.ok(event !== undefined, 'событие thought.updated эмитировано');
        const dto = getThought(ndb, thought.id)!;
        const data = event.data as unknown as Record<string, unknown>;
        assert.equal(data.id, thought.id);
        assert.deepEqual(data.changes, { title: 'Мысль батча (новая)' });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'composeThoughtsWrite thought.updated');
      } finally {
        ndb.close();
      }
    });

    it('composeThoughtsWrite (etn.thoughts.write): дубль thought_id — версии событий по элементу, второе изменение не теряется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thought = createThought(ndb, { title: 'Исходное' }, USER);
        const payload: McpThoughtWriteParams = {
          network_id: ndb.networkId,
          thoughts: [
            { thought_id: thought.id, title: 'Первое' },
            { thought_id: thought.id, title: 'Второе' },
          ],
        };
        const outcome = runWriteCore(
          ndb,
          { networkId: ndb.networkId, userId: USER, layerId: ndb.layerId },
          () => composeThoughtsWrite(ndb, { input: payload, actorUserId: USER }),
        );
        const events = (outcome.events ?? []).filter((e) => e.type === 'thought.updated');
        assert.equal(events.length, 2, 'оба элемента батча дали thought.updated');
        const data = events.map((event) => event.data as unknown as Record<string, unknown>);
        assert.deepEqual(
          data.map((eventData) => eventData.version),
          [2, 3],
          'версия события — версия своего элемента батча, а не итоговой строки',
        );
        assert.deepEqual(
          data.map((eventData) => eventData.changes),
          [{ title: 'Первое' }, { title: 'Второе' }],
          'changes событий — фактические изменения своих элементов',
        );
        const dto = getThought(ndb, thought.id)!;
        assert.equal(dto.version, 3);
        assert.equal(dto.title, 'Второе');
        assertUpdatedEvent(data[0]!, dto, 'дубль thought_id: первое событие');
        assertUpdatedEvent(data[1]!, dto, 'дубль thought_id: второе событие');

        // Эквивалент клиентского дедупа B1: event-router передаёт явный version
        // в patchEntity, а entities.ts принимает только version > кэшированной.
        let cache = { version: thought.version, title: thought.title };
        const applied: number[] = [];
        for (const eventData of data) {
          const incomingVersion = eventData.version as number;
          if (incomingVersion > cache.version) {
            const changes = eventData.changes as { title?: string };
            cache = {
              version: incomingVersion,
              title: changes.title ?? cache.title,
            };
            applied.push(incomingVersion);
          }
        }
        assert.deepEqual(applied, [2, 3], 'клиент применяет оба изменения подряд');
        assert.equal(cache.title, dto.title, 'кэш клиента после событий совпадает с БД');
      } finally {
        ndb.close();
      }
    });

    it('composeThoughtsWrite (etn.thoughts.write): корзина и восстановление одной связи — пара событий с версиями 2 и 3', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const seeded = seedLinkProperty(ndb, USER, 'rel-write-ops-toggle');
        insertLayer(ndb);
        ndb.useLayer(LAYER_A);
        const payload: McpThoughtWriteParams = {
          network_id: ndb.networkId,
          thoughts: [
            {
              thought_id: seeded.ownerId,
              properties_remove: { [seeded.key]: [seeded.t1Id] },
            },
            {
              thought_id: seeded.ownerId,
              properties: { [seeded.key]: [seeded.t1Id] },
            },
          ],
        };
        const outcome = runWriteCore(
          ndb,
          { networkId: ndb.networkId, userId: USER, layerId: ndb.layerId },
          () => composeThoughtsWrite(ndb, { input: payload, actorUserId: USER }),
        );
        const allEvents = outcome.events ?? [];
        const updated = allEvents.filter((event) => event.type === 'link.updated');
        assert.equal(updated.length, 1, 'снятие в корзину дало одно link.updated');
        const updatedData = updated[0]!.data as unknown as Record<string, unknown>;
        assert.deepEqual(updatedData.changes, { marked_for_deletion: true });
        assert.equal(
          updatedData.version,
          2,
          'link.updated корзины несёт версию шага (2), а не итоговой живой строки (3)',
        );
        const created = allEvents.filter((event) => event.type === 'link.created');
        assert.equal(created.length, 1, 'восстановление в том же батче дало link.created');
        const createdData = created[0]!.data as { link: Link };
        assert.equal(createdData.link.id, seeded.linkId);
        assert.equal(createdData.link.version, 3, 'восстановленная связь несёт итоговую версию 3');
        assert.equal(createdData.link.marked_for_deletion, false);
        const dto = getLink(ndb, seeded.linkId)!;
        assert.equal(dto.version, 3);
        assert.equal(dto.marked_for_deletion, false);
        assertUpdatedEvent(updatedData, dto, 'link.updated корзины в пачке');
      } finally {
        ndb.close();
      }
    });

    it('composeThoughtsWrite (etn.thoughts.write): link.updated корзины несёт поля записанной строки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const seeded = seedLinkProperty(ndb, USER, 'rel-write-ops');
        insertLayer(ndb);
        ndb.useLayer(LAYER_A);
        const payload: McpThoughtWriteParams = {
          network_id: ndb.networkId,
          thoughts: [
            {
              thought_id: seeded.ownerId,
              properties_replace: { [seeded.key]: [seeded.t2Id] },
            },
          ],
        };
        const outcome = runWriteCore(
          ndb,
          { networkId: ndb.networkId, userId: USER, layerId: ndb.layerId },
          () => composeThoughtsWrite(ndb, { input: payload, actorUserId: USER }),
        );
        const event = (outcome.events ?? []).find((e) => e.type === 'link.updated');
        assert.ok(event !== undefined, 'событие link.updated эмитировано');
        const dto = getLink(ndb, seeded.linkId)!;
        assert.equal(dto.marked_for_deletion, true);
        const data = event.data as unknown as Record<string, unknown>;
        assert.equal(data.id, seeded.linkId);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'composeThoughtsWrite link.updated');
      } finally {
        ndb.close();
      }
    });

    it('групповая операция (etn.thoughts.bulk_update) — thought.updated несёт поля строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль bulk',
        });
        const cursor = eventCursor(ctx);
        const res = await handle.client.callTool({
          name: 'etn.thoughts.bulk_update',
          arguments: {
            network_id: ctx.networkId,
            ids: [created.id],
            op: 'set_inactive',
          },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const dto = await getThoughtMcp(handle.client, ctx, created.id);
        const data = singleEvent(ctx, cursor, 'thought.updated');
        assert.equal(data.id, created.id);
        assert.deepEqual(data.changes, { active: false });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'applyBulkThoughtOp');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP thoughts.trash — thought.updated несёт поля записанной строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль в корзину',
        });
        const cursor = eventCursor(ctx);
        const res = await callOp(handle.client, 'thoughts.trash', {
          network_id: ctx.networkId,
          thought_id: created.id,
          trashed: true,
        });
        assert.equal(res.isError, undefined, toolText(res));
        const dto = await getThoughtMcp(handle.client, ctx, created.id);
        assert.equal(dto.marked_for_deletion, true);
        const data = singleEvent(ctx, cursor, 'thought.updated');
        assert.equal(data.id, created.id);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.ops thoughts.trash');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP links.restore — link.updated несёт поля записанной строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const base = openNetworkDb(ctx.dataDir, ctx.networkId);
        const source = createThought(base, { title: 'Источник restore' }, USER);
        const target = createThought(base, { title: 'Цель restore' }, USER);
        const link = createLink(base, { source_id: source.id, target_id: target.id }, USER);
        updateLink(base, link.id, { marked_for_deletion: true }, undefined, USER);

        const cursor = eventCursor(ctx);
        const res = await callOp(handle.client, 'links.restore', {
          network_id: ctx.networkId,
          link_id: link.id,
        });
        assert.equal(res.isError, undefined, toolText(res));
        const dto = getLink(base, link.id)!;
        assert.equal(dto.marked_for_deletion, false);
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, link.id);
        assert.deepEqual(data.changes, { marked_for_deletion: false });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.ops links.restore');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP links.delete (слой, корзина) — link.updated несёт поля записанной строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const base = openNetworkDb(ctx.dataDir, ctx.networkId);
        const source = createThought(base, { title: 'Источник delete' }, USER);
        const target = createThought(base, { title: 'Цель delete' }, USER);
        const link = createLink(base, { source_id: source.id, target_id: target.id }, USER);
        const layer = await createAndSelectLayer(handle.client, ctx, 'Слой delete');

        const cursor = eventCursor(ctx);
        const res = await callOp(
          handle.client,
          'links.delete',
          { network_id: ctx.networkId, link_id: link.id },
          true,
        );
        assert.equal(res.isError, undefined, toolText(res));
        const layerDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        const dto = getLink(layerDb, link.id)!;
        assert.equal(dto.marked_for_deletion, true);
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, link.id);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.ops links.delete');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP links.invert (основа) — link.updated несёт поля записанной строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const base = openNetworkDb(ctx.dataDir, ctx.networkId);
        const source = createThought(base, { title: 'Источник invert' }, USER);
        const target = createThought(base, { title: 'Цель invert' }, USER);
        const link = createLink(base, { source_id: source.id, target_id: target.id }, USER);

        const cursor = eventCursor(ctx);
        const res = await callOp(handle.client, 'links.invert', {
          network_id: ctx.networkId,
          link_id: link.id,
        });
        assert.equal(res.isError, undefined, toolText(res));
        const dto = getLink(base, link.id)!;
        assert.equal(dto.source_id, target.id);
        assert.equal(dto.target_id, source.id);
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, link.id);
        assert.deepEqual(data.changes, { source_id: target.id, target_id: source.id });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.ops links.invert');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP properties.remove без value (слой, корзина) — link.updated несёт поля строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const base = openNetworkDb(ctx.dataDir, ctx.networkId);
        const seeded = seedLinkProperty(base, ctx.adminId, 'rel-mcp-remove-all');
        const layer = await createAndSelectLayer(handle.client, ctx, 'Слой remove-all');

        const cursor = eventCursor(ctx);
        const res = await callOp(handle.client, 'properties.remove', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: seeded.ownerId,
          key: seeded.key,
        });
        assert.equal(res.isError, undefined, toolText(res));
        const layerDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        const dto = getLink(layerDb, seeded.linkId)!;
        assert.equal(dto.marked_for_deletion, true);
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, seeded.linkId);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.properties.remove (без value)');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('MCP properties.remove с value (слой, корзина) — link.updated несёт поля строки', async () => {
      const ctx = await buildMcpContext();
      let handle: Awaited<ReturnType<typeof connectMcpClient>> | null = null;
      try {
        handle = await connectMcpClient(ctx, ctx.adminKey);
        const base = openNetworkDb(ctx.dataDir, ctx.networkId);
        const seeded = seedLinkProperty(base, ctx.adminId, 'rel-mcp-remove-one');
        const layer = await createAndSelectLayer(handle.client, ctx, 'Слой remove-one');

        const cursor = eventCursor(ctx);
        const res = await callOp(handle.client, 'properties.remove', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: seeded.ownerId,
          key: seeded.key,
          value: seeded.t1Id,
        });
        assert.equal(res.isError, undefined, toolText(res));
        const layerDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        const dto = getLink(layerDb, seeded.linkId)!;
        assert.equal(dto.marked_for_deletion, true);
        const data = singleEvent(ctx, cursor, 'link.updated');
        assert.equal(data.id, seeded.linkId);
        assert.deepEqual(data.changes, { marked_for_deletion: true });
        assert.equal(data.version, dto.version);
        assertUpdatedEvent(data, dto, 'etn.properties.remove (с value)');
      } finally {
        if (handle !== null) await handle.close();
        await closeMcpContext(ctx);
      }
    });
  },
);

const STAMP_ISO = '2026-12-20T00:00:00.000Z';

/** Бросок INTERNAL при отсутствии updated_at_ms/updated_by у сущности сборщика. */
function expectInternalStamp(
  label: string,
  entityId: string,
  build: () => unknown,
): void {
  let caught: unknown;
  try {
    build();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof EtnError, `${label}: ожидается EtnError`);
  if (!(caught instanceof EtnError)) return;
  assert.equal(caught.code, 'INTERNAL', `${label}: код ошибки`);
  assert.equal(
    caught.message,
    `update event entity ${entityId} has no updated_at_ms/updated_by`,
    `${label}: сообщение`,
  );
  assert.deepEqual(caught.details, { entity_id: entityId }, `${label}: details.entity_id`);
}

describe('сборщики событий обновления: неполный штамп — INTERNAL (046cd76a)', () => {
  it('thoughtUpdatedData: нет updated_at_ms — INTERNAL с entity_id', () => {
    expectInternalStamp('thoughtUpdatedData без updated_at_ms', 'thought-1', () =>
      thoughtUpdatedData(
        { id: 'thought-1', version: 2, updated_at: STAMP_ISO, updated_by: USER },
        { title: 'Без штампа' },
      ),
    );
  });

  it('thoughtUpdatedData: нет updated_by — INTERNAL с entity_id', () => {
    expectInternalStamp('thoughtUpdatedData без updated_by', 'thought-1', () =>
      thoughtUpdatedData(
        { id: 'thought-1', version: 2, updated_at: STAMP_ISO, updated_at_ms: 1797747008009 },
        { title: 'Без автора' },
      ),
    );
  });

  it('linkUpdatedData: нет updated_at_ms — INTERNAL с entity_id', () => {
    expectInternalStamp('linkUpdatedData без updated_at_ms', 'link-1', () =>
      linkUpdatedData(
        { id: 'link-1', version: 2, updated_at: STAMP_ISO, updated_by: USER },
        { marked_for_deletion: true },
      ),
    );
  });

  it('linkUpdatedData: нет updated_by — INTERNAL с entity_id', () => {
    expectInternalStamp('linkUpdatedData без updated_by', 'link-1', () =>
      linkUpdatedData(
        { id: 'link-1', version: 2, updated_at: STAMP_ISO, updated_at_ms: 1797747008009 },
        { marked_for_deletion: true },
      ),
    );
  });
});
