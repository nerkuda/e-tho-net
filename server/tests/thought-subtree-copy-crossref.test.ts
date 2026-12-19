/**
 * Регресс ошибки 24d1293a для MCP-пути `etn.thoughts.copy_subtree`:
 * значения свойства вида `cross_network_ref` при копировании подграфа не
 * должны теряться молча.
 *
 * Покрывает обе точки записи свойств при копировании подграфа:
 *   * создаваемые мысли (`copyThoughtsBatch` через `copySubtree`);
 *   * переиспользуемые мысли (`fillReusedThoughts`, `duplicate_policy=reuse`).
 *
 * Без кросс-сетевого контекста значение не переносится, но результат несёт
 * предупреждение с перечнем пропущенных свойств, а прочие свойства копируются;
 * с контекстом значение переносится как есть (живой резолв цели и снапшот
 * имени — требование 717ca2cb).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { formatCrossNetworkAddress, type CrossNetworkRefValue } from '@etn/shared';

import {
  closeNetworkDb,
  createInMemoryNetworkDb,
  openNetworkDb,
  type NetworkDb,
} from '../src/db/network-db.js';
import { createLogger } from '../src/logger.js';
import { getPropertyValues, setPropertyValue } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import {
  copySubtree,
  type CopySubtreeParams,
} from '../src/domain/thought-subtree-copy-service.js';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const ACTOR = '11111111-2222-3333-4444-555555555555';
const CROSS_KEY = 'кросс-ссылка';
const MULTI_CROSS_KEY = 'кросс-ссылки';
const PLAIN_KEY = 'обычное';

/** Зарегистрировать свойство в реестре сети (слой соединения). */
function seedProperty(
  ndb: NetworkDb,
  name: string,
  valueType: 'text' | 'cross_network_ref',
  multiple = false,
): void {
  ndb
    .prepare(
      `INSERT INTO properties (id, layer_id, deleted, base_version, name, name_key, value_type, config, description, created_at, updated_at)
       VALUES (?, ?, 0, 0, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .run(
      randomUUID(),
      ndb.layerId,
      name,
      name.toLowerCase(),
      valueType,
      multiple ? JSON.stringify({ multiple: true }) : null,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
}

/** Записать значение `cross_network_ref` напрямую (модель данных источника). */
function seedCrossRef(
  ndb: NetworkDb,
  thoughtId: string,
  propertyName: string,
  address: string | string[],
): void {
  const prop = ndb
    .prepare('SELECT id FROM properties_v WHERE name = ? LIMIT 1')
    .get(propertyName) as { id: string } | undefined;
  assert.ok(prop, `свойство ${propertyName} должно быть в реестре`);
  const stored = Array.isArray(address) ? JSON.stringify(address) : address;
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
      stored,
      '2026-01-01T00:00:00.000Z',
      ACTOR,
      ACTOR,
    );
}

interface World {
  src: NetworkDb;
  dst: NetworkDb;
  rootId: string;
  address: string;
  address2: string;
  foreignNetId: string;
  foreignThoughtId: string;
  foreignThoughtId2: string;
  dataDir: string;
  cleanup(): void;
}

function makeWorld(): World {
  const src = createInMemoryNetworkDb(undefined, 'src-net');
  const dst = createInMemoryNetworkDb(undefined, 'dst-net');
  for (const ndb of [src, dst]) {
    seedProperty(ndb, PLAIN_KEY, 'text');
    seedProperty(ndb, CROSS_KEY, 'cross_network_ref');
    seedProperty(ndb, MULTI_CROSS_KEY, 'cross_network_ref', true);
  }
  const rootId = createThought(src, { title: 'Корень' }, ACTOR).id;
  setPropertyValue(src, 'thought', rootId, PLAIN_KEY, 'текст', ACTOR);

  // Чужая сеть-цель адреса — на диске, чтобы сработал живой резолв.
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'etn-subtree-xref-'));
  const foreignNetId = randomUUID();
  const foreignNdb = openNetworkDb(dataDir, foreignNetId, createLogger('silent'));
  const foreignThoughtId = createThought(foreignNdb, { title: 'Цель в чужой сети' }, ACTOR).id;
  const foreignThoughtId2 = createThought(foreignNdb, { title: 'Вторая цель в чужой сети' }, ACTOR).id;
  const address = formatCrossNetworkAddress(foreignNetId, foreignThoughtId);
  const address2 = formatCrossNetworkAddress(foreignNetId, foreignThoughtId2);
  seedCrossRef(src, rootId, CROSS_KEY, address);

  return {
    src,
    dst,
    rootId,
    address,
    address2,
    foreignNetId,
    foreignThoughtId,
    foreignThoughtId2,
    dataDir,
    cleanup() {
      closeNetworkDb(foreignNetId);
      src.close();
      dst.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function makeParams(w: World, policy: CopySubtreeParams['duplicate_policy']): CopySubtreeParams {
  return {
    source_ndb: w.src,
    target_ndb: w.dst,
    root_thought_ids: [w.rootId],
    max_depth: 1,
    include: ['thought', 'properties'],
    duplicate_policy: policy,
    target_parent_thought_id: '',
    actor_user_id: ACTOR,
  };
}

function crossCtx(w: World) {
  return {
    dataDir: w.dataDir,
    userId: ACTOR,
    clientId: '',
    logger: createLogger('silent'),
    accessibleNetworkIds: new Set([w.foreignNetId]),
    currentNetworkId: w.dst.networkId,
  };
}

type CrossWarning = {
  code: string;
  thought_id: string;
  source_thought_id?: string | null;
  properties: string[];
};

function warningsOf(summary: unknown): CrossWarning[] {
  const raw = (summary as { warnings?: unknown }).warnings;
  assert.ok(Array.isArray(raw), 'сводка копирования подграфа обязана нести warnings');
  return raw as CrossWarning[];
}

describe(
  'copySubtree — cross_network_ref (ошибка 24d1293a)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('без контекста: значение не переносится, но есть предупреждение; прочие свойства копируются', () => {
      const w = makeWorld();
      try {
        const summary = copySubtree(makeParams(w, 'create_always'));
        assert.equal(summary.thoughts_created, 1);
        const newId = summary.thought_id_map[w.rootId]!;

        const values = getPropertyValues(w.dst, 'thought', newId);
        assert.equal(
          values.find((v) => v.property_name === PLAIN_KEY)?.value,
          'текст',
          'обычное свойство обязано перенестись',
        );
        assert.equal(
          values.some((v) => v.property_name === CROSS_KEY),
          false,
          'без контекста значение cross_network_ref не записывается',
        );

        const warnings = warningsOf(summary);
        assert.equal(warnings.length, 1, 'одно предупреждение на мысль');
        assert.equal(warnings[0]!.code, 'PROPERTY_NOT_COPIED');
        assert.equal(warnings[0]!.thought_id, newId);
        assert.equal(warnings[0]!.source_thought_id ?? null, w.rootId);
        assert.deepEqual(warnings[0]!.properties, [CROSS_KEY]);
      } finally {
        w.cleanup();
      }
    });

    it('с контекстом: значение переносится как есть, warnings пуст', () => {
      const w = makeWorld();
      try {
        const params: CopySubtreeParams = {
          ...makeParams(w, 'create_always'),
          crossNetworkAccess: crossCtx(w),
        };
        const summary = copySubtree(params);
        const newId = summary.thought_id_map[w.rootId]!;

        const values = getPropertyValues(w.dst, 'thought', newId);
        const cross = values.find((v) => v.property_name === CROSS_KEY);
        assert.ok(cross, 'значение cross_network_ref обязано перенестись');
        const stored = cross!.value as CrossNetworkRefValue[];
        assert.equal(stored.length, 1);
        assert.equal(stored[0]!.network_id, w.foreignNetId);
        assert.equal(stored[0]!.thought_id, w.foreignThoughtId);
        assert.equal(stored[0]!.unresolved, false, 'живой резолв цели прошёл');
        assert.equal(stored[0]!.title_snapshot, 'Цель в чужой сети');
        assert.deepEqual(warningsOf(summary), [], 'warnings пуст');
      } finally {
        w.cleanup();
      }
    });

    it('с контекстом: многозначное значение (config.multiple) переносит все ссылки', () => {
      const w = makeWorld();
      try {
        seedCrossRef(w.src, w.rootId, MULTI_CROSS_KEY, [w.address, w.address2]);
        const summary = copySubtree({
          ...makeParams(w, 'create_always'),
          crossNetworkAccess: crossCtx(w),
        });
        assert.deepEqual(warningsOf(summary), [], 'warnings пуст');
        const newId = summary.thought_id_map[w.rootId]!;

        const values = getPropertyValues(w.dst, 'thought', newId);
        const cross = values.find((v) => v.property_name === MULTI_CROSS_KEY);
        assert.ok(cross, 'многозначное значение cross_network_ref обязано перенестись');
        const stored = cross!.value as CrossNetworkRefValue[];
        assert.equal(stored.length, 2, 'перенесены обе ссылки');
        for (const [thoughtId, title] of [
          [w.foreignThoughtId, 'Цель в чужой сети'],
          [w.foreignThoughtId2, 'Вторая цель в чужой сети'],
        ] as const) {
          const ref = stored.find((v) => v.thought_id === thoughtId);
          assert.ok(ref, `ссылка на ${thoughtId} перенесена`);
          assert.equal(ref.network_id, w.foreignNetId);
          assert.equal(ref.unresolved, false, 'живой резолв цели прошёл');
          assert.equal(ref.title_snapshot, title);
        }
      } finally {
        w.cleanup();
      }
    });

    it('reuse: без контекста — предупреждение, с контекстом значение докопировано', () => {
      const w = makeWorld();
      try {
        const existing = createThought(w.dst, { title: 'Корень' }, ACTOR).id;

        const withoutCtx = copySubtree(makeParams(w, 'reuse'));
        assert.equal(withoutCtx.thoughts_reused, 1);
        assert.equal(withoutCtx.thoughts_created, 0);
        const warnings = warningsOf(withoutCtx);
        assert.equal(warnings.length, 1);
        assert.equal(warnings[0]!.code, 'PROPERTY_NOT_COPIED');
        assert.equal(warnings[0]!.thought_id, existing);
        assert.equal(warnings[0]!.source_thought_id ?? null, w.rootId);
        assert.deepEqual(warnings[0]!.properties, [CROSS_KEY]);
        const afterFirst = getPropertyValues(w.dst, 'thought', existing);
        assert.equal(
          afterFirst.find((v) => v.property_name === PLAIN_KEY)?.value,
          'текст',
          'прочие свойства докопированы',
        );
        assert.equal(
          afterFirst.some((v) => v.property_name === CROSS_KEY),
          false,
          'без контекста cross_network_ref не докопирован',
        );

        // Повтор с контекстом докопирует отсутствующее значение.
        const withCtx = copySubtree({
          ...makeParams(w, 'reuse'),
          crossNetworkAccess: crossCtx(w),
        });
        assert.deepEqual(warningsOf(withCtx), []);
        const afterSecond = getPropertyValues(w.dst, 'thought', existing);
        const cross = afterSecond.find((v) => v.property_name === CROSS_KEY);
        assert.ok(cross, 'с контекстом значение cross_network_ref докопировано');
        const stored = cross!.value as CrossNetworkRefValue[];
        assert.equal(stored[0]!.unresolved, false);
        assert.equal(stored[0]!.title_snapshot, 'Цель в чужой сети');
      } finally {
        w.cleanup();
      }
    });

    it('reuse: многозначное значение докопируется с контекстом', () => {
      const w = makeWorld();
      try {
        const existing = createThought(w.dst, { title: 'Корень' }, ACTOR).id;
        seedCrossRef(w.src, w.rootId, MULTI_CROSS_KEY, [w.address, w.address2]);
        const summary = copySubtree({
          ...makeParams(w, 'reuse'),
          crossNetworkAccess: crossCtx(w),
        });
        assert.equal(summary.thoughts_reused, 1);
        assert.deepEqual(warningsOf(summary), []);

        const values = getPropertyValues(w.dst, 'thought', existing);
        const cross = values.find((v) => v.property_name === MULTI_CROSS_KEY);
        assert.ok(cross, 'многозначное значение докопировано');
        const stored = cross!.value as CrossNetworkRefValue[];
        assert.deepEqual(
          stored.map((v) => v.thought_id).sort(),
          [w.foreignThoughtId, w.foreignThoughtId2].sort(),
        );
      } finally {
        w.cleanup();
      }
    });

    it('одиночное cross_network_ref: JSON-строка массива из одного адреса сворачивается в строку', () => {
      const w = makeWorld();
      try {
        const srcId = createThought(w.src, { title: 'JSON один адрес' }, ACTOR).id;
        seedCrossRef(w.src, srcId, CROSS_KEY, [w.address]);
        const summary = copySubtree({
          ...makeParams(w, 'create_always'),
          root_thought_ids: [srcId],
          crossNetworkAccess: crossCtx(w),
        });
        assert.deepEqual(warningsOf(summary), []);
        const newId = summary.thought_id_map[srcId]!;
        const values = getPropertyValues(w.dst, 'thought', newId);
        const cross = values.find((v) => v.property_name === CROSS_KEY);
        assert.ok(cross, 'JSON из одного адреса перенесён');
        const stored = cross!.value as CrossNetworkRefValue[];
        assert.equal(stored.length, 1);
        assert.equal(stored[0]!.thought_id, w.foreignThoughtId);
      } finally {
        w.cleanup();
      }
    });

    it('JSON-массив с невалидным адресом остаётся как есть: предупреждение, прочие свойства перенесены', () => {
      const w = makeWorld();
      try {
        const srcId = createThought(w.src, { title: 'JSON с невалидным адресом' }, ACTOR).id;
        setPropertyValue(w.src, 'thought', srcId, PLAIN_KEY, 'обычное', ACTOR);
        seedCrossRef(w.src, srcId, MULTI_CROSS_KEY, [w.address, 'n:not-a-uuid#nope']);
        const summary = copySubtree({
          ...makeParams(w, 'create_always'),
          root_thought_ids: [srcId],
          crossNetworkAccess: crossCtx(w),
        });
        const warnings = warningsOf(summary);
        assert.equal(warnings.length, 1, 'одно предупреждение о непереносимом свойстве');
        assert.equal(warnings[0]!.code, 'PROPERTY_NOT_COPIED');
        assert.deepEqual(warnings[0]!.properties, [MULTI_CROSS_KEY]);
        const newId = summary.thought_id_map[srcId]!;
        const values = getPropertyValues(w.dst, 'thought', newId);
        assert.equal(
          values.find((v) => v.property_name === PLAIN_KEY)?.value,
          'обычное',
          'прочие свойства перенесены',
        );
        assert.equal(
          values.some((v) => v.property_name === MULTI_CROSS_KEY),
          false,
          'невалидный JSON-массив не записан',
        );
      } finally {
        w.cleanup();
      }
    });

    it('C6: text-свойство с буквальным JSON-массивом из одного адреса копируется как есть', () => {
      const w = makeWorld();
      try {
        const srcId = createThought(w.src, { title: 'Текст с JSON одного адреса' }, ACTOR).id;
        const oneAddress = JSON.stringify([w.address]);
        setPropertyValue(w.src, 'thought', srcId, PLAIN_KEY, oneAddress, ACTOR);
        const summary = copySubtree({
          ...makeParams(w, 'create_always'),
          root_thought_ids: [srcId],
          crossNetworkAccess: crossCtx(w),
        });
        assert.deepEqual(warningsOf(summary), [], 'текстовое значение не теряется и не предупреждает');
        const newId = summary.thought_id_map[srcId]!;
        const values = getPropertyValues(w.dst, 'thought', newId);
        assert.equal(
          values.find((v) => v.property_name === PLAIN_KEY)?.value,
          oneAddress,
          'JSON-массив из одного адреса в text-свойстве не разворачивается',
        );
      } finally {
        w.cleanup();
      }
    });

    it('C7: text-свойство с буквальным JSON-массивом из двух адресов копируется как есть', () => {
      const w = makeWorld();
      try {
        seedProperty(w.src, 'jsontext', 'text');
        seedProperty(w.dst, 'jsontext', 'text');
        const srcId = createThought(w.src, { title: 'Текст с JSON двух адресов' }, ACTOR).id;
        const twoAddresses = JSON.stringify([w.address, w.address2]);
        setPropertyValue(w.src, 'thought', srcId, 'jsontext', twoAddresses, ACTOR);
        const summary = copySubtree({
          ...makeParams(w, 'create_always'),
          root_thought_ids: [srcId],
          crossNetworkAccess: crossCtx(w),
        });
        assert.deepEqual(warningsOf(summary), [], 'текстовое значение не теряется и не предупреждает');
        const newId = summary.thought_id_map[srcId]!;
        const values = getPropertyValues(w.dst, 'thought', newId);
        assert.equal(
          values.find((v) => v.property_name === 'jsontext')?.value,
          twoAddresses,
          'JSON-массив из двух адресов в text-свойстве не отвергается и не теряется',
        );
      } finally {
        w.cleanup();
      }
    });
  },
);
