/**
 * Регресс ошибки 193130e5: `meta.attachments_count` карточки мысли считается
 * по владениям `attachment_owners` (источник истины, ADR 9f90b010), а не по
 * legacy-зеркалу первичного владельца `attachments.owner_type/owner_id`.
 *
 * Сценарий из карточки: файл уже есть у другой мысли, вложение переиспользовано
 * дедупликацией по хешу (у строки несколько владельцев, legacy-зеркало хранит
 * только первичного), — у второго владельца счётчик был 0, хотя вкладка
 * «Вложения» (`listAttachments`) его показывает.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { createInMemoryNetworkDb, NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { materializeTombstone } from '../src/db/layer-write.js';
import { runMigrations } from '../src/db/migrator.js';
import {
  addOwners,
  createAttachment,
  createAttachmentFileResult,
  listAttachments,
  removeOwner,
} from '../src/domain/attachment-service.js';
import { getThoughtMeta, toCompactThoughtMeta } from '../src/domain/thought-meta.js';
import { networkMigrationsDir } from '../src/paths.js';

const USER = 'user-1';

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

/** Seed a thought directly so the polymorphic owner exists. */
function seedThought(ndb: NetworkDb, title = 'Seed'): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, 1, 0, 0, 1, '2024-01-01T00:00:00Z', 'u', '2024-01-01T00:00:00Z', 'u')`,
    )
    .run(id, title, title.toLowerCase());
  return id;
}

describe('thought meta: счётчик вложений по владениям (193130e5)', { skip: !nativeAvailable() }, () => {
  it('дедупликация: совладелец файла видит attachments_count = 1 (как listAttachments)', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-meta-att-count-'));
    const db = new DatabaseConstructor(':memory:');
    db.pragma('foreign_keys = ON');
    registerMigrationHelpers(db);
    runMigrations(db, networkMigrationsDir());
    const ndb = new NetworkDb(db, 'meta-att-count', path.join(tmp, 'data.db'));
    try {
      const t1 = seedThought(ndb, 'Первичный владелец');
      const t2 = seedThought(ndb, 'Совладелец');
      const b64 = Buffer.from('shared-dedup-bytes').toString('base64');
      const first = createAttachmentFileResult(
        ndb,
        'thought',
        t1,
        { title: 'фото', mime_type: 'image/png', data_base64: b64 },
        USER,
      );
      assert.equal(first.reused, false);
      const second = createAttachmentFileResult(
        ndb,
        'thought',
        t2,
        { title: 'фото', mime_type: 'image/png', data_base64: b64 },
        USER,
      );
      assert.equal(second.reused, true);
      assert.equal(second.attachment.id, first.attachment.id);

      // Legacy-зеркало указывает только на первичного владельца.
      const mirrorOwner = (
        ndb
          .prepare('SELECT owner_id FROM attachments WHERE id = ?')
          .get(first.attachment.id) as { owner_id: string }
      ).owner_id;
      assert.equal(mirrorOwner, t1);

      for (const thought of [t1, t2]) {
        const listed = listAttachments(ndb, 'thought', thought);
        assert.equal(listed.length, 1, 'вкладка «Вложения» показывает вложение');
        const meta = getThoughtMeta(ndb, thought);
        assert.equal(meta.attachments_count, listed.length, 'meta.attachments_count = listAttachments');
        assert.equal(meta.attachments_count, 1);
        assert.equal(toCompactThoughtMeta(meta).attachments_count, 1);
      }
    } finally {
      ndb.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('слой: надгробие вложения в слое скрывает его и из счётчика (JOIN attachments_v), и из вкладки', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const t1 = seedThought(ndb, 'Владелец');
      const a = createAttachment(
        ndb,
        'thought',
        t1,
        { kind: 'url', url: 'https://e.com/doc', title: 'Doc' },
        USER,
      );
      assert.equal(getThoughtMeta(ndb, t1).attachments_count, 1);
      assert.equal(listAttachments(ndb, 'thought', t1).length, 1);

      const layerId = 'layer-tombstone-att';
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO layers (id, parent_id, title, is_service, is_base, depth,
                               created_by, created_at, last_activity_at)
           VALUES (?, ?, 'Слой', 0, 0, 1, 'u', ?, ?)`,
        )
        .run(layerId, BASE_LAYER_ID, now, now);
      ndb.useLayer(layerId);
      // В слое вложение удалено (надгробие), владение в основе осталось видно
      // по цепочке: без JOIN `attachments_v` счётчик посчитал бы владение,
      // хотя ни вкладка, ни карточка вложения не показывают.
      assert.equal(materializeTombstone(ndb, 'attachments', a.id), true);
      assert.equal(listAttachments(ndb, 'thought', t1).length, 0, 'вкладка пуста в слое');
      assert.equal(
        getThoughtMeta(ndb, t1).attachments_count,
        0,
        'счётчик карточки в слое = вкладке (0)',
      );

      ndb.useLayer(BASE_LAYER_ID);
      assert.equal(getThoughtMeta(ndb, t1).attachments_count, 1, 'в основе вложение живо');
    } finally {
      ndb.close();
    }
  });

  it('addOwners/removeOwner: счётчик следует за живыми владениями и совпадает с вкладкой', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const t1 = seedThought(ndb, 'Владелец');
      const t2 = seedThought(ndb, 'Совладелец');
      const t3 = seedThought(ndb, 'Посторонний');
      const a = createAttachment(
        ndb,
        'thought',
        t1,
        { kind: 'url', url: 'https://e.com/doc', title: 'Doc' },
        USER,
      );

      assert.equal(getThoughtMeta(ndb, t1).attachments_count, 1);
      assert.equal(getThoughtMeta(ndb, t2).attachments_count, 0);
      assert.equal(getThoughtMeta(ndb, t3).attachments_count, 0);

      addOwners(ndb, a.id, 'thought', [t2], USER);
      assert.equal(getThoughtMeta(ndb, t2).attachments_count, 1);
      assert.equal(
        getThoughtMeta(ndb, t2).attachments_count,
        listAttachments(ndb, 'thought', t2).length,
      );
      assert.equal(getThoughtMeta(ndb, t3).attachments_count, 0);

      removeOwner(ndb, a.id, 'thought', t2);
      assert.equal(getThoughtMeta(ndb, t2).attachments_count, 0);
      assert.equal(getThoughtMeta(ndb, t1).attachments_count, 1);
    } finally {
      ndb.close();
    }
  });
});
