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
  type McpImportPolicy,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import type { Logger } from '../logger.js';
import {
  assertEtnxImportInBaseLayer,
  importFromEtnx,
  planImportThoughts,
  readManifestFromBuffer,
  type ImportConflict,
  type ImportOptions,
  type ImportResult,
} from './import-service.js';
import { isBoundaryDirInsideDataDir, resolveStoredAttachmentPathInside } from './attachment-path.js';
import { parseManifest } from './etnx-format.js';

/** Результат `planImportFromBuffer` — что произойдёт при импорте. */
export interface ImportPlanResult {
  manifest_version: string;
  source_network_name?: string;
  plan: {
    thoughts_to_create: number;
    thoughts_to_reuse: number;
    thoughts_to_skip: number;
    /** `fail` + конфликты: импорт будет отвергнут целиком (0.8.3). */
    rejected: boolean;
    links_to_create: number;
    attachments_to_import: number;
    thought_types_to_create: number;
    thought_types_to_reuse: number;
    link_types_to_create: number;
    link_types_to_reuse: number;
  };
  conflicts: McpImportConflict[];
}

/**
 * Единая форма записи о коллизии импорта в MCP (`import.dry_run` и ошибка
 * `import.subgraph`, 0.17.2, аудит). До унификации `dry_run` отдавал
 * `kind: "duplicate_title"` + `reason`, а ошибка `subgraph` — доменные
 * `kind: "title"`/`"id"` + `existing_id`; агент не мог читать две ветки одним
 * парсером. Теперь обе ветки несут один набор полей.
 */
export interface McpImportConflict {
  /** Природа коллизии: совпадение id манифеста или нормализованного title. */
  kind: 'duplicate_id' | 'duplicate_title';
  /** id мысли в манифесте. */
  id: string;
  /** title мысли в манифесте. */
  title: string;
  /** id существующей мысли целевой сети (для `duplicate_id` совпадает с `id`). */
  existing_id: string;
  /** Человекочитаемое пояснение для журнала/ошибки. */
  reason: string;
}

/** Доменные коллизии → единая форма ответов MCP. */
export function toMcpImportConflicts(
  conflicts: ReadonlyArray<{ kind: 'id' | 'title'; id: string; title: string; existing_id?: string }>,
): McpImportConflict[] {
  return conflicts.map((c) => ({
    kind: c.kind === 'id' ? 'duplicate_id' : 'duplicate_title',
    id: c.id,
    title: c.title,
    existing_id: c.kind === 'id' ? c.id : (c.existing_id ?? ''),
    reason:
      c.kind === 'id'
        ? 'a thought with this id already exists in the target network'
        : `title matches thought ${c.existing_id ?? ''}`.trim(),
  }));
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

/**
 * Построить план импорта без побочных эффектов (dry_run). Используется и для
 * `import.subgraph` — план показывается в отчёте.
 *
 * Семантика `thoughts_to_create/reuse/skip` отражает `collision_policy`
 * относительно целевой сети (ошибка ebe93450): `findImportConflicts` даёт
 * список коллизий, `planImportThoughts` превращает его в счётчики. Коллизии
 * попадают в `conflicts` — так превью предупреждает об отказе `fail` и о
 * пропуске `skip` до фактической записи.
 */
export async function planImportFromBuffer(
  ndb: NetworkDb,
  buf: Buffer,
  policy: McpImportPolicy | undefined,
  logger: Logger,
): Promise<ImportPlanResult> {
  // Временная мера (задача 8d7ba446): план импорта в сессии небазового слоя
  // отклоняется до чтения архива — `dry_run`/`subgraph` не обещают импорт,
  // который `commit` всё равно отклонит.
  assertEtnxImportInBaseLayer(ndb);
  const manifest = await readManifestFromBuffer(buf, logger);
  const thoughtPlan = planImportThoughts(ndb, manifest, policy ?? 'overwrite');
  const plan: ImportPlanResult['plan'] = {
    thoughts_to_create: thoughtPlan.thoughts_to_create,
    thoughts_to_reuse: thoughtPlan.thoughts_to_reuse,
    thoughts_to_skip: thoughtPlan.thoughts_to_skip,
    rejected: thoughtPlan.rejected,
    links_to_create: manifest.links.length,
    attachments_to_import: manifest.attachments.length,
    thought_types_to_create: manifest.thought_types.length,
    thought_types_to_reuse: 0,
    link_types_to_create: manifest.link_types.length,
    link_types_to_reuse: 0,
  };
  return {
    manifest_version: manifest.version,
    source_network_name: manifest.source.network_name ?? undefined,
    plan,
    conflicts: toMcpImportConflicts(thoughtPlan.conflicts),
  };
}

/**
 * Реальный импорт архива через `importFromEtnx` с учётом `collision_policy`
 * (ошибка ebe93450): политика пробрасывается в `ImportOptions.collisionPolicy`
 * и применяется на шаге мыслей `applyManifest` (`fail` — VALIDATION_ERROR со
 * списком конфликтов, `rename` — новая мысль с уникальным title, `skip` —
 * пропуск дубля и его подграфа, `overwrite` — историческое поведение).
 */
export async function importFromBuffer(
  ndb: NetworkDb,
  buf: Buffer,
  opts: ImportOptions,
  logger: Logger,
  policy: McpImportPolicy | undefined,
): Promise<ImportResult> {
  try {
    return await importFromEtnx(
      ndb,
      buf,
      { ...opts, ...(policy !== undefined ? { collisionPolicy: policy } : {}) },
      logger,
    );
  } catch (err) {
    // Отказ политики `fail` несёт доменные коллизии (`kind: "id"|"title"`).
    // MCP обязан отдать ту же форму, что `import.dry_run` (0.17.2, аудит):
    // один парсер на превью и на ошибку импорта.
    if (err instanceof EtnError && err.code === 'VALIDATION_ERROR') {
      const details = err.details as { conflicts?: unknown } | undefined;
      if (Array.isArray(details?.conflicts)) {
        throw new EtnError('VALIDATION_ERROR', err.message, {
          ...details,
          conflicts: toMcpImportConflicts(details.conflicts as ImportConflict[]),
        });
      }
    }
    throw err;
  }
}

// Re-export `applyManifest`/`readArchive` не нужны — они приватные утилиты.
// Но `parseManifest` экспортирован из etnx-format и его можно использовать
// напрямую из MCP-фасада.
export { parseManifest };
