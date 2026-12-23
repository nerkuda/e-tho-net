/**
 * Значения свойств в `.etnx`: цикл «экспорт → импорт» и архивы прежней формы
 * (ошибка 5b0dba7d).
 *
 * Дефект: `collectPropertyValues` отдавала в манифест сырые строки
 * `property_values_v` — физические `value_text`/`value_date`/`value_number`/
 * `value_bool` и служебные `pk`, `layer_id`, `base_version`, `created_by`,
 * `updated_by`; поля `value`, которое читает импорт, не было. После импорта
 * все значения свойств оказывались пустыми, а повторный импорт затирал уже
 * существующие значения (ON CONFLICT обнуляет все колонки).
 *
 * Тест закрепляет:
 *   * манифест несёт `value` и не несёт физических `value_*` и служебных полей;
 *   * цикл «экспорт продуктовым кодом → импорт → сверка» сохраняет текст,
 *     число, дату и логическое;
 *   * манифест прежней формы (физические колонки, без `value`) импортируется
 *     с восстановлением значений.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { exportToEtnx } from '../src/domain/export-service.js';
import { valueFromStoredColumns } from '../src/domain/etnx-format.js';
import { importFromEtnx, readManifestFromBuffer } from '../src/domain/import-service.js';
import { getPropertyValues } from '../src/domain/property-service.js';
import { logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

/** Ответ продуктового маршрута в тестовом приложении. */
async function call(
  ctx: RestTestContext,
  method: 'POST' | 'PUT',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: Buffer }> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...authHeaders(ctx),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: res.statusCode, body: res.rawPayload };
}

function dataOf(res: { body: Buffer }): Json {
  return ((JSON.parse(res.body.toString('utf8')) as Json).data ?? {}) as Json;
}

/** Собрать zip в память: манифест и, при необходимости, бинарь вложения. */
async function archiveOf(manifest: unknown): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  await archive.finalize();
  return await done;
}

/** Значения мысли по `property_id` — как их читает продукт. */
function valuesByProperty(ctx: RestTestContext, thoughtId: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const pv of getPropertyValues(ctx.ndb, 'thought', thoughtId)) {
    out.set(pv.property_id, pv.value);
  }
  return out;
}

describe(
  'значения свойств в .etnx (5b0dba7d)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('экспорт продуктовым кодом → импорт: текст, число, дата и логическое сохраняются', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-pv-${randomUUID()}.etnx`);
      const stamp = `PV ${randomUUID().slice(0, 6)}`;
      try {
        const type = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, {
          name: `${stamp} тип`,
        });
        assert.equal(type.status, 201, type.body.toString());
        const typeId = dataOf(type).id as string;

        const specs: Array<{
          valueType: 'text' | 'number' | 'date' | 'bool';
          value: unknown;
          config?: Record<string, unknown>;
        }> = [
          { valueType: 'text', value: 'значение текста' },
          // 0.17.3 (ошибка 328189e2): множественный text едет в манифест
          // массивом, а не JSON-строкой в value_text.
          { valueType: 'text', value: ['один', 'два'], config: { multiple: true } },
          { valueType: 'number', value: 42.5 },
          { valueType: 'date', value: '2026-12-11' },
          { valueType: 'bool', value: true },
        ];
        const propertyIds: string[] = [];
        const propertyNames: string[] = [];
        for (const spec of specs) {
          const created = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
            name: `${stamp} ${spec.valueType}${spec.config ? '-multi' : ''}`,
            value_type: spec.valueType,
            ...(spec.config === undefined ? {} : { config: spec.config }),
          });
          assert.equal(created.status, 201, created.body.toString());
          const data = dataOf(created);
          propertyIds.push(data.id as string);
          propertyNames.push(data.name as string);
          const attached = await call(
            ctx,
            'POST',
            `/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
            { property_id: data.id, required: false },
          );
          assert.equal(attached.status, 201, attached.body.toString());
        }

        const thought = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
          title: `${stamp} мысль`,
          type_id: typeId,
          create_link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        assert.equal(thought.status, 201, thought.body.toString());
        const thoughtId = dataOf(thought).id as string;

        for (let i = 0; i < specs.length; i += 1) {
          const put = await call(
            ctx,
            'PUT',
            `/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(propertyNames[i]!)}`,
            { value: specs[i]!.value },
          );
          assert.equal(put.status, 200, put.body.toString());
        }

        // Экспорт — продуктовым кодом (та же функция, что у задания экспорта).
        await exportToEtnx(
          ctx.ndb,
          [ctx.homeId, thoughtId],
          {
            include_types: true,
            include_attachments: true,
            include_chronology: true,
            include_subtree: true,
            subtree_depth: 2,
          },
          { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test' },
          outPath,
        );
        const archive = readFileSync(outPath);

        // Манифест: поле `value` есть, физических `value_*` и служебных полей нет.
        const manifest = await readManifestFromBuffer(archive, logger);
        const rows = manifest.property_values.filter((pv) => pv.owner_id === thoughtId);
        assert.equal(rows.length, specs.length);
        for (const row of rows) {
          const keys = Object.keys(row);
          assert.ok(keys.includes('value'), `строка несёт value: ${keys.join(', ')}`);
          for (const forbidden of [
            'value_text',
            'value_date',
            'value_number',
            'value_bool',
            'value_thought_ref',
            'pk',
            'layer_id',
            'base_version',
            'created_by',
            'updated_by',
          ]) {
            assert.ok(!keys.includes(forbidden), `служебное/физическое поле ${forbidden} не едет`);
          }
        }

        // Импорт того же архива: значения не теряются и не затираются.
        const result = await importFromEtnx(
          ctx.ndb,
          archive,
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(result.property_values_set, specs.length);

        const values = valuesByProperty(ctx, thoughtId);
        for (let i = 0; i < specs.length; i += 1) {
          assert.deepEqual(
            values.get(propertyIds[i]!),
            specs[i]!.value,
            `значение свойства ${specs[i]!.valueType} после цикла`,
          );
        }
      } finally {
        rmSync(outPath, { force: true });
        await closeRestContext(ctx);
      }
    });

    it('valueFromStoredColumns: множественный text — массив/легаси-скаляр, скалярный — verbatim', () => {
      assert.deepEqual(
        valueFromStoredColumns({ value_text: '["a","b"]', value_type: 'text', property_multiple: 1 }),
        ['a', 'b'],
      );
      assert.deepEqual(
        valueFromStoredColumns({ value_text: 'a, b', value_type: 'text', property_multiple: true }),
        ['a, b'],
        'легаси-скаляр множественного text — одно значение',
      );
      assert.equal(
        valueFromStoredColumns({ value_text: '["a"]', value_type: 'text', property_multiple: 0 }),
        '["a"]',
        'скалярный text не парсится как массив',
      );
    });

    it('манифест прежней формы (физические колонки, без value) импортируется со значениями', async () => {
      const ctx = await buildRestContext();
      const now = new Date().toISOString();
      const stamp = `PV old ${randomUUID().slice(0, 6)}`;
      const thoughtId = randomUUID();
      const properties = [
        { id: randomUUID(), name: `${stamp} текст`, value_type: 'text', value_text: 'старый текст' },
        { id: randomUUID(), name: `${stamp} число`, value_type: 'number', value_number: 7.25 },
        { id: randomUUID(), name: `${stamp} дата`, value_type: 'date', value_date: '2025-05-05' },
        { id: randomUUID(), name: `${stamp} флаг`, value_type: 'bool', value_bool: 1 },
      ];
      // Форма экспорта до исправления 5b0dba7d: raw-строка property_values_v —
      // физическая value_*-колонка и служебные поля, поля `value` нет.
      const manifest = {
        format: 'etnx',
        version: ETNX_VERSION,
        exported_at: now,
        source: { network_id: 'old', network_name: 'old', user_id: 'old' },
        thought_types: [],
        link_types: [],
        properties: properties.map((p) => ({
          id: p.id,
          name: p.name,
          value_type: p.value_type,
          config: null,
          description: null,
        })),
        type_properties: [],
        thoughts: [
          {
            id: thoughtId,
            title: `${stamp} мысль`,
            type_id: null,
            icon: null,
            icon_kind: 'emoji',
            active: true,
            created_at: now,
            created_by: 'old',
          },
        ],
        thought_synonyms: [],
        links: [],
        comments: [],
        comment_targets: [],
        property_values: properties.map((p, index) => ({
          pk: index + 1,
          id: randomUUID(),
          layer_id: '00000000-0000-4000-8000-0000000000ba5e',
          base_version: 0,
          owner_type: 'thought',
          owner_id: thoughtId,
          property_id: p.id,
          value_text: 'value_text' in p ? p.value_text : null,
          value_date: 'value_date' in p ? p.value_date : null,
          value_number: 'value_number' in p ? p.value_number : null,
          value_bool: 'value_bool' in p ? p.value_bool : null,
          value_thought_ref: null,
          created_by: 'old',
          updated_by: 'old',
          updated_at: now,
        })),
        attachments: [],
      };
      try {
        const result = await importFromEtnx(
          ctx.ndb,
          await archiveOf(manifest),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(result.property_values_set, properties.length);

        // Новые мысли импорт создаёт с новым id (title-путь) — адрес берём из remap.
        const importedId = result.thoughtIdRemap.get(thoughtId);
        assert.equal(typeof importedId, 'string');
        const values = valuesByProperty(ctx, importedId as string);
        assert.equal(values.get(properties[0]!.id), 'старый текст');
        assert.equal(values.get(properties[1]!.id), 7.25);
        assert.equal(values.get(properties[2]!.id), '2025-05-05');
        assert.equal(values.get(properties[3]!.id), true);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
