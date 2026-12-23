/**
 * Internal types of the MCP facade (phase F, docs/05-mcp-server.md).
 *
 * The MCP server is a thin facade over the same domain layer as REST, acting
 * on behalf of the user whose API-key authenticated the session (05 §2.1). An
 * {@link McpAuthContext} is resolved from a raw key string by the injected
 * {@link McpAuthProvider}; every tool/resource callback receives the context
 * through its {@link McpRuntime}.
 */

import type { SystemDb } from '../db/system-db.js';
import type { FileLog } from '../log/file-log.js';
import type { Logger } from '../logger.js';
import type { MaintenanceState } from '../maintenance.js';
import type { PubSub } from '../realtime/pubsub.js';
import type { NetworkService } from '../domain/network-service.js';

/**
 * Authenticated principal of one MCP session: the API-key owner and the key's
 * own identity (its `read_only` flag gates mutating tools, 05 §6.3).
 */
export interface McpAuthContext {
  /** Owning user id — the agent acts as this user. */
  userId: string;
  /** Owning user login (diagnostics/logs). */
  username: string;
  /** `api_keys.id` of the key used for the session. */
  keyId: string;
  /** Display prefix of the key (`etn_xxxxxxxx…`, diagnostics only). */
  keyPrefix: string;
  /** True when the key was created with `read_only` — mutating tools reject. */
  readOnly: boolean;
  /**
   * Per-key override of the write rate limit (05-mcp-server.md §6.2, task O8);
   * `null` — inherit the server-wide `mcp.max_writes_per_minute`.
   */
  maxWritesPerMinute: number | null;
  /** Whether the owning user is a server administrator (not used on MVP). */
  isAdmin: boolean;
}

/**
 * Resolves a raw API-key string into an {@link McpAuthContext}, or `null` when
 * the key is malformed, unknown, disabled, or belongs to a disabled user.
 */
export type McpAuthProvider = (rawApiKey: string) => McpAuthContext | null;

/** Dependencies shared by every MCP entry point (HTTP endpoint, stdio CLI). */
export interface McpBaseDeps {
  /** Open `_system.db` accessor (auth, membership, audit, settings). */
  systemDb: SystemDb;
  /** Absolute ETN data directory (`networks/<id>/data.db` lives here). */
  dataDir: string;
  /** Real-time broker — domain events from MCP tools fan out like REST ones. */
  pubsub: PubSub;
  /** API-key → principal resolution (injected for testability). */
  authProvider: McpAuthProvider;
  /** Application logger. */
  logger: Logger;
  /**
   * Network lifecycle service (task ba024a45 / 0.7.2): backing
   * `etn.networks.write` (create / patch) and `etn.networks.delete`. Same
   * instance the REST routes use, so the agent acts through the same code
   * path as a human client.
   */
  networkService: NetworkService;
  /**
   * File journal for diagnostics (task 1dd33e23 §3): when present, every tool
   * call's name + duration is journaled (INFO while logging is enabled).
   * Optional so tests and foreign embeddings keep working unchanged.
   */
  fileLog?: FileLog;
  /**
   * Текущее состояние обслуживания сервера (задача 2f599b67, требование
   * f84db18e). Пока `updating`, изменяющий инструмент отвечает
   * `SERVER_UPDATING` вместо выполнения; читающие не блокируются (карточка
   * задачи). Провайдер задаётся там, где диспетчер и состояние живут в одном
   * процессе: `/mcp` на fastify-сервере получает его от `createServer`.
   * Отдельный процесс stdio-MCP состояния HTTP-сервера не видит (по сущности
   * aa55d459 состояние живёт в памяти процесса), поэтому там провайдер не
   * задан и гейт не срабатывает.
   */
  maintenance?: () => MaintenanceState;
  /**
   * Публичный адрес сервера для готовых команд обмена файлами
   * (`ETN_PUBLIC_BASE_URL`; задача df30be9e, требование 63e54320): то же
   * значение `config.publicBaseUrl`, что читает `resolvePublicBaseUrl`.
   * MCP не строит адрес сам и не выводит его из транспорта — без настройки
   * `attachments.download`/`attachments.upload` отдают `INTERNAL` с
   * `details.setting`. Не задан в фикстурах, которым обмен файлами не нужен.
   */
  publicBaseUrl?: string;
  /**
   * Разрешение внешних путей `etnx_file` (`ETN_ALLOW_EXTERNAL_IMPORT_PATHS`,
   * ошибка f4895fc1, 0.17.3): то же значение `config.allowExternalImportPaths`.
   * По умолчанию `false` — `etnx_file` читает только `<dataDir>/imports`.
   */
  allowExternalImportPaths?: boolean;
  /**
   * Разрешение внешних путей `destination.etnx_file`
   * (`ETN_ALLOW_EXTERNAL_EXPORT_PATHS`, ошибка 7fe66e8e, 0.17.3): то же
   * значение `config.allowExternalExportPaths`. По умолчанию `false` —
   * `.etnx` пишется только внутри `<dataDir>/exports`.
   */
  allowExternalExportPaths?: boolean;
}

/** Dependencies of one concrete {@link createMcpServer} instance. */
export interface McpDeps extends McpBaseDeps {
  /** Authenticated principal this server instance acts on behalf of. */
  auth: McpAuthContext;
}
