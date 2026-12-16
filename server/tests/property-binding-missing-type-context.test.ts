/**
 * Отказ «тип-владелец привязки свойства не найден» называет поле и тип
 * (ошибка eb3afd06).
 *
 * До фикса `NOT_FOUND` нёс только `{ entity: 'type', id }`: клиент не мог
 * сказать, в какой строке ограничения («Типы источников» / «Типы назначений» /
 * «Типы мыслей») проблема и какой тип удалён, и показывал общий текст «объект
 * не найден». Контракт отказа: `details.field = "type_property.owner_id"`
 * (`BINDING_TYPE_MISSING_FIELD`), `details.type_id`, `details.side` (если
 * известна); у слоёного надгробия дополнительно `details.type_name` — имя
 * читается из базовой строки, хотя в `_v` типа уже нет. Код ошибки и прежние
 * `entity`/`id` не меняются.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

import { createLayer } from '../src/domain/layer-service.js';
import { deleteThoughtType, createThoughtType } from '../src/domain/thought-type-service.js';
import {
  BINDING_TYPE_MISSING_FIELD,
  createNetworkProperty,
  createTypeProperty,
  setTypePropertyDefaultOverride,
} from '../src/domain/property-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Создать тип мысли через REST. */
async function createThoughtTypeViaRest(ctx: RestTestContext, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thought-types`,
    headers: authHeaders(ctx),
    payload: { name },
  });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

describe(
  'NOT_FOUND типа-владельца привязки: контекст строки и типа (eb3afd06)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('REST: удалённый тип — ответ называет поле, тип и сторону строки', async () => {
      const ctx = await buildRestContext();
      try {
        const typeId = await createThoughtTypeViaRest(ctx, 'Тип C');
        // Тип удалён при открытом клиентском диалоге (шаг воспроизведения).
        const removed = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(removed.statusCode, 204, removed.body?.toString());

        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thought-types/${typeId}/properties`,
          headers: authHeaders(ctx),
          payload: { key: 'связь-с-типом-c', value_type: 'text', side: 'source' },
        });

        assert.equal(res.statusCode, 404, res.body?.toString());
        const error = (res.json() as { error: { code: string; details: Record<string, unknown> } })
          .error;
        assert.equal(error.code, 'NOT_FOUND');
        assert.deepEqual(error.details, {
          entity: 'type',
          id: typeId,
          field: BINDING_TYPE_MISSING_FIELD,
          type_id: typeId,
          side: 'source',
        });
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой: надгробие типа отдаёт его имя, строка и сторона сохранены', () => {
      // Слоёное удаление оставляет базовую строку — имя типа доступно клиенту
      // для человекочитаемого текста (в основе строка стирается физически).
      return (async () => {
        const ctx = await buildRestContext();
        try {
          const layer = createLayer(ctx.ndb, {
            parentId: BASE_LAYER_ID,
            title: 'Слой правок',
            createdBy: ctx.adminId,
          });
          const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
          try {
            const type = createThoughtType(layerNdb, { name: 'Тип из слоя' }, ctx.adminId);
            deleteThoughtType(layerNdb, type.id, undefined, {});

            let details: Record<string, unknown> | null = null;
            try {
              createTypeProperty(
                layerNdb,
                'thought_type',
                type.id,
                { key: 'поле-слоя', value_type: 'text', side: 'target' },
                ctx.adminId,
              );
            } catch (err) {
              details = (err as { details?: Record<string, unknown> }).details ?? null;
            }
            assert.deepEqual(details, {
              entity: 'type',
              id: type.id,
              field: BINDING_TYPE_MISSING_FIELD,
              type_id: type.id,
              type_name: 'Тип из слоя',
              side: 'target',
            });
          } finally {
            closeNetworkDb(ctx.networkId, layer.id);
          }
        } finally {
          await closeRestContext(ctx);
        }
      })();
    });

    it('оверрайд дефолта: удалённый тип — тоже конкретный отказ (поле и тип)', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: 'Слой оверрайдов',
          createdBy: ctx.adminId,
        });
        const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        try {
          const type = createThoughtType(layerNdb, { name: 'Тип оверрайда' }, ctx.adminId);
          // Справочник сети — в основе; сеттер оверрайда проверяет владельца в
          // слое запроса, поэтому удаление типа делаем в том же слое.
          const prop = createNetworkProperty(
            ctx.ndb,
            { name: 'дефолт-оверрайда', value_type: 'text' },
            ctx.adminId,
          );
          deleteThoughtType(layerNdb, type.id, undefined, {});
          let details: Record<string, unknown> | null = null;
          try {
            // Сеттер оверрайда идёт через `assertOverridableProperty`.
            setTypePropertyDefaultOverride(
              layerNdb,
              'thought_type',
              type.id,
              prop.id,
              'значение',
              ctx.adminId,
            );
          } catch (err) {
            details = (err as { details?: Record<string, unknown> }).details ?? null;
          }
          assert.equal(details?.['field'], BINDING_TYPE_MISSING_FIELD);
          assert.equal(details?.['type_id'], type.id);
          assert.equal(details?.['type_name'], 'Тип оверрайда');
        } finally {
          closeNetworkDb(ctx.networkId, layer.id);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
