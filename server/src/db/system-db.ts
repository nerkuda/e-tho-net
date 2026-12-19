/**
 * `SystemDb` — typed wrapper over the `_system.db` SQLite database
 * (docs/02-data-model.md §2).
 *
 * Responsibilities (task B4):
 *   * open the database file (creating it if missing), set `journal_mode=WAL`
 *     and `foreign_keys=ON`, and apply pending migrations;
 *   * own the prepared statements and expose the small set of operations needed
 *     by tasks B5 (API-key auth) and B6 (`etn init`). Richer CRUD (admin/user
 *     routes, preferences, audit query) is layered on top in B12–B14.
 *
 * Booleans map to INTEGER 0/1 at the SQLite boundary; the {@link User} / {@link
 * ApiKey} domain types carry real booleans (per @etn/shared).
 */

import type Database from 'better-sqlite3';
import DatabaseConstructor from 'better-sqlite3';
import { existsSync, mkdirSync } from 'node:fs';

import type {
  AnyRealtimeEvent,
  ApiKey,
  AuditCategory,
  AuditLogEntry,
  AuditQuery,
  Network,
  NetworkListItem,
  NetworkMember,
  NetworkRole,
  RealtimeActor,
  RealtimeMeta,
  TypeRoles,
  User,
} from '@etn/shared';
import { BASE_LAYER_ID, defaultFirstDayOfWeek, IDEMPOTENCY_TTL_MINUTES } from '@etn/shared';

import type { Logger } from '../logger.js';
import { systemDbPath, systemMigrationsDir } from '../paths.js';
import { runMigrations } from './migrator.js';
import { openNetworkDb } from './network-db.js';
import {
  WAL_JOURNAL_SIZE_LIMIT_BYTES,
  walCheckpoint,
  type WalCheckpointMode,
  type WalCheckpointStats,
} from './wal-checkpoint.js';

/**
 * Критерий «первый администратор есть» — единственный источник и для
 * {@link SystemDb.hasFirstUser}, и для read-only проверки
 * {@link SystemDb.checkFirstUser} (задача 686c5d76). Вынесен в константу,
 * чтобы проба на базе предыдущей версии не могла разойтись с рабочей веткой.
 */
const COUNT_FIRST_USER_SQL = 'SELECT COUNT(*) AS c FROM users WHERE is_first_user = 1';

/** Raw `user_files` row — a user's file in a network (entity 62fd29b5, ADR a5888535). */
export interface UserFileRow {
  user_id: string;
  /** Network the file belongs to (revision 2026-11-13, task 5db41abf). */
  network_id: string;
  kind: string;
  /** Absolute path under `ETN_DATA_DIR/users/<user_id>/files/`. */
  file_path: string;
  /** SHA-256 of the stored bytes. */
  content_hash: string;
  file_size: number;
  mime_type: string;
  /** JSON metadata computed by the client, stored as is. */
  meta: string;
  /** Epoch ms of the last overwrite. */
  updated_at: number;
}

/**
 * Raw `attachment_action_tokens` row (migration 020, task 0ba37e4d, entity
 * fccf782d). Only the SHA-256 `token_hash` is stored — the token value never
 * reaches the database (requirement 0ed20f4e).
 */
export interface AttachmentActionTokenRow {
  id: string;
  token_hash: string;
  /** `download` | `upload` (validated by the service, not the schema). */
  action: string;
  network_id: string;
  user_id: string;
  key_id: string;
  layer_id: string;
  /** Target attachment of a `download` token, else `null`. */
  attachment_id: string | null;
  /** Target owner kind of an `upload` token, else `null`. */
  owner_type: string | null;
  /** Target owner id of an `upload` token, else `null`. */
  owner_id: string | null;
  created_at: string;
  expires_at: string;
  expires_at_ms: number;
  max_uses: number;
  uses_left: number;
}

/** Raw `users` row shape (INTEGER booleans). */
interface UserRow {
  id: string;
  username: string;
  display_name: string | null;
  is_admin: number;
  is_first_user: number;
  disabled: number;
  created_at: string;
  updated_at: string;
}

/** Raw `api_keys` row shape (INTEGER booleans). */
interface ApiKeyRow {
  id: string;
  user_id: string;
  label: string | null;
  key_hash: string;
  key_prefix: string;
  read_only: number;
  max_writes_per_minute: number | null;
  disabled: number;
  created_at: string;
  last_used_at: string | null;
}

/** Convert a raw users row to a {@link User} (booleans). */
function rowToUser(r: UserRow): User {
  return {
    id: r.id,
    username: r.username,
    display_name: r.display_name,
    is_admin: r.is_admin === 1,
    is_first_user: r.is_first_user === 1,
    disabled: r.disabled === 1,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** Convert a raw api_keys row to an {@link ApiKey} (booleans, hash omitted). */
function rowToApiKey(r: ApiKeyRow): ApiKey {
  return {
    id: r.id,
    user_id: r.user_id,
    label: r.label,
    prefix: r.key_prefix,
    read_only: r.read_only === 1,
    max_writes_per_minute: r.max_writes_per_minute,
    disabled: r.disabled === 1,
    created_at: r.created_at,
    last_used_at: r.last_used_at,
  };
}

/**
 * Parse the JSON-encoded `type_roles` column back into a {@link TypeRoles}
 * dictionary (task ba024a45 / 0.7.2, ADR 46d17a91). The column is created
 * with `NOT NULL DEFAULT '{}'` by migration 013, so `null` should never be
 * stored, but defensive parsing tolerates legacy rows from before the
 * migration landed. Malformed JSON yields `{}` rather than throwing — the
 * column is a metadata field and a single corrupted row must not break
 * `GET /networks` for the rest of the system.
 */
export function parseTypeRolesColumn(raw: string | null | undefined): TypeRoles {
  if (raw === null || raw === undefined || raw === '') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: TypeRoles = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') {
        (out as Record<string, string | null>)[key] = value;
      } else if (value === null) {
        (out as Record<string, string | null>)[key] = null;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Encode a {@link TypeRoles} dictionary for storage in the `type_roles` TEXT column. */
export function encodeTypeRolesColumn(value: TypeRoles | null | undefined): string {
  if (value === null || value === undefined) return '{}';
  return JSON.stringify(value);
}

/** Raw `networks` row shape (INTEGER booleans; `type_roles` as JSON text). */
interface NetworkRow {
  id: string;
  display_name: string;
  owner_id: string;
  description: string | null;
  when_to_use: string | null;
  conventions: string | null;
  examples: string | null;
  type_roles: string;
  first_day_of_week: number;
  language: string | null;
  created_at: string;
  updated_at: string;
}

/** Convert a raw `networks` row into a {@link Network} domain object. */
export function rowToNetwork(r: NetworkRow): Network {
  return {
    id: r.id,
    display_name: r.display_name,
    owner_id: r.owner_id,
    description: r.description,
    when_to_use: r.when_to_use,
    conventions: r.conventions,
    examples: r.examples,
    type_roles: parseTypeRolesColumn(r.type_roles),
    first_day_of_week:
      typeof r.first_day_of_week === 'number' && r.first_day_of_week >= 1 && r.first_day_of_week <= 7
        ? r.first_day_of_week
        : 1,
    language: r.language ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** Input for {@link SystemDb.createUser}. */
export interface CreateUserParams {
  id: string;
  username: string;
  displayName: string | null;
  /** Defaults to false. */
  isAdmin?: boolean;
  /** Defaults to false; set true only for the `etn init` root user. */
  isFirstUser?: boolean;
}

/** Input for {@link SystemDb.createApiKey}. */
export interface CreateApiKeyParams {
  id: string;
  userId: string;
  label: string | null;
  /** SHA-256 hex digest of the full key. */
  keyHash: string;
  /** First {@link API_KEY_PREFIX_LENGTH} hex chars after `etn_`. */
  keyPrefix: string;
  /** Defaults to false. */
  readOnly?: boolean;
  /** Per-key MCP write rate limit override; `null`/omitted — server default. */
  maxWritesPerMinute?: number | null;
}

/** Input for {@link SystemDb.insertAuditLog}. */
export interface InsertAuditLogParams {
  /** User performing the action; `null`/omitted for the system actor. */
  actorUserId?: string | null;
  /** Network context; `null`/omitted for system-level operations. */
  networkId?: string | null;
  category: AuditCategory;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  /** Any JSON-serialisable value; stored as TEXT. */
  details?: unknown;
}

/**
 * One authorship-bearing table (per task d37b4f43 / migration 033). Every
 * table here carries `created_by`/`updated_by` columns; the
 * {@link SystemDb.findUserAuthorship} guard checks them in one query.
 */
export type AuthorshipTable =
  | 'thoughts'
  | 'links'
  | 'thought_types'
  | 'link_types'
  | 'properties'
  | 'comments'
  | 'attachments'
  | 'layers'
  | 'property_values';

/** Result of {@link SystemDb.findUserAuthorship}: first match across all networks. */
export interface AuthorshipHit {
  /** Id of the network where authorship was found. */
  network_id: string;
  /** Name of the table holding the authored row. */
  table: AuthorshipTable;
}

/** Result of {@link SystemDb.findApiKeyByHash} — key plus its owner. */
export interface ApiKeyWithUser {
  apiKey: ApiKey;
  user: User;
}

/**
 * Строка журнала заданий обновления сервера (таблица `update_jobs`, миграция
 * `016_update_jobs.sql`, сущность «Задание обновления сервера» 1f39811c,
 * задача 0a27a63b).
 *
 * `stage` хранится строкой: набор допустимых значений и их терминальность —
 * знание домена (`server/src/update/apply.ts`), а не схемы. `updated_at` и
 * `finished_at` — служебные поля хранения: сущность отдаёт клиенту только
 * `id`/`target_version`/`stage`/`started_at`/`error`/`reason`/`failed_stage`/
 * `exit_code`/`log_path`/`backup_path`. Причина сбоя машиночитаема
 * (миграция `018_update_jobs_failure_fields.sql`, задача 4f6c972a).
 */
export interface UpdateJobRow {
  id: string;
  target_version: string;
  stage: string;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  error: string | null;
  /** `UpdateJobFailureReason` или `null` (задание до миграции 018 / успех). */
  reason: string | null;
  /** Этап, на котором задание остановилось; `null` — неизвестен. */
  failed_stage: string | null;
  /** Код возврата установщика; `null` — кода нет. */
  exit_code: number | null;
  /** Путь к журналу установщика; `null` — журнал не найден. */
  log_path: string | null;
  backup_path: string | null;
}

/** Поля задания обновления, которые меняются по ходу исполнения. */
export interface UpdateJobPatch {
  stage: string;
  /** ISO-8601 момента записи. */
  updatedAt: string;
  /** ISO-8601 момента завершения; `null` у активного задания. */
  finishedAt: string | null;
  error: string | null;
  /** Машиночитаемая причина сбоя (см. {@link UpdateJobRow.reason}). */
  reason: string | null;
  failedStage: string | null;
  exitCode: number | null;
  logPath: string | null;
  backupPath: string | null;
}

/**
 * Итог восстановления незавершённого задания при старте сервера: терминальный
 * этап, английское пояснение и машиночитаемая причина (`update/apply.ts`).
 */
export interface UpdateJobRecoveryOutcome {
  stage: 'done' | 'failed';
  error: string | null;
  /** Причина `failed` (`interrupted`); у `done` — `null`. */
  reason: string | null;
  /** Этап, на котором задание остановилось; у `done` — `null`. */
  failedStage: string | null;
}

/** A still-fresh cached idempotent response (02-data-model.md §2.7). */
export interface CachedResponse {
  status: number;
  /** JSON-encoded body as stored. */
  body: string | null;
}

/**
 * Result of {@link SystemDb.checkFirstUser}: the read-only probe used by
 * `etn init --check` (installer, task 686c5d76), which must answer "is the
 * first administrator present" without creating the data directory, the
 * database or migrations. The database is opened with `readonly: true`, but
 * SQLite in WAL mode may create the `_system.db-shm`/`_system.db-wal` sidecars
 * next to it — normal SQLite service files that do not change the database
 * contents (documented behaviour, 9b310991).
 */
export type FirstUserCheck =
  | { state: 'initialized' }
  | { state: 'not-initialized'; reason: 'no-db' | 'no-users-table' | 'no-first-user' }
  | { state: 'unreadable'; error: string };

/**
 * Typed accessor for `_system.db`.
 *
 * Construct directly with an open {@link Database} connection (used by tests
 * that manage their own PRAGMA/migrations), or via {@link SystemDb.open} for the
 * full production lifecycle.
 */
export class SystemDb {
  private readonly db: Database.Database;
  private readonly stInsertUser: Database.Statement;
  private readonly stGetUserById: Database.Statement;
  private readonly stGetUserByUsername: Database.Statement;
  private readonly stInsertApiKey: Database.Statement;
  private readonly stFindKeyByHash: Database.Statement;
  private readonly stTouchKeyUsed: Database.Statement;
  private readonly stInsertAudit: Database.Statement;
  private readonly stCountFirstUser: Database.Statement;
  private readonly stGetMemberRole: Database.Statement;
  private readonly stFindCache: Database.Statement;
  private readonly stSaveCache: Database.Statement;
  private readonly stPurgeCache: Database.Statement;
  private readonly stListUsers: Database.Statement;
  private readonly stListKeysByUser: Database.Statement;
  private readonly stGetKeyById: Database.Statement;
  private readonly stDisableKey: Database.Statement;
  private readonly stUpdateApiKeyMaxWrites: Database.Statement;
  private readonly stCountOwnedNetworks: Database.Statement;
  private readonly stUpdateUser: Database.Statement;
  private readonly stDeleteUser: Database.Statement;
  private readonly stInsertNetwork: Database.Statement;
  private readonly stGetNetworkById: Database.Statement;
  private readonly stUpdateNetwork: Database.Statement;
  private readonly stListNetworksForUser: Database.Statement;
  private readonly stInsertMember: Database.Statement;
  private readonly stDeleteMember: Database.Statement;
  private readonly stListMembers: Database.Statement;
  private readonly stSetMemberRole: Database.Statement;
  private readonly stSetNetworkOwner: Database.Statement;
  private readonly stGetPreference: Database.Statement;
  private readonly stUpsertPreference: Database.Statement;
  private readonly stDeletePreference: Database.Statement;
  private readonly stListPreferences: Database.Statement;
  private readonly stGetUserSetting: Database.Statement;
  private readonly stUpsertUserSetting: Database.Statement;
  private readonly stListUserSettings: Database.Statement;
  private readonly stGetUserFile: Database.Statement;
  private readonly stUpsertUserFile: Database.Statement;
  private readonly stDeleteUserFile: Database.Statement;
  private readonly stListUserFilesByNetwork: Database.Statement;
  private readonly stDeleteUserFilesByNetwork: Database.Statement;
  private readonly stGetSetting: Database.Statement;
  private readonly stSetSetting: Database.Statement;
  private readonly stListNetworkIds: Database.Statement;
  private readonly stNextNetworkSeq: Database.Statement;
  private readonly stNextNetworkSeqAfterDelete: Database.Statement;
  private readonly stInsertEvent: Database.Statement;
  private readonly stReadEventsAfter: Database.Statement;
  private readonly stMinEventSeq: Database.Statement;
  private readonly stMaxEventSeq: Database.Statement;
  private readonly stPruneEvents: Database.Statement;
  private readonly stListEventLogNetworks: Database.Statement;
  private readonly stInsertToolCallMetric: Database.Statement;
  private readonly stListApiKeyIdsByUser: Database.Statement;
  private readonly stListMemberNetworkIds: Database.Statement;
  private readonly stInsertUpdateJob: Database.Statement;
  private readonly stGetUpdateJob: Database.Statement;
  private readonly stLatestUpdateJob: Database.Statement;
  private readonly stActiveUpdateJob: Database.Statement;
  private readonly stListActiveUpdateJobs: Database.Statement;
  private readonly stUpdateUpdateJob: Database.Statement;
  private readonly stInsertAttachmentToken: Database.Statement;
  private readonly stFindAttachmentTokenByHash: Database.Statement;
  private readonly stConsumeAttachmentToken: Database.Statement;
  private readonly stCountActiveAttachmentTokens: Database.Statement;
  private readonly stPurgeAttachmentTokens: Database.Statement;

  /**
   * Wrap an already-open connection and prepare all statements. Does not run
   * PRAGMAs or migrations — callers that need those use {@link SystemDb.open}.
   *
   * Требование к схеме: statements готовятся для ВСЕХ таблиц текущей версии,
   * поэтому соединение обязано пройти миграции. Чтение базы предыдущей версии
   * (без новых миграций) идёт не через конструктор, а через статическую пробу
   * {@link SystemDb.checkFirstUser}: иначе отсутствующая таблица (например
   * `update_jobs` из миграции 016) роняет конструктор на `no such table` и
   * ломает контракт `etn init --check` (блокер приёмки 0a27a63b, задача
   * 686c5d76).
   */
  constructor(db: Database.Database) {
    this.db = db;
    this.stInsertUser = db.prepare(
      'INSERT INTO users (id, username, display_name, is_admin, is_first_user, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    this.stGetUserById = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    this.stGetUserByUsername = db.prepare('SELECT * FROM users WHERE username = ? LIMIT 1');
    this.stInsertApiKey = db.prepare(
      'INSERT INTO api_keys (id, user_id, label, key_hash, key_prefix, read_only, max_writes_per_minute, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.stFindKeyByHash = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? LIMIT 1');
    this.stTouchKeyUsed = db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?');
    this.stInsertAudit = db.prepare(
      'INSERT INTO audit_log (ts, actor_user_id, network_id, category, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.stCountFirstUser = db.prepare(COUNT_FIRST_USER_SQL);
    this.stGetMemberRole = db.prepare(
      'SELECT role FROM network_members WHERE user_id = ? AND network_id = ? LIMIT 1',
    );
    this.stFindCache = db.prepare(
      'SELECT status, body, ts FROM client_request_cache WHERE request_id = ? AND user_id = ? LIMIT 1',
    );
    this.stSaveCache = db.prepare(
      'INSERT OR REPLACE INTO client_request_cache (request_id, user_id, ts, status, body) VALUES (?, ?, ?, ?, ?)',
    );
    this.stPurgeCache = db.prepare('DELETE FROM client_request_cache WHERE ts < ?');
    this.stListUsers = db.prepare('SELECT * FROM users ORDER BY created_at');
    this.stListKeysByUser = db.prepare(
      'SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at',
    );
    this.stGetKeyById = db.prepare('SELECT * FROM api_keys WHERE id = ? LIMIT 1');
    this.stDisableKey = db.prepare('UPDATE api_keys SET disabled = 1 WHERE id = ?');
    this.stUpdateApiKeyMaxWrites = db.prepare(
      'UPDATE api_keys SET max_writes_per_minute = ? WHERE id = ?',
    );
    this.stCountOwnedNetworks = db.prepare('SELECT COUNT(*) AS c FROM networks WHERE owner_id = ?');
    this.stUpdateUser = db.prepare(
      'UPDATE users SET display_name = ?, is_admin = ?, disabled = ?, updated_at = ? WHERE id = ?',
    );
    this.stDeleteUser = db.prepare('DELETE FROM users WHERE id = ?');
    this.stInsertNetwork = db.prepare(
      `INSERT INTO networks (id, display_name, owner_id, description,
                             when_to_use, conventions, examples,
                             type_roles, first_day_of_week,
                             created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stGetNetworkById = db.prepare('SELECT * FROM networks WHERE id = ? LIMIT 1');
    this.stUpdateNetwork = db.prepare(
      `UPDATE networks SET display_name = ?, description = ?, when_to_use = ?,
              conventions = ?, examples = ?, type_roles = ?,
              first_day_of_week = COALESCE(?, first_day_of_week),
              language = CASE WHEN ? = 1 THEN ? ELSE language END,
              updated_at = ?
       WHERE id = ?`,
    );
    this.stListNetworksForUser = db.prepare(
      `SELECT n.id AS id, n.display_name AS display_name, n.owner_id AS owner_id,
              n.description AS description, n.when_to_use AS when_to_use,
              n.type_roles AS type_roles, n.first_day_of_week AS first_day_of_week,
              n.language AS language,
              n.created_at AS created_at, n.updated_at AS updated_at,
              m.role AS role, ou.display_name AS owner_display_name,
              (SELECT COUNT(*) FROM network_members WHERE network_id = n.id) AS members_count
       FROM network_members m
       JOIN networks n ON n.id = m.network_id
       JOIN users ou ON ou.id = n.owner_id
       WHERE m.user_id = ?
       ORDER BY n.created_at`,
    );
    this.stInsertMember = db.prepare(
      'INSERT INTO network_members (network_id, user_id, role, added_at, added_by) VALUES (?, ?, ?, ?, ?)',
    );
    this.stDeleteMember = db.prepare(
      'DELETE FROM network_members WHERE network_id = ? AND user_id = ?',
    );
    this.stListMembers = db.prepare(
      `SELECT m.network_id AS network_id, m.user_id AS user_id, m.role AS role,
              m.added_at AS added_at, m.added_by AS added_by, u.display_name AS display_name,
              u.username AS username
       FROM network_members m JOIN users u ON u.id = m.user_id
       WHERE m.network_id = ? ORDER BY m.added_at`,
    );
    this.stSetMemberRole = db.prepare(
      'UPDATE network_members SET role = ? WHERE network_id = ? AND user_id = ?',
    );
    this.stSetNetworkOwner = db.prepare(
      'UPDATE networks SET owner_id = ?, updated_at = ? WHERE id = ?',
    );
    this.stGetPreference = db.prepare(
      'SELECT value, updated_at FROM user_preferences WHERE user_id = ? AND network_id = ? AND key = ? LIMIT 1',
    );
    this.stUpsertPreference = db.prepare(
      'INSERT INTO user_preferences (user_id, network_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, network_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    this.stDeletePreference = db.prepare(
      'DELETE FROM user_preferences WHERE user_id = ? AND network_id = ? AND key = ?',
    );
    this.stListPreferences = db.prepare(
      'SELECT key, value, updated_at FROM user_preferences WHERE user_id = ? AND network_id = ? ORDER BY key',
    );
    this.stGetUserSetting = db.prepare(
      'SELECT value, updated_at FROM user_settings WHERE user_id = ? AND key = ? LIMIT 1',
    );
    this.stUpsertUserSetting = db.prepare(
      'INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    this.stListUserSettings = db.prepare(
      'SELECT key, value, updated_at FROM user_settings WHERE user_id = ? ORDER BY key',
    );
    this.stGetUserFile = db.prepare(
      'SELECT user_id, network_id, kind, file_path, content_hash, file_size, mime_type, meta, updated_at FROM user_files WHERE user_id = ? AND network_id = ? AND kind = ? LIMIT 1',
    );
    this.stUpsertUserFile = db.prepare(
      'INSERT INTO user_files (user_id, network_id, kind, file_path, content_hash, file_size, mime_type, meta, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, network_id, kind) DO UPDATE SET file_path = excluded.file_path, content_hash = excluded.content_hash, file_size = excluded.file_size, mime_type = excluded.mime_type, meta = excluded.meta, updated_at = excluded.updated_at',
    );
    this.stDeleteUserFile = db.prepare(
      'DELETE FROM user_files WHERE user_id = ? AND network_id = ? AND kind = ?',
    );
    this.stListUserFilesByNetwork = db.prepare(
      'SELECT user_id, network_id, kind, file_path, content_hash, file_size, mime_type, meta, updated_at FROM user_files WHERE network_id = ?',
    );
    this.stDeleteUserFilesByNetwork = db.prepare(
      'DELETE FROM user_files WHERE network_id = ?',
    );
    this.stGetSetting = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1');
    this.stSetSetting = db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    this.stListNetworkIds = db.prepare('SELECT id FROM networks ORDER BY id');
    this.stNextNetworkSeq = db.prepare(
      'INSERT INTO network_seq (network_id, last_seq) VALUES (?, 1) ON CONFLICT(network_id) DO UPDATE SET last_seq = last_seq + 1 RETURNING last_seq',
    );
    // После удаления сети `network_seq` снят каскадом, а FK не даст вставить
    // новую строку — seq терминального события берём из event_log (ошибка abcd3f0b).
    this.stNextNetworkSeqAfterDelete = db.prepare(
      'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM event_log WHERE network_id = ?',
    );
    this.stInsertEvent = db.prepare(
      'INSERT INTO event_log (network_id, seq, ts, type, data) VALUES (?, ?, ?, ?, ?)',
    );
    this.stReadEventsAfter = db.prepare(
      'SELECT seq, ts, type, data FROM event_log WHERE network_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
    );
    this.stMinEventSeq = db.prepare('SELECT MIN(seq) AS s FROM event_log WHERE network_id = ?');
    this.stMaxEventSeq = db.prepare('SELECT MAX(seq) AS s FROM event_log WHERE network_id = ?');
    this.stPruneEvents = db.prepare(
      `DELETE FROM event_log
       WHERE network_id = ? AND ts < ?
         AND seq NOT IN (SELECT seq FROM event_log WHERE network_id = ? ORDER BY seq DESC LIMIT ?)`,
    );
    this.stListEventLogNetworks = db.prepare('SELECT DISTINCT network_id FROM event_log');
    // Task 940a499d (entity b05c48df): aggregate tool-call telemetry. The
    // conflict target is the NULL-safe expression index
    // `idx_mcp_tool_call_metrics_key` — a plain UNIQUE treats NULL network_id
    // as distinct, so the fold-through-IFNULL index is what makes the upsert
    // fire for network-less calls (`etn.networks.list` & co) too.
    this.stInsertToolCallMetric = db.prepare(
      `INSERT INTO mcp_tool_call_metrics
         (tool_name, network_id, api_key_id, calls_count, errors_count, first_call_at, last_call_at)
       VALUES (?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT (tool_name, IFNULL(network_id, ''), api_key_id) DO UPDATE SET
         calls_count  = calls_count + 1,
         errors_count = errors_count + excluded.errors_count,
         last_call_at = excluded.last_call_at`,
    );
    this.stListApiKeyIdsByUser = db.prepare('SELECT id FROM api_keys WHERE user_id = ?');
    this.stListMemberNetworkIds = db.prepare(
      'SELECT network_id FROM network_members WHERE user_id = ?',
    );
    // Задание обновления сервера (таблица `update_jobs`, задача 0a27a63b):
    // терминальные этапы сущности 1f39811c — `done` и `failed`; всё остальное
    // считается активным (в т.ч. неизвестное значение — его завершит
    // восстановление после старта: `done` по достигнутой версии либо `failed`).
    // Одновременно активным может быть не более одного задания; это держит
    // синхронная пара «проверка + вставка» в update/apply.ts.
    this.stInsertUpdateJob = db.prepare(
      `INSERT INTO update_jobs
         (id, target_version, stage, started_at, updated_at, finished_at, error, backup_path)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    );
    this.stGetUpdateJob = db.prepare('SELECT * FROM update_jobs WHERE id = ? LIMIT 1');
    this.stLatestUpdateJob = db.prepare(
      'SELECT * FROM update_jobs ORDER BY started_at DESC, rowid DESC LIMIT 1',
    );
    this.stActiveUpdateJob = db.prepare(
      `SELECT * FROM update_jobs
        WHERE stage <> 'done' AND stage <> 'failed'
        ORDER BY started_at DESC, rowid DESC LIMIT 1`,
    );
    this.stListActiveUpdateJobs = db.prepare(
      `SELECT * FROM update_jobs
        WHERE stage <> 'done' AND stage <> 'failed'
        ORDER BY started_at ASC, rowid ASC`,
    );
    this.stUpdateUpdateJob = db.prepare(
      `UPDATE update_jobs
          SET stage = ?, updated_at = ?, finished_at = ?, error = ?,
              reason = ?, failed_stage = ?, exit_code = ?, log_path = ?,
              backup_path = ?
        WHERE id = ?`,
    );
    // Action tokens of the attachment file exchange (migration 020, task
    // 0ba37e4d). The consumption UPDATE is the atomicity point: the guard
    // conditions live in the WHERE clause, so two parallel requests with one
    // use left cannot both succeed.
    this.stInsertAttachmentToken = db.prepare(
      `INSERT INTO attachment_action_tokens
         (id, token_hash, action, network_id, user_id, key_id, layer_id,
          attachment_id, owner_type, owner_id, created_at, expires_at,
          expires_at_ms, max_uses, uses_left)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stFindAttachmentTokenByHash = db.prepare(
      'SELECT * FROM attachment_action_tokens WHERE token_hash = ? LIMIT 1',
    );
    this.stConsumeAttachmentToken = db.prepare(
      `UPDATE attachment_action_tokens
          SET uses_left = uses_left - 1
        WHERE id = ? AND uses_left > 0 AND expires_at_ms > ?`,
    );
    this.stCountActiveAttachmentTokens = db.prepare(
      `SELECT COUNT(*) AS c FROM attachment_action_tokens
        WHERE key_id = ? AND uses_left > 0 AND expires_at_ms > ?`,
    );
    this.stPurgeAttachmentTokens = db.prepare(
      'DELETE FROM attachment_action_tokens WHERE expires_at_ms <= ?',
    );
  }

  /** TTL window for cached idempotent responses, in milliseconds. */
  private static readonly TTL_MS = IDEMPOTENCY_TTL_MINUTES * 60_000;

  /**
   * Open (or create) `_system.db` under `dataDir`, enable WAL and foreign keys,
   * apply pending migrations, and return a ready {@link SystemDb}.
   *
   * @param dataDir - absolute ETN data directory.
   * @param log - optional logger for migration progress.
   */
  static open(dataDir: string, log?: Logger): SystemDb {
    mkdirSync(dataDir, { recursive: true });
    // Static import is safe: the native binding is only touched on
    // `new Database(...)`, so importing the module does not fail on hosts where
    // the addon is not built (typecheck still works via @types/better-sqlite3).
    const db = new DatabaseConstructor(systemDbPath(dataDir));
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    // Предел «высокой воды» WAL (задача 28c2a2f2): авто-чекпойнт не усекает
    // журнал, поэтому после всплеска записи `-wal` иначе остаётся многомегабайтным
    // до фонового TRUNCATE (или до остановки сервера). Обоснование значения —
    // `WAL_JOURNAL_SIZE_LIMIT_BYTES` в `db/wal-checkpoint.ts`.
    db.pragma(`journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES}`);
    runMigrations(db, systemMigrationsDir(), log);
    return new SystemDb(db);
  }

  /**
   * Read-only probe of the first administrator (`etn init --check`, task
   * 686c5d76). The criterion is {@link hasFirstUser}, not the presence of
   * `_system.db`: a database left over from an interrupted attempt reports
   * `not-initialized` and must be initialised again.
   *
   * Never creates the data directory, the database file or migrations: the
   * connection is opened with `readonly: true` and only `sqlite_master` /
   * `users` are read. Схему текущей версии проверка НЕ требует: база
   * предыдущей версии (например 0.15.0 без таблицы `update_jobs`) обязана
   * читаться, иначе установщик получает exit 2 вместо контрактного 0/1.
   * Поэтому запрос — минимальный (`COUNT_FIRST_USER_SQL`), а не
   * `new SystemDb(db)` с подготовкой statements всех таблиц (блокер приёмки
   * 0a27a63b).
   *
   * @param dataDir - absolute ETN data directory.
   */
  static checkFirstUser(dataDir: string): FirstUserCheck {
    const dbPath = systemDbPath(dataDir);
    if (!existsSync(dbPath)) return { state: 'not-initialized', reason: 'no-db' };
    let db: Database.Database | null = null;
    try {
      db = new DatabaseConstructor(dbPath, { readonly: true, fileMustExist: true });
      // База от прерванной попытки: файл создан, миграции не применились.
      const usersTable = db
        .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get() as { c: number };
      if (usersTable.c === 0) return { state: 'not-initialized', reason: 'no-users-table' };
      // Тот же критерий, что у hasFirstUser(), но без конструктора: он
      // готовит statements для таблиц, которых в базе прошлой версии ещё нет.
      const firstUser = db.prepare(COUNT_FIRST_USER_SQL).get() as { c: number };
      return firstUser.c > 0
        ? { state: 'initialized' }
        : { state: 'not-initialized', reason: 'no-first-user' };
    } catch (err) {
      return { state: 'unreadable', error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (db !== null) db.close();
    }
  }

  /** Insert a user and return the domain object. */
  createUser(params: CreateUserParams): User {
    const now = new Date().toISOString();
    const isAdmin = params.isAdmin === true ? 1 : 0;
    const isFirstUser = params.isFirstUser === true ? 1 : 0;
    this.stInsertUser.run(
      params.id,
      params.username,
      params.displayName,
      isAdmin,
      isFirstUser,
      now,
      now,
    );
    return {
      id: params.id,
      username: params.username,
      display_name: params.displayName,
      is_admin: params.isAdmin === true,
      is_first_user: params.isFirstUser === true,
      disabled: false,
      created_at: now,
      updated_at: now,
    };
  }

  /** Look up a user by id, or `null` if absent. */
  getUserById(id: string): User | null {
    const row = this.stGetUserById.get(id) as UserRow | undefined;
    return row ? rowToUser(row) : null;
  }

  /** Look up a user by username (case-sensitive), or `null` if absent. */
  getUserByUsername(username: string): User | null {
    const row = this.stGetUserByUsername.get(username) as UserRow | undefined;
    return row ? rowToUser(row) : null;
  }

  /** Insert an API-key row and return the domain object (without the secret). */
  createApiKey(params: CreateApiKeyParams): ApiKey {
    const now = new Date().toISOString();
    const readOnly = params.readOnly === true ? 1 : 0;
    const maxWritesPerMinute = params.maxWritesPerMinute ?? null;
    this.stInsertApiKey.run(
      params.id,
      params.userId,
      params.label,
      params.keyHash,
      params.keyPrefix,
      readOnly,
      maxWritesPerMinute,
      now,
    );
    return {
      id: params.id,
      user_id: params.userId,
      label: params.label,
      prefix: params.keyPrefix,
      read_only: params.readOnly === true,
      max_writes_per_minute: maxWritesPerMinute,
      disabled: false,
      created_at: now,
      last_used_at: null,
    };
  }

  /**
   * Find a non-disabled key by its SHA-256 hash together with its (non-disabled)
   * owner. Returns `null` when the hash is unknown, the key is disabled, or the
   * owning user is disabled — all three must forbid authentication
   * (docs/06-auth.md §3).
   */
  findApiKeyByHash(keyHash: string): ApiKeyWithUser | null {
    const row = this.stFindKeyByHash.get(keyHash) as ApiKeyRow | undefined;
    if (!row || row.disabled === 1) {
      return null;
    }
    const user = this.getUserById(row.user_id);
    if (!user || user.disabled) {
      return null;
    }
    return { apiKey: rowToApiKey(row), user };
  }

  /** Best-effort update of `last_used_at` for a key (docs/06-auth.md §3.5). */
  touchApiKeyUsed(keyId: string): void {
    this.stTouchKeyUsed.run(new Date().toISOString(), keyId);
  }

  /** Append an audit-log row. `details` is JSON-stringified. */
  insertAuditLog(params: InsertAuditLogParams): void {
    const detailsJson = params.details === undefined ? null : JSON.stringify(params.details);
    this.stInsertAudit.run(
      new Date().toISOString(),
      params.actorUserId ?? null,
      params.networkId ?? null,
      params.category,
      params.action,
      params.targetType ?? null,
      params.targetId ?? null,
      detailsJson,
    );
  }

  /** True when a root admin (`is_first_user = 1`) already exists. */
  hasFirstUser(): boolean {
    const row = this.stCountFirstUser.get() as { c: number };
    return row.c > 0;
  }

  /**
   * Look up a user's role within a network, or `null` when they are not a
   * member (02-data-model.md §2.4). Used by the access-control layer (task B9).
   */
  getMemberRole(userId: string, networkId: string): NetworkRole | null {
    const row = this.stGetMemberRole.get(userId, networkId) as { role: NetworkRole } | undefined;
    return row?.role ?? null;
  }

  /**
   * Find a still-fresh cached response for `(requestId, userId)`
   * (02-data-model.md §2.7, 01-architecture.md §6). Returns `null` when no row
   * exists, the row belongs to a different user, or it has exceeded the
   * {@link IDEMPOTENCY_TTL_MINUTES} window.
   */
  findCachedResponse(requestId: string, userId: string): CachedResponse | null {
    const row = this.stFindCache.get(requestId, userId) as
      { status: number; body: string | null; ts: string } | undefined;
    if (row === undefined) {
      return null;
    }
    const ageMs = Date.now() - Date.parse(row.ts);
    if (Number.isNaN(ageMs) || ageMs > SystemDb.TTL_MS) {
      return null;
    }
    return { status: row.status, body: row.body };
  }

  /**
   * Persist a successful (2xx) response so a retried request with the same
   * `Client-Request-Id` replays it instead of re-executing the handler
   * (01-architecture.md §6).
   */
  saveCachedResponse(requestId: string, userId: string, status: number, body: string | null): void {
    this.stSaveCache.run(requestId, userId, new Date().toISOString(), status, body);
  }

  /**
   * Delete cache rows whose `ts` predates `olderThan` (ISO-8601). Returns the
   * number of removed rows. Driven by the periodic cleanup job in task B11.
   */
  purgeExpiredCache(olderThanIso: string): number {
    const info = this.stPurgeCache.run(olderThanIso);
    return info.changes;
  }

  /** List all users ordered by creation time (admin view, task B12). */
  listUsers(): User[] {
    const rows = this.stListUsers.all() as UserRow[];
    return rows.map(rowToUser);
  }

  /** List the API-keys owned by `userId` (display only — no secret, task B12). */
  listApiKeysByUser(userId: string): ApiKey[] {
    const rows = this.stListKeysByUser.all(userId) as ApiKeyRow[];
    return rows.map(rowToApiKey);
  }

  /** Fetch a single API-key by id, or `null` (for ownership checks on revoke). */
  getApiKeyById(keyId: string): ApiKey | null {
    const row = this.stGetKeyById.get(keyId) as ApiKeyRow | undefined;
    return row ? rowToApiKey(row) : null;
  }

  /** Disable (revoke) an API-key by id. Idempotent for already-disabled keys. */
  disableApiKey(keyId: string): void {
    this.stDisableKey.run(keyId);
  }

  /**
   * Set the per-key MCP write rate limit override (task O8, 05-mcp-server.md
   * §6.2). `null` clears the override, falling back to the server-wide default.
   */
  updateApiKeyMaxWrites(keyId: string, maxWritesPerMinute: number | null): void {
    this.stUpdateApiKeyMaxWrites.run(maxWritesPerMinute, keyId);
  }

  // -------------------------------------------------------------------------
  // Attachment action tokens (migration 020, task 0ba37e4d, entity fccf782d)
  // -------------------------------------------------------------------------

  /**
   * Insert one token row. The caller passes the SHA-256 hash — the token value
   * is never stored (requirement 0ed20f4e).
   */
  insertAttachmentActionToken(row: AttachmentActionTokenRow): void {
    this.stInsertAttachmentToken.run(
      row.id,
      row.token_hash,
      row.action,
      row.network_id,
      row.user_id,
      row.key_id,
      row.layer_id,
      row.attachment_id,
      row.owner_type,
      row.owner_id,
      row.created_at,
      row.expires_at,
      row.expires_at_ms,
      row.max_uses,
      row.uses_left,
    );
  }

  /** Look a token up by the SHA-256 hash of its value, or `null`. */
  findAttachmentActionTokenByHash(tokenHash: string): AttachmentActionTokenRow | null {
    const row = this.stFindAttachmentTokenByHash.get(tokenHash) as
      | AttachmentActionTokenRow
      | undefined;
    return row ?? null;
  }

  /**
   * Spend one use atomically. `false` means the guard conditions lost — the
   * token is exhausted (or expired) and the request must be rejected with
   * `token_exhausted`; two parallel requests can never overdraw `max_uses`.
   */
  consumeAttachmentActionToken(id: string, nowMs: number): boolean {
    const info = this.stConsumeAttachmentToken.run(id, nowMs);
    return info.changes === 1;
  }

  /**
   * Active tokens of a key: not expired and with uses left. The limit of 50 is
   * counted here rather than by a pre-issue cleanup (revision 2026-12-15).
   */
  countActiveAttachmentActionTokens(keyId: string, nowMs: number): number {
    const row = this.stCountActiveAttachmentTokens.get(keyId, nowMs) as { c: number };
    return row.c;
  }

  /**
   * Delete rows past the retention cutoff (24 h after `expires_at_ms`). Driven
   * by the background sweep modelled on `event-log-cleanup`; returns the
   * number of removed rows.
   */
  purgeAttachmentActionTokens(cutoffMs: number): number {
    const info = this.stPurgeAttachmentTokens.run(cutoffMs);
    return info.changes;
  }

  /** Count networks currently owned by `userId` (DELETE-user guard, 06-auth.md §4.3). */
  countOwnedNetworks(userId: string): number {
    const row = this.stCountOwnedNetworks.get(userId) as { c: number };
    return row.c;
  }

  /**
   * Find the first network + table where `userId` is the author or last
   * editor of any row, or `null` when no such row exists in any network
   * (task d37b4f43 «Запрет удаления пользователя-автора»; требование
   * 4c67149e). Blocks physical deletion of a user when authorship is found;
   * soft-disabling (PATCH `disabled: true`) is NOT covered by this check.
   *
   * Checks every network on the server (user can author in network A while
   * being deleted from admin context). For each network, runs a single
   * `UNION ALL` query across all nine authorship-bearing tables — thoughts,
   * links, thought_types, link_types, properties, comments, attachments,
   * layers, property_values (per migration 033). Each branch is wrapped in a
   * parenthesised subquery with `LIMIT 1` so SQLite short-circuits at the
   * first matching row (SQLite forbids `LIMIT` between `UNION ALL` operators
   * without the parens — bare `SELECT ... LIMIT 1 UNION ALL ...` is a
   * syntax error).
   *
   * @param userId - id of the user being audited.
   * @param dataDir - absolute ETN data directory used to open per-network DBs.
   * @param log - optional logger for migration/IO messages.
   */
  findUserAuthorship(
    userId: string,
    dataDir: string,
    log?: Logger,
  ): AuthorshipHit | null {
    const sql = `
      SELECT source FROM (
        SELECT 'thoughts' AS source FROM (SELECT 1 FROM thoughts
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'links' FROM (SELECT 1 FROM links
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'thought_types' FROM (SELECT 1 FROM thought_types
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'link_types' FROM (SELECT 1 FROM link_types
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'properties' FROM (SELECT 1 FROM properties
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'comments' FROM (SELECT 1 FROM comments
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'attachments' FROM (SELECT 1 FROM attachments
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'layers' FROM (SELECT 1 FROM layers
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
        UNION ALL
        SELECT 'property_values' FROM (SELECT 1 FROM property_values
          WHERE created_by = ? OR updated_by = ? LIMIT 1)
      ) LIMIT 1
    `;
    const stmtParams = [
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
      userId, userId,
    ];
    for (const networkId of this.listAllNetworkIds()) {
      const ndb = openNetworkDb(dataDir, networkId, log);
      const row = ndb.prepare(sql).get(...stmtParams) as
        | { source: AuthorshipHit['table'] }
        | undefined;
      if (row !== undefined) {
        return { network_id: networkId, table: row.source };
      }
    }
    return null;
  }

  /**
   * Patch a user's mutable fields. Callers enforce the invariants
   * (first-user demotion, etc.) before calling — this method only persists.
   */
  updateUser(
    id: string,
    params: { displayName: string | null; isAdmin: boolean; disabled: boolean },
  ): void {
    this.stUpdateUser.run(
      params.displayName,
      params.isAdmin ? 1 : 0,
      params.disabled ? 1 : 0,
      new Date().toISOString(),
      id,
    );
  }

  /**
   * Delete a user. Cascades to `api_keys` and `network_members` (FK ON DELETE
   * CASCADE); callers must first transfer ownership of any owned networks
   * (`networks.owner_id` is `ON DELETE RESTRICT`).
   */
  deleteUser(id: string): void {
    this.stDeleteUser.run(id);
  }

  // -------------------------------------------------------------------------
  // Networks & membership (registry rows in `_system.db`; task B13)
  // -------------------------------------------------------------------------

  /** Insert a network registry row. Per-DB setup is done by NetworkService (C10). */
  createNetworkRow(
    id: string,
    ownerId: string,
    displayName: string,
    description: string | null,
    typeRoles: TypeRoles = {},
    firstDayOfWeek: number = defaultFirstDayOfWeek(),
  ): Network {
    const now = new Date().toISOString();
    const firstDay =
      firstDayOfWeek >= 1 && firstDayOfWeek <= 7 ? firstDayOfWeek : defaultFirstDayOfWeek();
    this.stInsertNetwork.run(
      id,
      displayName,
      ownerId,
      description,
      null,
      null,
      null,
      encodeTypeRolesColumn(typeRoles),
      firstDay,
      now,
      now,
    );
    return {
      id,
      display_name: displayName,
      owner_id: ownerId,
      description,
      when_to_use: null,
      conventions: null,
      examples: null,
      type_roles: typeRoles,
      first_day_of_week: firstDay,
      language: null,
      created_at: now,
      updated_at: now,
    };
  }

  /** Fetch a network registry row by id, or `null`. */
  getNetworkById(id: string): Network | null {
    const row = this.stGetNetworkById.get(id) as NetworkRow | undefined;
    if (row === undefined) {
      return null;
    }
    return rowToNetwork(row);
  }

  /**
   * Patch a network's editable fields (task O5). All fields are required by the
   * underlying UPDATE statement, so callers must read-modify-write the full
   * record via {@link getNetworkById}. `type_roles` (task ba024a45 / 0.7.2)
   * replaces the legacy `node_section_type_id` and is encoded as JSON.
   * `first_day_of_week` (0.13.1) is optional: когда не задан, значение столбца
   * сохраняется (`COALESCE`) — так частичный вызов не сбрасывает настройку.
   *
   * `language` (ADR daab6ac4, задача f99f0542) — настройка сети: `undefined`
   * сохраняет текущее значение, `null` означает «использовать язык сервера»,
   * строка — конкретный тег. `null` осмысленен, поэтому `COALESCE` не годится:
   * наличие/отсутствие поля различает отдельный флаг `setLanguage`.
   */
  updateNetwork(
    id: string,
    fields: {
      displayName: string;
      description: string | null;
      when_to_use: string | null;
      conventions: string | null;
      examples: string | null;
      type_roles: TypeRoles;
      first_day_of_week?: number;
      language?: string | null;
    },
  ): void {
    this.stUpdateNetwork.run(
      fields.displayName,
      fields.description,
      fields.when_to_use,
      fields.conventions,
      fields.examples,
      encodeTypeRolesColumn(fields.type_roles),
      fields.first_day_of_week ?? null,
      fields.language === undefined ? 0 : 1,
      fields.language ?? null,
      new Date().toISOString(),
      id,
    );
  }

  /**
   * Delete a network registry row (task C10, docs/02-data-model.md §6). Cascades
   * to `network_members` and server-side `user_preferences` via FK ON DELETE
   * CASCADE. Callers (NetworkService) must already have WAL-checkpointed and
   * removed the per-network directory.
   */
  deleteNetworkRow(id: string): void {
    this.db.prepare('DELETE FROM networks WHERE id = ?').run(id);
  }

  /**
   * List the networks a user belongs to, with their role and owner reference
   * (03-server-api.md §5.1, task O5). `my_focus_thought_id` is L4 client state
   * and is always `null` from the server. `description` and `when_to_use` are
   * the two short fields an agent reads when picking which network to use;
   * `conventions` / `examples` are intentionally omitted to keep the list
   * compact and must be fetched per-network on demand.
   */
  listNetworksForUser(userId: string): NetworkListItem[] {
    const rows = this.stListNetworksForUser.all(userId) as Array<{
      id: string;
      display_name: string;
      owner_id: string;
      description: string | null;
      when_to_use: string | null;
      type_roles: string;
      first_day_of_week: number;
      language: string | null;
      created_at: string;
      updated_at: string;
      role: NetworkRole;
      owner_display_name: string | null;
      members_count: number;
    }>;
    return rows.map((r) => {
      const typeRoles = parseTypeRolesColumn(r.type_roles);
      return {
        id: r.id,
        display_name: r.display_name,
        owner: { id: r.owner_id, display_name: r.owner_display_name },
        role: r.role,
        members_count: r.members_count,
        my_focus_thought_id: null,
        description: r.description,
        when_to_use: r.when_to_use,
        has_structure: typeof typeRoles.table_of_contents === 'string',
        // Настройка сети (задача 8eaeba9a): то же значение, что у
        // `GET /networks/:id` (`networkDto`) — REST и MCP читают из одного SQL.
        first_day_of_week: r.first_day_of_week,
        language: r.language ?? null,
      };
    });
  }

  /** List every network on the server (admin view, 03-server-api.md §4.2). */
  listAllNetworks(): Network[] {
    const rows = this.db
      .prepare('SELECT * FROM networks ORDER BY created_at ASC')
      .all() as NetworkRow[];
    return rows.map(rowToNetwork);
  }

  /** Add a member row. Caller validates role/owner invariants. */
  addNetworkMember(networkId: string, userId: string, role: NetworkRole, addedBy: string): void {
    this.stInsertMember.run(networkId, userId, role, new Date().toISOString(), addedBy);
  }

  /** Remove a member row. Returns the number of rows deleted (0 if absent). */
  removeNetworkMember(networkId: string, userId: string): number {
    const info = this.stDeleteMember.run(networkId, userId);
    return info.changes;
  }

  /**
   * A membership row augmented with the user's display name + username, for the
   * members-list endpoint (03-server-api.md §5.3).
   */
  listNetworkMembers(
    networkId: string,
  ): Array<NetworkMember & { username: string; display_name: string | null }> {
    const rows = this.stListMembers.all(networkId) as Array<{
      network_id: string;
      user_id: string;
      role: NetworkRole;
      added_at: string;
      added_by: string;
      username: string;
      display_name: string | null;
    }>;
    return rows.map((r) => ({
      network_id: r.network_id,
      user_id: r.user_id,
      role: r.role,
      added_at: r.added_at,
      added_by: r.added_by,
      username: r.username,
      display_name: r.display_name,
    }));
  }

  /**
   * Transfer ownership of a network atomically: demote the current owner to
   * `member`, promote `newOwnerId` to `owner`, and update `networks.owner_id`.
   * Both membership rows must already exist. Runs in a single transaction.
   */
  transferNetworkOwnership(networkId: string, oldOwnerId: string, newOwnerId: string): void {
    this.transaction(() => {
      const now = new Date().toISOString();
      // Promote the new owner and demote the previous one in one transaction.
      this.stSetMemberRole.run('owner', networkId, newOwnerId);
      this.stSetMemberRole.run('member', networkId, oldOwnerId);
      this.stSetNetworkOwner.run(newOwnerId, now, networkId);
    });
  }

  /** Read one user preference for a network, or `null` when unset. */
  getNetworkPreference(
    userId: string,
    networkId: string,
    key: string,
  ): { value: unknown; updated_at: string } | null {
    const row = this.stGetPreference.get(userId, networkId, key) as
      { value: string; updated_at: string } | undefined;
    if (row === undefined) {
      return null;
    }
    return { value: JSON.parse(row.value), updated_at: row.updated_at };
  }

  /** Upsert a user preference (value JSON-encoded). */
  setNetworkPreference(userId: string, networkId: string, key: string, value: unknown): void {
    this.stUpsertPreference.run(
      userId,
      networkId,
      key,
      JSON.stringify(value),
      new Date().toISOString(),
    );
  }

  /** Delete a user preference; returns whether a row was removed (idempotent). */
  deleteNetworkPreference(userId: string, networkId: string, key: string): boolean {
    return this.stDeletePreference.run(userId, networkId, key).changes > 0;
  }

  /** List all preferences of a user in a network. */
  listNetworkPreferences(
    userId: string,
    networkId: string,
  ): Array<{ key: string; value: unknown; updated_at: string }> {
    const rows = this.stListPreferences.all(userId, networkId) as Array<{
      key: string;
      value: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), updated_at: r.updated_at }));
  }

  // -------------------------------------------------------------------------
  // L3s server-level user settings outside any network (docs/11-settings-and-state.md
  // §2.1 L3s, table `user_settings`; ADR 3a829d25)
  // -------------------------------------------------------------------------

  /** Read one server-level user setting, or `null` when unset. */
  getUserSetting(userId: string, key: string): { value: unknown; updated_at: string } | null {
    const row = this.stGetUserSetting.get(userId, key) as
      { value: string; updated_at: string } | undefined;
    if (row === undefined) {
      return null;
    }
    return { value: JSON.parse(row.value), updated_at: row.updated_at };
  }

  /** Upsert a server-level user setting (value JSON-encoded). */
  setUserSetting(userId: string, key: string, value: unknown): void {
    this.stUpsertUserSetting.run(
      userId,
      key,
      JSON.stringify(value),
      new Date().toISOString(),
    );
  }

  /** List all server-level settings of a user (outside any network). */
  listUserSettings(
    userId: string,
  ): Array<{ key: string; value: unknown; updated_at: string }> {
    const rows = this.stListUserSettings.all(userId) as Array<{
      key: string;
      value: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), updated_at: r.updated_at }));
  }

  // -------------------------------------------------------------------------
  // user_files — a user's file in a network: the key is (user, network, kind)
  // (entity 62fd29b5, ADR a5888535; API operation 31ef478a, revision 2026-11-13)
  // -------------------------------------------------------------------------

  /** The single file row of a (user, network, kind) triple, or `null`. */
  getUserFile(userId: string, networkId: string, kind: string): UserFileRow | null {
    const row = this.stGetUserFile.get(userId, networkId, kind) as UserFileRow | undefined;
    return row ?? null;
  }

  /**
   * Insert or overwrite the single row of a (user, network, kind) triple. The
   * primary key is the UNIQUE invariant: a re-upload keeps one row per kind
   * inside one network.
   */
  upsertUserFile(row: UserFileRow): void {
    this.stUpsertUserFile.run(
      row.user_id,
      row.network_id,
      row.kind,
      row.file_path,
      row.content_hash,
      row.file_size,
      row.mime_type,
      row.meta,
      row.updated_at,
    );
  }

  /** Delete the row of a (user, network, kind) triple; `true` when it existed. */
  deleteUserFile(userId: string, networkId: string, kind: string): boolean {
    return this.stDeleteUserFile.run(userId, networkId, kind).changes > 0;
  }

  /**
   * Remove every `user_files` row of a network and RETURN the removed rows:
   * the caller deletes the bytes on disk (networks live in separate databases,
   * so there is no FK cascade — entity 62fd29b5, task 5db41abf).
   */
  takeUserFilesByNetwork(networkId: string): UserFileRow[] {
    return this.transaction(() => {
      const rows = this.stListUserFilesByNetwork.all(networkId) as UserFileRow[];
      this.stDeleteUserFilesByNetwork.run(networkId);
      return rows;
    });
  }

  // -------------------------------------------------------------------------
  // L1 server-wide settings (docs/11-settings-and-state.md §2.1, task F6)
  // -------------------------------------------------------------------------

  /**
   * Read the raw stored value of an L1 setting, or `null` when unset. Values
   * are JSON-encoded per migration `008_settings.sql`; numeric settings are
   * stored without quotes, so callers that need a number should try
   * `JSON.parse` first and fall back to the raw string (see the MCP limits
   * resolver in `mcp/limits.ts`).
   */
  getSetting(key: string): string | null {
    const row = this.stGetSetting.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  /**
   * Write (upsert) an L1 server-wide setting. Values are JSON-encoded per
   * migration `008_settings.sql`; plain strings are acceptable too
   * (`getSetting` returns them verbatim).
   */
  setSetting(key: string, value: string): void {
    this.stSetSetting.run(key, value, new Date().toISOString());
  }

  /** Ids of all networks known to the system DB (any owner). */
  listAllNetworkIds(): string[] {
    const rows = this.stListNetworkIds.all() as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  // -------------------------------------------------------------------------
  // Real-time event log & per-network sequence (task E2, 04-realtime.md §3, §5–6)
  // -------------------------------------------------------------------------

  /**
   * Atomically increment (or seed) the per-network real-time sequence counter
   * and return the newly assigned `seq` (04-realtime.md §3, §5). The first
   * event of a network gets `seq` 1. Callers (the domain emit helper) run this
   * and {@link appendEvent} inside one transaction so `(commit, seq)` stay
   * consistent.
   */
  nextNetworkSeq(networkId: string): number {
    const row = this.stNextNetworkSeq.get(networkId) as { last_seq: number };
    return row.last_seq;
  }

  /**
   * Следующий `seq` события сети, чья запись реестра УЖЕ удалена (ошибка
   * abcd3f0b): `network_seq` снят каскадом с `networks`, поэтому счётчик
   * восстанавливается из самого `event_log` (у него FK нет). Нужен
   * терминальному `network.deleted`, которое эмитится после успешного удаления.
   */
  nextNetworkSeqAfterDelete(networkId: string): number {
    const row = this.stNextNetworkSeqAfterDelete.get(networkId) as { next: number };
    return row.next;
  }

  /**
   * Append a serialised event to `event_log`. `dataJson` holds the full event
   * document (actor, audience, meta, payload — see migration 009_event_log.sql),
   * `type`/`seq`/`ts` are stored in dedicated columns for indexed replay.
   *
   * @param ts - optional ISO-8601 timestamp; defaults to "now" so callers that
   *   built the live event envelope first can keep the stored `ts` identical.
   */
  appendEvent(networkId: string, seq: number, type: string, dataJson: string, ts?: string): void {
    this.stInsertEvent.run(networkId, seq, ts ?? new Date().toISOString(), type, dataJson);
  }

  /**
   * Replay events with `seq > afterSeq` in ascending order, capped at `limit`
   * (04-realtime.md §6). The returned envelopes are reconstructed from the
   * stored columns + `data` JSON; the caller is responsible for re-applying
   * audience filtering (11-settings-and-state.md §4.3).
   */
  readEventsAfter(networkId: string, afterSeq: number, limit: number): AnyRealtimeEvent[] {
    const rows = this.stReadEventsAfter.all(networkId, afterSeq, limit) as Array<{
      seq: number;
      ts: string;
      type: string;
      data: string;
    }>;
    return rows.map((r) => SystemDb.rowToEvent(networkId, r));
  }

  /**
   * Smallest retained `seq` for a network, or `null` when the log is empty.
   * Used by the gateway to detect `resume.stale` (a gap between the client's
   * `last_seq` and the retained window).
   */
  getMinEventSeq(networkId: string): number | null {
    const row = this.stMinEventSeq.get(networkId) as { s: number | null };
    return row.s;
  }

  /**
   * Largest `seq` recorded for a network, or `null` when the log is empty.
   * Used by the event-log relay to seed its scan position so pre-start history
   * is never broadcast live (clients replay it via `resume` instead).
   */
  getMaxEventSeq(networkId: string): number | null {
    const row = this.stMaxEventSeq.get(networkId) as { s: number | null };
    return row.s;
  }

  /**
   * Drop events outside the retention window (04-realtime.md §6): rows older
   * than `ttlHours`, while always keeping the `keepRows` most recent per
   * network. Returns the number of removed rows. Driven by the periodic
   * cleanup job (see `server/src/realtime/event-log-cleanup.ts`).
   */
  pruneOldEvents(networkId: string, keepRows: number, ttlHours: number): number {
    const cutoff = new Date(Date.now() - ttlHours * 3_600_000).toISOString();
    const info = this.stPruneEvents.run(networkId, cutoff, networkId, keepRows);
    return info.changes;
  }

  /** Ids of every network that currently has retained events (cleanup job). */
  listEventLogNetworkIds(): string[] {
    const rows = this.stListEventLogNetworks.all() as Array<{ network_id: string }>;
    return rows.map((r) => r.network_id);
  }

  /**
   * Increment the aggregate tool-call counter (task 940a499d, entity b05c48df).
   * `networkId` is `null` for calls outside any network; `isError` bumps the
   * error share of the same row. Call arguments are never stored.
   */
  recordToolCallMetric(params: {
    toolName: string;
    networkId: string | null;
    apiKeyId: string;
    isError: boolean;
    now: string;
  }): void {
    this.stInsertToolCallMetric.run(
      params.toolName,
      params.networkId,
      params.apiKeyId,
      params.isError ? 1 : 0,
      params.now,
      params.now,
    );
  }

  /**
   * Aggregate read over `mcp_tool_call_metrics` for `etn.metrics.tools`
   * (task 940a499d, операция 254ba4db). `groupBy` picks the grouping grain
   * (`tool` / `tool+network` / `tool+key`); `networkId`, `fromMs`/`toMs`
   * (bounds on `last_call_at`, ms epoch) and `limit` narrow the result.
   * `visibleNetworks`/`visibleKeyIds` encode the permission cut: when
   * `visibleNetworks` is `null` no network restriction applies (global admin);
   * otherwise rows are limited to the member networks, plus network-less rows
   * of the caller's own keys. Ordered by `calls_count DESC, last_call_at DESC`.
   */
  aggregateToolCallMetrics(filter: {
    groupBy: 'tool' | 'tool+network' | 'tool+key';
    networkId?: string;
    fromMs?: number;
    toMs?: number;
    limit: number;
    visibleNetworks: string[] | null;
    visibleKeyIds: string[];
  }): Array<{
    tool_name: string;
    network_id: string | null;
    api_key_id?: string;
    calls_count: number;
    errors_count: number;
    first_call_at: string | null;
    last_call_at: string | null;
  }> {
    const dims =
      filter.groupBy === 'tool'
        ? 'tool_name'
        : filter.groupBy === 'tool+network'
          ? 'tool_name, network_id'
          : 'tool_name, network_id, api_key_id';
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.networkId !== undefined) {
      where.push('network_id = ?');
      params.push(filter.networkId);
    }
    if (filter.fromMs !== undefined) {
      where.push('last_call_at >= ?');
      params.push(new Date(filter.fromMs).toISOString());
    }
    if (filter.toMs !== undefined) {
      where.push('last_call_at <= ?');
      params.push(new Date(filter.toMs).toISOString());
    }
    if (filter.visibleNetworks !== null) {
      const networkPlaceholders = filter.visibleNetworks.map(() => '?').join(', ');
      const keyPlaceholders = filter.visibleKeyIds.map(() => '?').join(', ');
      where.push(
        keyPlaceholders === ''
          ? `network_id IN (${networkPlaceholders})`
          : `(network_id IN (${networkPlaceholders}) OR (network_id IS NULL AND api_key_id IN (${keyPlaceholders})))`,
      );
      params.push(...filter.visibleNetworks, ...filter.visibleKeyIds);
    }
    const whereSql = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`;
    const rows = this.db
      .prepare(
        `SELECT tool_name AS dim_tool_name,
                ${filter.groupBy === 'tool' ? 'NULL' : 'network_id'} AS dim_network_id,
                ${filter.groupBy === 'tool+key' ? 'api_key_id' : 'NULL'} AS dim_api_key_id,
                SUM(calls_count) AS calls_count,
                SUM(errors_count) AS errors_count,
                MIN(first_call_at) AS first_call_at,
                MAX(last_call_at) AS last_call_at
           FROM mcp_tool_call_metrics
           ${whereSql}
          GROUP BY ${dims}
          ORDER BY calls_count DESC, last_call_at DESC
          LIMIT ?`,
      )
      .all(...params, filter.limit) as Array<{
      dim_tool_name: string;
      dim_network_id: string | null;
      dim_api_key_id: string | null;
      calls_count: number;
      errors_count: number;
      first_call_at: string | null;
      last_call_at: string | null;
    }>;
    return rows.map((r) => ({
      tool_name: r.dim_tool_name,
      network_id: r.dim_network_id,
      ...(filter.groupBy === 'tool+key' ? { api_key_id: r.dim_api_key_id ?? '' } : {}),
      calls_count: r.calls_count,
      errors_count: r.errors_count,
      first_call_at: r.first_call_at,
      last_call_at: r.last_call_at,
    }));
  }

  /** Ids of the API keys owned by `userId` (telemetry permission cut). */
  listApiKeyIdsByUser(userId: string): string[] {
    const rows = this.stListApiKeyIdsByUser.all(userId) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /** Ids of the networks `userId` is a member of (telemetry permission cut). */
  listMemberNetworkIds(userId: string): string[] {
    const rows = this.stListMemberNetworkIds.all(userId) as Array<{ network_id: string }>;
    return rows.map((r) => r.network_id);
  }

  // -------------------------------------------------------------------------
  // Задание обновления сервера (таблица `update_jobs`, задача 0a27a63b)
  // -------------------------------------------------------------------------

  /**
   * Создать задание обновления в этапе `preparing`. Вызывающий уже проверил,
   * что активного задания нет, — отдельного UNIQUE-ограничения в схеме нет
   * (см. комментарий миграции `016_update_jobs.sql`).
   */
  createUpdateJob(params: {
    id: string;
    targetVersion: string;
    stage: string;
    startedAt: string;
  }): void {
    this.stInsertUpdateJob.run(
      params.id,
      params.targetVersion,
      params.stage,
      params.startedAt,
      params.startedAt,
    );
  }

  /** Задание обновления по id или `null`. */
  getUpdateJob(id: string): UpdateJobRow | null {
    const row = this.stGetUpdateJob.get(id) as UpdateJobRow | undefined;
    return row ?? null;
  }

  /**
   * Последнее задание обновления по времени старта — то, что показывает
   * `GET /api/v1/system/update/progress` (терминальное задание тоже: итог
   * последней попытки). `null` — заданий не было.
   */
  getLatestUpdateJob(): UpdateJobRow | null {
    const row = this.stLatestUpdateJob.get() as UpdateJobRow | undefined;
    return row ?? null;
  }

  /** Активное (не терминальное) задание обновления или `null`. */
  getActiveUpdateJob(): UpdateJobRow | null {
    const row = this.stActiveUpdateJob.get() as UpdateJobRow | undefined;
    return row ?? null;
  }

  /**
   * Завершить незавершённые задания обновления — по одному итогу на задание,
   * одной транзакцией (терминальные не трогаются). Итог решает домен
   * (`update/apply.ts`): хранилище не знает semver и версий, поэтому
   * `outcomeFor` получает строку целиком (включая `target_version`,
   * `stage`, `backup_path`) и возвращает терминальный этап, пояснение и
   * машиночитаемую причину. `nowIso` пишется и в `updated_at`, и в
   * `finished_at`: завершённое задание не может остаться с пустым временем
   * завершения. Возвращает число завершённых заданий.
   */
  recoverInterruptedUpdateJobs(
    nowIso: string,
    outcomeFor: (row: UpdateJobRow) => UpdateJobRecoveryOutcome,
  ): number {
    const rows = this.stListActiveUpdateJobs.all() as UpdateJobRow[];
    if (rows.length === 0) {
      return 0;
    }
    this.transaction(() => {
      for (const row of rows) {
        const outcome = outcomeFor(row);
        this.stUpdateUpdateJob.run(
          outcome.stage,
          nowIso,
          nowIso,
          outcome.error,
          outcome.reason,
          outcome.failedStage,
          null,
          null,
          row.backup_path,
          row.id,
        );
      }
    });
    return rows.length;
  }

  /** Записать новое состояние задания (полная замена изменяемых полей). */
  updateUpdateJob(id: string, patch: UpdateJobPatch): void {
    this.stUpdateUpdateJob.run(
      patch.stage,
      patch.updatedAt,
      patch.finishedAt,
      patch.error,
      patch.reason,
      patch.failedStage,
      patch.exitCode,
      patch.logPath,
      patch.backupPath,
      id,
    );
  }

  /** Rebuild a full event envelope from an `event_log` row. */
  private static rowToEvent(
    networkId: string,
    row: { seq: number; ts: string; type: string; data: string },
  ): AnyRealtimeEvent {
    const parsed: unknown = JSON.parse(row.data);
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error(`event_log: corrupt data for network ${networkId} seq ${row.seq}`);
    }
    const p = parsed as Record<string, unknown>;
    if (!SystemDb.isActor(p.actor)) {
      throw new Error(`event_log: missing actor for network ${networkId} seq ${row.seq}`);
    }
    if (p.audience !== 'network' && p.audience !== 'user') {
      throw new Error(`event_log: bad audience for network ${networkId} seq ${row.seq}`);
    }
    if (!('data' in p)) {
      throw new Error(`event_log: missing payload for network ${networkId} seq ${row.seq}`);
    }
    const meta = p.meta;
    // Rows written before task S9 carry no `layer_id` — they predate layers
    // entirely, so the base layer is the correct default (13-layers.md §12).
    const layerId = typeof p.layer_id === 'string' ? p.layer_id : BASE_LAYER_ID;
    // `AnyRealtimeEvent` is a discriminated union; assembling a `type` from a
    // runtime string cannot be proven by the compiler, so cast the rebuilt
    // envelope (shape-validated above) into the union type.
    return {
      type: row.type as AnyRealtimeEvent['type'],
      seq: row.seq,
      ts: row.ts,
      actor: p.actor,
      network_id: networkId,
      audience: p.audience,
      data: p.data as AnyRealtimeEvent['data'],
      layer_id: layerId,
      ...(typeof meta === 'object' && meta !== null ? { meta: meta as RealtimeMeta } : {}),
    } as unknown as AnyRealtimeEvent;
  }

  /** Structural check for a serialised {@link RealtimeActor}. */
  private static isActor(v: unknown): v is RealtimeActor {
    if (typeof v !== 'object' || v === null) {
      return false;
    }
    const a = v as Record<string, unknown>;
    return (
      typeof a.user_id === 'string' && (typeof a.client_id === 'string' || a.client_id === null)
    );
  }

  // -------------------------------------------------------------------------
  // Audit-log query (task B14, 03-server-api.md §15)
  // -------------------------------------------------------------------------

  /** Raw audit row shape. */
  private static readonly MAX_AUDIT_LIMIT = 500;

  /** Build the WHERE clause + bind params for an {@link AuditQuery}. */
  private static auditFilter(query: AuditQuery): { where: string; params: string[] } {
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.actor !== undefined) {
      clauses.push('actor_user_id = ?');
      params.push(query.actor);
    }
    if (query.network !== undefined) {
      clauses.push('network_id = ?');
      params.push(query.network);
    }
    if (query.category !== undefined) {
      clauses.push('category = ?');
      params.push(query.category);
    }
    if (query.from !== undefined) {
      clauses.push('ts >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      clauses.push('ts <= ?');
      params.push(query.to);
    }
    return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  /**
   * Query the audit log with optional filters, newest first. `limit` defaults
   * to 50 and is capped at 500; `offset` defaults to 0.
   */
  queryAudit(query: AuditQuery): AuditLogEntry[] {
    const { where, params } = SystemDb.auditFilter(query);
    const limit = Math.min(Math.max(query.limit ?? 50, 1), SystemDb.MAX_AUDIT_LIMIT);
    const offset = Math.max(query.offset ?? 0, 0);
    const sql = `SELECT id, ts, actor_user_id, network_id, category, action, target_type, target_id, details
                 FROM audit_log ${where} ORDER BY ts DESC LIMIT ? OFFSET ?`;
    const rows = this.db.prepare(sql).all(...params, limit, offset) as Array<{
      id: number;
      ts: string;
      actor_user_id: string | null;
      network_id: string | null;
      category: AuditCategory;
      action: string;
      target_type: string | null;
      target_id: string | null;
      details: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      actor_user_id: r.actor_user_id,
      network_id: r.network_id,
      category: r.category,
      action: r.action,
      target_type: r.target_type,
      target_id: r.target_id,
      details: r.details === null ? null : JSON.parse(r.details),
    }));
  }

  /** Count rows matching the same filter (for pagination metadata). */
  countAudit(query: AuditQuery): number {
    const { where, params } = SystemDb.auditFilter(query);
    const sql = `SELECT COUNT(*) AS c FROM audit_log ${where}`;
    const row = this.db.prepare(sql).get(...params) as { c: number };
    return row.c;
  }

  /**
   * Run `fn` inside a single SQLite transaction. Rolls back on throw.
   * Use to keep multi-statement operations atomic (e.g. user + key + audit).
   */
  transaction<T>(fn: () => T): T {
    const wrapped = this.db.transaction(fn);
    return wrapped();
  }

  /**
   * Чекпойнт WAL системной БД (ошибка dac92886, задача 28c2a2f2): при
   * остановке сервера журнал обеих баз — системной и сетевых — усекается, чтобы
   * `-wal` не оставался «высокой водой» на диске; тот же вызов делает фоновый
   * проход. Логика одна на все БД — {@link walCheckpoint}
   * (`db/wal-checkpoint.ts`). Идемпотентен: пустой журнал/закрытое соединение
   * дают `skipped`/нулевую статистику, наружу ошибка не выходит.
   */
  checkpointWal(mode: WalCheckpointMode = 'TRUNCATE'): WalCheckpointStats {
    return walCheckpoint(this.db, mode);
  }

  /** Close the underlying connection. */
  close(): void {
    this.db.close();
  }
}
