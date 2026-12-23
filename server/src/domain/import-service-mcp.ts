/**
 * MCP-фасад над `etn.import.*` (задача e488f4c1, версия 0.7.2).
 *
 * Поверх уже существующего `import-service.ts` (`importFromEtnx` +
 * `previewFromEtnx`) добавляем:
 *
 *   * `planImportFromBuffer` — читает .etnx-архив (Buffer) и возвращает
 *     план: что создастся / переиспользуется / пропустится. Используется
 *     и для `dry_run`, и для `subgraph` (перед запуском, для отчёта).
 *   * `importFromBuffer` — обёртка над `importFromEtnx`, принимающая
 *     `Buffer` вместо пути к файлу.
 *
 * Чтение источника (`etnx_file` / `etnx_base64`) делает MCP-фасад.
 *
 * Граница чтения `etnx_file` (ошибка f4895fc1, ревизия 0.17.3): файл
 * читается только внутри каталога импорта сервера (`<dataDir>/imports`);
 * внешний путь — лишь при явно включённой `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`
 * (по умолчанию выключена, та же семантика, что у границы вложений).
 */

import { Buffer } from 'node:buffer';

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  EtnError,
  ETNX_MAX_BYTES,
  type ImportConflict,
  type ImportPlan,
  type ImportPreview,
  type ImportWarning,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import type { Logger } from '../logger.js';
import {
  importFromEtnx,
  previewFromEtnx,
  type ImportOptions,
  type ImportResult,
} from './import-service.js';
import { isBoundaryDirInsideDataDir, resolveStoredAttachmentPathInside } from './attachment-path.js';
import { parseManifest } from './etnx-format.js';

/** Результат `planImportFromBuffer` — что произойдёт при импорте. */
export interface ImportPlanResult {
  manifest_version: string;
  source_network_name: string | null;
  plan: ImportPlan;
  conflicts: ImportConflict[];
  warnings: ImportWarning[];
}

/**
 * Каталог импорта сервера (`<dataDir>/imports`) — единственное место, откуда
 * MCP `etnx_file` читает файл при выключенной `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`
 * (ошибка f4895fc1, ревизия 0.17.3).
 */
export function importSourceDirectory(dataDir: string): string {
  return path.join(dataDir, 'imports');
}

/**
 * Снять Windows-префикс длинного пути (`toNamespacedPath`) для лексического
 * сравнения: `path.resolve`/`path.relative` считают такой префикс отдельным
 * корнем и не видят вложенность (ошибка f4895fc1, круг 2). UNC-форма
 * возвращается к обычному сетевому пути, дисковый путь — к виду «буква:\...»;
 * прочие device-пути (`GLOBALROOT` и т.п.) не трогаем — они не становятся
 * «внутри каталога».
 */
function normalizeLongPathPrefix(filePath: string): string {
  if (!filePath.startsWith('\\\\?\\')) return filePath;
  const rest = filePath.slice(4);
  if (/^unc\\/i.test(rest)) return `\\\\${rest.slice(4)}`;
  if (/^[A-Za-z]:[\\/]/.test(rest)) return rest;
  return filePath;
}

/**
 * Путь лексически (без раскрытия ссылок) лежит внутри каталога. Для
 * отсутствующего файла внутри серверного каталога импорта отдаётся прежний
 * `NOT_FOUND`, а не запрет границы (ошибка f4895fc1, круг 1). Windows-префикс
 * длинного пути нормализуется до сравнения (круг 2).
 */
function isLexicallyInsideDir(dir: string, filePath: string): boolean {
  const target = normalizeLongPathPrefix(filePath);
  if (!path.isAbsolute(target)) return false;
  const rel = path.relative(path.resolve(normalizeLongPathPrefix(dir)), path.resolve(target));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * Отсутствующий файл лексически внутри каталога импорта и не уходит наружу
 * ссылкой: ближайший существующий предок (включая сам путь — битую ссылку)
 * обязан раскрываться реальным путём внутрь каталога. Несозданный каталог
 * импорта означает, что компоненты внутри него не существуют, — файла нет.
 */
function isMissingPathInsideImportDir(importDir: string, filePath: string): boolean {
  const target = normalizeLongPathPrefix(filePath);
  if (!isLexicallyInsideDir(importDir, target)) return false;
  if (existsSync(target)) return false;
  if (!existsSync(importDir)) return true;
  let probe = path.resolve(target);
  for (;;) {
    let present = true;
    try {
      lstatSync(probe);
    } catch {
      present = false;
    }
    if (present) return resolveStoredAttachmentPathInside(importDir, probe) !== null;
    const parent = path.dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
}

/** Граница чтения источника импорта (`etnx_file`, ошибка f4895fc1). */
export interface ImportSourceOptions {
  /** Каталог импорта сервера, внутри которого разрешено читать `etnx_file`. */
  importDir?: string;
  /** Каталог данных сервера: сам `importDir` обязан лежать внутри него (75d37f9b). */
  dataDir?: string;
  /**
   * Разрешение внешних путей `etnx_file` (`ETN_ALLOW_EXTERNAL_IMPORT_PATHS`,
   * по умолчанию выключена). `true` — путь читается без границы каталога.
   */
  allowExternalPaths?: boolean;
}

/**
 * Прочитать .etnx-источник (file или base64) и вернуть Buffer. Лимит — те же
 * `ETNX_MAX_BYTES`, что и у импорт-сервиса (защита от OOM).
 *
 * Граница `etnx_file` (ошибка f4895fc1, 0.17.3): без явного разрешения
 * внешних путей файл обязан лежать внутри `options.importDir` по РЕАЛЬНОМУ
 * пути (симлинки и `..` раскрываются помощником границы
 * `resolveStoredAttachmentPathInside`). Внешний путь — `FORBIDDEN` с
 * `details.reason = "outside_import_dir"`; отсутствующий файл внутри каталога —
 * прежний `NOT_FOUND` с машинным `path` (ошибка 64f01b78).
 */
export function readImportSource(
  source: { kind: 'etnx_file'; path: string } | { kind: 'etnx_base64'; content_base64: string },
  options: ImportSourceOptions = {},
): Buffer {
  if (source.kind === 'etnx_file') {
    let filePath = source.path;
    if (options.allowExternalPaths !== true) {
      const importDir = options.importDir;
      const dataDir = options.dataDir;
      if (
        importDir === undefined ||
        dataDir === undefined ||
        !isBoundaryDirInsideDataDir(importDir, dataDir)
      ) {
        throw new EtnError('FORBIDDEN', 'The import file must be inside the server import directory.', {
          field: 'source.path',
          reason: 'outside_import_dir',
        });
      }
      const resolved = resolveStoredAttachmentPathInside(importDir, source.path);
      if (resolved === null) {
        // Файла нет, но путь лексически внутри разрешённого каталога (включая
        // отсутствующий подкаталог и несозданный каталог импорта) — это
        // прежний NOT_FOUND (отсутствие не маскируется под запрет). Ссылка/
        // junction наружу и `..` за границу остаются FORBIDDEN.
        if (isMissingPathInsideImportDir(importDir, source.path)) {
          throw new EtnError('NOT_FOUND', `File not found: ${source.path}`, {
            path: source.path,
          });
        }
        throw new EtnError('FORBIDDEN', 'The import file must be inside the server import directory.', {
          field: 'source.path',
          reason: 'outside_import_dir',
        });
      }
      filePath = resolved;
    }
    let buf: Buffer;
    try {
      buf = readFileSync(filePath);
    } catch {
      // Текст файловой ошибки (ENOENT) на провод не уходит: `details.cause`
      // не используется, `path` остаётся машинным полем (ошибка 64f01b78).
      throw new EtnError('NOT_FOUND', `File not found: ${source.path}`, {
        path: source.path,
      });
    }
    if (buf.length > ETNX_MAX_BYTES) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `The .etnx size (${buf.length} bytes) exceeds the limit ${ETNX_MAX_BYTES}.`,
        { size: buf.length, limit: ETNX_MAX_BYTES },
      );
    }
    return buf;
  }
  // etnx_base64
  let buf: Buffer;
  try {
    buf = Buffer.from(source.content_base64, 'base64');
  } catch {
    // `Buffer.from` на мусоре не бросает (ветка практически недостижима), но
    // `details.cause` не используется и здесь — только машинный признак.
    throw new EtnError('VALIDATION_ERROR', 'Failed to decode the base64 archive.', {
      reason: 'invalid_base64',
    });
  }
  if (buf.length > ETNX_MAX_BYTES) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `The .etnx size (${buf.length} bytes) exceeds the limit ${ETNX_MAX_BYTES}.`,
      { size: buf.length, limit: ETNX_MAX_BYTES },
    );
  }
  return buf;
}

const fallbackLogger = {
  info(): void {},
  warn(): void {},
  error(): void {},
  debug(): void {},
  trace(): void {},
  fatal(): void {},
  child(): unknown {
    return fallbackLogger;
  },
} as unknown as Logger;

function isLogger(value: unknown): value is Logger {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Logger).info === 'function' &&
    typeof (value as Logger).warn === 'function'
  );
}

/**
 * Построить план импорта без побочных эффектов (dry_run): та же функция
 * `previewFromEtnx`/`planImportManifest`, что и REST `preview` (требование
 * 6679e3d3, Q16) — план, конфликты и предупреждения совпадают с фактом
 * применения. Третий аргумент может быть логгером (новая форма вызова) или
 * снятым `collision_policy` (совместимость сигнатуры).
 */
export async function planImportFromBuffer(
  ndb: NetworkDb,
  buf: Buffer,
  policyOrLogger?: unknown,
  logger?: Logger,
): Promise<ImportPlanResult> {
  const log = logger ?? (isLogger(policyOrLogger) ? policyOrLogger : fallbackLogger);
  const preview: ImportPreview = await previewFromEtnx(ndb, buf, log);
  return {
    manifest_version: preview.manifest_version,
    source_network_name: preview.source_network_name,
    plan: preview.plan,
    conflicts: preview.conflicts,
    warnings: preview.warnings,
  };
}

/**
 * Реальный импорт архива через `importFromEtnx` (единая политика слияния
 * Q16; `collision_policy` снят с контракта). Пятый аргумент оставлен для
 * совместимости вызовов и игнорируется.
 */
export async function importFromBuffer(
  ndb: NetworkDb,
  buf: Buffer,
  opts: ImportOptions,
  logger: Logger,
  _legacyPolicy?: unknown,
): Promise<ImportResult> {
  return importFromEtnx(ndb, buf, opts, logger);
}

// Re-export `applyManifest`/`readArchive` не нужны — они приватные утилиты.
// Но `parseManifest` экспортирован из etnx-format и его можно использовать
// напрямую из MCP-фасада.
export { parseManifest };
