/**
 * Множественный `text` через `copySubtree` (0.17.3, ошибка 328189e2):
 * набор хранится JSON-массивом строк (как `url`), `decodePropertyValue` обязан
 * отдать массив, а легаси-скаляр — одним значением, не теряя данные.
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
const MULTI_KEY = 'теги';
const SINGLE_KEY = 'заметка';

describe(
  'copySubtree — множественный text (328189e2)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит набор массивом и легаси-скаляр одним значением', () => {
      const src = createInMemoryNetworkDb(undefined, '328189e2-text-src');
      const dst = createInMemoryNetworkDb(undefined, '328189e2-text-dst');
      try {
        for (const ndb of [src, dst]) {
          createNetworkProperty(
            ndb,
            { name: MULTI_KEY, value_type: 'text', config: { multiple: true } },
            ACTOR,
          );
          createNetworkProperty(ndb, { name: SINGLE_KEY, value_type: 'text' }, ACTOR);
        }
        const tags = ['один', 'два'];
        const t = createThought(src, { title: 'Теги' }, ACTOR);
        setPropertyValue(src, 'thought', t.id, MULTI_KEY, tags, ACTOR);
        setPropertyValue(src, 'thought', t.id, SINGLE_KEY, '["буквально"]', ACTOR);
        // Легаси-скаляр множественного text — старая comma-joined строка.
        const legacy = createThought(src, { title: 'Легаси' }, ACTOR);
        src
          .prepare(
            `INSERT INTO property_values (id, owner_type, owner_id, property_id, value_text, updated_at)
             VALUES (?, 'thought', ?, (SELECT id FROM properties_v WHERE name = ?), ?, '2024')`,
          )
          .run('00000000-0000-4000-8000-00000000aaaa', legacy.id, MULTI_KEY, 'a, b');

        const summary = copySubtree({
          source_ndb: src,
          target_ndb: dst,
          root_thought_ids: [t.id, legacy.id],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.deepEqual(summary.warnings, []);
        const newId = summary.thought_id_map[t.id]!;
        const values = getPropertyValues(dst, 'thought', newId);
        assert.deepEqual(values.find((v) => v.property_name === MULTI_KEY)?.value, tags);
        assert.equal(
          values.find((v) => v.property_name === SINGLE_KEY)?.value,
          '["буквально"]',
          'скалярный text читается verbatim и не парсится как массив',
        );
        const newLegacyId = summary.thought_id_map[legacy.id]!;
        assert.deepEqual(
          getPropertyValues(dst, 'thought', newLegacyId).find((v) => v.property_name === MULTI_KEY)
            ?.value,
          ['a, b'],
          'легаси-скаляр множественного text — одно значение',
        );
      } finally {
        src.close();
        dst.close();
      }
    });
  },
);
