/**
 * `PUT …/types/{id}/properties/reorder` идёт через обёртку записи
 * (ошибка 329b9724, ADR 162d8e7a).
 *
 * Домен `reorderTypeProperties` меняет позиции привязок и авторство типа
 * (`touchType`), но маршрут вызывал его вне `runWrite`: не публиковалось
 * real-time событие и не писалась строка журнала активности, хотя соседние
 * маршруты того же файла (`PATCH …/properties/{propertyId}`,
 * `PUT …/default`, `PUT …/description`) делают это внутри обёртки.
 *
 * Контракт:
 *   * одна строка журнала — обновление ТИПА-владельца (`type-property`,
 *     требование b0c7a57c), как у прочих правок привязок;
 *   * `property-definition.updated` на каждую привязку, у которой реально
 *     сменилась позиция (payload `{ id, changes: { position } }`) — клиент
 *     уже обрабатывает это событие (lib/type-definitions.ts) и перечитывает
 *     набор свойств показанного типа;
 *   * ответ маршрута не меняется (прежний эффективный список привязок).
 *
 * Служебная информация аудита (`audit_log`) для data-записей REST не
 * пишется by design (`restWriteFx` аудита не несёт) — это не следствие
 * обхода обёртки.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent } from '@etn/shared';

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

/** Создать тип мысли через REST и вернуть его id. */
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

/** Создать реестровое свойство и подключить его к типу — вернуть привязку. */
async function attachProperty(
  ctx: RestTestContext,
  typeId: string,
  name: string,
): Promise<{ id: string; position: number }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
    headers: authHeaders(ctx),
    payload: { key: name, value_type: 'text' },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  const binding = res.json().data as { id: string; position: number };
  assert.equal(typeof binding.position, 'number');
  return binding;
}

describe(
  'PUT …/types/{id}/properties/reorder через runWrite (329b9724)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('тип мысли: строка журнала типа и property-definition.updated на смену позиций', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;
        const typeId = await createThoughtType(ctx, 'reorder-аудит');
        const first = await attachProperty(ctx, typeId, 'reorder-первое');
        const second = await attachProperty(ctx, typeId, 'reorder-второе');
        assert.deepEqual(
          [first.position, second.position],
          [0, 1],
          'подключение кладёт привязки в конец',
        );

        const events: AnyRealtimeEvent[] = [];
        const unsubscribe = ctx.app.pubsub.subscribe(nid, (event: AnyRealtimeEvent) =>
          events.push(event),
        );
        const before = activityCount(ctx);
        let res;
        try {
          res = await ctx.app.inject({
            method: 'PUT',
            url: `/api/v1/networks/${nid}/thought-types/${typeId}/properties/reorder`,
            headers: h,
            payload: { ordered_ids: [second.id, first.id] },
          });
        } finally {
          unsubscribe();
        }
        assert.equal(res.statusCode, 200, res.body?.toString());
        // Ответ маршрута не меняется: прежний эффективный список привязок.
        const data = res.json().data as Array<{ id: string; position: number }>;
        assert.deepEqual(
          data.map((row) => row.id),
          [second.id, first.id],
          'ответ — новый порядок привязок',
        );

        // Клиент уже обрабатывает property-definition.updated
        // (lib/type-definitions.ts) — по событию на каждую сдвинутую привязку.
        const definitionEvents = events
          .filter((event) => event.type === 'property-definition.updated')
          .map(
            (event) =>
              (event as { data: { id: string; changes: { position: number } } }).data,
          );
        assert.deepEqual(definitionEvents, [
          { id: second.id, changes: { position: 0 } },
          { id: first.id, changes: { position: 1 } },
        ]);

        // Требование b0c7a57c: одна строка — обновление типа-владельца.
        assert.deepEqual(activitySince(ctx, before), [
          `thought_type:${typeId}:updated:thought type "reorder-аудит"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('тип связи: общий обработчик тоже пишет строку журнала', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;
        // У типов связей привязок нет с 0.8.1 (элемент спеки eece200c), но
        // реордеринг всё равно меняет авторство типа (`touchType`) — маршрут
        // общий, значит журнал обязателен и здесь. Тип связи заводится только
        // парой с свойством-связью (требование 09f692ff).
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'reorder-связь',
            value_type: 'link',
            name_forward: 'reorder-связь',
            name_reverse: 'reorder-связь-обр',
          },
        });
        assert.equal(created.statusCode, 201, created.body?.toString());
        const linkTypeId = (created.json().data as { config: { link_type_id: string } }).config
          .link_type_id;
        assert.ok(linkTypeId, 'ответ несёт id парного типа связи');

        const before = activityCount(ctx);
        const res = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${nid}/link-types/${linkTypeId}/properties/reorder`,
          headers: h,
          payload: { ordered_ids: [] },
        });
        assert.equal(res.statusCode, 200, res.body?.toString());
        assert.deepEqual(activitySince(ctx, before), [
          `link_type:${linkTypeId}:updated:link type "reorder-связь"`,
        ]);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
