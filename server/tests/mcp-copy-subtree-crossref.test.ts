/**
 * MCP-тест `etn.thoughts.copy_subtree` и значений свойства `cross_network_ref`
 * (ошибка 24d1293a, требование 717ca2cb).
 *
 * Фасад обязан передавать кросс-сетевой контекст в домен копирования:
 *   * значение с живой целью в третьей сети переносится как есть (живой резолв
 *     и снапшот имени), `warnings` пуст;
 *   * непереносимое значение (адрес указывает на сеть-получатель) не теряется
 *     молча — возвращается в `warnings` (`PROPERTY_NOT_COPIED`) MCP-ответа,
 *     остальные свойства мысли копируются.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { formatCrossNetworkAddress, type CrossNetworkRefValue } from '@etn/shared';

import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  createSecondNetwork,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createLogger } from '../src/logger.js';
import { createNetworkProperty, getPropertyValues, setPropertyValue } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';

/** Записать значение `cross_network_ref` напрямую (данные сети-источника). */
function seedCrossRef(ndb: ReturnType<typeof openNetworkDb>, thoughtId: string, name: string, address: string): void {
  const prop = ndb
    .prepare('SELECT id FROM properties_v WHERE name = ? LIMIT 1')
    .get(name) as { id: string } | undefined;
  assert.ok(prop, `свойство ${name} должно быть в реестре`);
  ndb
    .prepare(
      `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, 'thought', ?, ?, ?, ?, ?, ?, 0, 0)`,
    )
    .run(
      randomUUID(),
      ndb.layerId,
      thoughtId,
      prop.id,
      address,
      '2026-01-01T00:00:00.000Z',
      'admin',
      'admin',
    );
}

type CopyWarning = {
  code: string;
  thought_id: string;
  source_thought_id: string | null;
  properties: string[];
  message: string;
};

type CopySubtreeResult = {
  thoughts_created: number;
  thought_id_map: Record<string, string>;
  warnings: CopyWarning[];
};

describe(
  'etn.thoughts.copy_subtree — cross_network_ref (ошибка 24d1293a)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит живое значение и возвращает warning для непереносимого', async () => {
      const src = await buildMcpContext();
      const dst = await createSecondNetwork(src, 'Copy target');
      const third = await createSecondNetwork(src, 'Target of the cross ref');
      const handle = await connectMcpClient(dst, dst.adminKey);
      try {
        // Реестр свойств в сети-получателе и сети-источнике.
        const dstNdb = openNetworkDb(dst.dataDir, dst.networkId);
        const srcNdb = openNetworkDb(src.dataDir, src.networkId);
        createNetworkProperty(dstNdb, { name: 'обычное', value_type: 'text' }, dst.adminId);
        createNetworkProperty(
          dstNdb,
          { name: 'кросс-ссылка', value_type: 'cross_network_ref' },
          dst.adminId,
        );
        createNetworkProperty(srcNdb, { name: 'обычное', value_type: 'text' }, src.adminId);
        createNetworkProperty(
          srcNdb,
          { name: 'кросс-ссылка', value_type: 'cross_network_ref' },
          src.adminId,
        );

        // Цель адреса — мысль в третьей сети.
        const thirdNdb = openNetworkDb(third.dataDir, third.networkId, createLogger('silent'));
        const thirdThought = createThought(thirdNdb, { title: 'Цель в сети C' }, src.adminId);
        const liveAddress = formatCrossNetworkAddress(third.networkId, thirdThought.id);

        // 1. Мысль-корень с живой кросс-ссылкой и обычным свойством.
        const rootLive = createThought(srcNdb, { title: 'Корень с живой ссылкой' }, src.adminId);
        setPropertyValue(srcNdb, 'thought', rootLive.id, 'обычное', 'текст', src.adminId);
        seedCrossRef(srcNdb, rootLive.id, 'кросс-ссылка', liveAddress);

        const ok = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [rootLive.id],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
        });
        assert.equal(ok.isError, undefined, toolText(ok));
        const okData = toolJson<CopySubtreeResult>(ok);
        assert.equal(okData.thoughts_created, 1);
        assert.ok(Array.isArray(okData.warnings), 'ответ copy_subtree обязан нести warnings');
        assert.deepEqual(okData.warnings, [], 'warnings пуст при успешном переносе');

        const liveCopyId = okData.thought_id_map[rootLive.id]!;
        const liveValues = getPropertyValues(
          dstNdb,
          'thought',
          liveCopyId,
          new Set([third.networkId]),
        );
        assert.equal(
          liveValues.find((v) => v.property_name === 'обычное')?.value,
          'текст',
        );
        const stored = liveValues.find((v) => v.property_name === 'кросс-ссылка')
          ?.value as CrossNetworkRefValue[] | undefined;
        assert.equal(stored?.length, 1, 'значение cross_network_ref перенесено');
        assert.equal(stored![0]!.network_id, third.networkId);
        assert.equal(stored![0]!.thought_id, thirdThought.id);
        assert.equal(stored![0]!.unresolved, false, 'живой резолв цели прошёл');
        assert.equal(stored![0]!.title_snapshot, 'Цель в сети C');

        // 2. Адрес указывает на сеть-получатель — запись отвергается, но копия
        //    не падает, предупреждение с перечнем свойств возвращается.
        const targetInDst = createThought(dstNdb, { title: 'Цель в сети-получателе' }, dst.adminId);
        const selfAddress = formatCrossNetworkAddress(dst.networkId, targetInDst.id);
        const rootSelf = createThought(srcNdb, { title: 'Корень с непереносимой ссылкой' }, src.adminId);
        setPropertyValue(srcNdb, 'thought', rootSelf.id, 'обычное', 'другое', src.adminId);
        seedCrossRef(srcNdb, rootSelf.id, 'кросс-ссылка', selfAddress);

        const warned = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [rootSelf.id],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
        });
        assert.equal(warned.isError, undefined, toolText(warned));
        const warnedData = toolJson<CopySubtreeResult>(warned);
        const warnedCopyId = warnedData.thought_id_map[rootSelf.id]!;
        assert.equal(warnedData.warnings.length, 1, 'одно предупреждение на мысль');
        const warning = warnedData.warnings[0]!;
        assert.equal(warning.code, 'PROPERTY_NOT_COPIED');
        assert.equal(warning.thought_id, warnedCopyId);
        assert.equal(warning.source_thought_id, rootSelf.id);
        assert.deepEqual(warning.properties, ['кросс-ссылка']);
        assert.doesNotMatch(
          warning.message,
          /INTERNAL|EtnError|CrossNetworkAccessContext|cross_network_ref/,
          'текст предупреждения — в терминах пользователя, без внутренних кодов',
        );

        const warnedValues = getPropertyValues(
          dstNdb,
          'thought',
          warnedCopyId,
          new Set([third.networkId]),
        );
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
      } finally {
        await handle.close();
        await closeMcpContext(third, { systemDb: src.sys, dataDir: src.dataDir });
        await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
        await closeMcpContext(src);
      }
    });
  },
);
