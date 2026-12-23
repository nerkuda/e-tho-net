/**
 * Регресс ошибки 6ff63265 (остаток класса 193130e5): счётчики и отборы
 * вложений в `query-service` считают по владениям `attachment_owners`
 * (источник истины, ADR 9f90b010), а не по legacy-колонкам первичного
 * владельца `attachments_v.owner_type/owner_id`.
 *
 * Сценарий из карточки: файл уже есть у мысли A, вложение мысли B получено
 * дедупликацией по хешу (legacy-зеркало указывает только на A). Отбор
 * «есть вложения» и предикат количества по коллекции «Вложения» должны
 * видеть обе мысли — ровно как вкладка «Вложения» (`listAttachments`).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { FILTER_AST_VERSION, type FilterAst, type FilterAstNode } from '@etn/shared';

import { createInMemoryNetworkDb, NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { networkMigrationsDir } from '../src/paths.js';
import {
  addOwners,
  createAttachmentFileResult,
  createAttachment,
  listAttachments,
  removeOwner,
} from '../src/domain/attachment-service.js';
import {
  queryThoughts,
  type ThoughtQueryRequest as CanonicalQueryRequest,
} from '../src/domain/query-service.js';

const USER = 'u';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

function seedThought(ndb: NetworkDb, title: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, 1, 0, 0, 1, '2024-01-01T00:00:00.000Z', 'u', '2024-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id, title, title.normalize('NFC').trim().toLowerCase());
  return id;
}

function ast(filter: FilterAstNode): FilterAst {
  return { version: FILTER_AST_VERSION, filter };
}

function leaf(entity: Record<string, unknown>, operator: string, value?: unknown): FilterAstNode {
  return (value === undefined ? { entity, operator } : { entity, operator, value }) as FilterAstNode;
}

function runAst(ndb: NetworkDb, tree: FilterAst): string[] {
  const req: CanonicalQueryRequest = { sort: 'alpha', order: 'asc', limit: 200, offset: 0, count: true, ast: tree };
  const res = queryThoughts(ndb, USER, req, { emptyFilterMode: 'all', maxLimit: 200 });
  return res.items.map((i) => i.title).sort();
}

function runFlat(ndb: NetworkDb, extra: Partial<CanonicalQueryRequest>): string[] {
  const req = { sort: 'alpha', order: 'asc', limit: 200, offset: 0, count: true, ...extra } as CanonicalQueryRequest;
  const res = queryThoughts(ndb, USER, req, { emptyFilterMode: 'all', maxLimit: 200 });
  return res.items.map((i) => i.title).sort();
}

describe('query-service: отборы и счётчики вложений по владениям (6ff63265)', { skip: !nativeAvailable() }, () => {
  it('дедупликация: совладелец файла попадает в отбор и счётчик количества', () => {
    // Дедупликация хеширует только файл внутри каталога вложений сети —
    // поэтому файловая БД во временном каталоге, а не `:memory:`.
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-query-att-owners-'));
    const db = new DatabaseConstructor(':memory:');
    db.pragma('foreign_keys = ON');
    registerMigrationHelpers(db);
    runMigrations(db, networkMigrationsDir());
    const ndb = new NetworkDb(db, 'query-att-owners', path.join(tmp, 'data.db'));
    try {
      const a = seedThought(ndb, 'Первичный владелец');
      const b = seedThought(ndb, 'Совладелец');
      const empty = seedThought(ndb, 'Без вложений');

      const b64 = Buffer.from('shared-query-dedup-bytes').toString('base64');
      const first = createAttachmentFileResult(
        ndb,
        'thought',
        a,
        { title: 'фото', mime_type: 'image/png', data_base64: b64 },
        USER,
      );
      const second = createAttachmentFileResult(
        ndb,
        'thought',
        b,
        { title: 'фото', mime_type: 'image/png', data_base64: b64 },
        USER,
      );
      assert.equal(first.reused, false);
      assert.equal(second.reused, true);
      assert.equal(second.attachment.id, first.attachment.id);

      // Legacy-зеркало указывает только на первичного владельца.
      const mirrorOwner = (
        ndb.prepare('SELECT owner_id FROM attachments WHERE id = ?').get(first.attachment.id) as {
          owner_id: string;
        }
      ).owner_id;
      assert.equal(mirrorOwner, a);

      // Вкладка «Вложения» показывает файл у обоих владельцев.
      assert.equal(listAttachments(ndb, 'thought', a).length, 1);
      assert.equal(listAttachments(ndb, 'thought', b).length, 1);

      const titles = ['Первичный владелец', 'Совладелец'];

      // AST: наличие вложения.
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'not_empty'))), titles);
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'is_empty'))), ['Без вложений']);

      // AST: количество вложений.
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'gte', 1))), titles);
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'eq', 1))), titles);

      // Плоская форма: отбор «есть вложения» (компилируется в тот же лист AST).
      assert.deepEqual(runFlat(ndb, { has_attachments: true }), titles);
      assert.deepEqual(runFlat(ndb, { has_attachments: false }), ['Без вложений']);

      // У пустой мысли коллекция действительно пуста.
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'eq', 0))), ['Без вложений']);
      assert.ok(empty);
    } finally {
      ndb.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('addOwners/removeOwner: отбор следует за живыми владениями', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const a = seedThought(ndb, 'Владелец');
      const b = seedThought(ndb, 'Совладелец');
      const c = seedThought(ndb, 'Посторонний');
      const att = createAttachment(
        ndb,
        'thought',
        a,
        { kind: 'url', url: 'https://e.com/doc', title: 'Doc' },
        USER,
      );

      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'not_empty'))), ['Владелец']);
      assert.deepEqual(runFlat(ndb, { has_attachments: true }), ['Владелец']);

      // Добавляем второго владельца тем же продуктным путём.
      addOwners(ndb, att.id, 'thought', [b], USER);

      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'not_empty'))), ['Владелец', 'Совладелец']);
      assert.deepEqual(runFlat(ndb, { has_attachments: true }), ['Владелец', 'Совладелец']);
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'eq', 0))), ['Посторонний']);
      assert.ok(c);

      // Снятие владения возвращает отбор к первичному владельцу.
      removeOwner(ndb, att.id, 'thought', b);
      assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'attachments' }, 'not_empty'))), ['Владелец']);
      assert.deepEqual(runFlat(ndb, { has_attachments: true }), ['Владелец']);
    } finally {
      ndb.close();
    }
  });
});
