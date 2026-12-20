/**
 * MCP-запись скаляров через `etn.thoughts.write` даёт те же события, журнал и
 * `thought.updated.changes`, что REST-маршруты значений свойств и правки мысли
 * (ошибка e5d44812, 0.17.2).
 *
 * Симптом: `properties`, `properties_replace` и очистка `properties: {key:
 * null}` записывали значение, но не публиковали `property-value.set` /
 * `property-value.deleted`, не оставляли строку журнала владельца (потому
 * изменение не попадало в `changes.list`/историю), а `thought.updated` от
 * MCP нёс `changes: {}` вместо изменённых полей. REST
 * `PUT/DELETE …/thoughts/{id}/properties/{key}` и `PATCH …/thoughts/{id}` всё
 * это делают.
 *
 * Тест фиксирует паритет обеих веток на одном мире (общий `dataDir` и
 * `_system.db`): типы и payload событий, строки `activity_log` и diff правки
 * мысли. Полная семантика «null оставляет пустую строку» не меняется — для
 * подписчиков очистка значения адресуется событием `property-value.deleted`,
 * как у REST DELETE.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { McpChangesListResult, PropertyValue } from '@etn/shared';

import { closeWritePool, configureWritePool } from '../src/db/write-pool.js';
import { createNetworkProperty } from '../src/domain/property-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import { assertEventVersionsAscending } from './event-order-helpers.js';
import {
  buildMcpContext,
  callOp,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  setPropertiesViaWrite,
  toolJson,
  toolText,
  type McpTestContext,
} from './mcp-helpers.js';

/** События, которыми запись скаляров и правка мысли обязаны отчитываться. */
const WATCHED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'property-value.set',
  'property-value.deleted',
  'thought.updated',
]);

interface JournalRow {
  entity_type: string;
  action: string;
}

/** Номер последнего события сети — точка отсчёта для выборки новых. */
function eventCursor(ctx: RestTestContext): number {
  return ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;
}

/** Наблюдаемые события после точки отсчёта. */
function watchedEventsAfter(
  ctx: RestTestContext,
  cursor: number,
): Array<{ type: string; data: Record<string, unknown> }> {
  return ctx.sys
    .readEventsAfter(ctx.networkId, cursor, 500)
    .filter((event) => WATCHED_EVENT_TYPES.has(event.type))
    .map((event) => ({ type: event.type, data: event.data as Record<string, unknown> }));
}

/** Строки журнала активности по сущности в порядке вставки. */
function journalOf(ctx: RestTestContext, entityId: string): JournalRow[] {
  return ctx.ndb
    .prepare(
      'SELECT entity_type, action FROM activity_log WHERE entity_id = ? ORDER BY rowid ASC',
    )
    .all(entityId) as JournalRow[];
}

/**
 * Привести события двух транспортов к одной форме: id мысли и её новое
 * название у транспортов свои, всё остальное обязано совпасть.
 */
function normalizeEvents(
  events: ReadonlyArray<{ type: string; data: Record<string, unknown> }>,
  thoughtId: string,
  renamedTo: string,
): Array<Record<string, unknown>> {
  return events.map((event) => {
    if (event.type === 'thought.updated') {
      assert.equal(event.data.id, thoughtId, 'thought.updated адресует свою мысль');
      const changes = { ...(event.data.changes as Record<string, unknown>) };
      if (changes.title === renamedTo) changes.title = '<new title>';
      return {
        type: event.type,
        id: '<thought>',
        changes,
        version: event.data.version,
      };
    }
    assert.equal(event.data.owner_type, 'thought');
    assert.equal(event.data.owner_id, thoughtId);
    return {
      type: event.type,
      owner_type: 'thought',
      owner_id: '<thought>',
      property_id: event.data.property_id,
      ...(Object.hasOwn(event.data, 'value') ? { value: event.data.value } : {}),
    };
  });
}

/** REST: создать мысль обычным маршрутом (v1). */
async function createThoughtRest(
  ctx: RestTestContext,
  title: string,
): Promise<{ id: string; version: number }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload: { title },
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().data as { id: string; version: number };
}

/** REST-адрес значения свойства мысли. */
function propertyUrl(ctx: RestTestContext, thoughtId: string, key: string): string {
  return `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(key)}`;
}

describe(
  'MCP-запись скаляров: события, журнал и thought.updated совпадают с REST (e5d44812)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('set → replace → переименование → очистка: одна форма событий и журнала', async () => {
      const ctx = await buildRestContext();
      let mcp: McpTestContext | null = null;
      try {
        const key = 'статус';
        const property = createNetworkProperty(
          ctx.ndb,
          { name: key, value_type: 'text' },
          ctx.adminId,
        );
        const mcpThought = await createThoughtRest(ctx, 'Карточка MCP');
        const restThought = await createThoughtRest(ctx, 'Карточка REST');
        const mcpRenamed = 'Карточка MCP (новая)';
        const restRenamed = 'Карточка REST (новая)';

        mcp = await buildMcpContext({
          dataDir: ctx.dataDir,
          networkId: ctx.networkId,
          systemDb: ctx.sys,
        });
        const handle = await connectMcpClient(mcp, ctx.adminKey);
        try {
          // --- MCP: скаляр `properties`, `properties_replace`, rename, null ---
          const mcpCursor = eventCursor(ctx);
          await setPropertiesViaWrite(handle.client, ctx.networkId, mcpThought.id, {
            [key]: 'в работе',
          });
          await callWrite(handle.client, ctx.networkId, [
            { thought_id: mcpThought.id, properties_replace: { [key]: 'готово' } },
          ]);
          await callWrite(handle.client, ctx.networkId, [
            { thought_id: mcpThought.id, title: mcpRenamed },
          ]);
          // DTO на момент правки: следующая запись (очистка скаляра) тоже
          // двигает `updated_at` владельца, поэтому снимаем карточку сразу.
          const renamedCard = await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: mcpThought.id, view: 'full' },
          });
          assert.equal(renamedCard.isError, undefined, toolText(renamedCard));
          const mcpRenamedDto = toolJson<{
            updated_at: string;
            updated_at_ms?: number;
            updated_by?: string;
          }>(renamedCard);
          await setPropertiesViaWrite(handle.client, ctx.networkId, mcpThought.id, {
            [key]: null,
          });
          const mcpEvents = watchedEventsAfter(ctx, mcpCursor);

          // Симптом «не попадает в changes.list»: журнал изменений обязан
          // показывать те же события, что ушли подписчикам.
          const delta = toolJson<McpChangesListResult>(
            await callOp(handle.client, 'changes.list', {
              network_id: ctx.networkId,
              since_seq: mcpCursor,
            }),
          );
          assertEventVersionsAscending(delta.events, 'changes.list (скалярный батч)');
          const deltaTypes = delta.events
            .filter((event) => WATCHED_EVENT_TYPES.has(event.type))
            .map((event) => event.type);
          assert.deepEqual(
            deltaTypes,
            mcpEvents.map((event) => event.type),
            'changes.list отдаёт записанные события значения/правки',
          );

          // --- REST: PUT, ещё PUT (для скаляра replace ≡ set), PATCH, DELETE ---
          const restCursor = eventCursor(ctx);
          const put = async (value: unknown): Promise<void> => {
            const res = await ctx.app.inject({
              method: 'PUT',
              url: propertyUrl(ctx, restThought.id, key),
              headers: authHeaders(ctx),
              payload: { value },
            });
            assert.equal(res.statusCode, 200, res.body);
          };
          await put('в работе');
          await put('готово');
          const patched = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${restThought.id}`,
            headers: authHeaders(ctx),
            payload: { title: restRenamed },
          });
          assert.equal(patched.statusCode, 200, patched.body);
          const restRenamedDto = patched.json().data as {
            updated_at: string;
            updated_at_ms?: number;
            updated_by?: string;
          };
          const deleted = await ctx.app.inject({
            method: 'DELETE',
            url: propertyUrl(ctx, restThought.id, key),
            headers: authHeaders(ctx),
          });
          assert.equal(deleted.statusCode, 204, deleted.body);
          const restEvents = watchedEventsAfter(ctx, restCursor);

          // Один контракт: последовательность типов и payload совпадают.
          assert.deepEqual(
            normalizeEvents(mcpEvents, mcpThought.id, mcpRenamed),
            normalizeEvents(restEvents, restThought.id, restRenamed),
            'события MCP и REST совпадают по типу, адресу и значению',
          );

          // Явная фиксация формы (а не только равенство двух веток).
          assert.deepEqual(
            mcpEvents.map((event) => event.type),
            [
              'property-value.set',
              'property-value.set',
              'thought.updated',
              'property-value.deleted',
            ],
            'set, replace, rename, clear — по событию на действие',
          );
          const [set, replaced, renamed, cleared] = mcpEvents;
          assert.deepEqual(set?.data, {
            owner_type: 'thought',
            owner_id: mcpThought.id,
            property_id: property.id,
            value: 'в работе',
          });
          assert.deepEqual(replaced?.data, {
            owner_type: 'thought',
            owner_id: mcpThought.id,
            property_id: property.id,
            value: 'готово',
          });
          assert.equal(renamed?.data.id, mcpThought.id);
          assert.deepEqual(renamed?.data.changes, { title: mcpRenamed });
          assert.equal(renamed?.data.version, mcpThought.version + 1);
          // 0.17.3 (046cd76a): событие несёт время и автора правки из строки —
          // те же значения, что в DTO карточки на момент правки.
          assert.equal(renamed?.data.updated_at, mcpRenamedDto.updated_at);
          assert.equal(renamed?.data.updated_at_ms, mcpRenamedDto.updated_at_ms);
          assert.equal(renamed?.data.updated_by, mcpRenamedDto.updated_by);
          const restRenamedEvent = restEvents.find((event) => event.type === 'thought.updated');
          assert.ok(restRenamedEvent !== undefined);
          assert.equal(restRenamedEvent.data.updated_at, restRenamedDto.updated_at);
          assert.equal(restRenamedEvent.data.updated_at_ms, restRenamedDto.updated_at_ms);
          assert.equal(restRenamedEvent.data.updated_by, restRenamedDto.updated_by);
          assert.deepEqual(cleared?.data, {
            owner_type: 'thought',
            owner_id: mcpThought.id,
            property_id: property.id,
          });

          // Журнал: скалярная запись и очистка — операция владельца, правка
          // мысли — её собственное обновление; у REST — те же строки
          // (создание мысли + четыре правки).
          const journal = journalOf(ctx, mcpThought.id);
          assert.deepEqual(journal, journalOf(ctx, restThought.id));
          assert.deepEqual(journal, [
            { entity_type: 'thought', action: 'created' },
            { entity_type: 'thought', action: 'updated' },
            { entity_type: 'thought', action: 'updated' },
            { entity_type: 'thought', action: 'updated' },
            { entity_type: 'thought', action: 'updated' },
          ]);

          // Значение действительно записано/очищено (событие не врёт).
          const card = await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: mcpThought.id },
          });
          assert.equal(card.isError, undefined, toolText(card));
          const row = toolJson<{ properties: Array<Pick<PropertyValue, 'property_id' | 'value'>> }>(
            card,
          ).properties.find((value) => value.property_id === property.id);
          assert.equal(row?.value, null, 'null очищает значение');
        } finally {
          await handle.close();
        }
      } finally {
        if (mcp !== null) {
          await closeMcpContext(mcp, {
            dataDir: ctx.dataDir,
            networkId: ctx.networkId,
            systemDb: ctx.sys,
          });
        }
        await closeRestContext(ctx);
      }
    });

    it('через write-пул (size 1): событие, строка журнала и changes.list те же', async () => {
      // Замечание верификатора к e5d44812: событие, журнал и diff собирает
      // домен, но исполнитель скалярной записи — воркер пула записи; паритет
      // обязан сохраняться и на этом пути. Прод-дефолт пула — два воркера
      // (`server/src/config.ts`), кейсу хватает одного: важно, что транзакцию
      // исполнил воркер, а не главный поток.
      const ctx = await buildRestContext();
      let mcp: McpTestContext | null = null;
      try {
        const key = 'статус пула';
        const property = createNetworkProperty(
          ctx.ndb,
          { name: key, value_type: 'text' },
          ctx.adminId,
        );
        const thought = await createThoughtRest(ctx, 'Карточка пула');

        mcp = await buildMcpContext({
          dataDir: ctx.dataDir,
          networkId: ctx.networkId,
          systemDb: ctx.sys,
        });
        const handle = await connectMcpClient(mcp, ctx.adminKey);
        const pool = configureWritePool({ size: 1, taskTimeoutMs: 60_000 });
        assert.ok(pool !== null, 'процессный пул настроен');
        try {
          const cursor = eventCursor(ctx);
          await setPropertiesViaWrite(handle.client, ctx.networkId, thought.id, {
            [key]: 'в пуле',
          });

          assert.ok(pool.stats().completed >= 1, 'задачу записи исполнил воркер');
          assert.deepEqual(watchedEventsAfter(ctx, cursor), [
            {
              type: 'property-value.set',
              data: {
                owner_type: 'thought',
                owner_id: thought.id,
                property_id: property.id,
                value: 'в пуле',
              },
            },
          ]);
          // Мысль создана REST до пула; скалярная запись — операция владельца.
          assert.deepEqual(journalOf(ctx, thought.id), [
            { entity_type: 'thought', action: 'created' },
            { entity_type: 'thought', action: 'updated' },
          ]);
          const delta = toolJson<McpChangesListResult>(
            await callOp(handle.client, 'changes.list', {
              network_id: ctx.networkId,
              since_seq: cursor,
            }),
          );
          assertEventVersionsAscending(delta.events, 'changes.list (скаляр в пуле)');
          assert.deepEqual(
            delta.events
              .filter((event) => WATCHED_EVENT_TYPES.has(event.type))
              .map((event) => event.type),
            ['property-value.set'],
            'changes.list видит запись, исполненную воркером',
          );
        } finally {
          await handle.close();
          // Пул — процессный: кейс не оставляет его соседним тестам.
          await closeWritePool();
        }
      } finally {
        if (mcp !== null) {
          await closeMcpContext(mcp, {
            dataDir: ctx.dataDir,
            networkId: ctx.networkId,
            systemDb: ctx.sys,
          });
        }
        await closeRestContext(ctx);
      }
    });
  },
);
