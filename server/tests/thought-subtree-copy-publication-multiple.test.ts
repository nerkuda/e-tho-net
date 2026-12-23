/**
 * Ошибка e1b5daa0 (остаток класса 24d1293a): многозначный `publication` через
 * `copySubtree` в той же сети должен переноситься корректно.
 *
 * До фикса `decodePropertyValue` отдавал сырой `value_text` JSON-массива,
 * `validateAndCoerce` заворачивал строку в `["[","..."]` и цель отвергалась
 * (`PROPERTY_NOT_COPIED`): в той же сети значение терялось.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import {
  createNetworkProperty,
  getPropertyValues,
  setPropertyValue,
} from '../src/domain/property-service.js';
import { createPublication } from '../src/domain/publication-service.js';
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
const MULTI_KEY = 'pubs';
const SINGLE_KEY = 'pub1';

describe(
  'copySubtree — многозначный publication в той же сети (e1b5daa0)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит массив публикаций и одиночную публикацию', () => {
      const ndb = createInMemoryNetworkDb(undefined, 'e1b5daa0-pub');
      try {
        createNetworkProperty(
          ndb,
          { name: MULTI_KEY, value_type: 'publication', config: { multiple: true } },
          ACTOR,
        );
        createNetworkProperty(ndb, { name: SINGLE_KEY, value_type: 'publication' }, ACTOR);
        const p1 = createPublication(ndb, { title: 'Публикация 1' }, ACTOR);
        const p2 = createPublication(ndb, { title: 'Публикация 2' }, ACTOR);
        const t = createThought(ndb, { title: 'Публикации' }, ACTOR);
        setPropertyValue(ndb, 'thought', t.id, MULTI_KEY, [p1.id, p2.id], ACTOR);
        setPropertyValue(ndb, 'thought', t.id, SINGLE_KEY, p1.id, ACTOR);

        const summary = copySubtree({
          source_ndb: ndb,
          target_ndb: ndb,
          root_thought_ids: [t.id],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.deepEqual(summary.warnings, []);
        const newId = summary.thought_id_map[t.id]!;
        const values = getPropertyValues(ndb, 'thought', newId);
        assert.deepEqual(values.find((v) => v.property_name === MULTI_KEY)?.value, [p1.id, p2.id]);
        assert.equal(values.find((v) => v.property_name === SINGLE_KEY)?.value, p1.id);
      } finally {
        ndb.close();
      }
    });
  },
);
