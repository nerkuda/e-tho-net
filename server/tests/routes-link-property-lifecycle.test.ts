/**
 * Integration tests for the unified link-property ↔ link-type lifecycle
 * (задача d7177d1d, требование 09f692ff). Один POST свойства-связи
 * создаёт и свойство, и тип связи; один DELETE удаляет оба; ответ
 * несёт `links_becoming_structural` — число рёбер, ставших структурными
 * после удаления типа связи.
 *
 * Также покрывает контракты:
 *   * GET /properties для свойства-связи возвращает `types_source_count` /
 *     `types_target_count`;
 *   * POST /link-types → 422, DELETE /link-types → 422
 *     (служебный CRUD, пользовательский идёт через свойство);
 *   * PATCH /thought-types/{id}/properties/{pid} принимает `side` и
 *     `allowed_target_type_ids` / `allowed_source_type_ids`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent, PropertyRegistryUpdatedData } from '@etn/shared';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
} from './rest-helpers.js';

describe(
  '/properties link-property lifecycle (0.8.1, d7177d1d, 09f692ff)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('полный цикл: POST создаёт свойство + link_type, DELETE удаляет оба и возвращает links_becoming_structural', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        // Один POST = и свойство, и тип связи (требование 09f692ff).
        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'работает в',
            value_type: 'link',
            name_forward: 'работает в',
            name_reverse: 'сотрудники',
            link_color: '#abcdef',
          },
        });
        assert.equal(createRes.statusCode, 201, createRes.body?.toString());
        const created = createRes.json().data as {
          id: string;
          name: string;
          value_type: string;
          config: { link_type_id: string; direction?: string } | null;
        };
        assert.equal(created.name, 'работает в');
        assert.equal(created.value_type, 'link');
        assert.ok(created.config?.link_type_id, 'config.link_type_id заполнен');
        const linkTypeId = created.config.link_type_id;

        // Подтверждаем, что link_type существует через GET /link-types.
        const ltList = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types`,
          headers: h,
        });
        assert.equal(ltList.statusCode, 200);
        const linkTypes = ltList.json().data as Array<{
          id: string;
          name_forward: string;
          name_reverse: string;
        }>;
        const lt = linkTypes.find((t) => t.id === linkTypeId);
        assert.ok(lt, 'link_type присутствует в каталоге');
        assert.equal(lt.name_forward, 'работает в');
        assert.equal(lt.name_reverse, 'сотрудники');

        // Подключаем свойство к типу мысли и создаём живое ребро.
        const personRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Персона' },
        });
        assert.equal(personRes.statusCode, 201, personRes.body?.toString());
        const person = (personRes.json().data as { id: string }).id;

        const companyRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Фирма' },
        });
        assert.equal(companyRes.statusCode, 201);
        const company = (companyRes.json().data as { id: string }).id;

        // Подключаем свойство к обоим типам (через property_id) — запоминаем
        // id привязок для отвязки перед DELETE.
        const attachP = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${person}/properties`,
          headers: h,
          payload: { property_id: created.id, required: false },
        });
        assert.equal(attachP.statusCode, 201, attachP.body?.toString());
        const personBindingId = (attachP.json().data as { id: string }).id;

        const attachC = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${company}/properties`,
          headers: h,
          payload: { property_id: created.id, required: false },
        });
        assert.equal(attachC.statusCode, 201, attachC.body?.toString());
        const companyBindingId = (attachC.json().data as { id: string }).id;

        // Создаём мысли и связь — она обнулит type_id после удаления свойства.
        const pRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thoughts`,
          headers: h,
          payload: { title: 'Иванов', type_id: person },
        });
        assert.equal(pRes.statusCode, 201);
        const p = (pRes.json().data as { id: string }).id;

        const cRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thoughts`,
          headers: h,
          payload: { title: '1С', type_id: company },
        });
        assert.equal(cRes.statusCode, 201);
        const c = (cRes.json().data as { id: string }).id;

        const linkRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thoughts/batch`,
          headers: h,
          payload: {
            ids: [p],
            op: 'link_parents',
            args: { parent_ids: [c], link_type_id: linkTypeId },
          },
        });
        assert.equal(linkRes.statusCode, 200, linkRes.body?.toString());
        // Подтверждаем, что ребро создано: счётчик /link-types/counts равен 1.
        const ltCounts = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types/counts`,
          headers: h,
        });
        assert.equal(ltCounts.statusCode, 200);
        const ltCount = (ltCounts.json().data as Record<string, number>)[linkTypeId];
        assert.equal(ltCount, 1, 'одно ребро с этим типом связи');
        void p; void c;

        // GET /properties: для свойства-связи — счётчики сторон.
        const getRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties/${created.id}`,
          headers: h,
        });
        assert.equal(getRes.statusCode, 200);
        const detail = getRes.json().data as {
          types_count: number;
          types_source_count?: number;
          types_target_count?: number;
          binding_source_type_ids?: string[];
          binding_target_type_ids?: string[];
          values_count: number;
        };
        assert.equal(detail.types_count, 2, 'оба типа подключили свойство');
        assert.equal(detail.types_source_count, 2, 'оба со стороны source');
        assert.equal(detail.types_target_count, 0, 'никто со стороны target');
        assert.deepEqual(
          new Set(detail.binding_source_type_ids),
          new Set([person, company]),
          'detail: id типов привязок стороны источника',
        );
        assert.deepEqual(detail.binding_target_type_ids, [], 'detail: сторона назначения пуста');

        // Список справочника несёт те же производные типы привязок (из них
        // внетиповая строка и массовый диалог строят ограничение значения).
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
        });
        assert.equal(listRes.statusCode, 200);
        const listEntry = (listRes.json().data as Array<{
          id: string;
          binding_source_type_ids?: string[];
          binding_target_type_ids?: string[];
        }>).find((p) => p.id === created.id);
        assert.ok(listEntry, 'свойство есть в списке справочника');
        assert.deepEqual(
          new Set(listEntry.binding_source_type_ids),
          new Set([person, company]),
          'list: id типов привязок стороны источника',
        );
        assert.deepEqual(listEntry.binding_target_type_ids, [], 'list: сторона назначения пуста');

        // Отвязываем свойство от обоих типов, чтобы DELETE прошёл. Маршрут
        // DELETE …/properties/:propertyId адресует привязку (binding id), не
        // реестровое свойство.
        for (const [typeId, bindingId] of [
          [person, personBindingId],
          [company, companyBindingId],
        ] as const) {
          const detach = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${nid}/thought-types/${typeId}/properties/${bindingId}`,
            headers: h,
          });
          assert.equal(detach.statusCode, 204, detach.body?.toString());
        }

        // DELETE свойства-связи: возвращает 200 + links_becoming_structural = 1.
        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/properties/${created.id}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 200, delRes.body?.toString());
        const delBody = delRes.json().data as {
          id: string;
          links_becoming_structural: number | null;
        };
        assert.equal(delBody.id, created.id);
        assert.equal(delBody.links_becoming_structural, 1, 'ребро стало структурным');

        // Подтверждаем, что link_type тоже удалён.
        const ltListAfter = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types`,
          headers: h,
        });
        const ltAfter = (ltListAfter.json().data as Array<{ id: string }>).find(
          (t) => t.id === linkTypeId,
        );
        assert.equal(ltAfter, undefined, 'link_type удалён вместе со свойством');

        // Счётчик /link-types/counts после удаления — 0 (ребро потеряло type_id).
        const ltCountsAfter = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types/counts`,
          headers: h,
        });
        assert.equal(ltCountsAfter.statusCode, 200);
        const ltCountAfter = (ltCountsAfter.json().data as Record<string, number>)[
          linkTypeId
        ] ?? 0;
        assert.equal(ltCountAfter, 0, 'ребро обнулило type_id');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('справочник отдаёт типы привязок по сторонам — источник и назначение (f8f8fa49)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'Место работы',
            value_type: 'link',
            name_forward: 'Место работы',
            name_reverse: 'Сотрудники',
          },
        });
        assert.equal(createRes.statusCode, 201, createRes.body?.toString());
        const property = createRes.json().data as { id: string };

        const mkType = async (name: string): Promise<string> => {
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/thought-types`,
            headers: h,
            payload: { name },
          });
          assert.equal(res.statusCode, 201, res.body?.toString());
          return (res.json().data as { id: string }).id;
        };
        const person = await mkType('Персона');
        const org = await mkType('Организация');

        for (const [typeId, side] of [
          [person, 'source'],
          [org, 'target'],
        ] as const) {
          const attach = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/thought-types/${typeId}/properties`,
            headers: h,
            payload: { property_id: property.id, required: false, side },
          });
          assert.equal(attach.statusCode, 201, attach.body?.toString());
        }

        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
        });
        assert.equal(listRes.statusCode, 200);
        const entry = (listRes.json().data as Array<{
          id: string;
          binding_source_type_ids?: string[];
          binding_target_type_ids?: string[];
        }>).find((p) => p.id === property.id);
        assert.ok(entry, 'свойство есть в списке');
        assert.deepEqual(entry.binding_source_type_ids, [person], 'источник — Персона');
        assert.deepEqual(entry.binding_target_type_ids, [org], 'назначение — Организация');

        const detailRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties/${property.id}`,
          headers: h,
        });
        assert.equal(detailRes.statusCode, 200);
        const detail = detailRes.json().data as {
          binding_source_type_ids?: string[];
          binding_target_type_ids?: string[];
        };
        assert.deepEqual(detail.binding_source_type_ids, [person]);
        assert.deepEqual(detail.binding_target_type_ids, [org]);

        // Скалярные свойства производных полей не несут.
        const scalarRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'Заметка', value_type: 'text' },
        });
        assert.equal(scalarRes.statusCode, 201);
        const scalarId = (scalarRes.json().data as { id: string }).id;
        const scalarList = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
        });
        const scalarEntry = (scalarList.json().data as Array<Record<string, unknown>>).find(
          (p) => p['id'] === scalarId,
        );
        assert.ok(scalarEntry);
        assert.equal('binding_source_type_ids' in scalarEntry, false);
        assert.equal('binding_target_type_ids' in scalarEntry, false);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST /link-types → 422, DELETE /link-types → 422 (служебный CRUD)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const postRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/link-types`,
          headers: h,
          payload: { name_forward: 'foo', name_reverse: 'bar' },
        });
        assert.equal(postRes.statusCode, 422);
        const postErr = postRes.json() as { error: { code: string; details: { hint: string } } };
        assert.equal(postErr.error.code, 'VALIDATION_ERROR');
        assert.match(postErr.error.details.hint, /\/properties/);

        // Создаём link-type через свойство — нужен id для DELETE-проверки.
        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'служебный',
            value_type: 'link',
            name_forward: 'служебный',
            name_reverse: 'обратный',
          },
        });
        assert.equal(createRes.statusCode, 201);
        const ltId = (
          createRes.json().data as { config: { link_type_id: string } | null }
        ).config!.link_type_id;

        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/link-types/${ltId}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 422);
        const delErr = delRes.json() as { error: { code: string; details: { hint: string } } };
        assert.equal(delErr.error.code, 'VALIDATION_ERROR');
        assert.match(delErr.error.details.hint, /\/properties/);

        // PATCH /link-types отвергает правку имён — 422.
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/link-types/${ltId}`,
          headers: h,
          payload: { name_forward: 'новое' },
        });
        assert.equal(patchRes.statusCode, 422, patchRes.body?.toString());

        // Но оформление (color) — пропускает.
        const colorRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/link-types/${ltId}`,
          headers: h,
          payload: { color: '#ff0000' },
        });
        assert.equal(colorRes.statusCode, 200, colorRes.body?.toString());
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('переименование типа связи — только через PATCH /properties: пара следует за типом, событие реестра, коллизия 409 (a43e32a2)', async () => {
      const ctx = await buildRestContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'пара',
            value_type: 'link',
            name_forward: 'вперёд',
            name_reverse: 'назад',
          },
        });
        assert.equal(createRes.statusCode, 201, createRes.body);
        const prop = createRes.json().data as {
          id: string;
          name: string;
          config: { link_type_id: string };
        };
        seen.length = 0;

        // `/link-types` имена не меняет (служебный CRUD): 422 с подсказкой,
        // пара и реестр не тронуты, событий нет.
        const ltPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/link-types/${prop.config.link_type_id}`,
          headers: h,
          payload: { name_forward: 'нельзя' },
        });
        assert.equal(ltPatch.statusCode, 422, ltPatch.body);
        const ltErr = ltPatch.json() as { error: { code: string; details: { field: string } } };
        assert.equal(ltErr.error.code, 'VALIDATION_ERROR');
        assert.equal(ltErr.error.details.field, 'name_forward');
        assert.equal(seen.length, 0, 'попытка правки имён через /link-types событий не даёт');

        // Канонический путь переименования — свойство-связь: тип и имя пары
        // меняются в одной транзакции, реестр получает событие.
        const rename = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${prop.id}`,
          headers: h,
          payload: { name_forward: 'новое-вперёд' },
        });
        assert.equal(rename.statusCode, 200, rename.body);
        const renamed = rename.json().data as { name: string };
        assert.equal(renamed.name, 'новое-вперёд', 'имя пары следует за типом (38eaa15c)');
        const ltAfter = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types/${prop.config.link_type_id}`,
          headers: h,
        });
        assert.equal(
          (ltAfter.json().data as { name_forward: string }).name_forward,
          'новое-вперёд',
        );
        const propertyEvents = seen.filter((e) => e.type === 'property-registry.updated');
        assert.equal(propertyEvents.length, 1, 'событие реестра ровно одно');
        const eventData = propertyEvents[0]!.data as PropertyRegistryUpdatedData;
        assert.equal(eventData.id, prop.id);
        assert.deepEqual(eventData.changes, { name_forward: 'новое-вперёд' });

        // Коллизия нового имени — 409 DUPLICATE с понятными деталями (не 500);
        // транзакция откатывается, имя не меняется.
        const occupied = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'занято', value_type: 'text' },
        });
        assert.equal(occupied.statusCode, 201, occupied.body);
        const occupiedId = (occupied.json().data as { id: string }).id;
        const clash = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${prop.id}`,
          headers: h,
          payload: { name_forward: 'занято' },
        });
        assert.equal(clash.statusCode, 409, clash.body);
        const clashErr = clash.json() as {
          error: {
            code: string;
            details: { conflict_property_id: string; property_id: string };
          };
        };
        assert.equal(clashErr.error.code, 'DUPLICATE');
        assert.equal(clashErr.error.details.conflict_property_id, occupiedId);
        assert.equal(
          clashErr.error.details.property_id,
          occupiedId,
          'маршрут дублирует конфликт в details.property_id',
        );
        const afterClash = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties/${prop.id}`,
          headers: h,
        });
        assert.equal((afterClash.json().data as { name: string }).name, 'новое-вперёд');

        // Коллизия с НАДГРОБИЕМ слоя: физическая строка `deleted = 1`
        // занимает `UNIQUE (name_key, layer_id)`, хотя `properties_v` её не
        // показывает. Регресс физической проверки в `assertRenameAvailable`
        // ловится здесь: без неё UPDATE упирается в UNIQUE и даёт 500.
        const tombstoneId = randomUUID();
        const nowIso = new Date().toISOString();
        ctx.ndb
          .prepare(
            `INSERT INTO properties
               (id, layer_id, deleted, name, name_key, value_type, created_at, updated_at)
             VALUES (?, ?, 1, ?, type_name_key(?), 'text', ?, ?)`,
          )
          .run(
            tombstoneId,
            ctx.ndb.layerId,
            'надгробие-пары',
            'надгробие-пары',
            nowIso,
            nowIso,
          );

        const tombClash = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${prop.id}`,
          headers: h,
          payload: { name_forward: 'надгробие-пары' },
        });
        assert.equal(tombClash.statusCode, 409, tombClash.body);
        const tombErr = tombClash.json() as {
          error: {
            code: string;
            details: { conflict_property_id: string; property_id: string };
          };
        };
        assert.equal(tombErr.error.code, 'DUPLICATE');
        assert.equal(tombErr.error.details.conflict_property_id, tombstoneId);
        assert.equal(tombErr.error.details.property_id, tombstoneId);
        const tombRow = ctx.ndb
          .prepare('SELECT deleted, name FROM properties WHERE id = ? AND layer_id = ?')
          .get(tombstoneId, ctx.ndb.layerId) as { deleted: number; name: string };
        assert.equal(tombRow.deleted, 1, 'надгробие не «пробуждено»');
        assert.equal(tombRow.name, 'надгробие-пары');
        const afterTomb = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties/${prop.id}`,
          headers: h,
        });
        assert.equal((afterTomb.json().data as { name: string }).name, 'новое-вперёд');
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });

    it('PATCH /thought-types/{id}/properties/{pid} принимает side, allowed_target_type_ids и allowed_source_type_ids', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const srcRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Источник' },
        });
        assert.equal(srcRes.statusCode, 201);
        const src = (srcRes.json().data as { id: string }).id;

        const tgtRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: h,
          payload: { name: 'Назначение' },
        });
        assert.equal(tgtRes.statusCode, 201);
        const tgt = (tgtRes.json().data as { id: string }).id;

        // Создаём свойство-связь с указанием стороны source.
        const propRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'связь',
            value_type: 'link',
            name_forward: 'связь',
            name_reverse: 'обратная',
          },
        });
        assert.equal(propRes.statusCode, 201);
        const prop = propRes.json().data as { id: string };

        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${src}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });
        assert.equal(attachRes.statusCode, 201);
        const bindingId = (attachRes.json().data as { id: string }).id;

        // PATCH side='source' + allowed_target_type_ids — должно сработать.
        const patchSide = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/thought-types/${src}/properties/${bindingId}`,
          headers: h,
          payload: { side: 'source', allowed_target_type_ids: [tgt] },
        });
        assert.equal(patchSide.statusCode, 200, patchSide.body?.toString());
        const sideBody = patchSide.json().data as {
          side: string | null;
          config: { allowed_target_type_ids?: string[] } | null;
        };
        assert.equal(sideBody.side, 'source');
        assert.deepEqual(sideBody.config?.allowed_target_type_ids, [tgt]);

        // Невалидный side → 422.
        const badSide = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/thought-types/${src}/properties/${bindingId}`,
          headers: h,
          payload: { side: 'sideways' },
        });
        assert.equal(badSide.statusCode, 422, badSide.body?.toString());

        // value_type / config / name в PATCH → 422 (только роль в типе).
        const natureRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/thought-types/${src}/properties/${bindingId}`,
          headers: h,
          payload: { value_type: 'text' },
        });
        assert.equal(natureRes.statusCode, 422, natureRes.body?.toString());
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST /thought-types/{id}/properties с side создаёт привязку с указанной стороной (ошибка 9f579e69)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const mkType = async (name: string): Promise<string> => {
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/thought-types`,
            headers: h,
            payload: { name },
          });
          assert.equal(res.statusCode, 201);
          return (res.json().data as { id: string }).id;
        };
        const source = await mkType('Источник');
        const target = await mkType('Назначение');

        const propRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'связь',
            value_type: 'link',
            name_forward: 'связь',
            name_reverse: 'обратная',
          },
        });
        assert.equal(propRes.statusCode, 201);
        const prop = (propRes.json().data as { id: string }).id;

        // «Добавить тип» в таблицу «Типы источников»: side='source'.
        const attachSrc = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${source}/properties`,
          headers: h,
          payload: { property_id: prop, required: false, side: 'source' },
        });
        assert.equal(attachSrc.statusCode, 201, attachSrc.body?.toString());
        const srcSide = (attachSrc.json().data as { side: string | null }).side;
        assert.equal(srcSide, 'source');

        // Та же привязка со стороны назначения: side='target'.
        const attachTgt = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${target}/properties`,
          headers: h,
          payload: { property_id: prop, required: true, side: 'target' },
        });
        assert.equal(attachTgt.statusCode, 201, attachTgt.body?.toString());
        const tgtSide = (attachTgt.json().data as { side: string | null }).side;
        assert.equal(tgtSide, 'target');

        // Переоткрытие: стороны видны в эффективном списке типа.
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/thought-types/${target}/properties`,
          headers: h,
        });
        assert.equal(listRes.statusCode, 200);
        const rows = listRes.json().data as Array<{
          property_id: string;
          side: string | null;
          required: boolean;
        }>;
        const row = rows.find((r) => r.property_id === prop);
        assert.ok(row, 'привязка видна в списке');
        assert.equal(row.side, 'target');
        assert.equal(row.required, true);

        // Невалидная сторона → 422.
        const badSide = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types/${source}/properties`,
          headers: h,
          payload: { property_id: prop, side: 'sideways' },
        });
        assert.equal(badSide.statusCode, 422, badSide.body?.toString());
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH value_type скаляр ↔ связь возвращает 422 VALIDATION_ERROR (требование 5a82c709)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'поле', value_type: 'text' },
        });
        assert.equal(createRes.statusCode, 201);
        const propId = (createRes.json().data as { id: string }).id;

        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${propId}`,
          headers: h,
          payload: { value_type: 'link' },
        });
        assert.equal(patchRes.statusCode, 422, patchRes.body?.toString());
        const body = patchRes.json() as {
          error: { code: string; details: { reason?: string } };
        };
        assert.equal(body.error.code, 'VALIDATION_ERROR');
        assert.match(body.error.details.reason ?? '', /edges|conversion/i);
      } finally {
        await closeRestContext(ctx);
      }
    });
    it('смена родителя после PATCH /properties: устаревшая версия link_type — 409, свежая — 200 (ошибка e7c077e4)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        const mkLinkProp = async (
          name: string,
        ): Promise<{ propertyId: string; linkTypeId: string }> => {
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/properties`,
            headers: h,
            payload: { name, value_type: 'link', name_forward: name, name_reverse: `${name}-rev` },
          });
          assert.equal(res.statusCode, 201, res.body?.toString());
          const data = res.json().data as { id: string; config: { link_type_id: string } };
          return { propertyId: data.id, linkTypeId: data.config.link_type_id };
        };
        const getLt = async (id: string): Promise<{ version: number; parent_id: string | null }> => {
          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${nid}/link-types/${id}`,
            headers: h,
          });
          assert.equal(res.statusCode, 200, res.body?.toString());
          return res.json().data as { version: number; parent_id: string | null };
        };
        const patchLt = async (
          id: string,
          expectedVersion: number,
          parentId: string | null,
        ): Promise<number> => {
          const res = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${nid}/link-types/${id}`,
            headers: { ...h, 'if-match': String(expectedVersion) },
            payload: { parent_id: parentId },
          });
          return res.statusCode;
        };

        const a = await mkLinkProp('prop-a');
        const b = await mkLinkProp('prop-b');
        const before = await getLt(a.linkTypeId);

        // Один «Применить» клиента: PATCH /properties синхронизирует связанный
        // link_type (пара имён и оформление) и поднимает его версию.
        const propPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${a.propertyId}`,
          headers: h,
          payload: { name: 'prop-a', name_forward: 'prop-a', name_reverse: 'prop-a-rev', link_color: '#123456' },
        });
        assert.equal(propPatch.statusCode, 200, propPatch.body?.toString());
        const bumped = await getLt(a.linkTypeId);
        assert.equal(bumped.version, before.version + 1, 'PATCH /properties поднял версию link_type');

        // Следующий вызов со устаревшей версией (как делал клиент) — конфликт.
        assert.equal(
          await patchLt(a.linkTypeId, before.version, b.linkTypeId),
          409,
          'устаревшая версия даёт VERSION_CONFLICT',
        );

        // Свежая версия из GET (логика фикса) — PATCH проходит.
        const fresh = await getLt(a.linkTypeId);
        assert.equal(await patchLt(a.linkTypeId, fresh.version, b.linkTypeId), 200, 'свежая версия проходит');
        assert.equal((await getLt(a.linkTypeId)).parent_id, b.linkTypeId);

        // Обратный сценарий: снять родителя (на корневой тип) свежей версией.
        const cur = await getLt(a.linkTypeId);
        assert.equal(await patchLt(a.linkTypeId, cur.version, null), 200, 'снятие родителя проходит');

        // Реальная конкурентная правка (версия изменена извне) — по-прежнему 409.
        const v = (await getLt(a.linkTypeId)).version;
        assert.equal(await patchLt(a.linkTypeId, v, b.linkTypeId), 200, 'первый из конкурентов проходит');
        assert.equal(await patchLt(a.linkTypeId, v, null), 409, 'второй конфликтует');
      } finally {
        await closeRestContext(ctx);
      }
    });    // Регрессия ошибки f0e194a3: REST-привязка свойства к типу связи писалась
    // в журнал как изменение ТИПА МЫСЛИ (`thought_type`). Снимок — вид и имя
    // типа-владельца, как у MCP-пути (требование b0c7a57c).
    it('привязка свойства к типу связи: журнал — link_type с именем типа-владельца (f0e194a3)', async () => {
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

        // Скалярное свойство для привязки к типу связи.
        const scalar = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: { name: 'вес-привязки', value_type: 'text' },
        });
        assert.equal(scalar.statusCode, 201, scalar.body?.toString());
        const scalarId = (scalar.json().data as { id: string }).id;

        const before = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM activity_log')
            .get() as { c: number }
        ).c;
        const attach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/link-types/${linkTypeId}/properties`,
          headers: h,
          payload: { property_id: scalarId, required: false },
        });
        assert.equal(attach.statusCode, 201, attach.body?.toString());

        const rows = ctx.ndb
          .prepare(
            `SELECT action, entity_type, entity_id, entity_title FROM activity_log
              ORDER BY rowid ASC`,
          )
          .all()
          .slice(before) as Array<{
          action: string;
          entity_type: string;
          entity_id: string;
          entity_title: string;
        }>;
        assert.deepEqual(
          rows.map((r) => `${r.entity_type}:${r.entity_id}:${r.action}:${r.entity_title}`),
          [`link_type:${linkTypeId}:updated:link type "входит-в"`],
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

  },
);
