/**
 * Object-locks domain service (task 2031df5e, requirements f8d55c19
 * «захват — границы и запрет записи» and 9ac48831 «сброс захватов»;
 * сущность e0a1ae3a «object_locks», операция 8919b057 «/locks»,
 * события 235477e0 «edit.*»).
 *
 * A lock is a soft server-side reservation on one entity of one network:
 * while the lock is held by a user, write operations against that entity
 * from anyone else (REST, MCP, other WebSocket clients) are rejected with
 * `409 LOCKED` carrying the holder's id. Reads are never blocked.
 *
 * State lives in the `object_locks` table (migration 034) and is intentionally
 * not branchable — locks are session-scoped, network-global and cleared on
 * server start. The lock service exposes four primitives the routes and the
 * real-time gateway call into:
 *
 *   * {@link acquireLock}   — REST/WS `POST /locks` (or its MCP equivalent);
 *   * {@link releaseLock}   — REST `DELETE /locks/:lock_id` (only by owner);
 *   * {@link listLocks}     — `GET /locks` (filterable by user/client);
 *   * {@link clearLocksForUser} — REST `POST /locks/clear { user_id }`;
 *
 * Two bulk resets sit next to those:
 *
 *   * {@link clearLocksForClient} — called by the WebSocket gateway on every
 *     socket 'close' (requirement 9ac48831);
 *   * {@link clearAllLocks}       — called by `openNetworkDb` on first open
 *     of a network in the current process (requirement 9ac48831 — «старт»).
 *
 * And the guards mutating domain services call before touching a locked
 * entity:
 *
 *   * {@link enforceLock} — throws `LOCKED` when a foreign user holds the
 *     lock; own locks always pass;
 *   * {@link enforceLocks} — the same for a batch of ids of one entity kind
 *     in one query (cascades and bulk operations, no N+1);
 *   * {@link enforceLinkLock} — the same for a link plus the thoughts playing
 *     its endpoints (requirement f8d55c19: «и связей с захваченной мыслью»).
 *
 * The lock service itself is **purely a table layer**: it does not emit
 * real-time events and does not consult `users` / `members`. Route and
 * gateway callers are responsible for those side effects (so the same
 * primitives can be reused by the MCP layer without doubling the wiring).
 */

import { randomUUID } from 'node:crypto';

import { EtnError, type LockEntityType } from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';

/** Wire shape returned by {@link acquireLock} and reused by REST responses. */
export interface LockRow {
  id: string;
  entity_type: string;
  entity_id: string;
  user_id: string;
  client_id: string | null;
  acquired_at_ms: number;
}

/** Physical row read from `object_locks`. */
interface ObjectLockRow {
  id: string;
  entity_type: string;
  entity_id: string;
  network_id: string;
  user_id: string;
  client_id: string | null;
  acquired_at_ms: number;
}

/** Convert a physical row to the wire shape (drops `network_id`). */
function toLockRow(row: ObjectLockRow): LockRow {
  return {
    id: row.id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    user_id: row.user_id,
    client_id: row.client_id,
    acquired_at_ms: row.acquired_at_ms,
  };
}

/** Read one lock row by primary key, or `undefined`. */
function lockById(ndb: NetworkDb, lockId: string): ObjectLockRow | undefined {
  return ndb
    .prepare(
      `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
       FROM object_locks WHERE id = ? LIMIT 1`,
    )
    .get(lockId) as ObjectLockRow | undefined;
}

/**
 * Acquire (or refresh) the lock on `(entity_type, entity_id)` for `userId`.
 *
 * Idempotent for the same user: a repeated acquire on an already-held object
 * updates `client_id`/`acquired_at_ms` and returns the existing lock — the
 * spec's «продление». A different holder is rejected with `LOCKED` carrying
 * the existing holder's coordinates (REST `409`, MCP equivalent).
 */
export function acquireLock(
  ndb: NetworkDb,
  params: {
    entityType: string;
    entityId: string;
    userId: string;
    clientId: string | null;
  },
): LockRow {
  const networkId = ndb.networkId;
  const nowMs = Date.now();

  return ndb.transaction(() => {
    const existing = ndb
      .prepare(
        `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
         FROM object_locks
         WHERE network_id = ? AND entity_type = ? AND entity_id = ?
         LIMIT 1`,
      )
      .get(networkId, params.entityType, params.entityId) as ObjectLockRow | undefined;

    if (existing !== undefined) {
      if (existing.user_id === params.userId) {
        // Свой захват — продление (требование f8d55c19).
        ndb.prepare(
          `UPDATE object_locks
             SET client_id = ?, acquired_at_ms = ?
           WHERE id = ?`,
        ).run(params.clientId, nowMs, existing.id);
        return {
          ...existing,
          client_id: params.clientId,
          acquired_at_ms: nowMs,
        };
      }
      throw new EtnError(
        'LOCKED',
        "the object is being edited by another member",
        {
          entity_type: params.entityType,
          entity_id: params.entityId,
          holder: {
            user_id: existing.user_id,
            client_id: existing.client_id,
          },
          lock_id: existing.id,
          acquired_at_ms: existing.acquired_at_ms,
        },
      );
    }

    const id = randomUUID();
    ndb.prepare(
      `INSERT INTO object_locks
         (id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      params.entityType,
      params.entityId,
      networkId,
      params.userId,
      params.clientId,
      nowMs,
    );
    return {
      id,
      entity_type: params.entityType,
      entity_id: params.entityId,
      user_id: params.userId,
      client_id: params.clientId,
      acquired_at_ms: nowMs,
    };
  });
}

/**
 * Release the lock with id `lockId`. Only the holder may release —
 * anyone else gets `403 FORBIDDEN`. Releasing an unknown lock is
 * `404 LOCK_NOT_FOUND`.
 */
export function releaseLock(ndb: NetworkDb, lockId: string, userId: string): LockRow {
  return ndb.transaction(() => {
    const row = lockById(ndb, lockId);
    if (row === undefined) {
      throw new EtnError('LOCK_NOT_FOUND', `lock ${lockId} not found`, {
        lock_id: lockId,
      });
    }
    if (row.user_id !== userId) {
      // Чужой захват — снять его нельзя (только clear для всех или владельцу).
      throw new EtnError('FORBIDDEN', "only the lock owner can release someone else's lock", {
        lock_id: lockId,
        holder_user_id: row.user_id,
      });
    }
    ndb.prepare('DELETE FROM object_locks WHERE id = ?').run(lockId);
    return toLockRow(row);
  });
}

/**
 * List active locks for `networkId`, optionally filtered by `userId` and/or
 * `clientId`. Either filter may be `null` (= "no constraint on that column").
 * Used by `GET /locks` for the «Участники мыслесети» panel.
 */
export function listLocks(
  ndb: NetworkDb,
  filters: { userId?: string | null; clientId?: string | null } = {},
): LockRow[] {
  const clauses: string[] = ['network_id = ?'];
  const args: unknown[] = [ndb.networkId];
  if (filters.userId !== undefined && filters.userId !== null) {
    clauses.push('user_id = ?');
    args.push(filters.userId);
  }
  if (filters.clientId !== undefined && filters.clientId !== null) {
    clauses.push('client_id = ?');
    args.push(filters.clientId);
  }
  const rows = ndb
    .prepare(
      `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
       FROM object_locks
       WHERE ${clauses.join(' AND ')}
       ORDER BY acquired_at_ms, id`,
    )
    .all(...args) as ObjectLockRow[];
  return rows.map(toLockRow);
}

/**
 * Remove every lock held by `userId` in the current network (manual reset
 * through `POST /locks/clear { user_id }`). Returns the rows that were
 * removed so the caller can fan out `edit.cleared` events with the same
 * `reason: 'manual'`. Self-only: `userId` is the only argument.
 */
export function clearLocksForUser(ndb: NetworkDb, userId: string): LockRow[] {
  return ndb.transaction(() => {
    const rows = ndb
      .prepare(
        `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
         FROM object_locks WHERE network_id = ? AND user_id = ?`,
      )
      .all(ndb.networkId, userId) as ObjectLockRow[];
    if (rows.length > 0) {
      ndb.prepare('DELETE FROM object_locks WHERE network_id = ? AND user_id = ?').run(
        ndb.networkId,
        userId,
      );
    }
    return rows.map(toLockRow);
  });
}

/**
 * Remove every lock whose `client_id` matches — called by the WebSocket
 * gateway when a connection closes (requirement 9ac48831, «разрыв WS»).
 * Returns the rows that were removed for event fan-out with
 * `reason: 'ws_disconnect'`.
 */
export function clearLocksForClient(ndb: NetworkDb, clientId: string): LockRow[] {
  return ndb.transaction(() => {
    const rows = ndb
      .prepare(
        `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
         FROM object_locks WHERE network_id = ? AND client_id = ?`,
      )
      .all(ndb.networkId, clientId) as ObjectLockRow[];
    if (rows.length > 0) {
      ndb.prepare('DELETE FROM object_locks WHERE network_id = ? AND client_id = ?').run(
        ndb.networkId,
        clientId,
      );
    }
    return rows.map(toLockRow);
  });
}

/**
 * Remove every lock in the network — called by `openNetworkDb` on first
 * open in the current process (requirement 9ac48831, «старт»). Used to
 * fan out `edit.cleared` with `reason: 'server_start'` after a restart.
 */
export function clearAllLocks(ndb: NetworkDb): LockRow[] {
  return ndb.transaction(() => {
    const rows = ndb
      .prepare(
        `SELECT id, entity_type, entity_id, network_id, user_id, client_id, acquired_at_ms
         FROM object_locks WHERE network_id = ?`,
      )
      .all(ndb.networkId) as ObjectLockRow[];
    if (rows.length > 0) {
      ndb.prepare('DELETE FROM object_locks WHERE network_id = ?').run(ndb.networkId);
    }
    return rows.map(toLockRow);
  });
}

/**
 * Throws `409 LOCKED` when a lock on `(entityType, entityId)` is currently
 * held by someone other than `actorUserId`. Own locks always pass (even when
 * held by the same user through another client/session). Unknown / unheld
 * objects also pass.
 *
 * Called by mutating domain services before validation/version checks:
 * thoughts, links (with endpoints via {@link enforceLinkLock}), thought and
 * link types, comments (through their owner locks), attachments (attachment
 * plus owner locks), property registry, type bindings/overrides and property
 * values. Named views (`thought-custom-views-service`,
 * `thought-type-views-service`) and layers (`layer-service`) are NOT
 * lock-checked: requirement f8d55c19 does not list them as lockable objects,
 * and operation 5e55b7bb explicitly exempts custom views from a thought's
 * `edit.acquired` lock.
 * Read services do NOT call it — reads are never blocked (requirement
 * f8d55c19, «Чтение никогда не блокируется»).
 *
 * Pass `actorUserId = null` to skip the check entirely — used by
 * system-initiated admin operations (layer merge cascade, internal auto-purge
 * when a layer is deleted or merged) where blocking on a stale lock would be
 * wrong. User-driven writes (including the trash purge) must always pass a
 * real id.
 */
export function enforceLock(
  ndb: NetworkDb,
  entityType: LockEntityType,
  entityId: string,
  actorUserId: string | null,
): void {
  if (actorUserId === null) {
    return;
  }
  const row = ndb
    .prepare(
      `SELECT user_id, client_id, acquired_at_ms
       FROM object_locks
       WHERE network_id = ? AND entity_type = ? AND entity_id = ?
       LIMIT 1`,
    )
    .get(ndb.networkId, entityType, entityId) as
    | { user_id: string; client_id: string | null; acquired_at_ms: number }
    | undefined;
  if (row === undefined) {
    return;
  }
  if (row.user_id === actorUserId) {
    return;
  }
  throw new EtnError(
    'LOCKED',
    "the object is being edited by another member",
    {
      entity_type: entityType,
      entity_id: entityId,
      holder: { user_id: row.user_id, client_id: row.client_id },
      acquired_at_ms: row.acquired_at_ms,
    },
  );
}

/**
 * Lock check for operations on a relation: the link itself (when `linkId` is
 * given) and the thoughts playing its endpoints. Current endpoints are read
 * from `links_v`; `thoughtIds` carries additional participants — endpoints of
 * a new or repointed relation, or an explicit pair for edge creation.
 *
 * Requirement f8d55c19 blocks changing the object AND links with a captured
 * thought; `actorUserId = null` skips the check (system operations).
 */
export function enforceLinkLock(
  ndb: NetworkDb,
  linkId: string | null,
  actorUserId: string | null,
  thoughtIds: readonly string[] = [],
): void {
  if (actorUserId === null) {
    return;
  }
  if (linkId !== null) {
    enforceLock(ndb, 'link', linkId, actorUserId);
    const row = ndb
      .prepare('SELECT source_id, target_id FROM links_v WHERE id = ?')
      .get(linkId) as { source_id: string; target_id: string } | undefined;
    if (row !== undefined) {
      enforceLock(ndb, 'thought', row.source_id, actorUserId);
      enforceLock(ndb, 'thought', row.target_id, actorUserId);
    }
  }
  for (const thoughtId of new Set(thoughtIds)) {
    if (thoughtId.length > 0) {
      enforceLock(ndb, 'thought', thoughtId, actorUserId);
    }
  }
}

/**
 * Массовая проверка захвата: то же, что {@link enforceLock}, но для набора
 * id одного вида сущности — одним SQL-запросом на порцию (без N+1). Чужой
 * захват любого объекта — `LOCKED` с держателем. Нужна каскадам и пакетным
 * операциям (например, force-удаление типа снимает `type_id` у всех его
 * мыслей/рёбер): до изменения они собирают затрагиваемые строки и проверяют
 * захват всех разом. `actorUserId = null` пропускает проверку (системные
 * операции).
 */
export function enforceLocks(
  ndb: NetworkDb,
  entityType: LockEntityType,
  entityIds: readonly string[],
  actorUserId: string | null,
): void {
  if (actorUserId === null) {
    return;
  }
  const ids = [...new Set(entityIds)].filter((id) => id.length > 0);
  // Порция ограничена числом параметров SQLite; 400 + 3 служебных — запас.
  const CHUNK = 400;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const row = ndb
      .prepare(
        `SELECT entity_id, user_id, client_id, acquired_at_ms
           FROM object_locks
          WHERE network_id = ? AND entity_type = ? AND user_id <> ?
            AND entity_id IN (${placeholders})
          ORDER BY acquired_at_ms, id
          LIMIT 1`,
      )
      .get(ndb.networkId, entityType, actorUserId, ...chunk) as
      | { entity_id: string; user_id: string; client_id: string | null; acquired_at_ms: number }
      | undefined;
    if (row !== undefined) {
      throw new EtnError(
        'LOCKED',
        "the object is being edited by another member",
        {
          entity_type: entityType,
          entity_id: row.entity_id,
          holder: { user_id: row.user_id, client_id: row.client_id },
          acquired_at_ms: row.acquired_at_ms,
        },
      );
    }
  }
}
