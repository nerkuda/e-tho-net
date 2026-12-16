/**
 * Повторное создание ТИПА МЫСЛИ после отказа/отката в РАБОЧЕМ слое
 * (ошибка b28d29a6; тот же класс, что и у типа связи).
 *
 * В рабочем слое удаление типа мысли — НАДГРОБИЕ: строка `thought_types`
 * остаётся в слое с тем же `name_key`, и уникальный индекс
 * `(name_key, layer_id)` (миграция 025, §171) продолжает держать имя.
 * Предпроверка `createThoughtType` читает `thought_types_v`, надгробия не
 * видит → пропускает INSERT → сырой `UNIQUE constraint failed` доходил до
 * клиента как 500. Тот же путь использует MCP `etn.ontology.write`
 * `thought_types[]` (ontology-write-service.ts делегирует в createThoughtType).
 *
 * Ожидание: повторное создание после удаления В СЛОЕ пробуждает надгробие
 * (одна строка, прежний id, deleted=0, version+1), 500 нет; живой дубль
 * по-прежнему `DUPLICATE` (409); в ОСНОВЕ удаление физическое — поведение
 * прежнее (новая строка).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, typeNameKey } from '@etn/shared';

import { createLayer } from '../src/domain/layer-service.js';
import { writeOntology } from '../src/domain/ontology-write-service.js';
import { createThoughtType, deleteThoughtType } from '../src/domain/thought-type-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import {
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Физические строки слоя с этим именем (включая надгробия). */
function rowsWithName(
  ndb: RestTestContext['ndb'],
  layerId: string,
  name: string,
): Array<{ id: string; deleted: number; version: number }> {
  return ndb
    .prepare(
      `SELECT id, deleted, version FROM thought_types
       WHERE layer_id = ? AND name_key = ?
       ORDER BY deleted, id`, // layers:physical-read — тест смотрит физическое состояние слоя
    )
    .all(layerId, typeNameKey(name)) as Array<{ id: string; deleted: number; version: number }>;
}

/** Видимая в слое строка типа с этим именем (`thought_types_v`). */
function visibleWithName(
  ndb: RestTestContext['ndb'],
  name: string,
): Array<{ id: string; name: string }> {
  return ndb
    .prepare('SELECT id, name FROM thought_types_v WHERE name_key = ?')
    .all(typeNameKey(name)) as Array<{ id: string; name: string }>;
}

describe(
  'повторное создание типа мысли после удаления в слое (ошибка b28d29a6)',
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
          const first = createThoughtType(layerNdb, { name: 'Тип проверки' }, ctx.adminId);
          deleteThoughtType(layerNdb, first.id, undefined, {});

          // Шаг воспроизведения: клиент повторяет создание с тем же именем.
          const second = createThoughtType(layerNdb, { name: 'Тип проверки' }, ctx.adminId);

          assert.equal(second.id, first.id, 'надгробие пробуждается с прежним id');
          assert.equal(second.name, 'Тип проверки');

          const visible = visibleWithName(layerNdb, 'Тип проверки');
          assert.equal(visible.length, 1, 'в слое ровно одна живая запись имени');
          assert.equal(visible[0]!.id, first.id);

          const physical = rowsWithName(layerNdb, layer.id, 'Тип проверки');
          assert.equal(physical.length, 1, 'физическая строка одна (надгробие не плодит дубль)');
          assert.equal(physical[0]!.deleted, 0, 'строка снова живая');
          assert.ok(
            physical[0]!.version > 1,
            'пробуждение — правка строки: версия увеличилась',
          );

          // Живой дубль — по-прежнему DUPLICATE, а не сырой сбой SQLite.
          assert.throws(
            () => createThoughtType(layerNdb, { name: 'Тип проверки' }, ctx.adminId),
            (err: unknown) => (err as { code?: string }).code === 'DUPLICATE',
          );
        } finally {
          closeNetworkDb(ctx.networkId, layer.id);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой: MCP-путь etn.ontology.write thought_types[] проходит после удаления', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: 'Слой онтологии',
          createdBy: ctx.adminId,
        });
        const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        try {
          const firstWrite = writeOntology(
            layerNdb,
            { network_id: ctx.networkId, thought_types: [{ name: 'Тип через MCP' }] },
            ctx.adminId,
          );
          const firstId = firstWrite.thought_types[0]!.id;
          deleteThoughtType(layerNdb, firstId, undefined, {});

          // Повторный батч с тем же именем — тот же путь, что у MCP-агента.
          const secondWrite = writeOntology(
            layerNdb,
            { network_id: ctx.networkId, thought_types: [{ name: 'Тип через MCP' }] },
            ctx.adminId,
          );
          assert.equal(
            secondWrite.thought_types[0]!.id,
            firstId,
            'writeOntology пробуждает надгробие, а не падает 500',
          );
          assert.equal(visibleWithName(layerNdb, 'Тип через MCP').length, 1);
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
        const first = createThoughtType(ctx.ndb, { name: 'Базовый проверочный' }, ctx.adminId);
        deleteThoughtType(ctx.ndb, first.id, undefined, {});
        assert.equal(
          rowsWithName(ctx.ndb, BASE_LAYER_ID, 'Базовый проверочный').length,
          0,
          'в основе строка удалена физически',
        );

        const second = createThoughtType(ctx.ndb, { name: 'Базовый проверочный' }, ctx.adminId);
        assert.notEqual(second.id, first.id, 'в основе повторное создание — новый тип');
        assert.equal(
          rowsWithName(ctx.ndb, BASE_LAYER_ID, 'Базовый проверочный').length,
          1,
          'ровно одна строка имени',
        );

        assert.throws(
          () => createThoughtType(ctx.ndb, { name: 'Базовый проверочный' }, ctx.adminId),
          (err: unknown) => (err as { code?: string }).code === 'DUPLICATE',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
