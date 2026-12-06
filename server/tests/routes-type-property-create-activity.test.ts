/**
 * Журнал формы создания привязки свойства к типу (ошибка 4d811a5c).
 *
 * `POST /networks/{nid}/thought-types/{id}/properties` и
 * `…/link-types/{id}/properties` в форме создания (`{ key, value_type }`)
 * заводят в реестре само свойство — это отдельная изменённая сущность сети,
 * значит в журнале активности обязана быть строка `property created` с
 * карточкой нового свойства (требование b0c7a57c), а не только строка
 * обновления типа-владельца. Снимок строки создания — как у `POST /properties`
 * (`property "<имя>"`). Форма подключения (`property_id`) свойство не создаёт
 * и строки создания не пишет.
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
  'журнал формы создания привязки свойства к типу (4d811a5c)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('тип мысли: { key, value_type } пишет property created и обновление типа', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const typeRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Карточка' },
        });
        assert.equal(typeRes.statusCode, 201, typeRes.body?.toString());
        const typeId = (typeRes.json().data as { id: string }).id;

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${typeId}/properties`,
          headers: h,
          payload: { key: 'Статус', value_type: 'text' },
        });
        assert.equal(res.statusCode, 201, res.body?.toString());
        const created = res.json().data as { property_id: string; key: string };
        assert.equal(created.key, 'Статус');
        assert.ok(created.property_id, 'ответ несёт id свойства реестра');

        assert.deepEqual(activitySince(ctx, before), [
          `property:${created.property_id}:created:property "Статус"`,
          `thought_type:${typeId}:updated:thought type "Карточка"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тип связи: { key, value_type } пишет property created и обновление типа', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        // Свойство-связь одним POST создаёт и тип связи с парным свойством.
        const linkProp = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'входит-в',
            value_type: 'link',
            name_forward: 'входит-в',
            name_reverse: 'включает-привязку',
          },
        });
        assert.equal(linkProp.statusCode, 201, linkProp.body?.toString());
        const linkTypeId = (linkProp.json().data as { config: { link_type_id: string } }).config
          .link_type_id;

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/link-types/${linkTypeId}/properties`,
          headers: h,
          payload: { key: 'Вес', value_type: 'number' },
        });
        assert.equal(res.statusCode, 201, res.body?.toString());
        const created = res.json().data as { property_id: string; key: string };
        assert.equal(created.key, 'Вес');
        assert.ok(created.property_id, 'ответ несёт id свойства реестра');

        assert.deepEqual(activitySince(ctx, before), [
          `property:${created.property_id}:created:property "Вес"`,
          `link_type:${linkTypeId}:updated:link type "входит-в"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('подключение property_id строки property created не пишет', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const typeRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Персона' },
        });
        assert.equal(typeRes.statusCode, 201, typeRes.body?.toString());
        const typeId = (typeRes.json().data as { id: string }).id;
        const propRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'Заметка', value_type: 'text' },
        });
        assert.equal(propRes.statusCode, 201, propRes.body?.toString());
        const propertyId = (propRes.json().data as { id: string }).id;

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${typeId}/properties`,
          headers: h,
          payload: { property_id: propertyId },
        });
        assert.equal(res.statusCode, 201, res.body?.toString());

        assert.deepEqual(activitySince(ctx, before), [
          `thought_type:${typeId}:updated:thought type "Персона"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
