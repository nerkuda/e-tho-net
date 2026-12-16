/**
 * Tests for the S14 semantics of link changes inside a working layer
 * (docs/13-layers.md §6.1, §5.2, §6 — карточка S14 пп. 1–7):
 *
 * - re-pointing a link (source/target change) in a layer is NOT an UPDATE:
 *   the old row gets a tombstone carrying the base-layer version as
 *   `base_version` (п.7), a new link appears under a new `id` (version 1,
 *   no ancestor), and the dependants of the old identity follow it into the
 *   grave (same cascade as a layer deletion, §5.2). In the base layer the
 *   same PATCH stays an in-place UPDATE with a stable id;
 * - a type/style change (and any other non-endpoint field) is an UPDATE of
 *   the shadow row: same id, `version` bumps, `base_version` stays frozen
 *   at the ancestor version captured on materialisation;
 * - a PATCH that repeats the current endpoint values does not re-point the
 *   link (identity must not flip for a no-op);
 * - the endpoints' thought rows are NOT copied into the layer (п.5 — a
 *   re-point materialises only the link rows);
 * - `position` (T1) is a field of the link row and moves with it through a
 *   re-point (п.6);
 * - the unique triple (source, target, type) is enforced among LIVE rows of
 *   a layer only (migration 029): a tombstone frees its triple, so creating
 *   or re-pointing a link onto a triple occupied by a tombstone of the same
 *   layer works (п.9 in the layer-write scope), while a live duplicate is
 *   still rejected with 409 DUPLICATE;
 * - two sibling layers can hold the same triple under different ids (п.2
 *   precondition — the merge, S8, collapses them by triple);
 * - a link to a thought marked for deletion (in the trash, S13) is still
 *   created (п.3 precondition of the merge semantics);
 * - вложение к ребру ОСНОВЫ, созданное из дочернего слоя, материализует ребро
 *   (как создание комментария): смена концов в родителе отвергается 409
 *   (ошибка f9e2a5ec); вложение к публикации материализует тень публикации.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { closeAll, createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { addOwners, createAttachment } from '../src/domain/attachment-service.js';
import { createComment } from '../src/domain/comment-service.js';
import { listLinkChildHoldingLayers } from '../src/domain/holding-layers.js';
import { checkLayerIntegrity } from '../src/domain/layer-integrity.js';
import { createLink, deleteLink, getLink, updateLink } from '../src/domain/link-service.js';
import { mergeLayer } from '../src/domain/merge-service.js';
import { createNetworkProperty } from '../src/domain/property-service.js';
import { createPublication } from '../src/domain/publication-service.js';
import { createThought, updateThought } from '../src/domain/thought-service.js';
import { EtnError } from '@etn/shared';

import { seedLegacyLinkChronology } from './legacy-link-chronology.js';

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

const LAYER_A = '11111111-1111-4111-8111-111111111111';
const LAYER_B = '33333333-3333-4333-8333-333333333333';
const USER = 'u';

/** Seed `layers` with A and B, both children of the base. */
function insertSiblingLayers(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  const ins = ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, ?, 0, 1, ?, ?, ?)`,
    );
  ins.run(LAYER_A, BASE_LAYER_ID, 'Слой A', USER, now, now);
  ins.run(LAYER_B, BASE_LAYER_ID, 'Слой B', USER, now, now);
}

/** Physical row of a link (id, layer): deleted/base_version/version/position. */
function linkRow(ndb: NetworkDb, id: string, layerId: string) {
  return ndb
    .prepare(
      'SELECT deleted, base_version, version, position FROM links WHERE id = ? AND layer_id = ?',
    )
    .get(id, layerId) as
    | { deleted: number; base_version: number; version: number; position: number }
    | undefined;
}

/** Insert a link type directly into the base layer and return its id. */
function insertLinkType(ndb: NetworkDb, id: string, name: string): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO link_types (id, layer_id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                               is_root, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(id, BASE_LAYER_ID, name, name, name, name, now, now, USER);
}

/** Вставить слой напрямую; `isService` — резерв слияния (§8.2). */
function insertLayer(
  ndb: NetworkDb,
  id: string,
  parentId: string,
  title: string,
  depth: number,
  opts: { isService?: boolean } = {},
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_service, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    )
    .run(id, parentId, title, opts.isService === true ? 1 : 0, depth, USER, now, now);
}

/** Сырая живая строка ребра в произвольном слое (для теней без правки домена). */
function insertRawLinkRow(
  ndb: NetworkDb,
  args: { id: string; layerId: string; sourceId: string; targetId: string },
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, position, active, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 0, 1, 1, ?, ?, ?, ?)`,
    )
    .run(args.id, args.layerId, args.sourceId, args.targetId, now, now, USER, USER);
}

/** Сырая строка ребра `id` в слое, включая надгробия (undefined — строки нет). */
function rawLinkRowInLayer(ndb: NetworkDb, id: string, layerId: string) {
  return ndb
    .prepare(
      `SELECT deleted, source_id, target_id, version FROM links WHERE id = ? AND layer_id = ?`,
    )
    .get(id, layerId) as
    | { deleted: number; source_id: string; target_id: string; version: number }
    | undefined;
}

describe(
  'layers S14 — link change semantics inside a layer',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('§6.1 п.1: re-pointing in a layer = tombstone of the old row + new link under a new id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        // Bump the base version once so the tombstone's base_version ≠ 1.
        updateLink(ndb, link.id, { color: '#123456' }, undefined, USER);

        ndb.useLayer(LAYER_A);
        const repointed = updateLink(
          ndb,
          link.id,
          { source_id: a.id, target_id: c.id },
          undefined,
          USER,
        );

        // The returned link is a NEW identity.
        assert.notEqual(repointed.id, link.id);
        assert.equal(repointed.source_id, a.id);
        assert.equal(repointed.target_id, c.id);

        // The old row is a tombstone carrying the base version (п.7).
        const oldRow = linkRow(ndb, link.id, LAYER_A);
        assert.notEqual(oldRow, undefined);
        assert.equal(oldRow!.deleted, 1);
        assert.equal(oldRow!.base_version, 2, 'tombstone must carry the base-layer version');
        // The new row is a fresh insert: no ancestor, version 1.
        const newRow = linkRow(ndb, repointed.id, LAYER_A);
        assert.notEqual(newRow, undefined);
        assert.equal(newRow!.deleted, 0);
        assert.equal(newRow!.base_version, 0);
        assert.equal(newRow!.version, 1);

        // Visibility: old id gone, new id visible; the base sees the old row.
        assert.equal(getLink(ndb, link.id), null);
        assert.notEqual(getLink(ndb, repointed.id), null);
        ndb.useLayer(BASE_LAYER_ID);
        const baseLink = getLink(ndb, link.id);
        assert.notEqual(baseLink, null);
        assert.equal(baseLink!.target_id, b.id, 'the base row is untouched by the layer edit');
        assert.equal(getLink(ndb, repointed.id), null);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 п.1: re-pointing in the BASE layer stays an in-place UPDATE with a stable id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        const updated = updateLink(
          ndb,
          link.id,
          { source_id: a.id, target_id: c.id },
          undefined,
          USER,
        );
        assert.equal(updated.id, link.id);
        assert.equal(updated.target_id, c.id);
        // No extra rows: the physical table has exactly one row for this link.
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM links WHERE id = ?').get(link.id) as { n: number })
            .n,
          1,
        );
      } finally {
        ndb.close();
      }
    });

    it('§6.1: a type change is an UPDATE of the shadow row (same id, base_version frozen)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        insertLinkType(ndb, 'lt1', 'см. также');
        insertLinkType(ndb, 'lt2', 'похоже на');
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt1' }, USER);
        updateLink(ndb, link.id, { width: 3 }, undefined, USER); // base version -> 2

        ndb.useLayer(LAYER_A);
        const retyped = updateLink(ndb, link.id, { type_id: 'lt2' }, undefined, USER);
        assert.equal(retyped.id, link.id, 'a type change must not change the identity');

        const row = linkRow(ndb, link.id, LAYER_A);
        assert.notEqual(row, undefined);
        assert.equal(row!.deleted, 0);
        assert.equal(row!.base_version, 2, 'base_version is captured once, at materialisation');
        assert.equal(row!.version, 3, 'version continues the ancestor numbering');

        // A style change keeps updating the same shadow row.
        updateLink(ndb, link.id, { color: '#abcdef' }, undefined, USER);
        const row2 = linkRow(ndb, link.id, LAYER_A);
        assert.equal(row2!.version, 4);
        assert.equal(row2!.base_version, 2);
        assert.equal(getLink(ndb, link.id)!.type_id, 'lt2');
      } finally {
        ndb.close();
      }
    });

    it('§6.1: a PATCH repeating the current endpoints is a no-op UPDATE, identity intact', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        ndb.useLayer(LAYER_A);
        const updated = updateLink(
          ndb,
          link.id,
          { source_id: a.id, target_id: b.id, color: '#00ff00' },
          undefined,
          USER,
        );
        assert.equal(updated.id, link.id, 'same endpoints — same identity');
        assert.equal(updated.color, '#00ff00');
        // No tombstone, no second row.
        const row = linkRow(ndb, link.id, LAYER_A);
        assert.equal(row!.deleted, 0);
      } finally {
        ndb.close();
      }
    });

    it('§5.2 п.7: deleteLink in a layer materialises a tombstone with base_version', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        updateLink(ndb, link.id, { width: 2 }, undefined, USER); // version -> 2

        ndb.useLayer(LAYER_A);
        deleteLink(ndb, link.id, undefined);
        const row = linkRow(ndb, link.id, LAYER_A);
        assert.notEqual(row, undefined);
        assert.equal(row!.deleted, 1);
        assert.equal(row!.base_version, 2, 'the tombstone carries the pre-delete base version');
        assert.equal(row!.version, 3, 'deletion bumps the version (§5.2)');
        assert.equal(getLink(ndb, link.id), null);
        ndb.useLayer(BASE_LAYER_ID);
        assert.notEqual(getLink(ndb, link.id), null);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (b2eefbfb): смена концов в слое переносит зависимости за новым id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        // Постоянный комментарий ребра — штатным путём (детерминированный id).
        const permanent = createComment(
          ndb,
          'link',
          link.id,
          { kind: 'permanent', body_md: 'зачем эта связь' },
          USER,
        );
        // Хронологическая запись с двумя владельцами: ребро — ВТОРИЧНАЯ
        // привязка. С 0.17.2 это ЛЕГАСИ-строка (ADR 45f3d9a4, ошибка
        // 4fecb0c6): домен создаёт хронику только у мыслей, поэтому строку
        // кладём прямой вставкой — предмет теста перенос зависимостей слоя.
        const chrono = {
          id: seedLegacyLinkChronology(
            ndb,
            [
              { owner_type: 'thought', owner_id: a.id },
              { owner_type: 'link', owner_id: link.id },
            ],
            { body_md: 'история связи' },
            USER,
          ),
        };
        // Вложение и значение свойства ребра. Значение пишем сырой строкой:
        // для владельца-ребра домен требует привязки свойства к ТИПУ связи, а
        // предмет теста — перенос строки `property_values`, не путь записи.
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/link' },
          USER,
        );
        const note = createNetworkProperty(ndb, { name: 'note', value_type: 'text' }, USER);
        ndb
          .prepare(
            `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at)
             VALUES ('pv-link-note', ?, 'link', ?, ?, 'значение', ?)`,
          )
          .run(BASE_LAYER_ID, link.id, note.id, new Date().toISOString());

        ndb.useLayer(LAYER_A);
        const repointed = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );

        // Старый id мёртв в слое, новый — живой.
        assert.notEqual(repointed.id, link.id);
        assert.equal(getLink(ndb, link.id), null);
        assert.equal(getLink(ndb, repointed.id)!.target_id, a.id);

        // Постоянный комментарий — ТОТ ЖЕ ряд: id сохранён, владелец новый,
        // версия выросла, тело и кэш `body_html` не пересобирались.
        const movedPermanent = ndb
          .prepare(
            'SELECT owner_id, deleted, version, body_md, body_html FROM comments WHERE id = ? AND layer_id = ?',
          )
          .get(permanent.id, LAYER_A) as {
          owner_id: string;
          deleted: number;
          version: number;
          body_md: string;
          body_html: string;
        };
        assert.notEqual(movedPermanent, undefined, 'строка комментария материализована в слой');
        assert.equal(movedPermanent.owner_id, repointed.id);
        assert.equal(movedPermanent.deleted, 0);
        assert.equal(movedPermanent.version, permanent.version + 1);
        assert.equal(movedPermanent.body_md, 'зачем эта связь');
        assert.equal(movedPermanent.body_html, permanent.body_html);

        // Вторичная привязка хронологической записи переехала; сама запись
        // осталась у мысли A (первичный владелец не тронут).
        const movedTarget = ndb
          .prepare(
            `SELECT owner_id FROM comment_targets
              WHERE comment_id = ? AND owner_type = 'link' AND layer_id = ?`,
          )
          .get(chrono.id, LAYER_A) as { owner_id: string } | undefined;
        assert.equal(movedTarget?.owner_id, repointed.id);
        assert.equal(
          (ndb
            .prepare('SELECT owner_id FROM comments WHERE id = ? AND layer_id = ?')
            .get(chrono.id, LAYER_A) as { owner_id: string } | undefined)?.owner_id ?? a.id,
          a.id,
          'первичный владелец хроно-записи — мысль, не ребро',
        );

        // Владение вложением переехало (источник истины `attachment_owners`),
        // legacy-зеркало `attachments.owner_id` — тоже.
        const movedOwnership = ndb
          .prepare(
            `SELECT owner_id FROM attachment_owners
              WHERE attachment_id = ? AND owner_type = 'link' AND layer_id = ?`,
          )
          .get(attachment.id, LAYER_A) as { owner_id: string } | undefined;
        assert.equal(movedOwnership?.owner_id, repointed.id);
        const movedMirror = ndb
          .prepare('SELECT owner_id FROM attachments WHERE id = ? AND layer_id = ?')
          .get(attachment.id, LAYER_A) as { owner_id: string } | undefined;
        assert.equal(movedMirror?.owner_id, repointed.id);

        // Значение свойства переехало вместе с владельцем (id строки тот же).
        const movedValue = ndb
          .prepare(
            `SELECT owner_id, value_text FROM property_values
              WHERE owner_type = 'link' AND owner_id = ? AND layer_id = ?`,
          )
          .get(repointed.id, LAYER_A) as { owner_id: string; value_text: string } | undefined;
        assert.equal(movedValue?.value_text, 'значение');
        assert.equal(
          (ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM property_values
                WHERE owner_type = 'link' AND owner_id = ? AND layer_id = ?`,
            )
            .get(link.id, LAYER_A) as { c: number }).c,
          0,
          'за старым id значений не осталось',
        );

        // Копирования логических строк нет: у нового владельца — ровно одна
        // строка комментария (идемпотентность по владельцу), у старого — ноль.
        const permanentOf = (ownerId: string): number =>
          (
            ndb
              .prepare(
                `SELECT COUNT(*) AS c FROM comments_v
                  WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'`,
              )
              .get(ownerId) as { c: number }
          ).c;
        assert.equal(permanentOf(repointed.id), 1);
        assert.equal(permanentOf(link.id), 0);

        // Повторная запись постоянного комментария по новому id — DUPLICATE:
        // второй строки нет (исключение детерминированного id задокументировано).
        assert.throws(
          () =>
            createComment(
              ndb,
              'link',
              repointed.id,
              { kind: 'permanent', body_md: 'второй' },
              USER,
            ),
          (err: unknown) => err instanceof EtnError && err.code === 'DUPLICATE',
        );
        assert.equal(permanentOf(repointed.id), 1);

        // Инвариант целостности слоёв держится и после переноса.
        assert.deepEqual(checkLayerIntegrity(ndb), []);

        // Основа не тронута: ребро, комментарий, вложение и значение — прежние.
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getLink(ndb, link.id)!.target_id, b.id);
        assert.equal(
          (ndb
            .prepare('SELECT owner_id, version FROM comments WHERE id = ? AND layer_id = ?')
            .get(permanent.id, BASE_LAYER_ID) as { owner_id: string; version: number }).owner_id,
          link.id,
        );
        assert.equal(
          (ndb
            .prepare(
              `SELECT owner_id FROM attachment_owners
                WHERE attachment_id = ? AND owner_type = 'link' AND layer_id = ?`,
            )
            .get(attachment.id, BASE_LAYER_ID) as { owner_id: string }).owner_id,
          link.id,
        );
        assert.equal(
          (ndb
            .prepare(
              `SELECT owner_id FROM property_values
                WHERE owner_type = 'link' AND layer_id = ? AND property_id = ?`,
            )
            .get(BASE_LAYER_ID, note.id) as { owner_id: string }).owner_id,
          link.id,
        );
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (b2eefbfb): после merge зависимости и новый id живут в основе, старый мёртв', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const permanent = createComment(
          ndb,
          'link',
          link.id,
          { kind: 'permanent', body_md: 'зачем' },
          USER,
        );

        ndb.useLayer(LAYER_A);
        const repointed = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );
        ndb.useLayer(BASE_LAYER_ID);
        mergeLayer(ndb, LAYER_A, undefined, USER);

        // В основе: старый id мёртв, новый жив с инвертированными концами.
        assert.equal(getLink(ndb, link.id), null);
        const merged = getLink(ndb, repointed.id);
        assert.notEqual(merged, null);
        assert.equal(merged!.source_id, b.id);
        assert.equal(merged!.target_id, a.id);
        // Постоянный комментарий переехал в основу — тот же логический ряд.
        const baseComment = ndb
          .prepare(
            `SELECT id, owner_id, body_md FROM comments_v
              WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'`,
          )
          .all(repointed.id) as Array<{ id: string; owner_id: string; body_md: string }>;
        assert.equal(baseComment.length, 1);
        assert.equal(baseComment[0]!.id, permanent.id, 'тот же логический ряд комментария');
        assert.equal(baseComment[0]!.body_md, 'зачем');
        assert.equal(
          (ndb
            .prepare('SELECT COUNT(*) AS c FROM comments_v WHERE owner_type = ? AND owner_id = ?')
            .get('link', link.id) as { c: number }).c,
          0,
          'за мёртвым id зависимостей не осталось',
        );
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (b2eefbfb): живая тень старого ребра в дочернем слое — 409, ничего не меняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = '44444444-4444-4444-8444-444444444444';
        const serviceId = '55555555-5555-4555-8555-555555555555';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        insertLayer(ndb, serviceId, LAYER_A, 'Резерв', 2, { isService: true });
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        // Живая тень в дочернем рабочем слое (правка ребра основы из ребёнка).
        ndb.useLayer(childId);
        updateLink(ndb, link.id, { color: '#123456' }, undefined, USER);
        // Служебный резерв и соседняя ветка держат свои живые строки: в список
        // удержаний они не попадают (резерв — техническая копия; сиблинг —
        // не потомок).
        insertRawLinkRow(ndb, { id: link.id, layerId: serviceId, sourceId: a.id, targetId: b.id });
        insertRawLinkRow(ndb, { id: link.id, layerId: LAYER_B, sourceId: a.id, targetId: b.id });

        // Помощник в контексте ветки: потомок — только рабочий ребёнок.
        ndb.useLayer(LAYER_A);
        assert.deepEqual(
          listLinkChildHoldingLayers(ndb, link.id).map((layer) => layer.id),
          [childId],
        );
        // В основе стражи нет.
        ndb.useLayer(BASE_LAYER_ID);
        assert.deepEqual(listLinkChildHoldingLayers(ndb, link.id), []);

        ndb.useLayer(LAYER_A);
        let thrown: unknown;
        try {
          updateLink(ndb, link.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          thrown = err;
        }
        assert.ok(thrown instanceof EtnError, 'смена концов отвергнута');
        assert.equal(thrown.code, 'VALIDATION_ERROR');
        const details = thrown.details as {
          status?: number;
          link_id?: string;
          holding_layers?: Array<{ id: string; title: string }>;
        };
        assert.equal(details.status, 409);
        assert.equal(details.link_id, link.id);
        assert.deepEqual(
          (details.holding_layers ?? []).map((layer) => layer.id),
          [childId],
        );

        // Ничего не изменилось: нет надгробия в A, нет новой строки, основа цела.
        assert.equal(rawLinkRowInLayer(ndb, link.id, LAYER_A), undefined);
        assert.equal(
          (ndb
            .prepare('SELECT COUNT(*) AS c FROM links WHERE layer_id = ? AND deleted = 0')
            .get(LAYER_A) as { c: number }).c,
          0,
        );
        const unchanged = getLink(ndb, link.id);
        assert.notEqual(unchanged, null, 'ребро основы видно в слое');
        assert.equal(unchanged!.source_id, a.id, 'концы не менялись');
        assert.equal(unchanged!.target_id, b.id);
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getLink(ndb, link.id)!.source_id, a.id);
        assert.equal(getLink(ndb, link.id)!.target_id, b.id);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (f9e2a5ec): вложение к ребру основы из дочернего слоя материализует ребро — 409', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = '77777777-7777-4777-8777-777777777777';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        // Вложение к ребру ОСНОВЫ создано из дочернего слоя. Владение —
        // зависимость, видимая из слоя, поэтому строка слоя обязана держать и
        // самого владельца (образец — создание комментария): иначе родитель не
        // увидит держателя и разорвёт id под живым вложением (f9e2a5ec).
        ndb.useLayer(childId);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/child' },
          USER,
        );
        assert.equal(
          rawLinkRowInLayer(ndb, link.id, childId)?.deleted,
          0,
          'живая тень ребра материализована в дочернем слое',
        );

        // Инверсия в родителе отвергнута 409: держатель — дочерний слой.
        ndb.useLayer(LAYER_A);
        let thrown: unknown;
        try {
          updateLink(ndb, link.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          thrown = err;
        }
        assert.ok(thrown instanceof EtnError, 'инверсия обязана быть отвергнута');
        assert.equal(thrown.code, 'VALIDATION_ERROR');
        const details = thrown.details as {
          status?: number;
          link_id?: string;
          holding_layers?: Array<{ id: string }>;
        };
        assert.equal(details.status, 409);
        assert.equal(details.link_id, link.id);
        assert.deepEqual(
          (details.holding_layers ?? []).map((layer) => layer.id),
          [childId],
        );

        // Ничего не изменилось: строк в родителе нет, основа не правилась,
        // вложение живо на живом ребре, целостность слоёв чиста.
        assert.equal(rawLinkRowInLayer(ndb, link.id, LAYER_A), undefined);
        assert.equal(getLink(ndb, link.id)!.target_id, b.id);
        assert.deepEqual(checkLayerIntegrity(ndb), []);
        ndb.useLayer(childId);
        assert.equal(getLink(ndb, link.id)!.target_id, b.id);
        assert.equal(
          (ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM attachment_owners_v
                WHERE attachment_id = ? AND owner_type = 'link' AND owner_id = ?`,
            )
            .get(attachment.id, link.id) as { c: number }).c,
          1,
          'владение осталось на живом ребре',
        );
        assert.deepEqual(checkLayerIntegrity(ndb), []);
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getLink(ndb, link.id)!.source_id, a.id);
        assert.equal(getLink(ndb, link.id)!.target_id, b.id);
        assert.deepEqual(rawLinkRowInLayer(ndb, link.id, BASE_LAYER_ID), {
          deleted: 0,
          source_id: a.id,
          target_id: b.id,
          version: 1,
        });
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (f9e2a5ec): addOwners из дочернего слоя материализует ребро и мысль', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = '88888888-8888-4888-8888-888888888888';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const holder = createThought(ndb, { title: 'Носитель' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const attachment = createAttachment(
          ndb,
          'thought',
          holder.id,
          { kind: 'url', url: 'https://example.test/owners' },
          USER,
        );

        // Второй владелец — ребро и мысль ОСНОВЫ. Тот же класс зависимости:
        // владение пишет `addOwners`, а не создание вложения.
        ndb.useLayer(childId);
        addOwners(ndb, attachment.id, 'link', [link.id], USER);
        addOwners(ndb, attachment.id, 'thought', [b.id], USER);
        assert.equal(rawLinkRowInLayer(ndb, link.id, childId)?.deleted, 0, 'тень ребра');
        assert.equal(
          (
            ndb
              .prepare('SELECT deleted FROM thoughts WHERE id = ? AND layer_id = ?')
              .get(b.id, childId) as { deleted: number } | undefined
          )?.deleted,
          0,
          'тень мысли',
        );

        // Родитель видит держателя: инверсия — 409 с дочерним слоем.
        ndb.useLayer(LAYER_A);
        let thrown: unknown;
        try {
          updateLink(ndb, link.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          thrown = err;
        }
        assert.ok(thrown instanceof EtnError, 'инверсия обязана быть отвергнута');
        assert.deepEqual(
          ((thrown.details as { holding_layers?: Array<{ id: string }> }).holding_layers ?? []).map(
            (layer) => layer.id,
          ),
          [childId],
        );
        assert.deepEqual(checkLayerIntegrity(ndb), []);
        ndb.useLayer(BASE_LAYER_ID);
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (f9e2a5ec): после merge дочернего слоя вложение переезжает за новым id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = '99999999-9999-4999-8999-999999999999';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        ndb.useLayer(childId);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/merged' },
          USER,
        );
        // Правки ребёнка слиты в родителя — держателя у родителя больше нет,
        // смена концов разрешена (правила слоёв соблюдены).
        ndb.useLayer(LAYER_A);
        mergeLayer(ndb, childId, undefined, USER);
        const inverted = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );
        assert.notEqual(inverted.id, link.id);

        const ownershipsOf = (ownerId: string): number =>
          (
            ndb
              .prepare(
                `SELECT COUNT(*) AS c FROM attachment_owners_v
                  WHERE attachment_id = ? AND owner_type = 'link' AND owner_id = ?`,
              )
              .get(attachment.id, ownerId) as { c: number }
          ).c;
        assert.equal(ownershipsOf(inverted.id), 1, 'владение переехало за новым id');
        assert.equal(ownershipsOf(link.id), 0, 'за мёртвым id владения нет');

        ndb.useLayer(BASE_LAYER_ID);
        mergeLayer(ndb, LAYER_A, undefined, USER);
        assert.equal(getLink(ndb, link.id), null);
        assert.equal(getLink(ndb, inverted.id)!.source_id, b.id);
        assert.equal(ownershipsOf(inverted.id), 1, 'вложение живо на актуальном id');
        assert.equal(ownershipsOf(link.id), 0);
        assert.deepEqual(checkLayerIntegrity(ndb), []);

        // Из ребёнка вложение видно на новом id мёртвого не осталось.
        ndb.useLayer(childId);
        assert.equal(getLink(ndb, inverted.id)!.target_id, a.id);
        assert.equal(ownershipsOf(inverted.id), 1);
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (f9e2a5ec): в основе вложение к ребру не создаёт теней — регресс', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/base' },
          USER,
        );

        // Поведение в основе не изменилось: одна физическая строка ребра, тени
        // нет ни в одном слое, инверсия на месте сохраняет id и владение.
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS c FROM links WHERE id = ?').get(link.id) as { c: number })
            .c,
          1,
        );
        const inverted = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );
        assert.equal(inverted.id, link.id);
        assert.equal(
          (ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM attachment_owners_v
                WHERE attachment_id = ? AND owner_type = 'link' AND owner_id = ?`,
            )
            .get(attachment.id, link.id) as { c: number }).c,
          1,
        );
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (f9e2a5ec): вложение к публикации из дочернего слоя материализует тень публикации', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        const publication = createPublication(ndb, { title: 'Публикация' }, USER);

        // Вложение к публикации ОСНОВЫ создано из дочернего слоя: публикация —
        // третий вид владельца, её строка-тень материализуется так же, как у
        // ребра и мысли (ветка `publications` помощника).
        ndb.useLayer(childId);
        const attachment = createAttachment(
          ndb,
          'publication',
          publication.id,
          { kind: 'url', url: 'https://example.test/cover' },
          USER,
        );
        assert.equal(
          (
            ndb
              .prepare('SELECT deleted FROM publications WHERE id = ? AND layer_id = ?')
              .get(publication.id, childId) as { deleted: number } | undefined
          )?.deleted,
          0,
          'живая тень публикации материализована в дочернем слое',
        );
        assert.equal(
          (ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM attachment_owners_v
                WHERE attachment_id = ? AND owner_type = 'publication' AND owner_id = ?`,
            )
            .get(attachment.id, publication.id) as { c: number }).c,
          1,
          'владение вложением живо на публикации',
        );

        // Основа не тронута: в основе ровно одна строка публикации, тень — в ребёнке.
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(
          (
            ndb
              .prepare('SELECT COUNT(*) AS c FROM publications WHERE id = ? AND layer_id = ?')
              .get(publication.id, BASE_LAYER_ID) as { c: number }
          ).c,
          1,
        );
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (b2eefbfb, 5628d7be): приоритет 409 живой тени старого ребра над DUPLICATE', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const childId = '66666666-6666-4666-8666-666666666666';
        insertLayer(ndb, childId, LAYER_A, 'Слой-ребёнок', 2);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const ab = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const ba = createLink(ndb, { source_id: b.id, target_id: a.id }, USER);

        // Живая тень старого ребра в рабочем дочернем слое (правка из ребёнка).
        ndb.useLayer(childId);
        updateLink(ndb, ab.id, { color: '#123456' }, undefined, USER);

        // Обе причины отказа на месте: тень старого id в потомке и живой
        // видимый дубль результирующей тройки (b→a) — ребро `ba`.
        ndb.useLayer(LAYER_A);
        const duplicate = getLink(ndb, ba.id);
        assert.notEqual(duplicate, null, 'дубль результирующей тройки виден');
        assert.equal(duplicate!.source_id, b.id);
        assert.equal(duplicate!.target_id, a.id);

        let thrown: unknown;
        try {
          updateLink(ndb, ab.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          thrown = err;
        }
        // Приоритет — 409 живой тени; `DUPLICATE` не выдаётся.
        assert.ok(thrown instanceof EtnError, 'смена концов отвергнута');
        assert.equal(thrown.code, 'VALIDATION_ERROR');
        const details = thrown.details as {
          status?: number;
          link_id?: string;
          holding_layers?: Array<{ id: string; title: string }>;
          existing_link_id?: string;
        };
        assert.equal(details.status, 409);
        assert.equal(details.link_id, ab.id);
        assert.deepEqual(
          (details.holding_layers ?? []).map((layer) => layer.id),
          [childId],
        );
        assert.equal(details.existing_link_id, undefined, 'DUPLICATE не выдаётся');

        // Состояние не изменилось: ни надгробия, ни новой строки в A; концы
        // в слое, основе и тени потомка прежние.
        assert.equal(rawLinkRowInLayer(ndb, ab.id, LAYER_A), undefined);
        assert.equal(
          (ndb
            .prepare('SELECT COUNT(*) AS c FROM links WHERE layer_id = ? AND deleted = 0')
            .get(LAYER_A) as { c: number }).c,
          0,
        );
        const inLayer = getLink(ndb, ab.id);
        assert.equal(inLayer!.source_id, a.id);
        assert.equal(inLayer!.target_id, b.id);
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getLink(ndb, ab.id)!.source_id, a.id);
        assert.equal(getLink(ndb, ab.id)!.target_id, b.id);
        assert.equal(getLink(ndb, ba.id)!.source_id, b.id);
        assert.equal(getLink(ndb, ba.id)!.target_id, a.id);
        ndb.useLayer(childId);
        assert.equal(getLink(ndb, ab.id)!.source_id, a.id);
        assert.equal(getLink(ndb, ab.id)!.target_id, b.id);
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (5628d7be): живой дубль — DUPLICATE с existing_link_id; корзина на слоте — 422', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const ab = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const ba = createLink(ndb, { source_id: b.id, target_id: a.id }, USER);

        // Живой видимый дубль результирующей тройки — 409 DUPLICATE.
        let dupErr: unknown;
        try {
          updateLink(ndb, ab.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          dupErr = err;
        }
        assert.ok(dupErr instanceof EtnError && dupErr.code === 'DUPLICATE');
        const dupDetails = dupErr.details as {
          link_id?: string;
          existing_link_id?: string;
        };
        assert.equal(dupDetails.link_id, ab.id);
        assert.equal(dupDetails.existing_link_id, ba.id);
        // Состояние не изменилось.
        assert.equal(getLink(ndb, ab.id)!.target_id, b.id);

        // Корзинная строка на слоте 029 — 422 «duplicate edges» (не сырой SQLite).
        updateLink(ndb, ba.id, { marked_for_deletion: true }, undefined, USER);
        let slotErr: unknown;
        try {
          updateLink(ndb, ab.id, { source_id: b.id, target_id: a.id }, undefined, USER);
        } catch (err) {
          slotErr = err;
        }
        assert.ok(slotErr instanceof EtnError);
        assert.equal(slotErr.code, 'VALIDATION_ERROR');
        assert.match(slotErr.message, /duplicate edges/);
        assert.deepEqual(
          ((slotErr.details as { links?: Array<{ id: string }> }).links ?? [])
            .map((row) => row.id)
            .sort(),
          [ab.id, ba.id].sort(),
        );
        assert.equal(getLink(ndb, ab.id)!.target_id, b.id, 'ребро не переехало');
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (876a59ac): инверсия симметричного свойства в слое разрешена', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        // Симметричное свойство: name_forward == name_reverse.
        insertLinkType(ndb, 'lt-sym', 'см. также');
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt-sym' }, USER);

        ndb.useLayer(LAYER_A);
        const repointed = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );
        assert.notEqual(repointed.id, link.id);
        assert.equal(repointed.type_id, 'lt-sym');
        assert.equal(repointed.source_id, b.id);
        assert.equal(repointed.target_id, a.id);
      } finally {
        ndb.close();
      }
    });

    it('§6.1 (67259981): помеченное на удаление ребро инвертируется, пометка сохраняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        updateLink(ndb, link.id, { marked_for_deletion: true }, undefined, USER);

        const inverted = updateLink(
          ndb,
          link.id,
          { source_id: b.id, target_id: a.id },
          undefined,
          USER,
        );
        assert.equal(inverted.id, link.id, 'в основе id не меняется');
        assert.equal(inverted.marked_for_deletion, true, 'пометка на удаление сохранена');
        assert.equal(inverted.source_id, b.id);
      } finally {
        ndb.close();
      }
    });

    it('§6.6 п.5: re-pointing copies NO thought rows into the layer', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        ndb.useLayer(LAYER_A);
        updateLink(ndb, link.id, { source_id: a.id, target_id: c.id }, undefined, USER);
        const shadows = ndb
          .prepare('SELECT COUNT(*) AS n FROM thoughts WHERE layer_id = ?')
          .get(LAYER_A) as { n: number };
        assert.equal(shadows.n, 0, 'endpoints are not copied into the layer');
      } finally {
        ndb.close();
      }
    });

    it('§6.5 п.6: position is a field of the row and moves with the link through a re-point', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const now = new Date().toISOString();
        ndb
          .prepare(
            `INSERT INTO links (id, layer_id, source_id, target_id, position, active, version,
                                created_at, updated_at, created_by, updated_by)
             VALUES ('pos-link', ?, ?, ?, 42, 1, 1, ?, ?, ?, ?)`,
          )
          .run(BASE_LAYER_ID, a.id, b.id, now, now, USER, USER);

        ndb.useLayer(LAYER_A);
        const repointed = updateLink(
          ndb,
          'pos-link',
          { source_id: a.id, target_id: c.id },
          undefined,
          USER,
        );
        const row = linkRow(ndb, repointed.id, LAYER_A);
        assert.equal(row!.position, 42, 'the manual order survives the re-point');
      } finally {
        ndb.close();
      }
    });

    it('migration 029 / п.9: a tombstone frees its triple — create and re-point onto it work', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        insertLinkType(ndb, 'lt1', 'см. также');
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt1' }, USER);

        // Delete A→B[lt1] in the layer, then re-create the same triple.
        ndb.useLayer(LAYER_A);
        deleteLink(ndb, link.id, undefined);
        const recreated = createLink(
          ndb,
          { source_id: a.id, target_id: b.id, type_id: 'lt1' },
          USER,
        );
        assert.notEqual(recreated.id, link.id);
        assert.notEqual(getLink(ndb, recreated.id), null);

        // Re-point another link onto a triple occupied by a tombstone:
        // A→C[lt1] is alive in the base; delete A→B[lt1] again, then move
        // A→C onto the freed (A→B) triple.
        const ac = createLink(ndb, { source_id: a.id, target_id: c.id, type_id: 'lt1' }, USER);
        deleteLink(ndb, recreated.id, undefined);
        const moved = updateLink(
          ndb,
          ac.id,
          { source_id: a.id, target_id: b.id },
          undefined,
          USER,
        );
        assert.equal(moved.target_id, b.id);
        assert.notEqual(getLink(ndb, moved.id), null);
      } finally {
        ndb.close();
      }
    });

    it('§6.2 precondition п.2: sibling layers hold the same triple under different ids', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        insertLinkType(ndb, 'lt1', 'см. также');
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);

        ndb.useLayer(LAYER_A);
        const linkA = createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt1' }, USER);
        assert.notEqual(getLink(ndb, linkA.id), null);
        ndb.useLayer(LAYER_B);
        const linkB = createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt1' }, USER);
        assert.notEqual(getLink(ndb, linkB.id), null);
        assert.notEqual(linkA.id, linkB.id);
        // Each layer sees only its own triple instance (siblings do not leak).
        assert.equal(getLink(ndb, linkA.id), null);
        ndb.useLayer(LAYER_A);
        assert.equal(getLink(ndb, linkB.id), null);
      } finally {
        ndb.close();
      }
    });

    it('§6.3 precondition п.3: a link to a trashed thought is still created', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        updateThought(ndb, b.id, { marked_for_deletion: true }, undefined, USER);

        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        assert.notEqual(link, null);
      } finally {
        ndb.close();
      }
    });

    it('re-pointing onto a live triple in the layer is rejected with DUPLICATE', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        insertLinkType(ndb, 'lt1', 'см. также');
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        createLink(ndb, { source_id: a.id, target_id: b.id, type_id: 'lt1' }, USER);
        const ac = createLink(ndb, { source_id: a.id, target_id: c.id, type_id: 'lt1' }, USER);

        ndb.useLayer(LAYER_A);
        assert.throws(
          () => updateLink(ndb, ac.id, { source_id: a.id, target_id: b.id }, undefined, USER),
          (err: unknown) => err instanceof EtnError && err.code === 'DUPLICATE',
        );
      } finally {
        ndb.close();
      }
    });

    it('re-pointing a shadow that already lives in the layer: tombstone + a third id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertSiblingLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const c = createThought(ndb, { title: 'C' }, USER);
        const d = createThought(ndb, { title: 'D' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        ndb.useLayer(LAYER_A);
        const second = updateLink(ndb, link.id, { source_id: a.id, target_id: c.id }, undefined, USER);
        const third = updateLink(ndb, second.id, { source_id: a.id, target_id: d.id }, undefined, USER);

        assert.notEqual(third.id, second.id);
        // Both previous identities are tombstones in the layer.
        assert.equal(linkRow(ndb, link.id, LAYER_A)!.deleted, 1);
        assert.equal(linkRow(ndb, second.id, LAYER_A)!.deleted, 1);
        assert.equal(getLink(ndb, third.id)!.target_id, d.id);
      } finally {
        ndb.close();
      }
    });
  },
);

void closeAll;
