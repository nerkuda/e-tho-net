/**
 * Регресс ошибки fb21b6ba: миграционный хеш вложения (`etn_file_sha256`,
 * миграция 050) применяет ту же границу каталога вложений, что и продуктовый
 * `fileContentHash`: файл вне каталога вложений сети (внешний путь или путь
 * через junction/симлинк наружу) получает `content_hash = NULL` и в
 * дедупликацию не попадает.
 *
 * Проверка идёт через продуктовое открытие сети (`openNetworkDb`): до 050 в
 * файловой БД лежат строки вложений, затем мигратор применяет 050 с контекстом
 * `attachmentsDir`; после — проверяем хеши и повторную загрузку тех же байт.
 *
 * Круг 2 (блокер 1): на уже смигрированной базе, где 050 применена старой
 * версией и внешний файл получил `content_hash`, миграция 059 пересчитывает
 * хеш с границей каталога (внешний → NULL), а `findReusableByHash` защитно
 * проверяет путь кандидата — даже «отравленная» строка не даёт `reused`.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { closeNetworkDb, openNetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { createAttachmentFileResult } from '../src/domain/attachment-service.js';
import { networkDbPath, networkDir, networkMigrationsDir } from '../src/paths.js';

const USER = 'u';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Вставить строку вложения в до-050 схему (без content_hash). */
function insertPre050Attachment(
  db: Database.Database,
  row: { id: string; kind: 'file' | 'url'; filePath?: string | null; url?: string | null },
): void {
  db.prepare(
    `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, file_path,
                              title, position, created_at, created_by)
     VALUES (?, ?, 'thought', 'owner-pre050', ?, ?, ?, ?, 0, '2026-01-01T00:00:00.000Z', 'u')`,
  ).run(
    row.id,
    BASE_LAYER_ID,
    row.kind,
    row.url ?? null,
    row.filePath ?? null,
    row.id,
  );
}

/** Подготовить файловую БД сети строго до миграции 050. */
function seedPre050Db(
  dataDir: string,
  networkId: string,
  seed: (db: Database.Database) => void,
): void {
  mkdirSync(path.join(networkDir(dataDir, networkId), 'attachments'), { recursive: true });
  const db = new Database(networkDbPath(dataDir, networkId));
  const migDir = mkdtempSync(path.join(tmpdir(), 'etn-pre050-'));
  try {
    db.pragma('foreign_keys = ON');
    for (const file of readdirSync(networkMigrationsDir()).filter(
      (f) => f.endsWith('.sql') && f < '050',
    )) {
      cpSync(path.join(networkMigrationsDir(), file), path.join(migDir, file));
    }
    registerMigrationHelpers(db);
    runMigrations(db, migDir);
    seed(db);
  } finally {
    db.close();
    rmSync(migDir, { recursive: true, force: true });
  }
}

/**
 * Симулировать БД, где миграция 050 уже применена старой версией 0.12.1–0.17.2:
 * строки вставляются до 050, а сама 050 выполняется с широким контекстом
 * `attachmentsDir = dataDir` — старое чтение без границы каталога считало хеш
 * любого пути, поэтому внешний файл получает `content_hash` и запись 050 в
 * `_migrations`. Дальнейшие миграции (включая ремонтную 059) применяет
 * продуктовый `openNetworkDb` при открытии сети.
 */
function seedOld050Db(
  dataDir: string,
  networkId: string,
  seed: (db: Database.Database) => void,
): void {
  mkdirSync(path.join(networkDir(dataDir, networkId), 'attachments'), { recursive: true });
  const db = new Database(networkDbPath(dataDir, networkId));
  const migDir = mkdtempSync(path.join(tmpdir(), 'etn-old050-'));
  const source = networkMigrationsDir();
  const all = readdirSync(source).filter((f) => f.endsWith('.sql'));
  const copy = (file: string): void => {
    cpSync(path.join(source, file), path.join(migDir, file));
  };
  try {
    db.pragma('foreign_keys = ON');
    for (const file of all.filter((f) => Number(f.slice(0, 3)) < 50)) copy(file);
    registerMigrationHelpers(db, { attachmentsDir: dataDir, dataDir });
    runMigrations(db, migDir);
    seed(db);
    for (const file of all.filter((f) => Number(f.slice(0, 3)) === 50)) copy(file);
    runMigrations(db, migDir);
  } finally {
    db.close();
    rmSync(migDir, { recursive: true, force: true });
  }
}

function seedThought(ndb: ReturnType<typeof openNetworkDb>): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, 't', 't', 1, 0, 0, 1, '2026-01-01T00:00:00.000Z', 'u',
               '2026-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id);
  return id;
}

describe(
  'миграционный хеш вложения: граница каталога вложений (fb21b6ba)',
  { skip: !nativeAvailable() },
  () => {
    it('050 хеширует файл внутри каталога вложений; внешний путь и junction наружу → NULL', () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-mig-hash-boundary-'));
      const networkId = randomUUID();
      const attDir = path.join(networkDir(dataDir, networkId), 'attachments');
      const extDir = path.join(dataDir, 'external');
      mkdirSync(attDir, { recursive: true });
      mkdirSync(extDir, { recursive: true });
      const innerPayload = Buffer.from('ETN inner attachment payload', 'utf8');
      const outerPayload = Buffer.from('external secret bytes', 'utf8');
      const escapedPayload = Buffer.from('escaped secret bytes', 'utf8');
      const innerPath = path.join(attDir, 'inner.bin');
      const outerPath = path.join(extDir, 'outer.bin');
      const escapedPath = path.join(extDir, 'escaped.bin');
      writeFileSync(innerPath, innerPayload);
      writeFileSync(outerPath, outerPayload);
      writeFileSync(escapedPath, escapedPayload);
      const escapeLink = path.join(attDir, 'escape');
      symlinkSync(extDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
      const viaLinkPath = path.join(escapeLink, 'escaped.bin');

      seedPre050Db(dataDir, networkId, (db) => {
        insertPre050Attachment(db, { id: 'at-inner', kind: 'file', filePath: innerPath });
        insertPre050Attachment(db, { id: 'at-outer', kind: 'file', filePath: outerPath });
        insertPre050Attachment(db, { id: 'at-via-link', kind: 'file', filePath: viaLinkPath });
        insertPre050Attachment(db, {
          id: 'at-missing-inner',
          kind: 'file',
          filePath: path.join(attDir, 'nope.bin'),
        });
        insertPre050Attachment(db, { id: 'at-url', kind: 'url', url: 'https://example.test/x' });
      });

      try {
        const ndb = openNetworkDb(dataDir, networkId);
        const rows = ndb
          .prepare('SELECT id, content_hash FROM attachments ORDER BY id')
          .all() as Array<{ id: string; content_hash: string | null }>;
        const byId = new Map(rows.map((r) => [r.id, r.content_hash]));
        assert.equal(byId.get('at-inner'), sha256(innerPayload), 'файл внутри каталога хешируется');
        assert.equal(byId.get('at-outer'), null, 'внешний путь хеша не получает');
        assert.equal(byId.get('at-via-link'), null, 'junction из каталога наружу не хешируется');
        assert.equal(byId.get('at-missing-inner'), null, 'отсутствующий файл → NULL');
        assert.equal(byId.get('at-url'), null, 'url-вложение → NULL');
      } finally {
        closeNetworkDb(networkId);
        rmSync(escapeLink, { force: true });
        rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('дедупликация не подхватывает внешний файл: повторная загрузка тех же байт создаёт новую строку', () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-mig-hash-dedup-'));
      const networkId = randomUUID();
      const extDir = path.join(dataDir, 'external');
      mkdirSync(extDir, { recursive: true });
      const payload = Buffer.from('dedup-external-bytes', 'utf8');
      const outerPath = path.join(extDir, 'outer.bin');
      writeFileSync(outerPath, payload);

      seedPre050Db(dataDir, networkId, (db) => {
        insertPre050Attachment(db, { id: 'at-external', kind: 'file', filePath: outerPath });
      });

      try {
        const ndb = openNetworkDb(dataDir, networkId);
        const migrated = ndb
          .prepare("SELECT content_hash, file_path FROM attachments WHERE id = 'at-external'")
          .get() as { content_hash: string | null; file_path: string };
        assert.equal(migrated.content_hash, null, 'внешний файл после миграции без хеша');
        assert.equal(migrated.file_path, outerPath);

        const thoughtId = seedThought(ndb);
        const upload = createAttachmentFileResult(
          ndb,
          'thought',
          thoughtId,
          {
            title: 'upload',
            mime_type: 'application/octet-stream',
            data_base64: payload.toString('base64'),
          },
          USER,
        );
        assert.equal(upload.reused, false, 'внешнее вложение не переиспользуется дедупликацией');
        assert.notEqual(upload.attachment.id, 'at-external');
        const storedDir = path.join(path.dirname(ndb.dbPath), 'attachments') + path.sep;
        assert.ok(
          upload.attachment.file_path !== null &&
            upload.attachment.file_path.startsWith(storedDir),
          'новый файл лежит в каталоге вложений сети',
        );

        const after = ndb
          .prepare("SELECT content_hash, file_path FROM attachments WHERE id = 'at-external'")
          .get() as { content_hash: string | null; file_path: string };
        assert.equal(after.content_hash, null, 'строка внешнего вложения не тронута');
        assert.equal(after.file_path, outerPath);
      } finally {
        closeNetworkDb(networkId);
        rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('старый 050: миграция 059 очищает хеш внешнего файла, загрузка тех же байт создаёт строку в каталоге', () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-old050-repair-'));
      const networkId = randomUUID();
      const attDir = path.join(networkDir(dataDir, networkId), 'attachments');
      const extDir = path.join(dataDir, 'external');
      mkdirSync(attDir, { recursive: true });
      mkdirSync(extDir, { recursive: true });
      const innerPayload = Buffer.from('inner payload for old 050', 'utf8');
      const outerPayload = Buffer.from('external payload with spurious hash', 'utf8');
      const innerPath = path.join(attDir, 'inner.bin');
      const outerPath = path.join(extDir, 'outer.bin');
      writeFileSync(innerPath, innerPayload);
      writeFileSync(outerPath, outerPayload);

      seedOld050Db(dataDir, networkId, (db) => {
        insertPre050Attachment(db, { id: 'at-inner-old', kind: 'file', filePath: innerPath });
        insertPre050Attachment(db, { id: 'at-external-old', kind: 'file', filePath: outerPath });
      });

      try {
        const ndb = openNetworkDb(dataDir, networkId);
        const migrated = ndb
          .prepare('SELECT id, content_hash, file_path FROM attachments ORDER BY id')
          .all() as Array<{ id: string; content_hash: string | null; file_path: string }>;
        const byId = new Map(migrated.map((r) => [r.id, r.content_hash]));
        assert.equal(
          byId.get('at-inner-old'),
          sha256(innerPayload),
          'внутренний файл после 059 имеет верный хеш',
        );
        assert.equal(
          byId.get('at-external-old'),
          null,
          'старый хеш внешнего файла очищен ремонтной миграцией 059',
        );
        assert.equal(
          migrated.find((r) => r.id === 'at-external-old')?.file_path,
          outerPath,
          'строка и file_path внешнего вложения не переписываются',
        );

        const thoughtId = seedThought(ndb);
        const upload = createAttachmentFileResult(
          ndb,
          'thought',
          thoughtId,
          {
            title: 'upload',
            mime_type: 'application/octet-stream',
            data_base64: outerPayload.toString('base64'),
          },
          USER,
        );
        assert.equal(upload.reused, false, 'старая внешняя строка не переиспользуется');
        assert.notEqual(upload.attachment.id, 'at-external-old');
        const storedDir = path.join(path.dirname(ndb.dbPath), 'attachments') + path.sep;
        assert.ok(
          upload.attachment.file_path !== null &&
            upload.attachment.file_path.startsWith(storedDir),
          'новая строка указывает на файл внутри каталога вложений сети',
        );
      } finally {
        closeNetworkDb(networkId);
        rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('защита findReusableByHash: внешний путь с content_hash не даёт reused даже после миграции', () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-hash-defensive-'));
      const networkId = randomUUID();
      const extDir = path.join(dataDir, 'external');
      mkdirSync(extDir, { recursive: true });
      const payload = Buffer.from('external poisoned hash bytes', 'utf8');
      const outerPath = path.join(extDir, 'outer.bin');
      writeFileSync(outerPath, payload);

      seedPre050Db(dataDir, networkId, (db) => {
        insertPre050Attachment(db, { id: 'at-external-poison', kind: 'file', filePath: outerPath });
      });

      try {
        const ndb = openNetworkDb(dataDir, networkId);
        // Моделируем «отравленную» строку: content_hash у внешнего пути остался
        // (старая база без 059 / ручная правка). Защита дедупликации обязана
        // проверить путь кандидата сама.
        ndb
          .prepare("UPDATE attachments SET content_hash = ? WHERE id = 'at-external-poison'")
          .run(sha256(payload));
        const thoughtId = seedThought(ndb);
        const upload = createAttachmentFileResult(
          ndb,
          'thought',
          thoughtId,
          {
            title: 'upload',
            mime_type: 'application/octet-stream',
            data_base64: payload.toString('base64'),
          },
          USER,
        );
        assert.equal(upload.reused, false, 'внешний кандидат с хешем не переиспользуется');
        assert.notEqual(upload.attachment.id, 'at-external-poison');
        const storedDir = path.join(path.dirname(ndb.dbPath), 'attachments') + path.sep;
        assert.ok(
          upload.attachment.file_path !== null &&
            upload.attachment.file_path.startsWith(storedDir),
          'новая строка указывает на файл внутри каталога вложений сети',
        );
      } finally {
        closeNetworkDb(networkId);
        rmSync(dataDir, { recursive: true, force: true });
      }
    });
    it('сам каталог вложений — ссылка наружу: миграционный хеш NULL (75d37f9b)', () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-mig-hash-link-'));
      const networkId = randomUUID();
      const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-mig-hash-link-out-'));
      const attDir = path.join(networkDir(dataDir, networkId), 'attachments');
      mkdirSync(path.dirname(attDir), { recursive: true });
      symlinkSync(outsideDir, attDir, process.platform === 'win32' ? 'junction' : 'dir');
      const payload = Buffer.from('secret bytes through boundary link', 'utf8');
      const outsideFile = path.join(outsideDir, 'secret.bin');
      writeFileSync(outsideFile, payload);

      seedPre050Db(dataDir, networkId, (db) => {
        insertPre050Attachment(db, { id: 'at-boundary-link', kind: 'file', filePath: outsideFile });
      });

      try {
        const ndb = openNetworkDb(dataDir, networkId);
        const row = ndb
          .prepare("SELECT content_hash FROM attachments WHERE id = 'at-boundary-link'")
          .get() as { content_hash: string | null };
        assert.equal(row.content_hash, null, 'каталог вложений — ссылка наружу: хеш NULL');
      } finally {
        closeNetworkDb(networkId);
        rmSync(attDir, { force: true });
        rmSync(dataDir, { recursive: true, force: true });
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  },
);
