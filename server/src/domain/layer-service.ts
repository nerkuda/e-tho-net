/**
 * Change-layer domain service (task S7, docs/13-layers.md §2, §7, §10.1;
 * docs/03-server-api.md §5a).
 *
 * Layers are copy-on-write branches of the network; this service owns the
 * non-branchable `layers` metadata table (§2.2) and the server-side session
 * default (`session_layers`, §7.1). It runs on any connection context — the
 * metadata and the session table are layer-independent — but routes use the
 * base-layer connection for these operations.
 *
 * Rights (§7.2): every network member has the same layer rights — create,
 * select, merge (S8, not here) and delete any layer. No per-role checks.
 */

import { randomUUID } from 'node:crypto';

import {
  BASE_LAYER_ID,
  EtnError,
  type Layer,
  type LayerColors,
  type LayerDeleteResult,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { deleteLayerActivity } from './activity-service.js';
import { purgeTrash } from './trash-service.js';
import type { WriteActivityEntry } from './write-wrapper.js';

/** Maximum depth of ordinary layers above the base (§2.1: base→L1→…→L4). */
export const MAX_LAYER_DEPTH = 4;

/** Title/comment/git-branch length limit, mirrors `display_name` of networks. */
const TITLE_LIMIT = 200;

/** `#rrggbb` hex colour of the layer indication (0.6.4, §2.2a). */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Row shape of the physical `layers` table. */
interface LayerRow {
  id: string;
  parent_id: string | null;
  title: string;
  comment: string | null;
  git_branch: string | null;
  colors: string | null;
  is_service: number;
  is_base: number;
  depth: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  last_activity_at: string;
  created_at_ms: number;
  updated_at_ms: number;
  version: number;
}

/** ISO-8601 timestamp with second precision (§2.2: «точность до секунды»). */
function nowSeconds(): string {
  return new Date().toISOString().slice(0, 19) + 'Z';
}

/** Fetch one `layers` row or `undefined`. */
function layerRow(ndb: NetworkDb, id: string): LayerRow | undefined {
  return ndb
    .prepare(
      `SELECT id, parent_id, title, comment, git_branch, colors, is_service, is_base,
              depth, created_by, updated_by, created_at, last_activity_at,
              created_at_ms, updated_at_ms, version
       FROM layers WHERE id = ? LIMIT 1`,
    )
    .get(id) as LayerRow | undefined;
}

/** Whole-descendant-subtree size per layer (excluding the layer itself). */
function childrenCounts(ndb: NetworkDb): Map<string, number> {
  const rows = ndb
    .prepare(
      `WITH RECURSIVE tree(root, node) AS (
         SELECT id, id FROM layers
         UNION ALL
         SELECT t.root, l.id FROM layers l JOIN tree t ON l.parent_id = t.node
       )
       SELECT root, COUNT(*) - 1 AS children_count FROM tree GROUP BY root`,
    )
    .all() as { root: string; children_count: number }[];
  return new Map(rows.map((r) => [r.root, r.children_count]));
}

/**
 * Parses the stored `layers.colors` JSON into the wire {@link LayerColors}.
 * Written by this service only, so a malformed value means external tampering
 * — degrade to `null` (theme defaults) instead of failing every read.
 */
function parseLayerColors(raw: string | null): LayerColors | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isLayerColors(parsed)) return parsed;
    return null;
  } catch {
    return null;
  }
}

/** Runtime shape check of a {@link LayerColors} object (all fields present). */
function isLayerColors(value: unknown): value is LayerColors {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return isThemeColor(v['focus_stripe']) && isThemeColor(v['background']);
}

/** Runtime shape check of one `{"dark": "#rrggbb", "light": "#rrggbb"}` pair. */
function isThemeColor(value: unknown): value is LayerColors['focus_stripe'] {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v['dark'] === 'string' &&
    typeof v['light'] === 'string' &&
    HEX_COLOR_RE.test(v['dark']) &&
    HEX_COLOR_RE.test(v['light'])
  );
}

/**
 * Validates the client-supplied `colors` payload (0.6.4, §2.2a): `null` clears
 * (theme defaults); an object must carry BOTH keys (`focus_stripe`,
 * `background`) and, inside each, BOTH themes (`dark`, `light`) as `#rrggbb`
 * hex strings — anything partial or malformed is a 422 `VALIDATION_ERROR`
 * (an incomplete object would silently leave half the indication themed).
 */
export function validateLayerColors(value: unknown): LayerColors | null {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      "colors must be an object { focus_stripe, background } with dark/light themes, or null.",
      { field: 'colors' },
    );
  }
  const v = value as Record<string, unknown>;
  const pair = (key: 'focus_stripe' | 'background'): LayerColors['focus_stripe'] => {
    const rec = v[key] as { dark?: unknown; light?: unknown } | null | undefined;
    if (
      typeof rec !== 'object' ||
      rec === null ||
      typeof rec.dark !== 'string' ||
      typeof rec.light !== 'string'
    ) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `colors.${key} must contain both the dark and light keys.`,
        { field: 'colors', key },
      );
    }
    const result: LayerColors['focus_stripe'] = { dark: rec.dark, light: rec.light };
    for (const theme of ['dark', 'light'] as const) {
      const hex = result[theme];
      if (!HEX_COLOR_RE.test(hex)) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `colors.${key}.${theme} must be a hex string #rrggbb.`,
          { field: 'colors', key, theme, value: hex },
        );
      }
    }
    return result;
  };
  // Extra keys are ignored (forward compatibility), the known ones validated.
  return {
    focus_stripe: pair('focus_stripe'),
    background: pair('background'),
  };
}

/** Map a physical row + counters to the wire {@link Layer} DTO. */
function toLayer(row: LayerRow, childrenCount: number, currentLayerId: string): Layer {
  return {
    id: row.id,
    parent_id: row.parent_id,
    title: row.title,
    comment: row.comment,
    git_branch: row.git_branch,
    colors: parseLayerColors(row.colors),
    is_service: row.is_service === 1,
    is_base: row.is_base === 1,
    depth: row.depth,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at: row.created_at,
    last_activity_at: row.last_activity_at,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
    version: row.version,
    children_count: childrenCount,
    current: row.id === currentLayerId,
  };
}

/** Assert that `id` addresses an existing layer, return its row. */
function requireLayer(ndb: NetworkDb, id: string): LayerRow {
  const row = layerRow(ndb, id);
  if (row === undefined) {
    throw new EtnError('NOT_FOUND', `layer ${id} not found`, { entity: 'layer', id });
  }
  return row;
}

/**
 * All layers of the network with hierarchy metadata (§2.2), newest last.
 * Service layers (`is_service = 1`) are hidden unless `includeService` —
 * otherwise the selection list drowns in auto-created reserve layers (§10.1).
 * Each element carries `children_count` (the DELETE cascade confirmation,
 * §2.4) and `current` for the session's selected layer.
 */
export function listLayers(
  ndb: NetworkDb,
  opts: { includeService?: boolean; currentLayerId?: string } = {},
): Layer[] {
  const currentLayerId = opts.currentLayerId ?? BASE_LAYER_ID;
  const counts = childrenCounts(ndb);
  const rows = (
    ndb
      .prepare(
        `SELECT id, parent_id, title, comment, git_branch, colors, is_service, is_base,
                depth, created_by, updated_by, created_at, last_activity_at,
                created_at_ms, updated_at_ms, version
         FROM layers ${opts.includeService === true ? '' : 'WHERE is_service = 0'}
         ORDER BY depth, created_at, id`,
      )
      .all() as LayerRow[]
  ).map((row) => toLayer(row, counts.get(row.id) ?? 0, currentLayerId));
  return rows;
}

/**
 * Снимок слоя для журнала/уведомлений: `parent_id` и `title` на момент
 * чтения, или `null`, когда слой отсутствует. Читается до физического
 * удаления строки каскадом — фасады (REST DELETE /layers/:id и
 * `etn.layers.delete`) используют его, чтобы перевести сессии поддерева на
 * родителя и записать снимок в activity_log.
 */
export function getLayerSnapshot(
  ndb: NetworkDb,
  id: string,
): { parent_id: string | null; title: string } | null {
  const row = ndb.prepare('SELECT parent_id, title FROM layers WHERE id = ?').get(id) as
    { parent_id: string | null; title: string } | undefined;
  return row ?? null;
}

/** Input of {@link createLayer}. */
export interface CreateLayerInput {
  /** Parent layer id; the route defaults it to the session's current layer (§2.3). */
  parentId: string;
  title: string;
  comment?: string | null;
  gitBranch?: string | null;
  /** Colour indication (0.6.4, §2.2a); the client passes creation defaults so
   *  a fresh layer is immediately visually distinct. */
  colors?: LayerColors | null;
  /** Creator user id (§2.2 `created_by`); required. */
  createdBy: string;
}

/** Validate an optional nullable string field with a length limit. */
function fieldText(value: string | null | undefined, field: string): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  if (trimmed.length > TITLE_LIMIT) {
    throw new EtnError('VALIDATION_ERROR', `${field} is longer than ${TITLE_LIMIT} characters.`, {
      field,
      limit: TITLE_LIMIT,
    });
  }
  return trimmed;
}

/**
 * Create a layer under the given parent (§2.3). The depth limit is enforced
 * here: a parent at depth 4 cannot get children — 422 `VALIDATION_ERROR`
 * (§2.1). Service layers (created by the merge machinery, S8) bypass the
 * depth limit — they are not meant for work.
 */
export function createLayer(ndb: NetworkDb, input: CreateLayerInput): Layer {
  const title = input.title.trim();
  if (title.length === 0 || title.length > TITLE_LIMIT) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `title must be a non-empty string of at most ${TITLE_LIMIT} characters.`,
      { field: 'title', limit: TITLE_LIMIT },
    );
  }
  const comment = fieldText(input.comment ?? null, 'comment');
  const gitBranch = fieldText(input.gitBranch ?? null, 'git_branch');
  const colors = input.colors ?? null;

  return ndb.transaction(() => {
    const parent = requireLayer(ndb, input.parentId);
    if (parent.depth >= MAX_LAYER_DEPTH) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `the layer depth limit was exceeded (${MAX_LAYER_DEPTH}); parent "${parent.title}" is already at the maximum level`,
        { field: 'parent_id', parent_depth: parent.depth, limit: MAX_LAYER_DEPTH },
      );
    }
    const id = randomUUID();
    const nowMs = Date.now();
    const now = nowSeconds();
    ndb
      .prepare(
        `INSERT INTO layers (id, parent_id, title, comment, git_branch, colors, is_service, is_base,
                           depth, created_by, updated_by, created_at, last_activity_at,
                           created_at_ms, updated_at_ms, version)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        id,
        parent.id,
        title,
        comment,
        gitBranch,
        colors === null ? null : JSON.stringify(colors),
        parent.depth + 1,
        input.createdBy,
        input.createdBy,
        now,
        now,
        nowMs,
        nowMs,
      );
    return toLayer(layerRow(ndb, id) as LayerRow, 0, id);
  });
}

/**
 * Rename a layer / edit its comment / replace its colours (§2.2, §10.1,
 * §2.2a). The base layer's title is fixed («Основа») — a rename attempt is
 * 422 regardless of rights (§2.1); editing the base's `comment` is allowed.
 * The base layer never carries colours — a `colors` assignment on it is 422
 * (the base IS the theme default). `expectedVersion` is the usual `If-Match`
 * optimistic lock (409 `VERSION_CONFLICT` on mismatch).
 */
export function updateLayer(
  ndb: NetworkDb,
  id: string,
  changes: { title?: string; comment?: string | null; colors?: LayerColors | null },
  expectedVersion: number | undefined,
  actorUserId: string,
): Layer {
  const title = changes.title === undefined ? undefined : changes.title.trim();
  if (title !== undefined && (title.length === 0 || title.length > TITLE_LIMIT)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `title must be a non-empty string of at most ${TITLE_LIMIT} characters.`,
      { field: 'title', limit: TITLE_LIMIT },
    );
  }
  const comment = fieldText(changes.comment, 'comment');

  return ndb.transaction(() => {
    const row = requireLayer(ndb, id);
    if (row.is_base === 1 && title !== undefined) {
      throw new EtnError('VALIDATION_ERROR', "the base layer name is fixed and cannot be edited.", {
        field: 'title',
        layer_id: id,
      });
    }
    if (row.is_base === 1 && changes.colors !== undefined) {
      throw new EtnError(
        'VALIDATION_ERROR',
        "the base layer has no colors: the base layer is the default theme.",
        { field: 'colors', layer_id: id },
      );
    }
    if (expectedVersion !== undefined && expectedVersion !== row.version) {
      throw new EtnError('VERSION_CONFLICT', 'layer version mismatch', {
        entity: 'layer',
        id,
        expected_version: expectedVersion,
        current_version: row.version,
      });
    }
    if (title !== undefined || comment !== undefined || changes.colors !== undefined) {
      const nowMs = Date.now();
      ndb
        .prepare(
          `UPDATE layers SET
           title = COALESCE(?, title),
           comment = CASE WHEN ? THEN ? ELSE comment END,
           colors = CASE WHEN ? THEN ? ELSE colors END,
           version = version + 1,
           updated_by = ?, updated_at_ms = ?
         WHERE id = ?`,
        )
        .run(
          title ?? null,
          comment !== undefined ? 1 : 0,
          comment ?? null,
          changes.colors !== undefined ? 1 : 0,
          changes.colors === undefined || changes.colors === null
            ? null
            : JSON.stringify(changes.colors),
          actorUserId,
          nowMs,
          id,
        );
    }
    const counts = childrenCounts(ndb);
    return toLayer(requireLayer(ndb, id), counts.get(id) ?? 0, id);
  });
}

/** Ids of the layer and its whole descendant subtree (§2.4: deletion is a
 * subtree-wide operation), in stable parent-before-child order. */
export function layerSubtreeIds(ndb: NetworkDb, id: string): string[] {
  return (
    ndb
      .prepare(
        `WITH RECURSIVE subtree(id, ord) AS (
           SELECT id, 0 FROM layers WHERE id = ?
           UNION ALL
           SELECT l.id, s.ord + 1 FROM layers l JOIN subtree s ON l.parent_id = s.id
         )
         SELECT su.id FROM subtree su JOIN layers l ON l.id = su.id
         ORDER BY su.ord, l.created_at, l.id`,
      )
      .all(id) as { id: string }[]
  ).map((r) => r.id);
}

/**
 * Delete a layer together with its whole descendant subtree (§2.4).
 *
 *   * the base layer is undeletable — 422 (§2.1/§2.4);
 *   * `cascade` must echo the layer's `children_count` from the list response:
 *     a mismatched number is 409 (the client's picture is stale), a missing
 *     number with living descendants is 422 carrying the actual
 *     `children_count`; a childless layer deletes without the parameter;
 *   * every session sitting on the deleted subtree (the layer or any
 *     descendant) is switched to the deleted layer's parent (§2.4);
 *   * the physical DELETE cascades through `layers.parent_id` (the subtree)
 *     and `layer_id → layers.id` (all shadow rows and tombstones of the
 *     branchable tables — §2.4 «физически удаляет все его теневые строки»);
 *   * right after the deletion the trash is auto-purged (§2.4, S13): the
 *     dropped shadow rows may have been the last thing holding marked rows
 *     back from physical deletion.
 *
 * Must run on the base-layer connection (the auto-purge physically deletes).
 *
 * @param switchedAtSeq - the network's real-time `max_seq` at call time (task
 *   S9), recorded on every re-pointed session so their next resync is forced
 *   (see `switched_at_seq` above).
 */
export function deleteLayer(
  ndb: NetworkDb,
  id: string,
  cascade: number | undefined,
  switchedAtSeq: number,
): LayerDeleteResult {
  return ndb.transaction(() => runDeleteLayer(ndb, id, cascade, switchedAtSeq).result);
}

/** Ядро удаления слоя: результат + записи журнала авто-очистки корзины. */
function runDeleteLayer(
  ndb: NetworkDb,
  id: string,
  cascade: number | undefined,
  switchedAtSeq: number,
): { result: LayerDeleteResult; purge_activity: readonly WriteActivityEntry[] } {
  const row = requireLayer(ndb, id);
  if (row.is_base === 1) {
    throw new EtnError('VALIDATION_ERROR', "the base layer cannot be deleted.", {
      field: 'layer_id',
      layer_id: id,
    });
  }
  const subtree = layerSubtreeIds(ndb, id);
  const childrenCount = subtree.length - 1;
  if (cascade === undefined) {
    if (childrenCount > 0) {
      throw new EtnError(
        'VALIDATION_ERROR',
        "the layer has children: pass cascade=<children_count> to confirm.",
        { field: 'cascade', children_count: childrenCount },
      );
    }
  } else if (cascade !== childrenCount) {
    throw new EtnError(
      'VERSION_CONFLICT',
      "the layer's child count changed: refresh the layer list and retry.",
      { field: 'cascade', children_count: childrenCount, cascade },
    );
  }

  // Sessions on the deleted subtree move to the deleted layer's parent
  // (§2.4) — never to a dangling layer id. The parent always exists: the
  // base is not deletable, so a non-base layer always has one. This is a
  // forced layer switch (task S9, 13-layers.md §12): `switched_at_seq`
  // (migration 028) is bumped too, so those sessions' next `resume`/
  // `etn.changes.list` forces a full resync instead of a stale delta.
  const placeholders = subtree.map(() => '?').join(', ');
  ndb
    .prepare(
      `UPDATE session_layers SET layer_id = ?, updated_at = ?, switched_at_seq = ?
       WHERE layer_id IN (${placeholders})`,
    )
    .run(row.parent_id, nowSeconds(), switchedAtSeq, ...subtree);

  // Журнал активности (задача 6bcccd2b, требование 1f7f789b): при удалении
  // слоя без слияния все его события должны исчезнуть без следа. Чистим
  // по всему поддереву, чтобы и вложенные слои не оставили «висящих»
  // ссылок на удалённый слой. До физического DELETE FROM layers: слой
  // должен ещё существовать, чтобы пройти возможные проверки внешних ключей
  // (на текущий момент FK на `activity_log.layer_id` нет — зачищаем явно).
  for (const layerId of subtree) {
    deleteLayerActivity(ndb, ndb.networkId, layerId);
  }

  // Physical delete: FK cascades remove the subtree (parent_id) and every
  // shadow row / tombstone of the branchable tables (layer_id).
  ndb.prepare('DELETE FROM layers WHERE id = ?').run(id);

  // Auto-purge (§2.4, S13): removed shadow rows may unblock marked thoughts.
  // События раздаёт фасад через `deleteLayerWithEvents`, журнал (deleted-
  // строки purge-жертв, включая attachment/deleted — ошибка c997ddc7)
  // передаётся наверх в `purge_activity`.
  const purge = purgeTrash(ndb);
  const { purged, skipped } = purge.result;
  return {
    result: { deleted: subtree.length, purged, skipped },
    purge_activity: purge.activity ?? [],
  };
}

/** Ids of rows physically deleted by {@link deleteLayer}'s auto-purge — the
 * route fans out the standard `thought.deleted`/`link.deleted` events for
 * them. Returned by {@link deleteLayerWithEvents}. */
export interface LayerDeleteOutcome extends LayerDeleteResult {
  deleted_thought_ids: string[];
  deleted_link_ids: string[];
  /** Записи журнала авто-очистки корзины (thought/link/publication/shelf/
   * attachment `deleted` со снимками до удаления) — фасад пишет их в
   * `runWrite` того же вызова (ошибка c997ddc7). */
  purge_activity: readonly WriteActivityEntry[];
}

/**
 * {@link deleteLayer} + the id lists the route needs to fan out trash-purge
 * deletion events (same fan-out as `POST /trash/purge`). Marked rows are read
 * before the transaction and diffed against the survivors after it: a marked
 * row disappears either through the purge (unblocked by the dropped shadow
 * rows) or through the layer cascade itself (its only physical row lived in
 * the deleted subtree) — both warrant a `*.deleted` event.
 */
export function deleteLayerWithEvents(
  ndb: NetworkDb,
  id: string,
  cascade: number | undefined,
  switchedAtSeq: number,
): LayerDeleteOutcome {
  const markedBefore = {
    // layers:physical-read — дифф помеченных строк всех слоёв для событий автоочистки.
    // DISTINCT: у строки основы и её тени в слое может быть по строке с
    // пометкой — id мысли/связи обязан попасть в deleted_*_ids один раз,
    // иначе фасад эмитит дубль `*.deleted` (ошибка c997ddc7, раунд 2).
    thoughts: (
      ndb
        .prepare('SELECT DISTINCT id FROM thoughts WHERE marked_for_deletion = 1 -- layers:physical-read')
        .all() as { id: string }[]
    ).map((r) => r.id),
    links: (
      ndb
        .prepare('SELECT DISTINCT id FROM links WHERE marked_for_deletion = 1 -- layers:physical-read')
        .all() as { id: string }[]
    ).map((r) => r.id),
  };
  const core = ndb.transaction(() => runDeleteLayer(ndb, id, cascade, switchedAtSeq));
  const survivedThoughts = new Set(
    (
      ndb
        .prepare('SELECT id FROM thoughts WHERE marked_for_deletion = 1 -- layers:physical-read')
        .all() as { id: string }[]
    ).map((r) => r.id),
  );
  const survivedLinks = new Set(
    (
      ndb
        .prepare('SELECT id FROM links WHERE marked_for_deletion = 1 -- layers:physical-read')
        .all() as { id: string }[]
    ).map((r) => r.id),
  );
  return {
    ...core.result,
    deleted_thought_ids: markedBefore.thoughts.filter((tid) => !survivedThoughts.has(tid)),
    deleted_link_ids: markedBefore.links.filter((lid) => !survivedLinks.has(lid)),
    purge_activity: core.purge_activity,
  };
}

/**
 * The session's current layer (§7.1): `(user_id, client_id)` default from
 * `session_layers`, falling back to the base when nothing is recorded or the
 * recorded layer no longer exists (a stale row cannot survive the API — the
 * delete route re-points sessions — but degrade defensively instead of
 * failing every request).
 */
export function resolveSessionLayer(
  ndb: NetworkDb,
  userId: string,
  clientId: string | null,
): { id: string; title: string } {
  const recorded = ndb
    .prepare('SELECT layer_id FROM session_layers WHERE user_id = ? AND client_id = ? LIMIT 1')
    .get(userId, clientId ?? '') as { layer_id: string } | undefined;
  if (recorded !== undefined) {
    const row = layerRow(ndb, recorded.layer_id);
    if (row !== undefined) {
      return { id: row.id, title: row.title };
    }
  }
  const base = layerRow(ndb, BASE_LAYER_ID);
  return { id: BASE_LAYER_ID, title: base?.title ?? 'Основа' };
}

/**
 * Switch the session's current layer (§7.1): every later request of this
 * `(user_id, client_id)` — reads and writes — runs in the new layer's context.
 * Service layers cannot be selected (§2.1/§8.2: hidden from selection).
 *
 * @param switchedAtSeq - the network's real-time `max_seq` at call time (task
 *   S9, 13-layers.md §12). Recorded in `switched_at_seq` (migration 028) only
 *   when the layer actually changes — selecting the already-current layer is
 *   a no-op, not a switch, and must not force a resync. The gateway's
 *   `resume` handler and `etn.changes.list` use the stored value to detect a
 *   stale cache spanning the switch.
 */
export function setSessionLayer(
  ndb: NetworkDb,
  userId: string,
  clientId: string | null,
  layerId: string,
  switchedAtSeq: number,
): { id: string; title: string } {
  const row = requireLayer(ndb, layerId);
  if (row.is_service === 1) {
    throw new EtnError('VALIDATION_ERROR', "a service layer cannot be selected for work.", {
      field: 'layer_id',
      layer_id: layerId,
    });
  }
  const cid = clientId ?? '';
  const current = ndb
    .prepare(
      'SELECT layer_id, switched_at_seq FROM session_layers WHERE user_id = ? AND client_id = ? LIMIT 1',
    )
    .get(userId, cid) as { layer_id: string; switched_at_seq: number } | undefined;
  const isRealSwitch = current === undefined || current.layer_id !== layerId;
  const effectiveSwitchSeq = isRealSwitch ? switchedAtSeq : (current?.switched_at_seq ?? 0);
  ndb
    .prepare(
      `INSERT INTO session_layers (user_id, client_id, layer_id, updated_at, switched_at_seq)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, client_id) DO UPDATE SET layer_id = excluded.layer_id,
                                                   updated_at = excluded.updated_at,
                                                   switched_at_seq = excluded.switched_at_seq`,
    )
    .run(userId, cid, layerId, nowSeconds(), effectiveSwitchSeq);
  return { id: row.id, title: row.title };
}

/**
 * The session's recorded `switched_at_seq` (task S9, 13-layers.md §12): the
 * network's `max_seq` at the moment this `(user_id, client_id)` session's
 * layer last changed, or `0` when it never switched (still on the base by
 * default, or has never called {@link setSessionLayer}/hit the delete cascade
 * of {@link deleteLayer}). Callers with `since_seq`/`last_seq` older than this
 * value must force a full resync (13-layers.md §12).
 */
export function resolveSessionSwitchSeq(
  ndb: NetworkDb,
  userId: string,
  clientId: string | null,
): number {
  const row = ndb
    .prepare(
      'SELECT switched_at_seq FROM session_layers WHERE user_id = ? AND client_id = ? LIMIT 1',
    )
    .get(userId, clientId ?? '') as { switched_at_seq: number } | undefined;
  return row?.switched_at_seq ?? 0;
}
