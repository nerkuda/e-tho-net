/**
 * Network lifecycle service (task B13 interface, real impl in task C10).
 *
 * Creating a network is more than a `_system.db` insert: it must allocate the
 * `networks/<id>/` directory, run the per-network `data.db` migrations and seed
 * the protected HOME thought (`is_root=1, is_protected=1`). Deleting a network
 * checkpoints its WAL, removes the directory and the registry row.
 *
 * Registry membership reads/writes that live entirely in `_system.db`
 * (`networks`, `network_members`, `user_preferences`) are handled by
 * {@link SystemDb} and are NOT part of this interface; this service orchestrates
 * the filesystem + per-DB lifecycle and calls SystemDb for the registry rows.
 */

import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';

import { BASE_LAYER_ID, EtnError, type Network, type TypeRoles } from '@etn/shared';

import type { SystemDb } from '../db/system-db.js';
import { closeNetworkDb, openNetworkDb } from '../db/network-db.js';
import { closeWritePoolNetwork } from '../db/write-pool.js';
import { closeReaderPoolNetwork } from '../db/reader-pool.js';
import { networkDir } from '../paths.js';
import { ensureDefaultShelf } from './publication-service.js';
import { assertNetworkSelfDescriptionLimit } from './network-write-service.js';
import { assignHomeThought, type AssignHomeThoughtResult } from './network-home-service.js';
import { removeNetworkUserFiles } from './user-file-service.js';
import type { Logger } from '../logger.js';

/** Network lifecycle operations that require filesystem + per-DB work. */
export interface NetworkService {
  /**
   * Create a network: allocate `networks/<id>/`, build `data.db` (with
   * migrations), seed HOME, and insert the registry + owner membership rows.
   *
   * @returns the new {@link Network} registry row.
   */
  createNetwork(
    ownerId: string,
    displayName: string,
    description?: string | null,
    typeRoles?: TypeRoles,
  ): Promise<Network>;

  /**
   * Delete a network: WAL checkpoint the network DB, remove the
   * `networks/<id>/` directory, and delete the registry row (cascades to
   * `network_members`). Admin-only.
   */
  deleteNetwork(networkId: string): Promise<void>;

  /**
   * Validate every non-null entry of a `type_roles` dictionary a caller wants
   * to persist on a network (task ba024a45 / 0.7.2, ADR 46d17a91). `null`
   * clears the role and is always valid. A non-null id must exist as a
   * `thought_types.id` row in this network's `data.db`; a stale id would
   * silently break `etn.networks.structure` / `etn.instructions`, so it is
   * rejected here with `VALIDATION_ERROR`. The returned dictionary preserves
   * the same shape — `null` entries stay `null`, valid ids are returned as
   * the verified strings (currently a no-op but keeps the call symmetric with
   * future enrichments).
   *
   * @returns the value to persist (`null` entries preserved, verified ids echoed).
   */
  validateTypeRoles(networkId: string, typeRoles: TypeRoles): TypeRoles;

  /**
   * Назначить HOME-мысль сети (задача 1013b281, требование 7de2f3e0):
   * прежняя HOME теряет `is_root`/`is_protected`, назначенная получает их —
   * одна транзакция в БАЗОВОМ контексте `data.db`. Валидация и семантика —
   * `domain/network-home-service.ts`; соединение сети остаётся в пуле.
   * Смена HOME — изменение мысли: захват прежней и новой HOME проверяется до
   * записи (требование f8d55c19, `actorUserId` — инициатор из фасада).
   *
   * @throws EtnError `NOT_FOUND` — мысли нет в основе сети;
   *   `VALIDATION_ERROR` — мысль неактивна или помечена на удаление;
   *   `LOCKED` — чужая мысль (прежняя/новая HOME) захвачена.
   */
  setHomeThought(
    networkId: string,
    thoughtId: string,
    actorUserId?: string | null,
  ): AssignHomeThoughtResult;
}

/**
 * Real {@link NetworkService} over the filesystem + `_system.db`
 * (docs/02-data-model.md §4 init, §6 delete).
 *
 * Construct with the resolved data directory and the open {@link SystemDb}, then
 * hand the instance to the networks route. Every create/delete is logged through
 * the injected logger (audit-log rows are written by the caller, which knows the
 * acting user — this service's interface deliberately carries no actor).
 */
export class NetworkServiceImpl implements NetworkService {
  /**
   * @param systemDb - open `_system.db` accessor (registry + membership rows).
   * @param dataDir - absolute ETN data directory.
   * @param log - optional logger for lifecycle progress.
   */
  constructor(
    private readonly systemDb: SystemDb,
    private readonly dataDir: string,
    private readonly log?: Logger,
  ) {}

  async createNetwork(
    ownerId: string,
    displayName: string,
    description?: string | null,
    typeRoles: TypeRoles = {},
  ): Promise<Network> {
    // Предел самоописания (требование 2da0e70e): при создании проверяется
    // ТОЛЬКО `description` — `when_to_use` при создании не сохраняется, он
    // задаётся обновлением и проверяется там. Проверка обязана быть ДО
    // `openNetworkDb` (N17): иначе отказ 601 оставит orphan-каталог и
    // `data.db` сети, которой нет в реестре.
    assertNetworkSelfDescriptionLimit('description', description);

    const networkId = randomUUID();
    this.log?.debug({ networkId, ownerId, displayName }, 'creating network');

    // 1. Allocate directory tree + open data.db with migrations applied. The
    //    migrations seed the base layer row (025, fixed BASE_LAYER_ID) — the
    //    base exists before any thought, per docs/13-layers.md §2.1.
    const ndb = openNetworkDb(this.dataDir, networkId, this.log);

    // Валидация непустых `type_roles` — по тем же правилам, что при правке
    // сети (задача 9ea7fe0b, ADR 46d17a91): значение роли обязано быть
    // `thought_types.id` этой сети. Проверка возможна только после миграций —
    // корневой тип создаётся вместе с сетью и тоже допустим (021_type_hierarchy).
    // Отказ не оставляет каталог и `data.db` сети, которой нет в реестре (N17):
    // соединение закрывается, каталог снимается до проброса ошибки.
    let validatedRoles: TypeRoles;
    try {
      validatedRoles = this.validateTypeRoles(networkId, typeRoles);
    } catch (err) {
      closeNetworkDb(networkId);
      rmSync(networkDir(this.dataDir, networkId), { recursive: true, force: true });
      throw err;
    }

    // 2. Seed the protected HOME thought in a single transaction. Заодно
    //    создаётся дефолтная полка «Полка» (0.11.1, задача 8c2660e6; карточка
    //    c80951ea v2) — в сети всегда есть хотя бы одна живая полка. Полка
    //    пишется в основу (`ndb` открыт в базовом контексте), автор — владелец.
    const homeId = randomUUID();
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    ndb.transaction(() => {
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, is_protected, is_root, active,
                                 version, created_at, created_by, updated_at, updated_by,
                                 created_at_ms, updated_at_ms,
                                 content_changed_at, actuality_changed_at)
           VALUES (?, 'HOME', 'home', 1, 1, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(homeId, now, ownerId, now, ownerId, nowMs, nowMs, now, now);
      ensureDefaultShelf(ndb, ownerId);
    });

    // 3. Record registry + owner membership in _system.db (atomic). Both rows
    //    succeed or roll back together; if this throws, the caller should still
    //    end up with no half-registered network because the directory is inert
    //    without a registry row.
    const network = this.systemDb.transaction(() => {
      const created = this.systemDb.createNetworkRow(
        networkId,
        ownerId,
        displayName,
        description ?? null,
        validatedRoles,
      );
      this.systemDb.addNetworkMember(networkId, ownerId, 'owner', ownerId);
      return created;
    });

    // 4. Release the per-DB connection; it reopens on demand on first access.
    closeNetworkDb(networkId);
    this.log?.info({ networkId, homeId }, 'network created');
    return network;
  }

  async deleteNetwork(networkId: string): Promise<void> {
    this.log?.debug({ networkId }, 'deleting network');

    // 0. Освободить сеть в обоих пулах ДО удаления файлов (ошибка abcd3f0b):
    //    sticky-привязка write-пула держит writer-соединение, а reader-воркер —
    //    кэшированное read-only соединение к `data.db`; `rmSync` получает EBUSY.
    //    Явные API закрывают воркеры и ждут их выхода.
    await Promise.all([closeWritePoolNetwork(networkId), closeReaderPoolNetwork(networkId)]);

    // 1. Open (if not already) so we can checkpoint, then close.
    const ndb = openNetworkDb(this.dataDir, networkId, this.log);
    ndb.pragma('wal_checkpoint(TRUNCATE)');
    closeNetworkDb(networkId);

    // 2. Remove the per-network directory tree (data.db, -wal, -shm, attachments/).
    const dir = networkDir(this.dataDir, networkId);
    rmSync(dir, { recursive: true, force: true });

    // 3. Delete the registry row (cascades to network_members, user_preferences).
    this.systemDb.deleteNetworkRow(networkId);

    // 4. Remove the wallpapers of the network: user_files rows + bytes on disk
    //    (0.16.1, task 5db41abf). There is no FK cascade — networks live in
    //    separate databases (entity 62fd29b5).
    const removedWallpapers = removeNetworkUserFiles(this.systemDb, networkId);

    this.log?.info({ networkId, removedWallpapers }, 'network deleted');
  }

  validateTypeRoles(networkId: string, typeRoles: TypeRoles): TypeRoles {
    // The network DB is cached process-wide; opening it here also keeps it warm
    // for the route's own follow-up requests. We deliberately do NOT close it
    // — concurrent requests share the same connection (better-sqlite3 is
    // synchronous and re-entrant inside a transaction).
    const ndb = openNetworkDb(this.dataDir, networkId, this.log);
    const out: TypeRoles = {};
    for (const [role, value] of Object.entries(typeRoles) as Array<
      [keyof TypeRoles, string | null]
    >) {
      if (value === null) {
        // Explicit role clear: always accepted.
        (out as Record<string, string | null>)[role] = null;
        continue;
      }
      const row = ndb
        .prepare('SELECT id FROM thought_types_v WHERE id = ? LIMIT 1')
        .get(value) as { id: string } | undefined;
      if (row === undefined) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `Type for role "${role}" not found in the network.`,
          { field: `type_roles.${role}`, value },
        );
      }
      (out as Record<string, string | null>)[role] = row.id;
    }
    return out;
  }

  setHomeThought(
    networkId: string,
    thoughtId: string,
    actorUserId: string | null = null,
  ): AssignHomeThoughtResult {
    // Контекст ОСНОВЫ (задача 1013b281): признак HOME — свойство сети, а не
    // слоя; сессия может работать в рабочем слое, но назначение адресует
    // строку основы. Соединение кэшируется процессом — не закрываем.
    const baseNdb = openNetworkDb(this.dataDir, networkId, this.log, BASE_LAYER_ID);
    return assignHomeThought(baseNdb, thoughtId, actorUserId);
  }
}
