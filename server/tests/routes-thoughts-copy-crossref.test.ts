/**
 * Сквозной REST-тест `POST /networks/:networkId/thoughts/copy-batch` и значений
 * свойства `cross_network_ref` (ошибка 24d1293a, требование 717ca2cb).
 *
 * Маршрут обязан передавать кросс-сетевой контекст в фасад копирования:
 *   * значение с живой целью в чужой сети переносится как есть (снапшот имени
 *     заполняется живым резолвом), `warnings` пуст;
 *   * непереносимое значение (адрес указывает на саму сеть-получатель) не
 *     теряется молча — возвращается в `warnings` (`PROPERTY_NOT_COPIED`) с
 *     перечнем свойств, остальные свойства мысли при этом копируются.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { formatCrossNetworkAddress, type CrossNetworkRefValue } from '@etn/shared';

import { authHeaders, buildRestContext, closeRestContext, nativeAvailable } from './rest-helpers.js';
import { SystemDb } from '../src/db/system-db.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { createLogger } from '../src/logger.js';
import { getPropertyValues } from '../src/domain/property-service.js';

/**
 * Системная БД REST-контекста теста живёт в `:memory:`, а маршрут получает
 * доступные пользователю сети через `getAccessibleNetworkIdsForUser(dataDir)`
 * — файловую `_system.db`. Заводим файловый реестр с тем же пользователем и
 * тем же членством, чтобы живой резолв цели был разрешён (продовый путь).
 */
function seedFileSystemAccess(dataDir: string, userId: string, networkIds: string[]): void {
  const sys = SystemDb.open(dataDir, createLogger('silent'));
  try {
    sys.createUser({ id: userId, username: 'admin', displayName: 'Admin', isAdmin: true });
    for (const id of networkIds) {
      sys.createNetworkRow(id, userId, `net-${id.slice(0, 8)}`, null);
      sys.addNetworkMember(id, userId, 'owner', userId);
    }
  } finally {
    sys.close();
  }
}

/** Зарегистрировать свойство в реестре сети. */
function seedProperty(
  dataDir: string,
  networkId: string,
  name: string,
  valueType: 'text' | 'cross_network_ref',
): void {
  const ndb = openNetworkDb(dataDir, networkId, createLogger('silent'));
  ndb
    .prepare(
      `INSERT INTO properties (id, layer_id, deleted, base_version, name, name_key, value_type, config, description, created_at, updated_at)
       VALUES (?, ?, 0, 0, ?, ?, ?, NULL, NULL, ?, ?)`,
    )
    .run(
      randomUUID(),
      ndb.layerId,
      name,
      name.toLowerCase(),
      valueType,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
}

/** Минимальный снапшот мысли для copy-batch. */
function snapshotThought(title: string): Record<string, unknown> {
  return {
    title,
    synonyms: [],
    type: { id: null, name: null },
    icon: null,
    icon_kind: 'emoji',
    active: true,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

type CopyWarning = {
  code: string;
  thought_id: string;
  source_thought_id: string | null;
  properties: string[];
  message: string;
};

type CopyBatchData = {
  thought_id_map: Record<string, string>;
  created_thoughts: Array<{ id: string }>;
  warnings: CopyWarning[];
};

describe(
  'POST /thoughts/copy-batch — cross_network_ref (ошибка 24d1293a)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит живое значение с контекстом и возвращает warning для непереносимого', async () => {
      const ctx = await buildRestContext();
      let netB: string | null = null;
      let netC: string | null = null;
      try {
        const headers = authHeaders(ctx);

        // Сеть-цель адреса (C) с мыслью-целью.
        const createdC = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Target of the cross ref' },
        });
        assert.equal(createdC.statusCode, 201, createdC.body);
        netC = (createdC.json().data as { id: string }).id;

        const thoughtC = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${netC}/thoughts`,
          headers,
          payload: { title: 'Цель в сети C' },
        });
        assert.equal(thoughtC.statusCode, 201, thoughtC.body);
        const thoughtCId = (thoughtC.json().data as { id: string }).id;

        // Сеть-получатель копии (B) с реестром свойств и мыслью-приёмником.
        const createdB = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Copy target' },
        });
        assert.equal(createdB.statusCode, 201, createdB.body);
        netB = (createdB.json().data as { id: string }).id;
        seedProperty(ctx.dataDir, netB, 'обычное', 'text');
        seedProperty(ctx.dataDir, netB, 'кросс-ссылка', 'cross_network_ref');

        const pasteTarget = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${netB}/thoughts`,
          headers,
          payload: { title: 'Paste target' },
        });
        assert.equal(pasteTarget.statusCode, 201, pasteTarget.body);
        const pasteTargetId = (pasteTarget.json().data as { id: string }).id;

        seedFileSystemAccess(ctx.dataDir, ctx.adminId, [ctx.networkId, netB, netC]);

        // 1. Значение указывает на чужую сеть C — переносится как есть.
        const liveAddress = formatCrossNetworkAddress(netC, thoughtCId);
        const sourceId = randomUUID();
        const okCopy = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${netB}/thoughts/copy-batch`,
          headers,
          payload: {
            source_network_id: ctx.networkId,
            parent_thought_id: pasteTargetId,
            thoughts: [
              {
                source_id: sourceId,
                thought: snapshotThought('С живой кросс-ссылкой'),
                properties: { обычное: 'текст', 'кросс-ссылка': liveAddress },
              },
            ],
            links: [],
          },
        });
        assert.equal(okCopy.statusCode, 200, okCopy.body);
        const okData = okCopy.json().data as CopyBatchData;
        assert.deepEqual(okData.warnings, [], 'warnings пуст при успешном переносе');
        const okId = okData.thought_id_map[sourceId]!;
        const ndbB = openNetworkDb(ctx.dataDir, netB, createLogger('silent'));
        const okValues = getPropertyValues(ndbB, 'thought', okId, new Set([netC!]));
        const stored = okValues.find((v) => v.property_name === 'кросс-ссылка')
          ?.value as CrossNetworkRefValue[] | undefined;
        assert.equal(stored?.length, 1, 'значение cross_network_ref перенесено');
        assert.equal(stored![0]!.network_id, netC);
        assert.equal(stored![0]!.thought_id, thoughtCId);
        assert.equal(stored![0]!.unresolved, false, 'живой резолв цели прошёл');
        assert.equal(stored![0]!.title_snapshot, 'Цель в сети C');

        // 2. Значение указывает на саму сеть-получатель — запись отвергается,
        //    но копия не падает и потеря не молчалива: warning + прочие свойства.
        const selfAddress = formatCrossNetworkAddress(netB, pasteTargetId);
        const sourceId2 = randomUUID();
        const warnedCopy = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${netB}/thoughts/copy-batch`,
          headers,
          payload: {
            source_network_id: ctx.networkId,
            parent_thought_id: pasteTargetId,
            thoughts: [
              {
                source_id: sourceId2,
                thought: snapshotThought('С непереносимой кросс-ссылкой'),
                properties: { обычное: 'другое', 'кросс-ссылка': selfAddress },
              },
            ],
            links: [],
          },
        });
        assert.equal(warnedCopy.statusCode, 200, warnedCopy.body);
        const warnedData = warnedCopy.json().data as CopyBatchData;
        const warnedId = warnedData.thought_id_map[sourceId2]!;
        assert.equal(warnedData.warnings.length, 1, 'одно предупреждение на мысль');
        const warning = warnedData.warnings[0]!;
        assert.equal(warning.code, 'PROPERTY_NOT_COPIED');
        assert.equal(warning.thought_id, warnedId);
        assert.equal(warning.source_thought_id, sourceId2);
        assert.deepEqual(warning.properties, ['кросс-ссылка']);
        assert.doesNotMatch(
          warning.message,
          /INTERNAL|EtnError|CrossNetworkAccessContext|cross_network_ref/,
          'текст предупреждения — в терминах пользователя, без внутренних кодов',
        );

        const warnedValues = getPropertyValues(ndbB, 'thought', warnedId, new Set([netC!]));
        assert.equal(
          warnedValues.find((v) => v.property_name === 'обычное')?.value,
          'другое',
          'прочие свойства мысли копируются',
        );
        assert.equal(
          warnedValues.some((v) => v.property_name === 'кросс-ссылка'),
          false,
          'непереносимое значение не записано',
        );

        // 3. Значение в клиентской DTO-форме CrossNetworkRefValue[] (как его
        //    отдаёт чтение свойств и шлёт вставка из GUI): с контекстом
        //    сворачивается в адрес и переносится, warnings пуст.
        const sourceId3 = randomUUID();
        const dtoCopy = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${netB}/thoughts/copy-batch`,
          headers,
          payload: {
            source_network_id: ctx.networkId,
            parent_thought_id: pasteTargetId,
            thoughts: [
              {
                source_id: sourceId3,
                thought: snapshotThought('С DTO-ссылкой из GUI'),
                properties: {
                  'кросс-ссылка': [
                    {
                      network_id: netC,
                      thought_id: thoughtCId,
                      title_snapshot: 'Цель в сети C',
                      unresolved: false,
                      resolved_at: null,
                    },
                  ],
                },
              },
            ],
            links: [],
          },
        });
        assert.equal(dtoCopy.statusCode, 200, dtoCopy.body);
        const dtoData = dtoCopy.json().data as CopyBatchData;
        assert.deepEqual(dtoData.warnings, [], 'DTO-форма переносится с контекстом');
        const dtoId = dtoData.thought_id_map[sourceId3]!;
        const dtoValues = getPropertyValues(ndbB, 'thought', dtoId, new Set([netC!]));
        const dtoStored = dtoValues.find((v) => v.property_name === 'кросс-ссылка')
          ?.value as CrossNetworkRefValue[] | undefined;
        assert.equal(dtoStored?.length, 1, 'значение cross_network_ref перенесено');
        assert.equal(dtoStored![0]!.network_id, netC);
        assert.equal(dtoStored![0]!.thought_id, thoughtCId);
        assert.equal(dtoStored![0]!.unresolved, false);
        assert.equal(dtoStored![0]!.title_snapshot, 'Цель в сети C');
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        if (netC !== null) closeNetworkDb(netC);
        await closeRestContext(ctx);
      }
    });
  },
);
