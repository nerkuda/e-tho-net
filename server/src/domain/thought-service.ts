/**
 * Thought domain service (task C3, docs/03-server-api.md §6).
 *
 * All functions operate against an open {@link NetworkDb} for a single network
 * and run their writes inside a transaction. Concurrency control is optimistic:
 * mutating calls accept an optional `expectedVersion` and reject with
 * {@link EtnError} `VERSION_CONFLICT` (409) when it does not match the row's
 * current `version` (the `If-Match` contract of docs/03-server-api.md §1).
 *
 * Booleans map to INTEGER 0/1 at the SQLite boundary; the public surface always
 * returns real booleans via {@link rowToThought}.
 *
 * Deduplication is deliberately **not** performed here — it is a UI concern
 * (docs/03-server-api.md §6.3). This service persists exactly what the caller
 * hands it.
 */

import { randomUUID } from 'node:crypto';

import {
  EtnError,
  FOCUS_DIRS,
  SORT_KINDS,
  SORT_ORDERS,
  THOUGHT_RESOLVE_MAX_IDS,
  THOUGHT_TITLE_MAX,
  type FocusDir,
  type FocusNeighbor,
  type FocusResponse,
  type IconKind,
  type Link,
  type LinkTypeFilterInput,
  type ResolveResult,
  type SortKind,
  type SortOrder,
  type Thought,
  type ThoughtCreateInput,
  type ThoughtDeletionCheckResult,
  type ThoughtRef,
  type ThoughtUpdateInput,
} from '@etn/shared';

import {
  activeEditDate,
  assertMetadataDatesOrder,
  creationHistoryMoment,
  editHistoryMoment,
  ownerHistoryMoment,
  resolveEditDate,
  resolveMetadataDates,
  withEditDate,
} from './history-date.js';

import type { NetworkDb } from '../db/network-db.js';
import { deleteRowLayered, isBaseContext, materializeShadow } from '../db/layer-write.js';
import { createComment, getPermanentFull } from './comment-service.js';
import { createBodyExpander } from './transclusion-service.js';
import { listThoughtHoldingLayers } from './holding-layers.js';
import {
  enforceThoughtDeletionCascadeLocks,
  purgeThoughtDeletionDependants,
  tombstoneThoughtDeletionDependants,
  type DeletedAttachmentSnapshot,
} from './owner-cleanup.js';
import {
  countThoughtRefUsages,
  filterApplicableLinkDefaultSources,
  filterApplicableLinkDefaultTargets,
  getPropertyValuesResolved,
  linkPropertySideFromConfig,
  listEffectiveTypeProperties,
  setLinkPropertySourcesForTarget,
  setPropertyValueById,
} from './property-service.js';
import { assertThoughtTypeAssignable, getThoughtType } from './thought-type-service.js';
import { assertIconColor } from './icon-view.js';
import { linkTypeFilterClause } from './type-hierarchy.js';
import { resolveThoughtId } from './thought-id.js';
import { rowToThoughtRef } from './thought-ref.js';

import { getAttachment, hasOwnership } from './attachment-service.js';
import {
  createLink,
  deleteLink,
  getEdgesAmong,
  getLinkDirections,
  incomingLinksOf,
  toFocusEdge,
} from './link-service.js';
import { enforceLinkLock, enforceLock } from './lock-service.js';
import { getThoughtMeta } from './thought-meta.js';
import {
  FONT_BOLD_BIT,
  FONT_ITALIC_BIT,
  FONT_STRIKE_BIT,
  FONT_UNDERLINE_BIT,
  readFont,
} from './font-style.js';

// ---------------------------------------------------------------------------
// Row shapes & conversion
// ---------------------------------------------------------------------------

/** Raw `thoughts` row (INTEGER booleans, string dates). */
interface ThoughtRow {
  id: string;
  title: string;
  title_norm: string;
  type_id: string | null;
  icon: string | null;
  icon_kind: string;
  icon_attachment_id: string | null;
  /** HEX-цвет символа иконки (0.12.1, задача 4105bd6a). */
  icon_color: string | null;
  active: number;
  is_protected: number;
  is_root: number;
  marked_for_deletion: number;
  marked_for_deletion_at: string | null;
  marked_for_deletion_by: string | null;
  fg_color: string | null;
  bg_color: string | null;
  font_bold: number;
  font_italic: number;
  font_underline: number;
  font_strike: number;
  /** Bitmap of manual font_* fields (02-data-model.md §3.1.1). */
  font_manual: number;
  version: number;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  /** Unix-миллисекунды создания (02-data-model.md §3.1, требование e6d4165e). */
  created_at_ms: number;
  /** Unix-миллисекунды последнего изменения. */
  updated_at_ms: number;
}

/** A `thoughts` row joined with a link for neighbour listings. */
interface NeighborRow {
  id: string;
  title: string;
  type_id: string | null;
  icon: string | null;
  /** HEX-цвет символа иконки соседа (задача 4105bd6a). */
  icon_color: string | null;
  active: number;
  link_id: string;
  link_type_id: string | null;
  link_active: number;
  /** 1 when the incident link is marked for deletion (trash, S13). */
  link_marked_for_deletion: number;
  /**
   * Populated only when the query opted into the manual-position join
   * (`useManualJoin`, see `buildNeighborsQuery`). `number` for an entry
   * found in `user_focus_order`, otherwise `null`.
   */
  manual_position?: number | null;
}

/** Convert a raw row + synonyms into a {@link Thought}. */
function rowToThought(row: ThoughtRow, synonyms: string[]): Thought {
  const fm = row.font_manual;
  return {
    id: row.id,
    title: row.title,
    type_id: row.type_id,
    icon: row.icon,
    icon_kind: row.icon_kind as IconKind,
    icon_attachment_id: row.icon_attachment_id,
    icon_color: row.icon_color,
    active: row.active === 1,
    is_protected: row.is_protected === 1,
    is_root: row.is_root === 1,
    marked_for_deletion: row.marked_for_deletion === 1,
    marked_for_deletion_at: row.marked_for_deletion_at,
    marked_for_deletion_by: row.marked_for_deletion_by,
    fg_color: row.fg_color,
    bg_color: row.bg_color,
    font_bold: readFont(fm, FONT_BOLD_BIT, row.font_bold),
    font_italic: readFont(fm, FONT_ITALIC_BIT, row.font_italic),
    font_underline: readFont(fm, FONT_UNDERLINE_BIT, row.font_underline),
    font_strike: readFont(fm, FONT_STRIKE_BIT, row.font_strike),
    synonyms,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/**
 * Канон отображения мысли вынесен в нейтральный `thought-ref.ts` (0.15.4, задача
 * 6af1be50): резолвер привязок импортирует только его, а не весь сервис мыслей.
 * Реэкспорт сохраняет прежние точки импорта.
 */
export { REF_COLUMNS, rowToThoughtRef } from './thought-ref.js';

/** Convert a raw neighbour row into a {@link FocusNeighbor}. */
function rowToNeighbor(row: NeighborRow): FocusNeighbor {
  return {
    id: row.id,
    title: row.title,
    type_id: row.type_id,
    icon: row.icon,
    icon_color: row.icon_color,
    active: row.active === 1,
    link_id: row.link_id,
    link_type_id: row.link_type_id,
    link_active: row.link_active === 1,
    // Trash flag of the incident link (ошибка 355319d4): a marked link stays
    // physically alive and is still listed as a neighbour — the client must
    // show it marked, not hide it (symmetry with a marked thought).
    link_marked_for_deletion: row.link_marked_for_deletion === 1,
    // Placeholder; the CALLER overwrites these from `getLinkDirections`:
    // `focus()` for the canvas zones, `annotateNeighborDirections` — for the
    // MCP `etn.thoughts.neighbors` page, the REST neighbours route and the
    // neighbours resource (аудит 12.12.2026: REST/ресурс отдавали константу
    // `false`). `getNeighbors` itself has no cheap way to compute them.
    has_incoming: false,
    has_outgoing: false,
    // Only set when the query joined `user_focus_order`; otherwise undefined
    // and surfaced as `null` (no position known, indicator hidden).
    manual_position: row.manual_position ?? null,
  };
}

/**
 * Проставляет реальные `has_incoming`/`has_outgoing` странице соседей.
 *
 * `rowToNeighbor` отдаёт эти поля плейсхолдерами `false`: у `getNeighbors`
 * нет дешёвого способа посчитать направления без второго запроса. Ошибка
 * 251a5c8b (аудит 12.12.2026): MCP-фасад пересчитывал флаги, а REST-маршрут
 * и ресурс `etn.thought.neighbors` отдавали константу — клиент/агент видел
 * неверную закраску эллипсов. Единый источник — доменный `getLinkDirections`
 * (те же `link_filter` и видимость корзины, что у раскрытия соседей).
 */
export function annotateNeighborDirections(
  ndb: NetworkDb,
  rows: readonly FocusNeighbor[],
  linkFilter?: LinkTypeFilterInput,
  showTrash = true,
): FocusNeighbor[] {
  if (rows.length === 0) return [];
  const directions = getLinkDirections(
    ndb,
    rows.map((row) => row.id),
    linkFilter,
    showTrash,
  );
  return rows.map((row) => {
    const flags = directions.get(row.id);
    return {
      ...row,
      has_incoming: flags?.has_in ?? false,
      has_outgoing: flags?.has_out ?? false,
    };
  });
}

// ---------------------------------------------------------------------------
// Validation & normalisation helpers
// ---------------------------------------------------------------------------

/**
 * Normalise a title or synonym for search and dedup comparison:
 * NFC normalisation, trim, lowercase (docs/02-data-model.md §3.1).
 */
export function normalizeTitle(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

/**
 * Validate and clean a thought title. Rejects empty/over-long titles with
 * `VALIDATION_ERROR` (docs/02-data-model.md §3.1, §8 open question: the length
 * cap is enforced by the application, not by a CHECK constraint).
 */
function validateTitle(title: unknown): string {
  if (typeof title !== 'string') {
    throw new EtnError('VALIDATION_ERROR', 'title must be a non-empty string');
  }
  const trimmed = title.trim();
  if (trimmed === '') {
    throw new EtnError('VALIDATION_ERROR', 'title must not be empty');
  }
  // Count code points (not UTF-16 units) so emoji/CJK are measured correctly.
  if ([...trimmed].length > THOUGHT_TITLE_MAX) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `title must be at most ${THOUGHT_TITLE_MAX} characters`,
      { field: 'title', limit: THOUGHT_TITLE_MAX },
    );
  }
  return trimmed;
}

/** Accepted synonym input shape: an array of strings or a single comma-separated string. */
export type SynonymInput = string[] | string | undefined;

/**
 * Parse synonym input into a clean array of display forms.
 *
 * Accepts either an array (`["a", "b"]`) or a comma-separated string
 * (`"a, b ,c"`). Entries are trimmed and empties/duplicates (by normalised
 * form) removed, so the result is a stable list of unique synonyms.
 */
export function parseSynonyms(input: SynonymInput): string[] {
  const raw: string[] = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed === '') continue;
    const norm = normalizeTitle(trimmed);
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

/**
 * Replace a thought's synonyms atomically in the connection's layer context
 * (S4). Caller is responsible for the surrounding transaction (so a
 * title+synonym update commits together).
 *
 * The previously visible rows are removed first — physically in the base
 * layer (former replace semantics), as tombstones in a working layer
 * (13-layers.md §5.2) — and the new set is inserted with the connection's
 * `layer_id`. The `ON CONFLICT … DO UPDATE` wakes a same-norm tombstone of the
 * same layer back up instead of silently dropping the row.
 */
function setSynonyms(ndb: NetworkDb, thoughtId: string, synonyms: string[]): void {
  // S6 (02-data-model.md §3.11): the names index text of a thought row is
  // `title + synonyms of the SAME layer`, rebuilt by triggers keyed to the
  // thought row of that layer. In a working layer the thought shadow must
  // exist BEFORE the synonym rows move into it — otherwise the triggers
  // rebuild nothing and the index keeps serving the ancestor's stale text
  // (a removed synonym keeps matching, a added one is never found).
  materializeShadow(ndb, 'thoughts', thoughtId);
  const oldIds = (
    ndb.prepare('SELECT id FROM thought_synonyms_v WHERE thought_id = ?').all(thoughtId) as {
      id: string;
    }[]
  ).map((row) => row.id);
  for (const rowId of oldIds) {
    deleteRowLayered(ndb, 'thought_synonyms', rowId);
  }
  if (synonyms.length === 0) return;
  const stmt = ndb.prepare(
    `INSERT INTO thought_synonyms (thought_id, synonym, synonym_norm, layer_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (thought_id, synonym_norm, layer_id) DO UPDATE SET
       deleted = 0, synonym = excluded.synonym`,
  );
  for (const synonym of synonyms) {
    stmt.run(thoughtId, synonym, normalizeTitle(synonym), ndb.layerId);
  }
}

/** Read the ordered display forms of a thought's synonyms. */
function readSynonyms(ndb: NetworkDb, thoughtId: string): string[] {
  const rows = ndb
    .prepare('SELECT synonym FROM thought_synonyms_v WHERE thought_id = ? ORDER BY synonym')
    .all(thoughtId) as { synonym: string }[];
  return rows.map((r) => r.synonym);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/**
 * Return a thought with its synonyms, or `null` when not found.
 */
export function getThought(ndb: NetworkDb, id: string): Thought | null {
  // Короткая форма id (hex-префикс UUID) резолвится в полный id — ошибка
  // d8893a1f. Неоднозначный префикс даёт VALIDATION_ERROR со списком кандидатов;
  // неизвестный — тот же `null`, что и раньше.
  const resolved = resolveThoughtId(ndb, id);
  if (resolved === null) {
    return null;
  }
  const row = ndb.prepare('SELECT * FROM thoughts_v WHERE id = ? LIMIT 1').get(resolved) as
    ThoughtRow | undefined;
  if (!row) {
    return null;
  }
  return rowToThought(row, readSynonyms(ndb, resolved));
}

/**
 * Return a thought or throw `NOT_FOUND` (404). Convenience wrapper for handlers
 * that need the entity to exist.
 */
export function getThoughtOrThrow(ndb: NetworkDb, id: string): Thought {
  const thought = getThought(ndb, id);
  if (!thought) {
    throw new EtnError('NOT_FOUND', `thought ${id} not found`, { entity: 'thought', id });
  }
  return thought;
}

/**
 * Id защищённой HOME-мысли сети (`is_root = 1`), или `null`, когда её нет.
 * Вынесено из MCP-фасада (ADR 8c93f03a): импорт `.etnx` подвешивает корневые
 * мысли к HOME, когда `parent_thought_id` не задан.
 *
 * Определение переехало в `network-structure-service.ts` (задача 31d66cd6):
 * HOME ищет и `etn.networks.structure`, и fallback открепления комментария
 * (`comment-service.ts` переиспользует помощник вместо повторного запроса).
 * Определение в том модуле разрывает цикл `thought-service ↔ comment-service`;
 * путь импорта `getHomeThoughtId` из `thought-service` сохранён для прежних
 * вызывающих (`.etnx`-импорт).
 */
export { getHomeThoughtId } from './network-structure-service.js';

/**
 * Resolve up to {@link THOUGHT_RESOLVE_MAX_IDS} thought ids into lightweight
 * {@link ThoughtRef} metadata (docs/03-server-api.md §6.9). Unknown ids are
 * silently dropped. Used by the client for focus history and mentions where the
 * full entity is unnecessary.
 */
export function resolveThoughts(ndb: NetworkDb, ids: string[]): ThoughtRef[] {
  return resolveThoughtRefsInternal(ndb, ids, THOUGHT_RESOLVE_MAX_IDS);
}

/**
 * Лёгкий resolve БЕЗ лимита `THOUGHT_RESOLVE_MAX_IDS` — для уже собранного
 * обхода `etn.thoughts.neighbors` при `depth > 1` (ошибка 251a5c8b, аудит
 * 12.12.2026). `traverse` может вернуть до `max_nodes_per_subgraph` (500) id;
 * капнутый `resolveThoughts` молча оставлял в `thoughts` 100 записей при 500
 * в `ids` и `truncated: false` — агент терял узлы без сигнала.
 *
 * Не публичный REST/MCP-контракт: `POST /thoughts/resolve` по-прежнему
 * ограничен 100 id (`resolveThoughts`).
 */
export function resolveThoughtsUncapped(ndb: NetworkDb, ids: string[]): ThoughtRef[] {
  return resolveThoughtRefsInternal(ndb, ids, null);
}

function resolveThoughtRefsInternal(
  ndb: NetworkDb,
  ids: string[],
  cap: number | null,
): ThoughtRef[] {
  // Короткие id (ошибка d8893a1f) резолвятся в полные; неизвестные — отсеиваются.
  const resolved = new Set<string>();
  for (const id of ids) {
    const full = resolveThoughtId(ndb, id);
    if (full !== null) resolved.add(full);
  }
  const unique = [...resolved];
  if (unique.length === 0) return [];
  // REST/MCP `resolve` держит контрактный кап; внутренний обход — без него.
  const selected = cap === null ? unique : unique.slice(0, cap);
  const placeholders = selected.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT id, title, type_id, icon, icon_kind, icon_attachment_id, icon_color, active,
              marked_for_deletion,
              fg_color, bg_color,
              font_bold, font_italic, font_underline, font_strike, font_manual
       FROM thoughts_v WHERE id IN (${placeholders})`,
    )
    .all(...selected) as Array<{
    id: string;
    title: string;
    type_id: string | null;
    icon: string | null;
    icon_kind: string;
    icon_attachment_id: string | null;
    icon_color: string | null;
    active: number;
    marked_for_deletion: number;
    fg_color: string | null;
    bg_color: string | null;
    font_bold: number;
    font_italic: number;
    font_underline: number;
    font_strike: number;
    font_manual: number;
  }>;
  return rows.map(rowToThoughtRef);
}

/**
 * Пакетное чтение мыслей по списку id в форме «карточки» (задача 6d45ab37,
 * спека операции 85b94925 — `etn.thoughts.resolve` MCP-фасада):
 * возвращает полные мысли в порядке первого появления id в запросе плюс
 * список id, которых в сети нет. Дубли в `ids` схлопываются до первого
 * вхождения.
 *
 * На одну мысль:
 *  * `synonyms` — из `thought_synonyms_v`;
 *  * `properties` — значения свойств, помеченные `outside_type`,
 *    в форме `etn.thoughts.get` (используется общий с `etn.thoughts.get`
 *    сервис `getPropertyValuesResolved`);
 *  * `meta` — счётчики и профиль связей (используется общий
 *    `getThoughtMeta`; `fullPermanent` НЕ выставляется, а `permanent`
 *    обнуляется — текст постоянного комментария едет ровно один раз, в
 *    `comment_preview`; ошибка 29def270). Полный `meta.permanent` для одной
 *    мысли — через `etn.thoughts.get`.
 *
 * В отличие от `etn.thoughts.get`, эта функция НЕ применяет проекцию `view`:
 * MCP-фасад сам сериализует карточку (`projectCardThought`, а в `compact` —
 * `toCompactCardProperties`/`toCompactThoughtMeta`), сохраняя
 * единый формат ответа. Поэтому возвращаются «сырые» поля мысли в полной
 * форме, а view-проекция остаётся на стороне фасада (как в
 * `subgraph`/`neighbors`).
 *
 * Лимит на размер пачки: `THOUGHT_RESOLVE_MAX_IDS` (100) — совпадает с лёгкой
 * `resolveThoughts` и с лимитом `thought_ids` в MCP-фасаде и REST
 * `POST /thoughts/resolve`.
 */
export function getThoughtsByIdsResolved(
  ndb: NetworkDb,
  ids: string[],
): ResolveResult {
  // Дедуп в порядке первого появления. Короткие id (ошибка d8893a1f)
  // резолвятся в полные; неразрешимый префикс (нет совпадений ИЛИ
  // неоднозначный) уходит в `missing` — пакетное чтение не должно падать
  // целиком из-за одного id (ошибка 8f42dbf3).
  const unique: string[] = [];
  const seen = new Set<string>();
  const unresolved: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || id === '') continue;
    let full: string | null;
    try {
      full = resolveThoughtId(ndb, id);
    } catch (err) {
      if (!(err instanceof EtnError)) throw err;
      if (!seen.has(id)) {
        seen.add(id);
        unresolved.push(id);
      }
      continue;
    }
    if (full === null) {
      if (!seen.has(id)) {
        seen.add(id);
        unresolved.push(id);
      }
      continue;
    }
    if (seen.has(full)) continue;
    seen.add(full);
    unique.push(full);
  }
  if (unique.length === 0) {
    return { items: [], missing: unresolved };
  }
  const capped = unique.slice(0, THOUGHT_RESOLVE_MAX_IDS);
  const placeholders = capped.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT id, title, type_id, icon, icon_kind, icon_attachment_id, icon_color, active,
              marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
              fg_color, bg_color,
              font_bold, font_italic, font_underline, font_strike, font_manual,
              version, created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms
       FROM thoughts_v WHERE id IN (${placeholders})`,
    )
    .all(...capped) as Array<{
    id: string;
    title: string;
    type_id: string | null;
    icon: string | null;
    icon_kind: string;
    icon_attachment_id: string | null;
    icon_color: string | null;
    active: number;
    marked_for_deletion: number;
    marked_for_deletion_at: string | null;
    marked_for_deletion_by: string | null;
    fg_color: string | null;
    bg_color: string | null;
    font_bold: number;
    font_italic: number;
    font_underline: number;
    font_strike: number;
    font_manual: number;
    version: number;
    created_at: string;
    updated_at: string;
    created_by: string;
    updated_by: string;
    created_at_ms: number;
    updated_at_ms: number;
  }>;
  const foundIds = new Set(rows.map((r) => r.id));
  // missing — в порядке первого появления в запросе (плюс неразрешённые
  // короткие префиксы, которых нет в сети).
  const missing = [...capped.filter((id) => !foundIds.has(id)), ...unresolved];
  // items — в порядке первого появления в запросе: идём по `capped`,
  // отбираем строки, которые попали в выборку, и собираем в правильном порядке.
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const items = capped
    .map((id) => rowById.get(id))
    .filter((r): r is (typeof rows)[number] => r !== undefined)
    .map((row) => rowToCard(ndb, row));
  return { items, missing };
}

/**
 * Пакетное чтение полных мыслей по списку id — один SELECT + один запрос
 * синонимов вместо N вызовов `getThoughtOrThrow` (аудит 12.12.2026: N+1
 * гидратация узлов `etn.thoughts.subgraph`, до `max_nodes_per_subgraph`).
 *
 * В отличие от `resolveThoughts`/`getThoughtsByIdsResolved` лимит
 * `THOUGHT_RESOLVE_MAX_IDS` не применяется: это внутренний помощник для уже
 * собранного обхода, и молчаливое усечение исказило бы `nodes` относительно
 * `edges`. Порядок — первый вход, дубли схлопываются. Неизвестный id —
 * `NOT_FOUND`, как у `getThoughtOrThrow`: вызывающий не должен получить молча
 * укороченный список.
 */
export function getThoughtsByIds(ndb: NetworkDb, ids: string[]): Thought[] {
  if (ids.length === 0) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const full = resolveThoughtId(ndb, id);
    if (full === null) {
      throw new EtnError('NOT_FOUND', `thought ${id} not found`, { entity: 'thought', id });
    }
    if (seen.has(full)) continue;
    seen.add(full);
    unique.push(full);
  }
  const placeholders = unique.map(() => '?').join(',');
  const rows = ndb
    .prepare(`SELECT * FROM thoughts_v WHERE id IN (${placeholders})`)
    .all(...unique) as ThoughtRow[];
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const synonymsById = new Map<string, string[]>();
  const synonymRows = ndb
    .prepare(
      `SELECT thought_id, synonym FROM thought_synonyms_v
        WHERE thought_id IN (${placeholders}) ORDER BY synonym`,
    )
    .all(...unique) as Array<{ thought_id: string; synonym: string }>;
  for (const row of synonymRows) {
    const list = synonymsById.get(row.thought_id);
    if (list === undefined) synonymsById.set(row.thought_id, [row.synonym]);
    else list.push(row.synonym);
  }
  return unique.map((id) => {
    const row = rowById.get(id);
    if (row === undefined) {
      throw new EtnError('NOT_FOUND', `thought ${id} not found`, { entity: 'thought', id });
    }
    return rowToThought(row, synonymsById.get(id) ?? []);
  });
}

/** Convert one `thoughts_v` row from `getThoughtsByIdsResolved` into a {@link ResolveResult}'s item. */
function rowToCard(
  ndb: NetworkDb,
  row: Parameters<typeof getThoughtsByIdsResolved>[1] extends never[] ? never : {
    id: string;
    title: string;
    type_id: string | null;
    icon: string | null;
    icon_kind: string;
    icon_attachment_id: string | null;
    icon_color: string | null;
    active: number;
    marked_for_deletion: number;
    marked_for_deletion_at: string | null;
    marked_for_deletion_by: string | null;
    fg_color: string | null;
    bg_color: string | null;
    font_bold: number;
    font_italic: number;
    font_underline: number;
    font_strike: number;
    font_manual: number;
    version: number;
    created_at: string;
    updated_at: string;
    created_by: string;
    updated_by: string;
    created_at_ms: number;
    updated_at_ms: number;
  },
): import('@etn/shared').ThoughtCard {
  const fm = row.font_manual;
  const synonyms = readSynonyms(ndb, row.id);
  const thought: import('@etn/shared').Thought = {
    id: row.id,
    title: row.title,
    type_id: row.type_id,
    icon: row.icon,
    icon_kind: row.icon_kind as IconKind,
    icon_attachment_id: row.icon_attachment_id,
    icon_color: row.icon_color,
    active: row.active === 1,
    is_protected: false,
    is_root: false,
    marked_for_deletion: row.marked_for_deletion === 1,
    marked_for_deletion_at: row.marked_for_deletion_at,
    marked_for_deletion_by: row.marked_for_deletion_by,
    fg_color: row.fg_color,
    bg_color: row.bg_color,
    font_bold: readFont(fm, FONT_BOLD_BIT, row.font_bold),
    font_italic: readFont(fm, FONT_ITALIC_BIT, row.font_italic),
    font_underline: readFont(fm, FONT_UNDERLINE_BIT, row.font_underline),
    font_strike: readFont(fm, FONT_STRIKE_BIT, row.font_strike),
    synonyms,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
  // Type catalogue form (N6): only the type actually assigned.
  // Lazy import to avoid a circular: mcp.ts pulls thought types, but this
  // domain file must not depend on the MCP facade.
  const type = row.type_id === null
    ? null
    : withSanitizedIconLite(ndb, row.type_id);
  return {
    id: thought.id,
    title: thought.title,
    type_id: thought.type_id,
    icon: thought.icon,
    icon_kind: thought.icon_kind,
    icon_attachment_id: thought.icon_attachment_id,
    icon_color: thought.icon_color,
    active: thought.active,
    marked_for_deletion: thought.marked_for_deletion,
    fg_color: thought.fg_color,
    bg_color: thought.bg_color,
    font_bold: thought.font_bold,
    font_italic: thought.font_italic,
    font_underline: thought.font_underline,
    font_strike: thought.font_strike,
    synonyms: thought.synonyms,
    version: thought.version,
    created_at: thought.created_at,
    updated_at: thought.updated_at,
    type,
    properties: getPropertyValuesResolved(ndb, 'thought', thought.id),
    // Ошибка 29def270: текст постоянного комментария отдаётся в карточке resolve
    // ровно один раз — в `comment_preview` (полный, `getPermanentFull`). Дубль
    // в `meta.permanent` (preview-форма) не нужен: два экземпляра одного текста
    // на карточку — двойная плата токенами. Полный `meta.permanent` без обрезки
    // остаётся прерогативой точечного `etn.thoughts.get`.
    meta: { ...getThoughtMeta(ndb, thought.id), permanent: null },
    // MCP-выдача `etn.thoughts.resolve` (единственный вызывающий этой функции)
    // отдаёт текст с развёрнутыми трансклюзиями (ТП2, задача bcfc7eb7).
    comment_preview: getPermanentFull(ndb, 'thought', thought.id, createBodyExpander(ndb)),
  };
}

/**
 * Локальная обёртка над `getThoughtType` для безопасного резолва одной записи
 * каталога типов мыслей (`ThoughtTypeRef`-форма). Не вытаскиваем весь
 * `thoughtTypeCatalog` ради одной строки — идём через `getThoughtType` и
 * перекладываем в каталожную форму вручную (icon санитайзим на границе MCP,
 * здесь же возвращаем сырой emoji).
 */
function withSanitizedIconLite(
  ndb: NetworkDb,
  typeId: string,
): import('@etn/shared').ThoughtTypeRef {
  const t = getThoughtType(ndb, typeId);
  if (t === null) {
    // Тип удалили между чтением мысли и резолвом — отдаём минимальную форму
    // со ссылкой на отсутствующий id, чтобы агент увидел несоответствие.
    return {
      id: typeId,
      name: '',
      parent_id: null,
      is_root: false,
      description: null,
      icon: null,
    };
  }
  return {
    id: t.id,
    name: t.name,
    parent_id: t.parent_id,
    is_root: t.is_root,
    description: t.description,
    icon: t.icon,
  };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * Inline link creation used by {@link createThought} to attach a parent or
 * child link in the same transaction as the new thought. The standalone link
 * CRUD lives in `link-service.ts` (task C4); this helper keeps the create flow
 * atomic without introducing a cross-module dependency in the commit order.
 *
 * Throws `NOT_FOUND` if the target thought is unknown and `DUPLICATE` if an
 * equivalent link already exists.
 */
function createLinkForNewThought(
  ndb: NetworkDb,
  newThoughtId: string,
  createLink: NonNullable<ThoughtCreateInput['create_link']>,
  actorUserId: string,
  createdNow: string,
  createdNowMs: number,
  now: string,
  nowMs: number,
): void {
  const targetId = createLink.target_thought_id;
  // The new thought has a fresh UUID, so it can never equal an existing target;
  // guard anyway in case of a future caller passing a pre-existing id.
  if (targetId === newThoughtId) {
    throw new EtnError('VALIDATION_ERROR', 'a thought cannot link to itself');
  }
  const exists = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(targetId);
  if (!exists) {
    throw new EtnError('NOT_FOUND', `target thought ${targetId} not found`, {
      entity: 'thought',
      id: targetId,
    });
  }
  // parent: target sources a link to the new thought (new thought hangs
  // under target). child: the new thought sources a link to target (new
  // thought becomes target's parent). Unified with the MCP `link.direction`
  // semantics (docs/03-server-api.md §6.3, docs/05-mcp-server.md §5.2).
  const [sourceId, linkTargetId] =
    createLink.direction === 'parent' ? [targetId, newThoughtId] : [newThoughtId, targetId];
  // Захват любого конца (в т.ч. существующей цели-родителя) запрещает
  // создание ребра к ней (f8d55c19: «и связей с захваченной мыслью»).
  enforceLinkLock(ndb, null, actorUserId, [sourceId, linkTargetId]);
  const typeId = createLink.type_id ?? null;
  // Duplicate guard, NULL-safe on both sides (UNIQUE treats NULL as distinct).
  const dup = ndb
    .prepare(
      'SELECT 1 FROM links_v WHERE source_id = ? AND target_id = ? AND ifnull(type_id, ?) = ? LIMIT 1',
    )
    .get(sourceId, linkTargetId, '\u0000', typeId ?? '\u0000');
  if (dup) {
    throw new EtnError('DUPLICATE', 'an equivalent link already exists', {
      source_id: sourceId,
      target_id: linkTargetId,
      type_id: typeId,
    });
  }
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, type_id, active, version,
                          created_at, updated_at, created_by, updated_by,
                          created_at_ms, updated_at_ms,
                          content_changed_at, actuality_changed_at)
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      ndb.layerId,
      sourceId,
      linkTargetId,
      typeId,
      createdNow,
      now,
      actorUserId,
      actorUserId,
      createdNowMs,
      nowMs,
      createdNow,
      createdNow,
    );
}

/**
 * Перемещение мысли в иерархии (ошибка d9ba9e68, 0.15.4): после операции у
 * мысли ровно один СТРУКТУРНЫЙ (нетипизированный) родитель — `parentId`.
 *
 * Прежние нетипизированные входящие рёбра снимаются; типизированные связи не
 * затрагиваются — их снял бы только групповой `set_only_parents` (§6.6), а
 * «перемещение» не должно рвать «используется в»/«зависит от». Рёбра, уже
 * помеченные на удаление, остаются в корзине: иерархия их не считает.
 *
 * Возвращает снятые и созданное рёбра — фасад строит из них события
 * `link.deleted`/`link.created` и журнал активности.
 */
function replaceStructuralParent(
  ndb: NetworkDb,
  thoughtId: string,
  parentId: string,
  actorUserId: string,
): { removed: Link[]; created: Link | null; deletedAttachments: DeletedAttachmentSnapshot[] } {
  if (parentId === thoughtId) {
    throw new EtnError('VALIDATION_ERROR', 'a thought cannot be its own parent', {
      field: 'parent_id',
      id: thoughtId,
    });
  }
  const exists = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(parentId);
  if (!exists) {
    throw new EtnError('NOT_FOUND', `parent thought ${parentId} not found`, {
      entity: 'thought',
      id: parentId,
    });
  }
  const removed: Link[] = [];
  const deletedAttachments: DeletedAttachmentSnapshot[] = [];
  let kept = false;
  for (const link of incomingLinksOf(ndb, thoughtId)) {
    if (link.type_id !== null || link.marked_for_deletion) continue;
    if (link.source_id === parentId) {
      kept = true;
      continue;
    }
    deletedAttachments.push(...deleteLink(ndb, link.id, undefined, actorUserId));
    removed.push(link);
  }
  const created = kept
    ? null
    : createLink(ndb, { source_id: parentId, target_id: thoughtId, type_id: null }, actorUserId);
  return { removed, created, deletedAttachments };
}

/**
 * Create a thought (docs/03-server-api.md §6.3). Generates the id and
 * `title_norm`, sets `version = 1`, persists synonyms, and optionally creates a
 * parent/child link atomically. Returns the freshly-created {@link Thought}.
 *
 * @param ndb - open network database.
 * @param input - creation payload (title required, rest optional).
 * @param actorUserId - user performing the creation (stored as created_by/updated_by).
 * @param createdLinkIds - необязательный коллектор: в него добавляются id рёбер,
 *   созданных применением link-дефолтов типа (ошибка 8655842b). Фасад по ним
 *   публикует `link.created`, иначе создание мысли с непустым link-дефолтом
 *   материализовало рёбра «молча» — ни подписчики, ни журнал `changes.list`
 *   их не видели. Форма «массив-коллектор» оставлена, чтобы не менять
 *   возвращаемый тип `Thought` у десятков вызывающих (тестов в том числе).
 */
export function createThought(
  ndb: NetworkDb,
  input: ThoughtCreateInput,
  actorUserId: string,
  createdLinkIds?: string[],
): Thought {
  const title = validateTitle(input.title);
  const id = randomUUID();
  // ISO-строка и Unix-миллисекунды берутся из одного момента (`Date.now()` —
  // потом `new Date(nowMs).toISOString()`), чтобы колонки авторства не
  // расходились между собой (требование e6d4165e).
  const opMs = Date.now();
  const opNow = new Date(opMs).toISOString();
  const synonyms = parseSynonyms(input.synonyms);
  // Два способа задать связь при создании одновременно — неоднозначный вход
  // (ошибка d9ba9e68, 0.15.4): молча выбирать один из них нельзя.
  if (input.parent_id !== undefined && input.create_link !== undefined) {
    throw new EtnError('VALIDATION_ERROR', 'parent_id and create_link are mutually exclusive', {
      fields: ['parent_id', 'create_link'],
    });
  }
  const iconKind: IconKind = input.icon_kind ?? 'emoji';
  // Цвет символа иконки: пусто или HEX `#rrggbb` (0.12.1, задача 4105bd6a).
  assertIconColor(input.icon_color);

  const write = (): Thought => ndb.transaction(() => {
    const hist = creationHistoryMoment(ndb, { nowMs: opMs, now: opNow });
    const nowMs = opMs;
    const now = opNow;
    // The root type is never assignable — its settings apply to untyped
    // thoughts implicitly (L21, docs/08-ui-spec.md §8.1).
    if (input.type_id !== undefined && input.type_id !== null) {
      assertThoughtTypeAssignable(ndb, input.type_id);
    }
    // Bitmap of manually-provided font_* fields (those absent stay inherited).
    const fontManual =
      (input.font_bold !== undefined ? FONT_BOLD_BIT : 0) |
      (input.font_italic !== undefined ? FONT_ITALIC_BIT : 0) |
      (input.font_underline !== undefined ? FONT_UNDERLINE_BIT : 0) |
      (input.font_strike !== undefined ? FONT_STRIKE_BIT : 0);
    ndb
      .prepare(
        `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, icon, icon_kind, active,
                             is_protected, is_root, fg_color, bg_color, icon_color,
                             font_bold, font_italic, font_underline, font_strike, font_manual,
                             version, created_at, created_by, updated_at, updated_by,
                             created_at_ms, updated_at_ms,
                             content_changed_at, actuality_changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        title,
        normalizeTitle(title),
        input.type_id ?? null,
        input.icon ?? null,
        iconKind,
        input.active === false ? 0 : 1,
        input.fg_color ?? null,
        input.bg_color ?? null,
        input.icon_color ?? null,
        input.font_bold ? 1 : 0,
        input.font_italic ? 1 : 0,
        input.font_underline ? 1 : 0,
        input.font_strike ? 1 : 0,
        fontManual,
        hist.now,
        actorUserId,
        now,
        actorUserId,
        hist.nowMs,
        nowMs,
        hist.now,
        hist.now,
      );
    setSynonyms(ndb, id, synonyms);
    if (input.create_link) {
      createLinkForNewThought(ndb, id, input.create_link, actorUserId, hist.now, hist.nowMs, now, nowMs);
    }
    // `parent_id` (ошибка d9ba9e68, 0.15.4) — сокращённая запись того же
    // нетипизированного ребра «родитель → новая мысль»: одна транзакция,
    // одна ветка кода. Взаимоисключение с `create_link` проверено выше.
    if (input.parent_id !== undefined) {
      createLinkForNewThought(
        ndb,
        id,
        { direction: 'parent', target_thought_id: input.parent_id, type_id: null },
        actorUserId,
        hist.now,
        hist.nowMs,
        now,
        nowMs,
      );
    }
    // Bug-fix (0.5.4, 2976daa1): a freshly created thought never picked up its
    // type's effective default property values — on the canvas, over REST or
    // via MCP alike, since all three funnel through this function. Untyped
    // thoughts are skipped on purpose: the root type's settings apply to them
    // implicitly (L21, docs/08-ui-spec.md §8.1) but intentionally carries no
    // defaults of its own, mirroring `computeThoughtCardWarnings` above.
    // 0.6.5: the effective entry already carries the registry property_id —
    // writing by id avoids a second name resolution.
    if (input.type_id !== undefined && input.type_id !== null) {
      for (const def of listEffectiveTypeProperties(ndb, 'thought_type', input.type_id)) {
        if (def.default_value === null) continue;
        // Дефолт свойства-связи (bb67e546, 0.8.2): применение создаёт рёбра с
        // учётом СТОРОНЫ привязки. Сторона источников — новая мысль источник,
        // значение — набор целей; сторона назначений — новая мысль назначение,
        // значение — набор источников (рёбра источник → новая мысль). Цели,
        // ставшие неприменимыми после установки дефолта (удалены, в корзине,
        // сменили тип), молча пропускаются — создание мысли не должно падать
        // из-за протухшего дефолта.
        if (def.value_type === 'link') {
          // Узкая нормализация: default_value для `link` — массив id строк,
          // расширение `PropertyValueValue` вариантом `CrossNetworkRefValue[]`
          // (задача 7849008a) делает тип шире, но эта ветка срабатывает
          // только для link-дефолтов — снапшот тут не появляется.
          const values: string[] = Array.isArray(def.default_value)
            ? (def.default_value as unknown[]).filter(
                (v): v is string => typeof v === 'string' && v !== '',
              )
            : [];
          const side = def.side ?? linkPropertySideFromConfig('link', def.config ?? null);
          if (side === 'target') {
            const sources = filterApplicableLinkDefaultSources(ndb, values);
            if (sources.length > 0) {
              const applied = setLinkPropertySourcesForTarget(
                ndb,
                id,
                { id: def.property_id, name: def.key, value_type: 'link', config: def.config },
                sources,
                actorUserId,
              );
              // id рёбер, попавших в коллектор, фасад публикует как `link.created`
              // (ошибка 8655842b).
              createdLinkIds?.push(...applied.createdLinkIds);
            }
            continue;
          }
          const ids = filterApplicableLinkDefaultTargets(ndb, def.config ?? null, values);
          if (ids.length > 0) {
            const appliedValue = setPropertyValueById(ndb, 'thought', id, def.property_id, ids, actorUserId);
            createdLinkIds?.push(...(appliedValue.link_ids ?? []));
          }
          continue;
        }
        setPropertyValueById(ndb, 'thought', id, def.property_id, def.default_value, actorUserId);
      }
    }
    // Server-side comment seeding: an explicit `comment.body_md` on the create
    // input (0.12.1, задача aa79c82d) wins over the type's `comment_template_md`
    // (0.4.3). Both are written in THIS transaction, so a client command that
    // needs «мысль + постоянный комментарий» does one atomic request (REST
    // `POST /thoughts` с `comment`; ADR «Создание мыслей из выделения —
    // существующим API»). `body_html` предрендерится единым рендерером
    // `@etn/markdown` внутри `createComment`.
    const explicitBody = input.comment?.body_md;
    if (explicitBody !== undefined) {
      createComment(
        ndb,
        'thought',
        id,
        { kind: 'permanent', title: null, body_md: explicitBody },
        actorUserId,
        // Тело пришло вложенным полем `comment.body_md` — так и указываем путь
        // в `details.field` при превышении лимита рендера (ошибка 2764d7bb).
        { bodyField: 'comment.body_md' },
      );
    } else if (input.type_id !== undefined && input.type_id !== null) {
      const template = getThoughtType(ndb, input.type_id)?.comment_template_md;
      if (template !== null && template !== undefined && template.trim() !== '') {
        createComment(
          ndb,
          'thought',
          id,
          { kind: 'permanent', title: null, body_md: template },
          actorUserId,
        );
      }
    }
    // Re-read to pick up default columns and synonyms verbatim.
    return getThoughtOrThrow(ndb, id);
  });
  if (input.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(input.edit_date), write);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/**
 * Patch a thought (docs/03-server-api.md §6.4). Last-write-wins per field: only
 * keys present in `changes` are written. `version` is bumped on every
 * successful update.
 *
 * Throws:
 *   * `NOT_FOUND` (404) if the thought does not exist;
 *   * `VERSION_CONFLICT` (409) if `expectedVersion` is set and does not match;
 *   * `PROTECTED_ENTITY` (422) if `is_root` and the caller tries to deactivate.
 */
export function updateThought(
  ndb: NetworkDb,
  id: string,
  changes: ThoughtUpdateInput,
  expectedVersion: number | undefined,
  actorUserId: string,
  /**
   * Коллектор рёбер, снятых/созданных перемещением `parent_id` (ошибка
   * d9ba9e68, 0.15.4): фасад публикует по ним `link.deleted`/`link.created` и
   * пишет журнал активности. Форма «массив-коллектор» — та же, что у
   * `createThought` для рёбер link-дефолтов.
   */
  linkChanges?: {
    removed: Link[];
    created: Link | null;
    deletedAttachments?: DeletedAttachmentSnapshot[];
  },
): Thought {
  // Ручные даты метаданных (волна 24б, ошибка a1b2ea26, требование 233d7c63):
  // формат и запрет будущего проверяются сразу, порядок — по текущей/новой
  // дате создания внутри транзакции.
  const metadataDates = resolveMetadataDates(changes);
  const write = (): Thought => ndb.transaction(() => {
    // Object-lock enforcement (task 2031df5e, requirement f8d55c19): чужой
    // захват мысли запрещает её изменение — 409 LOCKED. Чтение не блокируется,
    // здесь же блокируется именно запись (UPDATE ниже).
    enforceLock(ndb, 'thought', id, actorUserId);
    const current = getThoughtOrThrow(ndb, id);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'thought version mismatch', {
        entity: 'thought',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    // Protect the HOME thought from being deactivated.
    if (current.is_root && changes.active === false) {
      throw new EtnError('PROTECTED_ENTITY', 'the root thought cannot be deactivated', {
        entity: 'thought',
        id,
      });
    }
    assertMetadataDatesOrder(metadataDates, current.created_at);
    const effectiveCreatedAt = metadataDates.createdAt ?? current.created_at;

    const sets: string[] = [];
    const args: unknown[] = [];
    // Поля дат истории (0.18.1, ADR b1a6fe13): содержимое — тип, название,
    // синонимы (список ниже); актуальность — смена `active`/
    // `marked_for_deletion`. Визуальные поля (иконка, цвета, шрифт) — не
    // содержимое и дату правки содержимого не двигают.
    let contentChanged = false;
    let actualityChanged = false;
    let visualChanged = false;
    if (changes.title !== undefined) {
      const title = validateTitle(changes.title);
      sets.push('title = ?', 'title_norm = ?');
      args.push(title, normalizeTitle(title));
      if (title !== current.title) contentChanged = true;
    }
    if (changes.type_id !== undefined) {
      // The root type is never assignable — its settings apply to untyped
      // thoughts implicitly (L21, docs/08-ui-spec.md §8.1).
      if (changes.type_id !== null) {
        assertThoughtTypeAssignable(ndb, changes.type_id);
      }
      sets.push('type_id = ?');
      args.push(changes.type_id);
      if (changes.type_id !== current.type_id) contentChanged = true;
    }
    if (changes.synonyms !== undefined) contentChanged = true;
    if (changes.icon !== undefined) {
      visualChanged = true;
      sets.push('icon = ?');
      args.push(changes.icon);
    }
    if (changes.icon_kind !== undefined) {
      visualChanged = true;
      sets.push('icon_kind = ?');
      args.push(changes.icon_kind);
    }
    // Icon ← attachment link (L16). A non-null value must reference an image
    // file attachment owned by THIS thought; replacing the icon with an
    // emoji/URL/cleared icon without an explicit link drops the old reference.
    const clearsAttachment =
      changes.icon_kind === 'emoji' ||
      changes.icon === null ||
      (changes.icon !== undefined &&
        changes.icon !== null &&
        changes.icon_attachment_id === undefined);
    if (changes.icon_attachment_id !== undefined) {
      visualChanged = true;
      const attachmentId = changes.icon_attachment_id;
      if (attachmentId !== null) {
        const attachment = getAttachment(ndb, attachmentId);
        // 0.12.1 (ADR 9f90b010): проверяется ЖИВОЕ ВЛАДЕНИЕ этой мысли, а не
        // owner-колонки строки; при выборе «чужой» картинки-иконки владелец
        // добавляется (addOwners) до/вместе с проставлением ссылки.
        if (
          attachment === null ||
          attachment.kind !== 'file' ||
          !(attachment.mime_type ?? '').startsWith('image/') ||
          !hasOwnership(ndb, attachmentId, 'thought', id)
        ) {
          throw new EtnError(
            'VALIDATION_ERROR',
            "icon_attachment_id must reference an image attachment of this thought.",
            { field: 'icon_attachment_id', attachment_id: attachmentId },
          );
        }
      }
      sets.push('icon_attachment_id = ?');
      args.push(attachmentId);
    } else if (clearsAttachment) {
      sets.push('icon_attachment_id = ?');
      args.push(null);
    }
    if (changes.active !== undefined) {
      sets.push('active = ?');
      args.push(changes.active ? 1 : 0);
      if (changes.active !== current.active) actualityChanged = true;
    }
    // Mark-for-deletion (S13, 02-data-model.md §3.1.2): `true` sets the flag and
    // records when/by whom; `false` clears the flag and its audit columns. No
    // blocking check here — marking is always allowed and reversible.
    if (changes.marked_for_deletion !== undefined) {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      if (changes.marked_for_deletion !== current.marked_for_deletion) {
        actualityChanged = true;
      }
      if (changes.marked_for_deletion) {
        sets.push('marked_for_deletion = ?', 'marked_for_deletion_at = ?', 'marked_for_deletion_by = ?');
        args.push(1, now, actorUserId);
      } else {
        sets.push('marked_for_deletion = ?', 'marked_for_deletion_at = ?', 'marked_for_deletion_by = ?');
        args.push(0, null, null);
      }
    }
    if (changes.fg_color !== undefined) {
      visualChanged = true;
      sets.push('fg_color = ?');
      args.push(changes.fg_color);
    }
    if (changes.icon_color !== undefined) {
      visualChanged = true;
      // Цвет символа иконки: пусто или HEX `#rrggbb` (0.12.1, задача 4105bd6a).
      assertIconColor(changes.icon_color);
      sets.push('icon_color = ?');
      args.push(changes.icon_color);
    }
    if (changes.bg_color !== undefined) {
      visualChanged = true;
      sets.push('bg_color = ?');
      args.push(changes.bg_color);
    }
    // Font-style changes use the manual bitmap: null clears the bit (inherit
    // from type), true/false sets the bit and the stored value (02-data-model.md
    // §3.1.1). Reconstruct the current bitmap from the DTO (font_* !== null ⇒
    // the bit was on), then apply each incoming change.
    let fontManual =
      (current.font_bold !== null ? FONT_BOLD_BIT : 0) |
      (current.font_italic !== null ? FONT_ITALIC_BIT : 0) |
      (current.font_underline !== null ? FONT_UNDERLINE_BIT : 0) |
      (current.font_strike !== null ? FONT_STRIKE_BIT : 0);
    let anyFont = false;
    const applyFont = (bit: number, change: boolean | null | undefined, col: string): void => {
      if (change === undefined) return;
      anyFont = true;
      if (change === null) {
        // Clear the bit; leave the stored value untouched (ignored while off).
        fontManual &= ~bit;
        return;
      }
      fontManual |= bit;
      sets.push(`${col} = ?`);
      args.push(change ? 1 : 0);
    };
    applyFont(FONT_BOLD_BIT, changes.font_bold, 'font_bold');
    applyFont(FONT_ITALIC_BIT, changes.font_italic, 'font_italic');
    applyFont(FONT_UNDERLINE_BIT, changes.font_underline, 'font_underline');
    applyFont(FONT_STRIKE_BIT, changes.font_strike, 'font_strike');
    if (anyFont) {
      visualChanged = true;
      sets.push('font_manual = ?');
      args.push(fontManual);
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const hist = editHistoryMoment(ndb, effectiveCreatedAt, { nowMs, now });
    if (metadataDates.createdAt !== undefined) {
      // Ручная «Дата создания» → created_at/created_at_ms (волна 24б).
      sets.push('created_at = ?', 'created_at_ms = ?');
      args.push(metadataDates.createdAt, Date.parse(metadataDates.createdAt));
    }
    if (visualChanged && activeEditDate(ndb) !== undefined) contentChanged = true;
    if (metadataDates.updatedAt !== undefined) {
      // Ручная «Дата изменения» перекрывает автоподстановку edit_date и
      // объявляет «содержимое и актуальность изменились тогда» — таймлапс
      // переезжает (ревизия 27.12.2026 ADR b1a6fe13).
      sets.push('content_changed_at = ?', 'actuality_changed_at = ?');
      args.push(metadataDates.updatedAt, metadataDates.updatedAt);
    } else {
      if (contentChanged) {
        sets.push('content_changed_at = ?');
        args.push(hist.now);
      }
      if (actualityChanged) {
        sets.push('actuality_changed_at = ?');
        args.push(hist.now);
      }
    }
    sets.push('version = ?', 'updated_at = ?', 'updated_by = ?', 'updated_at_ms = ?');
    if (metadataDates.updatedAt !== undefined) {
      args.push(
        current.version + 1,
        metadataDates.updatedAt,
        actorUserId,
        Date.parse(metadataDates.updatedAt),
      );
    } else {
      args.push(current.version + 1, now, actorUserId, nowMs);
    }

    // S4 (13-layers.md §5.1): the first edit in a working layer materialises a
    // shadow copy of the resolved row; the UPDATE then targets the row of the
    // connection's layer only, so an edit in the base never rewrites a layer's
    // shadow (the shadow would lose its frozen base_version meaning).
    materializeShadow(ndb, 'thoughts', id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE thoughts SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);

    if (changes.synonyms !== undefined) {
      setSynonyms(ndb, id, parseSynonyms(changes.synonyms));
    }
    // Перемещение в иерархии (ошибка d9ba9e68, 0.15.4): `parent_id` — не
    // колонка мысли, а операция над структурными рёбрами; исполняется в той
    // же транзакции, что и правка полей.
    if (changes.parent_id !== undefined) {
      const reparent = replaceStructuralParent(ndb, id, changes.parent_id, actorUserId);
      if (linkChanges !== undefined) {
        linkChanges.removed.push(...reparent.removed);
        linkChanges.created = reparent.created;
        linkChanges.deletedAttachments?.push(...reparent.deletedAttachments);
      }
    }
    return getThoughtOrThrow(ndb, id);
  });
  if (changes.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(changes.edit_date), write);
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/**
 * Number of children that would be left with no parent after deleting
 * `thoughtId`: the distinct targets of the thought's active outgoing links
 * that have no other active incoming link. The cascade removes link rows, not
 * child thoughts, so this is the "будущие сироты" warning of §6.5/§6.5a.
 */
function countOrphanedChildren(ndb: NetworkDb, thoughtId: string): number {
  const row = ndb
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT l.target_id
         FROM links_v l
         WHERE l.source_id = ? AND l.active = 1
           AND l.target_id <> ?
           AND NOT EXISTS (
             SELECT 1 FROM links_v l2
             WHERE l2.target_id = l.target_id
               AND l2.active = 1
               AND l2.source_id <> ?
           )
         GROUP BY l.target_id
       )`,
    )
    .get(thoughtId, thoughtId, thoughtId) as { c: number };
  return row.c;
}

/**
 * Check whether a thought can be physically deleted (docs/03-server-api.md
 * §6.5a). Blocking arms: "использование в свойствах" (link-property edges,
 * thoughts) and live (`deleted = 0`) shadow rows of the thought itself or of
 * links where it is an endpoint in layers other than the connection's own,
 * plus — when the check runs in a working layer — a live row of the thought in
 * the base (docs/02-data-model.md §3.1.2 п.2–3; the base entry arrives as
 * `{ id: BASE_LAYER_ID, title: 'Основа' }` in `blocking.layers`). Also reports
 * how many children would become orphans.
 *
 * Throws `NOT_FOUND` (404) when the thought does not exist.
 */
export function checkThoughtDeletion(ndb: NetworkDb, id: string): ThoughtDeletionCheckResult {
  const row = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(id);
  if (!row) {
    throw new EtnError('NOT_FOUND', `thought ${id} not found`, { entity: 'thought', id });
  }
  const properties = countThoughtRefUsages(ndb, id);
  const holdingLayers = listThoughtHoldingLayers(ndb, id);
  return {
    blocked: properties > 0 || holdingLayers.length > 0,
    blocking: { properties, layers: holdingLayers },
    orphaned_children: countOrphanedChildren(ndb, id),
  };
}

/**
 * Delete a thought (docs/03-server-api.md §6.5). Since S2 there are no SQL FKs
 * from other entity tables to `thoughts` (the logical id is no longer unique),
 * so the whole cascade — incident links (with their polymorphic dependants),
 * synonyms, comments, attachments, property values and the per-user state
 * (views, focus, pins, read metrics) — runs explicitly in the same transaction
 * (see {@link purgeThoughtDeletionDependants}).
 *
 * Возвращает снимки вложений, которые каскад скрыл в рабочем слое (надгробие
 * строки) или физически удалил в основе: фасады (REST/MCP) пишут по ним
 * отдельные записи `attachment`/`deleted` в журнал активности (требование
 * `b0c7a57c`, ошибка `fb9639ab`). Живые вложения, оставшиеся у других
 * владельцев, в список не попадают.
 *
 * S4 (13-layers.md §5.2): in a working layer the deletion is **not** physical
 * — it materialises tombstones over the thought's whole dependent subtree
 * ({@link tombstoneThoughtDeletionDependants}): the thought itself, its
 * incident links (both ends) with their dependants, comments, attachments
 * (rows only — the file is shared by all layers, §5.3), property values and
 * synonyms. Children are not deleted: the cascade hits link rows, not child
 * thoughts. The S13 blocking check (§6.5a) guards *physical* deletion and is
 * therefore skipped in a layer; only the `is_protected` guard remains.
 *
 * Throws:
 *   * `NOT_FOUND` (404) if the thought does not exist;
 *   * `VERSION_CONFLICT` (409) if `expectedVersion` is set and does not match;
 *   * `PROTECTED_ENTITY` (422) for `is_protected` thoughts (HOME);
 *   * `VALIDATION_ERROR` (422, `details.blocking`) when deletion is blocked by
 *     referencing properties or by a holding layer (S13/S2, §6.5a) — base
 *     layer only, physical deletion.
 */
export function deleteThought(
  ndb: NetworkDb,
  id: string,
  expectedVersion: number | undefined,
  actorUserId: string | null,
): DeletedAttachmentSnapshot[] {
  return ndb.transaction(() => {
    // Object-lock enforcement (task 2031df5e): чужой захват мысли запрещает
    // её удаление — 409 LOCKED. Аналогично updateThought. Пользовательская
    // чистка корзины передаёт реального актора (`routes/trash.ts`, `ops.ts`);
    // `actorUserId = null` — только авто-purge слоя/merge: блокировка чужого
    // держателя не должна мешать системной очистке.
    enforceLock(ndb, 'thought', id, actorUserId);
    const current = getThoughtOrThrow(ndb, id);
    // Захват дочерних объектов каскада (инцидентные связи, их концы,
    // комментарии и вложения) — до сверки версии и до каскада (f8d55c19,
    // остаток 4ba7e788, п.7): чужой захват — LOCKED, ничего не удалено.
    enforceThoughtDeletionCascadeLocks(ndb, id, actorUserId);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'thought version mismatch', {
        entity: 'thought',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (current.is_protected) {
      throw new EtnError('PROTECTED_ENTITY', 'protected thoughts cannot be deleted', {
        entity: 'thought',
        id,
      });
    }
    // S4: a working layer deletes by tombstone — the base row stays intact,
    // the entity just disappears from this layer's chain (§5.2).
    if (!isBaseContext(ndb)) {
      return tombstoneThoughtDeletionDependants(ndb, id);
    }
    // S13: refuse physical deletion while other thoughts reference this one
    // through a blocking link-property edge, or while a non-base layer holds a live
    // shadow row of it / of a link where it is an endpoint
    // (02-data-model.md §3.1.2).
    const check = checkThoughtDeletion(ndb, id);
    if (check.blocked) {
      throw new EtnError(
        'VALIDATION_ERROR',
        'thought is used in properties or held by a layer and cannot be deleted',
        {
          entity: 'thought',
          id,
          blocking: check.blocking,
          // Hint-навигатор уровня 2 (ADR b2eebf8b, задача 940a499d): промпт
          // объясняет двухфазное удаление и то, что именно блокирует.
          how_to: 'etn.how_to_purge',
        },
      );
    }
    // Everything that used to ride on SQL FKs (links, synonyms, per-user
    // state) or has none (comments, attachments, property values) is cleaned
    // up explicitly, in this transaction — see purgeThoughtDeletionDependants.
    const deletedAttachments = purgeThoughtDeletionDependants(ndb, id);
    ndb.prepare('DELETE FROM thoughts WHERE id = ?').run(id); // layers:physical-write — физический purge мысли в основе
    return deletedAttachments;
  });
}

// ---------------------------------------------------------------------------
// Synonym helpers (direct API for callers that manage synonyms outside update)
// ---------------------------------------------------------------------------

/** Append synonyms to a thought, ignoring duplicates by normalised form. */
export function addSynonyms(ndb: NetworkDb, thoughtId: string, input: SynonymInput): string[] {
  return ndb.transaction(() => {
    getThoughtOrThrow(ndb, thoughtId);
    // S6: the layer's thought row must exist so the synonym triggers rebuild
    // its FTS names row (see setSynonyms).
    materializeShadow(ndb, 'thoughts', thoughtId);
    const additions = parseSynonyms(input);
    const stmt = ndb.prepare(
      `INSERT INTO thought_synonyms (thought_id, synonym, synonym_norm, layer_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (thought_id, synonym_norm, layer_id) DO UPDATE SET
         deleted = 0, synonym = excluded.synonym`,
    );
    for (const synonym of additions) {
      stmt.run(thoughtId, synonym, normalizeTitle(synonym), ndb.layerId);
    }
    // Синонимы — содержимое мысли (ADR b1a6fe13): дата правки содержимого.
    ndb
      .prepare('UPDATE thoughts SET content_changed_at = ? WHERE id = ? AND layer_id = ?')
      .run(ownerHistoryMoment(ndb, 'thoughts', thoughtId).now, thoughtId, ndb.layerId);
    return readSynonyms(ndb, thoughtId);
  });
}

/** Remove a single synonym (matched case-insensitively by normalised form). */
export function removeSynonym(ndb: NetworkDb, thoughtId: string, synonym: string): string[] {
  return ndb.transaction(() => {
    getThoughtOrThrow(ndb, thoughtId);
    // S6: the layer's thought row must exist so the synonym triggers rebuild
    // its FTS names row (see setSynonyms).
    materializeShadow(ndb, 'thoughts', thoughtId);
    const rows = ndb
      .prepare(
        'SELECT id FROM thought_synonyms_v WHERE thought_id = ? AND synonym_norm = ?',
      )
      .all(thoughtId, normalizeTitle(synonym)) as { id: string }[];
    for (const row of rows) {
      // S4: physical delete in the base, tombstone in a working layer (§5.2).
      deleteRowLayered(ndb, 'thought_synonyms', row.id);
    }
    if (rows.length > 0) {
      // Синонимы — содержимое мысли (ADR b1a6fe13): дата правки содержимого.
      ndb
        .prepare('UPDATE thoughts SET content_changed_at = ? WHERE id = ? AND layer_id = ?')
        .run(ownerHistoryMoment(ndb, 'thoughts', thoughtId).now, thoughtId, ndb.layerId);
    }
    return readSynonyms(ndb, thoughtId);
  });
}

/** Replace the full synonym set of a thought. */
export function replaceSynonyms(ndb: NetworkDb, thoughtId: string, input: SynonymInput): string[] {
  return ndb.transaction(() => {
    getThoughtOrThrow(ndb, thoughtId);
    setSynonyms(ndb, thoughtId, parseSynonyms(input));
    // Синонимы — содержимое мысли (ADR b1a6fe13): дата правки содержимого.
    ndb
      .prepare('UPDATE thoughts SET content_changed_at = ? WHERE id = ? AND layer_id = ?')
      .run(ownerHistoryMoment(ndb, 'thoughts', thoughtId).now, thoughtId, ndb.layerId);
    return readSynonyms(ndb, thoughtId);
  });
}

// ---------------------------------------------------------------------------
// Focus & neighbours
// ---------------------------------------------------------------------------

/** Options controlling neighbour visibility and ordering. */
export interface NeighborOptions {
  /** Acting user — needed for `viewed`/`manual` sort and focus preferences. */
  userId?: string;
  /** Include inactive thoughts/links when true (preferences.show_inactive). */
  showInactive?: boolean;
  /**
   * Include trashed (marked-for-deletion) thoughts/links when true
   * (preferences.show_trash, задача 77923b49). Defaults to `true`: пометка
   * видна с признаком корзины, как после фикса 355319d4.
   */
  showTrash?: boolean;
  /** Sort strategy (docs/11-settings-and-state.md §3.2). */
  sort?: SortKind;
  /** Sort direction. */
  order?: SortOrder;
  /** Max number of neighbours to return. */
  limit?: number;
  /** Number of neighbours to skip. */
  offset?: number;
  /** Restrict neighbours to thoughts of this type (03-server-api.md §6.7). */
  typeId?: string;
  /**
   * Фильтр обхода по типам связей (задача c965ad03, 0.8.1): сосед держится за
   * фокус только связью, прошедшей фильтр. Для `siblings` фильтруется весь
   * путь — и связь сиблинга с общим родителем (`l`), и связь родителя с
   * фокусом (`lp`).
   */
  linkFilter?: LinkTypeFilterInput;
}

/** Read a user's sort preference for a (focus, dir) zone, or null if unset. */
function readFocusPref(
  ndb: NetworkDb,
  userId: string,
  focusThoughtId: string,
  dir: FocusDir,
): { sort: SortKind; order: SortOrder } | null {
  const row = ndb
    .prepare(
      'SELECT sort, sort_order FROM user_focus_preferences WHERE user_id = ? AND focus_thought_id = ? AND dir = ?',
    )
    .get(userId, focusThoughtId, dir) as { sort: string; sort_order: string } | undefined;
  if (!row) return null;
  return { sort: row.sort as SortKind, order: row.sort_order as SortOrder };
}

/** Guard that a value is one of the accepted sort strategies. */
function isValidSort(v: unknown): v is SortKind {
  return typeof v === 'string' && (SORT_KINDS as readonly string[]).includes(v);
}

/** Guard that a value is one of the accepted sort orders. */
function isValidOrder(v: unknown): v is SortOrder {
  return typeof v === 'string' && (SORT_ORDERS as readonly string[]).includes(v);
}

/**
 * Resolve a sort/order pair for `getNeighbors`. Explicit caller values win;
 * otherwise default to `created`/`asc` (docs/11-settings-and-state.md §3.2).
 *
 * Values are validated against the enum tuples so that untrusted HTTP input
 * can never reach {@link orderByClause} as raw text.
 *
 * `viewed` and `manual` are USER-scoped sorts (their SQL joins
 * `thought_views`/`user_focus_order` by user). Without `userId` there is no
 * join to order by — the query used to reach SQLite with a dangling
 * `tv.last_viewed_at`/`ufo.position` column and fail as an internal error.
 * Fail fast with `VALIDATION_ERROR` instead of silently substituting another
 * sort: the caller asked for a user-scoped order it cannot have (аудит
 * 12.12.2026).
 *
 * Stored focus preferences are applied by {@link focus} (which knows the focus
 * id); `getNeighbors` does not consult them.
 */
function resolveSortOrder(opts: NeighborOptions): { sort: SortKind; order: SortOrder } {
  const sort: SortKind = isValidSort(opts.sort) ? opts.sort : 'created';
  const order: SortOrder = isValidOrder(opts.order) ? opts.order : 'asc';
  if ((sort === 'viewed' || sort === 'manual') && opts.userId === undefined) {
    throw new EtnError('VALIDATION_ERROR', `sort "${sort}" requires a user context`, {
      field: 'sort',
      sort,
      requires: 'userId',
    });
  }
  return { sort, order };
}

/**
 * Build the `ORDER BY` clause for a neighbour listing. `sort` and `order` are
 * enum members (validated by the caller), never free user text, so embedding
 * them here is safe.
 *
 * The clause references the OUTER column aliases of the representative CTE
 * (`title`/`created_at`/`last_viewed_at`/`manual_position`) — see
 * {@link buildNeighborsQuery}.
 *
 * Manual order keeps un-positioned thoughts last (NULLS LAST) and falls back to
 * alphabetical for siblings, which never store a manual position
 * (docs/02-data-model.md §3.10.4).
 */
function orderByClause(sort: SortKind, order: SortOrder, dir: FocusDir): string {
  const dirKeyword = order === 'desc' ? 'DESC' : 'ASC';
  const nulls = order === 'desc' ? 'DESC' : 'ASC';
  switch (sort) {
    case 'alpha':
      return `ORDER BY title COLLATE NOCASE ${dirKeyword}`;
    case 'created':
      return `ORDER BY created_at ${dirKeyword}`;
    case 'viewed':
      // Never-viewed thoughts sort last regardless of direction.
      return `ORDER BY (last_viewed_at IS NULL) ${nulls}, last_viewed_at ${dirKeyword}`;
    case 'manual':
      if (dir === 'siblings') {
        return `ORDER BY title COLLATE NOCASE ${dirKeyword}`;
      }
      return `ORDER BY (manual_position IS NULL) ${nulls}, manual_position ${dirKeyword}, title COLLATE NOCASE ASC`;
  }
}

/**
 * Внутренний SELECT запроса соседей — одна строка на ребро, плюс окно
 * `representative_rank`, по которому страница выбирает представителя группы
 * параллельных рёбер.
 *
 * `dir`/`sort` — значения enum, проверенные выше по стеку, и только выбирают
 * фиксированные SQL-фрагменты; как идентификаторы они не подставляются. Все
 * динамические значения (user id, focus id, showInactive) биндятся `?`
 * вместе с возвращёнными параметрами.
 *
 * `restrictThoughtIds` (необязательно) сужает выборку до указанных мыслей-
 * соседей: {@link getNeighborLinkGroups} считает группы страницы по ТЕМ ЖЕ
 * фильтрам, что страница и `total`, но без сканирования всех соседей фокуса.
 */
function buildNeighborLinksSelect(
  ndb: NetworkDb,
  dir: FocusDir,
  sort: SortKind,
  opts: NeighborOptions,
  focusThoughtId: string,
  restrictThoughtIds?: readonly string[],
): { sql: string; params: unknown[]; extraColumns: string[] } {
  const showInactive = opts.showInactive === true ? 1 : 0;
  // Trash visibility (задача 77923b49): `false` прячет помеченные на удаление
  // мысли/связи; по умолчанию `true` — пометка видна (355319d4).
  const showTrash = opts.showTrash !== false ? 1 : 0;
  const userId = opts.userId;
  const useViewedJoin = sort === 'viewed' && !!userId;
  const useManualJoin = sort === 'manual' && dir !== 'siblings' && !!userId;

  // Внутренний SELECT — по строке на ребро. Представитель группы параллельных
  // рёбер выбирается окном (аудит 12.12.2026): раньше `link_id`, `link_type_id`
  // и флаги собирались независимыми `MIN(...)`, поэтому id и тип могли
  // принадлежать РАЗНЫМ рёбрам, а «живость» не соответствовала адресуемому
  // ребру. Теперь берётся ОДНО ребро: активное, затем не-корзинное (спека:
  // пометка ставится, только когда помечены ВСЕ рёбра группы), затем
  // наименьший id — правило схлопывания из спеки `etn.thoughts.neighbors`;
  // link_id/link_type_id/link_active/link_marked_for_deletion едут из него.
  const innerColumns: string[] = [
    't.id AS id',
    't.title AS title',
    't.type_id AS type_id',
    't.icon AS icon',
    't.icon_color AS icon_color',
    't.active AS active',
    't.created_at AS created_at',
  ];
  // Колонки, добавленные join'ами сортировки; внешний SELECT перечисляет их
  // в том же составе (см. buildNeighborsQuery).
  const extraColumns: string[] = [];
  if (useViewedJoin) {
    innerColumns.push('tv.last_viewed_at AS last_viewed_at');
    extraColumns.push('last_viewed_at');
  }
  if (useManualJoin) {
    // Alias is required: rowToNeighbor reads `manual_position` by name.
    innerColumns.push('ufo.position AS manual_position');
    extraColumns.push('manual_position');
  }
  innerColumns.push(
    'l.id AS link_id',
    'l.type_id AS link_type_id',
    'l.active AS link_active',
    'l.marked_for_deletion AS link_marked_for_deletion',
    `ROW_NUMBER() OVER (
       PARTITION BY t.id
       ORDER BY (l.active = 1) DESC, (l.marked_for_deletion = 0) DESC, l.id ASC
     ) AS representative_rank`,
  );

  const joins: string[] = [];
  const params: unknown[] = [];

  if (dir === 'parents') {
    joins.push('JOIN thoughts_v t ON t.id = l.source_id');
  } else if (dir === 'children') {
    joins.push('JOIN thoughts_v t ON t.id = l.target_id');
  } else {
    // siblings: pick the focus's parents, then their other children.
    joins.push('JOIN links_v lp ON lp.source_id = l.source_id');
    joins.push('JOIN thoughts_v t ON t.id = l.target_id');
  }
  if (useViewedJoin) {
    joins.push('LEFT JOIN thought_views tv ON tv.user_id = ? AND tv.thought_id = t.id');
    params.push(userId);
  }
  if (useManualJoin) {
    joins.push(
      'LEFT JOIN user_focus_order ufo ON ufo.user_id = ? AND ufo.focus_thought_id = ? AND ufo.dir = ? AND ufo.thought_id = t.id',
    );
    params.push(userId, focusThoughtId, dir);
  }

  const where: string[] = [];
  if (dir === 'parents') {
    where.push('l.target_id = ?');
    params.push(focusThoughtId);
  } else if (dir === 'children') {
    where.push('l.source_id = ?');
    params.push(focusThoughtId);
  } else {
    where.push('lp.target_id = ?', 'l.target_id <> ?');
    params.push(focusThoughtId, focusThoughtId);
  }
  // Active filter on the link(s) and the neighbour thought, gated by showInactive.
  // Trash filter (задача 77923b49) — gated by showTrash (default: visible).
  if (dir === 'siblings') {
    where.push(
      '(lp.active = 1 OR ?)',
      '(l.active = 1 OR ?)',
      '(t.active = 1 OR ?)',
      '(lp.marked_for_deletion = 0 OR ?)',
      '(l.marked_for_deletion = 0 OR ?)',
      '(t.marked_for_deletion = 0 OR ?)',
    );
    params.push(showInactive, showInactive, showInactive, showTrash, showTrash, showTrash);
  } else {
    where.push(
      '(l.active = 1 OR ?)',
      '(t.active = 1 OR ?)',
      '(l.marked_for_deletion = 0 OR ?)',
      '(t.marked_for_deletion = 0 OR ?)',
    );
    params.push(showInactive, showInactive, showTrash, showTrash);
  }
  // Optional thought-type filter (03-server-api.md §6.7). Pushed after the
  // clauses above so the bind order stays aligned with `where`.
  if (opts.typeId !== undefined) {
    where.push('t.type_id = ?');
    params.push(opts.typeId);
  }
  // Задача c965ad03 (0.8.1): фильтр обхода по типам связей. Сосед виден, когда
  // связь, которой он держится за фокус (`l`), проходит фильтр; для siblings
  // путь идёт через общего родителя, поэтому фильтруется и связь фокуса с
  // родителем (`lp`) — оба ребра пути должны пройти фильтр, как в BFS-обходе.
  const lClause = linkTypeFilterClause(ndb, opts.linkFilter, 'l');
  if (lClause !== null) {
    where.push(lClause.sql);
    params.push(...lClause.params);
  }
  if (dir === 'siblings') {
    const lpClause = linkTypeFilterClause(ndb, opts.linkFilter, 'lp');
    if (lpClause !== null) {
      where.push(lpClause.sql);
      params.push(...lpClause.params);
    }
  }
  // Необязательное сужение до мыслей страницы (аннотация группы, ошибка
  // 16aaa252); пустой набор даёт заведомо пустую выборку без `IN ()`.
  if (restrictThoughtIds !== undefined) {
    if (restrictThoughtIds.length === 0) {
      where.push('0');
    } else {
      where.push(`t.id IN (${restrictThoughtIds.map(() => '?').join(',')})`);
      params.push(...restrictThoughtIds);
    }
  }

  return {
    sql: [
      `SELECT ${innerColumns.join(', ')}`,
      'FROM links_v l',
      ...joins.map((j) => j.trimStart()),
      'WHERE ' + where.join(' AND '),
    ].join('\n'),
    params,
    extraColumns,
  };
}

/**
 * Build the fully-parameterised neighbours query for one direction.
 *
 * The `dir`/`sort`/`order` values are enum members validated upstream and only
 * select between fixed SQL fragments — they are never interpolated as raw
 * identifiers. All dynamic values (user id, focus id, showInactive flag, limits)
 * bind via `?` placeholders returned alongside the SQL.
 */
function buildNeighborsQuery(
  ndb: NetworkDb,
  dir: FocusDir,
  sort: SortKind,
  order: SortOrder,
  opts: NeighborOptions,
  focusThoughtId: string,
): { sql: string; params: unknown[] } {
  const { sql: inner, params, extraColumns } = buildNeighborLinksSelect(
    ndb,
    dir,
    sort,
    opts,
    focusThoughtId,
  );
  // Every direction lists THOUGHTS, not links: a neighbour held by several
  // parallel links (e.g. the same target in two link properties, ошибка
  // 7102308b) must appear once. `representative_rank = 1` collapses the group
  // to the representative edge, so the page, the offsets and `countNeighbors`
  // (COUNT over this statement) all count unique thoughts.
  const outerColumns = [
    'id',
    'title',
    'type_id',
    'icon',
    'icon_color',
    'active',
    'created_at',
    ...extraColumns,
    'link_id',
    'link_type_id',
    'link_active',
    'link_marked_for_deletion',
  ].join(', ');
  const sql =
    `WITH neighbor_links AS (\n${inner}\n)\n` +
    `SELECT ${outerColumns}\nFROM neighbor_links\nWHERE representative_rank = 1\n` +
    orderByClause(sort, order, dir);
  return { sql, params };
}

/**
 * Группа параллельных рёбер, схлопнутая в одну строку страницы соседей: ровно
 * тот набор рёбер, из которого выбран представитель и по которому считаются
 * страница и `total`.
 */
export interface NeighborLinkGroup {
  /**
   * `link_id` рёбер группы по возрастанию: правило `comment_id` спеки
   * `etn.thoughts.neighbors` берёт первый (наименьший) из имеющих постоянный
   * комментарий.
   */
  link_ids: string[];
  /**
   * `true`, только когда помечены на удаление ВСЕ рёбра группы. Спека
   * `etn.thoughts.neighbors`: строка-представитель помечается корзиной не
   * раньше, чем вся её группа (ошибка 16aaa252).
   */
  all_marked_for_deletion: boolean;
}

/**
 * Группы параллельных рёбер для строк страницы {@link getNeighbors} (ошибка
 * 16aaa252): `id` мысли-соседа → видимые рёбра группы и агрегат корзины.
 *
 * Запрос — тот же внутренний SELECT, что у страницы (одна точка правды по
 * `showInactive`/`showTrash`/`link_filter`), суженный до мыслей страницы: окно
 * `representative_rank` на суженном наборе даёт те же группы. Сосед без строк в
 * результате в карту не попадает — вызывающий считает такую строку группой из
 * одного ребра-представителя.
 */
export function getNeighborLinkGroups(
  ndb: NetworkDb,
  thoughtId: string,
  dir: FocusDir,
  opts: NeighborOptions = {},
  thoughtIds: readonly string[],
): Map<string, NeighborLinkGroup> {
  const groups = new Map<string, NeighborLinkGroup>();
  if (thoughtIds.length === 0) return groups;
  const { sort } = resolveSortOrder(opts);
  const { sql: inner, params } = buildNeighborLinksSelect(
    ndb,
    dir,
    sort,
    opts,
    thoughtId,
    thoughtIds,
  );
  const rows = ndb
    .prepare(
      `WITH neighbor_links AS (\n${inner}\n)\n` +
        `SELECT id, link_id, link_marked_for_deletion\nFROM neighbor_links\n` +
        `ORDER BY id ASC, link_id ASC`,
    )
    .all(...params) as Array<{ id: string; link_id: string; link_marked_for_deletion: number }>;
  for (const row of rows) {
    let group = groups.get(row.id);
    if (group === undefined) {
      group = { link_ids: [], all_marked_for_deletion: true };
      groups.set(row.id, group);
    }
    group.link_ids.push(row.link_id);
    if (row.link_marked_for_deletion === 0) group.all_marked_for_deletion = false;
  }
  return groups;
}

/**
 * Постоянные комментарии рёбер одним запросом (ошибка 16aaa252):
 * `link_id` → `comment_id`. Возвращаются только рёбра, у которых постоянный
 * комментарий есть; правило выбора (представитель, иначе наименьший `link_id`
 * группы) применяет вызывающий — MCP-аннотация соседей, спека
 * `etn.thoughts.neighbors`.
 *
 * Логическая идентичность постоянного комментария — его владелец (миграция 048
 * сводит id к детерминированному от `(owner_type, owner_id)`), но легаси-ряд
 * без нормализации мог остаться: победитель кросс-слойного дубля выбирается тем
 * же порядком, что в `getPermanentRow` (ближайший слой, затем
 * `updated_at`/`version`/`id`), поэтому карта отдаёт ровно один id на ребро —
 * тот, что даёт `getPermanentPreview`.
 */
export function getLinkPermanentCommentIds(
  ndb: NetworkDb,
  linkIds: readonly string[],
): Map<string, string> {
  const result = new Map<string, string>();
  const uniqueIds = [...new Set(linkIds)];
  if (uniqueIds.length === 0) return result;
  const placeholders = uniqueIds.map(() => '?').join(',');
  const rows = ndb
    .prepare(
      `SELECT c.owner_id AS link_id, c.id AS comment_id
         FROM comments_v c
         JOIN layer_chain lc ON lc.layer_id = c.layer_id
        WHERE c.owner_type = 'link' AND c.kind = 'permanent'
          AND c.owner_id IN (${placeholders})
        ORDER BY c.owner_id ASC, lc.depth ASC, c.updated_at DESC, c.version DESC, c.id ASC`,
    )
    .all(...uniqueIds) as Array<{ link_id: string; comment_id: string }>;
  for (const row of rows) {
    // Первая строка владельца — видимая версия (порядок getPermanentRow).
    if (!result.has(row.link_id)) result.set(row.link_id, row.comment_id);
  }
  return result;
}

/**
 * List a thought's parents, children, or siblings (docs/03-server-api.md §6.7).
 *
 * Parents are sources of links targeting the thought; children are targets of
 * links originating at it; siblings are thoughts sharing at least one parent
 * (excluding the thought itself). Inactive thoughts and links are filtered out
 * unless `opts.showInactive` is set.
 *
 * The result is deduplicated by thought (errors 7102308b / 08-ui-spec zones):
 * a neighbour reached through several parallel links is returned once, so
 * `offset`/`limit` page over thoughts and `countNeighbors` counts thoughts, not
 * links. The representative link fields (`link_id`/`link_type_id`/…) belong to
 * ONE real edge of the collapsed group — preferring a live, then a non-trashed,
 * then the smallest-`link_id` edge, chosen by `ROW_NUMBER()`/
 * `representative_rank` (see {@link buildNeighborLinksSelect}), not `MIN`
 * aggregates over the group.
 */
export function getNeighbors(
  ndb: NetworkDb,
  thoughtId: string,
  dir: FocusDir,
  opts: NeighborOptions = {},
): FocusNeighbor[] {
  if (!FOCUS_DIRS.includes(dir)) {
    throw new EtnError('VALIDATION_ERROR', `invalid dir: ${String(dir)}`, { field: 'dir' });
  }
  const { sort, order } = resolveSortOrder(opts);
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;

  const { sql, params } = buildNeighborsQuery(ndb, dir, sort, order, opts, thoughtId);
  const rows = ndb
    .prepare(`${sql} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as NeighborRow[];
  return rows.map(rowToNeighbor);
}

/**
 * Count a thought's parents/children/siblings matching the same filters as
 * {@link getNeighbors}, ignoring `limit`/`offset` (docs/03-server-api.md §6.7,
 * bug fix 0.6.3). {@link getNeighbors} pages its result with a default
 * `limit` of 50; without this companion count, callers had no way to tell a
 * fully-returned neighbour list from one silently cut off at the page size —
 * `GET /thoughts/{id}/neighbors` and `etn.thoughts.neighbors` both reported
 * `total = returned.length`, so a thought with more neighbours than the page
 * size looked complete when it was not (an agent walking the graph via
 * neighbours could wrongly conclude the extra thoughts were orphaned).
 *
 * Reuses {@link buildNeighborsQuery} verbatim (wrapped in `COUNT(*)`) so the
 * count and the page can never disagree on which rows match. The query collapses
 * every parallel group to its representative (`representative_rank = 1`, error
 * 7102308b), so the count is the number of UNIQUE thoughts, not of parallel
 * links — matching the clouds the zone actually shows.
 */
export function countNeighbors(
  ndb: NetworkDb,
  thoughtId: string,
  dir: FocusDir,
  opts: NeighborOptions = {},
): number {
  if (!FOCUS_DIRS.includes(dir)) {
    throw new EtnError('VALIDATION_ERROR', `invalid dir: ${String(dir)}`, { field: 'dir' });
  }
  const { sort, order } = resolveSortOrder(opts);
  const { sql, params } = buildNeighborsQuery(ndb, dir, sort, order, opts, thoughtId);
  const row = ndb.prepare(`SELECT COUNT(*) AS c FROM (${sql})`).get(...params) as { c: number };
  return row.c;
}

/** Options for {@link focus}. */
export interface FocusOptions {
  /** Include inactive thoughts/links when true (preferences.show_inactive). */
  showInactive?: boolean;
  /**
   * Include trashed (marked-for-deletion) thoughts/links when true
   * (preferences.show_trash, задача 77923b49). Defaults to `true`.
   */
  showTrash?: boolean;
  /**
   * Фильтр обхода по типам связей (задача c965ad03, 0.8.1): зоны фокуса
   * наполняются только по рёбрам выбранных типов (+структурные при
   * `include_structural`), рёбра и индикаторы направлений — те же типы.
   */
  linkFilter?: LinkTypeFilterInput;
}

/**
 * Focus a thought (docs/03-server-api.md §6.2). Records the user's view
 * (`thought_views.last_viewed_at`) and returns the focused thought plus its
 * parents, children and siblings, ordered by the user's stored focus-zone
 * preference for each direction (default `created`/`asc`).
 *
 * The current focus id is **not** persisted server-side — it is a client L4
 * state (docs/11-settings-and-state.md §2). Only the view mark is.
 *
 * Throws `NOT_FOUND` (404) if the thought does not exist.
 */
export function focus(
  ndb: NetworkDb,
  userId: string,
  thoughtId: string,
  opts: FocusOptions = {},
): FocusResponse {
  const focused = getThoughtOrThrow(ndb, thoughtId);
  const showInactive = opts.showInactive === true;
  const showTrash = opts.showTrash !== false;
  const now = new Date().toISOString();

  // Record the view mark (upsert). audience=user event emitted by the realtime layer.
  ndb.transaction(() => {
    ndb
      .prepare(
        `INSERT INTO thought_views (user_id, thought_id, last_viewed_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, thought_id) DO UPDATE SET last_viewed_at = excluded.last_viewed_at`,
      )
      .run(userId, thoughtId, now);
  });

  const dirs: FocusDir[] = ['parents', 'children', 'siblings'];
  const grouped: Record<FocusDir, FocusNeighbor[]> = {
    parents: [],
    children: [],
    siblings: [],
    // `both` (0.7.2) lives only in the MCP `etn.thoughts.neighbors` facade —
    // the REST focus response keeps the original trio, so the key is present
    // for the type but the array stays empty here.
    both: [],
  };
  // Read the stored sort preferences per zone; siblings is not manually
  // orderable but does store a sort/order selection (03-server-api.md §6.8).
  const parentPref = readFocusPref(ndb, userId, thoughtId, 'parents');
  const childPref = readFocusPref(ndb, userId, thoughtId, 'children');
  const siblingPref = readFocusPref(ndb, userId, thoughtId, 'siblings');
  const prefs: Record<FocusDir, { sort: SortKind; order: SortOrder } | null> = {
    parents: parentPref,
    children: childPref,
    siblings: siblingPref,
    both: null,
  };
  for (const dir of dirs) {
    grouped[dir] = getNeighbors(ndb, thoughtId, dir, {
      userId,
      showInactive,
      showTrash,
      sort: prefs[dir]?.sort,
      order: prefs[dir]?.order,
      linkFilter: opts.linkFilter,
    });
  }
  // Zone exclusivity (08-ui-spec.md §2.1): a thought may appear in at most one
  // zone. Priority: focus (never a neighbour) > parents > children > siblings —
  // e.g. a thought that is both a child of the focus and of a focus's parent is
  // listed in «Низ» only. Also collapses duplicate rows from parallel links of
  // different types. Edges still cover all visible thoughts, so links to a
  // thought's other roles keep drawing.
  const taken = new Set<string>([thoughtId]);
  for (const dir of dirs) {
    grouped[dir] = grouped[dir].filter((n) => {
      if (taken.has(n.id)) return false;
      taken.add(n.id);
      return true;
    });
  }
  // Every active link among the visible thoughts (focus + parents + children +
  // siblings) — for the canvas to draw links between any two visible clouds,
  // not only those incident to the focus.
  const visibleIds = [
    thoughtId,
    ...grouped.parents.map((n) => n.id),
    ...grouped.children.map((n) => n.id),
    ...grouped.siblings.map((n) => n.id),
  ];
  // Projection lives in `link-service` (`toFocusEdge`) — one place for the
  // focus edges and the structures `/thoughts/edges` response, so a new edge
  // field cannot reach only one of them (ошибка 355319d4 came from exactly
  // that kind of drift).
  const edges = getEdgesAmong(ndb, visibleIds, showInactive, opts.linkFilter, showTrash).map(
    toFocusEdge,
  );
  // Whether each visible thought has any incoming/outgoing link at all —
  // drives the top/bottom ellipse fill so chains are visible off-screen.
  const directions = getLinkDirections(ndb, visibleIds, opts.linkFilter, showTrash);
  const annotate = (n: FocusNeighbor): FocusNeighbor => {
    const d = directions.get(n.id) ?? { has_in: false, has_out: false };
    return { ...n, has_incoming: d.has_in, has_outgoing: d.has_out };
  };
  return {
    focused,
    parents: grouped.parents.map(annotate),
    children: grouped.children.map(annotate),
    siblings: grouped.siblings.map(annotate),
    edges,
    sorts: {
      parents: { sort: parentPref?.sort ?? 'created', order: parentPref?.order ?? 'asc' },
      children: { sort: childPref?.sort ?? 'created', order: childPref?.order ?? 'asc' },
      siblings: { sort: siblingPref?.sort ?? 'created', order: siblingPref?.order ?? 'asc' },
    },
  };
}
