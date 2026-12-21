/**
 * Unit tests for the owner-deletion cascade cleanup (owner-cleanup.ts).
 *
 * Covers the bug «не удаляются вложения и значения свойств при удалении
 * мыслей»: `comments`/`attachments`/`property_values` are polymorphic (no SQL
 * FK), so `deleteLink` must purge the link's dependants and `deleteThought`
 * must purge both its own dependants and those of the links the FK cascade
 * removes silently. Server-stored attachment files are removed from disk too.
 * Skipped entirely when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID, type ActivityRow } from '@etn/shared';

import { runMigrations } from '../src/db/migrator.js';
import { createInMemoryNetworkDb, NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { networkMigrationsDir } from '../src/paths.js';
import {
  apiCreateThought,
  authHeaders,
  buildRestContext,
  closeRestContext,
  type RestTestContext,
} from './rest-helpers.js';
import {
  addOwners,
  createAttachment,
  createAttachmentFile,
  getAttachment,
  hasOwnership,
  listAttachments,
  removeOwner,
} from '../src/domain/attachment-service.js';
import { createComment } from '../src/domain/comment-service.js';
import { createLink, deleteLink, updateLink } from '../src/domain/link-service.js';
import { removeLinkTargets } from '../src/domain/link-target-removal.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import {
  createPublication,
  purgePublication,
  trashPublication,
} from '../src/domain/publication-service.js';
import { createTypeProperty, setPropertyValue } from '../src/domain/property-service.js';
import { deleteThought, updateThought } from '../src/domain/thought-service.js';
import { applyBulkThoughtOp } from '../src/domain/thought-bulk-service.js';
import { purgeTrash } from '../src/domain/trash-service.js';
import { composeThoughtBatch } from '../src/domain/write-ops.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';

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

/** Insert a thought row directly (bypasses the service; no HOME seeding). */
function seedThought(ndb: NetworkDb, typeId: string | null = null, title = 'T'): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, type_id, active, version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 1, 1, '2024-01-01', 'u', '2024-01-01', 'u')`,
    )
    .run(id, title, title.toLowerCase(), typeId);
  return id;
}

/** Insert a working layer directly under the base layer. */
function seedLayerId(ndb: NetworkDb): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Layer', 0, 1, 'u', ?, ?)`,
    )
    .run(id, BASE_LAYER_ID, now, now);
  return id;
}

/** Count polymorphic rows still pointing at the given owner. */
function dependantCount(ndb: NetworkDb, ownerType: 'thought' | 'link', ownerId: string): number {
  const count = (table: string): number =>
    (
      ndb
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_type = ? AND owner_id = ?`)
        .get(ownerType, ownerId) as { n: number } | undefined
    )?.n as number;
  return count('comments') + count('comment_targets') + count('attachments') + count('property_values');
}

describe(
  'owner-cleanup (deletion cascade)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    it('deleteLink purges the link comments, attachments and property values', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const lt = createLinkType(ndb, { name_forward: 'parent', name_reverse: 'child' }, USER);
        createTypeProperty(ndb, 'link_type', lt.id, { key: 'weight', value_type: 'number' }, USER);
        const link = createLink(ndb, { source_id: a, target_id: b, type_id: lt.id }, USER);
        createComment(ndb, 'link', link.id, { kind: 'permanent', body_md: 'link note' }, USER);
        createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com' },
          USER,
        );
        setPropertyValue(ndb, 'link', link.id, 'weight', 5, USER);
        assert.ok(dependantCount(ndb, 'link', link.id) > 0);

        deleteLink(ndb, link.id, undefined);

        assert.equal(dependantCount(ndb, 'link', link.id), 0);
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM links WHERE id = ?').get(link.id) as
            | { n: number }
            | undefined)?.n,
          0,
        );
      } finally {
        ndb.close();
      }
    });

    it('deleteLink deletes primary-owned comments entirely and only detaches secondary targets', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        // Обе хроно-записи — ЛЕГАСИ (ADR 45f3d9a4, ошибка 4fecb0c6): домен
        // создаёт хронику только у мыслей, строки кладём прямой вставкой.
        // Primary owner = link, secondary target = thought A → deleted entirely.
        const ownedByLink = {
          id: seedLegacyLinkChronology(
            ndb,
            [
              { owner_type: 'link', owner_id: link.id },
              { owner_type: 'thought', owner_id: a },
            ],
            { body_md: 'dies with the link' },
            USER,
          ),
        };
        // Primary owner = thought A, secondary target = link → only detached.
        const ownedByThought = {
          id: seedLegacyLinkChronology(
            ndb,
            [
              { owner_type: 'thought', owner_id: a },
              { owner_type: 'link', owner_id: link.id },
            ],
            { body_md: 'survives' },
            USER,
          ),
        };

        deleteLink(ndb, link.id, undefined);

        const gone = (ndb.prepare('SELECT COUNT(*) AS n FROM comments WHERE id = ?').get(
          ownedByLink.id,
        ) as { n: number } | undefined)?.n;
        assert.equal(gone, 0);
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM comment_targets WHERE comment_id = ?').get(
            ownedByLink.id,
          ) as { n: number } | undefined)?.n,
          0,
        );
        const kept = (ndb
          .prepare('SELECT COUNT(*) AS n FROM comments WHERE id = ?')
          .get(ownedByThought.id) as { n: number } | undefined)?.n;
        assert.equal(kept, 1);
        const keptTargets = ndb
          .prepare('SELECT owner_type, owner_id FROM comment_targets WHERE comment_id = ?')
          .all(ownedByThought.id) as { owner_type: string; owner_id: string }[];
        assert.deepEqual(keptTargets, [{ owner_type: 'thought', owner_id: a }]);
      } finally {
        ndb.close();
      }
    });

    it('deleteThought purges its own dependants and those of the FK-cascaded links', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const tt = createThoughtType(ndb, { name: 'Note' }, USER);
        createTypeProperty(ndb, 'thought_type', tt.id, { key: 'note', value_type: 'text' }, USER);
        const lt = createLinkType(ndb, { name_forward: 'parent', name_reverse: 'child' }, USER);
        createTypeProperty(ndb, 'link_type', lt.id, { key: 'weight', value_type: 'number' }, USER);

        const a = seedThought(ndb, tt.id, 'A');
        const b = seedThought(ndb, null, 'B');
        const c = seedThought(ndb, null, 'C');
        const linkIn = createLink(ndb, { source_id: b, target_id: a, type_id: lt.id }, USER);
        const linkOut = createLink(ndb, { source_id: a, target_id: c }, USER);

        // Thought's own dependants.
        createComment(ndb, 'thought', a, { kind: 'permanent', body_md: 'a note' }, USER);
        createAttachment(ndb, 'thought', a, { kind: 'url', url: 'https://example.com/a' }, USER);
        setPropertyValue(ndb, 'thought', a, 'note', 'x', USER);
        // Dependants of the links that the FK cascade removes silently.
        createComment(ndb, 'link', linkIn.id, { kind: 'permanent', body_md: 'in' }, USER);
        createAttachment(ndb, 'link', linkOut.id, { kind: 'url', url: 'https://example.com/l' }, USER);
        setPropertyValue(ndb, 'link', linkIn.id, 'weight', 3, USER);
        assert.ok(dependantCount(ndb, 'thought', a) > 0);
        assert.ok(dependantCount(ndb, 'link', linkIn.id) > 0);
        assert.ok(dependantCount(ndb, 'link', linkOut.id) > 0);

        deleteThought(ndb, a, undefined, USER);

        assert.equal(dependantCount(ndb, 'thought', a), 0);
        assert.equal(dependantCount(ndb, 'link', linkIn.id), 0);
        assert.equal(dependantCount(ndb, 'link', linkOut.id), 0);
        // The link rows themselves are gone (FK cascade), the other thoughts stay.
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM links').get() as { n: number } | undefined)?.n,
          0,
        );
        for (const survivor of [b, c]) {
          assert.equal(
            (ndb.prepare('SELECT COUNT(*) AS n FROM thoughts WHERE id = ?').get(survivor) as
              | { n: number }
              | undefined)?.n,
            1,
          );
        }
      } finally {
        ndb.close();
      }
    });

    it('deleteThought removes server-stored files of its own and its links attachments', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-test', path.join(tmp, 'data.db'));
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const ownFile = createAttachmentFile(
          ndb,
          'thought',
          a,
          { title: 'a.txt', mime_type: 'text/plain', data_base64: Buffer.from('own').toString('base64') },
          USER,
        );
        const linkFile = createAttachmentFile(
          ndb,
          'link',
          link.id,
          { title: 'l.txt', mime_type: 'text/plain', data_base64: Buffer.from('link').toString('base64') },
          USER,
        );
        assert.ok(ownFile.file_path !== null && existsSync(ownFile.file_path));
        assert.ok(linkFile.file_path !== null && existsSync(linkFile.file_path));

        deleteThought(ndb, a, undefined, USER);

        assert.ok(ownFile.file_path !== null && !existsSync(ownFile.file_path));
        assert.ok(linkFile.file_path !== null && !existsSync(linkFile.file_path));
        assert.equal(dependantCount(ndb, 'thought', a), 0);
        assert.equal(dependantCount(ndb, 'link', link.id), 0);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteThought purges dependants of every incident link, across chunk boundaries', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const hub = seedThought(ndb, null, 'hub');
        const spokeIds: string[] = [];
        for (let i = 0; i < 505; i++) {
          const spoke = seedThought(ndb, null, `spoke-${i}`);
          spokeIds.push(spoke);
          const link = createLink(ndb, { source_id: hub, target_id: spoke }, USER);
          createAttachment(
            ndb,
            'link',
            link.id,
            { kind: 'url', url: `https://example.com/${i}` },
            USER,
          );
        }

        deleteThought(ndb, hub, undefined, USER);

        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ?').get('link') as
            | { n: number }
            | undefined)?.n,
          0,
        );
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM links').get() as { n: number } | undefined)?.n,
          0,
        );
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get() as { n: number } | undefined)?.n,
          spokeIds.length,
        );
      } finally {
        ndb.close();
      }
    });

    // -----------------------------------------------------------------------
    // Multi-owned attachments (0.12.1, ADR 9f90b010, задача da59a4cf):
    // удаление владельца снимает ТОЛЬКО его владения; вложение и файл живут,
    // пока есть живой владелец в любом рабочем слое.
    // -----------------------------------------------------------------------

    it('deleteThought keeps a shared attachment, its file and the other owner alive', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-shared-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-shared', path.join(tmp, 'data.db'));
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const file = createAttachmentFile(
          ndb,
          'thought',
          a,
          { title: 'shared.txt', mime_type: 'text/plain', data_base64: Buffer.from('shared').toString('base64') },
          USER,
        );
        addOwners(ndb, file.id, 'thought', [b], USER);
        assert.equal(listAttachments(ndb, 'thought', b).length, 1);
        assert.ok(file.file_path !== null && existsSync(file.file_path));

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // Вложение и файл живы — у вложения остался живой владелец B.
        assert.deepEqual(deletedAttachments, []);
        assert.notEqual(getAttachment(ndb, file.id), null);
        assert.ok(file.file_path !== null && existsSync(file.file_path));
        assert.equal(hasOwnership(ndb, file.id, 'thought', a), false);
        assert.deepEqual(
          listAttachments(ndb, 'thought', b).map((x) => x.id),
          [file.id],
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteThought removes the attachment and its file once the last owner is gone', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-last-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-last', path.join(tmp, 'data.db'));
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const file = createAttachmentFile(
          ndb,
          'thought',
          a,
          { title: 'last.txt', mime_type: 'text/plain', data_base64: Buffer.from('last').toString('base64') },
          USER,
        );
        addOwners(ndb, file.id, 'thought', [b], USER);
        removeOwner(ndb, file.id, 'thought', b); // B отвязался, остался A
        assert.notEqual(getAttachment(ndb, file.id), null);

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // Последний живой владелец ушёл — вложение, его владения и файл удалены.
        assert.deepEqual(deletedAttachments, [
          { id: file.id, title: 'last.txt', url: null, file_path: file.file_path },
        ]);
        assert.equal(getAttachment(ndb, file.id), null);
        assert.ok(file.file_path !== null && !existsSync(file.file_path));
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?').get(file.id) as { n: number }).n,
          0,
        );
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM attachment_owners WHERE attachment_id = ?').get(file.id) as
            | { n: number }).n,
          0,
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteThought in base keeps the file when another owner lives in a working layer', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-crosslayer-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-crosslayer', path.join(tmp, 'data.db'));
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const file = createAttachmentFile(
          ndb,
          'thought',
          a,
          { title: 'x.txt', mime_type: 'text/plain', data_base64: Buffer.from('x').toString('base64') },
          USER,
        );
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        addOwners(ndb, file.id, 'thought', [b], USER); // владение в рабочем слое
        ndb.useLayer(BASE_LAYER_ID);

        deleteThought(ndb, a, undefined, USER);

        // Живое владение в другом рабочем слое удерживает вложение и файл.
        assert.notEqual(getAttachment(ndb, file.id), null);
        assert.ok(file.file_path !== null && existsSync(file.file_path));
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteThought in a layer hides the ownership there and keeps the base-owned attachment visible and the file', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-layer-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-layer', path.join(tmp, 'data.db'));
      try {
        const a = seedThought(ndb, null, 'A');
        const file = createAttachmentFile(
          ndb,
          'thought',
          a,
          { title: 'layer.txt', mime_type: 'text/plain', data_base64: Buffer.from('layer').toString('base64') },
          USER,
        );
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // В слое надгроблено только владение A; живое владение в основе удерживает
        // вложение (hasLiveOwnershipAnywhere) — строка вложения и файл целы.
        assert.deepEqual(deletedAttachments, []);
        assert.notEqual(getAttachment(ndb, file.id), null);
        assert.equal(hasOwnership(ndb, file.id, 'thought', a), false);
        assert.ok(file.file_path !== null && existsSync(file.file_path));

        // Основа не тронута: строка вложения и владение живы.
        ndb.useLayer(BASE_LAYER_ID);
        assert.notEqual(getAttachment(ndb, file.id), null);
        assert.equal(hasOwnership(ndb, file.id, 'thought', a), true);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteThought in a layer keeps a shared attachment visible and returns no deleted attachments', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const att = createAttachment(
          ndb,
          'thought',
          a,
          { kind: 'url', url: 'https://example.com/shared-layer', title: 'Общее вложение' },
          USER,
        );
        addOwners(ndb, att.id, 'thought', [b], USER);
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // У вложения остался живой владелец B в этом же слое — строка не скрыта.
        assert.deepEqual(deletedAttachments, []);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'thought', a), false);
        assert.equal(hasOwnership(ndb, att.id, 'thought', b), true);
      } finally {
        ndb.close();
      }
    });

    it('deleteThought in a layer keeps attachments of incident links visible while a live ownership exists in another layer', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/link-layer', title: 'Вложение связи' },
          USER,
        );
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // Владение связи в основе живо (в слое — надгробие), поэтому вложение не скрыто.
        assert.deepEqual(deletedAttachments, []);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'link', link.id), false);
        ndb.useLayer(BASE_LAYER_ID);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'link', link.id), true);
      } finally {
        ndb.close();
      }
    });

    it('deleteThought in a layer hides and returns attachments of incident links created in the layer', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/link-layer-own', title: 'Вложение связи слоя' },
          USER,
        );

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        assert.deepEqual(deletedAttachments, [
          {
            id: att.id,
            title: 'Вложение связи слоя',
            url: 'https://example.com/link-layer-own',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('deleteThought in a sibling layer keeps the attachment visible while a live owner exists in another layer', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const att = createAttachment(
          ndb,
          'thought',
          a,
          { kind: 'url', url: 'https://example.com/sibling-layer', title: 'Сиблинг-вложение' },
          USER,
        );
        const layerL1 = seedLayerId(ndb);
        ndb.useLayer(layerL1);
        addOwners(ndb, att.id, 'thought', [b], USER);
        const layerL2 = seedLayerId(ndb);
        ndb.useLayer(layerL2);

        const deletedAttachments = deleteThought(ndb, a, undefined, USER);

        // Живое владение B в L1 (и владение A в основе) удерживает вложение:
        // в L2 оно не скрывается, снимок не возвращается.
        assert.deepEqual(deletedAttachments, []);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'thought', a), false);
        // Владение A в L2 надгроблено теневой строкой, основа не тронута.
        const tomb = ndb
          .prepare(
            'SELECT deleted FROM attachment_owners WHERE attachment_id = ? AND owner_id = ? AND layer_id = ?',
          )
          .get(att.id, a, layerL2) as { deleted: number } | undefined;
        assert.equal(tomb?.deleted, 1, 'владение A в L2 надгроблено');
        ndb.useLayer(layerL1);
        assert.equal(hasOwnership(ndb, att.id, 'thought', a), true);
        assert.equal(hasOwnership(ndb, att.id, 'thought', b), true);
      } finally {
        ndb.close();
      }
    });

    it('deleteThought in a layer hides the attachment once the last live ownership in the layer is gone', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const att = createAttachment(
          ndb,
          'thought',
          a,
          { kind: 'url', url: 'https://example.com/last-layer-owner', title: 'Последнее владение слоя' },
          USER,
        );
        addOwners(ndb, att.id, 'thought', [b], USER);

        // Пока живо владение B в том же слое — вложение остаётся видимым.
        assert.deepEqual(deleteThought(ndb, a, undefined, USER), []);
        assert.notEqual(getAttachment(ndb, att.id), null);

        // Ушёл последний живой владелец в рабочих слоях — вложение скрыто, снимок возвращён.
        const deleted = deleteThought(ndb, b, undefined, USER);
        assert.deepEqual(deleted, [
          {
            id: att.id,
            title: 'Последнее владение слоя',
            url: 'https://example.com/last-layer-owner',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
        const rows = ndb
          .prepare(
            'SELECT owner_id, deleted FROM attachment_owners WHERE attachment_id = ? AND layer_id = ? ORDER BY owner_id',
          )
          .all(att.id, layerId) as { owner_id: string; deleted: number }[];
        assert.deepEqual(rows.map((r) => r.deleted), [1, 1], 'оба владения слоя надгроблены');
      } finally {
        ndb.close();
      }
    });

    it('composeThoughtBatch delete in a layer reports attachment deleted activity', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const att = createAttachment(
          ndb,
          'thought',
          a,
          { kind: 'url', url: 'https://example.com/batch-layer', title: 'Батч-вложение' },
          USER,
        );

        const outcome = composeThoughtBatch(ndb, {
          ids: [a],
          op: 'delete',
          actorUserId: USER,
        });

        assert.equal(outcome.result.affected, 1);
        const attachmentEntries = (outcome.activity ?? []).filter(
          (entry) => entry.kind === 'attachment',
        );
        assert.deepEqual(
          attachmentEntries.map((entry) => ({
            action: entry.action,
            id: entry.attachment.id,
            title: entry.attachment.title,
          })),
          [{ action: 'deleted', id: att.id, title: 'Батч-вложение' }],
        );
      } finally {
        ndb.close();
      }
    });

    it('purgeTrash reports attachment deleted activity for a thought purged in base', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const att = createAttachment(
          ndb,
          'thought',
          a,
          { kind: 'url', url: 'https://example.com/trash-base', title: 'Корзинное вложение' },
          USER,
        );
        updateThought(ndb, a, { marked_for_deletion: true }, undefined, USER);

        const outcome = purgeTrash(ndb, undefined, USER);

        assert.equal(outcome.result.purged, 1);
        const attachmentEntries = (outcome.activity ?? []).filter(
          (entry) => entry.kind === 'attachment',
        );
        assert.deepEqual(
          attachmentEntries.map((entry) => ({
            action: entry.action,
            id: entry.attachment.id,
            title: entry.attachment.title,
          })),
          [{ action: 'deleted', id: att.id, title: 'Корзинное вложение' }],
        );
      } finally {
        ndb.close();
      }
    });

    it('deleteThought clears dangling icon and cover references to the removed attachment', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const u = seedThought(ndb, null, 'U');
        const att = createAttachment(ndb, 'thought', a, { kind: 'url', url: 'https://example.com/i' }, USER);
        // Висячие ссылки на чужое вложение (сырые данные — валидация владения
        // иконкой/обложкой 0.12.1 ещё в работе, задача 08869cfc).
        ndb.prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ?').run(att.id, u);
        const pub = createPublication(ndb, { title: 'P' }, USER);
        ndb
          .prepare('UPDATE publications SET cover_attachment_id = ? WHERE id = ?')
          .run(att.id, pub.id);

        deleteThought(ndb, a, undefined, USER);

        assert.equal(getAttachment(ndb, att.id), null);
        assert.equal(
          (ndb.prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ?').get(u) as {
            icon_attachment_id: string | null;
          }).icon_attachment_id,
          null,
        );
        assert.equal(
          (ndb.prepare('SELECT cover_attachment_id FROM publications WHERE id = ?').get(pub.id) as {
            cover_attachment_id: string | null;
          }).cover_attachment_id,
          null,
        );
      } finally {
        ndb.close();
      }
    });

    it('REST: удаление мысли-владельца в слое пишет attachment/deleted в журнал', async () => {
      const ctx = await buildRestContext();
      try {
        const layerRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Слой удаления мысли' },
        });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selectRes.statusCode, 200, selectRes.body);

        const created = await apiCreateThought(ctx, { title: 'Мысль с вложением' });
        assert.equal(created.statusCode, 201, JSON.stringify(created));
        const thoughtId = created.data.id as string;
        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments`,
          headers: authHeaders(ctx),
          payload: {
            kind: 'url',
            url: 'https://example.com/cascade',
            title: 'Вложение каскада',
          },
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(delRes.statusCode, 204, delRes.body);

        const getAtt = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(getAtt.statusCode, 404, getAtt.body);

        const activityRes = await ctx.app.inject({
          method: 'GET',
          url:
            `/api/v1/networks/${ctx.networkId}/activity` +
            `?entity_type=attachment&entity_id=${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(activityRes.statusCode, 200, activityRes.body);
        const rows = activityRes.json().data as ActivityRow[];
        assert.deepEqual(rows.map((row) => row.action), ['deleted', 'created']);
        assert.equal(rows[0]!.layer_id, layerId);
        assert.equal(rows[0]!.user_id, ctx.adminId);
        assert.equal(rows[0]!.entity_title, 'attachment "Вложение каскада"');

        const thoughtActivityRes = await ctx.app.inject({
          method: 'GET',
          url:
            `/api/v1/networks/${ctx.networkId}/activity` +
            `?entity_type=thought&entity_id=${thoughtId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(thoughtActivityRes.statusCode, 200, thoughtActivityRes.body);
        const thoughtRows = thoughtActivityRes.json().data as ActivityRow[];
        assert.deepEqual(thoughtRows.map((row) => row.action), ['deleted', 'created']);
        assert.equal(thoughtRows[0]!.layer_id, layerId);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: удаление мысли в сиблинг-слое не скрывает вложение с живым владением в L1 и не пишет attachment/deleted', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtA = (await apiCreateThought(ctx, { title: 'Сиблинг A' })).data.id as string;
        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtA}/attachments`,
          headers: authHeaders(ctx),
          payload: { kind: 'url', url: 'https://example.com/rest-sibling', title: 'Вложение сиблинга' },
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const l1Res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Сиблинг L1' },
        });
        assert.equal(l1Res.statusCode, 201, l1Res.body);
        const l1 = (l1Res.json().data as { id: string }).id;
        const selL1 = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${l1}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selL1.statusCode, 200, selL1.body);
        const thoughtB = (await apiCreateThought(ctx, { title: 'Сиблинг B' })).data.id as string;
        const ownerRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${attId}/owners`,
          headers: authHeaders(ctx),
          payload: { owner_type: 'thought', owner_ids: [thoughtB] },
        });
        assert.equal(ownerRes.statusCode, 200, ownerRes.body);

        const l2Res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers`,
          headers: authHeaders(ctx),
          payload: { title: 'Сиблинг L2', parent_id: BASE_LAYER_ID },
        });
        assert.equal(l2Res.statusCode, 201, l2Res.body);
        const l2 = (l2Res.json().data as { id: string }).id;
        const selL2 = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/layers/${l2}/select`,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(selL2.statusCode, 200, selL2.body);

        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtA}`,
          headers: authHeaders(ctx),
        });
        assert.equal(delRes.statusCode, 204, delRes.body);

        const getAtt = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(getAtt.statusCode, 200, 'вложение видно в L2 при живом владении в L1');

        const activityRes = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/activity?entity_type=attachment&entity_id=${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(activityRes.statusCode, 200, activityRes.body);
        const rows = activityRes.json().data as ActivityRow[];
        assert.equal(
          rows.some((row) => row.action === 'deleted'),
          false,
          'attachment/deleted в L2 не пишется при живом владении в L1',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: удаление мысли-владельца в основе физически удаляет вложение и пишет attachment/deleted', async () => {
      const ctx = await buildRestContext();
      try {
        const created = await apiCreateThought(ctx, { title: 'Мысль основы' });
        assert.equal(created.statusCode, 201, JSON.stringify(created));
        const thoughtId = created.data.id as string;
        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/attachments`,
          headers: authHeaders(ctx),
          payload: {
            kind: 'url',
            url: 'https://example.com/base-cascade',
            title: 'Вложение основы',
          },
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const delRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(delRes.statusCode, 204, delRes.body);

        const getAtt = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${ctx.networkId}/attachments/${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(getAtt.statusCode, 404, getAtt.body);
        assert.equal(
          (
            ctx.ndb.prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?').get(attId) as {
              n: number;
            }
          ).n,
          0,
        );

        const activityRes = await ctx.app.inject({
          method: 'GET',
          url:
            `/api/v1/networks/${ctx.networkId}/activity` +
            `?entity_type=attachment&entity_id=${attId}`,
          headers: authHeaders(ctx),
        });
        assert.equal(activityRes.statusCode, 200, activityRes.body);
        const rows = activityRes.json().data as ActivityRow[];
        assert.deepEqual(rows.map((row) => row.action), ['deleted', 'created']);
        assert.equal(rows[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(rows[0]!.user_id, ctx.adminId);
        assert.equal(rows[0]!.entity_title, 'attachment "Вложение основы"');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('purgePublication keeps a cover attachment shared with another owner', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-cleanup-pub-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'cleanup-pub', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb, null, 'T');
        const pub = createPublication(ndb, { title: 'P' }, USER);
        const file = createAttachmentFile(
          ndb,
          'publication',
          pub.id,
          { title: 'cover.png', mime_type: 'image/png', data_base64: Buffer.from('png').toString('base64') },
          USER,
        );
        addOwners(ndb, file.id, 'thought', [t], USER);
        ndb
          .prepare('UPDATE publications SET cover_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(file.id, pub.id, BASE_LAYER_ID);

        purgePublication(ndb, pub.id);

        // Владение публикации снято, но общее вложение и файл живы у владельца T.
        assert.equal(hasOwnership(ndb, file.id, 'publication', pub.id), false);
        assert.notEqual(getAttachment(ndb, file.id), null);
        assert.ok(file.file_path !== null && existsSync(file.file_path));
        assert.deepEqual(
          listAttachments(ndb, 'thought', t).map((x) => x.id),
          [file.id],
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  },
);

async function restApi(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  payload?: Record<string, unknown>,
) {
  return ctx.app.inject({
    method,
    url: `/api/v1/networks/${ctx.networkId}${path}`,
    headers: authHeaders(ctx),
    ...(payload === undefined ? {} : { payload }),
  });
}

async function restEntityActivity(
  ctx: RestTestContext,
  entityType: string,
  entityId: string,
): Promise<ActivityRow[]> {
  const res = await restApi(
    ctx,
    'GET',
    `/activity?entity_type=${entityType}&entity_id=${entityId}&limit=200`,
  );
  assert.equal(res.statusCode, 200, res.body);
  return res.json().data as ActivityRow[];
}

/** Каскадная запись attachment/deleted из массива записей исхода записи. */
function deletedAttachmentEntries(
  activity: readonly unknown[] | undefined,
): Array<{ action: string; attachment: unknown }> {
  return (activity ?? []).flatMap((entry) => {
    const e = entry as {
      kind?: string;
      action?: string;
      attachment?: unknown;
    };
    return e.kind === 'attachment'
      ? [{ action: e.action as string, attachment: e.attachment }]
      : [];
  });
}

describe(
  'журнал активности: остаточные ветки скрытия/удаления владельцев (c997ddc7)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    it('removeLinkTargets в основе возвращает снимок удалённого вложения связи', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          {
            kind: 'url',
            url: 'https://example.com/link-removal-base',
            title: 'Вложение снятия основы',
          },
          USER,
        );

        const removals = removeLinkTargets(ndb, link.id, USER);

        assert.equal(removals.length, 1);
        assert.equal(removals[0]!.action, 'deleted');
        assert.deepEqual(removals[0]!.deleted_attachments, [
          {
            id: att.id,
            title: 'Вложение снятия основы',
            url: 'https://example.com/link-removal-base',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('removeLinkTargets в слое для свежей связи возвращает снимок вложения', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          {
            kind: 'url',
            url: 'https://example.com/link-removal-layer',
            title: 'Вложение снятия слоя',
          },
          USER,
        );

        const removals = removeLinkTargets(ndb, link.id, USER);

        assert.equal(removals.length, 1);
        assert.equal(removals[0]!.action, 'deleted');
        assert.deepEqual(removals[0]!.deleted_attachments, [
          {
            id: att.id,
            title: 'Вложение снятия слоя',
            url: 'https://example.com/link-removal-layer',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('deleteLink в основе возвращает снимок удалённого вложения связи', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/delete-link-base', title: 'Вложение deleteLink' },
          USER,
        );

        const deleted = deleteLink(ndb, link.id, undefined, USER);

        assert.deepEqual(deleted, [
          {
            id: att.id,
            title: 'Вложение deleteLink',
            url: 'https://example.com/delete-link-base',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('deleteLink в слое при живом владении основы не скрывает вложение связи и не возвращает снимок', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/delete-link-layer', title: 'Вложение слоя' },
          USER,
        );
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);

        const deleted = deleteLink(ndb, link.id, undefined, USER);

        // Владение связи в основе живо (в слое — надгробие), вложение видно в слое.
        assert.deepEqual(deleted, []);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'link', link.id), false);
        ndb.useLayer(BASE_LAYER_ID);
        assert.notEqual(getAttachment(ndb, att.id), null);
        assert.equal(hasOwnership(ndb, att.id, 'link', link.id), true);
      } finally {
        ndb.close();
      }
    });

    it('deleteLink в слое скрывает вложение связи и возвращает снимок, когда последнее живое владение — в слое', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/delete-link-layer', title: 'Вложение слоя' },
          USER,
        );

        const deleted = deleteLink(ndb, link.id, undefined, USER);

        assert.deepEqual(deleted, [
          {
            id: att.id,
            title: 'Вложение слоя',
            url: 'https://example.com/delete-link-layer',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('purgeTrash в слое для помеченной свежей связи отдаёт attachment/deleted', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const layerId = seedLayerId(ndb);
        ndb.useLayer(layerId);
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/trash-link-layer', title: 'Корзинная связь слоя' },
          USER,
        );
        updateLink(ndb, link.id, { marked_for_deletion: true }, undefined, USER);

        const outcome = purgeTrash(ndb, undefined, USER);

        assert.equal(outcome.result.purged, 1);
        assert.deepEqual(deletedAttachmentEntries(outcome.activity), [
          {
            action: 'deleted',
            attachment: {
              id: att.id,
              title: 'Корзинная связь слоя',
              url: 'https://example.com/trash-link-layer',
              file_path: null,
            },
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('purgeTrash в основе для помеченной связи отдаёт attachment/deleted', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/trash-link-base', title: 'Корзинная связь' },
          USER,
        );
        updateLink(ndb, link.id, { marked_for_deletion: true }, undefined, USER);

        const outcome = purgeTrash(ndb, undefined, USER);

        assert.deepEqual(deletedAttachmentEntries(outcome.activity), [
          {
            action: 'deleted',
            attachment: {
              id: att.id,
              title: 'Корзинная связь',
              url: 'https://example.com/trash-link-base',
              file_path: null,
            },
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('purgeTrash в основе для помеченной публикации отдаёт attachment/deleted', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const pub = createPublication(ndb, { title: 'Публикация корзины' }, USER);
        const att = createAttachment(
          ndb,
          'publication',
          pub.id,
          {
            kind: 'url',
            url: 'https://example.com/trash-publication',
            title: 'Вложение корзины публикации',
          },
          USER,
        );
        trashPublication(ndb, pub.id, USER);

        const outcome = purgeTrash(ndb, undefined, USER);

        assert.deepEqual(deletedAttachmentEntries(outcome.activity), [
          {
            action: 'deleted',
            attachment: {
              id: att.id,
              title: 'Вложение корзины публикации',
              url: 'https://example.com/trash-publication',
              file_path: null,
            },
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('purgePublication возвращает снимок вложения последнего владельца', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const pub = createPublication(ndb, { title: 'Публикация' }, USER);
        const att = createAttachment(
          ndb,
          'publication',
          pub.id,
          { kind: 'url', url: 'https://example.com/publication-purge', title: 'Вложение публикации' },
          USER,
        );

        const deleted = purgePublication(ndb, pub.id, USER);

        assert.deepEqual(deleted, [
          {
            id: att.id,
            title: 'Вложение публикации',
            url: 'https://example.com/publication-purge',
            file_path: null,
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('composeThoughtBatch unlink_from_focus пишет attachment/deleted по снятой связи', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/batch-unlink', title: 'Вложение отвязки' },
          USER,
        );

        const outcome = composeThoughtBatch(ndb, {
          actorUserId: USER,
          ids: [b],
          op: 'unlink_from_focus',
          focus: { direction: 'child', focus_thought_id: a, link_type_id: null },
        });

        assert.deepEqual(deletedAttachmentEntries(outcome.activity), [
          {
            action: 'deleted',
            attachment: {
              id: att.id,
              title: 'Вложение отвязки',
              url: 'https://example.com/batch-unlink',
              file_path: null,
            },
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('applyBulkThoughtOp unlink_parents пишет attachment/deleted по снятой связи', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, null, 'A');
        const b = seedThought(ndb, null, 'B');
        const link = createLink(ndb, { source_id: a, target_id: b }, USER);
        const att = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.com/bulk-unlink', title: 'Вложение bulk' },
          USER,
        );

        const outcome = applyBulkThoughtOp(ndb, USER, [b], 'unlink_parents', {
          parent_ids: [a],
        });

        assert.deepEqual(deletedAttachmentEntries(outcome.activity), [
          {
            action: 'deleted',
            attachment: {
              id: att.id,
              title: 'Вложение bulk',
              url: 'https://example.com/bulk-unlink',
              file_path: null,
            },
          },
        ]);
        assert.equal(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
      }
    });

    it('REST: DELETE /publications/{id} пишет attachment/deleted', async () => {
      const ctx = await buildRestContext();
      try {
        const pubRes = await restApi(ctx, 'POST', '/publications', { title: 'Публикация REST' });
        assert.equal(pubRes.statusCode, 201, pubRes.body);
        const pubId = (pubRes.json().data as { id: string }).id;
        const attachRes = await restApi(ctx, 'POST', `/publications/${pubId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/publication-rest-delete',
          title: 'Вложение публикации REST',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const delRes = await restApi(ctx, 'DELETE', `/publications/${pubId}`);
        assert.equal(delRes.statusCode, 204, delRes.body);

        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(rows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(rows[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(rows[0]!.user_id, ctx.adminId);
        assert.equal(rows[0]!.entity_title, 'attachment "Вложение публикации REST"');
        const gone = await restApi(ctx, 'GET', `/attachments/${attId}`);
        assert.equal(gone.statusCode, 404, gone.body);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: PATCH /thoughts/{id} со сменой parent_id в слое не скрывает вложение при живом владении основы', async () => {
      const ctx = await buildRestContext();
      try {
        const oldParent = (await apiCreateThought(ctx, { title: 'Старый родитель' })).data.id as string;
        const newParent = (await apiCreateThought(ctx, { title: 'Новый родитель' })).data.id as string;
        const child = (await apiCreateThought(ctx, { title: 'Ребёнок' })).data.id as string;
        const link = createLink(
          ctx.ndb,
          { source_id: oldParent, target_id: child },
          ctx.adminId,
        );
        const attachRes = await restApi(ctx, 'POST', `/links/${link.id}/attachments`, {
          kind: 'url',
          url: 'https://example.com/reparent-attachment',
          title: 'Вложение старого родителя',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой переноса' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await restApi(ctx, 'POST', `/layers/${layerId}/select`, {});
        assert.equal(selectRes.statusCode, 200, selectRes.body);

        const patchRes = await restApi(ctx, 'PATCH', `/thoughts/${child}`, {
          parent_id: newParent,
        });
        assert.equal(patchRes.statusCode, 200, patchRes.body);

        // Владение связи в основе живо — вложение не скрыто и deleted не пишется.
        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(rows.map((r) => r.action), ['created']);
        const still = await restApi(ctx, 'GET', `/attachments/${attId}`);
        assert.equal(still.statusCode, 200, still.body);
        assert.notEqual(getAttachment(ctx.ndb, attId), null);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: PATCH /thoughts/{id} со сменой parent_id в слое пишет attachment/deleted, когда владение в слое', async () => {
      const ctx = await buildRestContext();
      try {
        const oldParent = (await apiCreateThought(ctx, { title: 'Старый родитель' })).data.id as string;
        const newParent = (await apiCreateThought(ctx, { title: 'Новый родитель' })).data.id as string;
        const child = (await apiCreateThought(ctx, { title: 'Ребёнок' })).data.id as string;
        const link = createLink(
          ctx.ndb,
          { source_id: oldParent, target_id: child },
          ctx.adminId,
        );

        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой переноса' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        const selectRes = await restApi(ctx, 'POST', `/layers/${layerId}/select`, {});
        assert.equal(selectRes.statusCode, 200, selectRes.body);

        const attachRes = await restApi(ctx, 'POST', `/links/${link.id}/attachments`, {
          kind: 'url',
          url: 'https://example.com/reparent-attachment-layer',
          title: 'Вложение старого родителя',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const patchRes = await restApi(ctx, 'PATCH', `/thoughts/${child}`, {
          parent_id: newParent,
        });
        assert.equal(patchRes.statusCode, 200, patchRes.body);

        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(rows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(rows[0]!.layer_id, layerId);
        assert.equal(rows[0]!.user_id, ctx.adminId);
        assert.equal(rows[0]!.entity_title, 'attachment "Вложение старого родителя"');
        const hidden = await restApi(ctx, 'GET', `/attachments/${attId}`);
        assert.equal(hidden.statusCode, 404, hidden.body);
        assert.equal(getAttachment(ctx.ndb, attId), null);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: PUT и DELETE свойства-связи пишут attachment/deleted снятых связей', async () => {
      const ctx = await buildRestContext();
      try {
        const propRes = await restApi(ctx, 'POST', '/properties', {
          name: 'target-prop',
          value_type: 'link',
          name_forward: 'target-prop',
          name_reverse: 'target-reverse',
        });
        assert.equal(propRes.statusCode, 201, propRes.body);
        const propName = 'target-prop';
        const a = (await apiCreateThought(ctx, { title: 'Владелец свойства' })).data.id as string;
        const b = (await apiCreateThought(ctx, { title: 'Цель первая' })).data.id as string;
        const c = (await apiCreateThought(ctx, { title: 'Цель вторая' })).data.id as string;
        const putPath = `/thoughts/${a}/properties/${encodeURIComponent(propName)}`;

        const put1 = await restApi(ctx, 'PUT', putPath, { value: b });
        assert.equal(put1.statusCode, 200, put1.body);
        const link1Row = ctx.ndb
          .prepare(
            `SELECT id FROM links WHERE deleted = 0 AND
               ((source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?))
             LIMIT 1`,
          )
          .get(a, b, b, a) as { id: string };
        const att1Res = await restApi(ctx, 'POST', `/links/${link1Row.id}/attachments`, {
          kind: 'url',
          url: 'https://example.com/property-put-removal',
          title: 'Вложение замены цели',
        });
        assert.equal(att1Res.statusCode, 201, att1Res.body);
        const att1Id = (att1Res.json().data as { id: string }).id;

        const put2 = await restApi(ctx, 'PUT', putPath, { value: c });
        assert.equal(put2.statusCode, 200, put2.body);
        const rows1 = await restEntityActivity(ctx, 'attachment', att1Id);
        assert.deepEqual(rows1.map((r) => r.action), ['deleted', 'created']);
        assert.equal(rows1[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(rows1[0]!.user_id, ctx.adminId);
        assert.equal((await restApi(ctx, 'GET', `/attachments/${att1Id}`)).statusCode, 404);

        const link2Row = ctx.ndb
          .prepare(
            `SELECT id FROM links WHERE deleted = 0 AND
               ((source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?))
             LIMIT 1`,
          )
          .get(a, c, c, a) as { id: string };
        const att2Res = await restApi(ctx, 'POST', `/links/${link2Row.id}/attachments`, {
          kind: 'url',
          url: 'https://example.com/property-delete-removal',
          title: 'Вложение удаления цели',
        });
        assert.equal(att2Res.statusCode, 201, att2Res.body);
        const att2Id = (att2Res.json().data as { id: string }).id;

        const del = await restApi(ctx, 'DELETE', putPath);
        assert.equal(del.statusCode, 204, del.body);
        const rows2 = await restEntityActivity(ctx, 'attachment', att2Id);
        assert.deepEqual(rows2.map((r) => r.action), ['deleted', 'created']);
        assert.equal(rows2[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(rows2[0]!.user_id, ctx.adminId);
        assert.equal((await restApi(ctx, 'GET', `/attachments/${att2Id}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: перенос связи в слое сохраняет вложение и не пишет attachment/deleted', async () => {
      const ctx = await buildRestContext();
      try {
        const a = (await apiCreateThought(ctx, { title: 'A' })).data.id as string;
        const b = (await apiCreateThought(ctx, { title: 'B' })).data.id as string;
        const c = (await apiCreateThought(ctx, { title: 'C' })).data.id as string;
        const link = createLink(ctx.ndb, { source_id: a, target_id: b }, ctx.adminId);
        const attachRes = await restApi(ctx, 'POST', `/links/${link.id}/attachments`, {
          kind: 'url',
          url: 'https://example.com/link-transfer',
          title: 'Вложение переноса',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой переноса связи' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );

        const patchRes = await restApi(ctx, 'PATCH', `/links/${link.id}`, {
          source_id: c,
          target_id: b,
        });
        assert.equal(patchRes.statusCode, 200, patchRes.body);
        const newLinkId = (patchRes.json().data as { id: string }).id;
        assert.notEqual(newLinkId, link.id);

        const still = await restApi(ctx, 'GET', `/attachments/${attId}`);
        assert.equal(still.statusCode, 200, still.body);
        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(rows.map((r) => r.action), ['created']);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: авто-очистка корзины при DELETE слоя пишет thought/deleted и attachment/deleted основы', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль под авто-очисткой' })).data
          .id as string;
        const attachRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/layer-delete-autopurge',
          title: 'Вложение авто-очистки удаления',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { marked_for_deletion: true }))
            .statusCode,
          200,
        );
        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой удаления' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { icon: '🧪' })).statusCode,
          200,
        );

        const delRes = await restApi(ctx, 'DELETE', `/layers/${layerId}`);
        assert.equal(delRes.statusCode, 200, delRes.body);

        const attRows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(attRows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(attRows[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(attRows[0]!.user_id, ctx.adminId);
        assert.equal(
          attRows[0]!.entity_title,
          'attachment "Вложение авто-очистки удаления"',
        );
        const thoughtRows = await restEntityActivity(ctx, 'thought', thoughtId);
        const deletedThought = thoughtRows.filter((r) => r.action === 'deleted');
        assert.equal(deletedThought.length, 1);
        assert.equal(deletedThought[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(deletedThought[0]!.user_id, ctx.adminId);
        assert.equal((await restApi(ctx, 'GET', `/thoughts/${thoughtId}`)).statusCode, 404);
        assert.equal((await restApi(ctx, 'GET', `/attachments/${attId}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: авто-очистка корзины при DELETE вложенного слоя пишет deleted основы и переживает удаление родителя', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль под вложенным слоем' })).data
          .id as string;
        const attachRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/nested-layer-delete-autopurge',
          title: 'Вложение вложенного слоя',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { marked_for_deletion: true }))
            .statusCode,
          200,
        );

        const l1Res = await restApi(ctx, 'POST', '/layers', { title: 'Родитель L1' });
        assert.equal(l1Res.statusCode, 201, l1Res.body);
        const l1 = (l1Res.json().data as { id: string }).id;
        assert.equal((await restApi(ctx, 'POST', `/layers/${l1}/select`, {})).statusCode, 200);
        const l2Res = await restApi(ctx, 'POST', '/layers', {
          title: 'Вложенный L2',
          parent_id: l1,
        });
        assert.equal(l2Res.statusCode, 201, l2Res.body);
        const l2 = (l2Res.json().data as { id: string }).id;
        assert.equal((await restApi(ctx, 'POST', `/layers/${l2}/select`, {})).statusCode, 200);
        // Тень в L2 копирует пометку основы: в сырой таблице две marked-строки.
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { icon: '🧪' })).statusCode,
          200,
        );

        const delL2 = await restApi(ctx, 'DELETE', `/layers/${l2}`);
        assert.equal(delL2.statusCode, 200, delL2.body);

        // layer/deleted сохраняет слой перепривязки сессий — рабочего родителя L1.
        const layerDeleted = (await restEntityActivity(ctx, 'layer', l2)).find(
          (r) => r.action === 'deleted',
        );
        assert.ok(layerDeleted !== undefined, 'layer/deleted записан');
        assert.equal(layerDeleted.layer_id, l1, 'layer/deleted — в слой L1');

        const attAfterL2 = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(attAfterL2.map((r) => r.action), ['deleted', 'created']);
        assert.equal(
          attAfterL2[0]!.layer_id,
          BASE_LAYER_ID,
          'attachment/deleted — в основу, а не в L1',
        );
        const thoughtAfterL2 = (await restEntityActivity(ctx, 'thought', thoughtId)).filter(
          (r) => r.action === 'deleted',
        );
        assert.equal(thoughtAfterL2.length, 1, 'thought/deleted — одна запись');
        assert.equal(
          thoughtAfterL2[0]!.layer_id,
          BASE_LAYER_ID,
          'thought/deleted — в основу, а не в L1',
        );

        // DELETE родителя без слияния вычищает журнал по subtree(L1): записи
        // основы о физически удалённых жертвах обязаны пережить его.
        const delL1 = await restApi(ctx, 'DELETE', `/layers/${l1}`);
        assert.equal(delL1.statusCode, 200, delL1.body);
        const attAfterL1 = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(attAfterL1.map((r) => r.action), ['deleted', 'created']);
        assert.equal(attAfterL1[0]!.layer_id, BASE_LAYER_ID);
        const thoughtAfterL1 = (await restEntityActivity(ctx, 'thought', thoughtId)).filter(
          (r) => r.action === 'deleted',
        );
        assert.equal(thoughtAfterL1.length, 1);
        assert.equal(thoughtAfterL1[0]!.layer_id, BASE_LAYER_ID);
        assert.equal((await restApi(ctx, 'GET', `/thoughts/${thoughtId}`)).statusCode, 404);
        assert.equal((await restApi(ctx, 'GET', `/attachments/${attId}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказ слоя пишет attachment/deleted физически удалённого вложения слоя (0f3600f7)', async () => {
      const ctx = await buildRestContext();
      try {
        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой отказа' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        const thoughtId = (await apiCreateThought(ctx, { title: 'Отказываемая мысль' })).data
          .id as string;
        const attachRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/layer-discard-attachment',
          title: 'Вложение отказа слоя',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;
        const before = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(before.map((r) => r.action), ['created']);
        assert.equal(before[0]!.layer_id, layerId);

        const discardRes = await restApi(ctx, 'POST', `/layers/${layerId}/discard`, {
          thought_id: thoughtId,
        });
        assert.equal(discardRes.statusCode, 200, discardRes.body);
        // Служебный список снимков не попадает в ответ операции.
        assert.equal(
          Object.hasOwn(discardRes.json().data as object, 'deleted_attachments'),
          false,
          'ответ discard не несёт deleted_attachments',
        );

        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(rows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(rows[0]!.layer_id, layerId, 'attachment/deleted — в слой отказа');
        assert.equal(rows[0]!.user_id, ctx.adminId);
        assert.equal(rows[0]!.entity_title, 'attachment "Вложение отказа слоя"');
        assert.equal((await restApi(ctx, 'GET', `/attachments/${attId}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказ слоя не пишет attachment/deleted вложению с живой строкой в основе (0f3600f7)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль с вложением основы' })).data
          .id as string;
        const attachRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/base-attachment-discard-shadow',
          title: 'Вложение основы',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;

        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой правки вложения' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        const patchAtt = await restApi(ctx, 'PATCH', `/attachments/${attId}`, {
          title: 'Вложение основы (слой)',
        });
        assert.equal(patchAtt.statusCode, 200, patchAtt.body);

        const discardRes = await restApi(ctx, 'POST', `/layers/${layerId}/discard`, {
          thought_id: thoughtId,
        });
        assert.equal(discardRes.statusCode, 200, discardRes.body);

        const rows = await restEntityActivity(ctx, 'attachment', attId);
        assert.equal(
          rows.some((r) => r.action === 'deleted'),
          false,
          'attachment/deleted не пишется: живая строка в основе осталась',
        );
        const after = await restApi(ctx, 'GET', `/attachments/${attId}`);
        assert.equal(after.statusCode, 200, after.body);
        assert.equal((after.json().data as { title: string }).title, 'Вложение основы');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказ слоя пишет thought/deleted, link/deleted и comment/deleted удалённых сущностей слоя (ef36e23a)', async () => {
      const ctx = await buildRestContext();
      try {
        const baseThoughtId = (await apiCreateThought(ctx, { title: 'Мысль основы для отказа' }))
          .data.id as string;
        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой отказа мысли' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        const created = await apiCreateThought(ctx, {
          title: 'Отказываемая мысль REST',
          create_link: { direction: 'parent', target_thought_id: baseThoughtId },
        });
        assert.equal(created.statusCode, 201, JSON.stringify(created));
        const thoughtId = created.data.id as string;
        const commentRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/comments`, {
          kind: 'permanent',
          body_md: 'Комментарий отказываемой мысли',
        });
        assert.equal(commentRes.statusCode, 201, commentRes.body);
        const commentId = (commentRes.json().data as { id: string }).id;
        const linksRes = await restApi(ctx, 'GET', `/thoughts/${thoughtId}/links?group=type`);
        assert.equal(linksRes.statusCode, 200, linksRes.body);
        const grouped = linksRes.json().data as {
          untyped_parents: Array<{ link: { id: string } }>;
        };
        const linkId = grouped.untyped_parents[0]?.link.id;
        assert.ok(linkId !== undefined, 'связь с основой создана в слое');
        assert.equal(
          (await restEntityActivity(ctx, 'thought', thoughtId)).map((r) => r.action).includes('created'),
          true,
          'мысль создана в слое',
        );

        const discardRes = await restApi(ctx, 'POST', `/layers/${layerId}/discard`, {
          thought_id: thoughtId,
        });
        assert.equal(discardRes.statusCode, 200, discardRes.body);
        const discardData = discardRes.json().data as Record<string, unknown>;
        for (const key of ['deleted_thoughts', 'deleted_links', 'deleted_comments']) {
          assert.equal(
            Object.hasOwn(discardData, key),
            false,
            `ответ discard не несёт служебный список ${key}`,
          );
        }

        const thoughtRows = await restEntityActivity(ctx, 'thought', thoughtId);
        assert.deepEqual(thoughtRows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(thoughtRows[0]!.layer_id, layerId, 'thought/deleted — в слой отказа');
        assert.equal(thoughtRows[0]!.user_id, ctx.adminId);
        assert.equal(thoughtRows[0]!.entity_title, 'thought without type, "Отказываемая мысль REST"');
        assert.equal((await restApi(ctx, 'GET', `/thoughts/${thoughtId}`)).statusCode, 404);

        const commentRows = await restEntityActivity(ctx, 'comment', commentId);
        assert.deepEqual(commentRows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(commentRows[0]!.layer_id, layerId, 'comment/deleted — в слой отказа');
        assert.equal(commentRows[0]!.user_id, ctx.adminId);
        assert.equal(commentRows[0]!.entity_title, 'comment on thought "Комментарий отказываемой мысли"');

        const linkRows = await restEntityActivity(ctx, 'link', linkId);
        assert.deepEqual(linkRows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(linkRows[0]!.layer_id, layerId, 'link/deleted — в слой отказа');
        assert.equal(linkRows[0]!.user_id, ctx.adminId);
        assert.equal(linkRows[0]!.entity_title, `link ${baseThoughtId} → ${thoughtId}`);
        assert.equal((await restApi(ctx, 'GET', `/links/${linkId}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: отказ слоя не пишет thought/deleted мысли, возвращённой к основе (ef36e23a)', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль основы с правкой' })).data
          .id as string;

        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой правки мысли' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { title: 'Мысль основы (слой)' }))
            .statusCode,
          200,
        );

        const discardRes = await restApi(ctx, 'POST', `/layers/${layerId}/discard`, {
          thought_id: thoughtId,
        });
        assert.equal(discardRes.statusCode, 200, discardRes.body);

        const rows = await restEntityActivity(ctx, 'thought', thoughtId);
        assert.equal(
          rows.some((r) => r.action === 'deleted'),
          false,
          'thought/deleted не пишется: мысль осталась в основе',
        );
        const after = await restApi(ctx, 'GET', `/thoughts/${thoughtId}`);
        assert.equal(after.statusCode, 200, after.body);
        assert.equal((after.json().data as { title: string }).title, 'Мысль основы с правкой');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('REST: авто-очистка корзины при слиянии слоя пишет thought/deleted и attachment/deleted основы', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = (await apiCreateThought(ctx, { title: 'Мысль под слиянием' })).data
          .id as string;
        const attachRes = await restApi(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
          kind: 'url',
          url: 'https://example.com/layer-merge-autopurge',
          title: 'Вложение авто-очистки слияния',
        });
        assert.equal(attachRes.statusCode, 201, attachRes.body);
        const attId = (attachRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { marked_for_deletion: true }))
            .statusCode,
          200,
        );
        const layerRes = await restApi(ctx, 'POST', '/layers', { title: 'Слой слияния' });
        assert.equal(layerRes.statusCode, 201, layerRes.body);
        const layerId = (layerRes.json().data as { id: string }).id;
        assert.equal(
          (await restApi(ctx, 'POST', `/layers/${layerId}/select`, {})).statusCode,
          200,
        );
        assert.equal(
          (await restApi(ctx, 'PATCH', `/thoughts/${thoughtId}`, { icon: '🧪' })).statusCode,
          200,
        );

        const mergeRes = await restApi(ctx, 'POST', `/layers/${layerId}/merge`, {});
        assert.equal(mergeRes.statusCode, 200, mergeRes.body);

        const attRows = await restEntityActivity(ctx, 'attachment', attId);
        assert.deepEqual(attRows.map((r) => r.action), ['deleted', 'created']);
        assert.equal(attRows[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(attRows[0]!.user_id, ctx.adminId);
        assert.equal(
          attRows[0]!.entity_title,
          'attachment "Вложение авто-очистки слияния"',
        );
        const thoughtRows = await restEntityActivity(ctx, 'thought', thoughtId);
        const deletedThought = thoughtRows.filter((r) => r.action === 'deleted');
        assert.equal(deletedThought.length, 1);
        assert.equal(deletedThought[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(deletedThought[0]!.user_id, ctx.adminId);
        assert.equal((await restApi(ctx, 'GET', `/thoughts/${thoughtId}`)).statusCode, 404);
        assert.equal((await restApi(ctx, 'GET', `/attachments/${attId}`)).statusCode, 404);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
