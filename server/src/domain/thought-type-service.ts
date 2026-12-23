/**
 * Thought-type domain service (task C5, docs/03-server-api.md §8; hierarchy —
 * L21, docs/02-data-model.md §3.3).
 *
 * CRUD over `thought_types` plus the protective deletion rule: a type that is
 * still in use can only be removed with `force`, which nulls `type_id` on the
 * affected thoughts first (docs/03-server-api.md §8). Property definitions of a
 * type are managed through {@link './property-service.js'} (`owner_type =
 * 'thought_type'`); this module re-exports nothing for them — callers use the
 * property service directly with the type id.
 *
 * Hierarchy rules (L21): types form a tree under the undeletable root
 * «основной тип»; nesting is capped at {@link MAX_TYPE_DEPTH} levels; a type
 * used by thoughts cannot be reparented; a type with child types is deleted
 * only with `force` — together with the whole subtree (ошибка d4802371); the
 * root type is never deletable and never assignable to thoughts.
 */

import { randomUUID } from 'node:crypto';

import {
  EtnError,
  typeNameKey,
  type IconKind,
  type ThoughtType,
  type ThoughtTypeInput,
  type ThoughtTypeUpdateInput,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeShadow, materializeTombstone } from '../db/layer-write.js';
import {
  assertParentValid,
  computeReparentImpact,
  getRootTypeId,
  subtreeIds,
  typeAncestors,
} from './type-hierarchy.js';
import { assertIconColor } from './icon-view.js';
import { enforceLocks, enforceLock } from './lock-service.js';

/** Raw `thought_types` row (INTEGER booleans, may be NULL for font_*). */
interface ThoughtTypeRow {
  id: string;
  name: string;
  parent_id: string | null;
  is_root: number;
  icon: string | null;
  icon_kind: string;
  /** HEX-цвет символа иконки (0.12.1, задача 4105bd6a). */
  icon_color: string | null;
  fg_color: string | null;
  bg_color: string | null;
  font_bold: number | null;
  font_italic: number | null;
  font_underline: number | null;
  font_strike: number | null;
  description: string | null;
  comment_template_md: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Convert a raw row into a {@link ThoughtType}. */
function rowToThoughtType(row: ThoughtTypeRow): ThoughtType {
  return {
    id: row.id,
    name: row.name,
    parent_id: row.parent_id,
    is_root: row.is_root === 1,
    icon: row.icon,
    icon_kind: row.icon_kind as IconKind,
    icon_color: row.icon_color,
    fg_color: row.fg_color,
    bg_color: row.bg_color,
    // NULL = «not set on this type» — the parent chain supplies the value
    // (L21), so the DTO keeps the null distinction for font styles.
    font_bold: row.font_bold === null ? null : row.font_bold === 1,
    font_italic: row.font_italic === null ? null : row.font_italic === 1,
    font_underline: row.font_underline === null ? null : row.font_underline === 1,
    font_strike: row.font_strike === null ? null : row.font_strike === 1,
    description: row.description,
    comment_template_md: row.comment_template_md,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/** Validate a type name: non-empty string. */
function validateName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new EtnError('VALIDATION_ERROR', 'name must be a non-empty string', { field: 'name' });
  }
  return name.trim();
}

/** Resolve the input's parent to a concrete id: `null` means «under the root». */
function resolveParentId(ndb: NetworkDb, parentId: string | null | undefined): string | null {
  if (parentId === undefined || parentId === null) {
    // «Очистка родителя» equals attaching the type directly under the root.
    return getRootTypeId(ndb, 'thought_types');
  }
  return parentId;
}

/** Return a thought type by id, or `null` when absent. */
export function getThoughtType(ndb: NetworkDb, id: string): ThoughtType | null {
  const row = ndb.prepare('SELECT * FROM thought_types_v WHERE id = ?').get(id) as
    ThoughtTypeRow | undefined;
  return row ? rowToThoughtType(row) : null;
}

function getThoughtTypeOrThrow(ndb: NetworkDb, id: string): ThoughtType {
  const tt = getThoughtType(ndb, id);
  if (!tt) {
    throw new EtnError('NOT_FOUND', `thought type ${id} not found`, {
      entity: 'thought_type',
      id,
    });
  }
  return tt;
}

/** The undeletable root thought type («основной тип»); `null` mid-migration. */
export function getRootThoughtType(ndb: NetworkDb): ThoughtType | null {
  const rootId = getRootTypeId(ndb, 'thought_types');
  return rootId === null ? null : getThoughtType(ndb, rootId);
}

/** List all thought types, ordered by name. */
export function listThoughtTypes(ndb: NetworkDb): ThoughtType[] {
  const rows = ndb.prepare('SELECT * FROM thought_types_v ORDER BY name').all() as ThoughtTypeRow[];
  return rows.map(rowToThoughtType);
}

/**
 * Own record counts per thought type id (task «Улучшить диалог редактирования
 * типов мыслей и связей»): how many thoughts currently carry each `type_id`,
 * ignoring untyped thoughts. A group (parent) type's displayed total — itself
 * plus every descendant — is a client-side sum over this flat map
 * ({@link aggregateTypeCounts} in `client/src/renderer/lib/type-tree.ts`); the
 * server only reports the per-type own counts, which is enough and keeps the
 * query a single `GROUP BY`.
 */
export function listThoughtTypeCounts(ndb: NetworkDb): Record<string, number> {
  const rows = ndb
    .prepare(
      'SELECT type_id AS id, COUNT(*) AS c FROM thoughts_v WHERE type_id IS NOT NULL GROUP BY type_id',
    )
    .all() as { id: string; c: number }[];
  const out: Record<string, number> = {};
  for (const row of rows) out[row.id] = row.c;
  return out;
}

/**
 * Resolve a thought type id by its display name, case-insensitively (task O4,
 * `name_key`, same normalization as the {@link createThoughtType} duplicate
 * check). Throws `NOT_FOUND` when no type matches, `VALIDATION_ERROR` with
 * `details.candidates` when more than one does (defensive — `name_key` is
 * globally unique per the `idx_thought_types_name_key` index, so this should
 * be unreachable in practice).
 */
export function resolveThoughtTypeIdByName(ndb: NetworkDb, name: string): string {
  const key = typeNameKey(name);
  const rows = ndb
    .prepare('SELECT id, name, parent_id FROM thought_types_v WHERE name_key = ?')
    .all(key) as Array<{ id: string; name: string; parent_id: string | null }>;
  if (rows.length === 0) {
    throw new EtnError('NOT_FOUND', `thought type "${name}" not found`, { field: 'type', name });
  }
  if (rows.length > 1) {
    throw new EtnError('VALIDATION_ERROR', `thought type name "${name}" is ambiguous`, {
      field: 'type',
      name,
      candidates: rows.map((r) => ({ id: r.id, name: r.name, parent_id: r.parent_id })),
    });
  }
  return rows[0]!.id;
}

/**
 * Create a thought type (docs/03-server-api.md §8). The `description` field is
 * persisted verbatim so AI agents can read type context (§8). `parent_id`
 * defaults to the root type; the nesting depth is validated against
 * {@link MAX_TYPE_DEPTH}.
 *
 * Throws `DUPLICATE` (409) if a type with the same name (ignoring case) already
 * exists.
 */
export function createThoughtType(
  ndb: NetworkDb,
  input: ThoughtTypeInput,
  actorUserId: string,
): ThoughtType {
  const name = validateName(input.name);
  const nameKey = typeNameKey(name);
  const id = randomUUID();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  // Цвет символа иконки типа: пусто или HEX `#rrggbb` (задача 4105bd6a).
  assertIconColor(input.icon_color);

  return ndb.transaction(() => {
    const existing = ndb.prepare('SELECT 1 FROM thought_types_v WHERE name_key = ?').get(nameKey);
    if (existing) {
      throw new EtnError('DUPLICATE', `thought type "${name}" already exists`, { name });
    }
    const parentId = resolveParentId(ndb, input.parent_id);
    if (parentId !== null) {
      assertParentValid(ndb, 'thought_types', null, parentId);
    }
    ndb
      .prepare(
        `INSERT INTO thought_types (id, layer_id, name, name_key, parent_id, is_root,
                                     icon, icon_kind, fg_color, bg_color, icon_color,
                                     font_bold, font_italic, font_underline, font_strike,
                                     description, comment_template_md,
                                     version, created_at, updated_at, created_by, updated_by,
                                     created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (name_key, layer_id) DO UPDATE SET
           deleted = 0,
           name = excluded.name,
           parent_id = excluded.parent_id,
           icon = excluded.icon,
           icon_kind = excluded.icon_kind,
           fg_color = excluded.fg_color,
           bg_color = excluded.bg_color,
           icon_color = excluded.icon_color,
           font_bold = excluded.font_bold,
           font_italic = excluded.font_italic,
           font_underline = excluded.font_underline,
           font_strike = excluded.font_strike,
           description = excluded.description,
           comment_template_md = excluded.comment_template_md,
           version = version + 1,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        id,
        ndb.layerId,
        name,
        nameKey,
        parentId,
        input.icon ?? null,
        input.icon_kind ?? 'emoji',
        input.fg_color ?? null,
        input.bg_color ?? null,
        input.icon_color ?? null,
        input.font_bold === undefined || input.font_bold === null ? null : input.font_bold ? 1 : 0,
        input.font_italic === undefined || input.font_italic === null
          ? null
          : input.font_italic
            ? 1
            : 0,
        input.font_underline === undefined || input.font_underline === null
          ? null
          : input.font_underline
            ? 1
            : 0,
        input.font_strike === undefined || input.font_strike === null
          ? null
          : input.font_strike
            ? 1
            : 0,
        input.description ?? null,
        input.comment_template_md ?? null,
        now,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
    // Конфликтная ветка пробуждает надгробие СВОЕГО слоя (ошибка b28d29a6):
    // строка остаётся с ПРЕЖНИМ id — перечитываем по `name_key`, а не по
    // свежему uuid. В основе удаление физическое, конфликта нет — прежнее
    // поведение (новый id) не меняется.
    const inserted = ndb
      .prepare('SELECT id FROM thought_types_v WHERE name_key = ?')
      .get(nameKey) as { id: string } | undefined;
    return getThoughtTypeOrThrow(ndb, inserted?.id ?? id);
  });
}

/**
 * Patch a thought type (docs/03-server-api.md §8). Last-write-wins per field;
 * `version` is bumped on every successful update.
 *
 * Throws `NOT_FOUND` (404), `VERSION_CONFLICT` (409), `DUPLICATE` (409) when
 * renaming to an existing name, or `VALIDATION_ERROR` (422) when reparenting
 * would break the tree (cycle / depth over {@link MAX_TYPE_DEPTH}) or when
 * a live (non-base) layer holds shadow rows whose `type_id` falls in the
 * affected set — see `computeReparentImpact` and task 8ea1ab6a (0.8.2). The
 * latter carries `details.kind === 'reparent_impact'` and counts thoughts
 * per layer; clients must re-issue PATCH with `opts.confirmed === true` after
 * a confirmation dialog.
 */
export function updateThoughtType(
  ndb: NetworkDb,
  id: string,
  changes: ThoughtTypeUpdateInput,
  expectedVersion: number | undefined,
  actorUserId: string,
  opts: UpdateThoughtTypeOptions = {},
): ThoughtType {
  return ndb.transaction(() => {
    enforceLock(ndb, 'thought_type', id, actorUserId);
    const current = getThoughtTypeOrThrow(ndb, id);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'thought type version mismatch', {
        entity: 'thought_type',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    let newName: string | undefined;
    if (changes.name !== undefined) {
      newName = validateName(changes.name);
      if (typeNameKey(newName) !== typeNameKey(current.name)) {
        const clash = ndb
          .prepare('SELECT 1 FROM thought_types_v WHERE name_key = ? AND id <> ?')
          .get(typeNameKey(newName), id);
        if (clash) {
          throw new EtnError('DUPLICATE', `thought type "${newName}" already exists`, {
            name: newName,
          });
        }
      }
    }

    const sets: string[] = [];
    const args: unknown[] = [];
    if (newName !== undefined) {
      sets.push('name = ?', 'name_key = ?');
      args.push(newName, typeNameKey(newName));
    }
    if (changes.parent_id !== undefined) {
      if (current.is_root) {
        throw new EtnError('VALIDATION_ERROR', "the root type has no parent", {
          entity: 'thought_type',
          id,
        });
      }
      const nextParent = resolveParentId(ndb, changes.parent_id);
      if (nextParent !== current.parent_id) {
        // 0.8.2, задача 8ea1ab6a: смена parent_id у типа мысли разрешена,
        // если в живой сети перепланирование безопасно:
        //   (1) запрет по живым слоям — если в любом не-базовом слое есть
        //       мысли с типом из {изменяемый + потомки + старый/новый родитель},
        //       это потенциально рассогласует base_version теневых строк при
        //       слиянии — отказ без флага;
        //   (2) иначе — диалог подтверждения: перечень живых мыслей, которые
        //       поменяют эффективный набор свойств, плюс риск висячих
        //       override'ов; первый PATCH без `confirmed` отдаёт 422 с details
        //       `reparent_impact` и счётчиками, повторный с `confirmed=true`
        //       выполняет правку.
        const impact = computeReparentImpact(
          ndb,
          'thought_types',
          id,
          current.parent_id,
          nextParent,
        );
        if (impact !== null) {
          if (impact.layers_open_count > 0) {
            // (1) живой слой с теневыми строками — отказ.
            const sample = impact.layers.slice(0, 5).map((l) => ({
              layer_id: l.layer_id,
              layer_title: l.layer_title,
              count: l.count,
            }));
            throw new EtnError(
              'VALIDATION_ERROR',
              `reparenting is forbidden: ${impact.layers_open_count} open layer(s) contain ${impact.total_count} thoughts with a type from the affected set; merge or discard the layer first.`,
              {
                entity: 'thought_type',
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
          // (2) без живых слоёв — требуем подтверждение у пользователя
          // ТОЛЬКО когда у типа есть живые мысли в базе. Пустой тип
          // (нетронутая смена родителя у только что созданного или
          // неиспользуемого типа) — обычный PATCH без подтверждения:
          // менять цепочку наследования не у чего.
          const usage = ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM thoughts_v WHERE type_id IN (${impact.affected_type_ids.map(() => '?').join(',')})`,
            )
            .get(...impact.affected_type_ids) as { c: number };
          if (usage.c > 0 && opts.confirmed !== true) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `reparenting will affect ${usage.c} live thoughts: their effective property set will change; default overrides may become dangling. Confirm the change (confirmed=true) or cancel it.`,
              {
                entity: 'thought_type',
                id,
                kind: 'reparent_impact',
                affected_type_ids: impact.affected_type_ids,
                thoughts_count: usage.c,
                requires_confirmation: true,
              },
            );
          }
        }
        if (nextParent !== null) {
          assertParentValid(ndb, 'thought_types', id, nextParent);
        }
        sets.push('parent_id = ?');
        args.push(nextParent);
      }
    }
    const optStr = (v: string | null | undefined, col: string) => {
      if (v !== undefined) {
        sets.push(`${col} = ?`);
        args.push(v ?? null);
      }
    };
    optStr(changes.icon, 'icon');
    optStr(changes.icon_kind, 'icon_kind');
    if (changes.icon_color !== undefined) {
      // Цвет символа иконки типа: пусто или HEX `#rrggbb` (задача 4105bd6a).
      assertIconColor(changes.icon_color);
    }
    optStr(changes.icon_color, 'icon_color');
    optStr(changes.fg_color, 'fg_color');
    optStr(changes.bg_color, 'bg_color');
    optStr(changes.description, 'description');
    optStr(changes.comment_template_md, 'comment_template_md');
    const optFont = (v: boolean | null | undefined, col: string) => {
      if (v !== undefined) {
        sets.push(`${col} = ?`);
        args.push(v === null ? null : v ? 1 : 0);
      }
    };
    optFont(changes.font_bold, 'font_bold');
    optFont(changes.font_italic, 'font_italic');
    optFont(changes.font_underline, 'font_underline');
    optFont(changes.font_strike, 'font_strike');

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    sets.push('version = ?', 'updated_at = ?', 'updated_by = ?', 'updated_at_ms = ?');
    args.push(current.version + 1, now, actorUserId, nowMs);
    // S4 (13-layers.md §5.1): shadow copy on first edit in a working layer;
    // the UPDATE targets the connection's layer row only.
    materializeShadow(ndb, 'thought_types', id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE thought_types SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);
    return getThoughtTypeOrThrow(ndb, id);
  });
}

/** Options for {@link updateThoughtType}. */
export interface UpdateThoughtTypeOptions {
  /**
   * Подтверждение смены `parent_id` поверх перечня затронутых мыслей
   * (задача 8ea1ab6a, версия 0.8.2). По умолчанию `false`: первый вызов с
   * реальной сменой родителя у типа, у которого есть живые мысли в живых
   * (не базовых) слоях, отвечает `422 VALIDATION_ERROR` с details
   * `{ kind: 'reparent_impact', total_count, layers_open_count, layers[] }`;
   * запрет по живым слоям действует без флага — `confirmed=true` его
   * не отменяет. UI должен показать диалог с перечнем слоёв и мыслей и
   * повторить PATCH с `confirmed=true`.
   */
  confirmed?: boolean;
}

/** Options for {@link deleteThoughtType}. */
export interface DeleteThoughtTypeOptions {
  /**
   * When true, null `type_id` on thoughts of the type before deleting it.
   * Since 0.16.1 (ошибка d4802371) `force` is also what allows deleting a type
   * that has child types: the whole subtree goes with it (children first).
   */
  force?: boolean;
  /** User performing the delete (recorded on the nulling update). */
  actorUserId?: string;
}

/**
 * Delete a thought type (docs/03-server-api.md §8).
 *
 * Throws:
 *   * `NOT_FOUND` (404) if the type does not exist;
 *   * `VERSION_CONFLICT` (409) if `expectedVersion` is set and does not match
 *     the requested type (descendants are removed without a version check — a
 *     cascade is an explicit `force` decision, ошибка d4802371);
 *   * `VALIDATION_ERROR` (422) for the root type (undeletable), for a type
 *     with child types when `force` is not set (`details.children` — the number
 *     of descendants), or when thoughts still reference the requested type and
 *     `force` is not set. With `force`, those thoughts' `type_id` is set to
 *     NULL (and their `updated_at`/`updated_by` refreshed) before the type row
 *     is removed.
 *
 * Since 0.16.1 (ошибка d4802371) `force` deletes the WHOLE subtree: the
 * requested type plus every descendant, children before their parent (a
 * preorder walk reversed). Without `force` a type with child types is still
 * rejected — the caller must ask the user explicitly.
 *
 * The type's property definitions are deleted along with it — and, since S2
 * dropped the `property_id` FKs (docs/13-layers.md §3), their stored values and
 * default overrides are removed explicitly in the same transaction. Each type
 * of the subtree gets exactly the single-type treatment, so no orphaned
 * parents or bindings remain.
 *
 * S4 (13-layers.md §5.2, §13): in a working layer the deletion materialises
 * tombstones over each type's visible subtree — the type row, its property
 * definitions, their values/overrides — and (with `force`) shadows of the
 * visible thoughts referencing the type with `type_id = NULL`; the base rows
 * stay intact. Tombstones are laid bottom-up, like the physical deletion.
 */
export function deleteThoughtType(
  ndb: NetworkDb,
  id: string,
  expectedVersion: number | undefined,
  opts: DeleteThoughtTypeOptions = {},
): void {
  ndb.transaction(() => {
    const lockActor = opts.actorUserId ?? null;
    enforceLock(ndb, 'thought_type', id, lockActor);
    const current = getThoughtTypeOrThrow(ndb, id);
    // Preorder: the requested type first, then every descendant (the L21
    // helper reads the layer-resolved tree). Deletion goes bottom-up — a child
    // before its parent (ошибка d4802371).
    const subtree = subtreeIds(ndb, 'thought_types', id);
    // Захват потомков поддерева (корень уже проверен enforceLock выше) и
    // мыслей, у которых force снимет type_id, проверяется до сверки версии
    // (порядок «захват → версия»).
    enforceLocks(ndb, 'thought_type', subtree.slice(1), lockActor);
    if (opts.force && subtree.length > 0) {
      const placeholders = subtree.map(() => '?').join(', ');
      const affectedThoughtIds = (
        isBaseContext(ndb)
          ? ndb
              .prepare(`SELECT id FROM thoughts WHERE type_id IN (${placeholders}) AND layer_id = ? -- layers:physical-read — основа: захват мыслей типа до сверки версии`)
              .all(...subtree, ndb.layerId)
          : ndb.prepare(`SELECT id FROM thoughts_v WHERE type_id IN (${placeholders})`).all(...subtree)
      ) as { id: string }[];
      enforceLocks(
        ndb,
        'thought',
        affectedThoughtIds.map((row) => row.id),
        lockActor,
      );
    }
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'thought type version mismatch', {
        entity: 'thought_type',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (current.is_root) {
      throw new EtnError('VALIDATION_ERROR', "the root thought type cannot be deleted", {
        entity: 'thought_type',
        id,
      });
    }
    const children = subtree.length - 1;
    if (children > 0 && !opts.force) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `the type has child types (${children}); pass force=1 to delete them together or move them first`,
        { entity: 'thought_type', id, children },
      );
    }
    const usage = ndb.prepare('SELECT COUNT(*) AS c FROM thoughts_v WHERE type_id = ?').get(id) as {
      c: number;
    };
    if (usage.c > 0 && !opts.force) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `thought type is in use by ${usage.c} thought(s); pass force=1 to detach them`,
        { entity: 'thought_type', id, in_use: usage.c },
      );
    }
    const actorUserId = opts.actorUserId ?? 'system';
    const bottomUp = [...subtree].reverse();
    if (!isBaseContext(ndb)) {
      for (const typeId of bottomUp) tombstoneThoughtTypeSubtree(ndb, typeId, actorUserId);
      return;
    }
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    // Scoped to the base layer row: a live shadow of a thought in another
    // layer keeps its `type_id` (the layer has not agreed to the detach).
    const detachThoughts = ndb.prepare(
      'UPDATE thoughts SET type_id = NULL, updated_at = ?, updated_by = ?, updated_at_ms = ?, content_changed_at = ? WHERE type_id = ? AND layer_id = ?',
    );
    // A type's property BINDINGS go with it (0.6.5: a binding is the
    // property's role in this type). Stored values are deliberately NOT
    // touched — they address registry properties, not bindings, and become
    // values outside type (02-data-model.md §3.5a); the same goes for other
    // types' overrides of these properties (they reference the registry too).
    // Only the type's own override rows die with it.
    const deleteBindings = ndb.prepare(
      "DELETE FROM type_properties WHERE owner_type = 'thought_type' AND owner_id = ?", // layers:physical-write — базовая ветка слоёного удаления типа мысли
    );
    const deleteOverrides = ndb.prepare(
      "DELETE FROM type_property_overrides WHERE owner_type = 'thought_type' AND type_id = ?", // layers:physical-write — базовая ветка слоёного удаления типа мысли
    );
    // layers:physical-write — базовая ветка слоёного удаления типа мысли
    const deleteType = ndb.prepare('DELETE FROM thought_types WHERE id = ?');
    for (const typeId of bottomUp) {
      detachThoughts.run(now, actorUserId, nowMs, now, typeId, ndb.layerId);
      deleteBindings.run(typeId);
      deleteOverrides.run(typeId);
      deleteType.run(typeId);
    }
  });
}

/**
 * Tombstone cascade of a thought type deletion in a working layer
 * (13-layers.md §5.2, §13): visible bindings and the type's own overrides,
 * then the visible thoughts' `type_id = NULL` (as shadow edits), then the
 * type row itself. Values survive as outside-type values (0.6.5).
 */
function tombstoneThoughtTypeSubtree(ndb: NetworkDb, typeId: string, actorUserId: string): void {
  const defIds = (
    ndb
      .prepare(
        "SELECT id FROM type_properties_v WHERE owner_type = 'thought_type' AND owner_id = ?",
      )
      .all(typeId) as { id: string }[]
  ).map((r) => r.id);
  // Overrides stored on this type die with it; other types' overrides for the
  // same registry properties stay valid (0.6.5).
  const overrideIds = (
    ndb
      .prepare(
        `SELECT id FROM type_property_overrides_v
         WHERE owner_type = 'thought_type' AND type_id = ?`,
      )
      .all(typeId) as { id: string }[]
  ).map((r) => r.id);
  for (const overrideId of overrideIds) {
    materializeTombstone(ndb, 'type_property_overrides', overrideId);
  }
  for (const defId of defIds) materializeTombstone(ndb, 'type_properties', defId);
  // Thoughts still pointing at the type get a shadow with type_id = NULL
  // (same detach semantics as `force` in the base).
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const thoughtIds = (
    ndb.prepare('SELECT id FROM thoughts_v WHERE type_id = ?').all(typeId) as { id: string }[]
  ).map((r) => r.id);
  for (const thoughtId of thoughtIds) {
    materializeShadow(ndb, 'thoughts', thoughtId);
    ndb
      .prepare(
        'UPDATE thoughts SET type_id = NULL, version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?, content_changed_at = ? WHERE id = ? AND layer_id = ?',
      )
      .run(now, actorUserId, nowMs, now, thoughtId, ndb.layerId);
  }
  materializeTombstone(ndb, 'thought_types', typeId);
}

/**
 * Validate that a `type_id` value may be stored on a thought: the type must
 * exist and must not be the root (the root's settings apply to untyped
 * thoughts implicitly — it is not assignable, docs/08-ui-spec.md §8.1).
 */
export function assertThoughtTypeAssignable(ndb: NetworkDb, typeId: string): void {
  const row = ndb
    .prepare('SELECT is_root FROM thought_types_v WHERE id = ?')
    .get(typeId) as { is_root: number } | undefined;
  if (!row) {
    throw new EtnError('NOT_FOUND', `thought type ${typeId} not found`, {
      entity: 'thought_type',
      id: typeId,
    });
  }
  if (row.is_root === 1) {
    throw new EtnError(
      'VALIDATION_ERROR',
      "the root type is not assigned to thoughts; leave the thought untyped",
      { entity: 'thought_type', id: typeId },
    );
  }
}

/** Ancestor chain of a thought type, from the type itself up to the root. */
export function thoughtTypeChain(ndb: NetworkDb, typeId: string): string[] {
  return typeAncestors(ndb, 'thought_types', typeId);
}
