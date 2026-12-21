/**
 * `.etnx` import service (phase P, task P3, docs/02-data-model.md §9.3).
 *
 * Reads a `.etnx` zip archive produced by `export-service.ts` and applies
 * the manifest to a target network in a single SQLite transaction:
 *
 *   1. Parse `manifest.json` (`parseManifest`).
 *   2. Import thought types / link types — by id (PK preserved) or skipped
 *      if the row already exists. A `typeIdRemap` table maps manifest ids →
 *      resolved ids for FK rewrites later.
 *   3. Import property definitions (EAV schema) the same way; populate a
 *      `propertyIdRemap` table.
 *   4. Import thoughts: by-id match (update), by-title match (update + merge
 *      synonyms), or create (new id). Produce `thoughtIdRemap`.
 *   5. Import thought synonyms, links, comments, property values, attachments
 *      using the remap tables.
 *   6. For every *root* thought in the manifest (no incoming link from inside
 *      the archive) that was newly created, attach it as a child of
 *      `parent_thought_id` via a regular link.
 *
 * Per-user data is never imported (`thought_views`, `user_focus_*`,
 * `pinned_thoughts`, `saved_filters`, `thought_read_metrics`). UUIDs are
 * preserved on creation. Признаки HOME (`is_root`/`is_protected`) в строках
 * `thoughts[]` не едут: единственный их источник — поле манифеста
 * `home_thought_id` (задача 1013b281, 0.17.2). В сеансе ОСНОВЫ, если поле
 * задано и HOME вошла в применённый набор, импорт переносит вход на неё, снимая
 * признаки с прежней HOME целевой сети; манифест без поля (архив до 0.17.2)
 * HOME целевой сети не трогает. В сеансе СЛОЯ признак HOME архива не
 * применяется (инвариант «основа не меняется» — `restoreHomeThought` пишет
 * физически во все слои): в `warnings` возвращается `home_thought_skipped` с
 * адресом мысли HOME архива. Временная мера до ответа заказчика на Q1
 * техпроекта `6d4161de`; вариант «применять в слое» потребует отдельной
 * слой-осознанной реализации признаков HOME.
 *
 * The route layer (`routes/import.ts`, P4) wraps this in
 * `POST /import/commit` (idempotent) and `POST /import/preview`.
 */

import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import yauzl from 'yauzl';

import {
  COMMENT_TARGETS_MAX,
  EtnError,
  ETNX_MAX_BYTES,
  type Comment,
  type CommentTarget,
  type EtnxManifest,
  type EtnxManifestProperty,
  type EtnxPublicationExclusion,
  type EtnxPublicationOrder,
  type EtnxShelf,
  type EtnxShelfItem,
  type ImportPreview,
  type ImportSummary,
  type ImportWarning,
  type Link,
  type LinkType,
  type NetworkProperty,
  type PropertyDefinition,
  type PropertyValue,
  type PropertyValueType,
  type PropertyValueValue,
  type Publication,
  type ThoughtType,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeShadow } from '../db/layer-write.js';
import { propertyValueId } from '../db/property-value-id.js';
import {
  publicationExclusionId,
  publicationOrderId,
  shelfItemId,
} from '../db/publication-id.js';
import type { Logger } from '../logger.js';
import { parseManifest, valueFromStoredColumns, type StoredPropertyValueFields } from './etnx-format.js';
import { normaliseInstant } from './dates.js';
import {
  FONT_BOLD_BIT,
  FONT_ITALIC_BIT,
  FONT_STRIKE_BIT,
  FONT_UNDERLINE_BIT,
} from './font-style.js';
import { ensureLinkPropertyForLinkType } from './property-service.js';
import { restoreHomeThought } from './network-home-service.js';
import { queueTaskReparse } from './task-projection.js';
import { getThoughtOrThrow, normalizeTitle } from './thought-service.js';
import { isBoundaryDirInsideDataDir } from './attachment-path.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Options for {@link importFromEtnx}. */
export interface ImportOptions {
  /** User id performing the import (becomes `created_by` / `updated_by`). */
  actorUserId: string;
  /** Thought the imported graph is attached to as a parent. */
  parentThoughtId: string;
  /** Slices of the manifest to import. Unspecified → all slices (defaults). */
  slices?: {
    include_types?: boolean;
    include_attachments?: boolean;
    include_chronology?: boolean;
  };
  /**
   * Политика разрешения коллизий мыслей (MCP `collision_policy`, ошибка
   * ebe93450). Значения:
   *   * `fail` — любая коллизия (по id или по title) отвергает импорт
   *     `VALIDATION_ERROR` со списком конфликтов;
   *   * `overwrite` (по умолчанию) — существующая мысль обновляется
   *     (историческое поведение импорта);
   *   * `rename` — для коллизии создаётся новая мысль с уникализированным
   *     title, существующая не трогается;
   *   * `skip` — конфликтующая мысль пропускается вместе со своими связями,
   *     комментариями, значениями свойств и вложениями.
   */
  collisionPolicy?: ImportCollisionPolicy;
}

/**
 * Result of {@link importFromEtnx}. Mirrors {@link ImportSummary} but also
 * exposes the thought-id remap and the lists of freshly created entities so
 * the route layer can fire realtime events for them.
 */
export interface ImportResult extends ImportSummary {
  /** Map `manifest.thoughts[].id` → final thought id in the target network. */
  thoughtIdRemap: Map<string, string>;
  /** Thought ids that were *newly* created by this import (not updated/reused). */
  createdThoughtIds: string[];
  /** Link ids that were *newly* created by this import (not duplicates). */
  createdLinkIds: string[];
  /** Thought ids updated (including restored own layer tombstones) by this import. */
  updatedThoughtIds: string[];
  /** Permanent comment ids whose body was overwritten by this import. */
  updatedCommentIds: string[];
}

/** Политика разрешения коллизий при импорте (MCP `collision_policy`). */
export type ImportCollisionPolicy = 'fail' | 'rename' | 'skip' | 'overwrite';

/** Одна коллизия манифеста с существующей мыслью целевой сети. */
export interface ImportConflict {
  /** Природа коллизии: совпадение id манифеста или нормализованного title. */
  kind: 'id' | 'title';
  /** id мысли в манифесте. */
  id: string;
  /** title мысли в манифесте. */
  title: string;
  /** id существующей мысли целевой сети — только для `kind: 'title'`. */
  existing_id?: string;
}

// ---------------------------------------------------------------------------
// Zip reading
// ---------------------------------------------------------------------------

/** Read the full contents of an entry from a `yauzl` zip handle. */
function readEntryToBuffer(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err !== null && err !== undefined) {
        reject(err);
        return;
      }
      if (stream === undefined) {
        reject(new EtnError('VALIDATION_ERROR', "Failed to open a stream for writing the zip."));
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  });
}

/**
 * Доменная ошибка разбора архива: `.etnx` не zip или повреждён (ошибка
 * be6ffad6). Сырой текст `yauzl`/потока остаётся в журнале; на провод уходит
 * понятная причина и машинный признак `reason`, без `cause`.
 */
function invalidArchiveError(logger: Logger, err: unknown): EtnError {
  logger.warn({ err }, 'etnx archive parse failed');
  return new EtnError(
    'VALIDATION_ERROR',
    'The archive is not a valid .etnx (zip) file or it is corrupted.',
    { reason: 'invalid_zip' },
  );
}

/** Уже доменную ошибку пропустить, сырой сбой разбора архива — обернуть. */
function asInvalidArchiveError(logger: Logger, err: unknown): EtnError {
  return err instanceof EtnError ? err : invalidArchiveError(logger, err);
}

/**
 * Open a buffer as a zip, locate the `manifest.json` entry and read every
 * `attachments/<rel>` entry into memory. Returns a map `rel → Buffer` for
 * later write-out.
 *
 * @throws EtnError `VALIDATION_ERROR` when the archive has no manifest,
 *   multiple manifests, or a path looks malicious.
 */
async function readArchive(
  zipBuffer: Buffer,
  logger: Logger,
): Promise<{ manifest: EtnxManifest; attachments: Map<string, Buffer> }> {
  if (zipBuffer.length > ETNX_MAX_BYTES) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `The archive size ${zipBuffer.length} bytes exceeded the limit ${ETNX_MAX_BYTES}.`,
      { limit: ETNX_MAX_BYTES, actual: zipBuffer.length },
    );
  }

  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, z) => {
      if (err !== null && err !== undefined) reject(asInvalidArchiveError(logger, err));
      else resolve(z);
    });
  });

  const attachments = new Map<string, Buffer>();
  let manifestBytes: Buffer | null = null;
  let manifestSeen = false;

  return await new Promise<{ manifest: EtnxManifest; attachments: Map<string, Buffer> }>(
    (resolve, reject) => {
      let aborted = false;
      const fail = (err: unknown): void => {
        if (aborted) return;
        aborted = true;
        reject(err);
      };

      zip.on('entry', (entry: yauzl.Entry) => {
        if (aborted) return;
        const name = entry.fileName;
        if (name === 'manifest.json') {
          if (manifestSeen) {
            fail(new EtnError('VALIDATION_ERROR', "The archive contains several manifest.json files."));
            return;
          }
          manifestSeen = true;
          void readEntryToBuffer(zip, entry)
            .then((buf) => {
              if (aborted) return;
              manifestBytes = buf;
              zip.readEntry();
            })
            .catch((err: unknown) => fail(asInvalidArchiveError(logger, err)));
          return;
        }
        if (name.startsWith('attachments/') && !name.endsWith('/')) {
          const rel = name.slice('attachments/'.length);
          if (rel === '' || rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) {
            fail(new EtnError('VALIDATION_ERROR', `Invalid path in the archive: ${name}`));
            return;
          }
          void readEntryToBuffer(zip, entry)
            .then((buf) => {
              if (aborted) return;
              attachments.set(rel, buf);
              zip.readEntry();
            })
            .catch((err: unknown) => fail(asInvalidArchiveError(logger, err)));
          return;
        }
        zip.readEntry();
      });

      zip.on('end', () => {
        if (aborted) return;
        if (manifestBytes === null) {
          fail(new EtnError('VALIDATION_ERROR', "The archive has no manifest.json."));
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(manifestBytes.toString('utf-8'));
        } catch (e) {
          // Сырой текст JSON.parse — только в журнал; на проводе машинные
          // поля (ошибка 64f01b78, «Конверт ответа REST API»).
          logger.warn({ err: e }, 'etnx manifest.json is not valid JSON');
          fail(
            new EtnError('VALIDATION_ERROR', "manifest.json is not valid JSON.", {
              reason: 'invalid_manifest',
              field: 'manifest.json',
            }),
          );
          return;
        }
        try {
          const manifest = parseManifest(parsed);
          logger.info(
            {
              version: manifest.version,
              attachments: attachments.size,
              thoughts: manifest.thoughts.length,
            },
            'etnx archive opened',
          );
          resolve({ manifest, attachments });
        } catch (e) {
          fail(e);
        }
      });
      zip.on('error', (err: unknown) => fail(asInvalidArchiveError(logger, err)));
      zip.readEntry();
    },
  );
}

// ---------------------------------------------------------------------------
// Dedup helpers
// ---------------------------------------------------------------------------

/** `SELECT id, title_norm FROM thoughts_v WHERE id IN (...)` — id existence map. */
function readExistingThoughtIds(ndb: NetworkDb, ids: string[]): Map<string, string> {
  if (ids.length === 0) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows = ndb
    .prepare(`SELECT id, title_norm FROM thoughts_v WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: string; title_norm: string }>;
  return new Map(rows.map((r) => [r.id, r.title_norm]));
}

/** `SELECT id, title_norm FROM thoughts_v WHERE title_norm IN (...)`. */
function readExistingThoughtsByTitle(
  ndb: NetworkDb,
  titleNorms: string[],
): Map<string, string> {
  if (titleNorms.length === 0) return new Map();
  const placeholders = titleNorms.map(() => '?').join(',');
  const rows = ndb
    .prepare(`SELECT id, title_norm FROM thoughts_v WHERE title_norm IN (${placeholders})`)
    .all(...titleNorms) as Array<{ id: string; title_norm: string }>;
  return new Map(rows.map((r) => [r.title_norm, r.id]));
}

/**
 * Коллизии мыслей манифеста с существующими мыслями целевой сети (ошибка
 * ebe93450): совпадение по id (та же мысль) или по нормализованному title.
 * Используется политикой `fail` и превью `dry_run`.
 */
export function findImportConflicts(
  ndb: NetworkDb,
  manifest: EtnxManifest,
): ImportConflict[] {
  const existingById = readExistingThoughtIds(
    ndb,
    manifest.thoughts.map((t) => t.id),
  );
  const titleNorms = Array.from(new Set(manifest.thoughts.map((t) => normalizeTitle(t.title))));
  const existingByTitle = readExistingThoughtsByTitle(ndb, titleNorms);

  const conflicts: ImportConflict[] = [];
  for (const t of manifest.thoughts) {
    if (existingById.has(t.id)) {
      conflicts.push({ kind: 'id', id: t.id, title: t.title });
      continue;
    }
    const existingId = existingByTitle.get(normalizeTitle(t.title));
    if (existingId !== undefined) {
      conflicts.push({ kind: 'title', id: t.id, title: t.title, existing_id: existingId });
    }
  }
  return conflicts;
}

/**
 * Множество id мыслей манифеста, которые политика `skip` пропускает: сами
 * конфликты (`findImportConflicts`) плюс их потомки по рёбрам манифеста
 * (пропуск дубля и его подграфа).
 */
export function computeSkippedThoughtIds(
  ndb: NetworkDb,
  manifest: EtnxManifest,
): Set<string> {
  const skipped = new Set<string>();
  for (const c of findImportConflicts(ndb, manifest)) skipped.add(c.id);
  const adj = new Map<string, string[]>();
  for (const l of manifest.links) {
    const list = adj.get(l.source_id);
    if (list === undefined) adj.set(l.source_id, [l.target_id]);
    else list.push(l.target_id);
  }
  const queue = [...skipped];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    for (const child of adj.get(id) ?? []) {
      if (!skipped.has(child)) {
        skipped.add(child);
        queue.push(child);
      }
    }
  }
  return skipped;
}

/**
 * Уникализировать title при политике `rename`: базовое название, при
 * совпадении `title_norm` с уже существующим (или только что созданным) —
 * суффикс ` (N)`, N = 1, 2, ….
 */
function uniqueImportedTitle(ndb: NetworkDb, base: string): string {
  const taken = (candidate: string): boolean =>
    ndb.prepare('SELECT 1 FROM thoughts_v WHERE title_norm = ? LIMIT 1').get(normalizeTitle(candidate)) !==
    undefined;
  if (!taken(base)) return base;
  for (let n = 1; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (!taken(candidate)) return candidate;
  }
}

/** Нарушение ограничения уникальности SQLite (не триггер/CHECK/NOT NULL). */
function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('UNIQUE constraint failed:');
}

/**
 * Превратить сырую ошибку уникальности в доменную `VALIDATION_ERROR` с
 * адресом сущности импорта. Прочие ошибки (в том числе триггеры `RAISE(ABORT)`)
 * пробрасываются без изменений.
 */
function rethrowImportConflict(
  err: unknown,
  entityType: string,
  entityId: string,
  message: string,
  extra: Record<string, unknown> = {},
): never {
  if (isUniqueConstraintError(err)) {
    throw new EtnError('VALIDATION_ERROR', message, {
      code: 'import_conflict',
      entity_type: entityType,
      entity_id: entityId,
      ...extra,
    });
  }
  throw err;
}

// ---------------------------------------------------------------------------
// Writers — one helper per table. All writers expect to be called inside an
// open `ndb.transaction(...)`.
// ---------------------------------------------------------------------------

/**
 * `INSERT OR IGNORE INTO thought_types ...` — reuses by primary key (and, by
 * the `name_key` UNIQUE index, by case-insensitive name), so already-existing
 * rows are silently kept and the manifest definition is dropped.
 *
 * Нормализованный `name_key` (ошибка e7d1b27a) обязателен: колонка —
 * `NOT NULL DEFAULT ''`, а UNIQUE-индекс `idx_thought_types_name_key` делает
 * `''` занятым уже первой вставкой; без ключа все последующие типы молча
 * отбрасывались `OR IGNORE`. `parent_id` сохраняет иерархию типов. `created`
 * отражает фактическую вставку (`changes`), а не факт вызова — счётчики
 * отчёта не врут.
 */
function insertThoughtType(
  ndb: NetworkDb,
  row: ThoughtType,
  actorUserId: string,
  now: string,
): { created: boolean; restored: boolean; id: string } {
  // Видимая строка (контекст сессии) уже есть — выбор строки не меняется
  // (id, затем name_key): манифест её не перезаписывает.
  const visibleById = ndb
    .prepare('SELECT id FROM thought_types_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (visibleById !== undefined) return { created: false, restored: false, id: visibleById.id };
  const visibleByName = ndb
    .prepare('SELECT id FROM thought_types_v WHERE name_key = type_name_key(?) LIMIT 1')
    .get(row.name) as { id: string } | undefined;
  if (visibleByName !== undefined) return { created: false, restored: false, id: visibleByName.id };

  // Надгробие собственной строки слоя по id или name_key — оживает данными
  // архива (без дубля и без сырой ошибки уникальности).
  const ownById = ndb
    .prepare(
      `SELECT id FROM thought_types -- layers:physical-read — надгробие собственной строки слоя
        WHERE layer_id = ? AND deleted = 1 AND id = ? LIMIT 1`,
    )
    .get(ndb.layerId, row.id) as { id: string } | undefined;
  const ownByName =
    ownById ??
    (ndb
      .prepare(
        `SELECT id FROM thought_types -- layers:physical-read — надгробие слоя с тем же name_key
          WHERE layer_id = ? AND deleted = 1 AND name_key = type_name_key(?) LIMIT 1`,
      )
      .get(ndb.layerId, row.name) as { id: string } | undefined);
  if (ownByName !== undefined) {
    const nowMs = Date.parse(now);
    try {
      ndb
        .prepare(
          `UPDATE thought_types SET deleted = 0, name = ?, name_key = type_name_key(?), parent_id = ?,
             icon = ?, icon_kind = ?, icon_color = ?, fg_color = ?, bg_color = ?, font_bold = ?, font_italic = ?,
             font_underline = ?, font_strike = ?, description = ?, comment_template_md = ?,
             version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.name,
          row.name,
          row.parent_id,
          row.icon,
          row.icon_kind,
          row.icon_color ?? null,
          row.fg_color,
          row.bg_color,
          row.font_bold === null ? null : row.font_bold ? 1 : 0,
          row.font_italic === null ? null : row.font_italic ? 1 : 0,
          row.font_underline === null ? null : row.font_underline ? 1 : 0,
          row.font_strike === null ? null : row.font_strike ? 1 : 0,
          row.description,
          row.comment_template_md ?? null,
          now,
          actorUserId,
          nowMs,
          ownByName.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'thought_type',
        ownByName.id,
        `The import conflicts with an existing thought type (${ownByName.id}).`,
        { field: 'name' },
      );
    }
    return { created: false, restored: true, id: ownByName.id };
  }

  try {
    const result = ndb
      .prepare(
        `INSERT INTO thought_types (
           id, layer_id, deleted, base_version,
           name, name_key, parent_id, icon, icon_kind, icon_color, fg_color, bg_color, font_bold, font_italic,
           font_underline, font_strike, description, comment_template_md, version,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, type_name_key(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        ndb.layerId,
        row.name,
        row.name,
        row.parent_id,
        row.icon,
        row.icon_kind,
        row.icon_color ?? null,
        row.fg_color,
        row.bg_color,
        row.font_bold === null ? null : row.font_bold ? 1 : 0,
        row.font_italic === null ? null : row.font_italic ? 1 : 0,
        row.font_underline === null ? null : row.font_underline ? 1 : 0,
        row.font_strike === null ? null : row.font_strike ? 1 : 0,
        row.description,
        row.comment_template_md ?? null,
        row.version,
        row.created_at,
        row.updated_at,
        // Авторство — актор импорта (ошибка f6210ab6, требование 55010a4c):
        // исходный автор остаётся только в манифесте. Время и метки — из
        // манифеста (ошибка 28be05e9).
        actorUserId,
        actorUserId,
        manifestMomentMs(row.created_at_ms, row.created_at),
        manifestMomentMs(row.updated_at_ms, row.updated_at),
      );
    return { created: result.changes > 0, restored: false, id: row.id };
  } catch (err) {
    rethrowImportConflict(
      err,
      'thought_type',
      row.id,
      `The import conflicts with an existing thought type (${row.id}).`,
    );
  }
}

/**
 * `INSERT OR IGNORE INTO link_types ...` — см. {@link insertThoughtType}:
 * нормализованные `name_forward_key`/`name_reverse_key` (ошибка e7d1b27a),
 * `parent_id` и честный `created` по `changes`.
 */
function insertLinkType(
  ndb: NetworkDb,
  row: LinkType,
  actorUserId: string,
  now: string,
): { created: boolean; restored: boolean; id: string } {
  const visibleById = ndb
    .prepare('SELECT id FROM link_types_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (visibleById !== undefined) return { created: false, restored: false, id: visibleById.id };
  const visibleByName = ndb
    .prepare(
      `SELECT id FROM link_types_v
        WHERE name_forward_key = type_name_key(?) AND name_reverse_key = type_name_key(?) LIMIT 1`,
    )
    .get(row.name_forward, row.name_reverse) as { id: string } | undefined;
  if (visibleByName !== undefined) {
    return { created: false, restored: false, id: visibleByName.id };
  }

  const ownById = ndb
    .prepare(
      `SELECT id FROM link_types -- layers:physical-read — надгробие собственной строки слоя
        WHERE layer_id = ? AND deleted = 1 AND id = ? LIMIT 1`,
    )
    .get(ndb.layerId, row.id) as { id: string } | undefined;
  const ownByName =
    ownById ??
    (ndb
      .prepare(
        `SELECT id FROM link_types -- layers:physical-read — надгробие слоя с той же парой имён
          WHERE layer_id = ? AND deleted = 1
            AND name_forward_key = type_name_key(?) AND name_reverse_key = type_name_key(?)
          LIMIT 1`,
      )
      .get(ndb.layerId, row.name_forward, row.name_reverse) as { id: string } | undefined);
  if (ownByName !== undefined) {
    const nowMs = Date.parse(now);
    try {
      ndb
        .prepare(
          `UPDATE link_types SET deleted = 0, name_forward = ?, name_forward_key = type_name_key(?),
             name_reverse = ?, name_reverse_key = type_name_key(?), parent_id = ?,
             color = ?, style = ?, width = ?, style_set = ?, width_set = ?, description = ?,
             version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.name_forward,
          row.name_forward,
          row.name_reverse,
          row.name_reverse,
          row.parent_id,
          row.color,
          row.style ?? 'solid',
          row.width ?? 1,
          row.style === null ? 0 : 1,
          row.width === null ? 0 : 1,
          row.description,
          now,
          actorUserId,
          nowMs,
          ownByName.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'link_type',
        ownByName.id,
        `The import conflicts with an existing link type (${ownByName.id}).`,
        { field: 'name_forward' },
      );
    }
    return { created: false, restored: true, id: ownByName.id };
  }

  try {
    const result = ndb
      .prepare(
        `INSERT INTO link_types (
           id, layer_id, deleted, base_version,
           name_forward, name_forward_key, name_reverse, name_reverse_key,
           parent_id, color, style, width, style_set, width_set, description,
           version, created_at, updated_at, created_by, updated_by,
           created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, type_name_key(?), ?, type_name_key(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        ndb.layerId,
        row.name_forward,
        row.name_forward,
        row.name_reverse,
        row.name_reverse,
        row.parent_id,
        row.color,
        row.style ?? 'solid',
        row.width ?? 1,
        row.style === null ? 0 : 1,
        row.width === null ? 0 : 1,
        row.description,
        row.version,
        row.created_at,
        row.updated_at,
        // Авторство — актор импорта (ошибка f6210ab6): в манифесте оно только история.
        actorUserId,
        actorUserId,
        manifestMomentMs(row.created_at_ms, row.created_at),
        manifestMomentMs(row.updated_at_ms, row.updated_at),
      );
    return { created: result.changes > 0, restored: false, id: row.id };
  } catch (err) {
    rethrowImportConflict(
      err,
      'link_type',
      row.id,
      `The import conflicts with an existing link type (${row.id}).`,
    );
  }
}

/** id корневого типа мысли/связи целевой сети (единственный с `is_root = 1`). */
function rootTypeId(ndb: NetworkDb, table: 'thought_types_v' | 'link_types_v'): string | null {
  const row = ndb.prepare(`SELECT id FROM ${table} WHERE is_root = 1 LIMIT 1`).get() as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

/**
 * Перепривязать родителя СОЗДАННОГО типа (ошибка e7d1b27a): `parent_id`
 * манифеста может быть переименован/слит по имени (смотри `typeIdRemap`),
 * а тип-родитель, не попавший в манифест, в целевой сети отсутствует —
 * тогда родителем становится корень целевой сети, чтобы не создать висячую
 * ссылку (инвариант: NULL-родитель только у корня).
 */
function setThoughtTypeParent(ndb: NetworkDb, typeId: string, parentId: string | null): void {
  const root = rootTypeId(ndb, 'thought_types_v');
  let resolved = parentId;
  if (resolved !== null) {
    const exists = ndb
      .prepare('SELECT 1 FROM thought_types_v WHERE id = ? LIMIT 1')
      .get(resolved) as { '1': number } | undefined;
    if (exists === undefined) resolved = root;
  }
  ndb
    .prepare(
      `UPDATE thought_types SET parent_id = ?
        WHERE id = ? AND deleted = 0 AND layer_id = ?`,
    )
    .run(resolved, typeId, ndb.layerId);
}

function setLinkTypeParent(ndb: NetworkDb, typeId: string, parentId: string | null): void {
  const root = rootTypeId(ndb, 'link_types_v');
  let resolved = parentId;
  if (resolved !== null) {
    const exists = ndb
      .prepare('SELECT 1 FROM link_types_v WHERE id = ? LIMIT 1')
      .get(resolved) as { '1': number } | undefined;
    if (exists === undefined) resolved = root;
  }
  ndb
    .prepare(
      `UPDATE link_types SET parent_id = ?
        WHERE id = ? AND deleted = 0 AND layer_id = ?`,
    )
    .run(resolved, typeId, ndb.layerId);
}

/**
 * Find or create the link type `upd: <name>` (symmetric names) in the base
 * layer — the import counterpart of migration 040 for legacy `thought_ref`
 * properties of pre-0.8.1 archives. Returns the type id.
 */
function upsertUpdLinkType(
  ndb: NetworkDb,
  propName: string,
  actorUserId: string,
  now: string,
): string {
  const name = `upd: ${propName}`;
  const description = `создано импортом из thought_ref-свойства «${propName}» — переименуйте в осмысленное`;
  const rootLinkType = rootTypeId(ndb, 'link_types_v') ?? '00000000-0000-4000-8000-000000000002';
  const visible = ndb
    .prepare(
      `SELECT id FROM link_types_v
        WHERE name_forward_key = type_name_key(?) AND name_reverse_key = type_name_key(?) LIMIT 1`,
    )
    .get(name, name) as { id: string } | undefined;
  if (visible !== undefined) return visible.id;
  const own = ndb
    .prepare(
      `SELECT id FROM link_types -- layers:physical-read — надгробие «upd:»-вида связи в слое сессии
        WHERE layer_id = ? AND deleted = 1
          AND name_forward_key = type_name_key(?) AND name_reverse_key = type_name_key(?)
        LIMIT 1`,
    )
    .get(ndb.layerId, name, name) as { id: string } | undefined;
  if (own !== undefined) {
    const nowMs = Date.parse(now);
    try {
      ndb
        .prepare(
          `UPDATE link_types SET deleted = 0, name_forward = ?, name_forward_key = type_name_key(?),
             name_reverse = ?, name_reverse_key = type_name_key(?), parent_id = ?,
             color = NULL, style = 'solid', width = 1, style_set = 1, width_set = 1,
             description = ?, version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(name, name, name, name, rootLinkType, description, now, actorUserId, nowMs, own.id, ndb.layerId);
    } catch (err) {
      rethrowImportConflict(
        err,
        'link_type',
        own.id,
        `The import conflicts with an existing link type (${own.id}).`,
        { field: 'name_forward' },
      );
    }
    return own.id;
  }
  const id = randomUUID();
  const nowMs = Date.parse(now);
  try {
    ndb
      .prepare(
        `INSERT INTO link_types (
           id, layer_id, deleted, base_version, name_forward, name_forward_key,
           name_reverse, name_reverse_key, parent_id, is_root, color, style, width,
           style_set, width_set, description, version, created_at, updated_at, created_by,
           updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, type_name_key(?), ?, type_name_key(?), ?, 0, NULL, 'solid', 1, 1, 1,
           ?, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        name,
        name,
        name,
        name,
        rootLinkType,
        description,
        now,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
  } catch (err) {
    rethrowImportConflict(
      err,
      'link_type',
      id,
      `The import conflicts with an existing link type (${id}).`,
    );
  }
  return id;
}

/** `config.link_type_id` свойства-связи по id реестровой строки; `null` —
 *  строка не свойство-связь (или конфиг бит). */
function readLinkPropertyTypeId(ndb: NetworkDb, propertyId: string): string | null {
  const row = ndb
    .prepare('SELECT config FROM properties_v WHERE id = ? LIMIT 1')
    .get(propertyId) as { config: string | null } | undefined;
  if (row?.config === undefined || row.config === null) return null;
  try {
    const cfg = JSON.parse(row.config) as { link_type_id?: unknown };
    return typeof cfg.link_type_id === 'string' && cfg.link_type_id !== ''
      ? cfg.link_type_id
      : null;
  } catch {
    return null;
  }
}

/**
 * Convert a legacy `thought_ref` property of a pre-0.8.1 archive into a link
 * property — the import counterpart of migration 040. `allowed_type_ids`
 * (and the legacy single `allowed_type_id`) become `allowed_target_type_ids`,
 * the `multiple` flag is preserved; values are later materialised as edges by
 * {@link insertLegacyRefEdges}.
 */
function convertLegacyThoughtRefProperty(
  ndb: NetworkDb,
  prop: EtnxManifestProperty,
  actorUserId: string,
  now: string,
): NetworkProperty {
  const linkTypeId = upsertUpdLinkType(ndb, prop.name, actorUserId, now);
  const oldCfg = (prop.config ?? {}) as Record<string, unknown>;
  const config: Record<string, unknown> = {
    link_type_id: linkTypeId,
    direction: 'out',
    show_on_map: false,
    blocks_target_deletion: true,
  };
  const allowed = Array.isArray(oldCfg['allowed_type_ids'])
    ? (oldCfg['allowed_type_ids'] as unknown[]).filter(
        (v): v is string => typeof v === 'string' && v !== '',
      )
    : typeof oldCfg['allowed_type_id'] === 'string' && oldCfg['allowed_type_id'] !== ''
      ? [oldCfg['allowed_type_id'] as string]
      : [];
  if (allowed.length > 0) config['allowed_target_type_ids'] = allowed;
  if (oldCfg['multiple'] === true) config['multiple'] = true;
  return { ...prop, value_type: 'link', config: config as NetworkProperty['config'] };
}

/**
 * Insert one registry property from the manifest. The registry is keyed by
 * `name_key` (case-insensitive), not by id — two manifest rows of the same
 * name collapse onto the first-inserted id. Each call records the SURVIVING
 * registry id in `remap` so the bindings and values that referenced this
 * property by its manifest id can be rewritten.
 *
 * Manifest ids are deliberately NOT used as registry ids: a property exported
 * from a foreign network may collide with an id already used in the target.
 * Merge-by-name is the same rule migration 032 applies to the live base, so
 * the import semantics mirror the in-place migration exactly.
 *
 * Legacy `thought_ref` properties (pre-0.8.1 archives) are converted to link
 * properties on the fly (ADR «вид значения thought_ref упраздняется»): the
 * manifest id is recorded in `legacyRefProps` so the value phase materialises
 * edges instead of `property_values` rows.
 */
function insertProperty(
  ndb: NetworkDb,
  prop: EtnxManifestProperty,
  remap: Map<string, string>,
  legacyRefProps: Set<string>,
  actorUserId: string,
  now: string,
): { propertyId: string; created: boolean } {
  const effective =
    prop.value_type === 'thought_ref'
      ? convertLegacyThoughtRefProperty(ndb, prop, actorUserId, now)
      : prop;
  if (prop.value_type === 'thought_ref') legacyRefProps.add(prop.id);
  prop = effective;
  const configJson = prop.config === null ? null : JSON.stringify(prop.config);
  // Аудит-поля реестра — из манифеста, авторство — актор импорта (ошибка
  // 28be05e9): требование 55010a4c переписывает авторство на текущего
  // пользователя целевой сети, исходный автор остаётся только в манифесте;
  // время и метки сохраняются, как у остальных сущностей снапшота.
  const rawProp = prop as Partial<Pick<EtnxManifestProperty, 'created_at' | 'updated_at'>>;
  const createdAt = rawProp.created_at ?? now;
  const updatedAt = rawProp.updated_at ?? createdAt;

  // Видимая строка побеждает по id, затем по name_key (прежняя семантика
  // `INSERT OR IGNORE` + разрешение по имени): манифест её не перезаписывает.
  const visibleById = ndb
    .prepare('SELECT id FROM properties_v WHERE id = ? LIMIT 1')
    .get(prop.id) as { id: string } | undefined;
  if (visibleById !== undefined) {
    remap.set(prop.id, visibleById.id);
    return { propertyId: visibleById.id, created: false };
  }
  const visibleByName = ndb
    .prepare('SELECT id FROM properties_v WHERE name_key = type_name_key(?) LIMIT 1')
    .get(prop.name) as { id: string } | undefined;
  if (visibleByName !== undefined) {
    remap.set(prop.id, visibleByName.id);
    return { propertyId: visibleByName.id, created: false };
  }

  // Надгробие собственной строки слоя (по id или name_key) — оживает данными
  // архива без дубля и без сырой ошибки уникальности.
  const ownById = ndb
    .prepare(
      `SELECT id FROM properties -- layers:physical-read — надгробие собственной строки слоя
        WHERE layer_id = ? AND deleted = 1 AND id = ? LIMIT 1`,
    )
    .get(ndb.layerId, prop.id) as { id: string } | undefined;
  const own =
    ownById ??
    (ndb
      .prepare(
        `SELECT id FROM properties -- layers:physical-read — надгробие слоя с тем же name_key
          WHERE layer_id = ? AND deleted = 1 AND name_key = type_name_key(?) LIMIT 1`,
      )
      .get(ndb.layerId, prop.name) as { id: string } | undefined);
  if (own !== undefined) {
    const nowMs = Date.parse(now);
    try {
      ndb
        .prepare(
          `UPDATE properties SET deleted = 0, name = ?, name_key = type_name_key(?), value_type = ?,
             config = ?, description = ?, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          prop.name,
          prop.name,
          prop.value_type,
          configJson,
          prop.description,
          now,
          actorUserId,
          nowMs,
          own.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'property',
        own.id,
        `The import conflicts with an existing property (${own.id}).`,
        { field: 'name' },
      );
    }
    remap.set(prop.id, own.id);
    return { propertyId: own.id, created: false };
  }

  try {
    const result = ndb
      .prepare(
        `INSERT INTO properties (
           id, layer_id, deleted, base_version,
           name, name_key, value_type, config, description,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, type_name_key(?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        prop.id,
        ndb.layerId,
        prop.name,
        prop.name,
        prop.value_type,
        configJson,
        prop.description,
        createdAt,
        updatedAt,
        actorUserId,
        actorUserId,
        manifestMomentMs(prop.created_at_ms, createdAt),
        manifestMomentMs(prop.updated_at_ms, updatedAt),
      );
    remap.set(prop.id, prop.id);
    return { propertyId: prop.id, created: result.changes > 0 };
  } catch (err) {
    rethrowImportConflict(
      err,
      'property',
      prop.id,
      `The import conflicts with an existing property (${prop.id}).`,
    );
  }
}

/**
 * Insert a type binding (`type_properties`). The property is assumed to be
 * already imported via {@link insertProperty}; this writes only the binding
 * row, looking up the property by name (merge-by-name semantics).
 */
function insertPropertyDefinition(
  ndb: NetworkDb,
  row: PropertyDefinition,
  propertyId: string,
): { created: boolean } {
  const visibleById = ndb
    .prepare('SELECT id FROM type_properties_v WHERE id = ? LIMIT 1')
    .get(row.id);
  if (visibleById !== undefined) return { created: false };
  const visibleByKey = ndb
    .prepare(
      `SELECT id FROM type_properties_v
        WHERE owner_type = ? AND owner_id = ? AND property_id = ? LIMIT 1`,
    )
    .get(row.owner_type, row.owner_id, propertyId);
  if (visibleByKey !== undefined) return { created: false };

  const ownById = ndb
    .prepare(
      `SELECT id FROM type_properties -- layers:physical-read — надгробие собственной строки слоя
        WHERE layer_id = ? AND deleted = 1 AND id = ? LIMIT 1`,
    )
    .get(ndb.layerId, row.id) as { id: string } | undefined;
  const own =
    ownById ??
    (ndb
      .prepare(
        `SELECT id FROM type_properties -- layers:physical-read — надгробие слоя с тем же ключом привязки
          WHERE layer_id = ? AND deleted = 1
            AND owner_type = ? AND owner_id = ? AND property_id = ? LIMIT 1`,
      )
      .get(ndb.layerId, row.owner_type, row.owner_id, propertyId) as
      | { id: string }
      | undefined);
  if (own !== undefined) {
    try {
      ndb
        .prepare(
          `UPDATE type_properties SET deleted = 0, owner_type = ?, owner_id = ?, property_id = ?,
             side = ?, required = ?, position = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.owner_type,
          row.owner_id,
          propertyId,
          row.side ?? null,
          row.required ? 1 : 0,
          row.position,
          own.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'type_property',
        own.id,
        `The import conflicts with an existing type property binding (${own.id}).`,
        { field: 'property_id' },
      );
    }
    return { created: false };
  }

  try {
    const result = ndb
      .prepare(
        `INSERT INTO type_properties (
           id, layer_id, deleted, base_version, owner_type, owner_id, property_id, side, required, position
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        ndb.layerId,
        row.owner_type,
        row.owner_id,
        propertyId,
        row.side ?? null,
        row.required ? 1 : 0,
        row.position,
      );
    return { created: result.changes > 0 };
  } catch (err) {
    rethrowImportConflict(
      err,
      'type_property',
      row.id,
      `The import conflicts with an existing type property binding (${row.id}).`,
    );
  }
}

/**
 * INSERT новой строки мысли в слой соединения: явный `layer_id` кладёт строку
 * в слой сессии (в сессии основы — в основу). Общий помощник обеих веток
 * создания мысли (по id и по заголовку), чтобы слой-осознанность была в одном
 * месте (задача d9db372a: импорт пишет в текущий выбор сессии).
 */
function insertThoughtRow(
  ndb: NetworkDb,
  id: string,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): void {
  const marked = markedColumns(t);
  // `thoughts.created_at` при импорте — политика «время появления в целевой
  // сети» (задание 28be05e9: не переносить). Парные `*_ms` (миграция 033)
  // обязаны следовать собственным ISO-меткам: без записи они оставались 0,
  // и вкладка «Метаданные» показывала 1970 год.
  const nowMs = Date.parse(now);
  ndb
    .prepare(
      `INSERT INTO thoughts (
         id, layer_id, title, title_norm, type_id, icon, icon_kind, icon_color, icon_attachment_id, active,
         is_protected, is_root, fg_color, bg_color, font_bold, font_italic,
         font_underline, font_strike, font_manual, version, created_at, created_by,
         updated_at, updated_by, marked_for_deletion, marked_for_deletion_at,
         marked_for_deletion_by, created_at_ms, updated_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      ndb.layerId,
      t.title,
      normalizeTitle(t.title),
      resolvedTypeId,
      t.icon,
      t.icon_kind,
      t.icon_color,
      t.icon_attachment_id,
      t.active ? 1 : 0,
      0, // is_protected — always 0 on import
      0, // is_root — always 0 on import
      t.fg_color,
      t.bg_color,
      t.font_bold ? 1 : 0,
      t.font_italic ? 1 : 0,
      t.font_underline ? 1 : 0,
      t.font_strike ? 1 : 0,
      fontManualBits(t), // явные значения манифеста; null — наследование
      1, // version
      now,
      actorUserId,
      now,
      actorUserId,
      marked.flag,
      marked.at,
      marked.by,
      nowMs,
      nowMs,
    );
}

/**
 * UPDATE полей мысли в СТРОКЕ ТЕКУЩЕГО СЛОЯ (`id + layer_id`). Вызывается после
 * `materializeShadow` (в слое — теневая строка с `base_version` предка, в
 * основе — own-строка без изменений): UPDATE в основе больше не задевает тени
 * дочерних слоёв, а правка в слое не трогает основу и соседей.
 * `restore = true` снимает надгробие собственной строки слоя (`deleted = 0`).
 * `created_at`/`created_by`/`is_root`/`is_protected` не меняются — политика
 * импорта: время создания не переносится, флаги HOME не из строки мысли.
 */
function updateThoughtRow(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
  restore: boolean,
): void {
  const marked = markedColumns(t);
  const nowMs = Date.parse(now);
  ndb
    .prepare(
      `UPDATE thoughts SET
         ${restore ? 'deleted = 0, ' : ''}title = ?, title_norm = ?, type_id = ?, icon = ?, icon_kind = ?, icon_color = ?,
         icon_attachment_id = ?,
         active = ?, fg_color = ?, bg_color = ?, font_bold = ?, font_italic = ?,
         font_underline = ?, font_strike = ?, font_manual = ?,
         marked_for_deletion = ?, marked_for_deletion_at = ?, marked_for_deletion_by = ?,
         version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
       WHERE id = ? AND layer_id = ?`,
    )
    .run(
      t.title,
      normalizeTitle(t.title),
      resolvedTypeId,
      t.icon,
      t.icon_kind,
      t.icon_color,
      t.icon_attachment_id,
      t.active ? 1 : 0,
      t.fg_color,
      t.bg_color,
      t.font_bold ? 1 : 0,
      t.font_italic ? 1 : 0,
      t.font_underline ? 1 : 0,
      t.font_strike ? 1 : 0,
      fontManualBits(t), // явные значения манифеста; null — наследование
      marked.flag,
      marked.at,
      marked.by,
      now,
      actorUserId,
      nowMs,
      t.id,
      ndb.layerId,
    );
}

/**
 * Восстановление надгробия СОБСТВЕННОЙ строки слоя при совпадении id мысли
 * манифеста (задача d9db372a): в контексте слоя строка слоя скрыта
 * (`deleted = 1`), поэтому `thoughts_v` её не видит и импорт создавал бы дубль
 * с новым id. Строка слоя оживает с данными архива (та же ветка полей, что при
 * обновлении по id), без новой строки и без сырой `SQLITE_CONSTRAINT_UNIQUE`
 * (`UNIQUE (id, layer_id)`). Возвращает false, если надгробия своей строки нет.
 */
function restoreOwnThoughtTombstone(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): boolean {
  const own = ndb
    .prepare(
      `SELECT deleted FROM thoughts -- layers:physical-read — надгробие собственной строки слоя (id манифеста)
        WHERE id = ? AND layer_id = ? LIMIT 1`,
    )
    .get(t.id, ndb.layerId) as { deleted: number } | undefined;
  if (own === undefined || own.deleted === 0) return false;
  updateThoughtRow(ndb, t, resolvedTypeId, actorUserId, now, true);
  return true;
}

/**
 * Insert (or update if `id` already exists) a thought row.
 * - For new thoughts: insert with the manifest id preserved, `is_root = 0`,
 *   `is_protected = 0`, and `created_by/updated_by = actor`.
 * - For existing thoughts (by id): update mutable fields from the manifest
 *   (title, type_id, active, visual flags), keep `is_root`/`is_protected` as
 *   they were in the target network.
 *
 * Слой-осознанность (d9db372a): существующая видимая строка читается из
 * `thoughts_v` (контекст сессии); в рабочем слое первая правка материализует
 * теневую строку (`materializeShadow`, `base_version`/`version` для слияния), а
 * UPDATE адресует строку ТЕКУЩЕГО слоя (`id + layer_id`). В основе UPDATE так
 * же больше не переписывает тени дочерних слоёв.
 *
 * Пометка корзины (`marked_for_deletion`/`_at`/`_by`) переносится из манифеста
 * и при создании, и при обновлении — как у публикаций и полок (0.11.1, ошибка
 * b3e0a1ee): без неё помеченная мысль после раунд-трипа приезжала живой.
 */
function insertOrUpdateThought(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): { id: string; action: 'created' | 'updated' | 'reused' } {
  const existing = ndb.prepare('SELECT id FROM thoughts_v WHERE id = ?').get(t.id) as
    | { id: string }
    | undefined;
  if (existing === undefined) {
    insertThoughtRow(ndb, t.id, t, resolvedTypeId, actorUserId, now);
    return { id: t.id, action: 'created' };
  }
  // S4 (13-layers.md §5.1): первая правка в рабочем слое материализует тень
  // строки-победителя; UPDATE адресует только строку соединения.
  materializeShadow(ndb, 'thoughts', t.id);
  updateThoughtRow(ndb, t, resolvedTypeId, actorUserId, now, false);
  return { id: t.id, action: 'updated' };
}

/**
 * Пометка корзины мысли из манифеста в виде SQL-аргументов. Отсутствие полей
 * (манифест 1.2, записанный до правки) трактуется как «не помечена» — как у
 * полок.
 */
function markedColumns(t: EtnxManifest['thoughts'][number]): {
  flag: number;
  at: string | null;
  by: string | null;
} {
  return {
    flag: t.marked_for_deletion === true ? 1 : 0,
    at: t.marked_for_deletion_at ?? null,
    by: t.marked_for_deletion_by ?? null,
  };
}

/**
 * Битовая карта `font_manual` из манифеста: бит выставлен только там, где
 * манифест несёт явное значение (`true`/`false`); `null` — «наследовать от
 * типа», бит не выставлен (02-data-model.md §3.1.1, `font-style.ts`). Сырые
 * колонки `font_*` — NOT NULL 0/1, tri-state живёт только в этой карте.
 */
function fontManualBits(t: EtnxManifest['thoughts'][number]): number {
  return (
    (t.font_bold !== null ? FONT_BOLD_BIT : 0) |
    (t.font_italic !== null ? FONT_ITALIC_BIT : 0) |
    (t.font_underline !== null ? FONT_UNDERLINE_BIT : 0) |
    (t.font_strike !== null ? FONT_STRIKE_BIT : 0)
  );
}

/**
 * Insert a thought that was matched by title only (not by id). The new id is
 * generated; the caller records the remap in `thoughtIdRemap`.
 */
function createThoughtForTitleMatch(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): { id: string } {
  const newId = randomUUID();
  insertThoughtRow(ndb, newId, t, resolvedTypeId, actorUserId, now);
  return { id: newId };
}

/**
 * Добавить синоним мысли по образцу `addSynonyms` (thought-service, S4/S6):
 * видимая строка читается из `thought_synonyms_v` (контекст сессии) и при
 * совпадении не пишется (повторный импорт/синоним основы); новая строка
 * пишется с `layer_id` слоя сессии, а `ON CONFLICT` оживляет надгробие
 * собственной строки слоя. `materializeShadow` мысли — до вставки: FTS-триггер
 * имён (`trg_synonyms_ai_names`) пересобирает строку мысли ТОГО ЖЕ слоя, и
 * без тени мысли в слое триггер не нашёл бы её строку.
 */
function insertSynonym(
  ndb: NetworkDb,
  row: { thought_id: string; synonym: string; synonym_norm: string },
): void {
  materializeShadow(ndb, 'thoughts', row.thought_id);
  const visible = ndb
    .prepare(
      `SELECT 1 FROM thought_synonyms_v
        WHERE thought_id = ? AND synonym_norm = ? LIMIT 1`,
    )
    .get(row.thought_id, row.synonym_norm);
  if (visible !== undefined) return;
  ndb
    .prepare(
      `INSERT INTO thought_synonyms (thought_id, synonym, synonym_norm, layer_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (thought_id, synonym_norm, layer_id) DO UPDATE SET
         deleted = 0, synonym = excluded.synonym`,
    )
    .run(row.thought_id, row.synonym, row.synonym_norm, ndb.layerId);
}

/**
 * Unix-ms момента из манифеста с фолбэком на ISO-поле строки: архивы
 * 1.1/1.2 не гарантируют ms (валидатор их не требует), а `created_at_ms`
 * в `links` — NOT NULL INTEGER. Строка не должна терять время: при
 * отсутствии ms берём его из парного ISO, при битом ISO — текущий момент.
 */
function manifestMomentMs(ms: unknown, iso: unknown): number {
  if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) return ms;
  const parsed = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

type LinkInsertOutcome =
  | { kind: 'created'; id: string }
  | { kind: 'existing'; id: string }
  | { kind: 'restored'; id: string }
  | { kind: 'duplicate'; existingId: string }
  | { kind: 'tombstone'; id: string }
  | { kind: 'collision'; actual: { source_id: string; target_id: string; type_id: string | null } };

function sameLinkTriple(
  a: { source_id: string; target_id: string; type_id: string | null },
  b: { source_id: string; target_id: string; type_id: string | null },
): boolean {
  return a.source_id === b.source_id && a.target_id === b.target_id && a.type_id === b.type_id;
}

/**
 * Писатель ребра в контексте сессии:
 *   * видимое ребро (`links_v`) с тем же id — сверка тройки (existing/collision);
 *   * надгробие собственной строки слоя: в основе — прежний пропуск
 *     (`tombstone`, политика импорта до техпроекта 6d4161de), в слое — оживление
 *     данными архива при совпадении тройки, иначе коллизия;
 *   * живая видимая связь с той же тройкой под другим id — дубль;
 *   * иначе INSERT с явным `layer_id` слоя сессии.
 *
 * Нарушение UNIQUE (кроме уже разобранных веток) — доменная `VALIDATION_ERROR`
 * с адресом ребра; триггеры (RAISE(ABORT)) пробрасываются как есть.
 */
function insertLink(
  ndb: NetworkDb,
  row: Link,
  actorUserId: string,
  now: string,
): LinkInsertOutcome {
  const expected = {
    source_id: row.source_id,
    target_id: row.target_id,
    type_id: row.type_id ?? null,
  };
  const visibleById = ndb
    .prepare('SELECT source_id, target_id, type_id FROM links_v WHERE id = ? LIMIT 1')
    .get(row.id) as
    | { source_id: string; target_id: string; type_id: string | null }
    | undefined;
  if (visibleById !== undefined) {
    const actual = {
      source_id: visibleById.source_id,
      target_id: visibleById.target_id,
      type_id: visibleById.type_id ?? null,
    };
    return sameLinkTriple(actual, expected)
      ? { kind: 'existing', id: row.id }
      : { kind: 'collision', actual };
  }

  const own = ndb
    .prepare(
      `SELECT source_id, target_id, type_id, deleted FROM links -- layers:physical-read — собственная строка слоя (живая/надгробие)
        WHERE id = ? AND layer_id = ? LIMIT 1`,
    )
    .get(row.id, ndb.layerId) as
    | { source_id: string; target_id: string; type_id: string | null; deleted: number }
    | undefined;
  if (own !== undefined) {
    const actual = {
      source_id: own.source_id,
      target_id: own.target_id,
      type_id: own.type_id ?? null,
    };
    if (own.deleted === 1) {
      if (isBaseContext(ndb)) return { kind: 'tombstone', id: row.id };
      if (!sameLinkTriple(actual, expected)) return { kind: 'collision', actual };
      const duplicateId = visibleLinkIdByTriple(
        ndb,
        expected.source_id,
        expected.target_id,
        expected.type_id,
        row.id,
      );
      if (duplicateId !== undefined) return { kind: 'duplicate', existingId: duplicateId };
      const nowMs = Date.parse(now);
      ndb
        .prepare(
          `UPDATE links SET deleted = 0, source_id = ?, target_id = ?, type_id = ?,
             color = ?, style = ?, width = ?, active = ?,
             marked_for_deletion = ?, marked_for_deletion_at = ?, marked_for_deletion_by = ?,
             version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.source_id,
          row.target_id,
          row.type_id,
          row.color ?? null,
          row.style ?? null,
          row.width ?? null,
          row.active ? 1 : 0,
          row.marked_for_deletion ? 1 : 0,
          row.marked_for_deletion_at,
          row.marked_for_deletion_by,
          now,
          actorUserId,
          nowMs,
          row.id,
          ndb.layerId,
        );
      return { kind: 'restored', id: row.id };
    }
    return sameLinkTriple(actual, expected)
      ? { kind: 'existing', id: row.id }
      : { kind: 'collision', actual };
  }

  const duplicateId = visibleLinkIdByTriple(
    ndb,
    expected.source_id,
    expected.target_id,
    expected.type_id,
    row.id,
  );
  if (duplicateId !== undefined) return { kind: 'duplicate', existingId: duplicateId };

  try {
    // Метка корзины — такая же часть ребра, как у мыслей/публикаций/полок
    // (класс ошибки 5b0dba7d: экспорт несёт её в `links`, импорт не читал).
    const result = ndb
      .prepare(
        `INSERT INTO links (
           id, layer_id, deleted, base_version,
           source_id, target_id, type_id, color, style, width, active, version,
           marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        ndb.layerId,
        row.source_id,
        row.target_id,
        row.type_id,
        row.color ?? null,
        row.style ?? null,
        row.width ?? null,
        row.active ? 1 : 0,
        row.version,
        row.marked_for_deletion ? 1 : 0,
        row.marked_for_deletion_at,
        row.marked_for_deletion_by,
        row.created_at,
        row.updated_at,
        actorUserId,
        actorUserId,
        manifestMomentMs(row.created_at_ms, row.created_at),
        manifestMomentMs(row.updated_at_ms, row.updated_at),
      );
    return result.changes > 0 ? { kind: 'created', id: row.id } : { kind: 'existing', id: row.id };
  } catch (err) {
    rethrowImportConflict(
      err,
      'link',
      row.id,
      `The import conflicts with an existing link (${row.id}).`,
      { source_id: row.source_id, target_id: row.target_id, type_id: row.type_id },
    );
  }
}

/**
 * Записать комментарий манифеста под фактического первичного владельца.
 *
 * Владелец может быть мыслью или связью (ошибка 9be614c4): `owner_type` —
 * параметр, а не константа. Возвращается фактический id записи: у постоянного
 * комментария при совпадении владельца с существующим в приёмнике id записи
 * может отличаться от манифестного, и все привязки обязаны лечь на живой id.
 * `null` — запись не создана (id манифеста занят чужой записью).
 */
function insertComment(
  ndb: NetworkDb,
  c: Comment,
  primary: CommentTarget,
  actorUserId: string,
  now: string,
): { action: 'created' | 'updated'; id: string } | null {
  // 0.10.1: архив несёт полные UTC-инстансы, но старые/внешние .etnx могут
  // содержать «голую дату» или пустое окончание хронологической — приводим
  // их к конвенции записи, иначе импорт нарушил бы инвариант хранилища.
  const validFrom = normaliseInstant(c.valid_from, 'valid_from', 'start') ?? c.created_at;
  const validTo =
    c.kind === 'permanent'
      ? null
      : (normaliseInstant(c.valid_to, 'valid_to', 'end') ?? validFrom);
  const useTime = c.use_time === true ? 1 : 0;
  // Метки ms — контракт DTO `Comment` («сервер всегда возвращает»): без них
  // комментарий после импорта показывал 1970 год. Архивы без ms восстанавливаются
  // из парного ISO (ошибка 28be05e9, как у рёбер/вложений).
  const createdMs = manifestMomentMs(c.created_at_ms, c.created_at);
  const updatedMs = manifestMomentMs(c.updated_at_ms, c.updated_at);
  if (c.kind === 'permanent') {
    // Ветка `permanent_comments_updated`. Строка выбирается из `comments_v` —
    // редакция, видимая в контексте слоя соединения. В рабочем слое первая
    // правка материализует тень (`materializeShadow`: base_version/version),
    // а UPDATE адресует строку ТЕКУЩЕГО слоя (`id + layer_id`): основа и
    // соседние слои не меняются (ошибка ab696fb1 + слой-осознанность d9db372a).
    const existing = ndb
      .prepare(
        "SELECT id FROM comments_v WHERE owner_type = ? AND owner_id = ? AND kind = 'permanent'",
      )
      .get(primary.owner_type, primary.owner_id) as { id: string } | undefined;
    if (existing !== undefined) {
      materializeShadow(ndb, 'comments', existing.id);
      ndb
        .prepare(
          `UPDATE comments SET title = ?, body_md = ?, body_html = ?, use_time = ?, version = version + 1,
             updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          c.title,
          c.body_md,
          c.body_html,
          useTime,
          now,
          actorUserId,
          Date.parse(now),
          existing.id,
          ndb.layerId,
        );
      // Проекция задач (0.16.1): импорт мог изменить строки `- [ ]`.
      queueTaskReparse(ndb, existing.id);
      return { action: 'updated', id: existing.id };
    }
    // Надгробие СОБСТВЕННОЙ строки слоя по тому же владельцу: `comments_v`
    // его не показывает, а `UNIQUE (id, layer_id)` и
    // `idx_comments_permanent_one` не дают вставить строку заново. Строка
    // слоя оживает данными архива (`deleted = 0`) — без дубля и без
    // молчаливого пропуска (`INSERT OR IGNORE` возвращал null).
    const ownTombstone = ndb
      .prepare(
        `SELECT id FROM comments -- layers:physical-read — надгробие постоянника собственной строки слоя
          WHERE layer_id = ? AND owner_type = ? AND owner_id = ? AND kind = 'permanent'
            AND deleted = 1 LIMIT 1`,
      )
      .get(ndb.layerId, primary.owner_type, primary.owner_id) as { id: string } | undefined;
    if (ownTombstone !== undefined) {
      ndb
        .prepare(
          `UPDATE comments SET deleted = 0, title = ?, body_md = ?, body_html = ?, use_time = ?,
             version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          c.title,
          c.body_md,
          c.body_html,
          useTime,
          now,
          actorUserId,
          Date.parse(now),
          ownTombstone.id,
          ndb.layerId,
        );
      queueTaskReparse(ndb, ownTombstone.id);
      return { action: 'updated', id: ownTombstone.id };
    }
    const occupiedPermanent = ndb
      .prepare('SELECT id FROM comments_v WHERE id = ? LIMIT 1')
      .get(c.id);
    if (occupiedPermanent !== undefined) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `The import conflicts with an existing comment (${c.id}).`,
        { code: 'import_conflict', entity_type: 'comment', entity_id: c.id },
      );
    }
    try {
      ndb
        .prepare(
          `INSERT INTO comments (
             id, layer_id, deleted, base_version,
             owner_type, owner_id, kind, title, body_md, body_html,
             valid_from, valid_to, use_time, version, created_at, created_by,
             updated_at, updated_by, created_at_ms, updated_at_ms
           ) VALUES (?, ?, 0, 0, ?, ?, 'permanent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          c.id,
          ndb.layerId,
          primary.owner_type,
          primary.owner_id,
          c.title,
          c.body_md,
          c.body_html,
          validFrom,
          validTo,
          useTime,
          c.version,
          c.created_at,
          // Авторство — актор импорта (f6210ab6, требование 55010a4c).
          actorUserId,
          c.updated_at,
          actorUserId,
          createdMs,
          updatedMs,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'comment',
        c.id,
        `The import conflicts with an existing comment (${c.id}).`,
      );
    }
    // Проекция задач (0.16.1): тело импортированного комментария разбирается
    // хуком записи после коммита.
    queueTaskReparse(ndb, c.id);
    return { action: 'created', id: c.id };
  }
  // Chronological: видимая строка с тем же id — идемпотентный повтор;
  // чужая запись с занятым id — доменная ошибка конфликта.
  const visibleChrono = ndb
    .prepare('SELECT owner_type, owner_id, kind FROM comments_v WHERE id = ? LIMIT 1')
    .get(c.id) as { owner_type: string; owner_id: string; kind: string } | undefined;
  if (visibleChrono !== undefined) {
    const same =
      visibleChrono.kind === 'chronological' &&
      visibleChrono.owner_type === primary.owner_type &&
      visibleChrono.owner_id === primary.owner_id;
    if (!same) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `The import conflicts with an existing comment (${c.id}).`,
        { code: 'import_conflict', entity_type: 'comment', entity_id: c.id },
      );
    }
    queueTaskReparse(ndb, c.id);
    return { action: 'updated', id: c.id };
  }
  // Надгробие собственной строки слоя по id — оживает данными архива.
  const ownTombstone = ndb
    .prepare(
      `SELECT id FROM comments -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(c.id, ndb.layerId) as { id: string } | undefined;
  if (ownTombstone !== undefined) {
    ndb
      .prepare(
        `UPDATE comments SET deleted = 0, owner_type = ?, owner_id = ?, kind = 'chronological',
           title = ?, body_md = ?, body_html = ?, valid_from = ?, valid_to = ?, use_time = ?,
           version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        primary.owner_type,
        primary.owner_id,
        c.title,
        c.body_md,
        c.body_html,
        validFrom,
        validTo,
        useTime,
        now,
        actorUserId,
        Date.parse(now),
        c.id,
        ndb.layerId,
      );
    queueTaskReparse(ndb, c.id);
    return { action: 'updated', id: c.id };
  }
  try {
    const result = ndb
      .prepare(
        `INSERT INTO comments (
           id, layer_id, deleted, base_version,
           owner_type, owner_id, kind, title, body_md, body_html,
           valid_from, valid_to, use_time, version, created_at, created_by,
           updated_at, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, 'chronological', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.id,
        ndb.layerId,
        primary.owner_type,
        primary.owner_id,
        c.title,
        c.body_md,
        c.body_html,
        validFrom,
        validTo,
        useTime,
        c.version,
        c.created_at,
        // Авторство — актор импорта (f6210ab6, требование 55010a4c).
        actorUserId,
        c.updated_at,
        actorUserId,
        createdMs,
        updatedMs,
      );
    queueTaskReparse(ndb, c.id);
    return { action: result.changes > 0 ? 'created' : 'updated', id: c.id };
  } catch (err) {
    rethrowImportConflict(
      err,
      'comment',
      c.id,
      `The import conflicts with an existing comment (${c.id}).`,
    );
  }
}

/**
 * Привести строку `property_values` манифеста к форме `PropertyValue`.
 *
 * Манифесты прежних версий (до исправления экспорта, ошибка 5b0dba7d) не несли
 * `value`: данные лежали в физических `value_*`. Восстанавливаем значение из
 * непустой колонки — иначе архивы, созданные до правки, продолжают терять
 * значения. Поле `value` (даже `null`) считается новой формой и не трогается.
 */
function normaliseStoredPropertyValue(row: PropertyValue): PropertyValue {
  if (Object.prototype.hasOwnProperty.call(row, 'value')) return row;
  return {
    ...row,
    value: valueFromStoredColumns(row as unknown as StoredPropertyValueFields),
  };
}

/**
 * Spread `value` across the `property_values.value_*` columns based on the
 * definition's value_type. Falls back to `value_text` when the runtime
 * value does not match the declared type — preserves data round-tripping
 * across versions even when the source type was renamed.
 *
 * The row id is recomputed deterministically from the RESOLVED natural key
 * (bug dc119240): the archive's own `pv.id` was minted against the SOURCE
 * network's owner/property ids and can differ after remapping, which would
 * reintroduce the random-id divergence this id scheme exists to prevent.
 * Nothing ever references a `property_values` id, so replacing it is safe.
 */
function insertPropertyValue(
  ndb: NetworkDb,
  pv: PropertyValue,
  resolvedOwnerId: string,
  actorUserId: string,
  now: string,
): void {
  const value: PropertyValueValue = pv.value;
  const column = columnFor(readPropertyValueType(ndb, pv.property_id), value);
  const raw = coerce(value);
  const id = propertyValueId(pv.owner_type, resolvedOwnerId, pv.property_id);
  // 0.14.1 (задача 3948af62): `created_at` — время появления значения.
  // Архив несёт `created_at_ms`, если запись его знала; иначе (старые архивы)
  // единственная доступная отметка — `updated_at`.
  const createdAt =
    typeof pv.created_at_ms === 'number' && pv.created_at_ms > 0
      ? new Date(pv.created_at_ms).toISOString()
      : pv.updated_at;
  const assignColumn =
    column === 'value_text'
      ? 'value_text = ?'
      : column === 'value_date'
        ? 'value_date = ?'
        : column === 'value_number'
          ? 'value_number = ?'
          : 'value_bool = ?';
  const createdMs = manifestMomentMs(pv.created_at_ms, createdAt);
  const updatedMs = manifestMomentMs(pv.updated_at_ms, pv.updated_at);

  // Видимое значение (контекст сессии): в слое — тень + UPDATE строки слоя;
  // в основе materializeShadow — no-op, UPDATE адресует базу.
  const visible = ndb
    .prepare(
      `SELECT id FROM property_values_v
        WHERE owner_type = ? AND owner_id = ? AND property_id = ? LIMIT 1`,
    )
    .get(pv.owner_type, resolvedOwnerId, pv.property_id) as { id: string } | undefined;
  if (visible !== undefined) {
    materializeShadow(ndb, 'property_values', visible.id);
    ndb
      .prepare(
        `UPDATE property_values SET deleted = 0,
           value_text = NULL, value_date = NULL, value_number = NULL, value_bool = NULL,
           ${assignColumn}, updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        ...colArgs(column, raw),
        pv.updated_at,
        actorUserId,
        updatedMs,
        visible.id,
        ndb.layerId,
      );
    return;
  }

  // Надгробие собственной строки слоя по тому же естественному ключу —
  // оживает данными архива.
  const own = ndb
    .prepare(
      `SELECT id FROM property_values -- layers:physical-read — надгробие собственной строки слоя
        WHERE layer_id = ? AND deleted = 1
          AND owner_type = ? AND owner_id = ? AND property_id = ?
        LIMIT 1`,
    )
    .get(ndb.layerId, pv.owner_type, resolvedOwnerId, pv.property_id) as
    | { id: string }
    | undefined;
  if (own !== undefined) {
    ndb
      .prepare(
        `UPDATE property_values SET deleted = 0, owner_type = ?, owner_id = ?, property_id = ?,
           value_text = NULL, value_date = NULL, value_number = NULL, value_bool = NULL,
           ${assignColumn}, updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        pv.owner_type,
        resolvedOwnerId,
        pv.property_id,
        ...colArgs(column, raw),
        now,
        actorUserId,
        Date.parse(now),
        own.id,
        ndb.layerId,
      );
    return;
  }

  try {
    ndb
      .prepare(
        `INSERT INTO property_values (
           id, layer_id, deleted, base_version,
           owner_type, owner_id, property_id,
           value_text, value_date, value_number, value_bool,
           updated_at, created_at,
           created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ${colInit(column)}, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        pv.owner_type,
        resolvedOwnerId,
        pv.property_id,
        ...colArgs(column, raw),
        pv.updated_at,
        createdAt,
        actorUserId,
        actorUserId,
        createdMs,
        updatedMs,
      );
  } catch (err) {
    rethrowImportConflict(
      err,
      'property_value',
      id,
      `The import conflicts with an existing property value (${id}).`,
      {
        owner_type: pv.owner_type,
        owner_id: resolvedOwnerId,
        property_id: pv.property_id,
      },
    );
  }
}

/**
 * Map a property value to its canonical storage column. Значение-дата хранится
 * в `value_date` (как в рантайме, 02-data-model.md §3.5): манифест несёт её
 * строкой, поэтому тип берётся из реестра свойств, а не из JS-типа значения.
 * Множественные `url`-значения (JSON-массив строк) лежат в `value_text`, как
 * и в рантайме; легаси thought_ref-массивы сюда не доходят — они
 * материализуются рёбрами до insertPropertyValue.
 */
function columnFor(
  valueType: PropertyValueType | null,
  value: PropertyValueValue,
): 'value_text' | 'value_date' | 'value_number' | 'value_bool' {
  if (valueType === 'date' && typeof value === 'string' && value !== '') return 'value_date';
  if (typeof value === 'number') return 'value_number';
  if (typeof value === 'boolean') return 'value_bool';
  return 'value_text';
}

/** `value_type` свойства реестра; `null` — свойства нет (значение не применится). */
function readPropertyValueType(ndb: NetworkDb, propertyId: string): PropertyValueType | null {
  const row = ndb.prepare('SELECT value_type FROM properties_v WHERE id = ?').get(propertyId) as
    | { value_type: PropertyValueType }
    | undefined;
  return row?.value_type ?? null;
}

/** Convert a property value to the SQL-friendly representation for its column. */
function coerce(value: PropertyValueValue): string | number | null {
  if (value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (Array.isArray(value)) return JSON.stringify(value);
  return value;
}

/** SQL fragment for the value_* slots of the INSERT clause — the chosen
 * column's placeholder stands in its own position, the rest are NULL. */
function colInit(column: string): string {
  if (column === 'value_text') return '?, NULL, NULL, NULL';
  if (column === 'value_date') return 'NULL, ?, NULL, NULL';
  if (column === 'value_number') return 'NULL, NULL, ?, NULL';
  return 'NULL, NULL, NULL, ?';
}

/** Argument slot for the column (others stay NULL). */
function colArgs(
  column: string,
  raw: string | number | null,
): Array<string | number | null> {
  if (column === 'value_text') return [raw];
  if (column === 'value_number') return [raw];
  if (column === 'value_bool') return [raw];
  return [raw];
}

/**
 * Необязательные поля строки вложения, которые схема манифеста (`typed`)
 * допускает отсутствующими, а колонки хранения — NOT NULL. Импорт дополняет
 * их дефолтами (ошибка 6da6de72): `id` — новый, `position` — 0, `created_at`
 * — момент импорта, `created_by` — актор. Нормализация стоит на единственном
 * входе из манифеста: так обещание схемы «отсутствующее необязательное поле не
 * делает архив невалидным» выполняется и до `attachmentRowExists`, и в обоих
 * писателях ниже (они получают полную запись, а не `undefined` в bind).
 */
function normaliseAttachmentDefaults(
  a: EtnxManifest['attachments'][number],
  actorUserId: string,
  now: string,
): EtnxManifest['attachments'][number] {
  // Статический тип `EtnxAttachment` описывает снимок экспорта, где поля
  // всегда есть; схема чтения (`MANIFEST_SECTION_SHAPES`) их не требует.
  const raw = a as Partial<
    Pick<EtnxManifest['attachments'][number], 'id' | 'position' | 'created_at' | 'created_by'>
  >;
  return {
    ...a,
    id: raw.id ?? randomUUID(),
    position: raw.position ?? 0,
    created_at: raw.created_at ?? now,
    created_by: raw.created_by ?? actorUserId,
  };
}

function insertAttachment(
  ndb: NetworkDb,
  a: EtnxManifest['attachments'][number],
  resolvedOwnerId: string,
  actorUserId: string,
  now: string,
): void {
  // Схема `attachments` (009 + 015 + 025 + 033) не имеет колонки `updated_at`
  // (только `created_at` + пара `updated_by` / `*_ms`). Пишем существующие
  // колонки — как в каноническом INSERT `attachment-service.ts` (ошибка
  // af6ebdea).
  const nowMs = Date.parse(now);
  const createdMs = Date.parse(a.created_at);
  const visible = ndb
    .prepare('SELECT id FROM attachments_v WHERE id = ? LIMIT 1')
    .get(a.id);
  if (visible !== undefined) return;
  // Надгробие собственной строки слоя — оживает данными архива.
  const own = ndb
    .prepare(
      `SELECT id FROM attachments -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(a.id, ndb.layerId) as { id: string } | undefined;
  if (own !== undefined) {
    ndb
      .prepare(
        `UPDATE attachments SET deleted = 0, owner_type = ?, owner_id = ?, kind = ?, url = ?,
           file_path = ?, file_size = ?, mime_type = ?, title = ?, description = ?, icon = ?,
           position = ?, updated_by = ?, updated_at_ms = ?, content_hash = NULL
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        a.owner_type,
        resolvedOwnerId,
        a.kind,
        a.url,
        a.file_path,
        a.file_size,
        a.mime_type,
        a.title,
        a.description,
        a.icon,
        a.position,
        actorUserId,
        nowMs,
        a.id,
        ndb.layerId,
      );
    return;
  }
  try {
    ndb
      .prepare(
        `INSERT INTO attachments (
           id, layer_id, deleted, base_version,
           owner_type, owner_id, kind, url, file_path, file_size,
           mime_type, title, description, icon, position,
           created_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        a.id,
        ndb.layerId,
        a.owner_type,
        resolvedOwnerId,
        a.kind,
        a.url,
        a.file_path,
        a.file_size,
        a.mime_type,
        a.title,
        a.description,
        a.icon,
        a.position,
        a.created_at,
        // Авторство — актор импорта (f6210ab6, требование 55010a4c); время из манифеста.
        actorUserId,
        actorUserId,
        Number.isNaN(createdMs) ? nowMs : createdMs,
        nowMs,
      );
  } catch (err) {
    rethrowImportConflict(
      err,
      'attachment',
      a.id,
      `The import conflicts with an existing attachment (${a.id}).`,
    );
  }
}

/**
 * Есть ли в видимом контексте сессии строка вложения с этим id. Определяет
 * идемпотентность повторного импорта (ошибка 626f4ff9): при существующей
 * видимой строке физический файл заново не распаковывается. Надгробие слоя
 * строку скрывает — импорт обязан оживить её данными архива.
 */
function attachmentRowExists(ndb: NetworkDb, id: string): boolean {
  return (
    ndb
      .prepare('SELECT 1 FROM attachments_v WHERE id = ? LIMIT 1')
      .get(id) !== undefined
  );
}

/**
 * Убрать файлы вложений, записанные неудавшейся попыткой импорта (ошибка
 * 2371b07d). Транзакция SQLite откатила строки, но файловые эффекты не видит;
 * `registerWriteRollback` здесь был бы no-op — импорт не идёт через
 * `runWriteCore`, и стек откатов попытки на соединении не создан. Удаляются
 * РОВНО пути этой попытки (собранные до `writeFileSync`): файлы прежних
 * успешных импортов и чужие файлы каталога вложений не затрагиваются.
 *
 * Сбой уборки не подменяет исходную ошибку импорта — так же ведёт себя
 * `applyWriteRollbacks` в ядре записи.
 */
function discardWrittenAttachmentFiles(paths: readonly string[]): void {
  for (const filePath of paths) {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Уборка — best-effort: смысл ошибки импорта важнее уборки файла.
    }
  }
}

/**
 * id живого видимого ребра приёмника с той же тройкой `(source, target, type)`
 * под другим id (ошибка 9be614c4). Читается `links_v` — контекст сессии, куда
 * теперь пишет импорт; `type_id IS ?` — null-safe сравнение SQLite.
 */
function visibleLinkIdByTriple(
  ndb: NetworkDb,
  sourceId: string,
  targetId: string,
  typeId: string | null,
  excludeId: string,
): string | undefined {
  const row = ndb
    .prepare(
      `SELECT id FROM links_v
        WHERE source_id = ? AND target_id = ? AND type_id IS ? AND id <> ?
        LIMIT 1`,
    )
    .get(sourceId, targetId, typeId, excludeId) as { id: string } | undefined;
  return row?.id;
}

/**
 * Строка владения вложения — второй источник истины о владении после
 * миграции 050 (ADR 9f90b010, сущность 2868dac0). Импорт пишет её напрямую,
 * а не каноническим `insertOwnership` (`attachment-service.ts`): тот пишет в
 * слой соединения сессии и ставит временем владения момент добавления, а
 * импорт применяет СНИМОК — все ветвимые строки ложатся в основу (как
 * `publication_order`/`shelf_items` и legacy-колонки `attachments`), а
 * `created_at` берётся из манифеста, `created_by` — актор импорта
 * (ошибка f6210ab6, требование 55010a4c).
 *
 * Идемпотентно: повторная пара (вложение, владелец) оживляет надгробие и
 * обновляет позицию — как upsert поузлового порядка публикации; живая строка
 * с той же позицией не меняется. Ошибка 6da6de72: до правки импорт писал
 * только `attachments`, и `listAttachments`/REST не видели вложений.
 */
function insertAttachmentOwnership(
  ndb: NetworkDb,
  a: EtnxManifest['attachments'][number],
  ownerId: string,
  actorUserId: string,
): void {
  // Живое владение в слое держит и тень владельца (как в каноническом
  // `insertOwnership`, attachment-service.ts).
  const ownerTable =
    a.owner_type === 'thought'
      ? 'thoughts'
      : a.owner_type === 'link'
        ? 'links'
        : 'publications';
  materializeShadow(ndb, ownerTable, ownerId);
  const visible = ndb
    .prepare(
      `SELECT id FROM attachment_owners_v
        WHERE attachment_id = ? AND owner_type = ? AND owner_id = ? LIMIT 1`,
    )
    .get(a.id, a.owner_type, ownerId) as { id: string } | undefined;
  if (visible !== undefined) {
    materializeShadow(ndb, 'attachment_owners', visible.id);
    ndb
      .prepare(
        'UPDATE attachment_owners SET deleted = 0, position = ? WHERE id = ? AND layer_id = ?',
      )
      .run(a.position, visible.id, ndb.layerId);
    return;
  }
  try {
    ndb
      .prepare(
        `INSERT INTO attachment_owners (
           id, layer_id, deleted, base_version, attachment_id, owner_type, owner_id,
           position, created_at, created_by
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(attachment_id, owner_type, owner_id, layer_id) DO UPDATE SET
           deleted = 0, position = excluded.position`,
      )
      .run(
        randomUUID(),
        ndb.layerId,
        a.id,
        a.owner_type,
        ownerId,
        a.position,
        a.created_at,
        actorUserId,
      );
  } catch (err) {
    rethrowImportConflict(
      err,
      'attachment',
      a.id,
      `The import conflicts with an existing attachment ownership (${a.id}).`,
    );
  }
}

/**
 * Привязка комментария к владельцу (m2m, L20) — слой-осознанно для обоих видов:
 * видимая строка читается из `comment_targets_v` (контекст сессии) и при
 * совпадении не пишется; новая пишется с `layer_id` слоя сессии, а
 * `ON CONFLICT` оживляет надгробие собственной строки слоя.
 */
function upsertCommentTarget(
  ndb: NetworkDb,
  commentId: string,
  ownerType: 'thought' | 'link',
  ownerId: string,
): void {
  const visible = ndb
    .prepare(
      `SELECT 1 FROM comment_targets_v
        WHERE comment_id = ? AND owner_type = ? AND owner_id = ? LIMIT 1`,
    )
    .get(commentId, ownerType, ownerId);
  if (visible !== undefined) return;
  try {
    ndb
      .prepare(
        `INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (comment_id, owner_type, owner_id, layer_id) DO UPDATE SET deleted = 0`,
      )
      .run(commentId, ownerType, ownerId, ndb.layerId);
  } catch (err) {
    rethrowImportConflict(
      err,
      'comment',
      commentId,
      `The import conflicts with an existing comment target (${commentId}).`,
      { owner_type: ownerType, owner_id: ownerId },
    );
  }
}

function insertCommentTarget(
  ndb: NetworkDb,
  commentId: string,
  ownerType: 'thought' | 'link',
  ownerId: string,
): void {
  upsertCommentTarget(ndb, commentId, ownerType, ownerId);
}

/**
 * Привязка ПОСТОЯННОГО комментария — тот же слой-осознанный писатель
 * (часть писателя постоянника в пилоте d9db372a).
 */
function upsertPermanentCommentTarget(
  ndb: NetworkDb,
  commentId: string,
  ownerType: 'thought' | 'link',
  ownerId: string,
): void {
  upsertCommentTarget(ndb, commentId, ownerType, ownerId);
}

/**
 * Резолв привязок записи манифеста в сети-приёмнике (ошибка 07f44e0b).
 *
 * Мысли адресуются по `thoughtIdRemap` (импорт выдаёт им новые id); связи —
 * по `linkIdRemap` (id ребра при импорте сохраняется, но привязка допустима
 * только к ребру, подтверждённому манифестом, — защита от коллизии id,
 * ошибка 9be614c4). Первичная привязка идёт первой: если она не резолвится
 * (её мысль вне среза), первичной становится первая резолвнувшаяся цель —
 * запись переносится, если резолвится хотя бы одна привязка. Совсем без
 * резолвнувшихся привязок запись пропускается, как раньше.
 */
function resolveCommentTargets(
  c: Comment,
  thoughtIdRemap: ReadonlyMap<string, string>,
  linkIdRemap: ReadonlyMap<string, string>,
): CommentTarget[] {
  const key = (t: CommentTarget): string => `${t.owner_type}:${t.owner_id}`;
  const primary: CommentTarget = { owner_type: c.owner_type, owner_id: c.owner_id };
  const primaryKey = key(primary);
  // targets DTO несёт полный набор вместе с первичной; порядок строк из БД
  // не гарантирует первичность первой — ставим её явно и начинаем с неё.
  // Архивы прежних версий могут не нести поле вовсе: остаётся первичная привязка.
  const sourceTargets = Array.isArray(c.targets) ? c.targets : [];
  const ordered = [primary, ...sourceTargets.filter((t) => key(t) !== primaryKey)];
  const resolved: CommentTarget[] = [];
  const seen = new Set<string>();
  for (const t of ordered) {
    const k = key(t);
    if (seen.has(k)) continue;
    seen.add(k);
    const ownerId =
      t.owner_type === 'thought'
        ? thoughtIdRemap.get(t.owner_id)
        : linkIdRemap.get(t.owner_id);
    if (ownerId === undefined) continue;
    resolved.push({ owner_type: t.owner_type, owner_id: ownerId });
  }
  return resolved;
}

/**
 * Предупреждение о превышении лимита целей хроно-записи (решение заказчика
 * 21.12.2026, ошибка 44d9a5c5, спека 80acb4cf, требование 6679e3d3).
 *
 * Импорт не отклоняет и не усекает такую запись: она переносится целиком со
 * всеми целями-мыслями, а превышение `COMMENT_TARGETS_MAX` адресуется
 * машинным предупреждением (`entity_type: 'comment'`, `entity_id` — id записи
 * хроники, `details: { count, limit }`). `count` — число целей-мыслей: цели-
 * связи отбрасываются по ADR 45f3d9a4 и в лимит не входят.
 */
function commentTargetsLimitWarning(commentId: string, count: number): ImportWarning | null {
  if (count <= COMMENT_TARGETS_MAX) return null;
  return {
    code: 'comment_targets_limit_exceeded',
    entity_type: 'comment',
    entity_id: commentId,
    details: { count, limit: COMMENT_TARGETS_MAX },
  };
}

// ---------------------------------------------------------------------------
// Публикации и полки (0.11.1, задача 950e0a59; требование de697045)
// ---------------------------------------------------------------------------

/**
 * Идемпотентный upsert публикации по `id` (требование de697045). Все поля
 * карточки переносятся как есть: `title_recipe`/`text_sources`/
 * `extra_properties` — из JSON-полей DTO в JSON-текст хранилища; рецепты,
 * адресующие мысли, отсутствующие в срезе, остаются как есть и просто
 * возвращают пустой результат (данные не теряются). `cover_kind` — вычисляемое
 * поле DTO, не хранится и игнорируется. Время (`created_at`/`updated_at`) и
 * `version` берутся из манифеста — иначе повторный экспорт не совпал бы с
 * исходным; авторство (`created_by`/`updated_by`) переписывается на актора
 * импорта (ошибка f6210ab6, требование 55010a4c) и в тождественность не
 * входит. Существующая публикация обновляется, новая вставляется с тем
 * же `id`.
 */
function upsertPublication(
  ndb: NetworkDb,
  p: Publication,
  actorUserId: string,
  now: string,
): 'created' | 'updated' {
  const titleRecipe = p.title_recipe === null ? null : JSON.stringify(p.title_recipe);
  // Настройка иерархии разделов (0.17.2, задача dea01588): манифест прежних
  // версий поля не несёт — это NULL (структурные связи), версия формата не
  // поднимается.
  const sectionHierarchy =
    p.section_hierarchy === null || p.section_hierarchy === undefined
      ? null
      : JSON.stringify(p.section_hierarchy);
  const textSources = JSON.stringify(p.text_sources ?? []);
  const extraProperties = JSON.stringify(p.extra_properties ?? []);
  const existing = ndb.prepare('SELECT id FROM publications_v WHERE id = ? LIMIT 1').get(p.id);
  if (existing !== undefined) {
    materializeShadow(ndb, 'publications', p.id);
    ndb
      .prepare(
        `UPDATE publications SET
           title = ?, subtitle = ?, summary_md = ?, authorship = ?,
           cover_attachment_id = ?, cover_url = ?, assembly_date = ?, title_recipe = ?,
           section_hierarchy = ?, text_sources = ?, extra_properties = ?,
           numbering_from = ?, numbering_to = ?,
           active = ?, marked_for_deletion = ?, marked_for_deletion_at = ?,
           marked_for_deletion_by = ?, version = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        p.title,
        p.subtitle,
        p.summary_md,
        p.authorship,
        p.cover_attachment_id,
        p.cover_url,
        p.assembly_date,
        titleRecipe,
        sectionHierarchy,
        textSources,
        extraProperties,
        p.numbering_from,
        p.numbering_to,
        p.active ? 1 : 0,
        p.marked_for_deletion ? 1 : 0,
        p.marked_for_deletion_at,
        p.marked_for_deletion_by,
        p.version,
        p.updated_at,
        // Авторство — актор импорта (f6210ab6, требование 55010a4c).
        actorUserId,
        p.id,
        ndb.layerId,
      );
    return 'updated';
  }
  // Надгробие собственной строки слоя — оживает данными архива (version + 1,
  // updated_at — момент импорта; created_at не меняется).
  const own = ndb
    .prepare(
      `SELECT id FROM publications -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(p.id, ndb.layerId);
  if (own !== undefined) {
    ndb
      .prepare(
        `UPDATE publications SET deleted = 0,
           title = ?, subtitle = ?, summary_md = ?, authorship = ?,
           cover_attachment_id = ?, cover_url = ?, assembly_date = ?, title_recipe = ?,
           section_hierarchy = ?, text_sources = ?, extra_properties = ?,
           numbering_from = ?, numbering_to = ?,
           active = ?, marked_for_deletion = ?, marked_for_deletion_at = ?,
           marked_for_deletion_by = ?, version = version + 1, updated_at = ?, updated_by = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        p.title,
        p.subtitle,
        p.summary_md,
        p.authorship,
        p.cover_attachment_id,
        p.cover_url,
        p.assembly_date,
        titleRecipe,
        sectionHierarchy,
        textSources,
        extraProperties,
        p.numbering_from,
        p.numbering_to,
        p.active ? 1 : 0,
        p.marked_for_deletion ? 1 : 0,
        p.marked_for_deletion_at,
        p.marked_for_deletion_by,
        now,
        actorUserId,
        p.id,
        ndb.layerId,
      );
    return 'updated';
  }
  try {
    ndb
      .prepare(
        `INSERT INTO publications (
           id, layer_id, deleted, base_version,
           title, subtitle, summary_md, authorship, cover_attachment_id, cover_url,
           assembly_date, title_recipe, section_hierarchy, text_sources, extra_properties,
           numbering_from, numbering_to, active, marked_for_deletion,
           marked_for_deletion_at, marked_for_deletion_by, version,
           created_at, created_by, updated_at, updated_by
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.id,
        ndb.layerId,
        p.title,
        p.subtitle,
        p.summary_md,
        p.authorship,
        p.cover_attachment_id,
        p.cover_url,
        p.assembly_date,
        titleRecipe,
        sectionHierarchy,
        textSources,
        extraProperties,
        p.numbering_from,
        p.numbering_to,
        p.active ? 1 : 0,
        p.marked_for_deletion ? 1 : 0,
        p.marked_for_deletion_at,
        p.marked_for_deletion_by,
        p.version,
        p.created_at,
        // Авторство — актор импорта (f6210ab6, требование 55010a4c).
        actorUserId,
        p.updated_at,
        actorUserId,
      );
    return 'created';
  } catch (err) {
    rethrowImportConflict(
      err,
      'publication',
      p.id,
      `The import conflicts with an existing publication (${p.id}).`,
    );
  }
}

/**
 * Идемпотентный upsert поузлового порядка: `id` детерминирован от
 * `(publication_id, node_key)` (db/publication-id.ts) — надгробие той же
 * поузловой строки оживляется (`deleted = 0`), как в домене.
 */
function upsertPublicationOrder(
  ndb: NetworkDb,
  row: EtnxPublicationOrder,
  actorUserId: string,
  now: string,
): void {
  const id = publicationOrderId(row.publication_id, row.node_key);
  const visible = ndb
    .prepare('SELECT id FROM publication_order_v WHERE id = ? LIMIT 1')
    .get(id) as { id: string } | undefined;
  if (visible !== undefined) {
    materializeShadow(ndb, 'publication_order', visible.id);
    ndb
      .prepare(
        `UPDATE publication_order SET deleted = 0, position = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(row.position, now, actorUserId, visible.id, ndb.layerId);
    return;
  }
  try {
    ndb
      .prepare(
        `INSERT INTO publication_order (
           id, layer_id, deleted, base_version, publication_id, node_key, position, updated_at, updated_by
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?)
         ON CONFLICT(id, layer_id) DO UPDATE SET
           deleted = 0, publication_id = excluded.publication_id, node_key = excluded.node_key,
           position = excluded.position, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .run(id, ndb.layerId, row.publication_id, row.node_key, row.position, now, actorUserId);
  } catch (err) {
    rethrowImportConflict(
      err,
      'publication_order',
      id,
      `The import conflicts with an existing publication order row (${id}).`,
    );
  }
}

/** Идемпотентный upsert исключения мысли из публикации (детерминированный id). */
function upsertPublicationExclusion(
  ndb: NetworkDb,
  row: EtnxPublicationExclusion,
  thoughtId: string,
  actorUserId: string,
): void {
  const id = publicationExclusionId(row.publication_id, thoughtId);
  const visible = ndb
    .prepare('SELECT id FROM publication_exclusions_v WHERE id = ? LIMIT 1')
    .get(id) as { id: string } | undefined;
  if (visible !== undefined) {
    materializeShadow(ndb, 'publication_exclusions', visible.id);
    ndb
      .prepare(
        'UPDATE publication_exclusions SET deleted = 0 WHERE id = ? AND layer_id = ?',
      )
      .run(visible.id, ndb.layerId);
    return;
  }
  try {
    ndb
      .prepare(
        `INSERT INTO publication_exclusions (
           id, layer_id, deleted, base_version, publication_id, thought_id, created_at, created_by
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?)
         ON CONFLICT(id, layer_id) DO UPDATE SET deleted = 0`,
      )
      .run(id, ndb.layerId, row.publication_id, thoughtId, row.created_at, actorUserId);
  } catch (err) {
    rethrowImportConflict(
      err,
      'publication_exclusion',
      id,
      `The import conflicts with an existing publication exclusion (${id}).`,
    );
  }
}

/**
 * Идемпотентный upsert полки по `id`. Время и `version` — из манифеста
 * (тождественность повторного экспорта/импорта, как у публикаций);
 * авторство — актор импорта (f6210ab6, требование 55010a4c). Пометка
 * корзины (`marked_for_deletion`/`_at`/`_by`) переносится, если манифест её
 * несёт (0.11.1, c59ce742); отсутствие трактуется как «не помечена».
 */
function upsertShelf(
  ndb: NetworkDb,
  row: EtnxShelf,
  actorUserId: string,
  now: string,
): 'created' | 'updated' {
  const marked = row.marked_for_deletion === true ? 1 : 0;
  const markedAt = row.marked_for_deletion_at ?? null;
  const markedBy = row.marked_for_deletion_by ?? null;
  const conflictMessage = 'a shelf with this name already exists';
  const existing = ndb
    .prepare('SELECT id FROM shelves_v WHERE id = ? LIMIT 1')
    .get(row.id);
  if (existing !== undefined) {
    materializeShadow(ndb, 'shelves', row.id);
    try {
      ndb
        .prepare(
          `UPDATE shelves SET title = ?, title_key = ?, position = ?, version = ?,
             marked_for_deletion = ?, marked_for_deletion_at = ?, marked_for_deletion_by = ?,
             updated_at = ?, updated_by = ? WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.title,
          normalizeTitle(row.title),
          row.position,
          row.version,
          marked,
          markedAt,
          markedBy,
          row.updated_at,
          actorUserId,
          row.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(err, 'shelf', row.id, conflictMessage, {
        field: 'title',
        code: 'shelf_title_taken',
      });
    }
    return 'updated';
  }
  const own = ndb
    .prepare(
      `SELECT id FROM shelves -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(row.id, ndb.layerId);
  if (own !== undefined) {
    try {
      ndb
        .prepare(
          `UPDATE shelves SET deleted = 0, title = ?, title_key = ?, position = ?,
             version = version + 1, marked_for_deletion = ?, marked_for_deletion_at = ?,
             marked_for_deletion_by = ?, updated_at = ?, updated_by = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.title,
          normalizeTitle(row.title),
          row.position,
          marked,
          markedAt,
          markedBy,
          now,
          actorUserId,
          row.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(err, 'shelf', row.id, conflictMessage, {
        field: 'title',
        code: 'shelf_title_taken',
      });
    }
    return 'updated';
  }
  try {
    ndb
      .prepare(
        `INSERT INTO shelves (
           id, layer_id, deleted, base_version, title, title_key, position, version,
           marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
           created_at, created_by, updated_at, updated_by
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        ndb.layerId,
        row.title,
        normalizeTitle(row.title),
        row.position,
        row.version,
        marked,
        markedAt,
        markedBy,
        row.created_at,
        actorUserId,
        row.updated_at,
        actorUserId,
      );
  } catch (err) {
    rethrowImportConflict(err, 'shelf', row.id, conflictMessage, {
      field: 'title',
      code: 'shelf_title_taken',
    });
  }
  return 'created';
}

/** Идемпотентный upsert элемента состава полки (детерминированный id). */
function upsertShelfItem(ndb: NetworkDb, row: EtnxShelfItem): void {
  const id = shelfItemId(row.shelf_id, row.publication_id);
  const visible = ndb
    .prepare('SELECT id FROM shelf_items_v WHERE id = ? LIMIT 1')
    .get(id) as { id: string } | undefined;
  if (visible !== undefined) {
    materializeShadow(ndb, 'shelf_items', visible.id);
    ndb
      .prepare(
        'UPDATE shelf_items SET deleted = 0, position = ? WHERE id = ? AND layer_id = ?',
      )
      .run(row.position, visible.id, ndb.layerId);
    return;
  }
  try {
    ndb
      .prepare(
        `INSERT INTO shelf_items (id, layer_id, deleted, base_version, shelf_id, publication_id, position)
         VALUES (?, ?, 0, 0, ?, ?, ?)
         ON CONFLICT(id, layer_id) DO UPDATE SET position = excluded.position, deleted = 0`,
      )
      .run(id, ndb.layerId, row.shelf_id, row.publication_id, row.position);
  } catch (err) {
    rethrowImportConflict(
      err,
      'shelf_item',
      id,
      `The import conflicts with an existing shelf item (${id}).`,
    );
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Временная мера до техпроекта `6d4161de-1751-4a9a-992d-4042c55c07e1`
 * (задача 8d7ba446): импорт `.etnx` в сессии небазового слоя отклоняется
 * доменной ошибкой ДО записи.
 *
 * Писатели `applyManifest` кладут строки в физические таблицы основы, не
 * глядя на слой соединения (ошибка 49450704): в сессии слоя это меняло бы
 * основу, а на надгробиях слоя дало бы дубль мысли, молчаливый пропуск
 * комментария или сырую `SQLITE_CONSTRAINT_UNIQUE`. Пока архитектурной
 * правки нет, весь класс закрыт отказом на входе: REST `preview`/`commit` и
 * MCP-импорт (`dry_run`, `subgraph`) зовут эти же доменные функции.
 *
 * Признак слоя — слой соединения (`ndb.layerId`), а не параметр запроса.
 * Сообщение английское (ADR daab6ac4), но адресовано пользователю: называет
 * текущий слой и подсказывает переключиться на основу; машинные поля —
 * `details.code`/`layer_id`/`layer_title`. Мера снимается вместе с
 * техпроектом.
 */
export function assertEtnxImportInBaseLayer(ndb: NetworkDb): void {
  if (isBaseContext(ndb)) return;
  const layer = ndb
    .prepare('SELECT title FROM layers WHERE id = ? LIMIT 1')
    .get(ndb.layerId) as { title: string } | undefined;
  const layerTitle = layer?.title ?? ndb.layerId;
  throw new EtnError(
    'VALIDATION_ERROR',
    `Importing into the layer "${layerTitle}" is not supported yet. ` +
      'Switch to the base layer and try again.',
    {
      code: 'import_layer_unsupported',
      layer_id: ndb.layerId,
      layer_title: layer?.title ?? null,
    },
  );
}

/**
 * Apply a `.etnx` archive to the target network in one transaction.
 */
export async function importFromEtnx(
  ndb: NetworkDb,
  zipBuffer: Buffer,
  opts: ImportOptions,
  logger: Logger,
): Promise<ImportResult> {
  assertEtnxImportInBaseLayer(ndb);
  try {
    const { manifest, attachments } = await readArchive(zipBuffer, logger);
    return applyManifest(ndb, manifest, attachments, opts, logger);
  } catch (err) {
    // Любой сбой импорта (битый zip, несовпадение схемы, отказ политики)
    // предъявляем агенту как ETN-ошибку с кодом, а не сырым «Unexpected
    // error» (ошибка af6ebdea). EtnError (в т.ч. VALIDATION_ERROR политики
    // `fail`) пробрасываем без изменений.
    if (err instanceof EtnError) throw err;
    logger.error({ err }, 'import: unexpected failure');
    // Внутренний текст остаётся в журнале: на проводе — код и общий текст,
    // без `details.cause` (ошибка 64f01b78; элемент спеки «Конверт ответа
    // REST API» — `details` не свободный текст внутренней ошибки).
    throw new EtnError('INTERNAL', "Failed to apply the .etnx archive.");
  }
}

/** Прочитать манифест из .etnx-буфера, не применяя его (для `dry_run`). */
export async function readManifestFromBuffer(
  zipBuffer: Buffer,
  logger: Logger,
): Promise<EtnxManifest> {
  const { manifest } = await readArchive(zipBuffer, logger);
  return manifest;
}

/** План импорта мыслей с учётом `collision_policy` — для превью `dry_run`. */
export interface ImportThoughtPlan {
  thoughts_to_create: number;
  thoughts_to_reuse: number;
  thoughts_to_skip: number;
  /**
   * `true`, когда политика `fail` и есть конфликты: импорт будет ОТВЕРГНУТ
   * целиком (ничего не создастся, не переиспользуется и не пропустится).
   * Отличает отказ `fail` от реального пропуска `skip` (мелкий дефект
   * превью, 0.8.3).
   */
  rejected: boolean;
  conflicts: ImportConflict[];
}

/**
 * Отражают ли план `overwrite`/`fail`-без-конфликтов обновление существующей
 * мысли, `fail`-с-конфликтами — полный отказ (`rejected: true`, счётчики
 * нулевые), `skip` — пропуск, `rename` — создание новой. Используется
 * `etn.import.dry_run`, чтобы превью совпадало с фактическим поведением
 * `importFromEtnx` (ошибки ebe93450, 0.8.3).
 */
export function planImportThoughts(
  ndb: NetworkDb,
  manifest: EtnxManifest,
  policy: ImportCollisionPolicy,
): ImportThoughtPlan {
  const conflicts = findImportConflicts(ndb, manifest);
  const total = manifest.thoughts.length;
  if (policy === 'fail' && conflicts.length > 0) {
    // `fail` отвергает весь импорт — превью не должно показывать это как
    // «пропуск» (`skip`): счётчики нулевые, отказ — в `rejected` + `conflicts`.
    return {
      thoughts_to_create: 0,
      thoughts_to_reuse: 0,
      thoughts_to_skip: 0,
      rejected: true,
      conflicts,
    };
  }
  if (policy === 'skip') {
    const skipped = computeSkippedThoughtIds(ndb, manifest);
    return {
      thoughts_to_create: total - skipped.size,
      thoughts_to_reuse: 0,
      thoughts_to_skip: skipped.size,
      rejected: false,
      conflicts,
    };
  }
  if (policy === 'rename') {
    return {
      thoughts_to_create: total,
      thoughts_to_reuse: 0,
      thoughts_to_skip: 0,
      rejected: false,
      conflicts,
    };
  }
  // `overwrite` (по умолчанию) и `fail` без конфликтов: существующая мысль
  // обновляется/переиспользуется, новые создаются.
  return {
    thoughts_to_create: total - conflicts.length,
    thoughts_to_reuse: conflicts.length,
    thoughts_to_skip: 0,
    rejected: false,
    conflicts,
  };
}

/**
 * Apply a pre-parsed manifest (no zip reading). Public for tests and for the
 * preview route when it already has the manifest in hand.
 */
export function applyManifest(
  ndb: NetworkDb,
  manifest: EtnxManifest,
  attachments: Map<string, Buffer>,
  opts: ImportOptions,
  logger: Logger,
): ImportResult {
  const now = new Date().toISOString();
  const includeTypes = opts.slices?.include_types ?? true;
  const includeAttachments = opts.slices?.include_attachments ?? true;
  const includeChronology = opts.slices?.include_chronology ?? true;
  /**
   * Пути файлов вложений, записанных ЭТОЙ попыткой импорта (блок 9): откат
   * SQLite файловые эффекты не видит, а `registerWriteRollback` здесь пуст —
   * импорт не идёт через `runWriteCore`, и стек откатов попытки на этом
   * соединении не создан (ошибка 2371b07d). Поэтому список собирается
   * локально и убирается в `catch`.
   */
  const writtenAttachmentFiles: string[] = [];
  const applyInsideTransaction = (): ImportResult => {
    const summary: ImportSummary = {
      thought_types_created: 0,
      thought_types_reused: 0,
      link_types_created: 0,
      link_types_reused: 0,
      properties_created: 0,
      property_definitions_created: 0,
      thoughts_created: 0,
      thoughts_updated: 0,
      thoughts_reused: 0,
      thoughts_skipped: 0,
      links_created: 0,
      link_collisions: 0,
      link_duplicates: 0,
      link_tombstones: 0,
      permanent_comments_updated: 0,
      chronological_comments_added: 0,
      chronological_comments_skipped: 0,
      chronological_link_targets_skipped: 0,
      property_values_set: 0,
      attachments_imported: 0,
      attachments_skipped: 0,
      publications_created: 0,
      publications_updated: 0,
      publication_order_skipped: 0,
      shelves_created: 0,
      shelves_updated: 0,
      warnings: [],
      manifest_version: manifest.version,
    };
    const thoughtIdRemap = new Map<string, string>();
    const typeIdRemap = new Map<string, string>();
    const linkTypeIdRemap = new Map<string, string>();
    const propertyIdRemap = new Map<string, string>();
    /** Manifest property ids, конвертированные из легаси `thought_ref` (0.8.1):
     *  их значения материализуются рёбрами, а не строками property_values. */
    const legacyRefProps = new Set<string>();
    const createdThoughtIds: string[] = [];
    const createdLinkIds: string[] = [];
    const updatedThoughtIds: string[] = [];
    const updatedCommentIds: string[] = [];
    const markThoughtUpdated = (id: string): void => {
      if (!updatedThoughtIds.includes(id)) updatedThoughtIds.push(id);
    };

    // 1. Thought types ------------------------------------------------------
    if (includeTypes) {
      // Проход 1: вставка типов и построение remap (id манифеста → выживший
      // id целевой сети). Счётчики — по фактической вставке (`changes`),
      // иначе отчёт врёт (ошибка e7d1b27a). Тип, слитый по имени, попадает в
      // remap под чужим id — мысли и привязки резолвятся через него.
      const placedThoughtTypeIds = new Set<string>();
      for (const t of manifest.thought_types) {
        const outcome = insertThoughtType(ndb, t, opts.actorUserId, now);
        typeIdRemap.set(t.id, outcome.id);
        if (outcome.created) {
          summary.thought_types_created += 1;
        } else {
          summary.thought_types_reused += 1;
        }
        if (outcome.created || outcome.restored) placedThoughtTypeIds.add(t.id);
      }
      // Проход 2: иерархия созданных/восстановленных типов — родитель
      // резолвится через remap (родитель может быть слит по имени) с фолбэком
      // на корень целевой сети, если родителя нет ни в манифесте, ни в цели.
      for (const t of manifest.thought_types) {
        if (!placedThoughtTypeIds.has(t.id)) continue;
        const survivingId = typeIdRemap.get(t.id) ?? t.id;
        const parentId =
          t.parent_id === null ? null : typeIdRemap.get(t.parent_id) ?? t.parent_id;
        setThoughtTypeParent(ndb, survivingId, parentId);
      }

      // 2. Link types ---------------------------------------------------------
      const placedLinkTypeIds = new Set<string>();
      for (const t of manifest.link_types) {
        const outcome = insertLinkType(ndb, t, opts.actorUserId, now);
        linkTypeIdRemap.set(t.id, outcome.id);
        if (outcome.created) {
          summary.link_types_created += 1;
        } else {
          summary.link_types_reused += 1;
        }
        if (outcome.created || outcome.restored) placedLinkTypeIds.add(t.id);
      }
      for (const t of manifest.link_types) {
        if (!placedLinkTypeIds.has(t.id)) continue;
        const survivingId = linkTypeIdRemap.get(t.id) ?? t.id;
        const parentId =
          t.parent_id === null ? null : linkTypeIdRemap.get(t.parent_id) ?? t.parent_id;
        setLinkTypeParent(ndb, survivingId, parentId);
      }

      // 3. Property registry (0.6.5) ----------------------------------------
      // Insert every registry property by NAME first so subsequent bindings
      // and values resolve through `propertyIdRemap`. Manifest ids are not
      // authoritative — a same-named row already in the target wins, and the
      // remap carries the surviving id. Легаси `thought_ref`-свойства (архивы
      // до 0.8.1) конвертируются в свойства-связи, их значения фазой 8
      // материализуются рёбрами.
      for (const prop of manifest.properties) {
        const { created } = insertProperty(
          ndb,
          prop,
          propertyIdRemap,
          legacyRefProps,
          opts.actorUserId,
          now,
        );
        if (created) summary.properties_created += 1;
      }

      // 3a. Парное свойство-связь каждому типу без свойства (ошибка 117a999a).
      // Архив мог быть снят до исправления, когда MCP создавал «голый» тип.
      // Идемпотентно: тип, у которого пара есть (в том числе пришедшая из
      // манифеста), пропускается. Импорт не имеет права падать на конфликте
      // имени — суффиксная политика, как у миграции 053.
      const rootLinkTypeId = rootTypeId(ndb, 'link_types_v');
      for (const t of manifest.link_types) {
        const survivingId = linkTypeIdRemap.get(t.id) ?? t.id;
        if (survivingId === rootLinkTypeId) continue;
        ensureLinkPropertyForLinkType(ndb, survivingId, opts.actorUserId, {
          on_name_conflict: 'suffix',
        });
      }

      // 4. Property bindings (type_properties) -------------------------------
      for (const p of manifest.type_properties) {
        const resolvedOwnerId =
          p.owner_type === 'thought_type'
            ? typeIdRemap.get(p.owner_id) ?? null
            : p.owner_type === 'link_type'
              ? linkTypeIdRemap.get(p.owner_id) ?? null
              : null;
        if (resolvedOwnerId === null) {
          logger.warn(
            { propertyId: p.id, ownerType: p.owner_type, ownerId: p.owner_id },
            'property definition without resolvable owner — skipping',
          );
          continue;
        }
        // Resolve the binding's property_id through the registry remap (the
        // manifest's `p.property_id` may not exist in the target network).
        const resolvedPropertyId = propertyIdRemap.get(p.property_id);
        if (resolvedPropertyId === undefined) {
          logger.warn(
            { bindingId: p.id, propertyId: p.property_id, ownerType: p.owner_type, ownerId: p.owner_id },
            'property binding references unknown property — skipping',
          );
          continue;
        }
        const rewritten: PropertyDefinition = {
          ...p,
          owner_id: resolvedOwnerId,
          property_id: resolvedPropertyId,
        };
        const { created } = insertPropertyDefinition(ndb, rewritten, resolvedPropertyId);
        if (created) summary.property_definitions_created += 1;
      }
    } else {
      // Skip types/properties entirely; imported thoughts will get null type_id
      // and property_value rows that reference unknown property_ids will be
      // skipped in step 8 (resolvedPropertyId is undefined → continue).
      logger.info(
        { thoughtTypes: manifest.thought_types.length, linkTypes: manifest.link_types.length },
        'import: skipping types/properties slice (user opted out)',
      );
    }

    // 4. Thoughts (with id/title dedup) -----------------------------------
    const policy: ImportCollisionPolicy = opts.collisionPolicy ?? 'overwrite';
    const incomingIds = manifest.thoughts.map((t) => t.id);
    const existingById = readExistingThoughtIds(ndb, incomingIds);
    const titleNorms = Array.from(new Set(manifest.thoughts.map((t) => normalizeTitle(t.title))));
    const existingByTitle = readExistingThoughtsByTitle(ndb, titleNorms);

    // `fail` — любая коллизия отвергает импорт целиком; проверяем до записей
    // (транзакция откатит уже вставленные типы/свойства).
    if (policy === 'fail') {
      const conflicts = findImportConflicts(ndb, manifest);
      if (conflicts.length > 0) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `The import conflicts with existing thoughts of the target network (${conflicts.length}).`,
          { conflicts },
        );
      }
    }

    // `skip` — конфликтующая мысль и весь её подграф не импортируются
    // (id не попадает в remap, потомки по рёбрам манифеста — тоже).
    const skippedIds =
      policy === 'skip' ? computeSkippedThoughtIds(ndb, manifest) : new Set<string>();

    const titleMatchIds = new Set<string>();
    for (const t of manifest.thoughts) {
      const resolvedTypeId =
        t.type_id === null ? null : typeIdRemap.get(t.type_id) ?? t.type_id;
      const normTitle = normalizeTitle(t.title);
      const idConflict = existingById.has(t.id);
      const titleConflict =
        !idConflict && existingByTitle.has(normTitle) && !titleMatchIds.has(normTitle);

      // `skip` — конфликтующая мысль и её подграф не импортируются.
      if (policy === 'skip' && skippedIds.has(t.id)) {
        summary.thoughts_skipped = (summary.thoughts_skipped ?? 0) + 1;
        continue;
      }
      // `rename` — создаём новую мысль с уникальным title, существующую не трогаем.
      if (policy === 'rename' && (idConflict || titleConflict)) {
        const renamed = uniqueImportedTitle(ndb, t.title);
        const r = createThoughtForTitleMatch(
          ndb,
          { ...t, title: renamed },
          resolvedTypeId,
          opts.actorUserId,
          now,
        );
        thoughtIdRemap.set(t.id, r.id);
        createdThoughtIds.push(r.id);
        summary.thoughts_created += 1;
        continue;
      }

      if (idConflict) {
        const r = insertOrUpdateThought(ndb, t, resolvedTypeId, opts.actorUserId, now);
        thoughtIdRemap.set(t.id, r.id);
        if (r.action === 'updated') {
          summary.thoughts_updated += 1;
          markThoughtUpdated(r.id);
        } else {
          summary.thoughts_reused += 1;
        }
        continue;
      }
      // Надгробие СОБСТВЕННОЙ строки слоя при совпадении id (задача d9db372a):
      // `thoughts_v` её не показывает, поэтому без этой ветки импорт создал бы
      // дубль мысли с новым id. Восстанавливаем строку слоя данными архива и
      // считаем обновлением (сущность не создаётся заново).
      if (restoreOwnThoughtTombstone(ndb, t, resolvedTypeId, opts.actorUserId, now)) {
        thoughtIdRemap.set(t.id, t.id);
        summary.thoughts_updated += 1;
        markThoughtUpdated(t.id);
        continue;
      }
      // (Title-match path below creates new thoughts too — both go into createdThoughtIds)
      if (existingByTitle.has(normTitle) && !titleMatchIds.has(normTitle)) {
        const existingId = existingByTitle.get(normTitle);
        if (existingId !== undefined) {
          thoughtIdRemap.set(t.id, existingId);
          titleMatchIds.add(normTitle);
          const marked = markedColumns(t);
          // S4 (13-layers.md §5.1): в рабочем слое первая правка материализует
          // тень, а UPDATE адресует строку только текущего слоя — основа и
          // соседние слои не меняются (d9db372a).
          materializeShadow(ndb, 'thoughts', existingId);
          ndb
            .prepare(
              `UPDATE thoughts SET
                 active = ?, icon = ?, icon_kind = ?, icon_color = ?, icon_attachment_id = ?, fg_color = ?, bg_color = ?,
                 font_bold = ?, font_italic = ?, font_underline = ?, font_strike = ?,
                 font_manual = ?, marked_for_deletion = ?, marked_for_deletion_at = ?,
                 marked_for_deletion_by = ?, version = version + 1, updated_at = ?, updated_by = ?,
                 updated_at_ms = ?
               WHERE id = ? AND layer_id = ?`,
            )
            .run(
              t.active ? 1 : 0,
              t.icon,
              t.icon_kind,
              t.icon_color,
              t.icon_attachment_id,
              t.fg_color,
              t.bg_color,
              t.font_bold ? 1 : 0,
              t.font_italic ? 1 : 0,
              t.font_underline ? 1 : 0,
              t.font_strike ? 1 : 0,
              fontManualBits(t), // явные значения манифеста; null — наследование
              marked.flag,
              marked.at,
              marked.by,
              now,
              opts.actorUserId,
              Date.parse(now),
              existingId,
              ndb.layerId,
            );
          summary.thoughts_updated += 1;
          markThoughtUpdated(existingId);
          continue;
        }
      }
      const r = createThoughtForTitleMatch(ndb, t, resolvedTypeId, opts.actorUserId, now);
      thoughtIdRemap.set(t.id, r.id);
      createdThoughtIds.push(r.id);
      summary.thoughts_created += 1;
    }

    // 4a. HOME сети (задача 1013b281, требование 7de2f3e0) ------------------
    // Единственный источник признаков `is_root`/`is_protected` — поле
    // манифеста `home_thought_id`: строки `thoughts[]` их не несут. HOME
    // переносится только когда мысль вошла в применённый набор (политика
    // `skip` могла её пропустить); архив без поля (до 0.17.2) HOME целевой
    // сети не трогает — обратная совместимость.
    const manifestHomeId = manifest.home_thought_id ?? null;
    if (manifestHomeId !== null) {
      if (!isBaseContext(ndb)) {
        // Инвариант слоя (техпроект 6d4161de, ошибка 7dcc1396): в сеансе слоя
        // признаки HOME не применяются — `restoreHomeThought` пишет их
        // физически во все слои (включая основу), а основа в слое не меняется.
        // Временная мера до ответа заказчика на Q1: вариант (а) — пропуск с
        // предупреждением; вариант (б) «применять в слое» потребует отдельной
        // слой-осознанной реализации признаков HOME.
        summary.warnings.push({
          code: 'home_thought_skipped',
          entity_type: 'thought',
          entity_id: manifestHomeId,
        });
        logger.warn(
          { home: manifestHomeId, layer: ndb.layerId },
          'import: HOME thought skipped in layer session — HOME flags left as is',
        );
      } else {
        const resolvedHomeId = thoughtIdRemap.get(manifestHomeId);
        if (resolvedHomeId === undefined) {
          logger.warn(
            { home: manifestHomeId },
            'import: HOME thought is not in the applied set — HOME flags left as is',
          );
        } else if (!restoreHomeThought(ndb, resolvedHomeId)) {
          logger.warn(
            { home: manifestHomeId, resolved: resolvedHomeId },
            'import: HOME thought row is missing — HOME flags left as is',
          );
        }
      }
    }

    // 5. Synonyms -----------------------------------------------------------
    for (const s of manifest.thought_synonyms) {
      const resolvedId = thoughtIdRemap.get(s.thought_id);
      if (resolvedId === undefined) continue;
      insertSynonym(ndb, {
        thought_id: resolvedId,
        synonym: s.synonym,
        synonym_norm: s.synonym_norm,
      });
    }

    // 6. Links --------------------------------------------------------------
    /** Манифестный id ребра → живое ребро приёмника, совпавшее по ключу. */
    const linkIdRemap = new Map<string, string>();
    /** Манифестные id рёбер: отличают адрес ребра от прочих адресов
     *  (публикации, узлы вне среза) при проверке owner-полей (9be614c4). */
    const manifestLinkIds = new Set<string>(manifest.links.map((l) => l.id));
    /** Коллизии id ребра: чужие живые рёбра с тем же id (ошибка 9be614c4). */
    const linkConflicts: Array<{
      id: string;
      expected: { source_id: string; target_id: string; type_id: string | null };
      actual: { source_id: string; target_id: string; type_id: string | null };
    }> = [];
    /** id манифестных рёбер, занятые надгробием (`deleted = 1`, доработка 12в). */
    const linkTombstones: string[] = [];
    for (const l of manifest.links) {
      const sourceId = thoughtIdRemap.get(l.source_id);
      const targetId = thoughtIdRemap.get(l.target_id);
      const typeId =
        l.type_id === null ? null : linkTypeIdRemap.get(l.type_id) ?? l.type_id;
      if (sourceId === undefined || targetId === undefined) continue;
      const expected = { source_id: sourceId, target_id: targetId, type_id: typeId };
      const outcome = insertLink(ndb, { ...l, ...expected }, opts.actorUserId, now);
      if (outcome.kind === 'created') {
        linkIdRemap.set(l.id, outcome.id);
        createdLinkIds.push(outcome.id);
        summary.links_created += 1;
        continue;
      }
      if (outcome.kind === 'existing') {
        linkIdRemap.set(l.id, outcome.id);
        continue;
      }
      if (outcome.kind === 'restored') {
        // Надгробие собственной строки слоя ожило данными архива; владельцу
        // (комментарии, значения, вложения) адресуем восстановленное ребро.
        linkIdRemap.set(l.id, outcome.id);
        continue;
      }
      if (outcome.kind === 'tombstone') {
        // Сессия основы: прежняя политика — ребро из надгробия не
        // восстанавливается, пропуск считаем и логируем (доработка 12в).
        linkTombstones.push(l.id);
        logger.warn(
          { link: l.id },
          'import: link id occupied by a tombstone — link-owned data skipped',
        );
        continue;
      }
      if (outcome.kind === 'duplicate') {
        // Живая связь с той же тройкой `(source, target, type)` уже есть под
        // другим id (UNIQUE тройки): данные владельца-связи к чужому ребру не
        // привязываем, но потеря не тихая (ошибка 9be614c4).
        summary.link_duplicates = (summary.link_duplicates ?? 0) + 1;
        logger.warn(
          {
            link: l.id,
            source: expected.source_id,
            target: expected.target_id,
            type: expected.type_id,
            existing_link: outcome.existingId,
          },
          'import: link duplicate — link-owned data skipped',
        );
        continue;
      }
      linkConflicts.push({ id: l.id, expected, actual: outcome.actual });
      logger.warn(
        { link: l.id, expected, actual: outcome.actual },
        'import: link id collision — link-owned data skipped',
      );
    }
    if (linkConflicts.length > 0) {
      if (opts.collisionPolicy === 'fail') {
        throw new EtnError(
          'VALIDATION_ERROR',
          `The import conflicts with existing links of the target network (${linkConflicts.length}).`,
          { link_conflicts: linkConflicts },
        );
      }
      summary.link_collisions = linkConflicts.length;
    }
    if (linkTombstones.length > 0) {
      if (opts.collisionPolicy === 'fail') {
        throw new EtnError(
          'VALIDATION_ERROR',
          `The import cannot recreate links of the target network: ids are occupied by tombstones (${linkTombstones.length}).`,
          { link_tombstones: linkTombstones },
        );
      }
      summary.link_tombstones = linkTombstones.length;
    }

    // 7. Comments -----------------------------------------------------------
    // Запись манифеста переносится ОДИН раз со всеми привязками (ошибка
    // 07f44e0b): старый экспорт дублировал её по разу на владельца, новый —
    // один раз; Set защищает оба случая. Новых строк хронологии с
    // владельцем-связью импорт не создаёт (спецификация f009d46e: «Хроника
    // остаётся у мыслей»): первичной становится первая резолвнувшаяся
    // цель-мысль, а если мыслей среди целей нет — запись не переносится,
    // с предупреждением и счётчиком `chronological_comments_skipped`
    // (норма 07f44e0b, доработка 12г). Смешанная запись (мысль + связь)
    // переносится чистой частью: цели-мысли пишутся в comment_targets,
    // цели-связи отбрасываются со счётчиком `chronological_link_targets_skipped`
    // (ошибка 80cb9639: хроника у связей запрещена и при импорте).
    // Лимит целей хроно-записи (ошибка 44d9a5c5, спека 80acb4cf): запись с
    // числом целей-мыслей больше `COMMENT_TARGETS_MAX` импортируется целиком,
    // без ошибки и усечения; превышение адресуется предупреждением
    // `comment_targets_limit_exceeded` в `warnings` результата.
    let skippedChrono = 0;
    let skippedLinkTargets = 0;
    const skippedLinkPrimaryIds = new Set<string>();
    const skippedNoThoughtIds = new Set<string>();
    const importedCommentIds = new Set<string>();
    for (const c of manifest.comments) {
      if (c.kind === 'chronological' && !includeChronology) {
        skippedChrono += 1;
        continue;
      }
      if (importedCommentIds.has(c.id)) continue;
      // Хронология с первичным владельцем-связью до решения заказчика не
      // переносится (9be614c4): в спецификации хронология связей упразднена,
      // хотя продукт такие записи ещё создаёт. Экспорт их несёт — импорт
      // пропускает с предупреждением и счётчиком.
      if (c.kind === 'chronological' && c.owner_type === 'link') {
        skippedLinkPrimaryIds.add(c.id);
        continue;
      }
      const targets = resolveCommentTargets(c, thoughtIdRemap, linkIdRemap);
      const thoughtTarget = targets.find((t) => t.owner_type === 'thought');
      // Хронология без резолвнувшейся мысли-владельца не переносится: строка
      // с owner_type='link' нарушила бы норму f009d46e. Постояннику связь-
      // владелец допустима (ошибка 9be614c4) — для него fallback сохраняется.
      if (c.kind === 'chronological' && thoughtTarget === undefined) {
        skippedNoThoughtIds.add(c.id);
        continue;
      }
      const primary = thoughtTarget ?? targets[0];
      if (primary === undefined) continue;
      const inserted = insertComment(ndb, c, primary, opts.actorUserId, now);
      if (inserted === null) continue;
      importedCommentIds.add(c.id);
      // Полный набор привязок — в comment_targets, чтобы запись была видна
      // в списке каждого владельца (L20); адрес — фактический id записи.
      // Хронология — только у мыслей (ADR 45f3d9a4): цель-связь смешанной
      // записи в comment_targets не пишется, чистая часть (цели-мысли)
      // переносится как прежде (ошибка 80cb9639).
      const owners =
        c.kind === 'permanent' ? [primary] : targets.filter((t) => t.owner_type === 'thought');
      if (c.kind === 'chronological') {
        skippedLinkTargets += targets.filter((t) => t.owner_type === 'link').length;
      }
      for (const t of owners) {
        if (c.kind === 'permanent') {
          upsertPermanentCommentTarget(ndb, inserted.id, t.owner_type, t.owner_id);
        } else {
          insertCommentTarget(ndb, inserted.id, t.owner_type, t.owner_id);
        }
      }
      // Запись хронологии с целями-мыслями сверх лимита импортирована целиком
      // (решение заказчика 21.12.2026, ошибка 44d9a5c5): предупреждение о факте
      // манифеста, адрес — фактический id записи.
      if (c.kind === 'chronological') {
        const limitWarning = commentTargetsLimitWarning(inserted.id, owners.length);
        if (limitWarning !== null) {
          summary.warnings.push(limitWarning);
          logger.warn(
            { comment: inserted.id, count: owners.length, limit: COMMENT_TARGETS_MAX },
            'import: chronological comment exceeds the target limit — imported all targets',
          );
        }
      }
      if (c.kind === 'permanent') {
        if (inserted.action === 'updated') {
          summary.permanent_comments_updated += 1;
          updatedCommentIds.push(inserted.id);
        }
      } else {
        // Счётчик равен факту (норма 07f44e0b, доработка 12г): на повторном
        // импорте того же архива `INSERT OR IGNORE` строку не вставляет —
        // добавлений ноль, хотя запись обработана и привязки сверены.
        if (inserted.action === 'created') summary.chronological_comments_added += 1;
      }
    }
    if (skippedChrono > 0) {
      logger.info({ skippedChrono }, 'import: skipped chronological comments (user opted out)');
    }
    if (skippedLinkPrimaryIds.size > 0) {
      logger.warn(
        { skipped: skippedLinkPrimaryIds.size },
        'import: skipped chronological comments with link primary owner (link chronology abolished)',
      );
    }
    if (skippedNoThoughtIds.size > 0) {
      logger.warn(
        { skipped: skippedNoThoughtIds.size },
        'import: skipped chronological comments without a thought owner (link chronology abolished)',
      );
    }
    if (skippedLinkTargets > 0) {
      logger.warn(
        { skipped: skippedLinkTargets },
        'import: skipped link targets of chronological comments (link chronology abolished)',
      );
      summary.chronological_link_targets_skipped = skippedLinkTargets;
    }
    const skippedChronoTotal = new Set([...skippedLinkPrimaryIds, ...skippedNoThoughtIds]).size;
    if (skippedChronoTotal > 0) {
      summary.chronological_comments_skipped = skippedChronoTotal;
    }
    if (manifest.comment_targets.length > 0) {
      logger.info(
        { legacyTargets: manifest.comment_targets.length },
        'import: legacy flat comment_targets ignored; owners come from comments[].targets',
      );
    }

    // 8. Property values ----------------------------------------------------
    for (const manifestPv of manifest.property_values) {
      // Архивы прежних версий не несут `value` — значение лежит в физических
      // `value_*` (ошибка 5b0dba7d). Нормализуем до адресации свойства.
      const pv = normaliseStoredPropertyValue(manifestPv);
      const resolvedPropertyId = propertyIdRemap.get(pv.property_id);
      if (resolvedPropertyId === undefined) continue;
      const resolvedOwnerId =
        pv.owner_type === 'thought'
          ? thoughtIdRemap.get(pv.owner_id)
          : linkIdRemap.get(pv.owner_id);
      if (resolvedOwnerId === undefined) continue;
      // Легаси `thought_ref`-значение (архив до 0.8.1): свойство уже
      // сконвертировано в свойство-связь — материализуем ребро (зеркало
      // миграции 040). Нерезолвнутые цели молча пропускаются. Ветка касается
      // только владельца-мысли: `thought_ref` жил на мыслях.
      if (legacyRefProps.has(pv.property_id) && pv.owner_type === 'thought') {
        const linkTypeId = readLinkPropertyTypeId(ndb, resolvedPropertyId);
        if (linkTypeId === null) continue;
        const targets = Array.isArray(pv.value)
          ? pv.value.filter((v): v is string => typeof v === 'string' && v !== '')
          : typeof pv.value === 'string' && pv.value !== ''
            ? [pv.value]
            : [];
        let position = 0;
        for (const targetId of targets) {
          const resolvedTargetId = thoughtIdRemap.get(targetId) ?? targetId;
          // Цель читается в контексте сессии: надгробие слоя скрывает её, и
          // ребро не создаётся (основа при этом не меняется).
          const exists = ndb
            .prepare('SELECT 1 FROM thoughts_v WHERE id = ? LIMIT 1')
            .get(resolvedTargetId);
          if (exists === undefined) continue;
          const result = ndb
            .prepare(
              `INSERT OR IGNORE INTO links (
                 id, layer_id, deleted, base_version,
                 source_id, target_id, type_id, position, active, version,
                 created_at, updated_at, created_by, updated_by,
                 created_at_ms, updated_at_ms
               ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              ndb.layerId,
              resolvedOwnerId,
              resolvedTargetId,
              linkTypeId,
              position,
              now,
              now,
              opts.actorUserId,
              opts.actorUserId,
              Date.parse(now),
              Date.parse(now),
            );
          if (result.changes > 0) {
            summary.links_created += 1;
            position += 1;
          }
        }
        continue;
      }
      insertPropertyValue(
        ndb,
        { ...pv, property_id: resolvedPropertyId },
        resolvedOwnerId,
        opts.actorUserId,
        now,
      );
      summary.property_values_set += 1;
    }

    // 8b. Публикации и полки (0.11.1, задача 950e0a59, требование de697045) --
    // Формат 1.2 добавляет секции publications/publication_order/
    // publication_exclusions/shelves/shelf_items. Манифест 1.1 их не несёт —
    // секции читаются как пустые (обратная совместимость). Публикации и полки
    // импортируются идемпотентным upsert по `id`; строки-детали получают
    // детерминированный id от естественного ключа и оживляют надгробие.
    const importedPublicationIds = new Set<string>();
    for (const p of manifest.publications ?? []) {
      const action = upsertPublication(ndb, p, opts.actorUserId, now);
      importedPublicationIds.add(p.id);
      if (action === 'created') summary.publications_created = (summary.publications_created ?? 0) + 1;
      else summary.publications_updated = (summary.publications_updated ?? 0) + 1;
    }
    /** Элементы порядка, чей узел-ребро не подтверждён картой (9be614c4). */
    const unconfirmedOrder: Array<{
      publication_id: string;
      node_key: string;
      position: number;
    }> = [];
    for (const row of manifest.publication_order ?? []) {
      if (!importedPublicationIds.has(row.publication_id)) continue;
      // `node_key` — либо id ребра вхождения (рёбра сохраняют id), либо id
      // мысли-корня (мысли при импорте получают новый id). Адрес ребра
      // подтверждается только картой подтверждённых рёбер: ребро могло не
      // создаться (коллизия id или дубль тройки) — класть элемент на живое
      // ребро с тем же id нельзя (ошибка 9be614c4). Узел вне среза — прежнее
      // поведение: манифестный id такого ребра в приёмнике не занят.
      const remappedThoughtId = thoughtIdRemap.get(row.node_key);
      let nodeKey: string;
      if (remappedThoughtId !== undefined) {
        nodeKey = remappedThoughtId;
      } else if (manifestLinkIds.has(row.node_key)) {
        const confirmedLinkId = linkIdRemap.get(row.node_key);
        if (confirmedLinkId === undefined) {
          unconfirmedOrder.push({
            publication_id: row.publication_id,
            node_key: row.node_key,
            position: row.position,
          });
          logger.warn(
            {
              publication: row.publication_id,
              node_key: row.node_key,
              position: row.position,
            },
            'import: publication order node — link not confirmed, element skipped',
          );
          continue;
        }
        nodeKey = confirmedLinkId;
      } else {
        nodeKey = row.node_key;
      }
      upsertPublicationOrder(ndb, { ...row, node_key: nodeKey }, opts.actorUserId, now);
    }
    if (unconfirmedOrder.length > 0) {
      if (opts.collisionPolicy === 'fail') {
        throw new EtnError(
          'VALIDATION_ERROR',
          `The import cannot confirm links of the publication order (${unconfirmedOrder.length}).`,
          { publication_order: unconfirmedOrder },
        );
      }
      summary.publication_order_skipped = unconfirmedOrder.length;
    }
    for (const row of manifest.publication_exclusions ?? []) {
      if (!importedPublicationIds.has(row.publication_id)) continue;
      // Исключение следует за мыслью через remap импорта; мысль, отсутствующая
      // в срезе, не теряет строку — исключение остаётся с исходным id.
      const thoughtId = thoughtIdRemap.get(row.thought_id) ?? row.thought_id;
      upsertPublicationExclusion(ndb, row, thoughtId, opts.actorUserId);
    }
    const importedShelfIds = new Set<string>();
    for (const row of manifest.shelves ?? []) {
      const action = upsertShelf(ndb, row, opts.actorUserId, now);
      importedShelfIds.add(row.id);
      if (action === 'created') summary.shelves_created = (summary.shelves_created ?? 0) + 1;
      else summary.shelves_updated = (summary.shelves_updated ?? 0) + 1;
    }
    for (const row of manifest.shelf_items ?? []) {
      // Состав полки имеет смысл, только когда есть и полка, и публикация.
      if (!importedShelfIds.has(row.shelf_id) || !importedPublicationIds.has(row.publication_id)) {
        continue;
      }
      upsertShelfItem(ndb, row);
    }

    // 9. Attachments --------------------------------------------------------
    // Файлы вложений — нетранзакционный эффект импорта: откат SQLite их не
    // видит. Путь попадает в `writtenAttachmentFiles` ДО `writeFileSync`
    // (поэтому убирается и частично записанный файл), а `applyManifest`
    // удаляет эти пути, если транзакция не состоялась (ошибка 2371b07d).
    // Успешный импорт список не трогает; повторный импорт того же архива
    // файл не распаковывает вовсе (дедупликация по id строки), поэтому
    // прежние и чужие файлы уборке недоступны.
    const attachDir = path.join(path.dirname(ndb.dbPath), 'attachments');
    if (!includeAttachments) {
      logger.info(
        { attachments: manifest.attachments.length },
        'import: skipping attachments slice (user opted out)',
      );
    } else {
      // Граница каталога вложений проверяется только когда есть что
      // импортировать: архив без вложений (или отключённый слайс) каталога не
      // касается и не должен падать из-за ссылки в нём (замечание 75d37f9b).
      if (manifest.attachments.length > 0) {
        if (!isBoundaryDirInsideDataDir(attachDir, ndb.dataDir)) {
          throw new EtnError(
            'FORBIDDEN',
            'The attachment file must be inside the server attachments directory.',
            { field: 'file_path', reason: 'not_server_stored' },
          );
        }
        mkdirSync(attachDir, { recursive: true });
      }
      for (const raw of manifest.attachments) {
        const a = normaliseAttachmentDefaults(raw, opts.actorUserId, now);
        // Владелец вложения: мысль резолвится через remap импорта; публикация
        // (строка-вложение-обложка, owner_type='publication') сохраняет свой id
        // и должна быть импортирована этим же архивом; связь адресуется только
        // ребром, подтверждённым манифестом (`linkIdRemap`), — иначе данные
        // привязались бы к чужому ребру с тем же id (ошибка 9be614c4).
        const resolvedOwnerId =
          a.owner_type === 'publication' && importedPublicationIds.has(a.owner_id)
            ? a.owner_id
            : a.owner_type === 'thought'
              ? thoughtIdRemap.get(a.owner_id)
              : a.owner_type === 'link'
                ? linkIdRemap.get(a.owner_id)
                : undefined;
        if (resolvedOwnerId === undefined) continue;
        // Идемпотентность повторного импорта: при уже существующей строке
        // вложения физический файл НЕ распаковывается заново (иначе остаётся
        // файл-сирота без владельца), а счётчик честно говорит «пропущено»
        // (ошибка 626f4ff9). Владение при этом восстанавливается: архив может
        // нести второго владельца той же строки (мульти-владение, ADR
        // 9f90b010), а раньше импортированная сеть — не иметь строки владения
        // вовсе (ошибка 6da6de72).
        if (attachmentRowExists(ndb, a.id)) {
          insertAttachmentOwnership(ndb, a, resolvedOwnerId, opts.actorUserId);
          summary.attachments_skipped = (summary.attachments_skipped ?? 0) + 1;
          continue;
        }
        if (a.kind === 'file' && a.file_path !== null) {
          const buf = attachments.get(a.file_path);
          if (buf === undefined) {
            logger.warn({ att: a.id }, 'attachment binary missing in archive — skipping');
            continue;
          }
          const safeRel = a.file_path.replace(/[^a-zA-Z0-9._-]/g, '_');
          // Имя — полный UUID, а не 8-символьный префикс: уборка отката
          // удаляет файл по этому пути, поэтому коллизия с уже существующим
          // файлом дала бы удаление ЧУЖОГО файла (ошибка 2371b07d).
          const localPath = path.join(attachDir, `${randomUUID()}-${safeRel}`);
          // Список — до записи: неудавшаяся запись тоже не должна оставлять
          // файл (ошибка 2371b07d).
          writtenAttachmentFiles.push(localPath);
          writeFileSync(localPath, buf);
          insertAttachment(
            ndb,
            { ...a, owner_id: resolvedOwnerId, file_path: localPath },
            resolvedOwnerId,
            opts.actorUserId,
            now,
          );
        } else {
          insertAttachment(
            ndb,
            { ...a, owner_id: resolvedOwnerId },
            resolvedOwnerId,
            opts.actorUserId,
            now,
          );
        }
        insertAttachmentOwnership(ndb, a, resolvedOwnerId, opts.actorUserId);
        summary.attachments_imported += 1;
      }
    }

    // 10. Attach roots to parent_thought_id -------------------------------
    // Прикрепляются ТОЛЬКО мысли, созданные этим импортом (ошибка e1082889):
    // у созданной мысли финальный id новый и `resolvedId !== t.id`, поэтому
    // прежняя проверка по совпадению id пропускала как раз их. Совпадение по
    // id/названию — уже существующие мысли целевой сети, их двигать нельзя.
    // Ребро пишется в слой сессии (в основе — в основу), без изменения основы
    // из сессии слоя.
    {
      const createdThoughtIdSet = new Set(createdThoughtIds);
      const incomingTargets = new Set(manifest.links.map((l) => l.target_id));
      for (const t of manifest.thoughts) {
        if (incomingTargets.has(t.id)) continue; // not a root
        const resolvedId = thoughtIdRemap.get(t.id);
        if (resolvedId === undefined) continue;
        // Only re-parent thoughts created by this import: existing-by-id/by-title
        // matches are already part of the target graph and shouldn't be moved.
        if (!createdThoughtIdSet.has(resolvedId)) continue;
        const linkId = randomUUID();
        try {
          const inserted = ndb
            .prepare(
              `INSERT OR IGNORE INTO links (
                 id, layer_id, deleted, base_version,
                 source_id, target_id, type_id, active, version,
                 created_at, updated_at, created_by, updated_by,
                 created_at_ms, updated_at_ms
               ) VALUES (?, ?, 0, 0, ?, ?, NULL, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              linkId,
              ndb.layerId,
              opts.parentThoughtId,
              resolvedId,
              now,
              now,
              opts.actorUserId,
              opts.actorUserId,
              Date.parse(now),
              Date.parse(now),
            );
          if (inserted.changes > 0) {
            createdLinkIds.push(linkId);
            summary.links_created += 1;
          }
        } catch (err) {
          rethrowImportConflict(
            err,
            'link',
            linkId,
            `The import conflicts with an existing link (${linkId}).`,
          );
        }
      }
    }

    logger.info({ ...summary }, 'etnx import finished');
    return {
      ...summary,
      thoughtIdRemap,
      createdThoughtIds,
      createdLinkIds,
      updatedThoughtIds,
      updatedCommentIds,
    };
  };
  // Родитель проверяется ДО транзакции и один для всех каналов (ошибка
  // ab854c72): отсутствующий `parent_thought_id` — `NOT_FOUND`, ни одна
  // строка импорта не записана, висячее ребро не создаётся (REST-маршрут
  // раньше проверял родителя сам, MCP `import.subgraph` — нет).
  getThoughtOrThrow(ndb, opts.parentThoughtId);
  try {
    return ndb.transaction(applyInsideTransaction);
  } catch (err) {
    // Транзакция откатилась — убираем файлы вложений, которые успела
    // записать эта попытка: откат SQLite файловые эффекты не видит, а
    // `registerWriteRollback` здесь пуст — импорт не идёт через
    // `runWriteCore`, и стек откатов попытки не создан (ошибка 2371b07d).
    // Успешный импорт возвращается выше, его файлы остаются на диске.
    discardWrittenAttachmentFiles(writtenAttachmentFiles);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Preview (P4 — read-only report)
// ---------------------------------------------------------------------------

/**
 * Open a `.etnx` archive and return its manifest summary without touching the
 * database. Used by `POST /import/preview` to show the user what is about to
 * be imported.
 *
 * Слой соединения проверяется и здесь: временная мера (задача 8d7ba446)
 * отклоняет превью импорта в сессии небазового слоя так же, как `commit`, —
 * иначе интерфейс показывал бы план импорта, который `commit` всё равно
 * отклонит.
 */
export async function previewFromEtnx(
  ndb: NetworkDb,
  zipBuffer: Buffer,
  logger: Logger,
): Promise<ImportPreview> {
  assertEtnxImportInBaseLayer(ndb);
  const { manifest } = await readArchive(zipBuffer, logger);
  return {
    manifest_version: manifest.version,
    source_network_name: manifest.source.network_name,
    counts: {
      thought_types: manifest.thought_types.length,
      link_types: manifest.link_types.length,
      properties: manifest.properties.length,
      type_properties: manifest.type_properties.length,
      thoughts: manifest.thoughts.length,
      thought_synonyms: manifest.thought_synonyms.length,
      links: manifest.links.length,
      comments: manifest.comments.length,
      attachments: manifest.attachments.length,
    },
  };
}
