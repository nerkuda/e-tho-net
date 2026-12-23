/**
 * Unit tests for the attachment domain service (task C8).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import { DEFAULT_MAX_LENGTH } from '@etn/markdown';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb, NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { networkMigrationsDir } from '../src/paths.js';
import {
  addOwners,
  AttachmentFileCopier,
  copyAttachment,
  createAttachment,
  createAttachmentFile,
  createAttachmentFileResult,
  deleteAttachment,
  enrichUrlAttachment,
  extractFaviconUrl,
  extractHtmlTitle,
  getAttachment,
  getAttachmentContent,
  getAttachmentRawByPath,
  hasLiveOwnershipAnywhere,
  isServerStoredAttachmentPath,
  hasOwnership,
  listAttachments,
  removeOwner,
  removeStoredFile,
  searchAttachments,
  updateAttachment,
  updateAttachmentContent,
} from '../src/domain/attachment-service.js';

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

describe(
  'attachment-service',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    it('creates a url attachment and stores url (not file_path)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e.com/page', title: 'Page' },
          USER,
        );
        assert.equal(a.kind, 'url');
        assert.equal(a.url, 'https://e.com/page');
        assert.equal(a.file_path, null);
        assert.equal(a.title, 'Page');
        assert.equal(a.position, 0);
      } finally {
        ndb.close();
      }
    });

    it('creates a file attachment storing only the path', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(
          ndb,
          'thought',
          t,
          {
            kind: 'file',
            file_path: 'C:\\docs\\x.pdf',
            mime_type: 'application/pdf',
            file_size: 123,
          },
          USER,
        );
        assert.equal(a.kind, 'file');
        assert.equal(a.file_path, 'C:\\docs\\x.pdf');
        assert.equal(a.url, null);
        assert.equal(a.mime_type, 'application/pdf');
        assert.equal(a.file_size, 123);
      } finally {
        ndb.close();
      }
    });

    it('createAttachmentFile stores the payload in attachments/ next to data.db', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-test', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const a = createAttachmentFile(
          ndb,
          'thought',
          t,
          { title: 'Фото 1', mime_type: 'image/png', data_base64: Buffer.from('fake-png').toString('base64') },
          USER,
        );
        assert.equal(a.kind, 'file');
        assert.ok(a.file_path !== null);
        assert.equal(path.dirname(a.file_path), path.join(tmp, 'attachments'));
        assert.ok(a.file_path.endsWith('.png'), a.file_path);
        assert.equal(a.file_size, 'fake-png'.length);
        assert.equal(a.title, 'Фото 1');
        assert.ok(existsSync(a.file_path));
        assert.equal(readFileSync(a.file_path).toString(), 'fake-png');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('createAttachmentFile rejects a bad payload (422)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        assert.throws(
          () =>
            createAttachmentFile(
              ndb,
              'thought',
              t,
              { mime_type: 'image/png', data_base64: '!!not-base64!!' },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects url attachment without url (422)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        assert.throws(
          () => createAttachment(ndb, 'thought', t, { kind: 'url' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects file attachment without file_path (422)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        assert.throws(
          () => createAttachment(ndb, 'thought', t, { kind: 'file' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects creation for an unknown owner (404)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        assert.throws(
          () =>
            createAttachment(
              ndb,
              'thought',
              randomUUID(),
              { kind: 'url', url: 'https://e.com' },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
      } finally {
        ndb.close();
      }
    });

    it('lists attachments ordered by position', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://a', position: 2 }, USER);
        createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://b', position: 1 }, USER);
        const list = listAttachments(ndb, 'thought', t);
        assert.deepEqual(
          list.map((a) => a.url),
          ['https://b', 'https://a'],
        );
      } finally {
        ndb.close();
      }
    });

    it('updates fields without a version guard', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://x' }, USER);
        const updated = updateAttachment(ndb, a.id, { url: 'https://y', title: 'T' }, USER);
        assert.equal(updated.url, 'https://y');
        assert.equal(updated.title, 'T');
      } finally {
        ndb.close();
      }
    });

    it('refuses to clear the url of a url attachment (422)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://x' }, USER);
        assert.throws(
          () => updateAttachment(ndb, a.id, { url: '  ' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('deletes an attachment', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://x' }, USER);
        deleteAttachment(ndb, a.id);
        assert.equal(listAttachments(ndb, 'thought', t).length, 0);
      } finally {
        ndb.close();
      }
    });

    it('clears a thought icon reference when the attachment is deleted (L16)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: 'pic.png', mime_type: 'image/png' },
          USER,
        );
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ?')
          .run(a.id, t);
        deleteAttachment(ndb, a.id);
        const row = ndb
          .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ?')
          .get(t) as { icon_attachment_id: string | null };
        assert.equal(row.icon_attachment_id, null);
      } finally {
        ndb.close();
      }
    });

    it('clears a thought icon reference when the attachment moves (L16)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t1 = seedThought(ndb, 'One');
        const t2 = seedThought(ndb, 'Two');
        const a = createAttachment(
          ndb,
          'thought',
          t1,
          { kind: 'file', file_path: 'pic.png', mime_type: 'image/png' },
          USER,
        );
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ?')
          .run(a.id, t1);
        updateAttachment(ndb, a.id, { owner_type: 'thought', owner_id: t2 }, USER);
        const row = ndb
          .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ?')
          .get(t1) as { icon_attachment_id: string | null };
        assert.equal(row.icon_attachment_id, null);
      } finally {
        ndb.close();
      }
    });

    it('deleteAttachment removes the server-stored file but not client-local paths', () => {
      const ndb = createInMemoryNetworkDb();
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      try {
        const t = seedThought(ndb);
        // A client-local path outside the network attachments dir.
        const local = path.join(tmp, 'local.txt');
        writeFileSync(local, 'keep me');
        const localAtt = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: local, title: 'local' },
          USER,
        );
        deleteAttachment(ndb, localAtt.id);
        assert.ok(existsSync(local), 'client-local file must survive attachment deletion');

        // A server-stored upload (inside the network attachments dir).
        const stored = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'pic',
            mime_type: 'image/png',
            data_base64: Buffer.from('fakepng').toString('base64'),
          },
          USER,
        );
        assert.ok(stored.file_path !== null && existsSync(stored.file_path));
        deleteAttachment(ndb, stored.id);
        assert.ok(stored.file_path !== null && !existsSync(stored.file_path));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
        ndb.close();
      }
    });

    it('deleteAttachment keeps a stored file shared with another attachment', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-shared', path.join(tmp, 'data.db'));
      try {
        const t1 = seedThought(ndb, 'One');
        const t2 = seedThought(ndb, 'Two');
        const stored = createAttachmentFile(
          ndb,
          'thought',
          t1,
          { title: 'pic', mime_type: 'image/png', data_base64: Buffer.from('fakepng').toString('base64') },
          USER,
        );
        assert.ok(stored.file_path !== null && existsSync(stored.file_path));
        // Вторая строка, разрешающаяся в тот же файл (возможно через PATCH
        // file_path): делаем её отдельным вложением с другим относительным
        // адресом и переносим file_path на общий файл (дедуп по хэшу при
        // создании такой строки не даёт — содержимое то же, но создаём через
        // клиентский путь, который сервер не читает).
        const twin = createAttachment(
          ndb,
          'thought',
          t2,
          { kind: 'file', file_path: 'C:\\client\\other.bin', mime_type: 'image/png' },
          USER,
        );
        updateAttachment(ndb, twin.id, { file_path: stored.file_path }, USER);
        deleteAttachment(ndb, stored.id);
        assert.ok(existsSync(stored.file_path), 'shared file must survive one row deletion');
        deleteAttachment(ndb, twin.id);
        assert.ok(!existsSync(stored.file_path!), 'file must go with the last reference');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('deleteAttachment keeps the file while a thought icon is backed by it', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-icon', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const stored = createAttachmentFile(
          ndb,
          'thought',
          t,
          { title: 'pic', mime_type: 'image/png', data_base64: Buffer.from('fakepng').toString('base64') },
          USER,
        );
        assert.ok(stored.file_path !== null && existsSync(stored.file_path));
        ndb.prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ?').run(stored.id, t);
        deleteAttachment(ndb, stored.id);
        const row = ndb
          .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ?')
          .get(t) as { icon_attachment_id: string | null };
        assert.equal(row.icon_attachment_id, null, 'the dangling reference is still cleared');
        assert.ok(existsSync(stored.file_path), 'icon-backed file must stay on disk');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('updateAttachment moves the attachment to another owner', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t1 = seedThought(ndb, 'One');
        const t2 = seedThought(ndb, 'Two');
        const a = createAttachment(ndb, 'thought', t1, { kind: 'url', url: 'https://x' }, USER);
        const moved = updateAttachment(ndb, a.id, { owner_type: 'thought', owner_id: t2 }, USER);
        assert.equal(moved.owner_id, t2);
        assert.equal(listAttachments(ndb, 'thought', t1).length, 0);
        assert.equal(listAttachments(ndb, 'thought', t2).length, 1);
        // Moving to a missing owner → NOT_FOUND, attachment stays put.
        assert.throws(
          () => updateAttachment(ndb, a.id, { owner_id: randomUUID() }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
        assert.equal(listAttachments(ndb, 'thought', t2).length, 1);
      } finally {
        ndb.close();
      }
    });

    it('updateAttachment validates the icon data: URL', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://x' }, USER);
        assert.throws(
          () => updateAttachment(ndb, a.id, { icon: 'https://evil/x.png' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
        const withIcon = updateAttachment(ndb, a.id, { icon: 'data:image/png;base64,AAA' }, USER);
        assert.equal(withIcon.icon, 'data:image/png;base64,AAA');
      } finally {
        ndb.close();
      }
    });

    it('extractHtmlTitle/extractFaviconUrl parse page metadata', () => {
      const html =
        '<html><head><link rel="shortcut icon" href="/f.ico">' +
        '<link rel="alternate" href="/feed"><title>  Привет &amp; мир </title></head></html>';
      assert.equal(extractHtmlTitle(html), 'Привет & мир');
      assert.equal(extractHtmlTitle('<html></html>'), null);
      assert.equal(extractFaviconUrl(html, 'https://site.ru/a/b.html'), 'https://site.ru/f.ico');
      assert.equal(
        extractFaviconUrl('<html></html>', 'https://site.ru/a/b.html'),
        'https://site.ru/favicon.ico',
      );
      // apple-touch-icon is accepted too.
      assert.equal(
        extractFaviconUrl(
          '<link rel="apple-touch-icon" href="https://cdn.x/i.png">',
          'https://site.ru/',
        ),
        'https://cdn.x/i.png',
      );
    });

    it('enrichUrlAttachment fills title and favicon (stubbed fetch)', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://site.ru/page' },
          USER,
        );
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
        const stub = (async (url: string | URL | Request): Promise<Response> => {
          const u = String(url);
          if (u === 'https://site.ru/page') {
            return new Response(
              '<html><head><link rel="icon" href="/i.png"><title>Страница</title></head></html>',
              { headers: { 'content-type': 'text/html; charset=utf-8' } },
            );
          }
          if (u === 'https://site.ru/i.png') {
            return new Response(png, { headers: { 'content-type': 'image/png' } });
          }
          return new Response('no', { status: 404 });
        }) as typeof fetch;
        const enriched = await enrichUrlAttachment(ndb, a, stub);
        assert.equal(enriched.title, 'Страница');
        assert.equal(enriched.icon, `data:image/png;base64,${png.toString('base64')}`);
        // Enrichment is skipped on network errors without breaking creation.
        const failing = (async () => {
          throw new Error('offline');
        }) as typeof fetch;
        const b = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://y.ru' }, USER);
        const untouched = await enrichUrlAttachment(ndb, b, failing);
        assert.equal(untouched.title, null);
        assert.equal(untouched.icon, null);
      } finally {
        ndb.close();
      }
    });

    it('getAttachmentContent returns text, markdown html and truncation (L7)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-content', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const md = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Заметка',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('# Заголовок\n\nтекст').toString('base64'),
          },
          USER,
        );
        const mdContent = getAttachmentContent(ndb, md.id);
        assert.equal(mdContent.text, '# Заголовок\n\nтекст');
        assert.ok(mdContent.html !== null && mdContent.html.includes('<h1'));
        assert.equal(mdContent.truncated, false);

        const txt = createAttachmentFile(
          ndb,
          'thought',
          t,
          { title: 'Лог', mime_type: 'text/plain', data_base64: Buffer.from('строка').toString('base64') },
          USER,
        );
        const txtContent = getAttachmentContent(ndb, txt.id);
        assert.equal(txtContent.text, 'строка');
        assert.equal(txtContent.html, null, 'plain text is not markdown-rendered');

        // Non-text attachments report no text.
        const png = createAttachmentFile(
          ndb,
          'thought',
          t,
          { mime_type: 'image/png', data_base64: Buffer.from('fakepng').toString('base64') },
          USER,
        );
        const pngContent = getAttachmentContent(ndb, png.id);
        assert.equal(pngContent.text, null);
        assert.equal(pngContent.html, null);

        // Long content is cut at the 200 000-character cap.
        writeFileSync(txt.file_path!, 'x'.repeat(200_001), 'utf8');
        const bigContent = getAttachmentContent(ndb, txt.id);
        assert.equal(bigContent.text?.length, 200_000);
        assert.equal(bigContent.truncated, true);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('getAttachmentContent читает ограниченный префикс большого файла (0dbe5d72)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-bounded', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const txt = createAttachmentFile(
          ndb,
          'thought',
          t,
          { title: 'Лог', mime_type: 'text/plain', data_base64: Buffer.from('seed').toString('base64') },
          USER,
        );
        // Ровно лимит символов — файл читается целиком, обрезки нет.
        writeFileSync(txt.file_path!, 'a'.repeat(200_000), 'utf8');
        const exact = getAttachmentContent(ndb, txt.id);
        assert.equal(exact.text, 'a'.repeat(200_000), 'ровно лимит — содержимое целиком');
        assert.equal(exact.truncated, false, 'ровно лимит — не обрезка');

        // Больше лимита — отдаются первые 200 000 символов, хвост не читается.
        writeFileSync(txt.file_path!, 'b'.repeat(200_000) + 'C'.repeat(1_000_000), 'utf8');
        const big = getAttachmentContent(ndb, txt.id);
        assert.equal(big.text?.length, 200_000);
        assert.equal(big.text, 'b'.repeat(200_000), 'отдан именно префикс, не хвост');
        assert.equal(big.truncated, true);

        // Ровно лимит (ASCII) — граница не считает файл обрезанным.
        writeFileSync(txt.file_path!, 'z'.repeat(200_000), 'utf8');
        assert.equal(getAttachmentContent(ndb, txt.id).truncated, false);

        // Многобайтный файл больше лимита: ограниченное чтение рвёт UTF-8
        // на границе байтов, но отданный префикс символов — корректный,
        // без replacement-символов (обрезка по символам, не по байтам).
        writeFileSync(txt.file_path!, '你'.repeat(300_000), 'utf8'); // 3 байта/символ
        const mb = getAttachmentContent(ndb, txt.id);
        assert.equal(mb.text, '你'.repeat(200_000), 'многобайтный префикс не бит');
        assert.equal(mb.truncated, true);
        assert.ok(!(mb.text ?? '').includes('\uFFFD'), 'в префиксе нет replacement-символов');

        // Нечитаемый (удалённый) файл — прежний код ошибки.
        writeFileSync(txt.file_path!, 'gone', 'utf8');
        rmSync(txt.file_path!);
        assert.throws(
          () => getAttachmentContent(ndb, txt.id),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'VALIDATION_ERROR');
            return true;
          },
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('updateAttachmentContent rewrites the file and refreshes the row (L7)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-content2', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const md = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Черновик',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('старый текст').toString('base64'),
          },
          USER,
        );

        const result = updateAttachmentContent(ndb, md.id, {
          data_base64: Buffer.from('# Новый\n\nтекст').toString('base64'),
        });
        assert.ok(result.html !== null && result.html.includes('<h1'));
        assert.equal(readFileSync(md.file_path!, 'utf8'), '# Новый\n\nтекст');
        const refreshed = getAttachment(ndb, md.id);
        assert.ok(refreshed !== null);
        assert.equal(refreshed.file_size, Buffer.byteLength('# Новый\n\nтекст', 'utf8'));

        // Non-text and url attachments cannot be rewritten.
        const png = createAttachmentFile(
          ndb,
          'thought',
          t,
          { mime_type: 'image/png', data_base64: Buffer.from('fakepng').toString('base64') },
          USER,
        );
        assert.throws(
          () =>
            updateAttachmentContent(ndb, png.id, {
              data_base64: Buffer.from('x').toString('base64'),
            }),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
        const url = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://x' }, USER);
        assert.throws(
          () =>
            updateAttachmentContent(ndb, url.id, {
              data_base64: Buffer.from('x').toString('base64'),
            }),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
        // Bad base64 → 422.
        assert.throws(
          () => updateAttachmentContent(ndb, md.id, { data_base64: '!!not-base64!!' }),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('updateAttachmentContent rejects markdown over the render limit without touching file or row (9f2e94b0)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-content-over', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const md = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Большой',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('# старый').toString('base64'),
          },
          USER,
        );
        const before = getAttachment(ndb, md.id);
        assert.ok(before !== null);

        // Over-limit body: 422 VALIDATION_ERROR with the payload field, and
        // neither the file on disk nor the row may change (error 9f2e94b0).
        const over = 'a'.repeat(DEFAULT_MAX_LENGTH + 1);
        assert.throws(
          () =>
            updateAttachmentContent(ndb, md.id, {
              data_base64: Buffer.from(over).toString('base64'),
            }),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'data_base64' &&
            (e.details as { limit?: number }).limit === DEFAULT_MAX_LENGTH,
        );
        assert.equal(readFileSync(md.file_path!, 'utf8'), '# старый');
        const after = getAttachment(ndb, md.id);
        assert.ok(after !== null);
        assert.equal(after.file_size, before.file_size);
        assert.equal(after.updated_at_ms, before.updated_at_ms);

        // The boundary is inclusive: exactly DEFAULT_MAX_LENGTH is accepted.
        const exact = 'a'.repeat(DEFAULT_MAX_LENGTH);
        const result = updateAttachmentContent(ndb, md.id, {
          data_base64: Buffer.from(exact).toString('base64'),
        });
        assert.ok(result.html !== null);
        assert.equal(readFileSync(md.file_path!, 'utf8'), exact);
        const refreshed = getAttachment(ndb, md.id);
        assert.ok(refreshed !== null);
        assert.equal(refreshed.file_size, DEFAULT_MAX_LENGTH);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('updateAttachmentContent does not touch file or row when the UPDATE fails after staging (d8252cfa)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-content-atomic', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const md = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Атомарность',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('старый текст').toString('base64'),
          },
          USER,
        );
        const before = getAttachment(ndb, md.id);
        assert.ok(before !== null);
        const dir = path.dirname(md.file_path!);
        const onlyStoredFile = (): string[] => readdirSync(dir).sort();

        // Сбой UPDATE после подготовки временного файла и резервной копии:
        // RAISE(ABORT) откатывает транзакцию до подмены целевого файла.
        db.exec(
          `CREATE TRIGGER fail_attachment_update BEFORE UPDATE ON attachments
           BEGIN SELECT RAISE(ABORT, 'simulated attachment update failure'); END;`,
        );
        assert.throws(
          () =>
            updateAttachmentContent(ndb, md.id, {
              data_base64: Buffer.from('# новый текст').toString('base64'),
              mime_type: 'text/plain',
            }),
          /simulated attachment update failure/,
        );
        db.exec('DROP TRIGGER fail_attachment_update');

        assert.equal(readFileSync(md.file_path!, 'utf8'), 'старый текст', 'файл прежний');
        const after = getAttachment(ndb, md.id);
        assert.ok(after !== null);
        assert.equal(after.file_size, before.file_size, 'file_size прежний');
        assert.equal(after.mime_type, before.mime_type, 'mime_type прежний');
        assert.equal(after.updated_at_ms, before.updated_at_ms, 'строка не тронута');
        assert.deepEqual(
          onlyStoredFile(),
          [path.basename(md.file_path!)],
          'временных файлов не осталось',
        );

        // После снятия сбоя запись проходит: файл, размер и mime обновляются.
        const result = updateAttachmentContent(ndb, md.id, {
          data_base64: Buffer.from('# новый текст').toString('base64'),
          mime_type: 'text/plain',
        });
        assert.ok(result.html !== null);
        assert.equal(readFileSync(md.file_path!, 'utf8'), '# новый текст');
        const refreshed = getAttachment(ndb, md.id);
        assert.ok(refreshed !== null);
        assert.equal(refreshed.file_size, Buffer.byteLength('# новый текст', 'utf8'));
        assert.equal(refreshed.mime_type, 'text/plain');
        assert.deepEqual(
          onlyStoredFile(),
          [path.basename(md.file_path!)],
          'временных файлов не осталось',
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('updateAttachmentContent restores the previous bytes when the transaction fails after the rename (d8252cfa)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-content-commit', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const md = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Откат коммита',
            mime_type: 'text/markdown',
            data_base64: Buffer.from('старый текст').toString('base64'),
          },
          USER,
        );
        const before = getAttachment(ndb, md.id);
        assert.ok(before !== null);
        const dir = path.dirname(md.file_path!);

        // Колбэк транзакции завершается успешно (файл уже подменён), но
        // транзакция откатывается — имитация сбоя коммита после `rename`.
        const failing = new Proxy(ndb, {
          get(target, prop, receiver) {
            if (prop === 'transaction') {
              return <T>(fn: () => T): T =>
                target.transaction(() => {
                  fn();
                  throw new Error('simulated commit failure');
                });
            }
            const value = Reflect.get(target, prop, receiver) as unknown;
            return typeof value === 'function'
              ? (value as (...args: unknown[]) => unknown).bind(target)
              : value;
          },
        });
        assert.throws(
          () =>
            updateAttachmentContent(failing, md.id, {
              data_base64: Buffer.from('# новый текст').toString('base64'),
            }),
          /simulated commit failure/,
        );

        assert.equal(readFileSync(md.file_path!, 'utf8'), 'старый текст', 'байты возвращены');
        const after = getAttachment(ndb, md.id);
        assert.ok(after !== null);
        assert.equal(after.file_size, before.file_size, 'file_size прежний');
        assert.equal(after.updated_at_ms, before.updated_at_ms, 'строка не тронута');
        assert.deepEqual(
          readdirSync(dir).sort(),
          [path.basename(md.file_path!)],
          'временных файлов не осталось',
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('getAttachmentRawByPath serves stored files and rejects everything else', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-raw', path.join(tmp, 'data.db'));
      try {
        const t = seedThought(ndb);
        const stored = createAttachmentFile(
          ndb,
          'thought',
          t,
          {
            title: 'Фото',
            mime_type: 'image/jpeg',
            data_base64: Buffer.from('fakejpg').toString('base64'),
          },
          USER,
        );
        const raw = getAttachmentRawByPath(ndb, stored.file_path!);
        // 24d75c96: сервис больше не читает файл в память — отдаёт путь и
        // размер; байты льются потоком. Проверяем содержимое по пути.
        // 378341fd: отдаётся РЕАЛЬНЫЙ путь (ссылки раскрыты).
        assert.equal(raw.filePath, realpathSync.native(stored.file_path!));
        assert.equal(raw.size, Buffer.byteLength('fakejpg'));
        assert.equal(readFileSync(raw.filePath).toString(), 'fakejpg');
        assert.equal(raw.mime_type, 'image/jpeg');
        assert.equal(raw.filename, path.basename(stored.file_path!));

        // A client-local path (outside the network attachments dir) is never
        // served even when a row references it.
        const local = path.join(tmp, 'local.txt');
        writeFileSync(local, 'secret');
        createAttachment(ndb, 'thought', t, { kind: 'file', file_path: local }, USER);
        assert.throws(
          () => getAttachmentRawByPath(ndb, local),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );

        // Ссылка из каталога вложений наружу не расширяет поток: реальный
        // путь файла лежит вне каталога, поэтому текстовый префикс (до ошибки
        // 378341fd, остаток класса 079163d8) ссылку больше не пропускает.
        const outside = path.join(tmp, 'outside');
        mkdirSync(outside, { recursive: true });
        writeFileSync(path.join(outside, 'secret.txt'), 'external secret');
        const escapeLink = path.join(path.dirname(stored.file_path!), 'escape');
        symlinkSync(outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
        const viaLink = path.join(escapeLink, 'secret.txt');
        createAttachment(ndb, 'thought', t, { kind: 'file', file_path: viaLink }, USER);
        assert.throws(
          () => getAttachmentRawByPath(ndb, viaLink),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'NOT_FOUND' &&
            (e.details as { field?: string }).field === 'path' &&
            !JSON.stringify(e.details).includes('secret.txt'),
          'путь через ссылку наружу должен получить 404 без значения пути',
        );
        assert.equal(
          readFileSync(path.join(outside, 'secret.txt'), 'utf8'),
          'external secret',
          'внешний файл не прочитан и не изменён',
        );

        // Контроль: легитимная серверная копия внутри каталога по-прежнему
        // отдаётся после появления ссылки.
        const control = getAttachmentRawByPath(ndb, stored.file_path!);
        assert.equal(control.size, Buffer.byteLength('fakejpg'));
        assert.equal(readFileSync(control.filePath).toString(), 'fakejpg');

        // Inside the stored dir but referenced by no attachment row.
        const orphan = path.join(path.dirname(stored.file_path!), 'no-such.bin');
        assert.throws(
          () => getAttachmentRawByPath(ndb, orphan),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );

        // The row exists but the backing file is gone.
        rmSync(stored.file_path!);
        assert.throws(
          () => getAttachmentRawByPath(ndb, stored.file_path!),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it(
      'getAttachmentRawByPath находит строку по пути в другом регистре на Windows (378341fd)',
      {
        // Регистр значим только на Windows; на Unix другой регистр — другой
        // путь, и поиск по нему обязан промахнуться.
        skip:
          process.platform !== 'win32'
            ? 'case-insensitive paths are a Windows-only behaviour'
            : false,
      },
      () => {
        const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
        const db = new DatabaseConstructor(':memory:');
        db.pragma('foreign_keys = ON');
        registerMigrationHelpers(db);
        runMigrations(db, networkMigrationsDir());
        const ndb = new NetworkDb(db, 'att-raw-case', path.join(tmp, 'data.db'));
        try {
          const t = seedThought(ndb);
          const stored = createAttachmentFile(
            ndb,
            'thought',
            t,
            {
              title: 'Case',
              mime_type: 'text/plain',
              data_base64: Buffer.from('case payload').toString('base64'),
            },
            USER,
          );
          // Тот же файл, буквы другого регистра: файловая система Windows его
          // находит, но точное сравнение строк (до правки) давало ложный 404 при
          // точном 200.
          const altCase = path.join(
            path.dirname(stored.file_path!),
            path.basename(stored.file_path!).toUpperCase(),
          );
          const raw = getAttachmentRawByPath(ndb, altCase);
          assert.equal(raw.filePath, realpathSync.native(stored.file_path!));
          assert.equal(raw.size, Buffer.byteLength('case payload'));
          assert.equal(raw.mime_type, 'text/plain');

          // Граница реального пути не ослаблена: внешний файл в другом регистре
          // по-прежнему получает 404 без значения пути.
          const external = path.join(tmp, 'external.txt');
          writeFileSync(external, 'external secret');
          createAttachment(ndb, 'thought', t, { kind: 'file', file_path: external }, USER);
          assert.throws(
            () => getAttachmentRawByPath(ndb, path.join(tmp, 'EXTERNAL.TXT')),
            (e: unknown) =>
              e instanceof EtnError &&
              e.code === 'NOT_FOUND' &&
              !JSON.stringify(e.details).includes('external.txt'),
          );
        } finally {
          ndb.close();
          rmSync(tmp, { recursive: true, force: true });
        }
      },
    );

    it('removeStoredFile deletes only real paths inside the attachments dir (378341fd)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-remove', path.join(tmp, 'data.db'));
      try {
        const attachments = path.join(tmp, 'attachments');
        mkdirSync(attachments, { recursive: true });

        // Легитимная серверная копия внутри каталога удаляется, как прежде.
        const legit = path.join(attachments, 'legit.bin');
        writeFileSync(legit, 'payload');
        removeStoredFile(ndb, 'file', legit);
        assert.equal(existsSync(legit), false, 'файл внутри каталога удалён');

        // Junction из каталога наружу: удалять внешний файл нельзя —
        // текстовый префикс (до 378341fd) удалял цель ссылки.
        const outside = path.join(tmp, 'outside');
        mkdirSync(outside, { recursive: true });
        const secret = path.join(outside, 'secret.bin');
        writeFileSync(secret, 'external secret');
        const escape = path.join(attachments, 'escape');
        symlinkSync(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
        removeStoredFile(ndb, 'file', path.join(escape, 'secret.bin'));
        assert.equal(
          readFileSync(secret, 'utf8'),
          'external secret',
          'внешний файл через ссылку не удалён',
        );

        // Внешний путь без ссылки тоже не трогается.
        removeStoredFile(ndb, 'file', secret);
        assert.equal(existsSync(secret), true, 'внешний путь не удалён');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('AttachmentFileCopier copies only real paths inside the source attachments dir (378341fd)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-copier', path.join(tmp, 'data.db'));
      try {
        const sourceDir = path.join(tmp, 'source-attachments');
        const outside = path.join(tmp, 'outside');
        mkdirSync(sourceDir, { recursive: true });
        mkdirSync(outside, { recursive: true });
        writeFileSync(path.join(sourceDir, 'legit.txt'), 'legit payload');
        writeFileSync(path.join(outside, 'secret.txt'), 'external secret');
        const escape = path.join(sourceDir, 'escape');
        symlinkSync(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
        const viaLink = path.join(escape, 'secret.txt');

        const warnings: string[] = [];
        const copier = new AttachmentFileCopier(ndb, sourceDir, (message) => warnings.push(message));

        // Легитимный файл внутри каталога источника копируется по реальному
        // пути в каталог вложений целевой сети, как прежде.
        const dest = copier.resolveFilePath(path.join(sourceDir, 'legit.txt'));
        assert.equal(path.dirname(dest), path.join(tmp, 'attachments'));
        assert.deepEqual(
          copier.pendingCopies().map((c) => c.source),
          [realpathSync.native(path.join(sourceDir, 'legit.txt'))],
          'в очередь копирования ставится реальный путь источника',
        );
        copier.commit();
        assert.equal(readFileSync(dest, 'utf8'), 'legit payload');

        // Файл через ссылку наружу не копируется в целевую сеть; отказ
        // наблюдаем в логе (как для отсутствующего файла).
        const escaped = copier.resolveFilePath(viaLink);
        assert.equal(escaped, viaLink, 'внешний файл через ссылку не копируется');
        assert.deepEqual(copier.pendingCopies(), [], 'копий внешнего файла нет');
        assert.ok(warnings.length > 0, 'отказ копирования виден в логе');
        copier.commit();
        assert.equal(
          existsSync(path.join(tmp, 'attachments', 'secret.txt')),
          false,
          'секрет не попал в целевую сеть',
        );
        assert.equal(
          readFileSync(path.join(outside, 'secret.txt'), 'utf8'),
          'external secret',
          'внешний файл источника цел',
        );
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    // --- L25: copy + search -------------------------------------------------

    it('copyAttachment creates one row per target, file not duplicated', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const source = seedThought(ndb, 'Source');
        const t1 = seedThought(ndb, 'Target 1');
        const t2 = seedThought(ndb, 'Target 2');
        const a = createAttachment(
          ndb,
          'thought',
          source,
          {
            kind: 'url',
            url: 'https://e.com/page',
            title: 'Page',
            description: 'desc',
            mime_type: 'text/html',
          },
          USER,
        );
        // Icon is normally filled by URL enrichment (enrichUrlAttachment);
        // PATCH it in to mimic that state — copyAttachment must preserve it.
        updateAttachment(ndb, a.id, { icon: 'data:image/png;base64,AAA' }, USER);
        const result = copyAttachment(
          ndb,
          a.id,
          { target_owner_type: 'thought', target_owner_ids: [t1, t2] },
          USER,
        );
        assert.equal(result.skipped.length, 0);
        assert.equal(result.added.length, 2);
        assert.deepEqual(
          result.added.map((r) => r.owner_id).sort(),
          [t1, t2].sort(),
        );
        // С муль-владением копия = владение ТОЙ ЖЕ строкой: новых строк нет,
        // видимые поля сохранены, id общий.
        for (const ref of result.added) {
          const list = listAttachments(ndb, 'thought', ref.owner_id);
          assert.equal(list.length, 1);
          const shared = list[0]!;
          assert.equal(shared.id, a.id);
          assert.equal(shared.kind, 'url');
          assert.equal(shared.url, 'https://e.com/page');
          assert.equal(shared.title, 'Page');
          assert.equal(shared.description, 'desc');
          assert.equal(shared.mime_type, 'text/html');
          assert.equal(shared.icon, 'data:image/png;base64,AAA');
        }
      } finally {
        ndb.close();
      }
    });

    it('copyAttachment skips a target that already owns the attachment (idempotent)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const source = seedThought(ndb);
        const target = seedThought(ndb);
        const otherTarget = seedThought(ndb, 'Other');
        const a = createAttachment(
          ndb,
          'thought',
          source,
          { kind: 'url', url: 'https://e.com/dup' },
          USER,
        );
        // target уже владеет этим вложением.
        copyAttachment(ndb, a.id, { target_owner_type: 'thought', target_owner_ids: [target] }, USER);
        const result = copyAttachment(
          ndb,
          a.id,
          { target_owner_type: 'thought', target_owner_ids: [target, otherTarget] },
          USER,
        );
        assert.deepEqual(result.skipped.map((r) => r.owner_id), [target]);
        assert.deepEqual(result.added.map((r) => r.owner_id), [otherTarget]);
      } finally {
        ndb.close();
      }
    });

    it('copyAttachment 404s on unknown source and 422s on unknown target', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const source = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', source, { kind: 'url', url: 'https://e' }, USER);
        assert.throws(
          () =>
            copyAttachment(
              ndb,
              'does-not-exist',
              { target_owner_type: 'thought', target_owner_ids: [source] },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
        assert.throws(
          () =>
            copyAttachment(
              ndb,
              a.id,
              { target_owner_type: 'thought', target_owner_ids: ['no-such-thought'] },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('copyAttachment shares one row on kind=file (no file copy)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const source = seedThought(ndb);
        const t = seedThought(ndb);
        const a = createAttachment(
          ndb,
          'thought',
          source,
          { kind: 'file', file_path: 'C:\\shared\\plan.md', mime_type: 'text/markdown' },
          USER,
        );
        const result = copyAttachment(
          ndb,
          a.id,
          { target_owner_type: 'thought', target_owner_ids: [t] },
          USER,
        );
        assert.equal(result.added.length, 1);
        const shared = listAttachments(ndb, 'thought', t)[0]!;
        assert.equal(shared.id, a.id);
        assert.equal(shared.file_path, 'C:\\shared\\plan.md');
        assert.equal(shared.kind, 'file');
        assert.equal(shared.mime_type, 'text/markdown');
      } finally {
        ndb.close();
      }
    });

    // --- кириллица в регистронезависимом поиске (ошибка 44c27255) -----------
    it('searchAttachments сворачивает регистр кириллицы (unicode_lower, 44c27255)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e.com/probe', title: 'Проба вложение', description: 'ПРОВЕРКА РЕГИСТРА' },
          USER,
        );
        createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: 'C:\\Документы\\Заметки.txt', title: 'Заметки' },
          USER,
        );

        // Встроенный LOWER()/LIKE SQLite сворачивают только ASCII: до фикса
        // «Проба» и «проба» по заголовку с заглавной кириллицей давали 0.
        for (const q of ['Проба', 'проба', 'ПРОБА', 'проб*']) {
          const hit = searchAttachments(ndb, { q });
          assert.equal(hit.total, 1, `запрос «${q}» должен найти «Проба вложение»`);
          assert.equal(hit.items[0]!.title, 'Проба вложение');
        }

        // Другие поля объединения: описание и путь (кириллица в обоих регистрах).
        assert.equal(searchAttachments(ndb, { q: 'проверка регистра' }).total, 1);
        assert.equal(searchAttachments(ndb, { q: 'документы заметки' }).total, 1);

        // Исключение `-слово` нормализуется тем же unicode_lower.
        assert.equal(searchAttachments(ndb, { q: 'вложение -Проба' }).total, 0);
        assert.equal(searchAttachments(ndb, { q: 'заметки -ПРОБА' }).total, 1);

        // Латиница в кириллическом заголовке — прежнее поведение не сломано.
        assert.equal(searchAttachments(ndb, { q: 'probe' }).total, 1);
      } finally {
        ndb.close();
      }
    });

    it('searchAttachments filters by keywords across title/description/url/file_path', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e.com/roadmap', title: 'Roadmap Q4' },
          USER,
        );
        createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e.com/budget', title: 'Budget 2025', description: 'Annual plan' },
          USER,
        );
        createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: 'C:\\docs\\notes.txt', title: 'Notes' },
          USER,
        );

        const byTitle = searchAttachments(ndb, { q: 'roadmap' });
        assert.equal(byTitle.total, 1);
        assert.equal(byTitle.items[0]!.title, 'Roadmap Q4');

        const byDescription = searchAttachments(ndb, { q: 'annual' });
        assert.equal(byDescription.total, 1);
        assert.equal(byDescription.items[0]!.title, 'Budget 2025');

        const byUrl = searchAttachments(ndb, { q: 'budget' });
        assert.equal(byUrl.total, 1);

        const byFilePath = searchAttachments(ndb, { q: 'notes' });
        assert.equal(byFilePath.total, 1);

        // Exclude: `-word` must not appear anywhere.
        const withExclude = searchAttachments(ndb, { q: 'plan -budget' });
        assert.equal(withExclude.total, 0);

        // Empty `q` returns nothing.
        const empty = searchAttachments(ndb, { q: '' });
        assert.equal(empty.total, 0);
        assert.equal(empty.items.length, 0);
      } finally {
        ndb.close();
      }
    });

    it('searchAttachments filters by kind and excludes attachments of one owner', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const owner = seedThought(ndb, 'Owner');
        const other = seedThought(ndb, 'Other');
        createAttachment(
          ndb,
          'thought',
          owner,
          { kind: 'url', url: 'https://e.com/x', title: 'Shared doc' },
          USER,
        );
        createAttachment(
          ndb,
          'thought',
          other,
          { kind: 'file', file_path: 'C:\\x.pdf', title: 'Shared doc' },
          USER,
        );

        const onlyUrl = searchAttachments(ndb, { q: 'shared', kind: 'url' });
        assert.equal(onlyUrl.total, 1);
        assert.equal(onlyUrl.items[0]!.kind, 'url');

        const excludeOwner = searchAttachments(ndb, {
          q: 'shared',
          exclude_owner_type: 'thought',
          exclude_owner_id: owner,
        });
        assert.equal(excludeOwner.total, 1);
        assert.equal(excludeOwner.items[0]!.owner_id, other);
      } finally {
        ndb.close();
      }
    });

    // --- ownership (0.12.1, ADR 9f90b010, задача 7678876a) -------------------

    it('listAttachments orders by ownership position', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const late = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e/late', position: 5 },
          USER,
        );
        const early = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'url', url: 'https://e/early', position: 1 },
          USER,
        );
        const list = listAttachments(ndb, 'thought', t);
        assert.deepEqual(
          list.map((a) => a.id),
          [early.id, late.id],
        );
        assert.deepEqual(
          list.map((a) => a.position),
          [1, 5],
        );
      } finally {
        ndb.close();
      }
    });

    it('addOwners is idempotent (sticky ownership)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t1 = seedThought(ndb, 'A');
        const t2 = seedThought(ndb, 'B');
        const a = createAttachment(ndb, 'thought', t1, { kind: 'url', url: 'https://e/x' }, USER);
        const r1 = addOwners(ndb, a.id, 'thought', [t2, t2], USER);
        assert.deepEqual(
          r1.added.map((x) => x.owner_id),
          [t2],
        );
        const r2 = addOwners(ndb, a.id, 'thought', [t2], USER);
        assert.deepEqual(r2.added, []);
        assert.deepEqual(
          r2.skipped.map((x) => x.owner_id),
          [t2],
        );
        assert.equal(listAttachments(ndb, 'thought', t2).length, 1);
        assert.ok(hasOwnership(ndb, a.id, 'thought', t2));
      } finally {
        ndb.close();
      }
    });

    it('removeOwner forbids removing an ownership that backs the object icon', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://e/icon' }, USER);
        ndb.prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ?').run(a.id, t);
        assert.throws(
          () => removeOwner(ndb, a.id, 'thought', t),
          (e: unknown) =>
            e instanceof EtnError &&
            (e.details as { code?: string }).code === 'ATTACHMENT_OWNER_IS_ICON',
        );
        assert.ok(hasOwnership(ndb, a.id, 'thought', t), 'владение не снято');
        // Нет живого владения — 404.
        const other = seedThought(ndb, 'Other');
        assert.throws(
          () => removeOwner(ndb, a.id, 'thought', other),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
      } finally {
        ndb.close();
      }
    });

    it('removeOwner deletes the attachment and file with the last live owner', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-own-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-own', path.join(tmp, 'data.db'));
      try {
        const t1 = seedThought(ndb, 'A');
        const t2 = seedThought(ndb, 'B');
        const stored = createAttachmentFile(
          ndb,
          'thought',
          t1,
          {
            title: 'pic',
            mime_type: 'image/png',
            data_base64: Buffer.from('own-bytes').toString('base64'),
          },
          USER,
        );
        const fp = stored.file_path!;
        assert.ok(existsSync(fp));
        copyAttachment(ndb, stored.id, { target_owner_type: 'thought', target_owner_ids: [t2] }, USER);
        const r1 = removeOwner(ndb, stored.id, 'thought', t1);
        assert.deepEqual(r1, { removed: true, attachment_deleted: false });
        assert.notEqual(getAttachment(ndb, stored.id), null);
        assert.ok(existsSync(fp), 'файл удержан владением t2');
        const r2 = removeOwner(ndb, stored.id, 'thought', t2);
        assert.deepEqual(r2, { removed: true, attachment_deleted: true });
        assert.equal(getAttachment(ndb, stored.id), null);
        assert.equal(existsSync(fp), false);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('uploading the same bytes reuses the attachment (dedup by content_hash)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-dedup-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-dedup', path.join(tmp, 'data.db'));
      try {
        const t1 = seedThought(ndb, 'A');
        const t2 = seedThought(ndb, 'B');
        const b64 = Buffer.from('same-image-bytes').toString('base64');
        const first = createAttachmentFileResult(
          ndb,
          'thought',
          t1,
          { title: 'a', mime_type: 'image/png', data_base64: b64 },
          USER,
        );
        assert.equal(first.reused, false);
        const second = createAttachmentFileResult(
          ndb,
          'thought',
          t2,
          { title: 'b', mime_type: 'image/png', data_base64: b64 },
          USER,
        );
        assert.equal(second.reused, true);
        assert.equal(second.attachment.id, first.attachment.id);
        // Одна строка — два владельца.
        const l1 = listAttachments(ndb, 'thought', t1);
        const l2 = listAttachments(ndb, 'thought', t2);
        assert.equal(l1.length, 1);
        assert.equal(l2.length, 1);
        assert.equal(l1[0]!.id, l2[0]!.id);
        assert.ok(hasOwnership(ndb, first.attachment.id, 'thought', t2));
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('rename changes the shared title only; ownership stays', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const a = createAttachment(ndb, 'thought', t, { kind: 'url', url: 'https://e/doc' }, USER);
        const updated = updateAttachment(ndb, a.id, { title: 'Новое имя' }, USER);
        assert.equal(updated.title, 'Новое имя');
        assert.equal(updated.url, 'https://e/doc');
        assert.ok(hasOwnership(ndb, a.id, 'thought', t));
        assert.equal(listAttachments(ndb, 'thought', t)[0]!.title, 'Новое имя');
      } finally {
        ndb.close();
      }
    });

    // --- дедуп и судьба файла МЕЖДУ слоями (0.12.1, ADR e3a35864) ------------

    const LAYER_A = '11111111-1111-4111-8111-aaaaaaaaaaaa';
    const LAYER_B = '22222222-2222-4222-8222-bbbbbbbbbbbb';
    const LAYER_SERVICE = '33333333-3333-4333-8333-cccccccccccc';

    /** Вставить строку слоя (is_service по умолчанию 0). */
    function seedLayerRow(
      ndb: NetworkDb,
      id: string,
      parentId: string,
      service = false,
    ): void {
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO layers (id, parent_id, title, is_service, is_base, depth, created_by, created_at, last_activity_at)
           VALUES (?, ?, 'Слой', ?, 0, ?, 'u', ?, ?)`,
        )
        .run(id, parentId, service ? 1 : 0, parentId === BASE_LAYER_ID ? 1 : 2, now, now);
    }

    it('dedup reuses a row found in another layer (raw search across layers, materializes across branches)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-xl-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-xl', path.join(tmp, 'data.db'));
      try {
        // Истинные братья: A и B — оба прямые дети основы.
        seedLayerRow(ndb, LAYER_A, BASE_LAYER_ID);
        seedLayerRow(ndb, LAYER_B, BASE_LAYER_ID);
        const ownerBase = seedThought(ndb, 'Владелец основы');
        const ownerA = seedThought(ndb, 'Владелец A');
        const ownerA2 = seedThought(ndb, 'Владелец A2');
        const ownerB = seedThought(ndb, 'Владелец B');
        const ownerA3 = seedThought(ndb, 'Владелец A3');
        const ownerBase3 = seedThought(ndb, 'Владелец основы 3');

        const upload = (
          owner: string,
          bytes: string,
        ): { id: string; file_path: string | null; reused: boolean } => {
          const r = createAttachmentFileResult(
            ndb,
            'thought',
            owner,
            { title: 'x', mime_type: 'image/png', data_base64: Buffer.from(bytes).toString('base64') },
            USER,
          );
          return { id: r.attachment.id, file_path: r.attachment.file_path, reused: r.reused };
        };

        // S1. Подъём к предку: строка в ОСНОВЕ, загрузка в ПОТОМКЕ A — строка
        //     видна через цепочку, материализация не нужна.
        ndb.useLayer(BASE_LAYER_ID);
        const baseRow = upload(ownerBase, 'payload-ancestor');
        assert.equal(baseRow.reused, false);
        ndb.useLayer(LAYER_A);
        const inA = upload(ownerA, 'payload-ancestor');
        assert.equal(inA.reused, true, 'S1: предок виден из потомка');
        assert.equal(inA.id, baseRow.id);
        assert.notEqual(getAttachment(ndb, inA.id), null, 'S1: вложение видно в слое A');
        assert.equal(listAttachments(ndb, 'thought', ownerA).length, 1, 'S1: listAttachments=1');

        // S2. Брат→брат: строка в СЛОЕ A, загрузка в СЛОЕ B (вне цепочки) —
        //     строка МАТЕРИАЛИЗУЕТСЯ в B, затем видна.
        ndb.useLayer(LAYER_A);
        const aRow = upload(ownerA2, 'payload-sibling');
        assert.equal(aRow.reused, false);
        ndb.useLayer(LAYER_B);
        const inB = upload(ownerB, 'payload-sibling');
        assert.equal(inB.reused, true, 'S2: брат переиспользован');
        assert.equal(inB.id, aRow.id);
        assert.notEqual(getAttachment(ndb, inB.id), null, 'S2: вложение видно в слое B');
        assert.equal(listAttachments(ndb, 'thought', ownerB).length, 1, 'S2: listAttachments=1');

        // S3. Потомок→предок: строка в СЛОЕ A, загрузка в ОСНОВЕ (вне цепочки
        //     основы) — материализуется в основу, затем видна.
        ndb.useLayer(LAYER_A);
        const a2Row = upload(ownerA3, 'payload-up');
        assert.equal(a2Row.reused, false);
        ndb.useLayer(BASE_LAYER_ID);
        const upBase = upload(ownerBase3, 'payload-up');
        assert.equal(upBase.reused, true, 'S3: строка из потомка переиспользована');
        assert.equal(upBase.id, a2Row.id);
        assert.notEqual(getAttachment(ndb, upBase.id), null, 'S3: вложение видно в основе');
        assert.equal(listAttachments(ndb, 'thought', ownerBase3).length, 1, 'S3: listAttachments=1');

        // Байты не дублируются: на каждый payload — ровно один физический файл.
        const files = new Set(
          (
            ndb
              .prepare(
                'SELECT DISTINCT file_path FROM attachments WHERE content_hash IS NOT NULL AND deleted = 0',
              )
              .all() as { file_path: string }[]
          ).map((r) => r.file_path),
        );
        assert.equal(files.size, 3, 'три разных payload → три файла');
        // Владения — в своих слоях.
        const ownedIn = (ownerId: string, layerId: string): boolean =>
          ndb
            .prepare(
              'SELECT 1 FROM attachment_owners WHERE attachment_id = ? AND owner_id = ? AND layer_id = ?',
            )
            .get(baseRow.id, ownerId, layerId) !== undefined;
        assert.ok(ownedIn(ownerBase, BASE_LAYER_ID));
        assert.ok(ownedIn(ownerA, LAYER_A), 'S1: владение в слое A');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('dedup does not reuse a tombstoned row (deleted = 0 only)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-tomb-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-tomb', path.join(tmp, 'data.db'));
      try {
        seedLayerRow(ndb, LAYER_A, BASE_LAYER_ID);
        const owner = seedThought(ndb, 'Владелец');
        const b64 = Buffer.from('tombstone-bytes').toString('base64');
        ndb.useLayer(LAYER_A);
        const first = createAttachmentFileResult(
          ndb,
          'thought',
          owner,
          { title: 'x', mime_type: 'image/png', data_base64: b64 },
          USER,
        );
        assert.equal(first.reused, false);
        // Снятие единственного владельца в слое → надгробие строки вложения.
        const r = removeOwner(ndb, first.attachment.id, 'thought', owner);
        assert.equal(r.removed, true);
        assert.equal(getAttachment(ndb, first.attachment.id), null);

        // Повторная загрузка тех же байт: НЕ reused (надгробие не переиспользуем),
        // создаётся свежая строка, видимая в слое.
        const again = createAttachmentFileResult(
          ndb,
          'thought',
          owner,
          { title: 'x', mime_type: 'image/png', data_base64: b64 },
          USER,
        );
        assert.equal(again.reused, false, 'надгробие не переиспользуется');
        assert.notEqual(again.attachment.id, first.attachment.id);
        assert.notEqual(getAttachment(ndb, again.attachment.id), null);
        assert.equal(listAttachments(ndb, 'thought', owner).length, 1);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('removeOwner ignores SERVICE layers when deciding the file fate (1d0620a8)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-svc-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-svc', path.join(tmp, 'data.db'));
      try {
        seedLayerRow(ndb, LAYER_SERVICE, BASE_LAYER_ID, true);
        const owner = seedThought(ndb, 'Владелец');
        const other = seedThought(ndb, 'Другой');
        const up = createAttachmentFileResult(
          ndb,
          'thought',
          owner,
          { title: 'p', mime_type: 'image/png', data_base64: Buffer.from('svc-bytes').toString('base64') },
          USER,
        ).attachment;
        const fp = up.file_path!;
        // Копия строки владения в служебном (резервном) слое — как её кладёт
        // merge-резерв. Она НЕ должна удерживать файл.
        ndb
          .prepare(
            `INSERT INTO attachment_owners
               (id, layer_id, deleted, base_version, attachment_id, owner_type, owner_id, position, created_at, created_by)
             VALUES (?, ?, 0, 0, ?, 'thought', ?, 0, ?, 'u')`,
          )
          .run(randomUUID(), LAYER_SERVICE, up.id, other, new Date().toISOString());

        const r = removeOwner(ndb, up.id, 'thought', owner);
        assert.deepEqual(r, { removed: true, attachment_deleted: true });
        assert.equal(getAttachment(ndb, up.id), null);
        assert.equal(hasLiveOwnershipAnywhere(ndb, up.id), false);
        assert.equal(existsSync(fp), false, 'служебный слой не удерживает файл');
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('removing then re-adding the same ownership in a layer does not collide (S4/S5)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-revive-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-revive', path.join(tmp, 'data.db'));
      try {
        seedLayerRow(ndb, LAYER_A, BASE_LAYER_ID);
        const owner = seedThought(ndb, 'Владелец');
        const b64 = Buffer.from('revive-bytes').toString('base64');

        // Вложение живёт в ОСНОВЕ (владелец — owner), видно и в слое A.
        ndb.useLayer(BASE_LAYER_ID);
        const att = createAttachmentFileResult(
          ndb,
          'thought',
          owner,
          { title: 'x', mime_type: 'image/png', data_base64: b64 },
          USER,
        ).attachment;

        // --- S5: removeOwner → addOwners той же пары в слое ------------------
        ndb.useLayer(LAYER_A);
        const r = removeOwner(ndb, att.id, 'thought', owner);
        assert.equal(r.removed, true);
        // Надгробная строка владения физически осталась в слое A.
        const tomb = ndb
          .prepare(
            'SELECT deleted FROM attachment_owners WHERE attachment_id = ? AND owner_id = ? AND layer_id = ?',
          )
          .get(att.id, owner, LAYER_A) as { deleted: number } | undefined;
        assert.equal(tomb?.deleted, 1, 'в слое A надгробие владения');

        const added = addOwners(ndb, att.id, 'thought', [owner], USER);
        assert.equal(added.skipped.length, 0, 'S5: владение возвращено без throw');
        assert.ok(hasOwnership(ndb, att.id, 'thought', owner), 'S5: владение живо в слое A');
        assert.equal(listAttachments(ndb, 'thought', owner).length, 1, 'S5: listAttachments=1');
        assert.equal(
          (
            ndb
              .prepare(
                'SELECT deleted FROM attachment_owners WHERE attachment_id = ? AND owner_id = ? AND layer_id = ?',
              )
              .get(att.id, owner, LAYER_A) as { deleted: number }
          ).deleted,
          0,
          'S5: надгробие воскрешено',
        );

        // --- S4: снять владение в слое → повторная загрузка тех же байт ------
        removeOwner(ndb, att.id, 'thought', owner);
        const again = createAttachmentFileResult(
          ndb,
          'thought',
          owner,
          { title: 'x', mime_type: 'image/png', data_base64: b64 },
          USER,
        );
        assert.equal(again.reused, true, 'S4: байты переиспользованы, без throw');
        assert.equal(again.attachment.id, att.id);
        assert.notEqual(getAttachment(ndb, att.id), null, 'S4: вложение видно в слое A');
        assert.equal(listAttachments(ndb, 'thought', owner).length, 1, 'S4: listAttachments=1');

        // Основу не задели: владение и строка вложения там живы.
        ndb.useLayer(BASE_LAYER_ID);
        assert.ok(hasOwnership(ndb, att.id, 'thought', owner), 'основа не затронута');
        assert.notEqual(getAttachment(ndb, att.id), null);
      } finally {
        ndb.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('каталог вложений — ссылка наружу: чтение, запись, хеш и копирование отвергаются (75d37f9b)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-link-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'etn-att-link-out-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-link', path.join(tmp, 'data.db'));
      const link = path.join(tmp, 'attachments');
      const secret = path.join(outside, 'secret.txt');
      writeFileSync(secret, 'outside secret', 'utf8');
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      try {
        const t = seedThought(ndb);
        // Загрузка: FORBIDDEN с контрактом вложения, наружу ничего не пишется.
        assert.throws(
          () =>
            createAttachmentFile(
              ndb,
              'thought',
              t,
              {
                title: 'x',
                mime_type: 'text/plain',
                data_base64: Buffer.from('new bytes').toString('base64'),
              },
              USER,
            ),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'FORBIDDEN');
            const details = err.details as { field?: string; reason?: string } | undefined;
            assert.equal(details?.field, 'file_path');
            assert.equal(details?.reason, 'not_server_stored');
            return true;
          },
        );
        assert.deepEqual(readdirSync(outside), ['secret.txt'], 'наружу ничего не записано');

        // Строка на файл в каталоге-цели: хеш/чтение/raw/удаление/запись — отказ.
        const row = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: secret, mime_type: 'text/plain', title: 'ссылка' },
          USER,
        );
        assert.equal(isServerStoredAttachmentPath(ndb, secret), false);
        assert.throws(
          () => getAttachmentContent(ndb, row.id),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'NOT_FOUND' &&
            (err.details as { reason?: string } | undefined)?.reason === 'not_server_stored',
        );
        assert.throws(
          () => getAttachmentRawByPath(ndb, secret),
          (err: unknown) => err instanceof EtnError && err.code === 'NOT_FOUND',
        );
        assert.throws(
          () =>
            updateAttachmentContent(ndb, row.id, {
              data_base64: Buffer.from('hack').toString('base64'),
            }),
          (err: unknown) => err instanceof EtnError && err.code === 'NOT_FOUND',
        );
        removeStoredFile(ndb, 'file', secret);
        assert.equal(readFileSync(secret, 'utf8'), 'outside secret', 'цель ссылки не тронута');

        // Копирование через ссылку-каталог: копия не планируется и не пишется.
        const copier = new AttachmentFileCopier(ndb, link, () => undefined);
        assert.equal(copier.resolveFilePath(secret), secret, 'копия не планируется');
        assert.deepEqual(copier.pendingCopies(), []);
        copier.commit();
        assert.deepEqual(readdirSync(outside), ['secret.txt'], 'наружу ничего не скопировано');
      } finally {
        ndb.close();
        rmSync(link, { force: true });
        rmSync(tmp, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('каталог вложений — ссылка наружу: отсутствующий файл в цели — NOT_FOUND, а не 422 (75d37f9b)', () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'etn-att-p2-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'etn-att-p2-out-'));
      const db = new DatabaseConstructor(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      const ndb = new NetworkDb(db, 'att-p2', path.join(tmp, 'data.db'));
      const link = path.join(tmp, 'attachments');
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      try {
        const t = seedThought(ndb);
        const missingViaLink = path.join(link, 'missing.txt');
        const row = createAttachment(
          ndb,
          'thought',
          t,
          { kind: 'file', file_path: missingViaLink, mime_type: 'text/plain', title: 'нет файла' },
          USER,
        );
        // Проверка «родитель внутри каталога» (isPathParentInsideStoredDir)
        // при каталоге-ссылке наружу не имеет права считать внешний путь
        // серверным местом: иначе отсутствующий файл даёт 422 «не читается»
        // вместо 404 с контрактом границы.
        assert.throws(
          () => getAttachmentContent(ndb, row.id),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'NOT_FOUND');
            const details = err.details as { field?: string; reason?: string } | undefined;
            assert.equal(details?.reason, 'not_server_stored');
            return true;
          },
        );
        assert.throws(
          () => getAttachmentRawByPath(ndb, missingViaLink),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'NOT_FOUND');
            assert.equal((err.details as { field?: string } | undefined)?.field, 'path');
            return true;
          },
        );
      } finally {
        ndb.close();
        rmSync(link, { force: true });
        rmSync(tmp, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });
  },
);
