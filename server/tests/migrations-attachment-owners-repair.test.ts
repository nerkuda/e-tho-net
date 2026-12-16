/**
 * Миграция 057 — ремонтный перенос владельцев вложений: строки владения для
 * вложений, импортированных без них (0.17.2, задача f227b2c7; следствие ошибки
 * 6da6de72; исправление записи импорта — a2d0e8f5).
 *
 * Между v0.12.1 (aba7fb7f — чтение вложений переведено на `attachment_owners`)
 * и a2d0e8f5 импорт `.etnx` писал только legacy-колонки `attachments`: строки
 * вложений есть, строк владения нет, и `listAttachments`/REST их не показывают.
 * Миграция 050 перенесла всё, что существовало на её момент; этот ремонт
 * добирает строки, созданные импортом позже.
 *
 * Покрывается:
 *   * до миграции импортированные вложения у владельца НЕ видны — `listAttachments`
 *     (тот же путь читает REST, `server/src/routes/attachments.ts`) возвращает
 *     только уже оформленное вложение; после миграции видны все, с прежним
 *     порядком (`position`) и видом; владение ложится в основу с legacy-полями
 *     (`owner_type`/`owner_id`/`position`/`created_at`/`created_by`), `base_version` = 0,
 *     все три вида владельца (мысль/ребро/публикация);
 *   * уже существующее владение не дублируется и не меняется;
 *   * удалённое вложение (решение заказчика 16.12.2026) получает строку
 *     владения с надгробием `deleted = 1`; само вложение не восстанавливается
 *     и пометка не снимается;
 *   * повторный запуск идемпотентен (сбрасывается только запись `_migrations`);
 *   * чистая БД и надгробное владение не трогаются: снятое осознанно владение
 *     не воскрешается, дубль пары не появляется (`UNIQUE` пары в слое).
 *
 * Пропускается, когда нативная сборка `better-sqlite3` недоступна.
 */

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { listAttachments } from '../src/domain/attachment-service.js';
import { networkMigrationsDir } from '../src/paths.js';
import { networkMigrationFilesFrom } from './migration-files.js';

/** Миграция под проверкой. */
const MIGRATION = '057_attachment_owners_backfill.sql';

/**
 * Ожидание первого прогона из состояния «строго до 057» — сам файл 057 и все
 * последующие; выводится из каталога (задача 8816c01f), а не пишется списком.
 */
const EXPECTED_APPLIED_FROM_057 = networkMigrationFilesFrom(MIGRATION);

const OWNER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
/** Другой живой владелец: им держится вложение при устаревшем зеркале на OWNER. */
const OTHER = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const LINK = '11111111-2222-4333-8444-555555555555';
const PUBLICATION = '66666666-7777-4888-8999-aaaaaaaaaaaa';
/** Рабочий дочерний слой основы (для многослойных состояний). */
const LAYER_A = '11111111-1111-4111-8111-111111111111';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

/**
 * БД в состоянии «строго до 057»: мигратор читает каталог целиком, поэтому
 * файлы меньше 057 копируются во временный каталог и применяются оттуда —
 * так можно посадить дофиксовые строки вложений ДО ремонта.
 */
function pre057Db(warnings: string[]): Database.Database {
  const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-057-'));
  for (const file of readdirSync(networkMigrationsDir()).filter(
    (f) => f.endsWith('.sql') && f < MIGRATION,
  )) {
    cpSync(path.join(networkMigrationsDir(), file), path.join(dir, file));
  }
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerMigrationHelpers(db, { warn: (message) => warnings.push(message) });
  runMigrations(db, dir);
  rmSync(dir, { recursive: true, force: true });
  return db;
}

/** Рабочий дочерний слой LAYER_A с родителем-основой. */
function seedLayerA(db: Database.Database): void {
  db.prepare(
    `INSERT INTO layers (id, parent_id, title, is_base, is_service, depth, created_by,
       created_at, last_activity_at)
     VALUES (?, ?, 'Слой А', 0, 0, 1, 'u', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
  ).run(LAYER_A, BASE_LAYER_ID);
}

/** Строка вложения в legacy-форме: дефект импорта — только эти колонки, без владений. */
function seedAttachment(
  db: Database.Database,
  a: {
    id: string;
    ownerType: 'thought' | 'link' | 'publication';
    ownerId: string;
    position: number;
    layerId?: string;
    kind?: 'url' | 'file';
    url?: string;
    filePath?: string;
    title?: string;
    deleted?: number;
    createdAt?: string;
    createdBy?: string;
  },
): void {
  const createdAt = a.createdAt ?? '2026-01-01T00:00:00.000Z';
  const createdBy = a.createdBy ?? 'importer';
  db.prepare(
    `INSERT INTO attachments (id, layer_id, deleted, base_version, owner_type, owner_id,
       kind, url, file_path, title, position, created_at, created_by, updated_by,
       created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    a.id,
    a.layerId ?? BASE_LAYER_ID,
    a.deleted ?? 0,
    a.ownerType,
    a.ownerId,
    a.kind ?? 'url',
    a.url ?? null,
    a.filePath ?? null,
    a.title ?? null,
    a.position,
    createdAt,
    createdBy,
    createdBy,
    Date.parse(createdAt),
    Date.parse(createdAt),
  );
}

/** Строка владения (attachment_owners) — уже оформленное или снятое владение. */
function seedOwnership(
  db: Database.Database,
  o: {
    id: string;
    attachmentId: string;
    ownerType: 'thought' | 'link' | 'publication';
    ownerId: string;
    position: number;
    layerId?: string;
    deleted?: number;
  },
): void {
  db.prepare(
    `INSERT INTO attachment_owners (id, layer_id, deleted, base_version, attachment_id,
       owner_type, owner_id, position, created_at, created_by)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', 'canonical')`,
  ).run(
    o.id,
    o.layerId ?? BASE_LAYER_ID,
    o.deleted ?? 0,
    o.attachmentId,
    o.ownerType,
    o.ownerId,
    o.position,
  );
}

/** Строки владения вложения (все слои) — как их видит физическая таблица. */
function ownershipRows(
  db: Database.Database,
  attachmentId: string,
): Array<{
  id: string;
  layer_id: string;
  deleted: number;
  base_version: number;
  owner_type: string;
  owner_id: string;
  position: number;
  created_at: string;
  created_by: string;
}> {
  return db
    .prepare(
      `SELECT id, layer_id, deleted, base_version, owner_type, owner_id, position,
              created_at, created_by
         FROM attachment_owners
        WHERE attachment_id = ?
        ORDER BY layer_id, id`,
    )
    .all(attachmentId) as Array<{
    id: string;
    layer_id: string;
    deleted: number;
    base_version: number;
    owner_type: string;
    owner_id: string;
    position: number;
    created_at: string;
    created_by: string;
  }>;
}

/** Пометка удаления физической строки вложения. */
function attachmentDeleted(db: Database.Database, attachmentId: string): number | undefined {
  return (
    db.prepare('SELECT deleted FROM attachments WHERE id = ? AND layer_id = ?').get(
      attachmentId,
      BASE_LAYER_ID,
    ) as { deleted: number } | undefined
  )?.deleted;
}

/** Идентификаторы вложений владельца в порядке доменного чтения. */
function visibleIds(ndb: NetworkDb, ownerType: 'thought' | 'link' | 'publication', ownerId: string): string[] {
  return listAttachments(ndb, ownerType, ownerId).map((a) => a.id);
}

describe(
  'migration 057 — backfill владельцев вложений (задача f227b2c7)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('возвращает невидимые вложения владельцам с прежним порядком и не дублирует существующие', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        seedAttachment(db, {
          id: 'at-first',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 5,
          url: 'https://example.test/first',
          title: 'Первый',
          createdAt: '2026-01-02T00:00:00.000Z',
        });
        seedAttachment(db, {
          id: 'at-second',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 0,
          kind: 'file',
          filePath: '/files/second.bin',
          title: 'Второй',
          createdAt: '2026-01-03T00:00:00.000Z',
        });
        seedAttachment(db, {
          id: 'at-link',
          ownerType: 'link',
          ownerId: LINK,
          position: 2,
          url: 'https://example.test/link',
          createdAt: '2026-01-04T00:00:00.000Z',
        });
        seedAttachment(db, {
          id: 'at-pub',
          ownerType: 'publication',
          ownerId: PUBLICATION,
          position: 0,
          url: 'https://example.test/pub',
          createdAt: '2026-01-05T00:00:00.000Z',
        });
        // Нормальное вложение: владение уже оформлено канонической записью.
        seedAttachment(db, {
          id: 'at-owned',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 1,
          url: 'https://example.test/owned',
          createdAt: '2026-01-06T00:00:00.000Z',
        });
        seedOwnership(db, {
          id: 'own-existing',
          attachmentId: 'at-owned',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 1,
        });

        const ndb = new NetworkDb(db, 'net', ':memory:', BASE_LAYER_ID);

        // До ремонта: импортированные вложения невидимы — красный сценарий DoD.
        assert.deepEqual(visibleIds(ndb, 'thought', OWNER), ['at-owned']);
        assert.deepEqual(visibleIds(ndb, 'link', LINK), []);

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, EXPECTED_APPLIED_FROM_057);

        // Вложения у владельцев видны, порядок — по ownership.position.
        assert.deepEqual(visibleIds(ndb, 'thought', OWNER), ['at-second', 'at-owned', 'at-first']);
        assert.deepEqual(visibleIds(ndb, 'link', LINK), ['at-link']);
        assert.deepEqual(visibleIds(ndb, 'publication', PUBLICATION), ['at-pub']);

        // Владение ложится в основу из legacy-колонок; надгробие не выставлено.
        const expected: Array<{
          id: string;
          ownerType: 'thought' | 'link' | 'publication';
          ownerId: string;
          position: number;
          createdAt: string;
        }> = [
          { id: 'at-first', ownerType: 'thought', ownerId: OWNER, position: 5, createdAt: '2026-01-02T00:00:00.000Z' },
          { id: 'at-second', ownerType: 'thought', ownerId: OWNER, position: 0, createdAt: '2026-01-03T00:00:00.000Z' },
          { id: 'at-link', ownerType: 'link', ownerId: LINK, position: 2, createdAt: '2026-01-04T00:00:00.000Z' },
          { id: 'at-pub', ownerType: 'publication', ownerId: PUBLICATION, position: 0, createdAt: '2026-01-05T00:00:00.000Z' },
        ];
        for (const exp of expected) {
          const rows = ownershipRows(db, exp.id);
          assert.equal(rows.length, 1, `${exp.id}: ровно одна строка владения`);
          const row = rows[0]!;
          assert.match(row.id, UUID_RE, `${exp.id}: новый логический id`);
          assert.equal(row.layer_id, BASE_LAYER_ID, `${exp.id}: владение в основе`);
          assert.equal(row.deleted, 0, `${exp.id}: живое владение`);
          assert.equal(row.base_version, 0, `${exp.id}: строка создана в основе`);
          assert.equal(row.owner_type, exp.ownerType);
          assert.equal(row.owner_id, exp.ownerId);
          assert.equal(row.position, exp.position, `${exp.id}: прежняя позиция`);
          assert.equal(row.created_at, exp.createdAt, `${exp.id}: время владения из legacy-строки`);
          assert.equal(row.created_by, 'importer', `${exp.id}: автор из legacy-строки`);
        }

        // Уже оформленное владение не задвоено и не изменено.
        const existing = ownershipRows(db, 'at-owned');
        assert.equal(existing.length, 1);
        assert.equal(existing[0]!.id, 'own-existing');
        assert.equal(existing[0]!.created_by, 'canonical');

        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM attachment_owners').get() as { c: number }).c,
          5,
          'по строке владения на вложение',
        );
        assert.deepEqual(warnings, [], 'миграция не предупреждает');
      } finally {
        db.close();
      }
    });

    it('создаёт владение и для удалённого вложения, не восстанавливая его', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        seedAttachment(db, {
          id: 'at-gone',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 3,
          url: 'https://example.test/gone',
          deleted: 1,
          createdAt: '2026-01-07T00:00:00.000Z',
        });

        const ndb = new NetworkDb(db, 'net', ':memory:', BASE_LAYER_ID);
        assert.deepEqual(visibleIds(ndb, 'thought', OWNER), [], 'удалённое вложение не видно');
        assert.equal(attachmentDeleted(db, 'at-gone'), 1);

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, EXPECTED_APPLIED_FROM_057);

        // Решение заказчика 16.12.2026: строка владения есть, надгробие повторено.
        const rows = ownershipRows(db, 'at-gone');
        assert.equal(rows.length, 1);
        const row = rows[0]!;
        assert.equal(row.layer_id, BASE_LAYER_ID);
        assert.equal(row.deleted, 1, 'надгробие владения повторяет пометку вложения');
        assert.equal(row.position, 3);
        assert.equal(row.created_at, '2026-01-07T00:00:00.000Z');
        assert.equal(row.created_by, 'importer');

        // Вложение НЕ восстановлено: пометка на месте, в чтении его нет.
        assert.equal(attachmentDeleted(db, 'at-gone'), 1, 'пометка удаления не снята');
        assert.deepEqual(visibleIds(ndb, 'thought', OWNER), [], 'вложение не вернулось в чтение');
        assert.deepEqual(warnings, []);
      } finally {
        db.close();
      }
    });

    it('повторный запуск идемпотентен: новых строк и изменений нет', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        seedAttachment(db, {
          id: 'at-idem',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 4,
          url: 'https://example.test/idem',
        });

        const first = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(first.applied, EXPECTED_APPLIED_FROM_057);
        assert.equal(ownershipRows(db, 'at-idem').length, 1, 'ремонт выполнен');

        const snapshot = (): unknown => ({
          owners: db
            .prepare(
              `SELECT pk, id, layer_id, deleted, base_version, attachment_id, owner_type,
                      owner_id, position, created_at, created_by
                 FROM attachment_owners ORDER BY pk`,
            )
            .all(),
          attachments: db.prepare('SELECT pk, id, deleted, position FROM attachments ORDER BY pk').all(),
        });
        const before = snapshot();

        // Прямой повтор: снимается только запись о применении файла.
        db.prepare('DELETE FROM _migrations WHERE name = ?').run(MIGRATION);
        const second = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(second.applied, [MIGRATION]);
        assert.deepEqual(snapshot(), before, 'повторный прогон ничего не меняет');
        assert.deepEqual(warnings, []);
      } finally {
        db.close();
      }
    });

    it('БД без невидимых вложений не меняется; снятое владение не воскрешается', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        // Канонически оформленное вложение.
        seedAttachment(db, {
          id: 'at-canonical',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 0,
          url: 'https://example.test/canonical',
        });
        seedOwnership(db, {
          id: 'own-canonical',
          attachmentId: 'at-canonical',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 0,
        });
        // Владение снято осознанно (надгробие), строка вложения ещё жива:
        // UNIQUE пары не даст создать вторую строку, а воскрешать снятое
        // владение ремонт не вправе («ничего не переписывать»).
        seedAttachment(db, {
          id: 'at-detached',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 1,
          url: 'https://example.test/detached',
        });
        seedOwnership(db, {
          id: 'own-detached',
          attachmentId: 'at-detached',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 1,
          deleted: 1,
        });

        const snapshot = (): unknown =>
          db
            .prepare(
              `SELECT pk, id, layer_id, deleted, base_version, attachment_id, owner_type,
                      owner_id, position, created_at, created_by
                 FROM attachment_owners ORDER BY pk`,
            )
            .all();
        const before = snapshot();

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, EXPECTED_APPLIED_FROM_057);

        assert.deepEqual(snapshot(), before, 'строки владений не тронуты');
        assert.deepEqual(
          ownershipRows(db, 'at-detached').map((r) => r.deleted),
          [1],
          'надгробие на месте, дубля нет',
        );

        const ndb = new NetworkDb(db, 'net', ':memory:', BASE_LAYER_ID);
        assert.deepEqual(
          visibleIds(ndb, 'thought', OWNER),
          ['at-canonical'],
          'снятое владение в чтение не вернулось',
        );
        assert.deepEqual(warnings, []);
      } finally {
        db.close();
      }
    });

    it('живое владение другого владельца: устаревшее legacy-зеркало не ремонтируется', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        seedLayerA(db);
        // Строка основы с устаревшим зеркалом на OWNER: владение первичным
        // владельцем снято/переехало (`addOwners`/`removeOwner` зеркало не
        // обновляют), а вложение живо под ДРУГИМ владельцем — в рабочем слое.
        seedAttachment(db, {
          id: 'at-mirror',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 2,
          url: 'https://example.test/mirror',
        });
        seedOwnership(db, {
          id: 'own-other',
          attachmentId: 'at-mirror',
          ownerType: 'thought',
          ownerId: OTHER,
          position: 4,
          layerId: LAYER_A,
        });

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, EXPECTED_APPLIED_FROM_057);

        // Владение OWNER по зеркалу не создано ни в одном слое: у вложения уже
        // есть живое владение, ремонт не нужен, а мёртвого/снятого владельца
        // оживлять нельзя (страж первого NOT EXISTS).
        const rows = ownershipRows(db, 'at-mirror');
        assert.equal(rows.length, 1, 'ровно одно владение — существующее');
        assert.equal(rows[0]!.id, 'own-other');
        assert.equal(rows[0]!.owner_id, OTHER);
        assert.equal(rows[0]!.layer_id, LAYER_A, 'чужое владение не тронуто');

        const ndbChild = new NetworkDb(db, 'net', ':memory:', LAYER_A);
        assert.deepEqual(visibleIds(ndbChild, 'thought', OWNER), [], 'зеркальный владелец не ожил');
        assert.deepEqual(
          visibleIds(ndbChild, 'thought', OTHER),
          ['at-mirror'],
          'вложение осталось у действительного владельца',
        );
        assert.deepEqual(warnings, []);
      } finally {
        db.close();
      }
    });

    it('две физические строки одного вложения без владений: одна строка владения, без падения на UNIQUE', () => {
      const warnings: string[] = [];
      const db = pre057Db(warnings);
      try {
        seedLayerA(db);
        // Одно логическое вложение, две физические строки (основа + теневой
        // слой), владений нет. Зеркальные пары: одинаковые и разные.
        seedAttachment(db, {
          id: 'at-shadow-same',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 5,
          createdAt: '2026-02-01T00:00:00.000Z',
          createdBy: 'base-importer',
        });
        seedAttachment(db, {
          id: 'at-shadow-same',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 1,
          layerId: LAYER_A,
          createdAt: '2026-02-01T00:00:00.000Z',
          createdBy: 'layer-importer',
        });
        seedAttachment(db, {
          id: 'at-shadow-diff',
          ownerType: 'thought',
          ownerId: OWNER,
          position: 0,
          layerId: BASE_LAYER_ID,
        });
        seedAttachment(db, {
          id: 'at-shadow-diff',
          ownerType: 'thought',
          ownerId: OTHER,
          position: 7,
          layerId: LAYER_A,
        });

        // До правки на этом снимке миграция падала на UNIQUE пары (обе строки
        // проецировались в основу с одной парой) или плодила двух владельцев.
        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, EXPECTED_APPLIED_FROM_057);

        // Берётся строка основы: она авторитетна (импорт пишет в основу), а
        // вторая строка — слоевой слепок с тем же логическим id.
        const same = ownershipRows(db, 'at-shadow-same');
        assert.equal(same.length, 1, 'одна строка владения на логическое вложение');
        assert.equal(same[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(same[0]!.owner_id, OWNER);
        assert.equal(same[0]!.position, 5, 'поля — из строки основы');
        assert.equal(same[0]!.created_by, 'base-importer');

        const diff = ownershipRows(db, 'at-shadow-diff');
        assert.equal(diff.length, 1, 'зеркало слоевой строки вторым владельцем не стало');
        assert.equal(diff[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(diff[0]!.owner_id, OWNER, 'взят владелец строки основы');
        assert.equal(diff[0]!.position, 0);

        // В чтении из дочернего слоя каждое вложение — ровно один раз.
        const ndbChild = new NetworkDb(db, 'net', ':memory:', LAYER_A);
        const visible = visibleIds(ndbChild, 'thought', OWNER);
        assert.deepEqual([...visible].sort(), ['at-shadow-diff', 'at-shadow-same']);
        assert.deepEqual(visibleIds(ndbChild, 'thought', OTHER), [], 'второго владельца нет');
        assert.deepEqual(warnings, []);
      } finally {
        db.close();
      }
    });
  },
);
