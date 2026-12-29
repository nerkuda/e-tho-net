/**
 * Link-type domain service (task C5, docs/03-server-api.md §8; hierarchy —
 * L21, docs/02-data-model.md §3.7).
 *
 * CRUD over `link_types` with the same protective deletion rule as thought
 * types: a type still referenced by links requires `force`, which nulls
 * `type_id` on those links first. Property definitions of a link type are
 * managed through {@link './property-service.js'} with `owner_type =
 * 'link_type'`. The `description` field is persisted for AI-agent context.
 *
 * Hierarchy (L21): link types form a tree under the undeletable root
 * «основной тип»; `style`/`width` are physically NOT NULL, so their
 * inherit-vs-own state lives in the `style_set`/`width_set` flags — the DTO
 * surfaces `style/width = null` when the flag is off («inherit from the
 * parent type»). `color = null` already means «inherit».
 */

import { randomUUID } from 'node:crypto';

import {
  EtnError,
  LINK_STYLES,
  typeNameKey,
  type LinkStyle,
  type LinkType,
  type LinkTypeInput,
  type LinkTypeUpdateInput,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeShadow, materializeTombstone } from '../db/layer-write.js';
import { materializeLiveLinkShadow } from './link-live-triple.js';
import { enforceLocks, enforceLock } from './lock-service.js';
import {
  assertParentValid,
  computeReparentImpact,
  getRootTypeId,
  typeAncestors,
} from './type-hierarchy.js';

/** Raw `link_types` row. */
interface LinkTypeRow {
  id: string;
  name_forward: string;
  name_reverse: string;
  parent_id: string | null;
  is_root: number;
  color: string | null;
  style: string;
  width: number;
  style_set: number;
  width_set: number;
  description: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Convert a raw row into a {@link LinkType}. */
function rowToLinkType(row: LinkTypeRow): LinkType {
  return {
    id: row.id,
    name_forward: row.name_forward,
    name_reverse: row.name_reverse,
    parent_id: row.parent_id,
    is_root: row.is_root === 1,
    color: row.color,
    style: row.style_set === 1 ? (row.style as LinkStyle) : null,
    width: row.width_set === 1 ? row.width : null,
    description: row.description,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/** Validate a non-empty label (forward/reverse name). */
function validateLabel(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new EtnError('VALIDATION_ERROR', `${field} must be a non-empty string`, { field });
  }
  return value.trim();
}

/** Validate a link style against the accepted enum (`null` — inherit). */
function validateStyle(style: unknown): LinkStyle | null | undefined {
  if (style === undefined) return undefined;
  if (style === null) return null;
  if (typeof style !== 'string' || !(LINK_STYLES as readonly string[]).includes(style)) {
    throw new EtnError('VALIDATION_ERROR', `invalid style: ${String(style)}`, {
      field: 'style',
      allowed: LINK_STYLES,
    });
  }
  return style as LinkStyle;
}

/** Resolve the input's parent to a concrete id: `null` means «under the root». */
function resolveParentId(ndb: NetworkDb, parentId: string | null | undefined): string | null {
  if (parentId === undefined || parentId === null) {
    return getRootTypeId(ndb, 'link_types');
  }
  return parentId;
}

/** Return a link type by id, or `null` when absent. */
export function getLinkType(ndb: NetworkDb, id: string): LinkType | null {
  const row = ndb.prepare('SELECT * FROM link_types_v WHERE id = ?').get(id) as
    LinkTypeRow | undefined;
  return row ? rowToLinkType(row) : null;
}

function getLinkTypeOrThrow(ndb: NetworkDb, id: string): LinkType {
  const lt = getLinkType(ndb, id);
  if (!lt) {
    throw new EtnError('NOT_FOUND', `link type ${id} not found`, { entity: 'link_type', id });
  }
  return lt;
}

/** The undeletable root link type («основной тип»); `null` mid-migration. */
export function getRootLinkType(ndb: NetworkDb): LinkType | null {
  const rootId = getRootTypeId(ndb, 'link_types');
  return rootId === null ? null : getLinkType(ndb, rootId);
}

/** List all link types, ordered by forward name. */
export function listLinkTypes(ndb: NetworkDb): LinkType[] {
  const rows = ndb.prepare('SELECT * FROM link_types_v ORDER BY name_forward').all() as LinkTypeRow[];
  return rows.map(rowToLinkType);
}

/**
 * Own record counts per link type id (task «Улучшить диалог редактирования
 * типов мыслей и связей») — the link-type analogue of
 * {@link listThoughtTypeCounts} in `thought-type-service.ts` (same
 * client-side subtree aggregation applies).
 */
export function listLinkTypeCounts(ndb: NetworkDb): Record<string, number> {
  const rows = ndb
    .prepare(
      'SELECT type_id AS id, COUNT(*) AS c FROM links_v WHERE type_id IS NOT NULL GROUP BY type_id',
    )
    .all() as { id: string; c: number }[];
  const out: Record<string, number> = {};
  for (const row of rows) out[row.id] = row.c;
  return out;
}

/**
 * Resolve a link type id by either its `name_forward` or `name_reverse`,
 * case-insensitively (task O4, same normalization as {@link createLinkType}'s
 * duplicate check). Throws `NOT_FOUND` when neither label matches any type,
 * `VALIDATION_ERROR` with `details.candidates` when the name matches more
 * than one type — genuinely possible here, since `idx_link_types_name_keys`
 * only enforces uniqueness of the `(name_forward, name_reverse)` **pair**, so
 * one type's forward label can collide with another type's reverse label.
 */
export function resolveLinkTypeIdByName(ndb: NetworkDb, name: string): string {
  const key = typeNameKey(name);
  const rows = ndb
    .prepare(
      `SELECT id, name_forward, name_reverse, parent_id FROM link_types_v
       WHERE name_forward_key = ? OR name_reverse_key = ?`,
    )
    .all(key, key) as Array<{
    id: string;
    name_forward: string;
    name_reverse: string;
    parent_id: string | null;
  }>;
  if (rows.length === 0) {
    throw new EtnError('NOT_FOUND', `link type "${name}" not found`, { field: 'type', name });
  }
  if (rows.length > 1) {
    throw new EtnError('VALIDATION_ERROR', `link type name "${name}" is ambiguous`, {
      field: 'type',
      name,
      candidates: rows.map((r) => ({
        id: r.id,
        name_forward: r.name_forward,
        name_reverse: r.name_reverse,
        parent_id: r.parent_id,
      })),
    });
  }
  return rows[0]!.id;
}

/**
 * Create a link type (docs/03-server-api.md §8). `parent_id` defaults to the
 * root type; nesting is capped at {@link MAX_TYPE_DEPTH} levels. `style`/
 * `width = null` mean «inherit from the parent type».
 *
 * Throws `DUPLICATE` (409) if a type with the same `(name_forward, name_reverse)`
 * pair (ignoring case) already exists.
 */
export function createLinkType(
  ndb: NetworkDb,
  input: LinkTypeInput,
  actorUserId: string,
): LinkType {
  const nameForward = validateLabel(input.name_forward, 'name_forward');
  const nameReverse = validateLabel(input.name_reverse, 'name_reverse');
  const nameForwardKey = typeNameKey(nameForward);
  const nameReverseKey = typeNameKey(nameReverse);
  const style = validateStyle(input.style) ?? null;
  const id = randomUUID();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  return ndb.transaction(() => {
    const existing = ndb
      .prepare(
        'SELECT 1 FROM link_types_v WHERE name_forward_key = ? AND name_reverse_key = ?',
      )
      .get(nameForwardKey, nameReverseKey);
    if (existing) {
      throw new EtnError('DUPLICATE', 'a link type with these names already exists', {
        name_forward: nameForward,
        name_reverse: nameReverse,
      });
    }
    const parentId = resolveParentId(ndb, input.parent_id);
    if (parentId !== null) {
      assertParentValid(ndb, 'link_types', null, parentId);
    }
    ndb
      .prepare(
        `INSERT INTO link_types (id, layer_id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                                  parent_id, is_root, color, style, width, style_set, width_set,
                                  description, version, created_at, updated_at, created_by, updated_by,
                                  created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (name_forward_key, name_reverse_key, layer_id) DO UPDATE SET
           deleted = 0,
           name_forward = excluded.name_forward,
           name_reverse = excluded.name_reverse,
           parent_id = excluded.parent_id,
           color = excluded.color,
           style = excluded.style,
           width = excluded.width,
           style_set = excluded.style_set,
           width_set = excluded.width_set,
           description = excluded.description,
           version = version + 1,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        id,
        ndb.layerId,
        nameForward,
        nameForwardKey,
        nameReverse,
        nameReverseKey,
        parentId,
        input.color ?? null,
        // Physical columns stay NOT NULL; the *_set flags carry the
        // own-vs-inherit distinction (docs/02-data-model.md §3.7).
        style ?? 'solid',
        input.width ?? 1,
        style === null ? 0 : 1,
        input.width === null || input.width === undefined ? 0 : 1,
        input.description ?? null,
        now,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
    // Конфликтная ветка пробуждает надгробие СВОЕГО слоя (ошибка b28d29a6):
    // строка остаётся с ПРЕЖНИМ id — перечитываем по паре ключей, а не по
    // свежему uuid. В основе удаление физическое, конфликта нет — прежнее
    // поведение (новый id) не меняется.
    const inserted = ndb
      .prepare('SELECT id FROM link_types_v WHERE name_forward_key = ? AND name_reverse_key = ?')
      .get(nameForwardKey, nameReverseKey) as { id: string } | undefined;
    return getLinkTypeOrThrow(ndb, inserted?.id ?? id);
  });
}

/**
 * Patch a link type (docs/03-server-api.md §8). Last-write-wins per field;
 * `version` is bumped on every successful update. `style`/`width = null` mean
 * «inherit from the parent type».
 *
 * Throws `NOT_FOUND` (404), `VERSION_CONFLICT` (409), `DUPLICATE` (409) when
 * renaming to an existing pair, or `VALIDATION_ERROR` (422) when the new
 * parent would break the tree (cycle / depth over {@link MAX_TYPE_DEPTH}) or
 * when a live (non-base) layer holds shadow rows whose `type_id` falls in the
 * affected set — see `computeReparentImpact` and task 8ea1ab6a (0.8.2). For
 * link types there is no client confirmation step: the set of properties is
 * not shown in the editor and a shadow-row mismatch is the only blocking
 * case.
 */
export function updateLinkType(
  ndb: NetworkDb,
  id: string,
  changes: LinkTypeUpdateInput,
  expectedVersion: number | undefined,
  actorUserId: string,
): LinkType {
  return ndb.transaction(() => {
    enforceLock(ndb, 'link_type', id, actorUserId);
    const current = getLinkTypeOrThrow(ndb, id);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'link type version mismatch', {
        entity: 'link_type',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    const newNameForward =
      changes.name_forward !== undefined
        ? validateLabel(changes.name_forward, 'name_forward')
        : current.name_forward;
    const newNameReverse =
      changes.name_reverse !== undefined
        ? validateLabel(changes.name_reverse, 'name_reverse')
        : current.name_reverse;
    if (
      typeNameKey(newNameForward) !== typeNameKey(current.name_forward) ||
      typeNameKey(newNameReverse) !== typeNameKey(current.name_reverse)
    ) {
      const clash = ndb
        .prepare(
          'SELECT 1 FROM link_types_v WHERE name_forward_key = ? AND name_reverse_key = ? AND id <> ?',
        )
        .get(typeNameKey(newNameForward), typeNameKey(newNameReverse), id);
      if (clash) {
        throw new EtnError('DUPLICATE', 'a link type with these names already exists', {
          name_forward: newNameForward,
          name_reverse: newNameReverse,
        });
      }
    }
    const style = validateStyle(changes.style);

    const sets: string[] = [];
    const args: unknown[] = [];
    if (changes.name_forward !== undefined) {
      sets.push('name_forward = ?', 'name_forward_key = ?');
      args.push(newNameForward, typeNameKey(newNameForward));
    }
    if (changes.name_reverse !== undefined) {
      sets.push('name_reverse = ?', 'name_reverse_key = ?');
      args.push(newNameReverse, typeNameKey(newNameReverse));
    }
    if (changes.parent_id !== undefined) {
      if (current.is_root) {
        throw new EtnError('VALIDATION_ERROR', "the root type has no parent", {
          entity: 'link_type',
          id,
        });
      }
      const nextParent = resolveParentId(ndb, changes.parent_id);
      if (nextParent !== current.parent_id) {
        // 0.8.2, задача 8ea1ab6a: смена parent_id у типа связи разрешена,
        // если в живой сети перепланирование безопасно. В отличие от типов
        // мыслей здесь нет интерактивного подтверждения — набор свойств
        // типов связей в редакторе не показывается (08-ui-spec.md:2283-2284,
        // грабли 29faa75). Запрет по живым слоям остаётся: если в
        // не-базовом слое есть связи с типом из затронутого множества —
        // 422 `reparent_blocked_by_layer`, без флага `confirmed`.
        const impact = computeReparentImpact(
          ndb,
          'link_types',
          id,
          current.parent_id,
          nextParent,
        );
        if (impact !== null && impact.layers_open_count > 0) {
          const sample = impact.layers.slice(0, 5).map((l) => ({
            layer_id: l.layer_id,
            layer_title: l.layer_title,
            count: l.count,
          }));
          throw new EtnError(
            'VALIDATION_ERROR',
            `reparenting is forbidden: ${impact.layers_open_count} open layer(s) contain ${impact.total_count} links with a type from the affected set; merge or discard the layer first.`,
            {
              entity: 'link_type',
              id,
              kind: 'reparent_blocked_by_layer',
              affected_type_ids: impact.affected_type_ids,
              layers: impact.layers,
              layers_open_count: impact.layers_open_count,
              total_count: impact.total_count,
              sample,
            },
          );
        }
        if (nextParent !== null) {
          assertParentValid(ndb, 'link_types', id, nextParent);
        }
        sets.push('parent_id = ?');
        args.push(nextParent);
      }
    }
    if (changes.color !== undefined) {
      sets.push('color = ?');
      args.push(changes.color ?? null);
    }
    if (style !== undefined) {
      sets.push('style = ?', 'style_set = ?');
      args.push(style ?? 'solid', style === null ? 0 : 1);
    }
    if (changes.width !== undefined) {
      sets.push('width = ?', 'width_set = ?');
      args.push(changes.width ?? 1, changes.width === null ? 0 : 1);
    }
    if (changes.description !== undefined) {
      sets.push('description = ?');
      args.push(changes.description ?? null);
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    sets.push('version = ?', 'updated_at = ?', 'updated_by = ?', 'updated_at_ms = ?');
    args.push(current.version + 1, now, actorUserId, nowMs);
    // S4 (13-layers.md §5.1): shadow copy on first edit in a working layer;
    // the UPDATE targets the connection's layer row only.
    materializeShadow(ndb, 'link_types', id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE link_types SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);
    return getLinkTypeOrThrow(ndb, id);
  });
}

/** Options for {@link deleteLinkType}. */
export interface DeleteLinkTypeOptions {
  /** When true, null `type_id` on links of this type before deleting it. */
  force?: boolean;
  /** User performing the delete (recorded on the nulling update). */
  actorUserId?: string;
}

/**
 * Delete a link type (docs/03-server-api.md §8).
 *
 * Throws `NOT_FOUND` (404), `VERSION_CONFLICT` (409), or `VALIDATION_ERROR`
 * (422) for the root type (undeletable), for a type with child types, or when
 * links still reference the type without `force`. The links themselves stay —
 * with `force` their `type_id` is nulled first.
 *
 * The type's property definitions are deleted along with it — and, since S2
 * dropped the `property_id` FKs (docs/13-layers.md §3), their stored values and
 * default overrides are removed explicitly in the same transaction.
 */
export function deleteLinkType(
  ndb: NetworkDb,
  id: string,
  expectedVersion: number | undefined,
  opts: DeleteLinkTypeOptions = {},
): void {
  ndb.transaction(() => {
    const lockActor = opts.actorUserId ?? null;
    enforceLock(ndb, 'link_type', id, lockActor);
    const current = getLinkTypeOrThrow(ndb, id);
    // Каскад force обнуляет type_id у рёбер типа; захват самих рёбер и их
    // мыслей-концов проверяется до сверки версии («захват → версия»).
    const affectedLinks = (
      isBaseContext(ndb)
        ? ndb
            .prepare('SELECT id, source_id, target_id FROM links WHERE type_id = ? AND layer_id = ? -- layers:physical-read — основа: захват рёбер типа до сверки версии')
            .all(id, ndb.layerId)
        : ndb.prepare('SELECT id, source_id, target_id FROM links_v WHERE type_id = ?').all(id)
    ) as { id: string; source_id: string; target_id: string }[];
    if (affectedLinks.length > 0) {
      enforceLocks(
        ndb,
        'link',
        affectedLinks.map((link) => link.id),
        lockActor,
      );
      enforceLocks(
        ndb,
        'thought',
        affectedLinks.flatMap((link) => [link.source_id, link.target_id]),
        lockActor,
      );
    }
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'link type version mismatch', {
        entity: 'link_type',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (current.is_root) {
      throw new EtnError('VALIDATION_ERROR', "the root link type cannot be deleted", {
        entity: 'link_type',
        id,
      });
    }
    const childCount = ndb
      .prepare('SELECT COUNT(*) AS c FROM link_types_v WHERE parent_id = ?')
      .get(id) as { c: number };
    if (childCount.c > 0) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `the type has child types (${childCount.c}); delete or move them first`,
        { entity: 'link_type', id, children: childCount.c },
      );
    }
    const usage = ndb.prepare('SELECT COUNT(*) AS c FROM links_v WHERE type_id = ?').get(id) as {
      c: number;
    };
    if (usage.c > 0 && !opts.force) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `link type is in use by ${usage.c} link(s); pass force=1 to detach them`,
        { entity: 'link_type', id, in_use: usage.c },
      );
    }
    if (!isBaseContext(ndb)) {
      tombstoneLinkTypeSubtree(ndb, id);
      return;
    }
    if (usage.c > 0) {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      // Scoped to the base layer row: a live shadow of a link in another layer
      // keeps its `type_id` (the layer has not agreed to the detach).
      ndb
        .prepare(
          'UPDATE links SET type_id = NULL, version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?, content_changed_at = ? WHERE type_id = ? AND layer_id = ?',
        )
        .run(now, opts.actorUserId ?? 'system', nowMs, now, id, ndb.layerId);
    }
    // The type's property BINDINGS go with it (0.6.5: a binding is the
    // property's role in this type). Stored values are deliberately NOT
    // touched — they address registry properties, not bindings, and become
    // values outside type (02-data-model.md §3.5a); other types' overrides of
    // these properties stay valid too. Only THIS type's own rows die with it.
    ndb
      .prepare("DELETE FROM type_properties WHERE owner_type = 'link_type' AND owner_id = ?") // layers:physical-write — базовая ветка слоёного удаления типа связи
      .run(id);
    ndb
      .prepare("DELETE FROM type_property_overrides WHERE owner_type = 'link_type' AND type_id = ?") // layers:physical-write — базовая ветка слоёного удаления типа связи
      .run(id);
    ndb.prepare('DELETE FROM link_types WHERE id = ?').run(id); // layers:physical-write — базовая ветка слоёного удаления типа связи
  });
}

/**
 * Tombstone cascade of a link type deletion in a working layer (13-layers.md
 * §5.2, §13): visible bindings and the type's own overrides, then the visible
 * links' `type_id = NULL` (as shadow edits), then the type row itself.
 * Values survive as outside-type values (0.6.5).
 */
function tombstoneLinkTypeSubtree(ndb: NetworkDb, typeId: string): void {
  const defIds = (
    ndb
      .prepare("SELECT id FROM type_properties_v WHERE owner_type = 'link_type' AND owner_id = ?")
      .all(typeId) as { id: string }[]
  ).map((r) => r.id);
  // Overrides stored on this type die with it; other types' overrides for the
  // same registry properties stay valid (0.6.5).
  const overrideIds = (
    ndb
      .prepare(
        `SELECT id FROM type_property_overrides_v
         WHERE owner_type = 'link_type' AND type_id = ?`,
      )
      .all(typeId) as { id: string }[]
  ).map((r) => r.id);
  for (const overrideId of overrideIds) {
    materializeTombstone(ndb, 'type_property_overrides', overrideId);
  }
  for (const defId of defIds) materializeTombstone(ndb, 'type_properties', defId);
  const linkRows = ndb.prepare('SELECT id, layer_id FROM links_v WHERE type_id = ?').all(typeId) as {
    id: string;
    layer_id: string;
  }[];
  // Сначала строки САМОГО слоя: их `type_id = NULL` освобождает типизированный
  // слот тройки (029). Иначе материализация тени строки выше упирается в этот
  // слот — сырой сбой SQLite (ошибка a9615f9b), причём зависящий от порядка
  // строк в view.
  linkRows.sort((a, b) => Number(a.layer_id !== ndb.layerId) - Number(b.layer_id !== ndb.layerId));
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  for (const { id: linkId } of linkRows) {
    // Страховка: непредвиденный держатель слота — внятная 422 `duplicate edges`
    // вместо сырого сбоя SQLite (ошибка a9615f9b).
    materializeLiveLinkShadow(ndb, linkId);
    ndb
      .prepare(
        'UPDATE links SET type_id = NULL, version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?, content_changed_at = ? WHERE id = ? AND layer_id = ?',
      )
      .run(now, 'system', nowMs, now, linkId, ndb.layerId);
  }
  materializeTombstone(ndb, 'link_types', typeId);
}

/**
 * Validate that a `type_id` value may be stored on a link: the type must
 * exist and must not be the root (the root's settings apply to untyped links
 * implicitly — it is not assignable, docs/08-ui-spec.md §8.1).
 */
export function assertLinkTypeAssignable(ndb: NetworkDb, typeId: string): void {
  const row = ndb.prepare('SELECT is_root FROM link_types_v WHERE id = ?').get(typeId) as
    | { is_root: number }
    | undefined;
  if (!row) {
    throw new EtnError('NOT_FOUND', `link type ${typeId} not found`, {
      entity: 'link_type',
      id: typeId,
    });
  }
  if (row.is_root === 1) {
    throw new EtnError(
      'VALIDATION_ERROR',
      "the root type is not assigned to links; leave the link untyped",
      { entity: 'link_type', id: typeId },
    );
  }
}

/** Ancestor chain of a link type, from the type itself up to the root. */
export function linkTypeChain(ndb: NetworkDb, typeId: string): string[] {
  return typeAncestors(ndb, 'link_types', typeId);
}
