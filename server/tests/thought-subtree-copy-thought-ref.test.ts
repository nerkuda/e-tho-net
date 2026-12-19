/**
 * Ошибка e1b5daa0 (остаток класса 24d1293a): legacy `thought_ref` (multi и
 * single) через `copySubtree` не должен теряться молча.
 *
 * До фикса `collectSnapshot` не выбирал `value_thought_ref`, а
 * `decodePropertyValue` отдавал null → в цели значение обнулялось без
 * предупреждений.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { getPropertyValues } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { copySubtree } from '../src/domain/thought-subtree-copy-service.js';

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

function seedLegacyThoughtRef(ndb: NetworkDb, name: string, multiple: boolean): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO properties (id, layer_id, deleted, base_version, name, name_key, value_type, config, description, created_at, updated_at)
       VALUES (?, ?, 0, 0, ?, ?, 'thought_ref', ?, NULL, ?, ?)`,
    )
    .run(
      id,
      ndb.layerId,
      name,
      name.toLowerCase(),
      multiple ? JSON.stringify({ multiple: true }) : null,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
  return id;
}

function insertThoughtRefRow(ndb: NetworkDb, thoughtId: string, propId: string, raw: string): void {
  ndb
    .prepare(
      `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_thought_ref, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, 'thought', ?, ?, ?, '2026-01-01T00:00:00.000Z', ?, ?, 0, 0)`,
    )
    .run(randomUUID(), ndb.layerId, thoughtId, propId, raw, ACTOR, ACTOR);
}

describe(
  'copySubtree — legacy thought_ref (e1b5daa0)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит многозначный и одиночный thought_ref в той же сети без потери', () => {
      const ndb = createInMemoryNetworkDb(undefined, 'e1b5daa0-thought-ref');
      try {
        const multiProp = seedLegacyThoughtRef(ndb, 'refs', true);
        const singleProp = seedLegacyThoughtRef(ndb, 'ref1', false);
        const target1 = createThought(ndb, { title: 'Цель 1' }, ACTOR).id;
        const target2 = createThought(ndb, { title: 'Цель 2' }, ACTOR).id;
        const t = createThought(ndb, { title: 'Thought-ref' }, ACTOR).id;
        insertThoughtRefRow(ndb, t, multiProp, JSON.stringify([target1, target2]));
        insertThoughtRefRow(ndb, t, singleProp, target1);

        const summary = copySubtree({
          source_ndb: ndb,
          target_ndb: ndb,
          root_thought_ids: [t],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.deepEqual(summary.warnings, []);
        const newId = summary.thought_id_map[t]!;
        const values = getPropertyValues(ndb, 'thought', newId);
        assert.deepEqual(values.find((v) => v.property_name === 'refs')?.value, [target1, target2]);
        assert.equal(values.find((v) => v.property_name === 'ref1')?.value, target1);
      } finally {
        ndb.close();
      }
    });
  },
);
