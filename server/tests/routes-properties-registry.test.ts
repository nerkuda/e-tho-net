/**
 * Integration tests for the property-registry REST routes (task 75404197):
 *   * `GET/POST/PATCH/DELETE /networks/{nid}/properties` + per-id GET
 *   * `GET /networks/{nid}/properties/{id}/usage`
 *   * the DUPLICATE-with-`details.property_id` semantics
 *   * the value-type migration counters (`converted` / `dropped`)
 *   * the 409 on DELETE when bindings / values still hold the property
 *   * the POST `property_id` form on type properties attaches an existing
 *     registry entry without creating a duplicate.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import { createLinkType } from '../src/domain/link-type-service.js';

/** Create a thought under HOME and return its id. */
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
  assert.equal(res.statusCode, 201);
  return (res.json().data as { id: string }).id;
}

/** POST a fresh registry property, returning its id. */
async function createRegistryProperty(
  ctx: RestTestContext,
  payload: Record<string, unknown>,
): Promise<{ id: string; name: string }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/properties`,
    headers: authHeaders(ctx),
    payload,
  });
  assert.equal(res.statusCode, 201);
  const data = res.json().data as { id: string; name: string };
  return data;
}

describe(
  '/networks/{nid}/properties — registry routes',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('CRUD: create, list with counters, patch (no-op fields), get, delete', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);

        // Empty list at start.
        const emptyRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/properties`,
          headers: h,
        });
        assert.equal(emptyRes.statusCode, 200);
        // Структурные «Родители»/«Потомки» засеяны миграцией 039 — скалярный
        // список пуст.
        assert.deepEqual(
          (emptyRes.json().data as Array<{ value_type: string }>).filter((p) => p.value_type !== 'link'),
          [],
        );

        // Create one.
        const created = await createRegistryProperty(ctx, {
          name: 'вес',
          value_type: 'number',
          description: 'масса в граммах',
        });
        assert.ok(created.id);

        // List now contains exactly one entry with the expected counters.
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/properties`,
          headers: h,
        });
        assert.equal(listRes.statusCode, 200);
        const listed = (listRes.json().data as Array<{
          id: string;
          name: string;
          types_count: number;
          values_count: number;
          value_type: string;
        }>).filter((p) => p.value_type !== 'link');
        assert.equal(listed.length, 1);
        assert.equal(listed[0]!.id, created.id);
        assert.equal(listed[0]!.types_count, 0);
        assert.equal(listed[0]!.values_count, 0);

        // PATCH renames and adds description.
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${created.id}`,
          headers: h,
          payload: { name: 'масса', description: 'масса в граммах (обновлено)' },
        });
        assert.equal(patchRes.statusCode, 200);
        const patched = patchRes.json().data as {
          name: string;
          description: string | null;
          converted: number;
          dropped: number;
        };
        assert.equal(patched.name, 'масса');
        assert.equal(patched.description, 'масса в граммах (обновлено)');
        assert.equal(patched.converted, 0);
        assert.equal(patched.dropped, 0);

        // Single GET.
        const oneRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/properties/${created.id}`,
          headers: h,
        });
        assert.equal(oneRes.statusCode, 200);
        const one = oneRes.json().data as {
          id: string;
          name: string;
          types_count: number;
          values_count: number;
        };
        assert.equal(one.name, 'масса');

        // Delete when unused → 200 with `links_becoming_structural` (0.8.1,
        // задача d7177d1d): для скалярного свойства — null, для свойства-связи
        // — число ставших структурными рёбер.
        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/properties/${created.id}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 200);
        const delBody = delRes.json().data as { id: string; links_becoming_structural: number | null };
        assert.equal(delBody.id, created.id);
        assert.equal(delBody.links_becoming_structural, null);

        // Now GET → 404.
        const goneRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/properties/${created.id}`,
          headers: h,
        });
        assert.equal(goneRes.statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST with a taken name → 409 DUPLICATE carrying details.property_id', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const first = await createRegistryProperty(ctx, { name: 'вес', value_type: 'number' });

        const dupRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/properties`,
          headers: h,
          payload: { name: 'ВЕС', value_type: 'text' },
        });
        assert.equal(dupRes.statusCode, 409);
        const body = dupRes.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(body.error.code, 'DUPLICATE');
        assert.equal(body.error.details?.property_id, first.id);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH value_type rewrites values and reports converted/dropped', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const thoughtType = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Объект' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, { name: 'поле', value_type: 'text' });
        // Attach the property to the type.
        const attach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${thoughtType.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });
        assert.equal(attach.statusCode, 201);

        // Two typed thoughts with one value each. Type is assigned FIRST so
        // the value lands inside the type's chain (otherwise the PUT writes
        // an outside-type value and the migration classifier sees it
        // through a different lens).
        const t1 = await createChild(ctx, 'A');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t1}`,
          headers: h,
          payload: { type_id: thoughtType.id },
        });
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t1}/properties/${prop.name}`,
          headers: h,
          payload: { value: '42' }, // text "42" → number 42 (convertible)
        });
        const t2 = await createChild(ctx, 'B');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t2}`,
          headers: h,
          payload: { type_id: thoughtType.id },
        });
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t2}/properties/${prop.name}`,
          headers: h,
          payload: { value: 'не-число' }, // unconvertible
        });

        // Change value_type to number: one converted, one dropped.
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
          headers: h,
          payload: { value_type: 'number' },
        });
        assert.equal(patchRes.statusCode, 200);
        const patched = patchRes.json().data as {
          value_type: string;
          converted: number;
          dropped: number;
        };
        assert.equal(patched.value_type, 'number');
        assert.equal(patched.converted, 1);
        assert.equal(patched.dropped, 1);

        // The convertible value now reads as a number; the dropped one is gone.
        const readRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t1}/properties`,
          headers: h,
        });
        const values = readRes.json().data as Array<{
          property_id: string;
          value: unknown;
          outside_type: boolean;
        }>;
        const ours = values.find((v) => v.property_id === prop.id);
        assert.ok(ours);
        assert.equal(ours!.value, 42);
        // The dropped one leaves no row at all.
        const readRes2 = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${t2}/properties`,
          headers: h,
        });
        const values2 = readRes2.json().data as Array<{ property_id: string }>;
        assert.equal(values2.find((v) => v.property_id === prop.id), undefined);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH value_type: легаси-скаляр множественного text даёт converted 0 / dropped 1 (text→number/date/bool)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const thoughtType = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Legacy multi' },
          })
        ).json().data as { id: string };
        const cases: Array<{ key: string; raw: string; to: 'number' | 'date' | 'bool' }> = [
          { key: 'legacy-multi-number', raw: '123', to: 'number' },
          { key: 'legacy-multi-date', raw: '2024-01-01', to: 'date' },
          { key: 'legacy-multi-bool', raw: 'true', to: 'bool' },
        ];
        for (const item of cases) {
          const prop = await createRegistryProperty(ctx, {
            name: item.key,
            value_type: 'text',
            config: { multiple: true },
          });
          const attach = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${thoughtType.id}/properties`,
            headers: h,
            payload: { property_id: prop.id, required: false },
          });
          assert.equal(attach.statusCode, 201);
          const thoughtId = await createChild(ctx, `Мысль ${item.key}`);
          await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}`,
            headers: h,
            payload: { type_id: thoughtType.id },
          });
          // Легаси-скаляр (форма до 0.17.3) вставляем сырым value_text.
          ctx.ndb
            .prepare(
              `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at)
               VALUES (?, ?, 'thought', ?, ?, ?, '2024')`,
            )
            .run(randomUUID(), ctx.ndb.layerId, thoughtId, prop.id, item.raw);
          const patch = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
            headers: h,
            payload: { value_type: item.to },
          });
          assert.equal(patch.statusCode, 200, patch.body?.toString());
          const data = patch.json().data as {
            value_type: string;
            converted: number;
            dropped: number;
          };
          assert.equal(data.value_type, item.to);
          assert.equal(data.converted, 0, `${item.key}: converted`);
          assert.equal(data.dropped, 1, `${item.key}: dropped`);
          const read = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties`,
            headers: h,
          });
          const values = read.json().data as Array<{ property_id: string }>;
          assert.equal(
            values.find((v) => v.property_id === prop.id),
            undefined,
            `${item.key}: значение удалено миграцией`,
          );
        }
        // Контроль: настоящий JSON-массив строк по-прежнему конвертируется в url.
        const arrayProp = await createRegistryProperty(ctx, {
          name: 'multi-array-url',
          value_type: 'text',
          config: { multiple: true },
        });
        const arrayThought = await createChild(ctx, 'Мысль multi-array-url');
        ctx.ndb
          .prepare(
            `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at)
             VALUES (?, ?, 'thought', ?, ?, '["a","b"]', '2024')`,
          )
          .run(randomUUID(), ctx.ndb.layerId, arrayThought, arrayProp.id);
        const arrayPatch = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${arrayProp.id}`,
          headers: h,
          payload: { value_type: 'url' },
        });
        assert.equal(arrayPatch.statusCode, 200, arrayPatch.body?.toString());
        const arrayData = arrayPatch.json().data as { converted: number; dropped: number };
        assert.equal(arrayData.converted, 1, 'настоящий массив: converted');
        assert.equal(arrayData.dropped, 0, 'настоящий массив: dropped');
        const arrayRead = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${arrayThought}/properties`,
          headers: h,
        });
        const arrayValues = arrayRead.json().data as Array<{ property_id: string; value: unknown }>;
        assert.deepEqual(
          arrayValues.find((v) => v.property_id === arrayProp.id)?.value,
          ['a', 'b'],
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH value_type: NULL-строка значения даёт converted 0 / dropped 1', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const cases: Array<{
          key: string;
          to: 'number' | 'date';
          config: Record<string, unknown> | null;
        }> = [
          { key: 'null-scalar-text', to: 'number', config: null },
          { key: 'null-multi-text', to: 'date', config: { multiple: true } },
        ];
        for (const item of cases) {
          const prop = await createRegistryProperty(ctx, {
            name: item.key,
            value_type: 'text',
            ...(item.config === null ? {} : { config: item.config }),
          });
          const thoughtId = await createChild(ctx, `Мысль ${item.key}`);
          const put = await ctx.app.inject({
            method: 'PUT',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${item.key}`,
            headers: h,
            payload: { value: null },
          });
          assert.equal(put.statusCode, 200, put.body?.toString());
          assert.equal((put.json().data as { value: unknown }).value, null);
          const before = ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM property_values_v WHERE property_id = ?')
            .get(prop.id) as { c: number };
          assert.equal(before.c, 1, `${item.key}: NULL-строка создана`);
          const patch = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
            headers: h,
            payload: { value_type: item.to },
          });
          assert.equal(patch.statusCode, 200, patch.body?.toString());
          const data = patch.json().data as { converted: number; dropped: number };
          assert.equal(data.converted, 0, `${item.key}: converted`);
          assert.equal(data.dropped, 1, `${item.key}: dropped`);
          const after = ctx.ndb
            .prepare('SELECT COUNT(*) AS c FROM property_values_v WHERE property_id = ?')
            .get(prop.id) as { c: number };
          assert.equal(after.c, 0, `${item.key}: строка удалена миграцией`);
          const read = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties`,
            headers: h,
          });
          assert.equal(
            (read.json().data as Array<{ property_id: string }>).find(
              (v) => v.property_id === prop.id,
            ),
            undefined,
          );
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('DELETE refuses with 409 + types_count + values_count when the property is in use', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const thoughtType = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Задача' },
          })
        ).json().data as { id: string };

        const prop = await createRegistryProperty(ctx, { name: 'срок', value_type: 'date' });
        const attach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${thoughtType.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });
        assert.equal(attach.statusCode, 201);
        const bindingId = (attach.json().data as { id: string }).id;

        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 409);
        const body = delRes.json() as {
          error: { code: string; details?: { types_count?: number; values_count?: number } };
        };
        assert.equal(body.error.code, 'DUPLICATE');
        assert.equal(body.error.details?.types_count, 1);
        assert.equal(body.error.details?.values_count, 0);

        // Detach the binding, then DELETE succeeds.
        const detach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${thoughtType.id}/properties/${bindingId}`,
          headers: h,
        });
        assert.equal(detach.statusCode, 204);

        const delRes2 = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
          headers: h,
        });
        assert.equal(delRes2.statusCode, 200);
        const delBody2 = delRes2.json().data as { id: string; links_becoming_structural: number | null };
        assert.equal(delBody2.id, prop.id);
        assert.equal(delBody2.links_becoming_structural, null);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('usage endpoint reports bindings and per-type value counters', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const typeA = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'A' },
          })
        ).json().data as { id: string };
        const typeB = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'B' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, { name: 'тег', value_type: 'text' });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeA.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: true },
        });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeB.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });

        // Two thoughts of type A with values, one typed thought that loses
        // its type (so its stored value becomes outside-type). Type is
        // assigned BEFORE the value so the value is born inside the type's
        // binding set.
        const ta1 = await createChild(ctx, 'A1');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ta1}`,
          headers: h,
          payload: { type_id: typeA.id },
        });
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ta1}/properties/${prop.name}`,
          headers: h,
          payload: { value: 'x' },
        });
        const ta2 = await createChild(ctx, 'A2');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ta2}`,
          headers: h,
          payload: { type_id: typeA.id },
        });
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ta2}/properties/${prop.name}`,
          headers: h,
          payload: { value: 'y' },
        });
        // `tb1` starts as type A, gets a value, then detaches its type — the
        // stored value becomes outside-type (a fresh PUT against an
        // untyped owner would be refused with 422).
        const tb1 = await createChild(ctx, 'B1');
        const patchTypeRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${tb1}`,
          headers: h,
          payload: { type_id: typeA.id },
        });
        assert.equal(patchTypeRes.statusCode, 200);
        const putValRes = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${tb1}/properties/${prop.name}`,
          headers: h,
          payload: { value: 'z' },
        });
        assert.equal(putValRes.statusCode, 200);
        const detachTypeRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${tb1}`,
          headers: h,
          payload: { type_id: null },
        });
        assert.equal(detachTypeRes.statusCode, 200);

        const usageRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}/usage`,
          headers: h,
        });
        assert.equal(usageRes.statusCode, 200);
        const usage = usageRes.json().data as {
          property_id: string;
          name: string;
          bindings: Array<{
            owner_type: string;
            owner_id: string;
            owner_name: string;
            required: boolean;
            values_in_type_count: number;
          }>;
          values_in_type_count: number;
          values_outside_type_count: number;
        };
        assert.equal(usage.property_id, prop.id);
        assert.equal(usage.name, 'тег');
        const bindingsByType = new Map(
          usage.bindings.map((b) => [b.owner_id, b] as const),
        );
        assert.equal(bindingsByType.get(typeA.id)?.values_in_type_count, 2);
        assert.equal(bindingsByType.get(typeB.id)?.values_in_type_count, 0);
        assert.equal(bindingsByType.get(typeA.id)?.required, true);
        assert.equal(usage.values_in_type_count, 2);
        assert.equal(usage.values_outside_type_count, 1);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST …/types/{id}/properties accepts {property_id} to attach an existing registry entry', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Люди' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, { name: 'email', value_type: 'text' });

        // { property_id } attaches the existing entry.
        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: true, position: 0 },
        });
        assert.equal(attachRes.statusCode, 201);
        const attached = attachRes.json().data as {
          property_id: string;
          key: string;
          required: boolean;
        };
        assert.equal(attached.property_id, prop.id);
        assert.equal(attached.key, 'email');
        assert.equal(attached.required, true);

        // GET effective list now contains the binding with property_id.
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
        });
        const listed = (listRes.json().data as Array<{
          property_id: string;
          key: string;
          value_type: string;
        }>).filter((p) => p.value_type !== 'link');
        assert.equal(listed.length, 1);
        assert.equal(listed[0]!.property_id, prop.id);
        assert.equal(listed[0]!.key, 'email');

        // POST { property_id } together with key/value_type/config/description
        // is rejected with 422 (the registry is the source of truth).
        const badRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, key: 'другое', value_type: 'text' },
        });
        assert.equal(badRes.statusCode, 422);

        // POST { key, value_type } again with the SAME name attaches the
        // existing registry entry instead of creating a new one.
        const secondRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { key: 'email', value_type: 'text' },
        });
        // Same property can't be attached twice to the same type → DUPLICATE
        // with details.property_id pointing at the existing registry entry.
        assert.equal(secondRes.statusCode, 409);
        const dup = secondRes.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(dup.error.code, 'DUPLICATE');
        assert.equal(dup.error.details?.property_id, prop.id);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('re-attaching a property the same type already binds is idempotent (ошибка 0bfd7180)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Категория софта' },
          })
        ).json().data as { id: string };

        // Шаг «Создать свойство» из диалога редактора типа: форма
        // `{ key, value_type }` создаёт запись справочника и сразу привязывает
        // её к типу.
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { key: 'категория', value_type: 'text' },
        });
        assert.equal(created.statusCode, 201);
        const first = created.json().data as {
          id: string;
          property_id: string;
          position: number;
        };

        // Шаг «Применить и закрыть» шлёт attach того же свойства: повтор
        // идемпотентен — та же строка привязки, никакого 409 DUPLICATE.
        const repeat = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: first.property_id },
        });
        assert.equal(repeat.statusCode, 201);
        const second = repeat.json().data as {
          id: string;
          property_id: string;
          position: number;
        };
        assert.equal(second.id, first.id, 'привязка переиспользуется, а не создаётся заново');
        assert.equal(second.property_id, first.property_id);
        assert.equal(second.position, first.position, 'порядок без явного position не переезжает');

        // В эффективном списке ровно одна собственная привязка «категория».
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
        });
        const listed = (
          listRes.json().data as Array<{
            id: string;
            key: string;
            inherited: boolean;
            mirrored?: boolean;
          }>
        ).filter((p) => p.key === 'категория');
        assert.equal(listed.length, 1);
        assert.equal(listed[0]!.id, first.id);
        assert.equal(listed[0]!.inherited, false);

        // Явно переданная роль применяется к той же строке, а не к новой.
        const withRole = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: first.property_id, required: true },
        });
        assert.equal(withRole.statusCode, 201);
        const updated = withRole.json().data as { id: string; required: boolean };
        assert.equal(updated.id, first.id);
        assert.equal(updated.required, true);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST { key, value_type } with a name already taken returns 409 + property_id of the holder', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Люди' },
          })
        ).json().data as { id: string };

        const first = await createRegistryProperty(ctx, { name: 'зп', value_type: 'number' });

        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { key: 'зп', value_type: 'text' },
        });
        assert.equal(res.statusCode, 409);
        const body = res.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(body.error.code, 'DUPLICATE');
        assert.equal(body.error.details?.property_id, first.id);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH on a binding rejects nature fields (value_type, config, description) with 422', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Проект' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, { name: 'код', value_type: 'text' });
        const attach = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });
        const bindingId = (attach.json().data as { id: string }).id;

        for (const payload of [
          { value_type: 'number' },
          { config: { multiple: true } },
          { description: 'описание' },
          { key: 'переименование' },
        ]) {
          const badRes = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties/${bindingId}`,
            headers: h,
            payload,
          });
          assert.equal(badRes.statusCode, 422, JSON.stringify(payload));
        }

        // The valid PATCH (required + position) still works.
        const okRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties/${bindingId}`,
          headers: h,
          payload: { required: true, position: 3 },
        });
        assert.equal(okRes.statusCode, 200);
        const patched = okRes.json().data as { required: boolean; position: number };
        assert.equal(patched.required, true);
        assert.equal(patched.position, 3);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('DELETE …/types/{id}/properties keeps values as outside-type (read-only history)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Задача' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, { name: 'метка', value_type: 'text' });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });

        // A typed thought with a value.
        const thought = await createChild(ctx, 'T1');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}`,
          headers: h,
          payload: { type_id: type.id },
        });
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
          payload: { value: 'важно' },
        });

        // Detach the binding (структурные «Родители»/«Потомки» наследуются от
        // корня и идут первыми — ищем привязку по ключу, а не по индексу).
        const bindingId = (
          await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
            headers: h,
          })
        ).json().data.find((p: { key: string }) => p.key === 'метка').id as string;
        const detach = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties/${bindingId}`,
          headers: h,
        });
        assert.equal(detach.statusCode, 204);

        // The value still exists, flagged outside_type.
        const listRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties`,
          headers: h,
        });
        const values = listRes.json().data as Array<{
          property_id: string;
          property_name: string;
          value: unknown;
          value_type: string;
          outside_type: boolean;
        }>;
        const ours = values.find((v) => v.property_id === prop.id);
        assert.ok(ours, 'value must survive the detach');
        assert.equal(ours!.outside_type, true);
        assert.equal(ours!.property_name, 'метка');
        assert.equal(ours!.value_type, 'text');
        assert.equal(ours!.value, 'важно');

        // Re-attaching the same property (without renaming) to a DIFFERENT
        // type must not throw — `createTypeProperty` handles descendant
        // dedup and the registry entry is still there.

        // DELETE on the outside-type value works (the only action available).
        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 204);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH свойства-связи правит имена сторон и оформление link_type (ошибка 9f579e69)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;

        // Свойство-связь: один POST = свойство + тип связи.
        const createRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/properties`,
          headers: h,
          payload: {
            name: 'работает в',
            value_type: 'link',
            name_forward: 'работает в',
            name_reverse: 'сотрудники',
          },
        });
        assert.equal(createRes.statusCode, 201, createRes.body?.toString());
        const created = createRes.json().data as {
          id: string;
          config: { link_type_id: string } | null;
        };
        const ltId = created.config?.link_type_id;
        assert.ok(ltId, 'config.link_type_id заполнен');

        // PATCH с именами сторон и оформлением — раньше поля молча
        // отбрасывались `parseUpdateBody`, и «Применить и закрыть» терял их.
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${created.id}`,
          headers: h,
          payload: {
            name_forward: 'состоит в',
            name_reverse: 'включает',
            link_color: '#123456',
            link_style: 'dashed',
            link_width: 3,
          },
        });
        assert.equal(patchRes.statusCode, 200, patchRes.body?.toString());
        const patched = patchRes.json().data as { name: string };
        // Отображаемое имя свойства пересчитано из нового name_forward.
        assert.equal(patched.name, 'состоит в');

        // Тип связи пережил правку: имена и оформление видны после
        // переоткрытия каталога (GET /link-types).
        const ltList = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/link-types`,
          headers: h,
        });
        assert.equal(ltList.statusCode, 200);
        const lt = (ltList.json().data as Array<{
          id: string;
          name_forward: string;
          name_reverse: string;
          color: string | null;
          style: string | null;
          width: number | null;
        }>).find((t) => t.id === ltId);
        assert.ok(lt, 'тип связи присутствует');
        assert.equal(lt.name_forward, 'состоит в');
        assert.equal(lt.name_reverse, 'включает');
        assert.equal(lt.color, '#123456');
        assert.equal(lt.style, 'dashed');
        assert.equal(lt.width, 3);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('POST/PATCH свойства-связи: новое совпадение display-имён — 409 DUPLICATE, откат (e85464fc)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;
        const createLinkProperty = (payload: Record<string, unknown>) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/properties`,
            headers: h,
            payload,
          });
        const listLinkTypes = async (): Promise<
          Array<{ id: string; name_forward: string; name_reverse: string }>
        > => {
          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${nid}/link-types`,
            headers: h,
          });
          assert.equal(res.statusCode, 200);
          return res.json().data as Array<{
            id: string;
            name_forward: string;
            name_reverse: string;
          }>;
        };

        const first = await createLinkProperty({
          name: 'работает в',
          value_type: 'link',
          name_forward: 'работает в',
          name_reverse: 'сотрудники',
        });
        assert.equal(first.statusCode, 201, first.body?.toString());
        const firstData = first.json().data as {
          id: string;
          config: { link_type_id: string } | null;
        };
        assert.ok(firstData.config?.link_type_id, 'config.link_type_id заполнен');

        // 1) Прямое имя совпадает с ОБРАТНОЙ стороной живого свойства.
        const clashForward = await createLinkProperty({
          name: 'сотрудники',
          value_type: 'link',
          name_forward: 'сотрудники',
          name_reverse: 'свободное-обратное',
        });
        assert.equal(clashForward.statusCode, 409, clashForward.body?.toString());
        const clashForwardBody = clashForward.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(clashForwardBody.error.code, 'DUPLICATE');
        assert.equal(clashForwardBody.error.details?.property_id, firstData.id);
        assert.equal(clashForwardBody.error.details?.conflict_property_id, firstData.id);

        // 2) Обратное имя совпадает с ПРЯМЫМ именем живого свойства.
        const clashReverse = await createLinkProperty({
          name: 'свободное-прямое',
          value_type: 'link',
          name_forward: 'свободное-прямое',
          name_reverse: 'работает в',
        });
        assert.equal(clashReverse.statusCode, 409, clashReverse.body?.toString());
        const clashReverseBody = clashReverse.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(clashReverseBody.error.code, 'DUPLICATE');
        assert.equal(clashReverseBody.error.details?.property_id, firstData.id);
        assert.equal(clashReverseBody.error.details?.conflict_property_id, firstData.id);

        // Состояние сети не изменилось: отвергнутые пары не созданы.
        const typesAfterClashes = await listLinkTypes();
        assert.equal(
          typesAfterClashes.filter(
            (t) => t.name_forward === 'сотрудники' || t.name_forward === 'свободное-прямое',
          ).length,
          0,
          'типы связи отвергнутых свойств не созданы',
        );

        // 3) Свободные имена проходят.
        const second = await createLinkProperty({
          name: 'ведёт',
          value_type: 'link',
          name_forward: 'ведёт',
          name_reverse: 'ведомые',
        });
        assert.equal(second.statusCode, 201, second.body?.toString());
        const secondData = second.json().data as {
          id: string;
          config: { link_type_id: string } | null;
        };

        // 4) Переименование в свободное имя проходит.
        const renameFree = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${firstData.id}`,
          headers: h,
          payload: { name_reverse: 'новые-сотрудники' },
        });
        assert.equal(renameFree.statusCode, 200, renameFree.body?.toString());

        // 5) Переименование в чужое display-имя — 409; откат: описание из того
        //    же PATCH не сохранилось, имена типа не изменились.
        const renameClash = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}/properties/${firstData.id}`,
          headers: h,
          payload: { name_forward: 'ведёт', description: 'не должно сохраниться' },
        });
        assert.equal(renameClash.statusCode, 409, renameClash.body?.toString());
        const renameClashBody = renameClash.json() as {
          error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
        };
        assert.equal(renameClashBody.error.code, 'DUPLICATE');
        assert.equal(renameClashBody.error.details?.property_id, secondData.id);
        assert.equal(renameClashBody.error.details?.conflict_property_id, secondData.id);

        const after = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${nid}/properties/${firstData.id}`,
          headers: h,
        });
        assert.equal(after.statusCode, 200);
        const afterData = after.json().data as { name: string; description: string | null };
        assert.equal(afterData.name, 'работает в', 'имя свойства не изменилось');
        assert.equal(afterData.description, null, 'откат: описание не записалось');

        const typesAfterRename = await listLinkTypes();
        const firstType = typesAfterRename.find((t) => t.id === firstData.config!.link_type_id);
        assert.ok(firstType, 'тип связи первого свойства существует');
        assert.equal(firstType.name_forward, 'работает в', 'прямое имя не изменилось');
        assert.equal(firstType.name_reverse, 'новые-сотрудники', 'свободное переименование сохранено');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('смена config.link_type_id и структурные свойства: display-имена проверяются (e85464fc, круг 2)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const nid = ctx.networkId;
        const createLinkProperty = (payload: Record<string, unknown>) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${nid}/properties`,
            headers: h,
            payload,
          });
        const patchProperty = (id: string, payload: Record<string, unknown>) =>
          ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/networks/${nid}/properties/${id}`,
            headers: h,
            payload,
          });
        const getProperty = async (
          id: string,
        ): Promise<{ name: string; config: { link_type_id?: string } | null }> => {
          const res = await ctx.app.inject({
            method: 'GET',
            url: `/api/v1/networks/${nid}/properties/${id}`,
            headers: h,
          });
          assert.equal(res.statusCode, 200, res.body?.toString());
          return res.json().data as { name: string; config: { link_type_id?: string } | null };
        };
        const duplicateDetails = (
          res: Awaited<ReturnType<typeof patchProperty>>,
        ): { property_id?: string; conflict_property_id?: string } => {
          const body = res.json() as {
            error: { code: string; details?: { property_id?: string; conflict_property_id?: string } };
          };
          assert.equal(body.error.code, 'DUPLICATE');
          return body.error.details ?? {};
        };

        const alpha = await createLinkProperty({
          name: 'альфа',
          value_type: 'link',
          name_forward: 'альфа',
          name_reverse: 'альфы',
        });
        assert.equal(alpha.statusCode, 201, alpha.body?.toString());
        const alphaData = alpha.json().data as {
          id: string;
          config: { link_type_id: string } | null;
        };

        const beta = await createLinkProperty({
          name: 'бета',
          value_type: 'link',
          name_forward: 'бета',
          name_reverse: 'беты',
        });
        assert.equal(beta.statusCode, 201, beta.body?.toString());
        const betaData = beta.json().data as {
          id: string;
          config: { link_type_id: string } | null;
        };

        // 1) Смена config.link_type_id на тип, у которого уже есть пара:
        //    инвариант «одно парное свойство на тип» — конфликт с id пары.
        const ontoTakenPair = await patchProperty(alphaData.id, {
          config: { link_type_id: betaData.config!.link_type_id, direction: 'in' },
        });
        assert.equal(ontoTakenPair.statusCode, 409, ontoTakenPair.body?.toString());
        const takenDetails = duplicateDetails(ontoTakenPair);
        assert.equal(takenDetails.property_id, betaData.id);
        assert.equal(takenDetails.conflict_property_id, betaData.id);
        assert.equal((await getProperty(alphaData.id)).name, 'альфа', 'откат: имя не изменилось');
        assert.equal(
          (await getProperty(alphaData.id)).config?.link_type_id,
          alphaData.config!.link_type_id,
          'откат: link_type_id остался прежним',
        );

        // 2) Смена на свободный от пары тип, одна сторона которого совпадает
        //    с display-именем живого свойства, — тоже DUPLICATE.
        const collidingBare = createLinkType(
          ctx.ndb,
          { name_forward: 'гамма', name_reverse: 'беты' },
          ctx.adminId,
        );
        const ontoCollidingType = await patchProperty(alphaData.id, {
          config: { link_type_id: collidingBare.id },
        });
        assert.equal(ontoCollidingType.statusCode, 409, ontoCollidingType.body?.toString());
        const collidingDetails = duplicateDetails(ontoCollidingType);
        assert.equal(collidingDetails.property_id, betaData.id);
        assert.equal(collidingDetails.conflict_property_id, betaData.id);
        assert.equal(
          (await getProperty(alphaData.id)).config?.link_type_id,
          alphaData.config!.link_type_id,
          'откат: отвергнутая смена типа не записалась',
        );

        // 3) Смена на свободный тип со свободными сторонами проходит.
        const freeBare = createLinkType(
          ctx.ndb,
          { name_forward: 'дельта', name_reverse: 'дельты' },
          ctx.adminId,
        );
        const switched = await patchProperty(alphaData.id, {
          config: { link_type_id: freeBare.id },
        });
        assert.equal(switched.statusCode, 200, switched.body?.toString());
        const switchedData = switched.json().data as {
          name: string;
          config: { link_type_id: string } | null;
        };
        assert.equal(switchedData.name, 'дельта', 'display-имя пересчитано из новой пары');
        assert.equal(switchedData.config?.link_type_id, freeBare.id);

        // 4) Структурное свойство нельзя создать под display-именем пары.
        const structuralClash = await createLinkProperty({
          name: 'беты',
          value_type: 'link',
          config: { structural: true, direction: 'out' },
        });
        assert.equal(structuralClash.statusCode, 409, structuralClash.body?.toString());
        const structuralClashDetails = duplicateDetails(structuralClash);
        assert.equal(structuralClashDetails.property_id, betaData.id);
        assert.equal(structuralClashDetails.conflict_property_id, betaData.id);

        // 5) Свободное структурное свойство создаётся.
        const structural = await createLinkProperty({
          name: 'связи-проекта',
          value_type: 'link',
          config: { structural: true, direction: 'out' },
        });
        assert.equal(structural.statusCode, 201, structural.body?.toString());
        const structuralData = structural.json().data as { id: string };

        // 6) Переименование структурного свойства в display-имя пары — 409,
        //    в свободное имя — 200.
        const structuralRenameClash = await patchProperty(structuralData.id, {
          name: 'беты',
        });
        assert.equal(
          structuralRenameClash.statusCode,
          409,
          structuralRenameClash.body?.toString(),
        );
        const structuralRenameDetails = duplicateDetails(structuralRenameClash);
        assert.equal(structuralRenameDetails.property_id, betaData.id);
        assert.equal(structuralRenameDetails.conflict_property_id, betaData.id);
        assert.equal((await getProperty(structuralData.id)).name, 'связи-проекта');

        const structuralRenameFree = await patchProperty(structuralData.id, {
          name: 'связи-архива',
        });
        assert.equal(structuralRenameFree.statusCode, 200, structuralRenameFree.body?.toString());
        assert.equal((await getProperty(structuralData.id)).name, 'связи-архива');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH link-полей на скалярное свойство → 422 VALIDATION_ERROR', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const scalar = await createRegistryProperty(ctx, {
          name: 'вес',
          value_type: 'number',
        });
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${scalar.id}`,
          headers: h,
          payload: { name_forward: 'некуда писать' },
        });
        assert.equal(patchRes.statusCode, 422, patchRes.body?.toString());
        const err = patchRes.json() as { error: { code: string } };
        assert.equal(err.error.code, 'VALIDATION_ERROR');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('DELETE a property value with nothing stored is an idempotent 204 (error cefb4db0)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const type = (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thought-types`,
            headers: h,
            payload: { name: 'Событие' },
          })
        ).json().data as { id: string };
        const prop = await createRegistryProperty(ctx, {
          name: 'плановый срок',
          value_type: 'date',
        });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${type.id}/properties`,
          headers: h,
          payload: { property_id: prop.id, required: false },
        });
        const thought = await createChild(ctx, 'Пустая дата');
        await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}`,
          headers: h,
          payload: { type_id: type.id },
        });

        // Nothing was ever stored for the property — the editor's blur path
        // fires this when the user tabs through an empty field. DELETE is
        // idempotent: success without effect, not 404.
        const noValueRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
        });
        assert.equal(noValueRes.statusCode, 204);

        // Store a value, delete it, then delete again — still 204 both times.
        const putRes = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
          payload: { value: '2026-09-06' },
        });
        assert.equal(putRes.statusCode, 200);
        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
        });
        assert.equal(delRes.statusCode, 204);
        const againRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/${prop.name}`,
          headers: h,
        });
        assert.equal(againRes.statusCode, 204);

        // An UNKNOWN property key is an addressing error — 422 (0.14.1: только
        // отсутствие свойства в справочнике отвергается), не idempotent no-op.
        const unknownRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thought}/properties/нет-такого-свойства`,
          headers: h,
        });
        assert.equal(unknownRes.statusCode, 422);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('PATCH …/properties принимает config.default_value_target (0.8.2, задача eb24beed)', async () => {
      const ctx = await buildRestContext();
      try {
        const h = authHeaders(ctx);
        const sourceThought = await createChild(ctx, 'Потенциальный источник');

        const propRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/properties`,
          headers: h,
          payload: {
            name: 'общий-дефолт-назначений',
            value_type: 'link',
            name_forward: 'общий-дефолт-назначений',
            name_reverse: 'обратно-общий-дефолт-назначений',
          },
        });
        assert.equal(propRes.statusCode, 201, propRes.body?.toString());
        const prop = propRes.json().data as { id: string; config: { link_type_id: string } | null };
        const ltId = prop.config?.link_type_id;
        assert.ok(ltId, 'свойство-связь получило тип связи');

        // Валидный target-дефолт: массив id источников.
        const patchRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
          headers: h,
          payload: { config: { link_type_id: ltId, default_value_target: [sourceThought] } },
        });
        assert.equal(patchRes.statusCode, 200, patchRes.body?.toString());
        const updated = patchRes.json().data as { config: { default_value_target?: string[] } | null };
        assert.deepEqual(updated.config?.default_value_target, [sourceThought]);

        // Несуществующий id — 422.
        const badRes = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${prop.id}`,
          headers: h,
          payload: { config: { link_type_id: ltId, default_value_target: ['00000000-0000-4000-8000-0000000000ff'] } },
        });
        assert.equal(badRes.statusCode, 422);

        // У скаляра ключ недопустим.
        const scalar = await createRegistryProperty(ctx, { name: 'скаляр-цель-дефолта', value_type: 'text' });
        const scalarBad = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/properties/${scalar.id}`,
          headers: h,
          payload: { config: { default_value_target: [sourceThought] } },
        });
        assert.equal(scalarBad.statusCode, 422);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
