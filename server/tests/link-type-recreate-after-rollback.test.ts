/**
 * Повторное создание типа связи после отказа/отката в РАБОЧЕМ слое
 * (ошибка b28d29a6).
 *
 * Клиент при отказе записи свойства-связи откатывает создание: снимает
 * привязки и удаляет свойство, а удаление свойства уносит и парный `link_type`.
 * В рабочем слое это НАДГРОБИЕ: строка `link_types` остаётся в слое с теми же
 * `name_forward_key`/`name_reverse_key`, и уникальный индекс
 * `(name_forward_key, name_reverse_key, layer_id)` (миграция 025) продолжает
 * держать пару. Проверка повтора читает `link_types_v`, надгробия не видит →
 * пропускает INSERT → сырой `UNIQUE constraint failed` доходил до клиента как
 * 500.
 *
 * Ожидание: повторное создание после удаления В СЛОЕ пробуждает надгробие
 * (строка остаётся одна, id прежний), 500 нет; в ОСНОВЕ удаление физическое —
 * повторное создание по-прежнему даёт новую строку (поведение не изменилось).
 * Живой дубль отвечает `DUPLICATE` (409), а не сырым сбоем SQLite.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, typeNameKey } from '@etn/shared';

import { createLayer } from '../src/domain/layer-service.js';
import { createLinkType, deleteLinkType } from '../src/domain/link-type-service.js';
import {
  createNetworkProperty,
  deleteNetworkProperty,
} from '../src/domain/property-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import {
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Физические строки слоя с этой парой ключей (включая надгробия). */
function rowsWithNames(
  ndb: RestTestContext['ndb'],
  layerId: string,
  forwardKey: string,
  reverseKey: string,
): Array<{ id: string; deleted: number }> {
  return ndb
    .prepare(
      `SELECT id, deleted FROM link_types
       WHERE layer_id = ? AND name_forward_key = ? AND name_reverse_key = ?
       ORDER BY deleted, id`, // layers:physical-read — тест смотрит физическое состояние слоя
    )
    .all(layerId, forwardKey, reverseKey) as Array<{ id: string; deleted: number }>;
}

/** Живая строка пары, видимая в слое (`link_types_v`). */
function visibleWithNames(
  ndb: RestTestContext['ndb'],
  forwardKey: string,
  reverseKey: string,
): Array<{ id: string; name_forward: string; name_reverse: string }> {
  return ndb
    .prepare(
      'SELECT id, name_forward, name_reverse FROM link_types_v WHERE name_forward_key = ? AND name_reverse_key = ?',
    )
    .all(forwardKey, reverseKey) as Array<{
    id: string;
    name_forward: string;
    name_reverse: string;
  }>;
}

describe(
  'повторное создание типа связи после удаления в слое (ошибка b28d29a6)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('слой: create → delete → create не падает UNIQUE и оставляет одну строку (id прежний)', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: 'Слой правок',
          createdBy: ctx.adminId,
        });
        const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        try {
          const first = createLinkType(
            layerNdb,
            { name_forward: 'Тип А', name_reverse: 'Тип Б' },
            ctx.adminId,
          );
          deleteLinkType(layerNdb, first.id, undefined, {});

          // Шаг воспроизведения: клиент повторяет создание с теми же именами.
          const second = createLinkType(
            layerNdb,
            { name_forward: 'Тип А', name_reverse: 'Тип Б' },
            ctx.adminId,
          );

          assert.equal(second.id, first.id, 'надгробие пробуждается с прежним id');
          assert.equal(second.name_forward, 'Тип А');
          assert.equal(second.name_reverse, 'Тип Б');

          const visible = visibleWithNames(layerNdb, 'тип а', 'тип б');
          assert.equal(visible.length, 1, 'в слое ровно одна живая запись пары');
          assert.equal(visible[0]!.id, first.id);

          const physical = rowsWithNames(layerNdb, layer.id, 'тип а', 'тип б');
          assert.equal(physical.length, 1, 'физическая строка одна (надгробие не плодит дубль)');
          assert.equal(physical[0]!.deleted, 0, 'строка снова живая');
        } finally {
          closeNetworkDb(ctx.networkId, layer.id);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой: создание свойства-связи после отката проходит с прежним link_type', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: 'Слой отката',
          createdBy: ctx.adminId,
        });
        const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        try {
          // Создание свойства-связи (property-service.ts) автоматически создаёт
          // тип связи — путь, на котором ошибка воспроизводится из GUI.
          const input = {
            name: 'связь',
            name_forward: 'связан с',
            name_reverse: 'связан от',
            value_type: 'link' as const,
          };
          const first = createNetworkProperty(layerNdb, input, ctx.adminId);
          const firstLinkTypeId = first.config?.['link_type_id'];
          assert.equal(typeof firstLinkTypeId, 'string');

          // Откат клиента после отказа записи: привязки уже сняты, свойство
          // удаляется — вместе с ним умирает и парный тип связи.
          deleteNetworkProperty(layerNdb, first.id);

          // Повторная попытка с теми же именами не должна давать 500 UNIQUE.
          const second = createNetworkProperty(layerNdb, input, ctx.adminId);
          assert.equal(
            second.config?.['link_type_id'],
            firstLinkTypeId,
            'тип связи пробуждён, а не задублирован',
          );

          const visible = visibleWithNames(
            layerNdb,
            typeNameKey('связан с'),
            typeNameKey('связан от'),
          );
          assert.equal(visible.length, 1, 'ровно один видимый тип связи на пару имён');
        } finally {
          closeNetworkDb(ctx.networkId, layer.id);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('основа: удаление физическое — повторное создание даёт новую строку (поведение прежнее)', async () => {
      const ctx = await buildRestContext();
      try {
        const first = createLinkType(
          ctx.ndb,
          { name_forward: 'Основной А', name_reverse: 'Основной Б' },
          ctx.adminId,
        );
        deleteLinkType(ctx.ndb, first.id, undefined, {});
        assert.equal(
          rowsWithNames(ctx.ndb, BASE_LAYER_ID, 'основной а', 'основной б').length,
          0,
          'в основе строка удалена физически',
        );

        const second = createLinkType(
          ctx.ndb,
          { name_forward: 'Основной А', name_reverse: 'Основной Б' },
          ctx.adminId,
        );
        assert.notEqual(second.id, first.id, 'в основе повторное создание — новый тип');
        assert.equal(
          rowsWithNames(ctx.ndb, BASE_LAYER_ID, 'основной а', 'основной б').length,
          1,
          'ровно одна строка пары',
        );

        // Живой дубль по-прежнему DUPLICATE, а не сырой сбой SQLite.
        assert.throws(
          () =>
            createLinkType(
              ctx.ndb,
              { name_forward: 'Основной А', name_reverse: 'Основной Б' },
              ctx.adminId,
            ),
          (err: unknown) => (err as { code?: string }).code === 'DUPLICATE',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
