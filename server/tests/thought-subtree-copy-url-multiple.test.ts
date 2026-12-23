/**
 * Ошибка e1b5daa0 (остаток класса 24d1293a): многозначный `url` через
 * `copySubtree` не должен портиться молча.
 *
 * До фикса `decodePropertyValue` отдавал сырой `value_text` JSON-массива,
 * а `validateAndCoerce` заворачивал строку как один URL:
 * `urls = ["[\\"https://a.example/1\\",\\"https://b.example/2\\"]"]`.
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
const MULTI_KEY = 'urls';
const SINGLE_KEY = 'url1';

describe(
  'copySubtree — многозначный url (e1b5daa0)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('переносит массив URL в том же виде и не портит одиночный URL', () => {
      const src = createInMemoryNetworkDb(undefined, 'e1b5daa0-url-src');
      const dst = createInMemoryNetworkDb(undefined, 'e1b5daa0-url-dst');
      try {
        for (const ndb of [src, dst]) {
          createNetworkProperty(
            ndb,
            { name: MULTI_KEY, value_type: 'url', config: { multiple: true } },
            ACTOR,
          );
          createNetworkProperty(ndb, { name: SINGLE_KEY, value_type: 'url' }, ACTOR);
        }
        const urls = ['https://a.example/1', 'https://b.example/2'];
        const t = createThought(src, { title: 'URL-ы' }, ACTOR);
        setPropertyValue(src, 'thought', t.id, MULTI_KEY, urls, ACTOR);
        setPropertyValue(src, 'thought', t.id, SINGLE_KEY, 'https://single.example/', ACTOR);

        const summary = copySubtree({
          source_ndb: src,
          target_ndb: dst,
          root_thought_ids: [t.id],
          max_depth: 1,
          include: ['thought', 'properties'],
          duplicate_policy: 'create_always',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.deepEqual(summary.warnings, []);
        const newId = summary.thought_id_map[t.id]!;
        const values = getPropertyValues(dst, 'thought', newId);
        assert.deepEqual(values.find((v) => v.property_name === MULTI_KEY)?.value, urls);
        assert.equal(values.find((v) => v.property_name === SINGLE_KEY)?.value, 'https://single.example/');
      } finally {
        src.close();
        dst.close();
      }
    });
  },
);
