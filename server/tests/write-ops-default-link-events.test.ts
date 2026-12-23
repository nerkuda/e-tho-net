/**
 * Проба по задаче c905a108: ложный `link.created` по `default_link_ids` для
 * ребра, снятого тем же батчем `etn.thoughts.write`.
 *
 * Гипотеза приёмки `cd67777c` (хроно `ede56fd5`): `composeThoughtsWrite`
 * (`domain/write-ops.ts`) публикует `link.created` по `default_link_ids`
 * безусловно, поэтому в слое возможно «создано» для уже помеченного в корзину
 * ребра, а следом `link.updated`.
 *
 * Проба показала: гипотеза НЕ подтверждается. `removeLinkTargets` в слое
 * снимает физически своё свежее ребро (`ownRow.base_version === 0`), поэтому к
 * сборке событий `getLink` возвращает `null`, а снятие даёт `link.deleted` —
 * не корзину и не `link.updated`. Помеченного в корзину ребра в
 * `default_link_ids` в этом сценарии не бывает: link-дефолт материализуется
 * только при создании мысли, и его ребро всегда создаётся в текущем слое.
 * Тест фиксирует фактическое поведение (события шины + журнал активности) —
 * чтобы будущая смена семантики снятия не внесла ложное событие молча.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';
import { BASE_LAYER_ID, type McpThoughtWriteParams } from '@etn/shared';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { getLink } from '../src/domain/link-service.js';
import {
  createNetworkProperty,
  createTypeProperty,
  setTypePropertyDefaultOverride,
} from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { composeThoughtsWrite } from '../src/domain/write-ops.js';
import { runWriteCore, type WriteOutcome } from '../src/domain/write-wrapper.js';
import { assertEventVersionsAscending } from './event-order-helpers.js';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const USER = 'user-1';
const LAYER_A = '33333333-3333-4333-8333-333333333333';
const PROPERTY = 'зависит от c905a108';

/** Рабочий слой над основой (снятие в нём — корзина или физическое удаление). */
function insertLayer(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at, version)
       VALUES (?, ?, 'A', 0, 1, 'u', ?, ?, 1)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, now, now);
}

/**
 * Каркас: тип мысли, цель дефолта и свойство-связь с link-дефолтом на привязке
 * источника — новая мысль типа получает ребро «зависит от» на цель.
 */
function seedDefaultLink(ndb: NetworkDb): { typeId: string; targetId: string; propertyId: string } {
  const type = createThoughtType(ndb, { name: 'Задача c905a108' }, USER);
  const target = createThought(ndb, { title: 'Цель дефолта c905a108' }, USER);
  const property = createNetworkProperty(
    ndb,
    {
      name: PROPERTY,
      value_type: 'link',
      name_forward: PROPERTY,
      name_reverse: `${PROPERTY} обратно`,
    },
    USER,
  );
  createTypeProperty(ndb, 'thought_type', type.id, {
    key: PROPERTY,
    value_type: 'link',
    side: 'source',
  }, USER);
  setTypePropertyDefaultOverride(ndb, 'thought_type', type.id, property.id, [target.id], USER);
  return { typeId: type.id, targetId: target.id, propertyId: property.id };
}

/** Батч `etn.thoughts.write` через `runWriteCore` — события и журнал как у фасада. */
function writeBatch(
  ndb: NetworkDb,
  input: Omit<McpThoughtWriteParams, 'network_id'>,
): WriteOutcome<ReturnType<typeof composeThoughtsWrite>['result']> {
  const outcome = runWriteCore(
    ndb,
    { networkId: ndb.networkId, userId: USER, layerId: ndb.layerId },
    () =>
      composeThoughtsWrite(ndb, {
        input: { network_id: ndb.networkId, ...input },
        actorUserId: USER,
      }),
  );
  assertEventVersionsAscending(outcome.events, 'default_link_events: events[]');
  return outcome;
}

/** id рёбер из `link.*`-событий исхода. */
function linkEventIds(
  outcome: WriteOutcome<unknown>,
  type: 'link.created' | 'link.updated' | 'link.deleted',
): string[] {
  return (outcome.events ?? [])
    .filter((event) => event.type === type)
    .map(
      (event) =>
        (event.data as { link?: { id: string } }).link?.id ?? (event.data as { id: string }).id,
    );
}

describe(
  'write-ops: link-дефолт и снятие тем же батчем (c905a108)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('ребро дефолта, снятое тем же батчем: link.created нет, снятие — link.deleted', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { typeId, targetId } = seedDefaultLink(ndb);
        insertLayer(ndb);
        ndb.useLayer(LAYER_A);

        const outcome = writeBatch(ndb, {
          thoughts: [
            {
              ref: 'a',
              thought: { title: 'Новая задача c905a108', type_id: typeId },
              properties_remove: { [PROPERTY]: [targetId] },
            },
          ],
        });
        const item = outcome.result.items[0]!;
        assert.equal(
          item.default_link_ids?.length,
          1,
          'дефолт материализовал ребро и попал в default_link_ids',
        );
        const defaultLinkId = item.default_link_ids![0]!;
        // Фактическое действие снятия по эху записи: свежее ребро слоя снимается
        // физически — корзины (trashed) и `link.updated` здесь не бывает.
        assert.equal(
          item.properties?.[PROPERTY]?.removed?.[0]?.action,
          'deleted',
          'свежее ребро слоя снято физически',
        );
        assert.equal(getLink(ndb, defaultLinkId), null, 'ребра после батча нет');
        assert.deepEqual(
          linkEventIds(outcome, 'link.created'),
          [],
          `ложного link.created по default_link_ids нет: ${(outcome.events ?? []).map((e) => e.type).join(',')}`,
        );
        assert.deepEqual(linkEventIds(outcome, 'link.updated'), [], 'корзины в этом батче нет');
        assert.deepEqual(linkEventIds(outcome, 'link.deleted'), [defaultLinkId], 'снятие — link.deleted');

        // Журнал — та же правда, что события: только deleted по ребру.
        const linkActivity = (outcome.activity ?? []).filter((entry) => entry.kind === 'link');
        assert.deepEqual(linkActivity.map((entry) => entry.action), ['deleted']);
      } finally {
        ndb.close();
      }
    });

    it('properties_replace тем же батчем — то же поведение (link.deleted, без link.created)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { typeId } = seedDefaultLink(ndb);
        insertLayer(ndb);
        ndb.useLayer(LAYER_A);

        const outcome = writeBatch(ndb, {
          thoughts: [
            {
              ref: 'a',
              thought: { title: 'Новая задача c905a108 (replace)', type_id: typeId },
              properties_replace: { [PROPERTY]: [] },
            },
          ],
        });
        const item = outcome.result.items[0]!;
        assert.equal(item.default_link_ids?.length, 1, 'дефолт материализовал ребро');
        assert.equal(
          item.properties?.[PROPERTY]?.removed?.[0]?.action,
          'deleted',
          'replace снимает свежее ребро слоя физически',
        );
        assert.deepEqual(
          linkEventIds(outcome, 'link.created'),
          [],
          'ложного link.created нет и у replace',
        );
        assert.deepEqual(linkEventIds(outcome, 'link.updated'), [], 'корзины нет');
      } finally {
        ndb.close();
      }
    });

    it('живое ребро дефолта публикует link.created как прежде', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { typeId, targetId } = seedDefaultLink(ndb);
        insertLayer(ndb);
        ndb.useLayer(LAYER_A);

        const outcome = writeBatch(ndb, {
          thoughts: [{ ref: 'a', thought: { title: 'Новая задача c905a108', type_id: typeId } }],
        });

        const createdIds = linkEventIds(outcome, 'link.created');
        assert.equal(createdIds.length, 1, 'ребро дефолта — одно link.created');
        const link = getLink(ndb, createdIds[0]!);
        assert.equal(link?.marked_for_deletion, false, 'ребро живое');
        assert.equal(link?.target_id, targetId, 'ребро ведёт на цель дефолта');
        assert.deepEqual(linkEventIds(outcome, 'link.updated'), [], 'снятия нет');
        const linkActivity = (outcome.activity ?? []).filter((entry) => entry.kind === 'link');
        assert.deepEqual(linkActivity.map((entry) => entry.action), ['created']);
      } finally {
        ndb.close();
      }
    });
  },
);
