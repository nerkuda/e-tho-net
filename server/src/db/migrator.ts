/**
 * Generic SQL migration runner for `better-sqlite3` databases.
 *
 * Each database (`_system.db`, per-network `data.db`) owns a `_migrations`
 * table (docs/02-data-model.md §5) that records which migration files have been
 * applied. This module applies every `*.sql` file from a directory, in
 * alphabetical order, that has not yet been recorded. Each file runs in its own
 * transaction; on failure the transaction rolls back and the row is not
 * recorded, so the next run retries from the same point.
 *
 * Two processes may open the same database concurrently (for example two
 * servers on one data directory). The per-file transaction is `BEGIN IMMEDIATE`
 * and re-checks the bookkeeping row inside the transaction, so a migration
 * committed by the other process after the initial read is skipped instead of
 * being re-executed (error cb9d1506).
 *
 * Idempotency at the checkpoint is the SQL author's responsibility
 * (`CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE`); the runner guarantees only
 * that an already-recorded migration is never re-executed.
 */

import type Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Logger } from '../logger.js';

/** Outcome of a single {@link runMigrations} call. */
export interface MigrationResult {
  /** File names applied during this run, in execution order. */
  applied: string[];
  /** File names skipped because they were already recorded. */
  skipped: string[];
}

/**
 * Error raised when a migration directory is missing or a migration fails.
 * The failing file name is included in the message; the original cause is
 * attached via `Error.cause`.
 */
export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

/** DDL for the `_migrations` bookkeeping table (idempotent). */
const MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS _migrations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL
);
`;

/** Row shape of `_migrations`. */
interface MigrationRow {
  name: string;
}

/**
 * Apply pending `*.sql` migrations from `migrationsDir` to `db`.
 *
 * Files are read in alphabetical order so that a fixed-width numeric prefix
 * (`001_`, `002_`, …) defines the application order. A file already present in
 * `_migrations` is skipped. Each pending file is executed inside a transaction;
 * the bookkeeping row is inserted in the same transaction so a failure leaves no
 * partial state.
 *
 * @param db - open `better-sqlite3` connection (system or network database).
 * @param migrationsDir - absolute path to a directory of `*.sql` files.
 * @param log - optional logger; emits one line per applied migration.
 * @returns the lists of applied and skipped file names.
 * @throws {MigrationError} if `migrationsDir` does not exist or a migration fails.
 */
export function runMigrations(
  db: Database.Database,
  migrationsDir: string,
  log?: Logger,
): MigrationResult {
  if (!existsSync(migrationsDir)) {
    throw new MigrationError(`Migrations directory does not exist: ${migrationsDir}`);
  }

  // Ensure the bookkeeping table exists, then load already-applied file names.
  db.exec(MIGRATIONS_TABLE_SQL);
  const rows = db.prepare('SELECT name FROM _migrations').all() as MigrationRow[];
  const appliedSet = new Set(rows.map((r) => r.name));

  // List *.sql files in stable alphabetical order.
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    if (appliedSet.has(file)) {
      result.skipped.push(file);
      continue;
    }

    const filePath = path.join(migrationsDir, file);
    const sql = readFileSync(filePath, 'utf8');

    // Single transaction: DDL/DML + bookkeeping row succeed or roll back together.
    // `immediate` + повторная проверка: параллельный процесс мог зафиксировать
    // эту же миграцию после нашего чтения списка (ошибка cb9d1506) — тогда DDL
    // не повторяем. `BEGIN IMMEDIATE` ждёт чужую запись (busy_timeout), а его
    // снимок видит уже зафиксированные строки `_migrations`.
    const apply = db.transaction(() => {
      const recorded = db
        .prepare('SELECT 1 AS applied FROM _migrations WHERE name = ?')
        .get(file);
      if (recorded !== undefined) return false;
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString(),
      );
      return true;
    });

    let appliedNow: boolean;
    try {
      appliedNow = apply.immediate();
    } catch (err) {
      throw new MigrationError(`Failed to apply migration "${file}": ${(err as Error).message}`, {
        cause: err,
      });
    }

    if (!appliedNow) {
      // Миграцию успел применить параллельный процесс — фиксировать нечего.
      result.skipped.push(file);
      log?.info({ migration: file }, 'Database migration already applied by another process');
      continue;
    }

    result.applied.push(file);
    log?.info({ migration: file }, 'Applied database migration');
  }

  return result;
}
