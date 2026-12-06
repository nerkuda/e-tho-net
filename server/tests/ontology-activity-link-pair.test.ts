/**
 * Журнал активности пары «свойство-связь ↔ тип связи» (ошибка a55ce14f).
 *
 * Свойство-связь и его тип связи — единый жизненный цикл (требование
 * 09f692ff): создание и удаление свойства уносят/заводят парный `link_type`
 * побочным эффектом. По требованию b0c7a57c каждая фактически изменённая
 * сущность пишет свою строку журнала, поэтому тип связи обязан получить
 * `created`/`deleted`-строку с тем же снимком, что в MCP-путях
 * (`ontology.write { link_types[] }`, `ontology.delete { kind: "link_type" }`).
 *
 * Файл растёт по экземплярам класса: маршруты REST и MCP-инструменты.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import { createLinkType } from '../src/domain/link-type-service.js';

/** Строка журнала активности в объёме, нужном проверкам. */
interface ActivityRow {
  action: string;
  entity_type: string;
  entity_id: string;
  entity_title: string;
}

/** Число строк журнала — точка отсчёта «что дописал один запрос». */
function activityCount(ctx: RestTestContext): number {
  return (ctx.ndb.prepare('SELECT COUNT(*) AS c FROM activity_log').get() as { c: number }).c;
}

/** Строки журнала, добавленные после отсчёта `before`, в порядке записи. */
function activitySince(ctx: RestTestContext, before: number): string[] {
  return (
    ctx.ndb
      .prepare(
        `SELECT action, entity_type, entity_id, entity_title FROM activity_log
          ORDER BY rowid ASC`,
      )
      .all() as ActivityRow[]
  )
    .slice(before)
    .map((row) => `${row.entity_type}:${row.entity_id}:${row.action}:${row.entity_title}`);
}

describe(
  'журнал пары «свойство-связь ↔ тип связи» (a55ce14f)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST POST /properties (link): property created + link_type created', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'входит-в-аудит',
            value_type: 'link',
            name_forward: 'входит-в-аудит',
            name_reverse: 'включает-аудит',
          },
        });
        assert.equal(res.statusCode, 201, res.body?.toString());
        const created = res.json().data as { id: string; config: { link_type_id: string } };
        assert.ok(created.config.link_type_id, 'ответ несёт id созданного типа связи');

        // Порядок — как в домене: сначала свойство, затем побочный тип связи.
        assert.deepEqual(activitySince(ctx, before), [
          `property:${created.id}:created:property "входит-в-аудит"`,
          `link_type:${created.config.link_type_id}:created:link type "входит-в-аудит"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST POST /properties (link к существующему типу): строки типа связи нет', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;
        // Голый тип связи (без парного свойства) создаёт домен намеренно:
        // обычные пути заводят пару, но `createLinkType` — нет.
        const bare = createLinkType(
          ctx.ndb,
          { name_forward: 'голый-аудит', name_reverse: 'голый-аудит-обр' },
          ctx.adminId,
        );

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'голый-аудит',
            value_type: 'link',
            config: { link_type_id: bare.id },
          },
        });
        assert.equal(res.statusCode, 201, res.body?.toString());
        const created = res.json().data as { id: string };

        // Тип связи уже существовал — побочного создания нет, строка одна.
        assert.deepEqual(activitySince(ctx, before), [
          `property:${created.id}:created:property "голый-аудит"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });
    it('REST DELETE /properties/{id} (link): property deleted + link_type deleted', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const create = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'удаляемая-аудит',
            value_type: 'link',
            name_forward: 'удаляемая-аудит',
            name_reverse: 'удаляемая-аудит-обр',
          },
        });
        assert.equal(create.statusCode, 201, create.body?.toString());
        const property = create.json().data as {
          id: string;
          config: { link_type_id: string };
        };

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/properties/${property.id}`,
          headers: h,
        });
        assert.equal(res.statusCode, 200, res.body?.toString());

        // Порядок — свойство, затем унесённый вместе с ним тип связи.
        assert.deepEqual(activitySince(ctx, before), [
          `property:${property.id}:deleted:property "удаляемая-аудит"`,
          `link_type:${property.config.link_type_id}:deleted:link type "удаляемая-аудит"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST DELETE /properties/{id} (scalar): строки типа связи нет', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const create = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'скаляр-аудит', value_type: 'text' },
        });
        assert.equal(create.statusCode, 201, create.body?.toString());
        const property = create.json().data as { id: string };

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/properties/${property.id}`,
          headers: h,
        });
        assert.equal(res.statusCode, 200, res.body?.toString());

        assert.deepEqual(activitySince(ctx, before), [
          `property:${property.id}:deleted:property "скаляр-аудит"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
