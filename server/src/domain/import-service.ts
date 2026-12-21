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
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import yauzl from 'yauzl';

import { renderMarkdown } from '@etn/markdown';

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
import { isServerStoredAttachmentPath } from './attachment-service.js';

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
  /** Link ids whose owned data was merged or which were restored from a tombstone. */
  updatedLinkIds: string[];
  /** Thought ids updated (including restored own layer tombstones) by this import. */
  updatedThoughtIds: string[];
  /** Comment ids (permanent or chronological) whose merged body actually changed. */
  updatedCommentIds: string[];
  /** Attachment ids actually created by this import (not skipped/merged unchanged). */
  createdAttachmentIds: string[];
  /** Thought attachment ids whose metadata or file was replaced/restored by merge. */
  updatedAttachmentIds: string[];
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

/** Видимая строка мысли-кандидата каскада Q4 (включая неактивные и корзину). */
interface ExistingThoughtRow {
  id: string;
  title_norm: string;
  active: number;
  marked_for_deletion: number;
}

/** `SELECT id, title_norm, active, marked_for_deletion FROM thoughts_v WHERE id IN (...)` — id existence map. */
function readExistingThoughtIds(ndb: NetworkDb, ids: string[]): Map<string, ExistingThoughtRow> {
  if (ids.length === 0) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT id, title_norm, active, marked_for_deletion FROM thoughts_v WHERE id IN (${placeholders})`,
    )
    .all(...ids) as ExistingThoughtRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * `SELECT id, title_norm, active, marked_for_deletion FROM thoughts_v WHERE
 * title_norm IN (...)` — ВСЕ видимые кандидаты заголовка (включая неактивные и
 * корзину; каскад Q4 уточняет нескольких кандидатов синонимами и родителями).
 */
function readExistingThoughtsByTitle(
  ndb: NetworkDb,
  titleNorms: string[],
): Map<string, ExistingThoughtRow[]> {
  if (titleNorms.length === 0) return new Map();
  const placeholders = titleNorms.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT id, title_norm, active, marked_for_deletion FROM thoughts_v
        WHERE title_norm IN (${placeholders}) ORDER BY id`,
    )
    .all(...titleNorms) as ExistingThoughtRow[];
  const out = new Map<string, ExistingThoughtRow[]>();
  for (const row of rows) {
    const list = out.get(row.title_norm);
    if (list === undefined) out.set(row.title_norm, [row]);
    else list.push(row);
  }
  return out;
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
    const existingId = existingByTitle.get(normalizeTitle(t.title))?.[0]?.id;
    if (existingId !== undefined) {
      conflicts.push({ kind: 'title', id: t.id, title: t.title, existing_id: existingId });
    }
  }
  return conflicts;
}

/** Нормализованный набор синонимов мысли архива (Q2/Q4: trim+lower, `*` — литерал). */
function buildArchiveSynonymSets(manifest: EtnxManifest): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (thoughtId: string, synonym: string): void => {
    const norm = normalizeTitle(synonym);
    if (norm === '') return;
    let set = out.get(thoughtId);
    if (set === undefined) {
      set = new Set<string>();
      out.set(thoughtId, set);
    }
    set.add(norm);
  };
  for (const t of manifest.thoughts) {
    if (Array.isArray(t.synonyms)) {
      for (const s of t.synonyms) if (typeof s === 'string') add(t.id, s);
    }
  }
  for (const s of manifest.thought_synonyms) add(s.thought_id, s.synonym);
  return out;
}

/** Нормализованные наборы синонимов видимых мыслей приёмника. */
function readReceiverSynonymSets(
  ndb: NetworkDb,
  thoughtIds: string[],
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (thoughtIds.length === 0) return out;
  const placeholders = thoughtIds.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT thought_id, synonym FROM thought_synonyms_v WHERE thought_id IN (${placeholders})`,
    )
    .all(...thoughtIds) as Array<{ thought_id: string; synonym: string }>;
  for (const row of rows) {
    const norm = normalizeTitle(row.synonym);
    if (norm === '') continue;
    let set = out.get(row.thought_id);
    if (set === undefined) {
      set = new Set<string>();
      out.set(row.thought_id, set);
    }
    set.add(norm);
  }
  return out;
}

/** Наборы структурных родителей архива: target → source по нетипизированным живым рёбрам. */
function buildArchiveStructuralParents(manifest: EtnxManifest): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of manifest.links) {
    if ((l.type_id ?? null) !== null) continue;
    if (l.active === false || l.marked_for_deletion === true) continue;
    let set = out.get(l.target_id);
    if (set === undefined) {
      set = new Set<string>();
      out.set(l.target_id, set);
    }
    set.add(l.source_id);
  }
  return out;
}

/** Наборы действующих структурных родителей видимых мыслей приёмника. */
function readReceiverStructuralParents(
  ndb: NetworkDb,
  thoughtIds: string[],
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (thoughtIds.length === 0) return out;
  const placeholders = thoughtIds.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT target_id, source_id FROM links_v
        WHERE target_id IN (${placeholders})
          AND type_id IS NULL AND active = 1 AND marked_for_deletion = 0`,
    )
    .all(...thoughtIds) as Array<{ target_id: string; source_id: string }>;
  for (const row of rows) {
    let set = out.get(row.target_id);
    if (set === undefined) {
      set = new Set<string>();
      out.set(row.target_id, set);
    }
    set.add(row.source_id);
  }
  return out;
}

/** Совместимость наборов синонимов Q4: синонимы приёмника пусты/равны/подмножество импортируемых. */
function synonymsCompatible(receiver: ReadonlySet<string>, archive: ReadonlySet<string>): boolean {
  if (receiver.size === 0) return true;
  for (const s of receiver) if (!archive.has(s)) return false;
  return true;
}

/**
 * Совместимость наборов структурных родителей Q4: полное совпадение или
 * родители приёмника входят в родители архива; пустой против непустого —
 * несовпадение.
 */
function parentsCompatible(receiver: ReadonlySet<string>, archive: ReadonlySet<string>): boolean {
  if (receiver.size === 0 && archive.size === 0) return true;
  if (receiver.size === 0 || archive.size === 0) return false;
  for (const p of receiver) if (!archive.has(p)) return false;
  return true;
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

/** Канонический JSON (стабильный порядок ключей) для сравнения config/JSON-полей. */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Разобрать JSON-текст хранилища (невалидный текст возвращается как строка). */
function parseStoredJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** SQLite 0/1/NULL → boolean/null (для сравнения полей типов). */
function triBool(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  return value === 1 || value === true;
}

/**
 * Предупреждение о расхождении поля при сопоставлении сущности по имени
 * (Q7): локальные атрибуты приёмника не перезаписываются, расхождение
 * адресуется машинным предупреждением с `entity_id` фактической сущности.
 */
function pushNameMismatchWarning(
  warnings: ImportWarning[],
  code: 'type_name_mismatch' | 'property_name_mismatch' | 'binding_name_mismatch',
  entityType: 'thought_type' | 'link_type' | 'property' | 'type_property',
  entityId: string,
  field: string,
  existingValue: unknown,
  importedValue: unknown,
): void {
  warnings.push({
    code,
    entity_type: entityType,
    entity_id: entityId,
    details: { field, existing_value: existingValue, imported_value: importedValue },
  });
}

interface VisibleThoughtTypeRow {
  id: string;
  name: string;
  parent_id: string | null;
  icon: string | null;
  icon_kind: string;
  icon_color: string | null;
  fg_color: string | null;
  bg_color: string | null;
  font_bold: number | null;
  font_italic: number | null;
  font_underline: number | null;
  font_strike: number | null;
  description: string | null;
  comment_template_md: string | null;
}

function readVisibleThoughtTypeRow(
  ndb: NetworkDb,
  id: string,
): VisibleThoughtTypeRow | undefined {
  return ndb
    .prepare(
      `SELECT id, name, parent_id, icon, icon_kind, icon_color, fg_color, bg_color,
              font_bold, font_italic, font_underline, font_strike, description, comment_template_md
         FROM thought_types_v WHERE id = ? LIMIT 1`,
    )
    .get(id) as VisibleThoughtTypeRow | undefined;
}

/** Q7: расхождения типа мысли, сопоставленного только по имени. */
function pushThoughtTypeNameMismatchWarnings(
  ndb: NetworkDb,
  row: ThoughtType,
  actualId: string,
  resolvedParentId: string | null,
  warnings: ImportWarning[],
): void {
  const local = readVisibleThoughtTypeRow(ndb, actualId);
  if (local === undefined) return;
  const pairs: Array<[string, unknown, unknown]> = [
    ['name', local.name, row.name],
    ['parent_id', local.parent_id, resolvedParentId],
    ['icon', local.icon, row.icon],
    ['icon_kind', local.icon_kind, row.icon_kind],
    ['icon_color', local.icon_color, row.icon_color ?? null],
    ['fg_color', local.fg_color, row.fg_color],
    ['bg_color', local.bg_color, row.bg_color],
    ['font_bold', triBool(local.font_bold), row.font_bold],
    ['font_italic', triBool(local.font_italic), row.font_italic],
    ['font_underline', triBool(local.font_underline), row.font_underline],
    ['font_strike', triBool(local.font_strike), row.font_strike],
    ['description', local.description, row.description],
    ['comment_template_md', local.comment_template_md, row.comment_template_md ?? null],
  ];
  for (const [field, existingValue, importedValue] of pairs) {
    if (canonicalJson(existingValue) !== canonicalJson(importedValue)) {
      pushNameMismatchWarning(
        warnings,
        'type_name_mismatch',
        'thought_type',
        actualId,
        field,
        existingValue,
        importedValue,
      );
    }
  }
}

interface VisibleLinkTypeRow {
  id: string;
  name_forward: string;
  name_reverse: string;
  parent_id: string | null;
  color: string | null;
  style: string | null;
  width: number | null;
  style_set: number;
  width_set: number;
  description: string | null;
}

function readVisibleLinkTypeRow(ndb: NetworkDb, id: string): VisibleLinkTypeRow | undefined {
  return ndb
    .prepare(
      `SELECT id, name_forward, name_reverse, parent_id, color, style, width,
              style_set, width_set, description
         FROM link_types_v WHERE id = ? LIMIT 1`,
    )
    .get(id) as VisibleLinkTypeRow | undefined;
}

/** Q7: расхождения типа связи, сопоставленного только по имени. */
function pushLinkTypeNameMismatchWarnings(
  ndb: NetworkDb,
  row: LinkType,
  actualId: string,
  resolvedParentId: string | null,
  warnings: ImportWarning[],
): void {
  const local = readVisibleLinkTypeRow(ndb, actualId);
  if (local === undefined) return;
  const localStyle = local.style_set === 1 ? local.style : null;
  const localWidth = local.width_set === 1 ? local.width : null;
  const pairs: Array<[string, unknown, unknown]> = [
    ['name_forward', local.name_forward, row.name_forward],
    ['name_reverse', local.name_reverse, row.name_reverse],
    ['parent_id', local.parent_id, resolvedParentId],
    ['color', local.color, row.color],
    ['style', localStyle, row.style],
    ['width', localWidth, row.width],
    ['description', local.description, row.description],
  ];
  for (const [field, existingValue, importedValue] of pairs) {
    if (canonicalJson(existingValue) !== canonicalJson(importedValue)) {
      pushNameMismatchWarning(
        warnings,
        'type_name_mismatch',
        'link_type',
        actualId,
        field,
        existingValue,
        importedValue,
      );
    }
  }
}

interface VisiblePropertyRow {
  id: string;
  name: string;
  value_type: string;
  config: string | null;
  description: string | null;
}

function readVisiblePropertyRow(ndb: NetworkDb, id: string): VisiblePropertyRow | undefined {
  return ndb
    .prepare('SELECT id, name, value_type, config, description FROM properties_v WHERE id = ? LIMIT 1')
    .get(id) as VisiblePropertyRow | undefined;
}

/** Q7: расхождения свойства реестра (локальные атрибуты приёмника не меняются). */
function pushPropertyNameMismatchWarnings(
  ndb: NetworkDb,
  prop: EtnxManifestProperty,
  actualId: string,
  warnings: ImportWarning[],
): void {
  const local = readVisiblePropertyRow(ndb, actualId);
  if (local === undefined) return;
  const localConfig = parseStoredJson(local.config);
  const importedConfig = prop.config ?? null;
  const pairs: Array<[string, unknown, unknown]> = [
    ['name', local.name, prop.name],
    ['value_type', local.value_type, prop.value_type],
    ['config', localConfig, importedConfig],
    ['description', local.description, prop.description],
  ];
  for (const [field, existingValue, importedValue] of pairs) {
    const differs =
      field === 'config'
        ? canonicalJson(existingValue) !== canonicalJson(importedValue)
        : existingValue !== importedValue;
    if (differs) {
      pushNameMismatchWarning(
        warnings,
        'property_name_mismatch',
        'property',
        actualId,
        field,
        existingValue,
        importedValue,
      );
    }
  }
}

interface VisibleBindingRow {
  id: string;
  owner_type: string;
  owner_id: string;
  property_id: string;
  side: string | null;
  required: number;
  position: number;
}

function readVisibleBindingRow(ndb: NetworkDb, id: string): VisibleBindingRow | undefined {
  return ndb
    .prepare(
      `SELECT id, owner_type, owner_id, property_id, side, required, position
         FROM type_properties_v WHERE id = ? LIMIT 1`,
    )
    .get(id) as VisibleBindingRow | undefined;
}

/** Q7: расхождения существующей привязки, совпавшей по естественному ключу. */
function pushBindingNameMismatchWarnings(
  ndb: NetworkDb,
  row: PropertyDefinition,
  actualId: string,
  warnings: ImportWarning[],
): void {
  const local = readVisibleBindingRow(ndb, actualId);
  if (local === undefined) return;
  const pairs: Array<[string, unknown, unknown]> = [
    ['side', local.side ?? null, row.side ?? null],
    ['required', local.required === 1, row.required === true],
    ['position', local.position, row.position],
  ];
  for (const [field, existingValue, importedValue] of pairs) {
    if (canonicalJson(existingValue) !== canonicalJson(importedValue)) {
      pushNameMismatchWarning(
        warnings,
        'binding_name_mismatch',
        'type_property',
        actualId,
        field,
        existingValue,
        importedValue,
      );
    }
  }
}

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
  warnings: ImportWarning[],
): { created: boolean; restored: boolean; id: string } {
  // Q7: сначала по ID — совпавший тип обновляется полями архива (имя тоже
  // может измениться, если не занято другим типом).
  const visibleById = ndb
    .prepare('SELECT id FROM thought_types_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (visibleById !== undefined) {
    materializeShadow(ndb, 'thought_types', visibleById.id);
    const updatedAt = typeof row.updated_at === 'string' ? row.updated_at : now;
    try {
      ndb
        .prepare(
          `UPDATE thought_types SET name = ?, name_key = type_name_key(?), parent_id = ?,
             icon = ?, icon_kind = ?, icon_color = ?, fg_color = ?, bg_color = ?, font_bold = ?, font_italic = ?,
             font_underline = ?, font_strike = ?, description = ?, comment_template_md = ?,
             version = ?, updated_at = ?, updated_by = ?, updated_at_ms = ?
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
          row.version,
          updatedAt,
          actorUserId,
          manifestMomentMs(row.updated_at_ms, updatedAt),
          visibleById.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'thought_type',
        visibleById.id,
        `The import conflicts with an existing thought type (${visibleById.id}).`,
        { field: 'name' },
      );
    }
    return { created: false, restored: false, id: visibleById.id };
  }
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'thought_type',
      entity_id: ownByName.id,
    });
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
  warnings: ImportWarning[],
): { created: boolean; restored: boolean; id: string } {
  const visibleById = ndb
    .prepare('SELECT id FROM link_types_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (visibleById !== undefined) {
    materializeShadow(ndb, 'link_types', visibleById.id);
    const updatedAt = typeof row.updated_at === 'string' ? row.updated_at : now;
    try {
      ndb
        .prepare(
          `UPDATE link_types SET name_forward = ?, name_forward_key = type_name_key(?),
             name_reverse = ?, name_reverse_key = type_name_key(?), parent_id = ?,
             color = ?, style = ?, width = ?, style_set = ?, width_set = ?, description = ?,
             version = ?, updated_at = ?, updated_by = ?, updated_at_ms = ?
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
          row.version,
          updatedAt,
          actorUserId,
          manifestMomentMs(row.updated_at_ms, updatedAt),
          visibleById.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'link_type',
        visibleById.id,
        `The import conflicts with an existing link type (${visibleById.id}).`,
        { field: 'name_forward' },
      );
    }
    return { created: false, restored: false, id: visibleById.id };
  }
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'link_type',
      entity_id: ownByName.id,
    });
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
  warnings: ImportWarning[],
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

  // Q7: сначала по ID — совпавшее свойство обновляется полями архива (кроме
  // `value_type`: тип значения сменой не обновляется; расхождение — warning).
  const visibleById = ndb
    .prepare('SELECT id FROM properties_v WHERE id = ? LIMIT 1')
    .get(prop.id) as { id: string } | undefined;
  if (visibleById !== undefined) {
    const local = readVisiblePropertyRow(ndb, visibleById.id);
    if (local !== undefined && local.value_type !== prop.value_type) {
      pushNameMismatchWarning(
        warnings,
        'property_name_mismatch',
        'property',
        visibleById.id,
        'value_type',
        local.value_type,
        prop.value_type,
      );
    }
    materializeShadow(ndb, 'properties', visibleById.id);
    try {
      ndb
        .prepare(
          `UPDATE properties SET name = ?, name_key = type_name_key(?), config = ?, description = ?,
             updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          prop.name,
          prop.name,
          configJson,
          prop.description,
          updatedAt,
          actorUserId,
          manifestMomentMs(prop.updated_at_ms, updatedAt),
          visibleById.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'property',
        visibleById.id,
        `The import conflicts with an existing property (${visibleById.id}).`,
        { field: 'name' },
      );
    }
    remap.set(prop.id, visibleById.id);
    return { propertyId: visibleById.id, created: false };
  }
  const visibleByName = ndb
    .prepare('SELECT id FROM properties_v WHERE name_key = type_name_key(?) LIMIT 1')
    .get(prop.name) as { id: string } | undefined;
  if (visibleByName !== undefined) {
    pushPropertyNameMismatchWarnings(ndb, prop, visibleByName.id, warnings);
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'property',
      entity_id: own.id,
    });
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
  warnings: ImportWarning[],
): { created: boolean } {
  const side = row.side ?? null;
  // Q7: сначала по ID — совпавшая привязка обновляется полями архива.
  const visibleById = ndb
    .prepare('SELECT id FROM type_properties_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (visibleById !== undefined) {
    materializeShadow(ndb, 'type_properties', visibleById.id);
    try {
      ndb
        .prepare(
          `UPDATE type_properties SET owner_type = ?, owner_id = ?, property_id = ?,
             side = ?, required = ?, position = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          row.owner_type,
          row.owner_id,
          propertyId,
          side,
          row.required ? 1 : 0,
          row.position,
          visibleById.id,
          ndb.layerId,
        );
    } catch (err) {
      rethrowImportConflict(
        err,
        'type_property',
        visibleById.id,
        `The import conflicts with an existing type property binding (${visibleById.id}).`,
        { field: 'property_id' },
      );
    }
    return { created: false };
  }
  // Естественный ключ привязки — (owner_type, owner_id, property_id, side).
  const visibleByKey = ndb
    .prepare(
      `SELECT id FROM type_properties_v
        WHERE owner_type = ? AND owner_id = ? AND property_id = ? AND side IS ? LIMIT 1`,
    )
    .get(row.owner_type, row.owner_id, propertyId, side) as { id: string } | undefined;
  if (visibleByKey !== undefined) {
    pushBindingNameMismatchWarnings(ndb, row, visibleByKey.id, warnings);
    return { created: false };
  }
  // Схема хранит привязку свойства к типу единственной строкой (без стороны):
  // та же пара с другой стороной уже существует — считается существующей,
  // расхождение стороны адресуется предупреждением, дубль не создаётся.
  const visibleSameProperty = ndb
    .prepare(
      `SELECT id FROM type_properties_v
        WHERE owner_type = ? AND owner_id = ? AND property_id = ? LIMIT 1`,
    )
    .get(row.owner_type, row.owner_id, propertyId) as { id: string } | undefined;
  if (visibleSameProperty !== undefined) {
    pushBindingNameMismatchWarnings(ndb, row, visibleSameProperty.id, warnings);
    return { created: false };
  }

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
            AND owner_type = ? AND owner_id = ? AND property_id = ? AND side IS ? LIMIT 1`,
      )
      .get(ndb.layerId, row.owner_type, row.owner_id, propertyId, side) as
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
          side,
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'type_property',
      entity_id: own.id,
    });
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
function archiveThoughtCreated(t: EtnxManifest['thoughts'][number], now: string): { iso: string; ms: number } {
  const nowMs = Date.parse(now);
  const raw = typeof t.created_at === 'string' ? t.created_at : '';
  const parsed = raw === '' ? Number.NaN : Date.parse(raw);
  const iso = Number.isNaN(parsed) ? now : new Date(parsed).toISOString();
  const ms =
    typeof t.created_at_ms === 'number' && Number.isFinite(t.created_at_ms) && t.created_at_ms > 0
      ? t.created_at_ms
      : Number.isNaN(parsed)
        ? nowMs
        : parsed;
  return { iso, ms };
}

function insertThoughtRow(
  ndb: NetworkDb,
  id: string,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): void {
  const marked = markedColumns(t);
  // Q6: у создаваемой мысли `created_at` (и парный `created_at_ms`) берётся из
  // архива; `updated_at` — момент импорта. `*_ms` следуют своим ISO-меткам.
  const nowMs = Date.parse(now);
  const created = archiveThoughtCreated(t, now);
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
      created.iso,
      actorUserId,
      now,
      actorUserId,
      marked.flag,
      marked.at,
      marked.by,
      created.ms,
      nowMs,
    );
}

/**
 * UPDATE полей мысли в СТРОКЕ ТЕКУЩЕГО СЛОЯ (`id + layer_id`). Вызывается после
 * `materializeShadow` (в слое — теневая строка с `base_version` предка, в
 * основе — own-строка без изменений): UPDATE в основе больше не задевает тени
 * дочерних слоёв, а правка в слое не трогает основу и соседей.
 * `restore = true` снимает надгробие собственной строки слоя (`deleted = 0`).
 *
 * Q5/Q14: `preserveIdentity` сохраняет локальные `title`/`type_id` при
 * совпадении по заголовку; флаги активности/корзины приёмника не
 * перезаписываются никогда (расхождение озвучивает вызывающий). `created_at`/
 * `created_by`/`is_root`/`is_protected` не меняются.
 */
function updateThoughtRow(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
  restore: boolean,
  preserveIdentity = false,
): void {
  const nowMs = Date.parse(now);
  const identitySql = preserveIdentity ? '' : 'title = ?, title_norm = ?, type_id = ?, ';
  const identityArgs = preserveIdentity ? [] : [t.title, normalizeTitle(t.title), resolvedTypeId];
  ndb
    .prepare(
      `UPDATE thoughts SET
         ${restore ? 'deleted = 0, ' : ''}${identitySql}icon = ?, icon_kind = ?, icon_color = ?,
         icon_attachment_id = ?,
         fg_color = ?, bg_color = ?, font_bold = ?, font_italic = ?,
         font_underline = ?, font_strike = ?, font_manual = ?,
         version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
       WHERE id = ? AND layer_id = ?`,
    )
    .run(
      ...identityArgs,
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
      now,
      actorUserId,
      nowMs,
      t.id,
      ndb.layerId,
    );
}

/**
 * Q14: расхождение флагов активности/корзины архива с приёмником —
 * предупреждение в машинной форме (флаги приёмника остаются как есть). Код
 * `property_value_conflict` — из обязательного перечня требования `6679e3d3`
 * (отдельного кода для флагов требование не задаёт; `property` в `details` —
 * имя скалярного признака).
 */
function pushThoughtFlagWarnings(
  warnings: ImportWarning[],
  thoughtId: string,
  t: EtnxManifest['thoughts'][number],
  receiverActive: number,
  receiverMarked: number,
): void {
  const archivedActive = t.active === true;
  const archivedMarked = t.marked_for_deletion === true;
  const activeNow = receiverActive === 1;
  const markedNow = receiverMarked === 1;
  if (activeNow !== archivedActive) {
    warnings.push({
      code: 'property_value_conflict',
      entity_type: 'thought',
      entity_id: thoughtId,
      details: { property: 'active', existing_value: activeNow, imported_value: archivedActive },
    });
  }
  if (markedNow !== archivedMarked) {
    warnings.push({
      code: 'property_value_conflict',
      entity_type: 'thought',
      entity_id: thoughtId,
      details: {
        property: 'marked_for_deletion',
        existing_value: markedNow,
        imported_value: archivedMarked,
      },
    });
  }
}

/**
 * Восстановление надгробия СОБСТВЕННОЙ строки слоя при совпадении id мысли
 * манифеста (задача d9db372a): в контексте слоя строка слоя скрыта
 * (`deleted = 1`), поэтому `thoughts_v` её не видит и импорт создавал бы дубль
 * с новым id. Строка слоя оживает с данными архива (та же ветка полей, что при
 * обновлении по id), без новой строки и без сырой `SQLITE_CONSTRAINT_UNIQUE`
 * (`UNIQUE (id, layer_id)`). Флаги приёмника сохраняются (Q14), `created_at` не
 * меняется, `updated_at` — момент импорта (Q6). Возвращает флаги строки или
 * `null`, если надгробия своей строки нет.
 */
function restoreOwnThoughtTombstone(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): { active: number; marked_for_deletion: number } | null {
  const own = ndb
    .prepare(
      `SELECT deleted, active, marked_for_deletion FROM thoughts -- layers:physical-read — надгробие собственной строки слоя (id манифеста)
        WHERE id = ? AND layer_id = ? LIMIT 1`,
    )
    .get(t.id, ndb.layerId) as
    | { deleted: number; active: number; marked_for_deletion: number }
    | undefined;
  if (own === undefined || own.deleted === 0) return null;
  updateThoughtRow(ndb, t, resolvedTypeId, actorUserId, now, true, false);
  return { active: own.active, marked_for_deletion: own.marked_for_deletion };
}

/**
 * Insert (or update if `id` already exists) a thought row.
 * - For new thoughts: insert with the manifest id preserved, `is_root = 0`,
 *   `is_protected = 0`, and `created_by/updated_by = actor`.
 * - For existing thoughts (by id): update mutable fields from the manifest
 *   (title, type_id, visual flags), keep `is_root`/`is_protected` as
 *   they were in the target network.
 *
 * Слой-осознанность (d9db372a): существующая видимая строка читается из
 * `thoughts_v` (контекст сессии); в рабочем слое первая правка материализует
 * теневую строку (`materializeShadow`, `base_version`/`version` для слияния), а
 * UPDATE адресует строку ТЕКУЩЕГО слоя (`id + layer_id`). В основе UPDATE так
 * же больше не переписывает тени дочерних слоёв.
 *
 * Q14: флаги активности/корзины приёмника не перезаписываются; расхождение —
 * предупреждение. У новых мыслей флаги из архива (INSERT).
 */
function insertOrUpdateThought(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
  warnings: ImportWarning[],
): { id: string; action: 'created' | 'updated' | 'reused' } {
  const existing = ndb
    .prepare(
      'SELECT id, active, marked_for_deletion FROM thoughts_v WHERE id = ?',
    )
    .get(t.id) as { id: string; active: number; marked_for_deletion: number } | undefined;
  if (existing === undefined) {
    insertThoughtRow(ndb, t.id, t, resolvedTypeId, actorUserId, now);
    return { id: t.id, action: 'created' };
  }
  // S4 (13-layers.md §5.1): первая правка в рабочем слое материализует тень
  // строки-победителя; UPDATE адресует только строку соединения.
  materializeShadow(ndb, 'thoughts', t.id);
  pushThoughtFlagWarnings(
    warnings,
    t.id,
    t,
    existing.active,
    existing.marked_for_deletion,
  );
  updateThoughtRow(ndb, t, resolvedTypeId, actorUserId, now, false, false);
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
 * Insert a thought under a generated id (legacy `collision_policy: rename`).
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
 * Q4: новая мысль при слиянии сохраняет UUID архива (нет кандидата, дубль
 * заголовка в архиве, неоднозначность заголовка).
 */
function createImportedThought(
  ndb: NetworkDb,
  t: EtnxManifest['thoughts'][number],
  resolvedTypeId: string | null,
  actorUserId: string,
  now: string,
): { id: string } {
  insertThoughtRow(ndb, t.id, t, resolvedTypeId, actorUserId, now);
  return { id: t.id };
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

interface LinkTriple {
  source_id: string;
  target_id: string;
  type_id: string | null;
}

interface LinkVisualRow extends LinkTriple {
  id: string;
  color: string | null;
  style: string | null;
  width: number | null;
  active: number;
  marked_for_deletion: number;
}

type LinkInsertOutcome =
  | { kind: 'created'; id: string; collision?: { actual: LinkTriple } }
  | { kind: 'existing'; id: string; receiver: LinkVisualRow }
  | { kind: 'restored'; id: string }
  | { kind: 'duplicate'; existingId: string; receiver: LinkVisualRow; collision?: { actual: LinkTriple } }
  | { kind: 'tombstone'; id: string }
  | { kind: 'collision'; actual: LinkTriple };

function sameLinkTriple(a: LinkTriple, b: LinkTriple): boolean {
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
function readVisibleLinkVisual(ndb: NetworkDb, id: string): LinkVisualRow | undefined {
  const row = ndb
    .prepare(
      `SELECT id, source_id, target_id, type_id, color, style, width, active, marked_for_deletion
         FROM links_v WHERE id = ? LIMIT 1`,
    )
    .get(id) as
    | {
        id: string;
        source_id: string;
        target_id: string;
        type_id: string | null;
        color: string | null;
        style: string | null;
        width: number | null;
        active: number;
        marked_for_deletion: number;
      }
    | undefined;
  if (row === undefined) return undefined;
  return { ...row, type_id: row.type_id ?? null };
}

function visibleLinkRowByTriple(
  ndb: NetworkDb,
  triple: LinkTriple,
  excludeId: string,
): LinkVisualRow | undefined {
  const row = ndb
    .prepare(
      `SELECT id, source_id, target_id, type_id, color, style, width, active, marked_for_deletion
         FROM links_v
        WHERE source_id = ? AND target_id = ? AND type_id IS ? AND id <> ?
        LIMIT 1`,
    )
    .get(triple.source_id, triple.target_id, triple.type_id, excludeId) as
    | {
        id: string;
        source_id: string;
        target_id: string;
        type_id: string | null;
        color: string | null;
        style: string | null;
        width: number | null;
        active: number;
        marked_for_deletion: number;
      }
    | undefined;
  if (row === undefined) return undefined;
  return { ...row, type_id: row.type_id ?? null };
}

function freshLinkId(ndb: NetworkDb): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const exists = ndb.prepare('SELECT 1 FROM links_v WHERE id = ? LIMIT 1').get(id);
    if (exists === undefined) return id;
  }
  return randomUUID();
}

function insertNewLinkRow(
  ndb: NetworkDb,
  row: Link,
  id: string,
  actorUserId: string,
): void {
  try {
    // Метка корзины — такая же часть ребра, как у мыслей/публикаций/полок
    // (класс ошибки 5b0dba7d: экспорт несёт её в `links`, импорт не читал).
    ndb
      .prepare(
        `INSERT INTO links (
           id, layer_id, deleted, base_version,
           source_id, target_id, type_id, color, style, width, active, version,
           marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
           created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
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
  } catch (err) {
    rethrowImportConflict(
      err,
      'link',
      id,
      `The import conflicts with an existing link (${id}).`,
      { source_id: row.source_id, target_id: row.target_id, type_id: row.type_id },
    );
  }
}

/**
 * Q9: `active`, корзина и оформление (`color`/`style`/`width`) ребра-приёмника
 * не перезаписываются при слиянии; расхождение — машинное предупреждение.
 */
function pushLinkProtectedWarnings(
  warnings: ImportWarning[],
  linkId: string,
  row: Link,
  receiver: LinkVisualRow,
): void {
  const existingActive = receiver.active === 1;
  const importedActive = row.active === true;
  if (existingActive !== importedActive) {
    warnings.push({
      code: 'property_value_conflict',
      entity_type: 'link',
      entity_id: linkId,
      details: { property: 'active', existing_value: existingActive, imported_value: importedActive },
    });
  }
  const existingMarked = receiver.marked_for_deletion === 1;
  const importedMarked = row.marked_for_deletion === true;
  if (existingMarked !== importedMarked) {
    warnings.push({
      code: 'property_value_conflict',
      entity_type: 'link',
      entity_id: linkId,
      details: {
        property: 'marked_for_deletion',
        existing_value: existingMarked,
        imported_value: importedMarked,
      },
    });
  }
  const fields: Array<[string, string | number | null, string | number | null]> = [
    ['color', receiver.color, row.color ?? null],
    ['style', receiver.style, row.style ?? null],
    ['width', receiver.width, row.width ?? null],
  ];
  for (const [property, existingValue, importedValue] of fields) {
    if (existingValue !== importedValue) {
      warnings.push({
        code: 'property_value_conflict',
        entity_type: 'link',
        entity_id: linkId,
        details: { property, existing_value: existingValue, imported_value: importedValue },
      });
    }
  }
}

/**
 * Писатель ребра в контексте сессии (Q8/Q9 техпроекта 6d4161de ред. 9):
 *   * по ID: совпало по тройке — существующее ребро (данные владельца-связи
 *     лягут на него); другая тройка — коллизия: новое ребро с новым UUID;
 *   * надгробие собственной строки слоя при совпадении ID — восстановление
 *     данными архива (с `created_at` без изменений, `updated_at` — момент
 *     импорта; Q6/А), без дубля и без сырого UNIQUE;
 *   * живая связь с той же тройкой под другим id — совпадение по тройке
 *     (`duplicate` → данные идут на существующее ребро, `linkIdRemap`);
 *   * иначе INSERT с явным `layer_id` слоя сессии.
 *
 * `legacyFail` сохраняет прежнюю политику `collision_policy: 'fail'`
 * (коллизия/надгробие — отказ) до снятия политики задачей D (Q16).
 */
function insertLink(
  ndb: NetworkDb,
  row: Link,
  actorUserId: string,
  now: string,
  legacyFail: boolean,
): LinkInsertOutcome {
  const expected: LinkTriple = {
    source_id: row.source_id,
    target_id: row.target_id,
    type_id: row.type_id ?? null,
  };
  const tripleOf = (r: LinkTriple): LinkTriple => ({
    source_id: r.source_id,
    target_id: r.target_id,
    type_id: r.type_id ?? null,
  });

  const visibleById = readVisibleLinkVisual(ndb, row.id);
  if (visibleById !== undefined) {
    if (sameLinkTriple(tripleOf(visibleById), expected)) {
      return { kind: 'existing', id: visibleById.id, receiver: visibleById };
    }
    if (legacyFail) return { kind: 'collision', actual: tripleOf(visibleById) };
    const duplicate = visibleLinkRowByTriple(ndb, expected, row.id);
    if (duplicate !== undefined) {
      return {
        kind: 'duplicate',
        existingId: duplicate.id,
        receiver: duplicate,
        collision: { actual: tripleOf(visibleById) },
      };
    }
    const newId = freshLinkId(ndb);
    insertNewLinkRow(ndb, row, newId, actorUserId);
    return { kind: 'created', id: newId, collision: { actual: tripleOf(visibleById) } };
  }

  const own = ndb
    .prepare(
      `SELECT id, source_id, target_id, type_id, color, style, width, active,
              marked_for_deletion, deleted
         FROM links -- layers:physical-read — собственная строка слоя (живая/надгробие)
        WHERE id = ? AND layer_id = ? LIMIT 1`,
    )
    .get(row.id, ndb.layerId) as
    | (LinkVisualRow & { deleted: number })
    | undefined;
  if (own !== undefined) {
    const actual = tripleOf(own);
    if (own.deleted === 1) {
      if (legacyFail) {
        if (isBaseContext(ndb)) return { kind: 'tombstone', id: row.id };
        if (!sameLinkTriple(actual, expected)) return { kind: 'collision', actual };
        const duplicate = visibleLinkRowByTriple(ndb, expected, row.id);
        if (duplicate !== undefined) return { kind: 'duplicate', existingId: duplicate.id, receiver: duplicate };
      } else {
        const duplicate = visibleLinkRowByTriple(ndb, expected, row.id);
        if (duplicate !== undefined) return { kind: 'duplicate', existingId: duplicate.id, receiver: duplicate };
      }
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
    if (sameLinkTriple(actual, expected)) {
      return { kind: 'existing', id: own.id, receiver: own };
    }
    if (legacyFail) return { kind: 'collision', actual };
    const duplicate = visibleLinkRowByTriple(ndb, expected, row.id);
    if (duplicate !== undefined) {
      return {
        kind: 'duplicate',
        existingId: duplicate.id,
        receiver: duplicate,
        collision: { actual },
      };
    }
    const newId = freshLinkId(ndb);
    insertNewLinkRow(ndb, row, newId, actorUserId);
    return { kind: 'created', id: newId, collision: { actual } };
  }

  const duplicate = visibleLinkRowByTriple(ndb, expected, row.id);
  if (duplicate !== undefined) {
    return { kind: 'duplicate', existingId: duplicate.id, receiver: duplicate };
  }

  insertNewLinkRow(ndb, row, row.id, actorUserId);
  return { kind: 'created', id: row.id };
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
/** Дописать импортируемый markdown в конец текущего без задвоения (2.3). */
function mergeCommentText(current: string, incoming: string): string {
  if (incoming === '' || current === incoming) return current;
  if (current.includes(incoming)) return current;
  if (current === '') return incoming;
  return `${current}\n\n${incoming}`;
}

/** `body_html` импортируемой записи: из архива либо рендер из markdown. */
function commentBodyHtml(c: Comment, bodyMd: string): string {
  if (bodyMd === c.body_md && typeof c.body_html === 'string') return c.body_html;
  return renderMarkdown(bodyMd);
}

/**
 * Найти видимую хронологическую запись той же мысли для слияния по периоду и
 * заголовку (Q10): равенство `valid_from`/`valid_to`, нормализованных к
 * моменту, и совпадение нормализованного заголовка; пустой равен пустому.
 */
function findChronologicalMatch(
  ndb: NetworkDb,
  primary: CommentTarget,
  c: Comment,
  validFrom: string,
  validTo: string,
): { id: string; body_md: string; body_html: string } | undefined {
  const rows = ndb
    .prepare(
      `SELECT id, title, body_md, body_html, valid_from, valid_to
         FROM comments_v
        WHERE owner_type = ? AND owner_id = ? AND kind = 'chronological'
        ORDER BY created_at, id`,
    )
    .all(primary.owner_type, primary.owner_id) as Array<{
    id: string;
    title: string | null;
    body_md: string;
    body_html: string;
    valid_from: string;
    valid_to: string | null;
  }>;
  const archiveTitle = normalizeTitle(c.title ?? '');
  const archiveFrom = normaliseInstant(validFrom, 'valid_from', 'start') ?? validFrom;
  const archiveTo = normaliseInstant(validTo, 'valid_to', 'end') ?? archiveFrom;
  for (const row of rows) {
    if (row.id === c.id) continue;
    if (normalizeTitle(row.title ?? '') !== archiveTitle) continue;
    const rowFrom = normaliseInstant(row.valid_from, 'valid_from', 'start') ?? row.valid_from;
    const rowTo = normaliseInstant(row.valid_to, 'valid_to', 'end') ?? rowFrom;
    if (rowFrom !== archiveFrom || rowTo !== archiveTo) continue;
    return { id: row.id, body_md: row.body_md, body_html: row.body_html };
  }
  return undefined;
}

function insertComment(
  ndb: NetworkDb,
  c: Comment,
  primary: CommentTarget,
  actorUserId: string,
  now: string,
  warnings: ImportWarning[],
): { action: 'created' | 'updated' | 'unchanged'; id: string } | null {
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
        "SELECT id, title, body_md, body_html, use_time FROM comments_v WHERE owner_type = ? AND owner_id = ? AND kind = 'permanent'",
      )
      .get(primary.owner_type, primary.owner_id) as
      | { id: string; title: string | null; body_md: string; body_html: string; use_time: number }
      | undefined;
    if (existing !== undefined) {
      const merged = mergeCommentText(existing.body_md, c.body_md);
      if (merged === existing.body_md) {
        return { action: 'unchanged', id: existing.id };
      }
      const mergedHtml = renderMarkdown(merged);
      materializeShadow(ndb, 'comments', existing.id);
      ndb
        .prepare(
          `UPDATE comments SET title = ?, body_md = ?, body_html = ?, use_time = ?, version = version + 1,
             updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          c.title,
          merged,
          mergedHtml,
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
      warnings.push({
        code: 'id_tombstone_restored',
        entity_type: 'comment',
        entity_id: ownTombstone.id,
      });
      ndb
        .prepare(
          `UPDATE comments SET deleted = 0, title = ?, body_md = ?, body_html = ?, use_time = ?,
             version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          c.title,
          c.body_md,
          commentBodyHtml(c, c.body_md),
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
          commentBodyHtml(c, c.body_md),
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
  // Chronological: видимая строка с тем же id — слияние текста (2.3);
  // чужая запись с занятым id — доменная ошибка конфликта.
  const visibleChrono = ndb
    .prepare(
      'SELECT id, owner_type, owner_id, kind, body_md FROM comments_v WHERE id = ? LIMIT 1',
    )
    .get(c.id) as
    | { id: string; owner_type: string; owner_id: string; kind: string; body_md: string }
    | undefined;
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
    const merged = mergeCommentText(visibleChrono.body_md, c.body_md);
    if (merged === visibleChrono.body_md) {
      queueTaskReparse(ndb, c.id);
      return { action: 'unchanged', id: c.id };
    }
    materializeShadow(ndb, 'comments', c.id);
    ndb
      .prepare(
        `UPDATE comments SET body_md = ?, body_html = ?, version = version + 1,
           updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        merged,
        renderMarkdown(merged),
        now,
        actorUserId,
        Date.parse(now),
        c.id,
        ndb.layerId,
      );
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'comment',
      entity_id: c.id,
    });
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
        commentBodyHtml(c, c.body_md),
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
  // Q10: поиск среди хроники той же мысли по периоду и нормализованному
  // заголовку; совпавшая запись дополняется импортируемым текстом в конец.
  const periodMatch = findChronologicalMatch(ndb, primary, c, validFrom, validTo ?? validFrom);
  if (periodMatch !== undefined) {
    const merged = mergeCommentText(periodMatch.body_md, c.body_md);
    if (merged === periodMatch.body_md) {
      queueTaskReparse(ndb, periodMatch.id);
      return { action: 'unchanged', id: periodMatch.id };
    }
    materializeShadow(ndb, 'comments', periodMatch.id);
    ndb
      .prepare(
        `UPDATE comments SET body_md = ?, body_html = ?, version = version + 1,
           updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        merged,
        renderMarkdown(merged),
        now,
        actorUserId,
        Date.parse(now),
        periodMatch.id,
        ndb.layerId,
      );
    queueTaskReparse(ndb, periodMatch.id);
    return { action: 'updated', id: periodMatch.id };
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
        commentBodyHtml(c, c.body_md),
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
interface PropertyMeta {
  value_type: PropertyValueType | null;
  multiple: boolean;
}

/** `value_type` и `config.multiple` свойства реестра. */
function readPropertyMeta(ndb: NetworkDb, propertyId: string): PropertyMeta {
  const row = ndb
    .prepare('SELECT value_type, config FROM properties_v WHERE id = ?')
    .get(propertyId) as { value_type: PropertyValueType; config: string | null } | undefined;
  if (row === undefined) return { value_type: null, multiple: false };
  let multiple = false;
  if (typeof row.config === 'string') {
    try {
      const parsed = JSON.parse(row.config) as { multiple?: unknown };
      multiple = parsed.multiple === true;
    } catch {
      multiple = false;
    }
  }
  return { value_type: row.value_type, multiple };
}

const MULTIPLE_VALUE_TYPES: ReadonlySet<PropertyValueType> = new Set([
  'text',
  'url',
  'thought_ref',
  'cross_network_ref',
  'publication',
]);

function propertyValueItemKey(item: unknown): string {
  return typeof item === 'string' ? item : JSON.stringify(item);
}

function propertyValuesEqual(a: PropertyValueValue, b: PropertyValueValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, i) => propertyValueItemKey(item) === propertyValueItemKey(b[i]))
    );
  }
  return false;
}

/**
 * Q12/2.3: объединение значений свойства. Скалярное значение приёмника не
 * перезаписывается — расхождение адресуется предупреждением
 * `property_value_conflict`; множественное/массивное — пополняется новыми
 * элементами без дублей и без перестановки существующих.
 */
function mergePropertyValue(
  meta: PropertyMeta,
  existingValue: PropertyValueValue,
  importedValue: PropertyValueValue,
): { action: 'unchanged' | 'updated' | 'conflict'; value: PropertyValueValue } {
  const multiple =
    (meta.multiple &&
      meta.value_type !== null &&
      MULTIPLE_VALUE_TYPES.has(meta.value_type)) ||
    Array.isArray(existingValue) ||
    Array.isArray(importedValue);
  if (multiple) {
    const existingArr: unknown[] = Array.isArray(existingValue)
      ? existingValue
      : existingValue === null
        ? []
        : [existingValue];
    const importedArr: unknown[] = Array.isArray(importedValue)
      ? importedValue
      : importedValue === null
        ? []
        : [importedValue];
    const next = [...existingArr];
    const seen = new Set(existingArr.map(propertyValueItemKey));
    let added = false;
    for (const item of importedArr) {
      const key = propertyValueItemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(item);
      added = true;
    }
    if (!added) return { action: 'unchanged', value: existingValue };
    return { action: 'updated', value: next as PropertyValueValue };
  }
  if (propertyValuesEqual(existingValue, importedValue)) {
    return { action: 'unchanged', value: existingValue };
  }
  if (existingValue === null) {
    return { action: 'updated', value: importedValue };
  }
  return { action: 'conflict', value: existingValue };
}

function insertPropertyValue(
  ndb: NetworkDb,
  pv: PropertyValue,
  resolvedOwnerId: string,
  actorUserId: string,
  now: string,
  warnings: ImportWarning[],
): 'created' | 'updated' | 'unchanged' | 'conflict' {
  const value: PropertyValueValue = pv.value;
  const meta = readPropertyMeta(ndb, pv.property_id);
  const id = propertyValueId(pv.owner_type, resolvedOwnerId, pv.property_id);
  // 0.14.1 (задача 3948af62): `created_at` — время появления значения.
  // Архив несёт `created_at_ms`, если запись его знала; иначе (старые архивы)
  // единственная доступная отметка — `updated_at`.
  const createdAt =
    typeof pv.created_at_ms === 'number' && pv.created_at_ms > 0
      ? new Date(pv.created_at_ms).toISOString()
      : pv.updated_at;
  const createdMs = manifestMomentMs(pv.created_at_ms, createdAt);
  const updatedMs = manifestMomentMs(pv.updated_at_ms, pv.updated_at);

  // Видимое значение (контекст сессии): в слое — тень + UPDATE строки слоя;
  // в основе materializeShadow — no-op, UPDATE адресует базу.
  const visible = ndb
    .prepare(
      `SELECT id, value_text, value_date, value_number, value_bool, value_thought_ref
         FROM property_values_v
        WHERE owner_type = ? AND owner_id = ? AND property_id = ? LIMIT 1`,
    )
    .get(pv.owner_type, resolvedOwnerId, pv.property_id) as
    | {
        id: string;
        value_text: string | null;
        value_date: string | null;
        value_number: number | null;
        value_bool: number | null;
        value_thought_ref: string | null;
      }
    | undefined;
  if (visible !== undefined) {
    const existingValue = valueFromStoredColumns({
      ...visible,
      value_type: meta.value_type,
      property_multiple: meta.multiple,
    });
    const merged = mergePropertyValue(meta, existingValue, value);
    if (merged.action === 'unchanged') return 'unchanged';
    if (merged.action === 'conflict') {
      warnings.push({
        code: 'property_value_conflict',
        entity_type: pv.owner_type,
        entity_id: resolvedOwnerId,
        details: {
          property: pv.property_id,
          existing_value: existingValue,
          imported_value: value,
        },
      });
      return 'conflict';
    }
    const next = merged.value;
    const column = columnFor(meta.value_type, next);
    const raw = coerce(next);
    const assignColumn =
      column === 'value_text'
        ? 'value_text = ?'
        : column === 'value_date'
          ? 'value_date = ?'
          : column === 'value_number'
            ? 'value_number = ?'
            : 'value_bool = ?';
    materializeShadow(ndb, 'property_values', visible.id);
    ndb
      .prepare(
        `UPDATE property_values SET deleted = 0,
           value_text = NULL, value_date = NULL, value_number = NULL, value_bool = NULL,
           value_thought_ref = NULL,
           ${assignColumn}, updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        ...colArgs(column, raw),
        now,
        actorUserId,
        Date.parse(now),
        visible.id,
        ndb.layerId,
      );
    return 'updated';
  }

  const incomingColumn = columnFor(meta.value_type, value);
  const incomingRaw = coerce(value);
  const incomingAssign =
    incomingColumn === 'value_text'
      ? 'value_text = ?'
      : incomingColumn === 'value_date'
        ? 'value_date = ?'
        : incomingColumn === 'value_number'
          ? 'value_number = ?'
          : 'value_bool = ?';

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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: pv.owner_type,
      entity_id: resolvedOwnerId,
      details: { property: pv.property_id },
    });
    ndb
      .prepare(
        `UPDATE property_values SET deleted = 0, owner_type = ?, owner_id = ?, property_id = ?,
           value_text = NULL, value_date = NULL, value_number = NULL, value_bool = NULL,
           value_thought_ref = NULL,
           ${incomingAssign}, updated_at = ?, updated_by = ?, updated_at_ms = ?
         WHERE id = ? AND layer_id = ?`,
      )
      .run(
        pv.owner_type,
        resolvedOwnerId,
        pv.property_id,
        ...colArgs(incomingColumn, incomingRaw),
        now,
        actorUserId,
        Date.parse(now),
        own.id,
        ndb.layerId,
      );
    return 'updated';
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
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ${colInit(incomingColumn)}, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        pv.owner_type,
        resolvedOwnerId,
        pv.property_id,
        ...colArgs(incomingColumn, incomingRaw),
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
  return 'created';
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
/** Строка вложения, видимая в контексте сессии (сырые колонки для слияния). */
interface VisibleAttachmentRow {
  id: string;
  kind: string;
  url: string | null;
  file_path: string | null;
  file_size: number | null;
  mime_type: string | null;
  title: string | null;
  description: string | null;
  icon: string | null;
  position: number;
  content_hash: string | null;
  created_at: string;
}

const VISIBLE_ATTACHMENT_COLUMNS =
  'id, kind, url, file_path, file_size, mime_type, title, description, icon, position, content_hash, created_at';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function readVisibleAttachment(ndb: NetworkDb, id: string): VisibleAttachmentRow | undefined {
  return ndb
    .prepare(`SELECT ${VISIBLE_ATTACHMENT_COLUMNS} FROM attachments_v WHERE id = ? LIMIT 1`)
    .get(id) as VisibleAttachmentRow | undefined;
}

/** Имя вложения для сопоставления Q13: `title`, иначе basename `file_path`. */
function attachmentDisplayName(title: string | null, filePath: string | null): string {
  const fromTitle = (title ?? '').trim();
  if (fromTitle !== '') return fromTitle;
  if (filePath === null || filePath === '') return '';
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] ?? '';
}

/** Снять префикс UUID, который импорт добавляет к имени серверного файла. */
function stripImportUuidPrefix(name: string): string {
  return name.replace(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
    '',
  );
}

function sameAttachmentName(aName: string, bName: string): boolean {
  if (aName === bName) return true;
  const a = stripImportUuidPrefix(aName);
  const b = stripImportUuidPrefix(bName);
  return a === b;
}

function storedAttachmentFileSize(ndb: NetworkDb, row: VisibleAttachmentRow): number | null {
  if (row.kind !== 'file' || row.file_path === null) return null;
  if (!isServerStoredAttachmentPath(ndb, row.file_path)) return null;
  try {
    return statSync(row.file_path).size;
  } catch {
    return null;
  }
}

function storedAttachmentContentHash(ndb: NetworkDb, row: VisibleAttachmentRow): string | null {
  if (row.content_hash !== null && row.content_hash !== '') return row.content_hash;
  if (row.kind !== 'file' || row.file_path === null) return null;
  if (!isServerStoredAttachmentPath(ndb, row.file_path)) return null;
  try {
    return sha256Hex(readFileSync(row.file_path));
  } catch {
    return null;
  }
}

/** Живой файл сети с тем же содержимым (Q13 — переиспользование файла по хешу). */
function findReusableAttachmentFilePath(ndb: NetworkDb, hash: string): string | null {
  // layers:physical-read — байты не дублируются между слоями (как attachment-service).
  const rows = ndb
    .prepare(
      `SELECT file_path FROM attachments -- layers:physical-read
        WHERE kind = 'file' AND content_hash = ? AND deleted = 0 ORDER BY pk`,
    )
    .all(hash) as Array<{ file_path: string | null }>;
  for (const row of rows) {
    if (row.file_path === null) continue;
    if (isServerStoredAttachmentPath(ndb, row.file_path) && existsSync(row.file_path)) {
      return row.file_path;
    }
  }
  return null;
}

/** Видимое вложение мысли приёмника, совпавшее по имени+размеру или адресу (Q13). */
function findNaturalThoughtAttachment(
  ndb: NetworkDb,
  ownerId: string,
  a: EtnxManifest['attachments'][number],
  fileSize: number | null,
): VisibleAttachmentRow | undefined {
  const rows = ndb
    .prepare(
      `SELECT ${VISIBLE_ATTACHMENT_COLUMNS.split(', ')
        .map((col) => `a.${col}`)
        .join(', ')}
         FROM attachments_v a
         JOIN attachment_owners_v o
           ON o.attachment_id = a.id AND o.owner_type = 'thought' AND o.owner_id = ?
        WHERE a.kind = ?
        ORDER BY a.id`,
    )
    .all(ownerId, a.kind) as VisibleAttachmentRow[];
  const archiveName = attachmentDisplayName(a.title, a.file_path);
  for (const row of rows) {
    if (a.kind === 'url') {
      if (row.url === a.url) return row;
      continue;
    }
    const rowName = attachmentDisplayName(row.title, row.file_path);
    if (!sameAttachmentName(rowName, archiveName)) continue;
    const rowSize = row.file_size ?? storedAttachmentFileSize(ndb, row);
    if (fileSize === null || rowSize === fileSize) return row;
  }
  return undefined;
}

interface AttachmentWriteFields {
  kind: string;
  url: string | null;
  file_path: string | null;
  file_size: number | null;
  mime_type: string | null;
  title: string | null;
  description: string | null;
  icon: string | null;
  position: number;
  content_hash: string | null;
}

/** Подготовить метаданные и файл импортируемого вложения с переиспользованием хеша. */
function prepareAttachmentWriteFields(
  ndb: NetworkDb,
  a: EtnxManifest['attachments'][number],
  buf: Buffer | undefined,
  existing: VisibleAttachmentRow | undefined,
  attachDir: string,
  writtenAttachmentFiles: string[],
): AttachmentWriteFields {
  let filePath = a.file_path;
  let contentHash: string | null = null;
  let fileSize = a.file_size;
  if (a.kind === 'file' && buf !== undefined) {
    contentHash = sha256Hex(buf);
    fileSize = a.file_size ?? buf.length;
    const existingHash =
      existing !== undefined && existing.kind === 'file'
        ? storedAttachmentContentHash(ndb, existing)
        : null;
    if (
      existing !== undefined &&
      existing.kind === 'file' &&
      existing.file_path !== null &&
      existingHash === contentHash
    ) {
      filePath = existing.file_path;
    } else {
      const reusable = findReusableAttachmentFilePath(ndb, contentHash);
      if (reusable !== null) {
        filePath = reusable;
      } else {
        const safeRel = (a.file_path ?? 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
        const localPath = path.join(attachDir, `${randomUUID()}-${safeRel}`);
        // Список — до записи: неудавшаяся запись тоже не должна оставлять
        // файл (ошибка 2371b07d).
        writtenAttachmentFiles.push(localPath);
        writeFileSync(localPath, buf);
        filePath = localPath;
      }
    }
  }
  return {
    kind: a.kind,
    url: a.url,
    file_path: filePath,
    file_size: fileSize,
    mime_type: a.mime_type,
    title: a.title,
    description: a.description,
    icon: a.icon,
    position: a.position,
    content_hash: contentHash,
  };
}

function attachmentFieldsDiffer(existing: VisibleAttachmentRow, fields: AttachmentWriteFields): boolean {
  return (
    existing.kind !== fields.kind ||
    existing.url !== fields.url ||
    existing.file_path !== fields.file_path ||
    existing.file_size !== fields.file_size ||
    existing.mime_type !== fields.mime_type ||
    existing.title !== fields.title ||
    existing.description !== fields.description ||
    existing.icon !== fields.icon ||
    existing.position !== fields.position ||
    existing.content_hash !== fields.content_hash
  );
}

function updateMergedAttachment(
  ndb: NetworkDb,
  id: string,
  fields: AttachmentWriteFields,
  actorUserId: string,
  nowMs: number,
): void {
  materializeShadow(ndb, 'attachments', id);
  ndb
    .prepare(
      `UPDATE attachments SET kind = ?, url = ?, file_path = ?, file_size = ?, mime_type = ?,
         title = ?, description = ?, icon = ?, position = ?, content_hash = ?,
         updated_by = ?, updated_at_ms = ?
       WHERE id = ? AND layer_id = ?`,
    )
    .run(
      fields.kind,
      fields.url,
      fields.file_path,
      fields.file_size,
      fields.mime_type,
      fields.title,
      fields.description,
      fields.icon,
      fields.position,
      fields.content_hash,
      actorUserId,
      nowMs,
      id,
      ndb.layerId,
    );
}

function insertThoughtAttachmentRow(
  ndb: NetworkDb,
  a: EtnxManifest['attachments'][number],
  resolvedOwnerId: string,
  fields: AttachmentWriteFields,
  actorUserId: string,
  nowMs: number,
): void {
  const createdMs = Date.parse(a.created_at);
  try {
    ndb
      .prepare(
        `INSERT INTO attachments (
           id, layer_id, deleted, base_version,
           owner_type, owner_id, kind, url, file_path, file_size,
           mime_type, title, description, icon, position, content_hash,
           created_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        a.id,
        ndb.layerId,
        a.owner_type,
        resolvedOwnerId,
        fields.kind,
        fields.url,
        fields.file_path,
        fields.file_size,
        fields.mime_type,
        fields.title,
        fields.description,
        fields.icon,
        fields.position,
        fields.content_hash,
        a.created_at,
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

function restoreOwnAttachmentTombstone(
  ndb: NetworkDb,
  a: EtnxManifest['attachments'][number],
  resolvedOwnerId: string,
  fields: AttachmentWriteFields,
  actorUserId: string,
  nowMs: number,
): boolean {
  const own = ndb
    .prepare(
      `SELECT id FROM attachments -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(a.id, ndb.layerId) as { id: string } | undefined;
  if (own === undefined) return false;
  ndb
    .prepare(
      `UPDATE attachments SET deleted = 0, owner_type = ?, owner_id = ?, kind = ?, url = ?,
         file_path = ?, file_size = ?, mime_type = ?, title = ?, description = ?, icon = ?,
         position = ?, content_hash = ?, updated_by = ?, updated_at_ms = ?
       WHERE id = ? AND layer_id = ?`,
    )
    .run(
      a.owner_type,
      resolvedOwnerId,
      fields.kind,
      fields.url,
      fields.file_path,
      fields.file_size,
      fields.mime_type,
      fields.title,
      fields.description,
      fields.icon,
      fields.position,
      fields.content_hash,
      actorUserId,
      nowMs,
      a.id,
      ndb.layerId,
    );
  return true;
}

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
 * Q11: цели-связи записи манифеста (в порядке первичной и `targets`),
 * которые не переносятся в хронологию (хронология у рёбер упразднена ADR
 * 45f3d9a4). Возвращаются манифестные id связей; дубликаты схлопываются.
 */
function commentLinkTargetIds(c: Comment): string[] {
  const sourceTargets = Array.isArray(c.targets) ? c.targets : [];
  const primary: CommentTarget = { owner_type: c.owner_type, owner_id: c.owner_id };
  const ordered = [primary, ...sourceTargets];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const t of ordered) {
    if (t.owner_type !== 'link') continue;
    if (seen.has(t.owner_id)) continue;
    seen.add(t.owner_id);
    ids.push(t.owner_id);
  }
  return ids;
}

/**
 * Q11: пометка в начале текста переносимой хронологической записи о
 * пропущенных целях-связях — с указанием, что пропущено, и ID и именем
 * каждой (решение заказчика 21.12.2026). `warnings[]` для такой записи не
 * создаётся: детали фиксируются в тексте, итог — в счётчике
 * `chronological_link_targets_skipped`.
 */
function chronologySkippedLinksPrefix(
  links: ReadonlyArray<{ id: string; name: string }>,
): string {
  if (links.length === 0) return '';
  const describe = (l: { id: string; name: string }): string =>
    `цель-связь «${l.name}» (\`${l.id}\`)`;
  if (links.length === 1) {
    return `Пропущено при импорте: ${describe(links[0]!)}.`;
  }
  return `Пропущено при импорте:\n${links
    .map((l) => `- ${describe(l)}`)
    .join('\n')}`;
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
  warnings: ImportWarning[],
): { action: 'created' | 'updated'; id: string } {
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
  const applyUpdate = (actualId: string): void => {
    materializeShadow(ndb, 'publications', actualId);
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
        actualId,
        ndb.layerId,
      );
  };
  // Q15 (вариант (в)): приоритет ID → нормализованное название; совпавшая
  // публикация обновляется всеми полями архива, кроме ID, дубль не создаётся.
  const existing = ndb
    .prepare('SELECT id FROM publications_v WHERE id = ? LIMIT 1')
    .get(p.id) as { id: string } | undefined;
  if (existing !== undefined) {
    applyUpdate(p.id);
    return { action: 'updated', id: p.id };
  }
  // Надгробие собственной строки слоя — оживает данными архива (version + 1,
  // updated_at — момент импорта; created_at не меняется; Q6).
  const own = ndb
    .prepare(
      `SELECT id FROM publications -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(p.id, ndb.layerId) as { id: string } | undefined;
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
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'publication',
      entity_id: p.id,
    });
    return { action: 'updated', id: p.id };
  }
  const titleKey = normalizeTitle(p.title ?? '');
  const visibleRows = ndb
    .prepare('SELECT id, title FROM publications_v ORDER BY created_at, id')
    .all() as Array<{ id: string; title: string | null }>;
  const byName = visibleRows.find((row) => normalizeTitle(row.title ?? '') === titleKey);
  if (byName !== undefined) {
    applyUpdate(byName.id);
    return { action: 'updated', id: byName.id };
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
    return { action: 'created', id: p.id };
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
  warnings: ImportWarning[],
): { action: 'created' | 'updated'; id: string } {
  const marked = row.marked_for_deletion === true ? 1 : 0;
  const markedAt = row.marked_for_deletion_at ?? null;
  const markedBy = row.marked_for_deletion_by ?? null;
  const conflictMessage = 'a shelf with this name already exists';
  const titleKey = normalizeTitle(row.title);
  const updateExisting = (actualId: string, updateOwnTombstone: boolean): void => {
    materializeShadow(ndb, 'shelves', actualId);
    try {
      if (updateOwnTombstone) {
        ndb
          .prepare(
            `UPDATE shelves SET deleted = 0, title = ?, title_key = ?, position = ?,
               version = version + 1, marked_for_deletion = ?, marked_for_deletion_at = ?,
               marked_for_deletion_by = ?, updated_at = ?, updated_by = ?
             WHERE id = ? AND layer_id = ?`,
          )
          .run(
            row.title,
            titleKey,
            row.position,
            marked,
            markedAt,
            markedBy,
            now,
            actorUserId,
            actualId,
            ndb.layerId,
          );
      } else {
        ndb
          .prepare(
            `UPDATE shelves SET title = ?, title_key = ?, position = ?, version = ?,
               marked_for_deletion = ?, marked_for_deletion_at = ?, marked_for_deletion_by = ?,
               updated_at = ?, updated_by = ? WHERE id = ? AND layer_id = ?`,
          )
          .run(
            row.title,
            titleKey,
            row.position,
            row.version,
            marked,
            markedAt,
            markedBy,
            row.updated_at,
            actorUserId,
            actualId,
            ndb.layerId,
          );
      }
    } catch (err) {
      rethrowImportConflict(err, 'shelf', actualId, conflictMessage, {
        field: 'title',
        code: 'shelf_title_taken',
      });
    }
  };
  // Q15 (вариант (в)): приоритет ID (включая собственное надгробие слоя),
  // затем нормализованное название; совпавшая полка обновляется всеми
  // полями архива, кроме ID; дубль не создаётся, конфликт уникальности —
  // не ошибка (совпадение по названию разрешает его слиянием).
  const existing = ndb
    .prepare('SELECT id FROM shelves_v WHERE id = ? LIMIT 1')
    .get(row.id) as { id: string } | undefined;
  if (existing !== undefined) {
    updateExisting(row.id, false);
    return { action: 'updated', id: row.id };
  }
  const own = ndb
    .prepare(
      `SELECT id FROM shelves -- layers:physical-read — надгробие собственной строки слоя
        WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
    )
    .get(row.id, ndb.layerId) as { id: string } | undefined;
  if (own !== undefined) {
    updateExisting(row.id, true);
    warnings.push({
      code: 'id_tombstone_restored',
      entity_type: 'shelf',
      entity_id: row.id,
    });
    return { action: 'updated', id: row.id };
  }
  const byName = ndb
    .prepare(
      `SELECT id FROM shelves_v WHERE title_key = ? ORDER BY created_at, id LIMIT 1`,
    )
    .get(titleKey) as { id: string } | undefined;
  if (byName !== undefined) {
    updateExisting(byName.id, false);
    return { action: 'updated', id: byName.id };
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
        titleKey,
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
  return { action: 'created', id: row.id };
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
    const createdLinkIdSet = new Set<string>();
    const updatedLinkIds: string[] = [];
    const updatedThoughtIds: string[] = [];
    const updatedCommentIds: string[] = [];
    const createdAttachmentIds: string[] = [];
    const updatedAttachmentIds: string[] = [];
    /** Манифестный id вложения → фактический id строки после слияния по имени/адресу. */
    const attachmentIdRemap = new Map<string, string>();
    const markThoughtUpdated = (id: string): void => {
      if (!updatedThoughtIds.includes(id)) updatedThoughtIds.push(id);
    };
    const markLinkCreated = (id: string): void => {
      if (createdLinkIdSet.has(id)) return;
      createdLinkIdSet.add(id);
      createdLinkIds.push(id);
    };
    const markLinkUpdated = (id: string): void => {
      // Новая связь этого импорта — создание, а не слияние: она идёт только
      // в createdLinkIds (событие link.created, не link.updated).
      if (createdLinkIdSet.has(id)) return;
      if (!updatedLinkIds.includes(id)) updatedLinkIds.push(id);
    };
    const markCommentUpdated = (id: string): void => {
      if (!updatedCommentIds.includes(id)) updatedCommentIds.push(id);
    };
    const markAttachmentUpdated = (id: string): void => {
      if (!updatedAttachmentIds.includes(id)) updatedAttachmentIds.push(id);
    };

    // Переопределения свойств типов `.etnx` не переносятся (спека формата
    // 2075182d, решение заказчика): секция в манифесте — предупреждение, не ошибка.
    if (Object.prototype.hasOwnProperty.call(manifest, 'type_property_overrides')) {
      const overrides = (manifest as unknown as Record<string, unknown>)['type_property_overrides'];
      summary.warnings.push({ code: 'type_property_overrides_skipped' });
      logger.warn(
        {
          count: Array.isArray(overrides) ? overrides.length : 0,
        },
        'import: type_property_overrides section skipped',
      );
    }

    // 1. Thought types ------------------------------------------------------
    if (includeTypes) {
      // Проход 1: вставка/обновление типов и построение remap (id манифеста →
      // выживший id целевой сети). Счётчики — по фактической вставке
      // (`changes`), иначе отчёт врёт (ошибка e7d1b27a). Тип, слитый по имени,
      // попадает в remap под чужим id — мысли и привязки резолвятся через него.
      const placedThoughtTypeIds = new Set<string>();
      for (const t of manifest.thought_types) {
        const outcome = insertThoughtType(ndb, t, opts.actorUserId, now, summary.warnings);
        typeIdRemap.set(t.id, outcome.id);
        if (outcome.created) {
          summary.thought_types_created += 1;
        } else {
          summary.thought_types_reused += 1;
        }
        if (outcome.created || outcome.restored || outcome.id === t.id) {
          placedThoughtTypeIds.add(t.id);
        }
      }
      // Q7: расхождения типа, сопоставленного только по имени.
      for (const t of manifest.thought_types) {
        const actualId = typeIdRemap.get(t.id);
        if (actualId === undefined || actualId === t.id) continue;
        const resolvedParentId =
          t.parent_id === null ? null : typeIdRemap.get(t.parent_id) ?? t.parent_id;
        pushThoughtTypeNameMismatchWarnings(
          ndb,
          t,
          actualId,
          resolvedParentId,
          summary.warnings,
        );
      }
      // Проход 2: иерархия созданных/восстановленных/обновлённых типов —
      // родитель резолвится через remap (родитель может быть слит по имени) с
      // фолбэком на корень целевой сети, если родителя нет ни в манифесте, ни в цели.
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
        const outcome = insertLinkType(ndb, t, opts.actorUserId, now, summary.warnings);
        linkTypeIdRemap.set(t.id, outcome.id);
        if (outcome.created) {
          summary.link_types_created += 1;
        } else {
          summary.link_types_reused += 1;
        }
        if (outcome.created || outcome.restored || outcome.id === t.id) {
          placedLinkTypeIds.add(t.id);
        }
      }
      for (const t of manifest.link_types) {
        const actualId = linkTypeIdRemap.get(t.id);
        if (actualId === undefined || actualId === t.id) continue;
        const resolvedParentId =
          t.parent_id === null ? null : linkTypeIdRemap.get(t.parent_id) ?? t.parent_id;
        pushLinkTypeNameMismatchWarnings(ndb, t, actualId, resolvedParentId, summary.warnings);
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
          summary.warnings,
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
        const { created } = insertPropertyDefinition(
          ndb,
          rewritten,
          resolvedPropertyId,
          summary.warnings,
        );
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

    // Q4: данные каскада заголовка — синонимы и структурные родители обеих
    // сторон (неактивные и корзина приёмника участвуют в отборе).
    const archiveSynonymSets = buildArchiveSynonymSets(manifest);
    const archiveParents = buildArchiveStructuralParents(manifest);
    const archiveThoughtTitles = new Map(manifest.thoughts.map((t) => [t.id, t.title]));
    const candidateIdSet = new Set<string>();
    for (const rows of existingByTitle.values()) for (const row of rows) candidateIdSet.add(row.id);
    const candidateIds = [...candidateIdSet];
    const receiverSynonymSets = readReceiverSynonymSets(ndb, candidateIds);
    const receiverParents = readReceiverStructuralParents(ndb, candidateIds);
    const mapArchiveParent = (parentId: string): string => {
      const mapped = thoughtIdRemap.get(parentId);
      if (mapped !== undefined) return mapped;
      if (existingById.has(parentId)) return parentId;
      const parentTitle = archiveThoughtTitles.get(parentId);
      if (parentTitle !== undefined) {
        const rows = existingByTitle.get(normalizeTitle(parentTitle)) ?? [];
        if (rows.length === 1) return rows[0]!.id;
      }
      return parentId;
    };

    const seenArchiveTitleNorms = new Set<string>();
    for (const t of manifest.thoughts) {
      const resolvedTypeId =
        t.type_id === null ? null : typeIdRemap.get(t.type_id) ?? t.type_id;
      const normTitle = normalizeTitle(t.title);
      const idConflict = existingById.has(t.id);
      const titleConflict = !idConflict && (existingByTitle.get(normTitle)?.length ?? 0) > 0;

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
        const r = insertOrUpdateThought(
          ndb,
          t,
          resolvedTypeId,
          opts.actorUserId,
          now,
          summary.warnings,
        );
        thoughtIdRemap.set(t.id, r.id);
        if (r.action === 'updated') {
          summary.thoughts_updated += 1;
          markThoughtUpdated(r.id);
          seenArchiveTitleNorms.add(normTitle);
        } else {
          summary.thoughts_reused += 1;
        }
        continue;
      }
      // Надгробие СОБСТВЕННОЙ строки слоя при совпадении id (задача d9db372a):
      // `thoughts_v` её не показывает, поэтому без этой ветки импорт создал бы
      // дубль мысли с новым id. Восстанавливаем строку слоя данными архива и
      // считаем обновлением (сущность не создаётся заново).
      const restoredFlags = restoreOwnThoughtTombstone(
        ndb,
        t,
        resolvedTypeId,
        opts.actorUserId,
        now,
      );
      if (restoredFlags !== null) {
        thoughtIdRemap.set(t.id, t.id);
        summary.thoughts_updated += 1;
        markThoughtUpdated(t.id);
        summary.warnings.push({
          code: 'id_tombstone_restored',
          entity_type: 'thought',
          entity_id: t.id,
        });
        pushThoughtFlagWarnings(
          summary.warnings,
          t.id,
          t,
          restoredFlags.active,
          restoredFlags.marked_for_deletion,
        );
        seenArchiveTitleNorms.add(normTitle);
        continue;
      }

      if (policy === 'overwrite') {
        // Q4, шаг 5: вторая мысль архива с тем же заголовком не сопоставляется
        // повторно — создаётся с UUID архива и предупреждением.
        if (seenArchiveTitleNorms.has(normTitle)) {
          summary.warnings.push({
            code: 'duplicate_title_in_archive',
            entity_type: 'thought',
            entity_id: t.id,
          });
          const r = createImportedThought(ndb, t, resolvedTypeId, opts.actorUserId, now);
          thoughtIdRemap.set(t.id, r.id);
          createdThoughtIds.push(r.id);
          summary.thoughts_created += 1;
          continue;
        }
        seenArchiveTitleNorms.add(normTitle);

        // Q4, шаги 2–4: каскад по заголовку → синонимы → структурные родители.
        // Мысли архива, уже существующие по id (в том числе созданные
        // предыдущим прогоном), обрабатываются веткой idConflict и кандидатами
        // слияния быть не должны — иначе повторный импорт дубля заголовка
        // архива видит два «существующих» кандидата и создаёт лишнюю мысль.
        const titleCandidates = (existingByTitle.get(normTitle) ?? []).filter(
          (row) => !existingById.has(row.id),
        );
        if (titleCandidates.length > 0) {
          let narrowed = titleCandidates;
          if (narrowed.length > 1) {
            const archiveSynonyms = archiveSynonymSets.get(t.id) ?? new Set<string>();
            narrowed = narrowed.filter((row) =>
              synonymsCompatible(receiverSynonymSets.get(row.id) ?? new Set<string>(), archiveSynonyms),
            );
            if (narrowed.length > 1) {
              const mappedArchiveParents = new Set(
                Array.from(archiveParents.get(t.id) ?? [], mapArchiveParent),
              );
              narrowed = narrowed.filter((row) =>
                parentsCompatible(
                  receiverParents.get(row.id) ?? new Set<string>(),
                  mappedArchiveParents,
                ),
              );
            }
          }
          if (narrowed.length === 1) {
            const target = narrowed[0]!;
            thoughtIdRemap.set(t.id, target.id);
            // Q5: при совпадении по заголовку название и тип сохраняются
            // (preserveIdentity), прочие поля — из архива; флаги приёмника
            // сохраняются (Q14), расхождение — предупреждение.
            materializeShadow(ndb, 'thoughts', target.id);
            pushThoughtFlagWarnings(
              summary.warnings,
              target.id,
              t,
              target.active,
              target.marked_for_deletion,
            );
            updateThoughtRow(
              ndb,
              { ...t, id: target.id },
              resolvedTypeId,
              opts.actorUserId,
              now,
              false,
              true,
            );
            summary.thoughts_updated += 1;
            markThoughtUpdated(target.id);
            continue;
          }
          // Несколько кандидатов было, но каскад не оставил одного (0 или >1):
          // новая мысль с UUID архива и предупреждением (Q4/требование).
          summary.warnings.push({
            code: 'title_match_ambiguous',
            entity_type: 'thought',
            entity_id: t.id,
          });
        }
        const r = createImportedThought(ndb, t, resolvedTypeId, opts.actorUserId, now);
        thoughtIdRemap.set(t.id, r.id);
        createdThoughtIds.push(r.id);
        summary.thoughts_created += 1;
        continue;
      }

      // Не-слиятельные устаревшие политики (fail/rename/skip): новая мысль с
      // новым id — как раньше; Q4 применяется к единой политике overwrite.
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
    const legacyFail = opts.collisionPolicy === 'fail';
    for (const l of manifest.links) {
      const sourceId = thoughtIdRemap.get(l.source_id);
      const targetId = thoughtIdRemap.get(l.target_id);
      const typeId =
        l.type_id === null ? null : linkTypeIdRemap.get(l.type_id) ?? l.type_id;
      if (sourceId === undefined || targetId === undefined) continue;
      const expected = { source_id: sourceId, target_id: targetId, type_id: typeId };
      const linkRow: Link = { ...l, ...expected };
      const outcome = insertLink(ndb, linkRow, opts.actorUserId, now, legacyFail);
      if (outcome.kind === 'created') {
        linkIdRemap.set(l.id, outcome.id);
        markLinkCreated(outcome.id);
        summary.links_created += 1;
        if (outcome.collision !== undefined) {
          linkConflicts.push({ id: l.id, expected, actual: outcome.collision.actual });
          summary.warnings.push({
            code: 'link_id_collision',
            entity_type: 'link',
            entity_id: outcome.id,
            details: { manifest_id: l.id },
          });
          logger.warn(
            { link: l.id, created: outcome.id, expected, actual: outcome.collision.actual },
            'import: link id collision — created link with a new UUID',
          );
        }
        continue;
      }
      if (outcome.kind === 'existing') {
        linkIdRemap.set(l.id, outcome.id);
        // Q9: active/корзина/оформление приёмника не перезаписываются;
        // расхождение с архивом — машинное предупреждение.
        pushLinkProtectedWarnings(summary.warnings, outcome.id, linkRow, outcome.receiver);
        continue;
      }
      if (outcome.kind === 'restored') {
        // Надгробие собственной строки слоя ожило данными архива; владельцу
        // (комментарии, значения) адресуем восстановленное ребро.
        linkIdRemap.set(l.id, outcome.id);
        markLinkUpdated(outcome.id);
        summary.warnings.push({
          code: 'id_tombstone_restored',
          entity_type: 'link',
          entity_id: outcome.id,
        });
        logger.warn({ link: outcome.id }, 'import: link restored from layer tombstone');
        continue;
      }
      if (outcome.kind === 'tombstone') {
        // Сессия основы и устаревшая политика `collision_policy: fail`:
        // ребро из надгробия не восстанавливается, отказ ниже (до Q16).
        linkTombstones.push(l.id);
        logger.warn(
          { link: l.id },
          'import: link id occupied by a tombstone — link-owned data skipped',
        );
        continue;
      }
      if (outcome.kind === 'duplicate') {
        // Живая связь с той же тройкой `(source, target, type)` уже есть под
        // другим id: данные владельца-связи адресуем ей через linkIdRemap
        // (потеря данных запрещена, Q8/Q9).
        linkIdRemap.set(l.id, outcome.existingId);
        summary.link_duplicates = (summary.link_duplicates ?? 0) + 1;
        pushLinkProtectedWarnings(summary.warnings, outcome.existingId, linkRow, outcome.receiver);
        if (outcome.collision !== undefined) {
          linkConflicts.push({ id: l.id, expected, actual: outcome.collision.actual });
          summary.warnings.push({
            code: 'link_id_collision',
            entity_type: 'link',
            entity_id: outcome.existingId,
            details: { manifest_id: l.id },
          });
        }
        logger.warn(
          {
            link: l.id,
            source: expected.source_id,
            target: expected.target_id,
            type: expected.type_id,
            existing_link: outcome.existingId,
          },
          'import: link duplicate triple — link-owned data remapped to existing link',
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
    const manifestThoughtTitleById = new Map(manifest.thoughts.map((t) => [t.id, t.title] as const));
    const manifestLinkById = new Map(manifest.links.map((l) => [l.id, l] as const));
    const manifestLinkTypeById = new Map(
      manifest.link_types.map((t) => [t.id, t] as const),
    );
    /**
     * Q11: имя пропущенной цели-связи для пометки в тексте хроно-записи.
     * Берём имя стороны типа связи приёмника (после remap), затем типа из
     * архива; для структурного/безымянного ребра — заголовки концов.
     */
    const describeSkippedLink = (manifestLinkId: string): { id: string; name: string } => {
      const actualId = linkIdRemap.get(manifestLinkId) ?? manifestLinkId;
      const local = ndb
        .prepare(
          `SELECT lt.name_forward, lt.name_reverse,
                  s.title AS source_title, t.title AS target_title
             FROM links_v l
             LEFT JOIN link_types_v lt ON lt.id = l.type_id
             LEFT JOIN thoughts_v s ON s.id = l.source_id
             LEFT JOIN thoughts_v t ON t.id = l.target_id
            WHERE l.id = ? LIMIT 1`,
        )
        .get(actualId) as
        | {
            name_forward: string | null;
            name_reverse: string | null;
            source_title: string | null;
            target_title: string | null;
          }
        | undefined;
      const manifestLink = manifestLinkById.get(manifestLinkId);
      const manifestLinkType =
        manifestLink?.type_id !== null && manifestLink?.type_id !== undefined
          ? manifestLinkTypeById.get(manifestLink.type_id)
          : undefined;
      const nonEmpty = (value: string | null | undefined): string | null =>
        typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
      const typeName =
        nonEmpty(local?.name_forward) ??
        nonEmpty(local?.name_reverse) ??
        nonEmpty(manifestLinkType?.name_forward) ??
        nonEmpty(manifestLinkType?.name_reverse);
      const sourceTitle =
        nonEmpty(local?.source_title) ??
        nonEmpty(
          manifestLink ? manifestThoughtTitleById.get(manifestLink.source_id) : undefined,
        );
      const targetTitle =
        nonEmpty(local?.target_title) ??
        nonEmpty(
          manifestLink ? manifestThoughtTitleById.get(manifestLink.target_id) : undefined,
        );
      const fallback =
        sourceTitle !== null && targetTitle !== null
          ? `${sourceTitle} → ${targetTitle}`
          : (sourceTitle ?? targetTitle ?? 'связь без имени');
      return { id: actualId, name: typeName ?? fallback };
    };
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
        summary.warnings.push({
          code: 'chronology_link_target_skipped',
          entity_type: 'comment',
          entity_id: c.id,
          details: { link_id: linkIdRemap.get(c.owner_id) ?? c.owner_id },
        });
        continue;
      }
      const targets = resolveCommentTargets(c, thoughtIdRemap, linkIdRemap);
      const thoughtTarget = targets.find((t) => t.owner_type === 'thought');
      const skippedLinkManifestIds =
        c.kind === 'chronological' ? commentLinkTargetIds(c) : [];
      // Хронология без резолвнувшейся мысли-владельца не переносится: строка
      // с owner_type='link' нарушила бы норму f009d46e. Постояннику связь-
      // владелец допустима (ошибка 9be614c4) — для него fallback сохраняется.
      // Q11: запись, пропущенная целиком, фиксируется в warnings[].
      if (c.kind === 'chronological' && thoughtTarget === undefined) {
        skippedNoThoughtIds.add(c.id);
        const firstSkippedLinkId = skippedLinkManifestIds[0];
        summary.warnings.push({
          code: 'chronology_link_target_skipped',
          entity_type: 'comment',
          entity_id: c.id,
          details: {
            link_id:
              firstSkippedLinkId === undefined
                ? null
                : (linkIdRemap.get(firstSkippedLinkId) ?? firstSkippedLinkId),
            reason: 'no_thought_target',
          },
        });
        continue;
      }
      const primary = thoughtTarget ?? targets[0];
      if (primary === undefined) continue;
      // Q11: цель-связь смешанной записи не пишется; пропуск фиксируется
      // пометкой в начале текста переносимой записи (ID + имя), без
      // отдельного элемента warnings[]; счётчик считает отброшенные цели.
      const skippedLinks =
        c.kind === 'chronological'
          ? skippedLinkManifestIds.map(describeSkippedLink)
          : [];
      const notePrefix = chronologySkippedLinksPrefix(skippedLinks);
      const commentToInsert: Comment =
        notePrefix === ''
          ? c
          : (() => {
              const notedBody =
                c.body_md === '' ? notePrefix : `${notePrefix}\n\n${c.body_md}`;
              return { ...c, body_md: notedBody, body_html: renderMarkdown(notedBody) };
            })();
      const inserted = insertComment(
        ndb,
        commentToInsert,
        primary,
        opts.actorUserId,
        now,
        summary.warnings,
      );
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
        skippedLinkTargets += skippedLinkManifestIds.length;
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
          markCommentUpdated(inserted.id);
        }
        // Постоянник — данные владельца-связи: совпавшее/восстановленное
        // ребро считается обновлённым (новая связь импорта — создание).
        if (
          primary.owner_type === 'link' &&
          (inserted.action === 'created' || inserted.action === 'updated')
        ) {
          markLinkUpdated(primary.owner_id);
        }
      } else {
        // Счётчик равен факту (норма 07f44e0b, доработка 12г): на повторном
        // импорте того же архива `INSERT OR IGNORE` строку не вставляет —
        // добавлений ноль, хотя запись обработана и привязки сверены.
        if (inserted.action === 'created') summary.chronological_comments_added += 1;
        if (inserted.action === 'updated') markCommentUpdated(inserted.id);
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
      const pvOutcome = insertPropertyValue(
        ndb,
        { ...pv, property_id: resolvedPropertyId },
        resolvedOwnerId,
        opts.actorUserId,
        now,
        summary.warnings,
      );
      summary.property_values_set += 1;
      // Значение свойства на ребре — данные владельца-связи: фактическое
      // добавление/изменение делает совпавшее ребро обновлённым (Q9).
      if (
        pv.owner_type === 'link' &&
        (pvOutcome === 'created' || pvOutcome === 'updated')
      ) {
        markLinkUpdated(resolvedOwnerId);
      }
    }

    // 8b. Публикации и полки (0.11.1, задача 950e0a59, требование de697045) --
    // Формат 1.2 добавляет секции publications/publication_order/
    // publication_exclusions/shelves/shelf_items. Манифест 1.1 их не несёт —
    // секции читаются как пустые (обратная совместимость). Публикации и полки
    // импортируются идемпотентным upsert по `id`; строки-детали получают
    // детерминированный id от естественного ключа и оживляют надгробие.
    const publicationIdRemap = new Map<string, string>();
    for (const p of manifest.publications ?? []) {
      const outcome = upsertPublication(ndb, p, opts.actorUserId, now, summary.warnings);
      publicationIdRemap.set(p.id, outcome.id);
      if (outcome.action === 'created') summary.publications_created = (summary.publications_created ?? 0) + 1;
      else summary.publications_updated = (summary.publications_updated ?? 0) + 1;
    }
    /** Элементы порядка, чей узел-ребро не подтверждён картой (9be614c4). */
    const unconfirmedOrder: Array<{
      publication_id: string;
      node_key: string;
      position: number;
    }> = [];
    for (const row of manifest.publication_order ?? []) {
      const actualPublicationId = publicationIdRemap.get(row.publication_id);
      if (actualPublicationId === undefined) continue;
      // `node_key` — либо id ребра вхождения (рёбра сохраняют id), либо id
      // мысли-корня (мысли при импорте получают новый id). Адрес ребра
      // подтверждается только картой подтверждённых рёбер: ребро могло не
      // создаться (коллизия id при legacy fail) — класть элемент на живое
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
      upsertPublicationOrder(
        ndb,
        { ...row, publication_id: actualPublicationId, node_key: nodeKey },
        opts.actorUserId,
        now,
      );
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
      const actualPublicationId = publicationIdRemap.get(row.publication_id);
      if (actualPublicationId === undefined) continue;
      // Исключение следует за мыслью и публикацией через remap импорта;
      // мысль, отсутствующая в срезе, не теряет строку — исключение остаётся
      // с исходным id.
      const thoughtId = thoughtIdRemap.get(row.thought_id) ?? row.thought_id;
      upsertPublicationExclusion(
        ndb,
        { ...row, publication_id: actualPublicationId },
        thoughtId,
        opts.actorUserId,
      );
    }
    const shelfIdRemap = new Map<string, string>();
    for (const row of manifest.shelves ?? []) {
      const outcome = upsertShelf(ndb, row, opts.actorUserId, now, summary.warnings);
      shelfIdRemap.set(row.id, outcome.id);
      if (outcome.action === 'created') summary.shelves_created = (summary.shelves_created ?? 0) + 1;
      else summary.shelves_updated = (summary.shelves_updated ?? 0) + 1;
    }
    for (const row of manifest.shelf_items ?? []) {
      // Состав полки имеет смысл, только когда есть и полка, и публикация;
      // обе адресуются фактическими id приёмника (слияние по названию).
      const actualShelfId = shelfIdRemap.get(row.shelf_id);
      const actualPublicationId = publicationIdRemap.get(row.publication_id);
      if (actualShelfId === undefined || actualPublicationId === undefined) continue;
      upsertShelfItem(ndb, {
        ...row,
        shelf_id: actualShelfId,
        publication_id: actualPublicationId,
      });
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
      const nowMs = Date.parse(now);
      for (const raw of manifest.attachments) {
        const a = normaliseAttachmentDefaults(raw, opts.actorUserId, now);
        // Q18: вложения у рёбер упразднены (ADR 45f3d9a4 v2, подтверждение
        // заказчика) — вложение при ребре манифеста не переносится, пропуск
        // адресуется машинным предупреждением (файл не пишется, владение не
        // создаётся).
        if (a.owner_type === 'link') {
          summary.warnings.push({
            code: 'link_attachment_skipped',
            entity_type: 'attachment',
            entity_id: a.id,
            details: { link_id: linkIdRemap.get(a.owner_id) ?? a.owner_id },
          });
          summary.attachments_skipped = (summary.attachments_skipped ?? 0) + 1;
          logger.warn(
            { att: a.id, link: a.owner_id },
            'import: link attachment skipped — attachments on links abolished',
          );
          continue;
        }
        // Владелец вложения: мысль и публикация резолвятся через remap импорта
        // (публикация могла совпасть по названию — фактический id приёмника).
        const resolvedOwnerId =
          a.owner_type === 'publication'
            ? publicationIdRemap.get(a.owner_id)
            : a.owner_type === 'thought'
              ? thoughtIdRemap.get(a.owner_id)
              : undefined;
        if (resolvedOwnerId === undefined) continue;
        let fileBuf: Buffer | undefined;
        if (a.kind === 'file') {
          fileBuf = a.file_path !== null ? attachments.get(a.file_path) : undefined;
          if (fileBuf === undefined) {
            summary.warnings.push({
              code: 'attachment_without_binary_skipped',
              entity_type: 'attachment',
              entity_id: a.id,
            });
            logger.warn({ att: a.id }, 'attachment binary missing in archive — skipping');
            continue;
          }
        }

        if (a.owner_type === 'thought') {
          // Q13: вложения мыслей сопоставляются по ID, затем по имени+размеру
          // (файловые) или адресу (ссылочные); совпавшие заменяются
          // метаданными и файлом из архива, при совпадении хеша файл
          // переиспользуется, прочие добавляются.
          const byId = readVisibleAttachment(ndb, a.id);
          if (byId !== undefined) {
            const fields = prepareAttachmentWriteFields(
              ndb,
              a,
              fileBuf,
              byId,
              attachDir,
              writtenAttachmentFiles,
            );
            if (attachmentFieldsDiffer(byId, fields)) {
              updateMergedAttachment(ndb, byId.id, fields, opts.actorUserId, nowMs);
              markAttachmentUpdated(byId.id);
            }
            insertAttachmentOwnership(
              ndb,
              { ...a, id: byId.id },
              resolvedOwnerId,
              opts.actorUserId,
            );
            summary.attachments_skipped = (summary.attachments_skipped ?? 0) + 1;
            continue;
          }
          // Надгробие собственной строки слоя по id — оживает данными архива.
          const ownRow = ndb
            .prepare(
              `SELECT ${VISIBLE_ATTACHMENT_COLUMNS} FROM attachments -- layers:physical-read
                WHERE id = ? AND layer_id = ? AND deleted = 1 LIMIT 1`,
            )
            .get(a.id, ndb.layerId) as VisibleAttachmentRow | undefined;
          if (ownRow !== undefined) {
            const fields = prepareAttachmentWriteFields(
              ndb,
              a,
              fileBuf,
              ownRow,
              attachDir,
              writtenAttachmentFiles,
            );
            if (
              restoreOwnAttachmentTombstone(
                ndb,
                a,
                resolvedOwnerId,
                fields,
                opts.actorUserId,
                nowMs,
              )
            ) {
              summary.warnings.push({
                code: 'id_tombstone_restored',
                entity_type: 'attachment',
                entity_id: a.id,
              });
              attachmentIdRemap.set(a.id, a.id);
              markAttachmentUpdated(a.id);
              insertAttachmentOwnership(ndb, a, resolvedOwnerId, opts.actorUserId);
              summary.attachments_imported += 1;
              continue;
            }
          }
          const natural = findNaturalThoughtAttachment(
            ndb,
            resolvedOwnerId,
            a,
            a.kind === 'file' ? (a.file_size ?? fileBuf?.length ?? null) : a.file_size,
          );
          if (natural !== undefined) {
            attachmentIdRemap.set(a.id, natural.id);
            const fields = prepareAttachmentWriteFields(
              ndb,
              a,
              fileBuf,
              natural,
              attachDir,
              writtenAttachmentFiles,
            );
            if (attachmentFieldsDiffer(natural, fields)) {
              updateMergedAttachment(ndb, natural.id, fields, opts.actorUserId, nowMs);
              markAttachmentUpdated(natural.id);
            }
            insertAttachmentOwnership(
              ndb,
              { ...a, id: natural.id },
              resolvedOwnerId,
              opts.actorUserId,
            );
            summary.attachments_skipped = (summary.attachments_skipped ?? 0) + 1;
            continue;
          }
          const fields = prepareAttachmentWriteFields(
            ndb,
            a,
            fileBuf,
            undefined,
            attachDir,
            writtenAttachmentFiles,
          );
          insertThoughtAttachmentRow(ndb, a, resolvedOwnerId, fields, opts.actorUserId, nowMs);
          insertAttachmentOwnership(ndb, a, resolvedOwnerId, opts.actorUserId);
          attachmentIdRemap.set(a.id, a.id);
          createdAttachmentIds.push(a.id);
          summary.attachments_imported += 1;
          continue;
        }

        // Вложения публикаций (обложки): прежний путь без слияния по имени;
        // владелец — фактический id публикации приёмника (Q15).
        if (attachmentRowExists(ndb, a.id)) {
          insertAttachmentOwnership(ndb, a, resolvedOwnerId, opts.actorUserId);
          summary.attachments_skipped = (summary.attachments_skipped ?? 0) + 1;
          continue;
        }
        if (a.kind === 'file' && a.file_path !== null) {
          const buf = fileBuf;
          if (buf === undefined) continue;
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

      // Вложения, слияние по имени/адресу которых переназначило фактический
      // id строки, должны вести мысль-иконку на живое вложение.
      for (const t of manifest.thoughts) {
        if (t.icon_attachment_id === null || t.icon_attachment_id === undefined) continue;
        const actualAttachmentId = attachmentIdRemap.get(t.icon_attachment_id);
        if (
          actualAttachmentId === undefined ||
          actualAttachmentId === t.icon_attachment_id
        ) {
          continue;
        }
        const resolvedThoughtId = thoughtIdRemap.get(t.id);
        if (resolvedThoughtId === undefined) continue;
        materializeShadow(ndb, 'thoughts', resolvedThoughtId);
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(actualAttachmentId, resolvedThoughtId, ndb.layerId);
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
            markLinkCreated(linkId);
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
      updatedLinkIds,
      updatedThoughtIds,
      updatedCommentIds,
      createdAttachmentIds,
      updatedAttachmentIds,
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
