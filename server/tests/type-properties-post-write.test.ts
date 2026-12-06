/**
 * `POST …/types/{id}/properties` — мутация внутри обёртки записи
 * (ошибка c2c5264b, ADR 162d8e7a).
 *
 * Обе формы подключения (`property_id` — attach, `{ key, value_type }` —
 * create) и оба вида владельца (тип мысли, тип связи) обслуживает один
 * обработчик. До исправления `createTypeProperty(...)` вызывался ДО
 * `runWrite`: запись шла своей транзакцией вне общего механизма записи —
 * не двигалось поколение данных сети (кэш результатов отборов не
 * инвалидировался), а сбой вложенного шага обёртки оставлял привязку
 * закоммиченной без журнала и без откатa.
 *
 * Инварианты правки (карточка c2c5264b): ответ 201 и его тело, набор и
 * порядок real-time событий, строки журнала активности и обработка
 * `DUPLICATE` с `details.property_id` не меняются. Их фиксирует тест-снимок
 * по четырём комбинациям «форма × владелец».
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent, PropertyDefinition } from '@etn/shared';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import { getNetworkDataVersion } from '../src/domain/view-result-cache.js';

/** Строка журнала активности в объёме, нужном проверкам. */
interface ActivityRow {
  action: string;
  entity_type: string;
  entity_id: string;
  entity_title: string;
}

function activityCount(ctx: RestTestContext): number {
  return (ctx.ndb.prepare('SELECT COUNT(*) AS c FROM activity_log').get() as { c: number }).c;
}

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

/** Число строк реестра свойств с данным именем (проверка отката). */
function registryCount(ctx: RestTestContext, name: string): number {
  return (
    ctx.ndb.prepare('SELECT COUNT(*) AS c FROM properties WHERE name = ?').get(name) as {
      c: number;
    }
  ).c;
}

/** Число привязок типа-владельца (проверка отката). */
function bindingCount(
  ctx: RestTestContext,
  ownerType: 'thought_type' | 'link_type',
  typeId: string,
): number {
  return (
    ctx.ndb
      .prepare('SELECT COUNT(*) AS c FROM type_properties WHERE owner_type = ? AND owner_id = ?')
      .get(ownerType, typeId) as { c: number }
  ).c;
}

async function createThoughtType(ctx: RestTestContext, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types`,
    headers: authHeaders(ctx),
    payload: { name },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

/** Парный тип связи заводится только свойством-связью (требование 09f692ff). */
async function createLinkType(ctx: RestTestContext, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/properties`,
    headers: authHeaders(ctx),
    payload: {
      name,
      value_type: 'link',
      name_forward: name,
      name_reverse: `${name}-обр`,
    },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { config: { link_type_id: string } }).config.link_type_id;
}

/** Скалярное свойство реестра для формы подключения (`property_id`). */
async function createRegistryProperty(ctx: RestTestContext, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/properties`,
    headers: authHeaders(ctx),
    payload: { name, value_type: 'text' },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

/** Заменить динамические идентификаторы на метки — снимок сравнивается между прогонами. */
function normalise(value: unknown, ids: Record<string, string>): unknown {
  const json = JSON.stringify(value);
  let out = json;
  for (const [id, token] of Object.entries(ids)) {
    out = out.split(JSON.stringify(id).slice(1, -1)).join(token);
  }
  return JSON.parse(out);
}

/** Снимок «ответ + события + строки журнала» одной операции. */
function snapshot(
  res: { statusCode: number; json: () => unknown },
  events: readonly AnyRealtimeEvent[],
  activity: readonly string[],
  ids: Record<string, string>,
): unknown {
  const body = res.json() as { data: unknown; meta?: Record<string, unknown> };
  return normalise(
    {
      status: res.statusCode,
      data: body.data,
      meta: { ...body.meta, request_id: '<request>' },
      events: events.map((event) => ({ type: event.type, data: event.data })),
      activity: [...activity],
    },
    ids,
  );
}

/** Ожидаемая форма определения привязки в ответе и событии. */
function expectedDefinition(
  ownerType: 'thought_type' | 'link_type',
  key: string,
  position: number,
): PropertyDefinition {
  return {
    id: '<binding>',
    property_id: '<registry>',
    owner_type: ownerType,
    owner_id: '<type>',
    key,
    value_type: 'text',
    config: null,
    required: false,
    position,
    side: null,
    description: null,
  } as PropertyDefinition;
}

const BASE_LAYER = { id: '00000000-0000-4000-8000-0000000000ba5e', title: 'Основа' };

describe(
  'POST …/types/{id}/properties через runWrite (c2c5264b)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    /** Общий сценарий: свойство подключается к владельцу, снимается ответ/события/журнал. */
    async function runCase(
      ctx: RestTestContext,
      owner: { ownerType: 'thought_type' | 'link_type'; typeId: string; name: string },
      form: 'create' | 'attach',
    ): Promise<unknown> {
      const nid = ctx.networkId;
      const kindPath = owner.ownerType === 'thought_type' ? 'thought-types' : 'link-types';
      const base = `/api/v1/networks/${nid}/${kindPath}/${owner.typeId}/properties`;
      const propertyName = `свойство-${form}-${owner.ownerType}`;
      let payload: Record<string, unknown>;
      if (form === 'create') {
        payload = { key: propertyName, value_type: 'text' };
      } else {
        const propertyId = await createRegistryProperty(ctx, propertyName);
        payload = { property_id: propertyId, mode: 'attach' };
      }

      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(nid, (event: AnyRealtimeEvent) =>
        events.push(event),
      );
      const before = activityCount(ctx);
      let res;
      try {
        res = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload,
        });
      } finally {
        unsubscribe();
      }
      const created = res.json().data as { id: string; property_id: string };
      const ids: Record<string, string> = {
        [owner.typeId]: '<type>',
        [created.id]: '<binding>',
        [created.property_id]: '<registry>',
      };
      return snapshot(res, events, activitySince(ctx, before), ids);
    }

    it('снимки: create/attach × тип мысли/тип связи (инварианты ответа, событий, журнала)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtTypeId = await createThoughtType(ctx, 'пост-аудит-тип');
        const linkTypeId = await createLinkType(ctx, 'пост-аудит-связь');
        const cases: Array<{
          form: 'create' | 'attach';
          owner: { ownerType: 'thought_type' | 'link_type'; typeId: string; name: string };
          position: number;
          activity: string[];
        }> = [
          {
            form: 'create',
            owner: { ownerType: 'thought_type', typeId: thoughtTypeId, name: 'пост-аудит-тип' },
            position: 0,
            activity: [
              'property:<registry>:created:property "свойство-create-thought_type"',
              'thought_type:<type>:updated:thought type "пост-аудит-тип"',
            ],
          },
          {
            form: 'attach',
            owner: { ownerType: 'thought_type', typeId: thoughtTypeId, name: 'пост-аудит-тип' },
            position: 1,
            activity: ['thought_type:<type>:updated:thought type "пост-аудит-тип"'],
          },
          {
            form: 'create',
            owner: { ownerType: 'link_type', typeId: linkTypeId, name: 'пост-аудит-связь' },
            position: 0,
            activity: [
              'property:<registry>:created:property "свойство-create-link_type"',
              'link_type:<type>:updated:link type "пост-аудит-связь"',
            ],
          },
          {
            form: 'attach',
            owner: { ownerType: 'link_type', typeId: linkTypeId, name: 'пост-аудит-связь' },
            position: 1,
            activity: ['link_type:<type>:updated:link type "пост-аудит-связь"'],
          },
        ];
        for (const item of cases) {
          const actual = await runCase(ctx, item.owner, item.form);
          const definition = expectedDefinition(
            item.owner.ownerType,
            `свойство-${item.form}-${item.owner.ownerType}`,
            item.position,
          );
          assert.deepEqual(
            actual,
            {
              status: 201,
              data: definition,
              meta: { request_id: '<request>', layer: BASE_LAYER },
              events: [{ type: 'property-definition.created', data: { definition } }],
              activity: item.activity,
            },
            `${item.form} + ${item.owner.ownerType}`,
          );
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('семантическая запись двигает поколение данных сети (обе формы)', async () => {
      const ctx = await buildRestContext();
      try {
        const typeId = await createThoughtType(ctx, 'поколение-тип');
        const base = `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`;

        const beforeCreate = getNetworkDataVersion(ctx.networkId);
        const created = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload: { key: 'поколение-создание', value_type: 'text' },
        });
        assert.equal(created.statusCode, 201, created.body?.toString());
        assert.ok(
          getNetworkDataVersion(ctx.networkId) > beforeCreate,
          'форма create двигает поколение данных сети (кэш отборов инвалидируется)',
        );

        const propertyId = await createRegistryProperty(ctx, 'поколение-подключение');
        const beforeAttach = getNetworkDataVersion(ctx.networkId);
        const attached = await ctx.app.inject({
          method: 'POST',
          url: base,
          headers: authHeaders(ctx),
          payload: { property_id: propertyId, mode: 'attach' },
        });
        assert.equal(attached.statusCode, 201, attached.body?.toString());
        assert.ok(
          getNetworkDataVersion(ctx.networkId) > beforeAttach,
          'форма attach двигает поколение данных сети (кэш отборов инвалидируется)',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('сбой вложенного шага обёртки откатывает привязку и свойство реестра', async () => {
      const ctx = await buildRestContext();
      const db = ctx.ndb as unknown as {
        transaction: <T>(fn: () => T) => T;
      };
      const original = db.transaction;
      try {
        const typeId = await createThoughtType(ctx, 'откат-тип');
        const before = activityCount(ctx);
        // Сбой на второй транзакции запроса: до фикса это транзакция обёртки
        // (мутация уже закоммичена первой), после — вложенная транзакция
        // домена внутри обёртки (мутация откатывается вместе с ней).
        let calls = 0;
        db.transaction = function <T>(this: unknown, fn: () => T): T {
          calls += 1;
          if (calls === 2) throw new Error('injected transaction failure');
          return Reflect.apply(original, this, [fn]) as T;
        };
        let res;
        try {
          res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
            headers: authHeaders(ctx),
            payload: { key: 'откат-свойство', value_type: 'text' },
          });
        } finally {
          db.transaction = original;
        }
        assert.ok(res.statusCode >= 500, `ожидался сбой запроса, получен ${res.statusCode}`);
        assert.equal(calls, 2, 'сбой инжектирован во вторую транзакцию запроса');
        assert.equal(registryCount(ctx, 'откат-свойство'), 0, 'свойство реестра откатилось');
        assert.equal(bindingCount(ctx, 'thought_type', typeId), 0, 'привязка откатилась');
        assert.equal(activityCount(ctx), before, 'строк журнала не появилось');
      } finally {
        db.transaction = original;
        await closeRestContext(ctx);
      }
    });
  },
);
