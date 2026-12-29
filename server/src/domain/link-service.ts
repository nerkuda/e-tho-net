/**
 * Link domain service (task C4, docs/03-server-api.md §7).
 *
 * Links are directed (`source_id` → `target_id`). Self-loops are rejected
 * (422 `VALIDATION_ERROR`) and duplicate typed pairs are rejected (409
 * `DUPLICATE`). Because SQLite treats `NULL` as distinct inside a UNIQUE index,
 * the duplicate guard for untyped (`type_id IS NULL`) links is enforced here in
 * addition to the schema constraint (docs/02-data-model.md §3.6, §7.1).
 *
 * Mutating calls accept an optional `expectedVersion` for the `If-Match`
 * optimistic-concurrency contract and reject mismatches with
 * `VERSION_CONFLICT`.
 */

import { randomUUID } from 'node:crypto';

import {
  EtnError,
  type FocusEdge,
  type IconKind,
  type Link,
  type LinkCreateInput,
  type LinkDeletionCheckResult,
  type LinkStyle,
  type LinkTypeFilterInput,
  type LinkUpdateInput,
  type MutationWarning,
  type ThoughtLinkItem,
  type ThoughtLinksGrouped,
  type ThoughtRef,
  type UntypedLinkItem,
} from '@etn/shared';

import {
  activeEditDate,
  assertMetadataDatesOrder,
  creationHistoryMoment,
  editHistoryMoment,
  resolveEditDate,
  resolveMetadataDates,
  withEditDate,
} from './history-date.js';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeTombstone } from '../db/layer-write.js';
import { listLinkChildHoldingLayers, listLinkHoldingLayers } from './holding-layers.js';
import {
  findLinkTripleRow,
  findTripleSlotRow,
  materializeLiveLinkShadow,
  restoreLinkRow,
  throwTripleSlotTaken,
} from './link-live-triple.js';
import {
  enforceOwnerDependantsLocks,
  enforceOwnerRepointLocks,
  purgeOwnerDependants,
  repointOwnerDependantsInLayer,
  tombstoneOwnerDependants,
  type DeletedAttachmentSnapshot,
} from './owner-cleanup.js';
import { assertLinkTypeAssignable } from './link-type-service.js';
import { upsertPermanentComment } from './comment-service.js';
import { enforceLinkLock } from './lock-service.js';
import { setPropertyValues } from './property-service.js';
import { queueTaskReparse } from './task-projection.js';
import { linkTypeFilterClause } from './type-hierarchy.js';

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

/** Raw `links` row (INTEGER booleans). */
export interface LinkRow {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string | null;
  color: string | null;
  style: string | null;
  width: number | null;
  active: number;
  marked_for_deletion: number;
  marked_for_deletion_at: string | null;
  marked_for_deletion_by: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Convert a raw row into a {@link Link}. */
export function rowToLink(row: LinkRow): Link {
  return {
    id: row.id,
    source_id: row.source_id,
    target_id: row.target_id,
    type_id: row.type_id,
    color: row.color,
    style: row.style as LinkStyle | null,
    width: row.width,
    active: row.active === 1,
    marked_for_deletion: row.marked_for_deletion === 1,
    marked_for_deletion_at: row.marked_for_deletion_at,
    marked_for_deletion_by: row.marked_for_deletion_by,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/** Raw incident-link row: a link joined with its type and the opponent thought. */
interface IncidentLinkRow {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string | null;
  color: string | null;
  style: string | null;
  width: number | null;
  active: number;
  marked_for_deletion: number;
  marked_for_deletion_at: string | null;
  marked_for_deletion_by: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
  name_forward: string | null;
  name_reverse: string | null;
  other_id: string;
  other_title: string;
  other_type_id: string | null;
  other_icon: string | null;
  other_icon_kind: string;
  other_icon_attachment_id: string | null;
  /** HEX-цвет символа иконки противоположной мысли (задача 4105bd6a). */
  other_icon_color: string | null;
  other_active: number;
  other_marked_for_deletion: number;
  other_fg_color: string | null;
  other_bg_color: string | null;
  other_font_bold: number;
  other_font_italic: number;
  other_font_underline: number;
  other_font_strike: number;
  other_font_manual: number;
  /** 'parent' — opponent is the link source; 'child' — opponent is the target. */
  side: 'parent' | 'child';
}

/** Build a {@link ThoughtRef} for the opponent thought of an incident link. */
function incidentRowToRef(row: IncidentLinkRow): ThoughtRef {
  const fm = row.other_font_manual;
  return {
    id: row.other_id,
    title: row.other_title,
    type_id: row.other_type_id,
    icon: row.other_icon,
    icon_kind: row.other_icon_kind as IconKind,
    icon_attachment_id: row.other_icon_attachment_id,
    icon_color: row.other_icon_color,
    active: row.other_active === 1,
    marked_for_deletion: row.other_marked_for_deletion === 1,
    fg_color: row.other_fg_color,
    bg_color: row.other_bg_color,
    font_bold: readFont(fm, FONT_BOLD_BIT, row.other_font_bold),
    font_italic: readFont(fm, FONT_ITALIC_BIT, row.other_font_italic),
    font_underline: readFont(fm, FONT_UNDERLINE_BIT, row.other_font_underline),
    font_strike: readFont(fm, FONT_STRIKE_BIT, row.other_font_strike),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Sentinel substituting for a NULL `type_id` in duplicate-detection queries so
 * NULL-typed links compare equal among themselves. Any character that cannot
 * occur in a UUID works.
 */
const NULL_TYPE_SENTINEL = '\u0000';

/** Return `typeId` or the NULL sentinel (for `ifnull` comparisons). */
function typeIdOrSentinel(typeId: string | null | undefined): string {
  return typeId ?? NULL_TYPE_SENTINEL;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/** Return a link by id, or `null` when absent. */
export function getLink(ndb: NetworkDb, id: string): Link | null {
  const row = ndb.prepare('SELECT * FROM links_v WHERE id = ? LIMIT 1').get(id) as
    LinkRow | undefined;
  return row ? rowToLink(row) : null;
}

/** Return a link or throw `NOT_FOUND` (404). */
export function getLinkOrThrow(ndb: NetworkDb, id: string): Link {
  const link = getLink(ndb, id);
  if (!link) {
    // `link_id` в деталях — единое правило ошибок элемента пакета
    // (`links.invert`): по нему агент понимает, какое ребро отвергнуто.
    throw new EtnError('NOT_FOUND', `link ${id} not found`, { entity: 'link', id, link_id: id });
  }
  return link;
}

/**
 * List every link between two thoughts (either direction excluded — this is a
 * directed lookup from `sourceId` to `targetId`). Backs the
 * `unlink_from_focus` batch operation (03-server-api.md §6.6).
 *
 * @param typeId - when provided, only links of that type are returned;
 *   `null` matches untyped links only, `undefined` (default) matches any type.
 */
export function findLinksBetween(
  ndb: NetworkDb,
  sourceId: string,
  targetId: string,
  typeId?: string | null,
): Link[] {
  const rows =
    typeId === undefined
      ? (ndb
          .prepare('SELECT * FROM links_v WHERE source_id = ? AND target_id = ?')
          .all(sourceId, targetId) as LinkRow[])
      : (ndb
          .prepare(
            `SELECT * FROM links_v WHERE source_id = ? AND target_id = ? AND ifnull(type_id, ?) = ?`,
          )
          .all(sourceId, targetId, NULL_TYPE_SENTINEL, typeIdOrSentinel(typeId)) as LinkRow[]);
  return rows.map(rowToLink);
}

/**
 * Every incoming link of a thought (links where it is the target), any type,
 * active or not. Backs the `set_only_parents` batch operation
 * (03-server-api.md §6.6, L22).
 */
export function incomingLinksOf(ndb: NetworkDb, thoughtId: string): Link[] {
  const rows = ndb
    .prepare('SELECT * FROM links_v WHERE target_id = ?')
    .all(thoughtId) as LinkRow[];
  return rows.map(rowToLink);
}

/**
 * Returns every link whose both ends are in `ids` (the visible thoughts of a
 * focus response), optionally including inactive ones. Used to draw all links
 * among the visible clouds — not just those incident to the focus.
 *
 * Задача c965ad03 (0.8.1): `linkFilter` ограничивает типы возвращаемых рёбер
 * (типы с потомками + опционально структурные) — фокус-ответ с фильтром не
 * должен рисовать линии, которые обход отфильтровал.
 *
 * `showTrash` (задача 77923b49, 0.8.2): `false` прячет рёбра, помеченные на
 * удаление, — настройка сети «Показывать содержимое корзины». По умолчанию
 * `true` (пометка видна, как после 355319d4).
 */
export function getEdgesAmong(
  ndb: NetworkDb,
  ids: string[],
  showInactive: boolean,
  linkFilter?: LinkTypeFilterInput,
  showTrash = true,
): Link[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const typeClause = linkTypeFilterClause(ndb, linkFilter, 'l');
  const typeSql = typeClause === null ? '' : ` AND ${typeClause.sql}`;
  const typeParams = typeClause === null ? [] : typeClause.params;
  const rows = ndb
    .prepare(
      `SELECT l.* FROM links_v l
       WHERE l.source_id IN (${placeholders}) AND l.target_id IN (${placeholders})
         AND (l.active = 1 OR ?) AND (l.marked_for_deletion = 0 OR ?)${typeSql}`,
    )
    .all(
      ...ids,
      ...ids,
      showInactive ? 1 : 0,
      showTrash ? 1 : 0,
      ...typeParams,
    ) as LinkRow[];
  return rows.map(rowToLink);
}

/**
 * Project a link onto the {@link FocusEdge} DTO — the shape carried by
 * `focus.edges` (03-server-api.md §6.2) and `POST /thoughts/edges`
 * (§6.12). Single place for the projection so the two responses can never
 * drift apart: the trash flag (`link_marked_for_deletion`, ошибка 355319d4)
 * was added here once and reaches both call sites.
 */
export function toFocusEdge(l: Link): FocusEdge {
  return {
    id: l.id,
    source_id: l.source_id,
    target_id: l.target_id,
    type_id: l.type_id,
    // Trash flag: the edge is still drawn, but marked (dimmed/dashed + trash
    // badge), never hidden — symmetry with a marked thought.
    link_marked_for_deletion: l.marked_for_deletion,
    // Per-link line-style override (null = inherit from the type); 08-ui-spec.md §6.9.
    color: l.color,
    style: l.style,
    width: l.width,
  };
}

/**
 * For each id, whether it has any active incoming / outgoing link at all —
 * drives the top/bottom ellipse fill of a cloud so the user can see that a
 * thought continues the chain even when its other links are off-screen.
 *
 * Задача c965ad03 (0.8.1): `linkFilter` ограничивает типы учитываемых рёбер —
 * с фильтром эллипсы показывают раскрываемость по тем же типам, по которым
 * ходит обход.
 *
 * `showTrash` (задача 77923b49, ошибка 331ffb94, 0.8.2): `false` — настройка
 * сети «Показывать содержимое корзины» выключена, и эллипс обязан обещать
 * ровно тот уровень, который отдаст раскрытие. Поэтому не считаются ни рёбра
 * с `marked_for_deletion`, ни рёбра, ведущие в помеченную на удаление мысль
 * (узел дерева/фокус её не покажет). По умолчанию `true` — прежнее поведение.
 */
export function getLinkDirections(
  ndb: NetworkDb,
  ids: string[],
  linkFilter?: LinkTypeFilterInput,
  showTrash = true,
): Map<string, { has_in: boolean; has_out: boolean }> {
  const result = new Map<string, { has_in: boolean; has_out: boolean }>();
  if (ids.length === 0) return result;
  for (const id of ids) result.set(id, { has_in: false, has_out: false });
  const placeholders = ids.map(() => '?').join(',');
  const typeClause = linkTypeFilterClause(ndb, linkFilter, 'l');
  const typeSql = typeClause === null ? '' : ` AND ${typeClause.sql}`;
  const typeParams = typeClause === null ? [] : typeClause.params;
  // Скрытая корзина прячет и помеченный сосед по ребру: узел не попадёт в
  // выдачу (`getHierarchy`/`getNeighbors` фильтруют мысль тем же флагом), а
  // эллипс без этого условия остался бы заполненным — «обещание» пустой ветви.
  const trashSql = showTrash
    ? ''
    : ` AND NOT EXISTS (SELECT 1 FROM thoughts_v tv WHERE tv.marked_for_deletion = 1
         AND (tv.id = l.source_id OR tv.id = l.target_id))`;
  const rows = ndb
    .prepare(
      `SELECT l.source_id, l.target_id FROM links_v l WHERE l.active = 1
         AND (l.marked_for_deletion = 0 OR ?)
         AND (l.source_id IN (${placeholders}) OR l.target_id IN (${placeholders}))${typeSql}${trashSql}`,
    )
    .all(
      showTrash ? 1 : 0,
      ...ids,
      ...ids,
      ...typeParams,
    ) as Array<{ source_id: string; target_id: string }>;
  for (const row of rows) {
    const src = result.get(row.source_id);
    if (src !== undefined) src.has_out = true;
    const tgt = result.get(row.target_id);
    if (tgt !== undefined) tgt.has_in = true;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * Create a directed link (docs/03-server-api.md §7.1).
 *
 * Throws:
 *   * `VALIDATION_ERROR` (422) for a self-loop (`source_id = target_id`);
 *   * `NOT_FOUND` (404) if either endpoint or the referenced link type is unknown;
 *   * `DUPLICATE` (409) if an equivalent link already exists (typed or untyped).
 *
 * `options.warnings` — коллектор предупреждений записи (требование 822a9149):
 * когда `input.comment` перезаписывает постоянный комментарий ВОССТАНОВЛЕННОГО
 * из корзины ребра, потеря живых трансклюзий даёт `TRANSCLUSION_LOST`.
 */
export function createLink(
  ndb: NetworkDb,
  input: LinkCreateInput,
  actorUserId: string,
  options: { warnings?: MutationWarning[] } = {},
): Link {
  if (input.source_id === input.target_id) {
    throw new EtnError('VALIDATION_ERROR', 'a link cannot connect a thought to itself', {
      source_id: input.source_id,
    });
  }
  const typeId = input.type_id ?? null;

  const write = (): Link => ndb.transaction(() => {
    // Both endpoints must exist.
    const src = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(input.source_id);
    if (!src) {
      throw new EtnError('NOT_FOUND', `source thought ${input.source_id} not found`, {
        entity: 'thought',
        id: input.source_id,
      });
    }
    const tgt = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(input.target_id);
    if (!tgt) {
      throw new EtnError('NOT_FOUND', `target thought ${input.target_id} not found`, {
        entity: 'thought',
        id: input.target_id,
      });
    }
    // Захват мысли-конца блокирует изменение связей с ней (f8d55c19).
    enforceLinkLock(ndb, null, actorUserId, [input.source_id, input.target_id]);
    if (typeId !== null) {
      // The root type is never assignable to links (L21, docs/08-ui-spec.md §8.1).
      assertLinkTypeAssignable(ndb, typeId);
    }
    // Duplicate guard по тройке среди ЖИВЫХ рёбер (требование 4591f837,
    // миграция 029): живой дубль отвергается, а ребро той же тройки в корзине
    // создание не блокирует — оно восстанавливается (комментарий сохраняется);
    // иначе вставка упиралась бы в partial-UNIQUE-индекс, который освобождает
    // тройку лишь для надгробия слоя.
    const twin = findLinkTripleRow(ndb, input.source_id, input.target_id, typeId);
    if (twin !== null && !twin.marked_for_deletion) {
      throw new EtnError('DUPLICATE', 'an equivalent link already exists', {
        source_id: input.source_id,
        target_id: input.target_id,
        type_id: typeId,
      });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const hist = creationHistoryMoment(ndb, { nowMs, now });
    let id: string;
    if (twin !== null) {
      // Корзинное ребро той же тройки восстанавливается, а не дублируется
      // (требование 4591f837). Запрошенные входом атрибуты применяются при
      // восстановлении (аудит 12.12.2026): раньше ветка молча их теряла, и
      // создание связи с `position`/`color`/`style`/`width`/`active` возвращало
      // ребро с прежними значениями. Не переданный атрибут остаётся прежним —
      // восстановление «как было».
      enforceLinkLock(ndb, twin.id, actorUserId);
      restoreLinkRow(ndb, twin.id, actorUserId, {
        ...(input.position === undefined ? {} : { position: input.position }),
        ...(input.color === undefined ? {} : { color: input.color }),
        ...(input.style === undefined ? {} : { style: input.style }),
        ...(input.width === undefined ? {} : { width: input.width }),
        ...(input.active === undefined ? {} : { active: input.active }),
      });
      id = twin.id;
    } else {
      id = randomUUID();
      ndb
        .prepare(
          `INSERT INTO links (id, layer_id, source_id, target_id, type_id, position, color, style, width, active, version,
                            created_at, updated_at, created_by, updated_by,
                            created_at_ms, updated_at_ms,
                            content_changed_at, actuality_changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          ndb.layerId,
          input.source_id,
          input.target_id,
          typeId,
          input.position ?? 0,
          input.color ?? null,
          input.style ?? null,
          input.width ?? null,
          input.active === false ? 0 : 1,
          hist.now,
          now,
          actorUserId,
          actorUserId,
          hist.nowMs,
          nowMs,
          hist.now,
          hist.now,
        );
    }
    // Task 053751b5 (0.7.2) — extend createLink to take `properties`/`comment`
    // so the batch `etn.thoughts.write` tool and other callers can write
    // knowledge onto the link in the same transaction. Both are optional;
    // setPropertyValues already runs all property writes in one SQL
    // transaction with the usual NOT_FOUND/VALIDATION_ERROR semantics, so a
    // failure there rolls back the link INSERT above.
    if (input.properties !== undefined && Object.keys(input.properties).length > 0) {
      setPropertyValues(ndb, 'link', id, input.properties, actorUserId);
    }
    if (input.comment !== undefined) {
      // Видимый постоянный комментарий — единым доменным помощником (задача
      // 35f01958): строка ищется ПО ВЛАДЕЛЬЦУ, а не по вычисленному
      // `permanentCommentId`. У восстановленного из корзины ребра комментарий
      // сохраняется, у перенесённого инверсией в слое (`b2eefbfb`) его `id`
      // остался от старого владельца — расчётный id дал бы `DUPLICATE` или
      // второй комментарий вместо обновления того же самого.
      upsertPermanentComment(ndb, 'link', id, input.comment, actorUserId, {
        ...(options.warnings === undefined ? {} : { warnings: options.warnings }),
      });
    }
    return getLinkOrThrow(ndb, id);
  });
  if (input.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(input.edit_date), write);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/**
 * Patch a link (docs/03-server-api.md §7.1). Last-write-wins per field.
 * `source_id`/`target_id` must be provided together — swapping them inverts
 * the link's direction.
 *
 * S14 (13-layers.md §6.1): in a working layer an endpoint change is NOT an
 * `UPDATE` — the link's identity is its `id`, but its meaning is the triple
 * `(source_id, target_id, type_id)`, so re-pointing it tombstones the old row
 * and inserts a new link under a new `id` (version 1, no ancestor —
 * `base_version` 0). Since requirement 1f1200a1 (revision 14.12.2026) the
 * dependants of the old identity do NOT follow it into the grave: they move to
 * the new id (same logical rows, owner changed — `b2eefbfb`). The returned link
 * carries the new `id`; callers that emit events must treat the change as
 * delete + create. In the base layer and for no-op endpoint values the plain
 * in-place `UPDATE` semantics stay.
 *
 * Resolution order of the resulting triple (revision 14.12.2026): a live shadow
 * of the old link in a child working layer is a 409 (`details.status: 409`,
 * `details.holding_layers`); a live visible duplicate of the resulting triple is
 * `DUPLICATE` 409 (`details.existing_link_id`); a basket row occupying the
 * triple slot of the current layer is 422 `VALIDATION_ERROR` (`duplicate
 * edges`). All of them fire before any write.
 *
 * Throws:
 *   * `NOT_FOUND` (404) if the link does not exist;
 *   * `VERSION_CONFLICT` (409) if `expectedVersion` is set and does not match;
 *   * `VALIDATION_ERROR` (422) for a one-sided endpoint change or a self-loop;
 *   * `DUPLICATE` (409) if changing the endpoints or `type_id` produces a pair
 *     that already exists.
 */
export function updateLink(
  ndb: NetworkDb,
  id: string,
  changes: LinkUpdateInput,
  expectedVersion: number | undefined,
  actorUserId: string,
  deletedAttachments?: DeletedAttachmentSnapshot[],
): Link {
  // Ручные даты метаданных (волна 24б, ошибка a1b2ea26, требование 233d7c63):
  // формат и запрет будущего проверяются сразу, порядок — в транзакции по
  // текущей/новой дате создания.
  const metadataDates = resolveMetadataDates(changes);
  const write = (): Link => ndb.transaction(() => {
    enforceLinkLock(ndb, id, actorUserId, [
      ...(changes.source_id === undefined ? [] : [changes.source_id]),
      ...(changes.target_id === undefined ? [] : [changes.target_id]),
    ]);
    const current = getLinkOrThrow(ndb, id);
    // Смена концов в рабочем слое переносит зависимости владельца за новым
    // id: захват переносимых комментариев/привязок/вложений проверяется до
    // сверки версии и до первой записи `repointLinkInLayer` (остаток 4ba7e788,
    // блокер Б — порядок «захват → версия»; при чужом захвате и устаревшем
    // expected_version отвечает LOCKED с держателем).
    if (
      !isBaseContext(ndb) &&
      changes.source_id !== undefined &&
      changes.target_id !== undefined &&
      (changes.source_id !== current.source_id || changes.target_id !== current.target_id)
    ) {
      enforceOwnerRepointLocks(ndb, 'link', id, actorUserId);
    }
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'link version mismatch', {
        entity: 'link',
        id,
        link_id: id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    assertMetadataDatesOrder(metadataDates, current.created_at);

    // Endpoint change (inversion): both ids must arrive together and both
    // thoughts must exist; a self-loop is rejected exactly as on create.
    const endpointsChanging =
      changes.source_id !== undefined || changes.target_id !== undefined;
    if (endpointsChanging) {
      if (changes.source_id === undefined || changes.target_id === undefined) {
        throw new EtnError('VALIDATION_ERROR', 'source_id and target_id must change together', {
          link_id: id,
        });
      }
      if (changes.source_id === changes.target_id) {
        throw new EtnError('VALIDATION_ERROR', 'a link cannot connect a thought to itself', {
          link_id: id,
          source_id: changes.source_id,
        });
      }
      for (const [role, endpointId] of [
        ['source', changes.source_id],
        ['target', changes.target_id],
      ] as const) {
        const exists = ndb.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(endpointId);
        if (!exists) {
          throw new EtnError('NOT_FOUND', `${role} thought ${endpointId} not found`, {
            entity: 'thought',
            id: endpointId,
          });
        }
      }
    }
    const newSourceId = changes.source_id ?? current.source_id;
    const newTargetId = changes.target_id ?? current.target_id;
    // A PATCH that repeats the current endpoint values does not re-point the
    // link — identity must not flip for a no-op (§6.1).
    const endpointsRepointed =
      endpointsChanging &&
      (newSourceId !== current.source_id || newTargetId !== current.target_id);

    let newTypeId = current.type_id;
    if (changes.type_id !== undefined) {
      newTypeId = changes.type_id;
    }
    // If type_id is changing, verify the new type exists and is not the root
    // (the root is never assignable, L21).
    if (changes.type_id !== undefined && newTypeId !== null) {
      assertLinkTypeAssignable(ndb, newTypeId);
    }
    // Инварианты РЕЗУЛЬТИРУЮЩЕЙ тройки — до любой мутации (пакет `links.invert`
    // обязан откатиться целиком, а состояние — остаться прежним).
    const tripleChanging =
      (changes.type_id !== undefined || endpointsChanging) &&
      (newSourceId !== current.source_id ||
        newTargetId !== current.target_id ||
        newTypeId !== current.type_id);
    if (tripleChanging) {
      // 409 живая тень старого ребра в дочерних слоях (требование b2eefbfb,
      // ревизия 14.12.2026). Смена концов в слое — надгробие старой строки;
      // живая строка потомка адресовала бы удалённый предок и воскресла бы
      // следующим merge. Список — только собственные рабочие потомки текущего
      // слоя: `listLinkHoldingLayers` не годится (подмешивает основу и дал бы
      // ложный 409). Приоритет — выше DUPLICATE.
      if (endpointsRepointed && !isBaseContext(ndb)) {
        const holding = listLinkChildHoldingLayers(ndb, id);
        if (holding.length > 0) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'link is held by a live shadow in a child layer and cannot be re-pointed',
            { status: 409, link_id: id, holding_layers: holding },
          );
        }
      }
      // Живой видимый дубль результирующей тройки — 409 DUPLICATE с
      // детерминированным `existing_link_id` (ORDER BY id). Корзинная строка
      // живой не считается: занятый ею слот ловит проверка ниже (422).
      const dup = ndb
        .prepare(
          `SELECT id FROM links_v WHERE source_id = ? AND target_id = ? AND ifnull(type_id, ?) = ?
             AND id <> ? AND marked_for_deletion = 0 ORDER BY id LIMIT 1`,
        )
        .get(newSourceId, newTargetId, NULL_TYPE_SENTINEL, typeIdOrSentinel(newTypeId), id) as
        | { id: string }
        | undefined;
      if (dup !== undefined) {
        throw new EtnError('DUPLICATE', 'an equivalent link already exists', {
          link_id: id,
          source_id: newSourceId,
          target_id: newTargetId,
          type_id: newTypeId,
          existing_link_id: dup.id,
        });
      }
      // Слот тройки в ТЕКУЩЕМ слое держит корзинная строка (уникальный индекс
      // 029): вставка новой строки (слой) или UPDATE на месте (основа) упали бы
      // сырым SQLite — отвечаем внятной 422 через общий помощник.
      const slot = findTripleSlotRow(ndb, newSourceId, newTargetId, newTypeId, ndb.layerId);
      if (slot !== null && slot.id !== id) {
        throwTripleSlotTaken(
          {
            id,
            layer_id: ndb.layerId,
            source_id: newSourceId,
            target_id: newTargetId,
            type_id: newTypeId,
          },
          slot,
        );
      }
    }

    // S14 (13-layers.md §6.1): re-pointing in a working layer is
    // tombstone + insert, not an UPDATE — the base row stays untouched, the
    // layer's final state is "old link deleted, new link created", and the
    // merge replays exactly that.
    if (endpointsRepointed && !isBaseContext(ndb)) {
      return repointLinkInLayer(ndb, current, changes, newTypeId, actorUserId, deletedAttachments);
    }

    const sets: string[] = [];
    const args: unknown[] = [];
    // Поля дат истории (0.18.1, ADR b1a6fe13): содержимое связи — тип и концы
    // (плюс свойства и постоянный комментарий — их пишут property-service и
    // comment-service); актуальность — смена `active`/`marked_for_deletion`.
    // Оформление (color/style/width) содержимым не считается.
    let contentChanged = false;
    let actualityChanged = false;
    let visualChanged = false;
    if (changes.source_id !== undefined) {
      sets.push('source_id = ?');
      args.push(changes.source_id);
    }
    if (changes.target_id !== undefined) {
      sets.push('target_id = ?');
      args.push(changes.target_id);
    }
    if (changes.type_id !== undefined) {
      sets.push('type_id = ?');
      args.push(changes.type_id);
    }
    if (endpointsRepointed || newTypeId !== current.type_id) contentChanged = true;
    if (changes.color !== undefined) {
      visualChanged = true;
      sets.push('color = ?');
      args.push(changes.color);
    }
    if (changes.style !== undefined) {
      visualChanged = true;
      sets.push('style = ?');
      args.push(changes.style);
    }
    if (changes.width !== undefined) {
      visualChanged = true;
      sets.push('width = ?');
      args.push(changes.width);
    }
    if (changes.active !== undefined) {
      sets.push('active = ?');
      args.push(changes.active ? 1 : 0);
      if (changes.active !== current.active) actualityChanged = true;
    }
    // Mark-for-deletion (S13, 02-data-model.md §3.1.2): reversible flag + audit.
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

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const hist = editHistoryMoment(ndb, metadataDates.createdAt ?? current.created_at, { nowMs, now });
    if (metadataDates.createdAt !== undefined) {
      // Ручная «Дата создания» → created_at/created_at_ms (волна 24б).
      sets.push('created_at = ?', 'created_at_ms = ?');
      args.push(metadataDates.createdAt, Date.parse(metadataDates.createdAt));
    }
    if (visualChanged && activeEditDate(ndb) !== undefined) contentChanged = true;
    if (metadataDates.updatedAt !== undefined) {
      // Ручная «Дата изменения» связи перекрывает edit_date: дата истории
      // фактичности — выбранному значению; content_changed_at следует за ней,
      // только если содержимое реально изменилось этим же PATCH.
      sets.push('actuality_changed_at = ?');
      args.push(metadataDates.updatedAt);
      if (contentChanged) {
        sets.push('content_changed_at = ?');
        args.push(metadataDates.updatedAt);
      }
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
    // S4 (13-layers.md §5.1): first edit in a working layer materialises a
    // shadow copy; the UPDATE targets the connection's layer row only. A live
    // duplicate triple in the layer makes the shadow insert impossible — a clear
    // 422 `duplicate edges` instead of a raw SQLite failure (bug a9615f9b).
    materializeLiveLinkShadow(ndb, id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE links SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);

    // Автосубъекты задачи постоянного комментария связи — ОБА её конца
    // (уточнение 2026-11-16): после смены концов пара изменилась, поэтому
    // строки проекции обязаны пере-парситься — иначе панель «Задачи» держит
    // старые концы до правки комментария (ошибка da805de1).
    if (endpointsRepointed) queueLinkPermanentCommentReparse(ndb, id);

    return getLinkOrThrow(ndb, id);
  });
  if (changes.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(changes.edit_date), write);
}

/**
 * Поставить постоянные комментарии связи в очередь пере-парса проекции задач
 * (ошибка da805de1): их строки адресуются обоим концам связи
 * (`task_row_subjects`), а смена концов меняет этот состав. В основе вызывается
 * после UPDATE на месте; в слое — после переноса зависимостей за новым id
 * (комментарии переехали туда вместе с владельцем, `repointLinkInLayer`).
 * Хроно-записи не трогаем — их субъекты берутся только из ID-ссылок строки.
 */
function queueLinkPermanentCommentReparse(ndb: NetworkDb, linkId: string): void {
  const rows = ndb
    .prepare(
      `SELECT id FROM comments_v
        WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'`,
    )
    .all(linkId) as Array<{ id: string }>;
  for (const row of rows) queueTaskReparse(ndb, row.id);
}

/**
 * S14 (13-layers.md §6.1): re-point a link inside a working layer — insert a new
 * link under a new `id` (version 1, `base_version` 0 — no ancestor), then move
 * the visible dependants of the old identity onto it (same logical rows, only
 * `owner_id` changes: comments incl. their `comment_targets`, attachments with
 * the legacy mirror and property values — requirement `b2eefbfb`, revision
 * 14.12.2026), and finally tombstone the old row. The old triple is freed by the
 * partial unique index (migration 029) once the tombstone is in place, so the
 * insert cannot collide with the row it replaces. `position` moves with the
 * link — the manual order is a field of the row itself (T1).
 *
 * The order matters: dependants are read through the layer views, so the old
 * owner must still be visible when they are moved; the leftover sweep
 * (`tombstoneOwnerDependants`) runs AFTER the transfer and therefore does not
 * see the moved rows — it is a safety net against orphans only.
 */
function repointLinkInLayer(
  ndb: NetworkDb,
  current: Link,
  changes: LinkUpdateInput,
  newTypeId: string | null,
  actorUserId: string,
  deletedAttachments?: DeletedAttachmentSnapshot[],
): Link {
  // `position` is not part of the API Link yet (T1 owns its surfacing) —
  // carry it over from the resolved row so the manual order survives a
  // re-point (13-layers.md §6.5: the order is a field of the row itself).
  // Read BEFORE the tombstone: the view hides the row once deleted = 1.
  const winner = ndb
    .prepare('SELECT position FROM links_v WHERE id = ? LIMIT 1')
    .get(current.id) as { position: number } | undefined;
  const position = winner?.position ?? 0;

  const marked = changes.marked_for_deletion !== undefined
    ? changes.marked_for_deletion
    : current.marked_for_deletion;
  const markedChanged = changes.marked_for_deletion !== undefined;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const metadataDates = resolveMetadataDates(changes);
  const hist = editHistoryMoment(ndb, metadataDates.createdAt ?? current.created_at, { nowMs, now });
  // Ручные даты метаданных (волна 24б) переносятся на новую строку связи.
  const createdAt = metadataDates.createdAt ?? hist.now;
  const createdAtMs = metadataDates.createdAt !== undefined ? Date.parse(metadataDates.createdAt) : hist.nowMs;
  const updatedAt = metadataDates.updatedAt ?? now;
  const updatedAtMs = metadataDates.updatedAt !== undefined ? Date.parse(metadataDates.updatedAt) : nowMs;
  const historyAt = metadataDates.updatedAt ?? hist.now;
  const newId = randomUUID();
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, type_id, position, color, style, width,
                          active, marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
                          version, created_at, updated_at, created_by, updated_by,
                          created_at_ms, updated_at_ms,
                          content_changed_at, actuality_changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId,
      ndb.layerId,
      changes.source_id ?? current.source_id,
      changes.target_id ?? current.target_id,
      newTypeId,
      position,
      changes.color !== undefined ? changes.color : current.color,
      changes.style !== undefined ? changes.style : current.style,
      changes.width !== undefined ? changes.width : current.width,
      (changes.active !== undefined ? changes.active : current.active) ? 1 : 0,
      marked ? 1 : 0,
      markedChanged ? (marked ? now : null) : current.marked_for_deletion_at,
      markedChanged ? (marked ? actorUserId : null) : current.marked_for_deletion_by,
      createdAt,
      updatedAt,
      actorUserId,
      actorUserId,
      createdAtMs,
      updatedAtMs,
      historyAt,
      historyAt,
    );
  // Dependants move with the knowledge, not with the dead identity: the same
  // rows (ids/`comment_id` preserved) change only their `owner_id`. Ancestor
  // rows are materialised into this layer first — no row copying.
  repointOwnerDependantsInLayer(ndb, 'link', current.id, newId, actorUserId);
  // The old identity dies in this layer: the base row stays untouched, the
  // merge replays "old link deleted, new link created".
  materializeTombstone(ndb, 'links', current.id);
  // Safety net: whatever stayed visible behind the old id (the moved rows are
  // no longer seen by it) must not become an orphan.
  const hiddenAttachments = tombstoneOwnerDependants(ndb, 'link', [current.id]);
  if (deletedAttachments !== undefined) deletedAttachments.push(...hiddenAttachments);
  // Auto-subjects of task rows address both ends of the edge; the permanent
  // comment now lives on `newId` — re-parse it there (bug da805de1).
  queueLinkPermanentCommentReparse(ndb, newId);
  return getLinkOrThrow(ndb, newId);
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/**
 * Check whether a link can be physically deleted (docs/03-server-api.md §6.5a).
 * Links have no property usage and no children, so the only blocking arm
 * is a live (`deleted = 0`) shadow row of the link in a non-base layer
 * (02-data-model.md §3.1.2 п.3; until layers are created via S7 the list is
 * always empty).
 *
 * Throws `NOT_FOUND` (404) when the link does not exist.
 */
export function checkLinkDeletion(ndb: NetworkDb, id: string): LinkDeletionCheckResult {
  const row = ndb.prepare('SELECT 1 FROM links_v WHERE id = ?').get(id);
  if (!row) {
    throw new EtnError('NOT_FOUND', `link ${id} not found`, { entity: 'link', id });
  }
  const holdingLayers = listLinkHoldingLayers(ndb, id);
  return { blocked: holdingLayers.length > 0, blocking: { layers: holdingLayers } };
}

/**
 * Delete a link (docs/03-server-api.md §7.1). The link's polymorphic
 * dependants (comments, attachments incl. server-stored files, property
 * values — no SQL FK) are purged in the same transaction
 * (see {@link purgeOwnerDependants}).
 *
 * S4 (13-layers.md §5.2): in a working layer the deletion materialises
 * tombstones — the link row and its visible dependants (comments, comment
 * targets, attachments without touching the shared file, property values) —
 * instead of deleting physically; the base rows stay intact.
 *
 * Throws `NOT_FOUND` (404) if the link does not exist and `VERSION_CONFLICT`
 * (409) if `expectedVersion` is set and does not match; `VALIDATION_ERROR`
 * (422) when deletion is blocked by a holding layer (S13/S2, §6.5a — base
 * layer / physical deletion only).
 */
export function deleteLink(
  ndb: NetworkDb,
  id: string,
  expectedVersion: number | undefined,
  actorUserId: string | null = null,
): DeletedAttachmentSnapshot[] {
  return ndb.transaction(() => {
    enforceLinkLock(ndb, id, actorUserId);
    const current = getLinkOrThrow(ndb, id);
    // Захват дочерних объектов каскада (комментарии и вложения связи) — до
    // сверки версии и до каскада (f8d55c19, остаток 4ba7e788, п.7 / F2).
    enforceOwnerDependantsLocks(ndb, 'link', [id], actorUserId);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'link version mismatch', {
        entity: 'link',
        id,
        link_id: id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    // S4: a working layer deletes by tombstone — §5.2. Снимки скрытых в
    // этом слое вложений — вызывающему фасаду для журнала `attachment/deleted`
    // (ошибка c997ddc7).
    if (!isBaseContext(ndb)) {
      const hiddenAttachments = tombstoneOwnerDependants(ndb, 'link', [id]);
      materializeTombstone(ndb, 'links', id);
      return hiddenAttachments;
    }
    // S13: refuse physical deletion while blocked (§6.5a).
    const check = checkLinkDeletion(ndb, id);
    if (check.blocked) {
      throw new EtnError('VALIDATION_ERROR', 'link is held by a layer and cannot be deleted', {
        entity: 'link',
        id,
        blocking: check.blocking,
      });
    }
    // Polymorphic owners without SQL FK: clean up explicitly (mirrors
    // thought deletion). The link's comments (primary owner — deleted with
    // m2m targets; secondary targets — detached, L20 §10.1), attachments
    // (incl. server-stored files) and property values are purged in the same
    // transaction.
    const deletedAttachments = purgeOwnerDependants(ndb, 'link', [id]);
    ndb.prepare('DELETE FROM links WHERE id = ?').run(id); // layers:physical-write — физический purge ребра в основе
    return deletedAttachments;
  });
}

// ---------------------------------------------------------------------------
// Grouped listing for the editor
// ---------------------------------------------------------------------------

/** Options for {@link listLinksByThought}. */
export interface ListLinksOptions {
  /** Include inactive links/thoughts when true (preferences.show_inactive). */
  showInactive?: boolean;
  /** Include trashed (marked-for-deletion) links/thoughts when true (77923b49). */
  showTrash?: boolean;
}

/**
 * Return all links incident to a thought, grouped for the editor
 * (docs/03-server-api.md §7.2): typed links by type (`by_type`, each item
 * carrying the opponent thought as `target_thought`), untyped links split into
 * `untyped_parents` (opponent is the source) and `untyped_children` (opponent
 * is the target). Inactive links and thoughts are filtered out unless
 * `opts.showInactive` is set; trashed (marked-for-deletion) links and thoughts
 * are filtered out unless `opts.showTrash` is set (77923b49).
 *
 * `type_name` is the link type's `name_forward` (source → target) label; the
 * editor can flip it for the reverse side if needed.
 */
export function listLinksByThought(
  ndb: NetworkDb,
  thoughtId: string,
  opts: ListLinksOptions = {},
): ThoughtLinksGrouped {
  const showInactive = opts.showInactive === true ? 1 : 0;
  const showTrash = opts.showTrash !== false ? 1 : 0;
  const rows = ndb
    .prepare(
      `SELECT l.id, l.source_id, l.target_id, l.type_id, l.color, l.style, l.width,
              l.active, l.marked_for_deletion, l.marked_for_deletion_at, l.marked_for_deletion_by,
              l.version,
              l.created_at, l.updated_at, l.created_by, l.updated_by,
              l.created_at_ms, l.updated_at_ms,
              lt.name_forward, lt.name_reverse,
              CASE WHEN l.target_id = ? THEN l.source_id ELSE l.target_id END AS other_id,
              t.title AS other_title, t.type_id AS other_type_id, t.icon AS other_icon,
              t.icon_kind AS other_icon_kind, t.icon_attachment_id AS other_icon_attachment_id,
              t.icon_color AS other_icon_color,
              t.active AS other_active,
              t.marked_for_deletion AS other_marked_for_deletion,
              t.fg_color AS other_fg_color, t.bg_color AS other_bg_color,
              t.font_bold AS other_font_bold, t.font_italic AS other_font_italic,
              t.font_underline AS other_font_underline, t.font_strike AS other_font_strike,
              t.font_manual AS other_font_manual,
              CASE WHEN l.target_id = ? THEN 'parent' ELSE 'child' END AS side
       FROM links_v l
       LEFT JOIN link_types_v lt ON lt.id = l.type_id
       JOIN thoughts_v t ON t.id = (CASE WHEN l.target_id = ? THEN l.source_id ELSE l.target_id END)
       WHERE (l.source_id = ? OR l.target_id = ?)
         AND (l.active = 1 OR ?)
         AND (t.active = 1 OR ?)
         AND (l.marked_for_deletion = 0 OR ?)
         AND (t.marked_for_deletion = 0 OR ?)`,
    )
    .all(
      thoughtId,
      thoughtId,
      thoughtId,
      thoughtId,
      thoughtId,
      showInactive,
      showInactive,
      showTrash,
      showTrash,
    ) as IncidentLinkRow[];

  const byType = new Map<
    string,
    { type_id: string; type_name: string; items: ThoughtLinkItem[] }
  >();
  const untypedParents: UntypedLinkItem[] = [];
  const untypedChildren: UntypedLinkItem[] = [];

  for (const row of rows) {
    const link = rowToLink(row);
    const ref = incidentRowToRef(row);
    if (row.type_id) {
      let group = byType.get(row.type_id);
      if (!group) {
        group = {
          type_id: row.type_id,
          type_name: row.name_forward ?? '',
          items: [],
        };
        byType.set(row.type_id, group);
      }
      group.items.push({ link, target_thought: ref });
    } else if (row.side === 'parent') {
      untypedParents.push({ link, source_thought: ref });
    } else {
      untypedChildren.push({ link, target_thought: ref });
    }
  }

  return {
    by_type: [...byType.values()],
    untyped_parents: untypedParents,
    untyped_children: untypedChildren,
  };
}

// ---------------------------------------------------------------------------
// Filling flags (0.7.2, requirement 8ab42ea8) — boolean tells on a set of
// links, computed in two aggregating queries instead of one-per-edge.
// `etn.thoughts.subgraph` and `etn.thoughts.neighbors` annotate every edge
// with `has_properties` / `has_comment` so the agent can see, in one read,
// which links carry knowledge worth a follow-up `etn.links.get { view: "full" }`.
// ---------------------------------------------------------------------------

/** Per-edge presence flags returned by {@link getLinkFillingFlags}. */
export interface LinkFillingFlags {
  has_properties: boolean;
  has_comment: boolean;
}

/**
 * For each id in `linkIds`, return `{has_properties, has_comment}`.
 *
 * `has_properties` — the link has at least one stored value whose value
 * column (`value_text` / `value_number` / `value_bool` / `value_date`) is
 * non-NULL. Tombstoned rows are excluded by the `property_values_v` view
 * (13-layers.md §4.2). Значения на рёбрах пишутся штатно и сегодня:
 * `setPropertyValue(..., 'link', ...)`, `createLink` с `properties` и батч
 * `etn.thoughts.write` (аудит 12.12.2026). Прежняя формулировка «после
 * миграции 040 значений на рёбрах нет» устарела и вводила в заблуждение —
 * миграция свернула ТОГДАШНИЕ значения в постоянный комментарий ребра, но
 * запись после неё снова наполняет `property_values`.
 *
 * `has_comment` — at least one comment of any kind (`permanent` or
 * `chronological`) is attached to the link as primary owner OR via the
 * m2m `comment_targets` table (L20 — chronological comments may live on
 * several owners at once). Same coverage as `getCommentsPreview`.
 *
 * Both flags are computed by ONE aggregating `EXISTS`/`GROUP BY` query each
 * for the whole id set — not one query per link — so a 500-edge subgraph
 * pays two SQL statements, not 1000.
 *
 * Unknown ids get the `{false, false}` default — the result map only
 * contains entries the input asked about, so callers can simply look up
 * `flags.get(id) ?? { has_properties: false, has_comment: false }`.
 */
export function getLinkFillingFlags(
  ndb: NetworkDb,
  linkIds: readonly string[],
): Map<string, LinkFillingFlags> {
  const result = new Map<string, LinkFillingFlags>();
  if (linkIds.length === 0) return result;
  for (const id of linkIds) {
    result.set(id, { has_properties: false, has_comment: false });
  }
  const uniqueIds = [...new Set(linkIds)];
  const placeholders = uniqueIds.map(() => '?').join(',');

  // `has_properties`: a stored value whose value column is non-NULL on at
  // least one row for this owner_type/id pair. `value_text` covers both text
  // and url (02-data-model.md §3.5).
  const propRows = ndb
    .prepare(
      `SELECT owner_id AS link_id
         FROM property_values_v
        WHERE owner_type = 'link'
          AND owner_id IN (${placeholders})
          AND (value_text IS NOT NULL
            OR value_number IS NOT NULL
            OR value_bool IS NOT NULL
            OR value_date IS NOT NULL)
        GROUP BY owner_id`,
    )
    .all(...uniqueIds) as Array<{ link_id: string }>;
  for (const row of propRows) {
    const entry = result.get(row.link_id);
    if (entry !== undefined) entry.has_properties = true;
  }

  // `has_comment`: at least one comment of any kind addressed at the link,
  // either as the primary owner or via a secondary m2m target.
  const commentRows = ndb
    .prepare(
      `SELECT owner_id AS link_id
         FROM comments_v
        WHERE owner_type = 'link'
          AND owner_id IN (${placeholders})
        GROUP BY owner_id
       UNION
       SELECT owner_id AS link_id
         FROM comment_targets_v
        WHERE owner_type = 'link'
          AND owner_id IN (${placeholders})
        GROUP BY owner_id`,
    )
    .all(...uniqueIds, ...uniqueIds) as Array<{ link_id: string }>;
  for (const row of commentRows) {
    const entry = result.get(row.link_id);
    if (entry !== undefined) entry.has_comment = true;
  }

  return result;
}
