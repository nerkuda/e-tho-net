/**
 * Интеграционные тесты REST-маршрутов отборов типов мыслей
 * (задача 65de7eaa; контракты b90bb6e6, 95273103, c643fd7b).
 *
 * Покрывает:
 *   * CRUD отборов: create/list/get/patch/delete + If-Match + DUPLICATE/NOT_FOUND;
 *   * `POST /thoughts/{id}/views/{view}/run` — happy path с подстановкой токена
 *     `$thought.[version]`, ветвимая выборка работ версии;
 *   * `run` с неразрешимым токеном — `{ data: [], meta.unresolved: [...] }`,
 *     200 OK без 404/500;
 *   * `run` с токеном `$thought.[tags]` (multiple) в скалярной операции →
 *     422 ещё на сохранении отбора (дубликат требования 12fccde9 на REST);
 *   * `meta.effective` в `GET .../views?include_effective=true` — эффективный
 *     набор с учётом предков;
 *   * события `thought-type-view.created/updated/deleted/run` через
 *     `pubsub.subscribe` — сценарий «второй клиент видит изменение без
 *     перезахода»;
 *   * уважение слою: правка в слое видна только при чтении с тем же слоем;
 *     клиент в основе правок слоя не видит (layer-visibility);
 *   * слияние слоя (`etn.layers.merge`) — после него все видят новое;
 *   * заголовок слоя — `?layer_id=` или `X-Etn-Layer` принимается и применяется.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent } from '@etn/shared';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
  clientHeaders,
} from './rest-helpers.js';
import { seedThoughtRefProperty } from './seed-thought-ref.js';

/** Create a child of HOME and return its id. */
async function createChild(ctx: RestTestContext, title: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload: {
      title,
      create_link: { direction: 'parent', target_thought_id: ctx.homeId },
    },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

/** Create a thought type and return its id. */
async function createThoughtType(
  ctx: RestTestContext,
  name: string,
  parentId: string | null = null,
): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types`,
    headers: authHeaders(ctx),
    payload: { name, parent_id: parentId },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

/**
 * Создать реестровое text-свойство с фиксированным (или случайным) именем и
 * подключить его к типу мысли. Имя глобально уникально в сети; если нужна
 * переносимость свойства между типами (для сценариев «контекстная мысль
 * другого типа»), передавайте `uniqueName` явно, иначе будет сгенерирован
 * случайный суффикс.
 *
 * Возвращает `{ id, name }`: `id` — реестровый UUID (нужен для
 * `definition.properties[].property_id` движка отбора, 03-server-api.md
 * §6.10 и `thought-type-views-service.ts`), `name` — имя свойства (для
 * `PUT /thoughts/{id}/properties/{name}` и для токена `$thought.[name]`).
 */
async function attachTextProperty(
  ctx: RestTestContext,
  typeId: string,
  propName: string,
  uniqueName?: string,
): Promise<{ id: string; name: string }> {
  const finalName = uniqueName ?? `${propName}-${randomUUID().slice(0, 8)}`;
  // 1. Create registry property.
  const regRes = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/properties`,
    headers: authHeaders(ctx),
    payload: { name: finalName, value_type: 'text' },
  });
  assert.equal(regRes.statusCode, 201, regRes.body?.toString());
  const propId = (regRes.json().data as { id: string }).id;
  // 2. Attach to the thought type.
  const attachRes = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
    headers: authHeaders(ctx),
    payload: { property_id: propId, required: false },
  });
  assert.equal(attachRes.statusCode, 201, attachRes.body?.toString());
  return { id: propId, name: finalName };
}

/** Set a text property value on a thought. */
async function setTextProperty(
  ctx: RestTestContext,
  thoughtId: string,
  propName: string,
  value: string,
): Promise<void> {
  const res = await ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${propName}`,
    headers: authHeaders(ctx),
    payload: { value },
  });
  assert.equal(res.statusCode, 200, res.body?.toString());
}

/** Create a thought with a type and a property value in one shot. */
async function createTypedChildWithValue(
  ctx: RestTestContext,
  title: string,
  typeId: string,
  propName: string,
  value: string,
): Promise<string> {
  const id = await createChild(ctx, title);
  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${id}`,
    headers: authHeaders(ctx),
    payload: { type_id: typeId },
  });
  await setTextProperty(ctx, id, propName, value);
  return id;
}

/**
 * Набор для проверки сортировок run (ошибка 4dd14aa3): контекстная мысль +
 * три типизированные мысли. Названия даны НЕ в алфавитном порядке
 * («Яблоко»/«Арбуз»/«Киви»), чтобы порядок «по названию» не совпадал с
 * «по дате создания» случайно.
 */
async function buildSortFixture(ctx: RestTestContext): Promise<{
  typeId: string;
  contextThought: string;
  a: string;
  b: string;
  c: string;
}> {
  const h = authHeaders(ctx);
  const typeId = await createThoughtType(ctx, 'task');
  const typed = async (title: string): Promise<string> => {
    const id = await createChild(ctx, title);
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/networks/${ctx.networkId}/thoughts/${id}`,
      headers: h,
      payload: { type_id: typeId },
    });
    assert.equal(res.statusCode, 200, res.body?.toString());
    return id;
  };
  const a = await typed('Яблоко');
  const b = await typed('Арбуз');
  const c = await typed('Киви');
  const contextThought = await typed('Контекст');
  return { typeId, contextThought, a, b, c };
}

/** Явно задать `created_at`/`updated_at` мысли (детерминированные порядки). */
function setTimestamps(
  ctx: RestTestContext,
  thoughtId: string,
  created: string,
  updated: string,
): void {
  ctx.ndb
    .prepare('UPDATE thoughts SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(created, updated, thoughtId);
}

/** Создать отбор с заданным определением и вернуть `viewId`. */
async function createSortView(
  ctx: RestTestContext,
  typeId: string,
  name: string,
  sort: string,
  order: string,
): Promise<string> {
  const definition = JSON.stringify({ type_ids: [typeId], sort, order });
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
    headers: authHeaders(ctx),
    payload: { name, definition },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as ViewDto).id;
}

interface ViewDto {
  id: string;
  thought_type_id: string;
  name: string;
  name_key: string;
  description: string | null;
  definition: string;
  position: number;
  is_default: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
}

describe(
  '/thought-types/{id}/views routes (задача 65de7eaa)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    describe('CRUD', () => {
      it('POST + GET + list + PATCH + DELETE happy path with If-Match', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          // POST — create a view.
          const definition = JSON.stringify({ keywords: 'alpha', sort: 'alpha', order: 'asc' });
          const created = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: {
              name: 'Активные',
              description: 'мысли с подстрокой alpha',
              definition,
              position: 1,
              is_default: false,
            },
          });
          assert.equal(created.statusCode, 201, created.body?.toString());
          const createdView = created.json().data as ViewDto;
          assert.equal(createdView.thought_type_id, typeId);
          assert.equal(createdView.name, 'Активные');
          assert.equal(createdView.name_key, 'активные');
          assert.equal(createdView.position, 1);
          assert.equal(createdView.is_default, false);
          assert.equal(createdView.version, 1);

          // GET by id.
          const get = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: h,
          });
          assert.equal(get.statusCode, 200);
          assert.equal((get.json().data as ViewDto).name, 'Активные');

          // List.
          const list = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
          });
          assert.equal(list.statusCode, 200);
          assert.deepEqual((list.json().data as ViewDto[]).map((v) => v.id), [createdView.id]);

          // PATCH (rename + position) — correct If-Match bumps version.
          const patch = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: { ...h, 'if-match': '1' },
            payload: { name: 'Архив', position: 5 },
          });
          assert.equal(patch.statusCode, 200, patch.body?.toString());
          const patched = patch.json().data as ViewDto;
          assert.equal(patched.name, 'Архив');
          assert.equal(patched.position, 5);
          assert.equal(patched.version, 2);

          // PATCH with stale version → 409.
          const conflict = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: { ...h, 'if-match': '1' },
            payload: { name: 'Другой' },
          });
          assert.equal(conflict.statusCode, 409);
          assert.equal(conflict.json().error.code, 'VERSION_CONFLICT');

          // DELETE with stale version → 409.
          const delConflict = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: { ...h, 'if-match': '1' },
          });
          assert.equal(delConflict.statusCode, 409);

          // DELETE with current version → 204.
          const del = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: { ...h, 'if-match': '2' },
          });
          assert.equal(del.statusCode, 204);

          // 404 на повторный GET.
          const gone = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${createdView.id}`,
            headers: h,
          });
          assert.equal(gone.statusCode, 404);
        } finally {
          await closeRestContext(ctx);
        }
      });

      // Регрессия ошибки f0e194a3, п. 3: REST-маршруты отборов типа не писали
      // строк журнала активности. Пишем строку обновления типа-владельца
      // (`thought_type`, action `updated`) на каждое создание/правку/удаление
      // отбора (решение оркестратора b0aa157f — без вида `type_view`).
      it('журнал активности: create/patch/delete отбора — строка обновления владельца (f0e194a3)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task-журнал-отборов');
          const ownerRows = (): Array<{
            action: string;
            entity_type: string;
            entity_id: string;
            entity_title: string;
          }> =>
            ctx.ndb
              .prepare(
                `SELECT action, entity_type, entity_id, entity_title FROM activity_log
                  WHERE entity_id = ? ORDER BY rowid ASC`,
              )
              .all(typeId) as Array<{
              action: string;
              entity_type: string;
              entity_id: string;
              entity_title: string;
            }>;
          const expected = `thought_type:${typeId}:updated:thought type "task-журнал-отборов"`;
          const definition = JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' });

          let mark = ownerRows().length;
          const created = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'Отбор-журнал', definition },
          });
          assert.equal(created.statusCode, 201, created.body?.toString());
          const viewId = (created.json().data as ViewDto).id;
          assert.deepEqual(
            ownerRows()
              .slice(mark)
              .map((r) => `${r.entity_type}:${r.entity_id}:${r.action}:${r.entity_title}`),
            [expected],
          );

          mark = ownerRows().length;
          const patched = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${viewId}`,
            headers: { ...h, 'if-match': '1' },
            payload: { name: 'Отбор-журнал-2' },
          });
          assert.equal(patched.statusCode, 200, patched.body?.toString());
          assert.deepEqual(
            ownerRows()
              .slice(mark)
              .map((r) => `${r.entity_type}:${r.entity_id}:${r.action}:${r.entity_title}`),
            [expected],
          );

          mark = ownerRows().length;
          const deleted = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${viewId}`,
            headers: { ...h, 'if-match': '2' },
          });
          assert.equal(deleted.statusCode, 204, deleted.body?.toString());
          assert.deepEqual(
            ownerRows()
              .slice(mark)
              .map((r) => `${r.entity_type}:${r.entity_id}:${r.action}:${r.entity_title}`),
            [expected],
          );
        } finally {
          await closeRestContext(ctx);
        }
      });

      // Ошибка 1cd2b6db: PATCH/DELETE (и GET one) не сверяли владельца —
      // отбор чужого типа правился/удалялся по прямому id, а событие несло
      // `thought_type_id` из пути вместо фактического владельца.
      it('чужой :viewId в GET/PATCH/DELETE — 404 с defined_on; событие несёт фактического владельца', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeA = await createThoughtType(ctx, 'owner-a');
          const typeB = await createThoughtType(ctx, 'owner-b');
          const definition = JSON.stringify({ keywords: 'alpha' });

          const created = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeA}/views`,
            headers: h,
            payload: { name: 'Отбор A', definition },
          });
          assert.equal(created.statusCode, 201, created.body?.toString());
          const viewId = (created.json().data as ViewDto).id;

          const foreignBase =
            `/api/v1/networks/${ctx.networkId}/thought-types/${typeB}/views/${viewId}`;

          // GET one чужого типа — 404 и фактический владелец в details.
          const foreignGet = await ctx.app.inject({
            method: 'GET',
            url: foreignBase,
            headers: h,
          });
          assert.equal(foreignGet.statusCode, 404, foreignGet.body?.toString());
          assert.equal(foreignGet.json().error.code, 'NOT_FOUND');
          assert.equal(
            (foreignGet.json().error.details as { defined_on?: string }).defined_on,
            typeA,
            'details.defined_on — фактический владелец отбора',
          );

          // PATCH чужого типа — 404, строка не изменилась.
          const foreignPatch = await ctx.app.inject({
            method: 'PATCH',
            url: foreignBase,
            headers: { ...h, 'if-match': '1' },
            payload: { name: 'Захвачено' },
          });
          assert.equal(foreignPatch.statusCode, 404, foreignPatch.body?.toString());

          const afterPatch = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeA}/views/${viewId}`,
            headers: h,
          });
          assert.equal(afterPatch.statusCode, 200);
          assert.equal((afterPatch.json().data as ViewDto).name, 'Отбор A');
          assert.equal((afterPatch.json().data as ViewDto).version, 1);

          // DELETE чужого типа — 404, строка жива.
          const foreignDelete = await ctx.app.inject({
            method: 'DELETE',
            url: foreignBase,
            headers: { ...h, 'if-match': '1' },
          });
          assert.equal(foreignDelete.statusCode, 404, foreignDelete.body?.toString());
          assert.equal(
            (
              await ctx.app.inject({
                method: 'GET',
                url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeA}/views/${viewId}`,
                headers: h,
              })
            ).statusCode,
            200,
          );

          // Событие правки СВОЕГО отбора несёт фактического владельца (typeA):
          // путь теперь обязан совпадать с ним.
          const pubsub = ctx.app.pubsub;
          const received: AnyRealtimeEvent[] = [];
          const unsubscribe = pubsub.subscribe(
            ctx.networkId,
            (event: AnyRealtimeEvent) => received.push(event),
          );
          try {
            const ownPatch = await ctx.app.inject({
              method: 'PATCH',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeA}/views/${viewId}`,
              headers: { ...h, 'if-match': '1' },
              payload: { description: 'своя правка' },
            });
            assert.equal(ownPatch.statusCode, 200, ownPatch.body?.toString());
            await new Promise((r) => setImmediate(r));
            const updatedEvent = received.find((e) => e.type === 'thought-type-view.updated');
            assert.ok(updatedEvent, 'событие updated должно быть доставлено');
            const data = updatedEvent!.data as { thought_type_id: string; view_id: string };
            assert.equal(data.thought_type_id, typeA);
            assert.equal(data.view_id, viewId);
          } finally {
            unsubscribe();
          }
        } finally {
          await closeRestContext(ctx);
        }
      });

      // Ошибка 2dc32e85: снятие прежнего дефолта материализует тень предковой
      // строки, а её имя уже занято живой строкой слоя → сырой SQLITE_CONSTRAINT
      // (500) вместо доменного 409.
      it('репро 2dc32e85: дефолт в слое при живой одноимённой строке слоя — 409, не 500', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'shadow-default');
          const definition = JSON.stringify({ keywords: 'alpha' });

          const layerRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers`,
            headers: h,
            payload: { title: 'Слой коллизии дефолта' },
          });
          assert.equal(layerRes.statusCode, 201, layerRes.body?.toString());
          const layerId = (layerRes.json().data as { id: string }).id;
          const layerHeaders = { ...h, ...clientHeaders('type-default-collision') };
          const select = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
            headers: layerHeaders,
            payload: {},
          });
          assert.equal(select.statusCode, 200, select.body?.toString());

          // (3) В слое L создаём «A».
          const layerView = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: layerHeaders,
            payload: { name: 'A', definition },
          });
          assert.equal(layerView.statusCode, 201, layerView.body?.toString());
          const layerViewId = (layerView.json().data as ViewDto).id;

          // (4) В основе независимо создаём «A» с is_default (слой её не видит).
          const baseDefault = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'A', definition, is_default: true },
          });
          assert.equal(baseDefault.statusCode, 201, baseDefault.body?.toString());

          // (5) В слое создаём «B» с is_default: снятие дефолта основы
          // материализует её тень в слой и упирается в живое имя «A».
          const collision = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: layerHeaders,
            payload: { name: 'B', definition, is_default: true },
          });
          assert.equal(collision.statusCode, 409, collision.body?.toString());
          assert.equal(collision.json().error.code, 'DUPLICATE');
          assert.equal(
            (collision.json().error.details as { existing_id?: string }).existing_id,
            layerViewId,
            'details.existing_id — строка слоя, занявшая имя',
          );

          // Транзакция откатилась: «B» не создан, в слое по-прежнему только «A».
          const list = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: layerHeaders,
          });
          assert.deepEqual(
            (list.json().data as ViewDto[]).map((v) => v.name),
            ['A'],
          );
        } finally {
          await closeRestContext(ctx);
        }
      });

      // Ошибка 2dc32e85, вторая половина: UNIQUE 037 не имеет `WHERE deleted=0`,
      // поэтому надгробие слоя (удалённый или перенесённый отбор) занимает имя
      // до слияния. CREATE/PATCH по такому имени обязан давать 409 с
      // диагностикой, а не 500.
      it('надгробие отбора типа в слое занимает имя до слияния — 409, не 500', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'tombstone-name');
          const definition = JSON.stringify({ keywords: 'alpha' });

          const layerRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers`,
            headers: h,
            payload: { title: 'Слой надгробия' },
          });
          assert.equal(layerRes.statusCode, 201);
          const layerId = (layerRes.json().data as { id: string }).id;
          const layerHeaders = { ...h, ...clientHeaders('type-tombstone-name') };
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
            headers: layerHeaders,
            payload: {},
          });

          const createInLayer = async (name: string): Promise<{ id: string }> => {
            const res = await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
              headers: layerHeaders,
              payload: { name, definition },
            });
            assert.equal(res.statusCode, 201, res.body?.toString());
            return res.json().data as { id: string };
          };

          const doomed = await createInLayer('Занято');
          const other = await createInLayer('Другой');

          const del = await ctx.app.inject({
            method: 'DELETE',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${doomed.id}`,
            headers: { ...layerHeaders, 'if-match': '1' },
          });
          assert.equal(del.statusCode, 204, del.body?.toString());

          // CREATE того же имени: `*_v` надгробие не видит, физический слой — видит.
          const recreate = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: layerHeaders,
            payload: { name: 'Занято', definition },
          });
          assert.equal(recreate.statusCode, 409, recreate.body?.toString());
          assert.equal(recreate.json().error.code, 'DUPLICATE');
          assert.equal(
            (recreate.json().error.details as { existing_id?: string }).existing_id,
            doomed.id,
          );

          // PATCH на имя надгробия — тот же 409.
          const rename = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${other.id}`,
            headers: { ...layerHeaders, 'if-match': '1' },
            payload: { name: 'занято' },
          });
          assert.equal(rename.statusCode, 409, rename.body?.toString());
          assert.equal(rename.json().error.code, 'DUPLICATE');
          assert.equal(
            (rename.json().error.details as { existing_id?: string }).existing_id,
            doomed.id,
          );
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('создание без position нумерует отборы в конец списка (0,1,2…)', async () => {
        // Регрессия a62190d1: дефолт position=0 у всех отборов типа, заведённых
        // без явной позиции (так создаёт отборы клиент), делал перестановку
        // ▲/▼ обменом позиций бессмысленной — 0↔0 порядок не меняет. Теперь
        // новый отбор встаёт за максимальной видимой позицией типа.
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const definition = JSON.stringify({ keywords: 'alpha' });
          // Имена не в алфавитном порядке — порядок list обязан быть
          // порядком вставки (позиции 0,1,2), а не по имени.
          for (const name of ['Зета', 'Альфа', 'Бета']) {
            const created = await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
              headers: h,
              payload: { name, definition },
            });
            assert.equal(created.statusCode, 201, created.body?.toString());
          }

          const list = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
          });
          assert.equal(list.statusCode, 200);
          const rows = list.json().data as ViewDto[];
          assert.deepEqual(
            rows.map((v) => ({ name: v.name, position: v.position })),
            [
              { name: 'Зета', position: 0 },
              { name: 'Альфа', position: 1 },
              { name: 'Бета', position: 2 },
            ],
          );
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('POST с дублем имени в пределах типа → 409 DUPLICATE с details.existing_id', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const definition = JSON.stringify({ keywords: 'alpha' });

          const first = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'Дубликаты', definition },
          });
          assert.equal(first.statusCode, 201);

          // Регистронезависимое сравнение — поэтому «дубликаты» (со строчной «д»)
          // уже занято.
          const dup = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'дубликаты', definition },
          });
          assert.equal(dup.statusCode, 409);
          assert.equal(dup.json().error.code, 'DUPLICATE');
          const details = dup.json().error.details as {
            existing_id?: string;
            existing_name?: string;
          };
          assert.ok(details.existing_id, 'details.existing_id обязан быть');
          assert.equal(details.existing_name, 'Дубликаты');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('POST с невалидным definition → 422 VALIDATION_ERROR', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'Битый', definition: '{это не JSON' },
          });
          assert.equal(res.statusCode, 422);
          assert.equal(res.json().error.code, 'VALIDATION_ERROR');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('GET на отсутствующий viewId → 404', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${randomUUID()}`,
            headers: h,
          });
          assert.equal(res.statusCode, 404);
          assert.equal(res.json().error.code, 'NOT_FOUND');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('POST с токеном `$thought.[multiple]` в скалярной операции → 422 на сохранении (требование 12fccde9)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          // Регистрируем множественное свойство `tags`.
          const regRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/properties`,
            headers: h,
            payload: { name: 'tags', value_type: 'text', config: { multiple: true } },
          });
          assert.equal(regRes.statusCode, 201);
          const propId = (regRes.json().data as { id: string }).id;
          const attach = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
            headers: h,
            payload: { property_id: propId, required: false },
          });
          assert.equal(attach.statusCode, 201);

          // definition с `$thought.[tags]` в операции `eq` — скаляр, несовместимо.
          const definition = JSON.stringify({
            properties: [{ property: 'tags', op: 'eq', value: '$thought.[tags]' }],
          });
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'С битым токеном', definition },
          });
          assert.equal(res.statusCode, 422);
          const details = res.json().error.details as { reason?: string };
          assert.equal(details.reason, 'incompatible_operation');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('POST с лишним полем → 422 со списком неизвестных ключей', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: {
              name: 'Опечатка',
              definition: '{}',
              // опечатка клиента — `definitionn` молча бы превратился в undefined,
              // и отбор сохранился бы без `definition`. Это и есть причина
              // строгого списка ключей в parseCreateBody.
              definitionn: '{}',
            },
          });
          assert.equal(res.statusCode, 422);
          const details = res.json().error.details as { fields?: string[] };
          assert.deepEqual(details.fields, ['definitionn']);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('effective набор', () => {
      it('GET ?include_effective=true возвращает свой + унаследованный от предка', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const parentId = await createThoughtType(ctx, 'parent');
          const childId = await createThoughtType(ctx, 'child', parentId);

          const definition = JSON.stringify({ keywords: 'a' });
          // Отбор на предке.
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${parentId}/views`,
            headers: h,
            payload: { name: 'Наследуемый', definition },
          });
          // Собственный отбор на потомке.
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${childId}/views`,
            headers: h,
            payload: { name: 'Собственный', definition },
          });

          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${childId}/views?include_effective=true`,
            headers: h,
          });
          assert.equal(res.statusCode, 200);
          const meta = res.json().meta as { effective: Array<{ name: string; defined_on: string; inherited: boolean }> };
          assert.equal(meta.effective.length, 2);
          // Наследованный идёт первым (требование eaca1253 — от корня к типу).
          assert.equal(meta.effective[0]!.name, 'Наследуемый');
          assert.equal(meta.effective[0]!.inherited, true);
          assert.equal(meta.effective[0]!.defined_on, parentId);
          assert.equal(meta.effective[1]!.name, 'Собственный');
          assert.equal(meta.effective[1]!.inherited, false);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('POST /thoughts/{id}/views/{view}/run', () => {
      it('happy path: отбор «Работы версии» подставляет $thought.[version] и возвращает отфильтрованные мысли', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);

          // 1. Тип «task» + свойство «version-XXX» (text). Имя свойства
          //    суффиксируется случайно, чтобы не конфликтовать с другими
          //    тестами в реестре.
          const taskType = await createThoughtType(ctx, 'task');
          const propSuffix = randomUUID().slice(0, 8);
          const propName = `version-${propSuffix}`;
          const { id: propId } = await attachTextProperty(ctx, taskType, propName, propName);

          // 2. Создаём три мысли этого типа с разными значениями свойства.
          const v = `v-${randomUUID().slice(0, 8)}`;
          const inA = await createTypedChildWithValue(ctx, 'Задача A', taskType, propName, v);
          const inB = await createTypedChildWithValue(ctx, 'Задача B', taskType, propName, v);
          // Чужая версия — не должна попасть в выборку.
          const otherV = `v-${randomUUID().slice(0, 8)}`;
          const out = await createTypedChildWithValue(ctx, 'Чужая', taskType, propName, otherV);

          // 3. Контекстная мысль того же типа (важно: токен `$thought.[X]`
          //    подставляется из свойств КОНТЕКСТНОЙ мысли, поэтому тип должен
          //    иметь одноимённое свойство).
          const versionThought = await createTypedChildWithValue(
            ctx,
            'Версия',
            taskType,
            propName,
            v,
          );

          // 4. Создаём отбор на `task` с токеном `$thought.[<propname>]`.
          //    `definition.properties[i].property_id` — реестровый UUID свойства
          //    (а не имя), иначе движок отбора не найдёт определение и молча
          //    пропустит фильтр (`getNetworkProperty` вернёт null → skip,
          //    см. `structure-service.ts`/`appendPropertyWhere`).
          //    `definition.properties[i].value` — имя свойства в скобках,
          //    это и есть подстановка.
          const definition = JSON.stringify({
            type_ids: [taskType],
            properties: [
              {
                property_id: propId,
                op: 'eq',
                value: `$thought.[${propName}]`,
              },
            ],
            sort: 'alpha',
            order: 'asc',
          });
          const viewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${taskType}/views`,
            headers: h,
            payload: { name: 'Работы версии', definition, is_default: true },
          });
          assert.equal(viewRes.statusCode, 201, viewRes.body?.toString());
          const viewId = (viewRes.json().data as ViewDto).id;

          // 5. Запускаем run. URL-encoded потому что имя отбора содержит
          //    пробел и кириллицу — Fastify при `inject` ожидает уже
          //    закодированный путь (иначе ломается маршрутизация).
          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${versionThought}/views/${encodeURIComponent('Работы версии')}/run`;
          const run = await ctx.app.inject({
            method: 'POST',
            url: runUrl,
            headers: h,
            payload: {},
          });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { total: number; view: { id: string; name: string; type_id: string }; unresolved?: unknown[] };
          };
          assert.deepEqual(body.meta.unresolved ?? [], []);
          assert.equal(body.meta.total, 2);
          const ids = body.data.map((d) => d.id).sort();
          assert.deepEqual(ids, [inA, inB].sort());
          // `out` не попал в выборку.
          assert.ok(!ids.includes(out), 'посторонняя версия не должна попасть в результат');
          // meta.view указывает на сам отбор.
          assert.equal(body.meta.view.id, viewId);
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('happy path: thought_ref свойство + type_ids + $thought (регрессия бага 4)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          // Иерархия типов: «работа» → «задача»/«ошибка»; «версия» — отдельный
          // тип (как в боевой сети ETN).
          const rabotaType = await createThoughtType(ctx, 'работа');
          const zadachaType = await createThoughtType(ctx, 'задача', rabotaType);
          const oshibkaType = await createThoughtType(ctx, 'ошибка', rabotaType);
          const versiyaType = await createThoughtType(ctx, 'версия');

          // Свойство «версия» (thought_ref) на «работа» — наследуют задача/ошибка.
          // 0.8.1: thought_ref больше не создаётся через реестр — сеем напрямую.
          const propName = `версия-${randomUUID().slice(0, 8)}`;
          const seededProp = seedThoughtRefProperty(ctx.ndb, 'thought_type', rabotaType, propName, {});

          // Контекстная мысль-версия (тип «версия»).
          const setType = async (thoughtId: string, typeId: string): Promise<void> => {
            const res = await ctx.app.inject({
              method: 'PATCH',
              url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}`,
              headers: h,
              payload: { type_id: typeId },
            });
            assert.equal(res.statusCode, 200, res.body?.toString());
          };
          const setRef = async (thoughtId: string, value: string): Promise<void> => {
            const res = await ctx.app.inject({
              method: 'PUT',
              url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${propName}`,
              headers: h,
              payload: { value },
            });
            assert.equal(res.statusCode, 200, res.body?.toString());
          };
          const versionThought = await createChild(ctx, 'Версия 1');
          await setType(versionThought, versiyaType);

          // Работы, привязанные к версии свойством «версия».
          const createWork = async (title: string, typeId: string, versionId: string): Promise<string> => {
            const id = await createChild(ctx, title);
            await setType(id, typeId);
            await setRef(id, versionId);
            return id;
          };
          const inA = await createWork('Задача A', zadachaType, versionThought);
          const inB = await createWork('Ошибка B', oshibkaType, versionThought);

          // Чужая версия — не должна попасть в выборку.
          const otherVersion = await createChild(ctx, 'Версия 2');
          await setType(otherVersion, versiyaType);
          const out = await createWork('Чужая задача', zadachaType, otherVersion);

          // Отбор на типе «версия»: тип ∈ {задача, ошибка} И «версия» = $thought.
          const definition = JSON.stringify({
            type_ids: [zadachaType, oshibkaType],
            properties: [{ property_id: seededProp.property_id, op: 'eq', value: '$thought' }],
            sort: 'alpha',
            order: 'asc',
          });
          const viewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${versiyaType}/views`,
            headers: h,
            payload: { name: 'Работы версии', definition },
          });
          assert.equal(viewRes.statusCode, 201, viewRes.body?.toString());

          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${versionThought}/views/${encodeURIComponent('Работы версии')}/run`;
          const run = await ctx.app.inject({ method: 'POST', url: runUrl, headers: h, payload: {} });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { total: number; unresolved?: unknown[] };
          };
          assert.deepEqual(body.meta.unresolved ?? [], []);
          assert.equal(body.meta.total, 2);
          const ids = body.data.map((d) => d.id).sort();
          assert.deepEqual(ids, [inA, inB].sort());
          assert.ok(!ids.includes(out), 'посторонняя версия не должна попасть в результат');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('свойство без значения → пустое значение, без неразрешимых токенов (п. A6)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          // Свойство подключено к типу; у контекстной мысли значение НЕ
          // заполнено. По семантике A6 (ошибка 50d9bf4e) это ПУСТОЕ значение
          // свойства, а не неразрешимый токен: отбор исполняется, `meta.unresolved`
          // пуст (неразрешимыми остаются только неизвестные токены и битая
          // арифметика дат — требование b7fdab20 для них сохранено).
          const propName = `version-${randomUUID().slice(0, 8)}`;
          const { id: propId } = await attachTextProperty(ctx, typeId, propName, propName);

          const definition = JSON.stringify({
            properties: [{ property_id: propId, op: 'eq', value: `$thought.[${propName}]` }],
            sort: 'alpha',
            order: 'asc',
          });
          const viewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'С токеном', definition },
          });
          assert.equal(viewRes.statusCode, 201);

          const ctxThought = await createChild(ctx, 'Без значения');
          await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}`,
            headers: h,
            payload: { type_id: typeId },
          });

          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}/views/${encodeURIComponent('С токеном')}/run`;
          const run = await ctx.app.inject({
            method: 'POST',
            url: runUrl,
            headers: h,
            payload: {},
          });
          assert.equal(run.statusCode, 200);
          const body = run.json() as {
            data: unknown[];
            meta: { total: number; unresolved: Array<{ token: string; reason: string }> };
          };
          assert.deepEqual(body.meta.unresolved ?? [], [], 'свойство без значения — пустое значение, не неразрешимый токен');
          assert.ok(Array.isArray(body.data));
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('404 если у мысли нет такого отбора', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          await createThoughtType(ctx, 'task');
          const ctxThought = await createChild(ctx, 'Контекст');
          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}/views/Несуществующий/run`,
            headers: h,
            payload: {},
          });
          assert.equal(res.statusCode, 404);
          assert.equal(res.json().error.code, 'NOT_FOUND');
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('адресация по id тоже работает', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const viewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: {
              name: 'По id',
              definition: JSON.stringify({ sort: 'alpha', order: 'asc' }),
            },
          });
          const viewId = (viewRes.json().data as ViewDto).id;

          // Контекстная мысль должна быть того же типа, чтобы эффективный
          // набор для её типа содержал наш отбор.
          const ctxThought = await createChild(ctx, 'Контекст');
          await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}`,
            headers: h,
            payload: { type_id: typeId },
          });

          const res = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}/views/${viewId}/run`,
            headers: h,
            payload: {},
          });
          assert.equal(res.statusCode, 200);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('сортировки в run (ошибка 4dd14aa3)', () => {
      it('created: страница отсортирована SQL-движком по created_at; дефолт — из определения отбора', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const { typeId, contextThought, a, b, c } = await buildSortFixture(ctx);
          // created_at: b < c < a (не алфавитный порядок).
          setTimestamps(ctx, a, '2024-03-01T00:00:00.000Z', '2024-06-01T00:00:00.000Z');
          setTimestamps(ctx, b, '2024-01-01T00:00:00.000Z', '2024-06-03T00:00:00.000Z');
          setTimestamps(ctx, c, '2024-02-01T00:00:00.000Z', '2024-06-02T00:00:00.000Z');

          // Определение отбора несёт sort: created. Тело run пустое — сервис
          // обязан взять сохранённую сортировку (контракт 95273103), а не
          // зашитый alpha (ошибка 4dd14aa3).
          await createSortView(ctx, typeId, 'Созданные', 'created', 'asc');
          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${contextThought}/views/${encodeURIComponent('Созданные')}/run`;
          const run = await ctx.app.inject({ method: 'POST', url: runUrl, headers: h, payload: {} });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { total: number; sort: string; order: string; unresolved?: unknown[] };
          };
          assert.deepEqual(body.meta.unresolved ?? [], []);
          assert.equal(body.meta.total, 3);
          assert.equal(body.meta.sort, 'created');
          assert.equal(body.meta.order, 'asc');
          // Контекстная мысль исключена; порядок — по created_at.
          assert.deepEqual(body.data.map((d) => d.id), [b, c, a]);
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('created: тело run переопределяет сортировку определения (order desc)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const { typeId, contextThought, a, b, c } = await buildSortFixture(ctx);
          setTimestamps(ctx, a, '2024-03-01T00:00:00.000Z', '2024-06-01T00:00:00.000Z');
          setTimestamps(ctx, b, '2024-01-01T00:00:00.000Z', '2024-06-03T00:00:00.000Z');
          setTimestamps(ctx, c, '2024-02-01T00:00:00.000Z', '2024-06-02T00:00:00.000Z');

          await createSortView(ctx, typeId, 'Созданные', 'created', 'asc');
          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${contextThought}/views/${encodeURIComponent('Созданные')}/run`;
          const run = await ctx.app.inject({
            method: 'POST',
            url: runUrl,
            headers: h,
            payload: { sort: 'created', order: 'desc' },
          });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { sort: string; order: string };
          };
          assert.equal(body.meta.sort, 'created');
          assert.equal(body.meta.order, 'desc');
          assert.deepEqual(body.data.map((d) => d.id), [a, c, b]);
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('viewed: по thought_views.last_viewed_at текущего пользователя, непросмотренные — в конце', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const { typeId, contextThought, a, b, c } = await buildSortFixture(ctx);
          await createSortView(ctx, typeId, 'Просмотренные', 'viewed', 'asc');

          // Просмотры: b — самый ранний, a — поздний, c — не просмотрена
          // вовсе (нет строки thought_views → NULL в конец при asc).
          const ins = ctx.ndb.prepare(
            'INSERT INTO thought_views (user_id, thought_id, last_viewed_at) VALUES (?, ?, ?)',
          );
          ins.run(ctx.adminId, b, '2024-05-01T00:00:00.000Z');
          ins.run(ctx.adminId, a, '2024-05-03T00:00:00.000Z');

          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${contextThought}/views/${encodeURIComponent('Просмотренные')}/run`;
          const run = await ctx.app.inject({ method: 'POST', url: runUrl, headers: h, payload: {} });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { total: number; sort: string; unresolved?: unknown[] };
          };
          assert.deepEqual(body.meta.unresolved ?? [], []);
          assert.equal(body.meta.total, 3);
          assert.equal(body.meta.sort, 'viewed');
          assert.deepEqual(body.data.map((d) => d.id), [b, a, c]);
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('updated: принимается сервером и сортирует по updated_at desc', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const { typeId, contextThought, a, b, c } = await buildSortFixture(ctx);
          // updated_at: b > c > a.
          setTimestamps(ctx, a, '2024-01-01T00:00:00.000Z', '2024-06-01T00:00:00.000Z');
          setTimestamps(ctx, b, '2024-02-01T00:00:00.000Z', '2024-06-03T00:00:00.000Z');
          setTimestamps(ctx, c, '2024-03-01T00:00:00.000Z', '2024-06-02T00:00:00.000Z');

          await createSortView(ctx, typeId, 'Изменённые', 'alpha', 'asc');
          const runUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${contextThought}/views/${encodeURIComponent('Изменённые')}/run`;
          // Прежде `updated` отвергался с 400 «Недопустимый sort»; теперь —
          // валидное значение единого набора.
          const run = await ctx.app.inject({
            method: 'POST',
            url: runUrl,
            headers: h,
            payload: { sort: 'updated', order: 'desc' },
          });
          assert.equal(run.statusCode, 200, run.body?.toString());
          const body = run.json() as {
            data: Array<{ id: string }>;
            meta: { total: number; sort: string; order: string };
          };
          assert.equal(body.meta.total, 3);
          assert.equal(body.meta.sort, 'updated');
          assert.equal(body.meta.order, 'desc');
          assert.deepEqual(body.data.map((d) => d.id), [b, c, a]);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('Real-time события', () => {
      it('thought-type-view.created доставляется подписчикам после POST', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          // Подписываемся на брокер СЕРВЕРА (`ctx.app.pubsub` — тот самый
          // экземпляр, в который пишет `routeDeps.emit`). Новый `new PubSub()`
          // событий не увидит, потому что это будет параллельный брокер без
          // подписчиков серверного `realtimeGateway`.
          const pubsub = ctx.app.pubsub;
          const received: AnyRealtimeEvent[] = [];
          const unsubscribe = pubsub.subscribe(
            ctx.networkId,
            (event: AnyRealtimeEvent) => received.push(event),
          );

          try {
            const res = await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
              headers: h,
              payload: { name: 'Событие', definition: JSON.stringify({}) },
            });
            assert.equal(res.statusCode, 201);

            // Эмиссия — асинхронная (publish выполняется синхронно, но для
            // надёжности даём микротаскам отработать).
            await new Promise((r) => setImmediate(r));
            const created = received.find((e) => e.type === 'thought-type-view.created');
            assert.ok(created, 'thought-type-view.created должен быть в событиях');
            assert.equal(created!.audience, 'network');
            const data = created!.data as { thought_type_id: string; view: { name: string } };
            assert.equal(data.thought_type_id, typeId);
            assert.equal(data.view.name, 'Событие');
          } finally {
            unsubscribe();
          }
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('thought-type-view.updated/deleted/run также доставляются', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          // Подписываемся на серверный брокер — `routeDeps.emit` пишет именно
          // в `ctx.app.pubsub`. См. комментарий в предыдущем тесте.
          const pubsub = ctx.app.pubsub;
          const received: AnyRealtimeEvent[] = [];
          const unsubscribe = pubsub.subscribe(
            ctx.networkId,
            (event: AnyRealtimeEvent) => received.push(event),
          );

          try {
            const created = await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
              headers: h,
              payload: { name: 'Полный цикл', definition: JSON.stringify({}) },
            });
            assert.equal(created.statusCode, 201);
            const viewId = (created.json().data as ViewDto).id;

            await ctx.app.inject({
              method: 'PATCH',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${viewId}`,
              headers: { ...h, 'if-match': '1' },
              payload: { name: 'Полный цикл 2' },
            });

            // Контекстная мысль того же типа, чтобы эффективный набор
            // содержал наш отбор и run отработал.
            const ctxThought = await createChild(ctx, 'Контекст');
            await ctx.app.inject({
              method: 'PATCH',
              url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}`,
              headers: h,
              payload: { type_id: typeId },
            });
            await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctxThought}/views/${encodeURIComponent('Полный цикл 2')}/run`,
              headers: h,
              payload: {},
            });

            await ctx.app.inject({
              method: 'DELETE',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views/${viewId}`,
              headers: { ...h, 'if-match': '2' },
            });

            await new Promise((r) => setImmediate(r));
            const types = received.map((e) => e.type);
            // created, updated, run, deleted — все четыре.
            assert.ok(types.includes('thought-type-view.created'), types.join(','));
            assert.ok(types.includes('thought-type-view.updated'), types.join(','));
            assert.ok(types.includes('thought-type-view.run'), types.join(','));
            assert.ok(types.includes('thought-type-view.deleted'), types.join(','));

            // 0.14.1, ошибка 69aa355c: deleted несёт полную карточку —
            // снапшот ДО удаления, как `thought-custom-view.deleted`
            // (контракт c643fd7b). `view_id` остаётся для слоевой видимости.
            const deleted = received.find((e) => e.type === 'thought-type-view.deleted');
            const deletedData = deleted!.data as {
              thought_type_id: string;
              view_id: string;
              view: {
                id: string;
                name: string;
                thought_type_id: string;
                defined_on: string;
                inherited: boolean;
                position: number;
                is_default: boolean;
                version: number;
              };
            };
            assert.equal(deletedData.thought_type_id, typeId);
            assert.equal(deletedData.view_id, viewId);
            assert.equal(deletedData.view.id, viewId);
            assert.equal(deletedData.view.name, 'Полный цикл 2');
            assert.equal(deletedData.view.thought_type_id, typeId);
            assert.equal(deletedData.view.defined_on, typeId);
            assert.equal(deletedData.view.inherited, false);
            assert.equal(deletedData.view.version, 2);
          } finally {
            unsubscribe();
          }
        } finally {
          await closeRestContext(ctx);
        }
      });

      it('DELETE /thought-types/{id} каскадно удаляет отборы и эмитит deleted с карточкой (0.14.1, 1242f78d)', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const definition = JSON.stringify({ sort: 'alpha', order: 'asc' });
          const createView = async (name: string): Promise<string> => {
            const res = await ctx.app.inject({
              method: 'POST',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
              headers: h,
              payload: { name, definition },
            });
            assert.equal(res.statusCode, 201, res.body?.toString());
            return (res.json().data as ViewDto).id;
          };
          const first = await createView('Первый');
          const second = await createView('Второй');

          const received: AnyRealtimeEvent[] = [];
          const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (event: AnyRealtimeEvent) =>
            received.push(event),
          );
          try {
            const del = await ctx.app.inject({
              method: 'DELETE',
              url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}`,
              headers: h,
            });
            assert.equal(del.statusCode, 204, del.body?.toString());
            await new Promise((r) => setImmediate(r));

            const deletedViews = received.filter(
              (e) => e.type === 'thought-type-view.deleted',
            );
            assert.deepEqual(
              deletedViews.map((e) => (e.data as { view_id: string }).view_id).sort(),
              [first, second].sort(),
            );
            for (const event of deletedViews) {
              const data = event.data as {
                thought_type_id: string;
                view_id: string;
                view: {
                  id: string;
                  thought_type_id: string;
                  defined_on: string;
                  inherited: boolean;
                };
              };
              assert.equal(data.thought_type_id, typeId, 'корректный тип-владелец');
              assert.equal(data.view.id, data.view_id);
              assert.equal(data.view.thought_type_id, typeId);
              assert.equal(data.view.defined_on, typeId);
              assert.equal(data.view.inherited, false);
            }
            assert.ok(
              received.some((e) => e.type === 'thought-type.deleted'),
              'событие удаления типа тоже уходит',
            );

            // Сирот в БД нет, тип удалён.
            const orphanRows = ctx.ndb
              .prepare(
                'SELECT id FROM thought_type_views WHERE thought_type_id = ? -- layers:physical-read',
              )
              .all(typeId);
            assert.deepEqual(orphanRows, []);
            assert.equal(
              ctx.ndb.prepare('SELECT id FROM thought_types_v WHERE id = ?').get(typeId),
              undefined,
            );
          } finally {
            unsubscribe();
          }
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('Ветвимость и слои', () => {
      it('правка в слое версии видна только при чтении с этим слоем; базовый клиент видит основу', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          // Создаём слой поверх основы.
          const layerRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers`,
            headers: h,
            payload: { title: 'Версия 0.7.4' },
          });
          assert.equal(layerRes.statusCode, 201);
          const layerId = (layerRes.json().data as { id: string }).id;

          // Создаём отбор в основе.
          const baseViewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'Базовый', definition: JSON.stringify({}) },
          });
          assert.equal(baseViewRes.statusCode, 201);
          const baseViewId = (baseViewRes.json().data as ViewDto).id;

          // Переключаем сессию на слой версии.
          const selectRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
            headers: { ...h, ...clientHeaders('ver-client') },
            payload: {},
          });
          assert.equal(selectRes.statusCode, 200);

          // В слое — другой отбор с ДРУГИМ `name` (иначе CREATE отвергнётся
          // `UNIQUE (thought_type_id, name_key, layer_id)` — база уже видит
          // базовый «Базовый» через `thought_type_views_v`). Перекрытие
          // по `name_key` достигается через PATCH, не CREATE; здесь мы
          // проверяем именно изоляцию слоёв на чтении.
          const layerViewRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: { ...h, ...clientHeaders('ver-client') },
            payload: { name: 'Из слоя', definition: JSON.stringify({ keywords: 'layer' }) },
          });
          assert.equal(layerViewRes.statusCode, 201);
          const layerViewId = (layerViewRes.json().data as ViewDto).id;
          assert.notEqual(layerViewId, baseViewId);

          // Клиент в слое видит свой отбор + унаследованный из основы
          // (это и есть «эффективный набор» в терминах спецификации).
          // `listThoughtTypeViewsByType` возвращает только собственные
          // отборы типа в текущем слое, без подъёма по цепочке предков — так
          // что в слое клиент видит только `Из слоя`, а в основе — только
          // `Базовый`. Унаследованные от предков показывает `meta.effective`.
          const layerList = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: { ...h, ...clientHeaders('ver-client') },
          });
          assert.equal(layerList.statusCode, 200);
          const layerViews = (layerList.json().data as ViewDto[]).map((v) => v.id);
          assert.deepEqual(layerViews, [layerViewId]);

          // Клиент в основе видит только базовый отбор.
          const baseList = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: { ...h, ...clientHeaders('base-client') },
          });
          assert.equal(baseList.statusCode, 200);
          const baseViews = (baseList.json().data as ViewDto[]).map((v) => v.id);
          assert.deepEqual(baseViews, [baseViewId]);

          // С `?include_effective=true` слой видит свой + наследованный из основы.
          const layerEffective = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views?include_effective=true`,
            headers: { ...h, ...clientHeaders('ver-client') },
          });
          assert.equal(layerEffective.statusCode, 200);
          const effectiveNames = (layerEffective.json().meta as { effective: Array<{ name: string }> })
            .effective.map((v) => v.name)
            .sort();
          assert.deepEqual(effectiveNames, ['Базовый', 'Из слоя']);

          // В основе — только базовый (он же «унаследованный» от самого себя).
          const baseEffective = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views?include_effective=true`,
            headers: { ...h, ...clientHeaders('base-client') },
          });
          assert.equal(baseEffective.statusCode, 200);
          const baseEffectiveNames = (baseEffective.json().meta as { effective: Array<{ name: string }> })
            .effective.map((v) => v.name)
            .sort();
          assert.deepEqual(baseEffectiveNames, ['Базовый']);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('Идемпотентность', () => {
      it('POST без Idempotency-Key → два вызова с одинаковым телом дают 201 и 409 (идемпотентность НЕ включена без ключа)', async () => {
        // Этот сценарий — обратная сторона идемпотентности: без заголовка
        // `idempotency-key` middleware пропускает запрос, и второй POST
        // с тем же именем → 409 DUPLICATE (как и должно быть по требованию
        // 141c2576).
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');
          const payload = { name: 'Без ключа', definition: JSON.stringify({}) };

          const first = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload,
          });
          assert.equal(first.statusCode, 201);

          const second = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload,
          });
          assert.equal(second.statusCode, 409);
          assert.equal(second.json().error.code, 'DUPLICATE');
        } finally {
          await closeRestContext(ctx);
        }
      });
    });

    describe('Слияние слоя', () => {
      it('после merge оба клиента видят отбор из слоя', async () => {
        const ctx = await buildRestContext();
        try {
          const h = authHeaders(ctx);
          const typeId = await createThoughtType(ctx, 'task');

          // Слой версии.
          const layerRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers`,
            headers: h,
            payload: { title: 'Слой для слияния' },
          });
          const layerId = (layerRes.json().data as { id: string }).id;

          // Базовый отбор.
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
            payload: { name: 'Базовый', definition: JSON.stringify({}) },
          });

          // Переключаем сессию на слой версии — без этого POST пойдёт в базу,
          // и слияние будет пустым.
          const selectRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
            headers: { ...h, ...clientHeaders('layer-client') },
            payload: {},
          });
          assert.equal(selectRes.statusCode, 200);

          // Отбор в слое.
          const layerPost = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: { ...h, ...clientHeaders('layer-client') },
            payload: { name: 'Из слоя', definition: JSON.stringify({}) },
          });
          assert.equal(layerPost.statusCode, 201, layerPost.body?.toString());

          // Слияние.
          const mergeRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/merge`,
            headers: h,
            payload: {},
          });
          assert.equal(mergeRes.statusCode, 200, mergeRes.body?.toString());

          // Базовый клиент теперь видит оба отбора.
          const baseList = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/views`,
            headers: h,
          });
          assert.equal(baseList.statusCode, 200);
          const names = (baseList.json().data as ViewDto[]).map((v) => v.name).sort();
          assert.deepEqual(names, ['Базовый', 'Из слоя']);
        } finally {
          await closeRestContext(ctx);
        }
      });
    });
  },
);
