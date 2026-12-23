/**
 * Server configuration: reads and validates the `ETN_*` environment variables.
 *
 * Required: `ETN_DATA_DIR` (absolute path to the data root). Optional: `ETN_HOST`,
 * `ETN_PORT`, `ETN_TLS_CERT`/`ETN_TLS_KEY` (both-or-neither), `ETN_LOG_LEVEL`,
 * `ETN_MCP_ENABLED`, `ETN_MCP_PORT`, `ETN_MCP_SESSION_IDLE_TTL_MS` и аварийные
 * override канала обновления клиента `ETN_CLIENT_COMPATIBILITY`,
 * `ETN_RECOMMENDED_CLIENT_VERSION`, `ETN_CLIENT_DOWNLOAD_URL`,
 * `ETN_CLIENT_SHA256` (вывод и валидация — `version.ts`). Канал обновлений
 * сервера — `ETN_UPDATE_FEED`, `ETN_UPDATE_CHANNEL`,
 * `ETN_UPDATE_CHECK_INTERVAL_HOURS` (сущность fc0a99ba, задача 8264988a) и
 * режим развёртывания `ETN_DEPLOYMENT` (модуль `update/deployment.ts`).
 * Граница серверного хранения вложений — `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS`
 * (ошибка 079163d8, по умолчанию выключена), граница чтения `etnx_file` —
 * `ETN_ALLOW_EXTERNAL_IMPORT_PATHS` (ошибка f4895fc1, по умолчанию выключена),
 * граница записи `destination.etnx_file` — `ETN_ALLOW_EXTERNAL_EXPORT_PATHS`
 * (ошибка 7fe66e8e, по умолчанию выключена).
 *
 * A bad configuration raises {@link ConfigError} with a human-readable message;
 * the CLI/server entry point surfaces it to the operator at startup.
 *
 * See docs/01-architecture.md §4 and task B1.
 */

import path from 'node:path';
import { availableParallelism } from 'node:os';

import { resolveClientChannel, type ClientChannel } from './version.js';
import {
  EtnError,
  UPDATE_CHANNELS,
  type ServerDeployment,
  type UpdateChannel,
} from '@etn/shared';

import {
  DEFAULT_UPDATE_CHANNEL,
  DEFAULT_UPDATE_CHECK_INTERVAL_MS,
  DEFAULT_UPDATE_FEED_URL,
  MAX_UPDATE_CHECK_INTERVAL_MS,
  MIN_UPDATE_CHECK_INTERVAL_MS,
} from './update/checker.js';
import { DeploymentConfigError, resolveDeployment } from './update/deployment.js';

/** TLS material pair (both fields required when TLS is enabled). */
export interface TlsConfig {
  /** Path to the PEM certificate file. */
  cert: string;
  /** Path to the PEM private key file. */
  key: string;
}

/** MCP (Model Context Protocol) endpoint configuration (docs/05-mcp-server.md §2). */
export interface McpConfig {
  /**
   * Whether the StreamableHTTP MCP endpoint (`/mcp`) is mounted on the HTTP
   * server (`ETN_MCP_ENABLED=1`). When disabled, MCP agents still work through
   * the stdio CLI command `etn mcp`.
   */
  enabled: boolean;
  /**
   * Dedicated TCP port for the MCP HTTP endpoint (`ETN_MCP_PORT`). When set,
   * a second plain-HTTP listener is started on this port serving only `/mcp`
   * (isolating agent traffic from the REST API); when `null` the endpoint is
   * served on the main `ETN_PORT` listener.
   */
  port: number | null;
  /**
   * How long an idle StreamableHTTP MCP session stays alive before the
   * endpoint sweeps it (`ETN_MCP_SESSION_IDLE_TTL_MS`, milliseconds). The
   * next request of a swept session gets `404 Unknown or expired MCP
   * session`, so the value must comfortably exceed the pauses an agent makes
   * between calls — hence the 24 h default
   * ({@link DEFAULT_MCP_SESSION_IDLE_TTL_MS}).
   */
  sessionIdleTtlMs: number;
}

/** Fully-validated server configuration. */
export interface ServerConfig {
  /** Absolute path to the data directory (`ETN_DATA_DIR`). */
  dataDir: string;
  /** Bind address (`ETN_HOST`). */
  host: string;
  /** TCP port (`ETN_PORT`). */
  port: number;
  /** TLS configuration, or `null` for plain HTTP. */
  tls: TlsConfig | null;
  /** pino log level (`ETN_LOG_LEVEL`). */
  logLevel: string;
  /**
   * MCP endpoint configuration (`ETN_MCP_ENABLED`, `ETN_MCP_PORT`,
   * `ETN_MCP_SESSION_IDLE_TTL_MS`).
   */
  mcp: McpConfig;
  /**
   * Пул reader-воркеров тяжёлых чтений (`ETN_READER_POOL_SIZE`,
   * `ETN_READER_TASK_TIMEOUT_MS`; ADR bec191e6).
   */
  readerPool: ReaderPoolConfig;
  /**
   * Пул записи на `worker_threads` (`ETN_WRITE_POOL_SIZE`,
   * `ETN_WRITE_TASK_TIMEOUT_MS`, `ETN_WRITE_EVICT_IDLE_MS`; ADR ca3a9218,
   * тех.проект 0df7ccd6). `size: 0` — пул выключен: запись исполняется
   * синхронно в главном потоке.
   */
  writePool: WritePoolConfig;
  /**
   * Фоновый чекпойнт WAL открытых сетей и системной БД
   * (`ETN_WAL_CHECKPOINT_INTERVAL_MS`; ошибки dac92886, 49e05ea0, задача
   * 28c2a2f2): журнал усекается автоматически, а не растёт до ручного
   * `wal_checkpoint(TRUNCATE)`.
   */
  walCheckpoint: WalCheckpointConfig;
  /**
   * Канал совместимости и обновления клиента для `GET /api/v1/version`
   * (задача 89a6ea40): диапазон, `min_client`, рекомендация, страница релиза
   * и хеш Linux-архива. Выводится из версии сервера в `version.ts`;
   * `ETN_CLIENT_*` — аварийные override с валидацией.
   */
  clientChannel: ClientChannel;
  /**
   * Канал обновлений сервера (сущность fc0a99ba, задача 8264988a): адрес
   * фида, канал и интервал фоновой проверки.
   */
  update: UpdateConfig;
  /**
   * Режим развёртывания (`ETN_DEPLOYMENT`, маркер `/.dockerenv`; модуль
   * `update/deployment.ts`): поле `deployment` кеша проверки обновлений.
   */
  deployment: ServerDeployment;
  /**
   * Разрешение внешних путей вложений (`ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS`,
   * ошибка 079163d8, решение пользователя 12.12.2026). По умолчанию `false`:
   * сервер читает и пишет файл вложения только внутри каталога
   * `<dataDir>/networks/<nid>/attachments`. Хеш и дедупликация внешних путей не
   * считаются никогда — настройка разрешает только чтение и запись
   * содержимого. Включает настройку администратор локальной установки —
   * встроенный просмотр и правка вложений-путей настольного клиента; на
   * удалённом сервере она не переключается через API.
   */
  allowExternalAttachmentPaths: boolean;
  /**
   * Разрешение внешних путей `etnx_file` в MCP-импорте
   * (`ETN_ALLOW_EXTERNAL_IMPORT_PATHS`, ошибка f4895fc1, версия 0.17.3).
   * По умолчанию `false`: `etnx_file` читает только файл внутри каталога
   * импорта сервера `<dataDir>/imports`. Настройка по семантике совпадает с
   * `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` — разрешает только чтение внешнего
   * файла, включает администратор локальной настольной установки. Поле
   * опциональное: фикстуры, которым настройка не нужна, его не задают
   * (`undefined` = выключена).
   */
  allowExternalImportPaths?: boolean;
  /**
   * Разрешение внешних путей `destination.etnx_file` в MCP-экспорте
   * (`ETN_ALLOW_EXTERNAL_EXPORT_PATHS`, ошибка 7fe66e8e, версия 0.17.3).
   * По умолчанию `false`: `.etnx` пишется только внутри каталога экспорта
   * сервера `<dataDir>/exports`. Семантика та же, что у
   * `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`; опциональное поле — `undefined`
   * означает «выключена».
   */
  allowExternalExportPaths?: boolean;
  /**
   * Публичный адрес сервера для готовых команд обмена файлами
   * (`ETN_PUBLIC_BASE_URL`; задача 0ba37e4d, требование 63e54320): абсолютный
   * `http`/`https`-адрес без пути, запроса, хеша и учётных данных. Адрес
   * берётся ТОЛЬКО из настройки — `resolvePublicBaseUrl` — иначе действия
   * MCP `attachments.download`/`attachments.upload` отдают `INTERNAL` с
   * `details.setting`. Локальные адреса (`http://127.0.0.1:3000`) допустимы.
   * Пусто — обмен файлами через MCP недоступен (предупреждение при старте).
   * Поле опциональное: фикстуры, которым адрес не нужен, его не задают.
   */
  publicBaseUrl?: string;
}

/** Настройки канала обновлений сервера (сущность fc0a99ba). */
export interface UpdateConfig {
  /**
   * Абсолютный http(s)-адрес фида метаданных релизов (`ETN_UPDATE_FEED`);
   * по умолчанию — список релизов GitHub Releases (ADR 23a931f9).
   */
  feedUrl: string;
  /** Канал проверки (`ETN_UPDATE_CHANNEL`): `stable` | `prerelease`. */
  channel: UpdateChannel;
  /**
   * Интервал фоновых проверок, мс (`ETN_UPDATE_CHECK_INTERVAL_HOURS`, по
   * умолчанию 12 часов, минимум 1 час).
   */
  intervalMs: number;
}

/** Настройки канала обновлений по умолчанию (канал, фид, 12 часов). */
export const DEFAULT_UPDATE_CONFIG: UpdateConfig = Object.freeze({
  feedUrl: DEFAULT_UPDATE_FEED_URL,
  channel: DEFAULT_UPDATE_CHANNEL,
  intervalMs: DEFAULT_UPDATE_CHECK_INTERVAL_MS,
});

/** Подменяемые пробы окружения при загрузке конфигурации (тесты). */
export interface LoadConfigOptions {
  /**
   * Готовый режим развёртывания; по умолчанию определяется из `env` и
   * файловой системы ({@link resolveDeployment}). Тесты передают явное
   * значение, чтобы результат не зависел от машины.
   */
  deployment?: ServerDeployment;
}

/** Настройки фонового чекпойнта WAL (ошибка dac92886). */
export interface WalCheckpointConfig {
  /** Интервал прохода, мс; `0` — только чекпойнт при остановке сервера. */
  intervalMs: number;
}

/** Настройки пула reader-воркеров (ADR bec191e6, тех.проект e29c0f00 этап 2). */
export interface ReaderPoolConfig {
  /** Число воркеров пула (1..16). */
  size: number;
  /** Тайм-аут одной задачи пула, мс. */
  taskTimeoutMs: number;
}

/** Настройки пула записи (ADR ca3a9218, тех.проект 0df7ccd6). */
export interface WritePoolConfig {
  /** Число воркеров пула (0..16); `0` — пул выключен. */
  size: number;
  /** Тайм-аут одной задачи записи от начала исполнения, мс. */
  taskTimeoutMs: number;
  /** Простой sticky-привязки до её вытеснения для новой сети, мс. */
  idleEvictionMs: number;
}

/**
 * Error raised when the environment does not yield a valid configuration.
 * Carries an operator-friendly message with no internal details leaked.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Default bind address when `ETN_HOST` is unset (loopback, safe default). */
const DEFAULT_HOST = '127.0.0.1';
/** Default TCP port when `ETN_PORT` is unset. */
const DEFAULT_PORT = 3000;
/** Lowest valid TCP port. */
const PORT_MIN = 1;
/** Highest valid TCP port. */
const PORT_MAX = 65535;
/** Default pino log level when `ETN_LOG_LEVEL` is unset. */
const DEFAULT_LOG_LEVEL = 'info';
/** Миллисекунд в часе — для `ETN_UPDATE_CHECK_INTERVAL_HOURS`. */
const HOUR_MS = 60 * 60 * 1000;

/**
 * Default idle TTL of a StreamableHTTP MCP session — 24 hours.
 *
 * An MCP session lives in the endpoint's memory and is swept once it stays
 * idle longer than the TTL; the client then has to re-run `initialize`. A
 * long-running agent pauses between calls for arbitrarily long stretches, so
 * the default is deliberately generous — the operator lowers it via
 * `ETN_MCP_SESSION_IDLE_TTL_MS` when memory matters more than continuity.
 */
export const DEFAULT_MCP_SESSION_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
/** Lowest accepted `ETN_MCP_SESSION_IDLE_TTL_MS` (1 second). */
const MCP_SESSION_IDLE_TTL_MIN_MS = 1_000;
/** Highest accepted `ETN_MCP_SESSION_IDLE_TTL_MS` (30 days). */
const MCP_SESSION_IDLE_TTL_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/** pino log levels accepted by `ETN_LOG_LEVEL`. */
const VALID_LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
type LogLevel = (typeof VALID_LOG_LEVELS)[number];

/** Допустимые истинные и ложные значения булевых `ETN_*` (регистр не важен). */
const BOOLEAN_TRUE_VALUES: readonly string[] = ['1', 'true', 'yes', 'on'];
const BOOLEAN_FALSE_VALUES: readonly string[] = ['0', 'false', 'no', 'off'];

/**
 * Дефолтный размер пула reader-воркеров (ADR bec191e6): по одному на свободное
 * ядро, но не больше 4 — пул обслуживает тяжёлые чтения, а не заменяет
 * планировщик; больше воркеров не ускоряет отдельную выборку, но множит
 * соединения и кэш страниц.
 */
const DEFAULT_READER_POOL_SIZE = Math.max(1, Math.min(4, availableParallelism() - 1));
/** Дефолтный тайм-аут задачи пула (30 с) — согласован с дефолтом `ReaderPool`. */
const DEFAULT_READER_TASK_TIMEOUT_MS = 30_000;
/** Границы размера пула и тайм-аута (защита от опечаток в окружении). */
const READER_POOL_SIZE_MIN = 1;
const READER_POOL_SIZE_MAX = 16;
const READER_TASK_TIMEOUT_MIN_MS = 1_000;
const READER_TASK_TIMEOUT_MAX_MS = 600_000;

/**
 * Дефолтный размер пула записи (ADR ca3a9218: «по умолчанию 2, конфигурируется
 * переменной окружения»). Два воркера — это два писателя параллельно (обычно
 * разные сети) плюс запас главному потоку: пул уводит из цикла событий долгие
 * батчи, а не заменяет планировщик, и множит соединения и кэш страниц.
 */
const DEFAULT_WRITE_POOL_SIZE = 2;
/**
 * Дефолтный тайм-аут задачи записи (2 минуты) — согласован с
 * `db/write-pool.ts` (`DEFAULT_WRITE_TASK_TIMEOUT_MS`): замер ошибки 646347ab —
 * батч держал поток до 36 с, поэтому потолок заведомо выше.
 */
const DEFAULT_WRITE_TASK_TIMEOUT_MS = 120_000;
/** Дефолтный простой привязки до вытеснения (ADR ca3a9218: «не мгновенно»), мс. */
const DEFAULT_WRITE_EVICT_IDLE_MS = 30_000;
/** Границы настроек пула записи. `0` у размера — выключенный пул. */
const WRITE_POOL_SIZE_MIN = 0;
const WRITE_POOL_SIZE_MAX = 16;
const WRITE_TASK_TIMEOUT_MIN_MS = 1_000;
const WRITE_TASK_TIMEOUT_MAX_MS = 600_000;
const WRITE_EVICT_IDLE_MIN_MS = 0;
const WRITE_EVICT_IDLE_MAX_MS = 600_000;


/**
 * Интервал фонового чекпойнта WAL открытых сетей и системной БД (ошибки
 * dac92886, 49e05ea0; задача 28c2a2f2), мс. Минута — компромисс: журнал
 * успевает «сливаться» в основной файл в промежутке между запросами, но
 * проход не крутится вхолостую (соединения разных слоёв одной сети
 * схлопываются в один файл). `0` — фон выключен (чекпойнт остаётся при
 * остановке сервера).
 */
const DEFAULT_WAL_CHECKPOINT_INTERVAL_MS = 60_000;
/** Нижняя граница интервала — чаще раза в секунду чекпойнт бессмысленен. */
const WAL_CHECKPOINT_INTERVAL_MIN_MS = 1_000;
/** Верхняя граница — сутки. */
const WAL_CHECKPOINT_INTERVAL_MAX_MS = 24 * 60 * 60 * 1000;

/** Type guard: is `value` one of the accepted pino levels? */
function isLogLevel(value: string): value is LogLevel {
  return (VALID_LOG_LEVELS as readonly string[]).includes(value);
}

/**
 * Read and validate configuration from `env` (defaults to `process.env`).
 *
 * @param env Environment variables.
 * @param options Test probes; `deployment` pins the deployment mode instead of
 *   detecting it from the environment and the file system.
 * @throws {ConfigError} when a required variable is missing or a value is invalid.
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadConfigOptions = {},
): ServerConfig {
  // --- ETN_DATA_DIR (required) ---
  const dataDirRaw = env.ETN_DATA_DIR;
  if (dataDirRaw === undefined || dataDirRaw.trim() === '') {
    throw new ConfigError(
      'Environment variable ETN_DATA_DIR is required (absolute path to the server data directory).',
    );
  }
  const dataDir = path.resolve(dataDirRaw.trim());

  // --- ETN_HOST (optional) ---
  const host = env.ETN_HOST?.trim() || DEFAULT_HOST;

  // --- ETN_PORT (optional) ---
  const portRaw = env.ETN_PORT?.trim() ?? String(DEFAULT_PORT);
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) {
    throw new ConfigError(
      `ETN_PORT must be an integer in [${PORT_MIN}, ${PORT_MAX}], got: ${JSON.stringify(portRaw)}`,
    );
  }

  // --- ETN_LOG_LEVEL (optional) ---
  const logLevel = (env.ETN_LOG_LEVEL?.trim() || DEFAULT_LOG_LEVEL).toLowerCase();
  if (!isLogLevel(logLevel)) {
    throw new ConfigError(
      `ETN_LOG_LEVEL must be one of ${VALID_LOG_LEVELS.join(', ')}, got: ${JSON.stringify(logLevel)}`,
    );
  }

  // --- ETN_TLS_CERT / ETN_TLS_KEY (both-or-neither) ---
  const tlsCert = env.ETN_TLS_CERT?.trim() || null;
  const tlsKey = env.ETN_TLS_KEY?.trim() || null;
  let tls: TlsConfig | null = null;
  if (tlsCert !== null || tlsKey !== null) {
    if (tlsCert === null || tlsKey === null) {
      throw new ConfigError(
        'ETN_TLS_CERT and ETN_TLS_KEY must be set together — provide both for HTTPS/WSS, or neither for plain HTTP.',
      );
    }
    tls = { cert: tlsCert, key: tlsKey };
  }

  // --- ETN_MCP_ENABLED / ETN_MCP_PORT (docs/05-mcp-server.md §2) ---
  const mcpEnabledRaw = env.ETN_MCP_ENABLED?.trim().toLowerCase() ?? '';
  const mcpEnabled = ['1', 'true', 'yes', 'on'].includes(mcpEnabledRaw);
  let mcpPort: number | null = null;
  const mcpPortRaw = env.ETN_MCP_PORT?.trim();
  if (mcpPortRaw !== undefined && mcpPortRaw !== '') {
    const parsed = Number.parseInt(mcpPortRaw, 10);
    if (!Number.isInteger(parsed) || parsed < PORT_MIN || parsed > PORT_MAX) {
      throw new ConfigError(
        `ETN_MCP_PORT must be an integer in [${PORT_MIN}, ${PORT_MAX}], got: ${JSON.stringify(mcpPortRaw)}`,
      );
    }
    mcpPort = parsed;
  }

  // --- ETN_MCP_SESSION_IDLE_TTL_MS (optional) ---
  let mcpSessionIdleTtlMs = DEFAULT_MCP_SESSION_IDLE_TTL_MS;
  const mcpTtlRaw = env.ETN_MCP_SESSION_IDLE_TTL_MS?.trim();
  if (mcpTtlRaw !== undefined && mcpTtlRaw !== '') {
    const parsed = Number(mcpTtlRaw);
    if (
      !Number.isInteger(parsed) ||
      parsed < MCP_SESSION_IDLE_TTL_MIN_MS ||
      parsed > MCP_SESSION_IDLE_TTL_MAX_MS
    ) {
      throw new ConfigError(
        `ETN_MCP_SESSION_IDLE_TTL_MS must be an integer number of milliseconds in ` +
          `[${MCP_SESSION_IDLE_TTL_MIN_MS}, ${MCP_SESSION_IDLE_TTL_MAX_MS}], ` +
          `got: ${JSON.stringify(mcpTtlRaw)}`,
      );
    }
    mcpSessionIdleTtlMs = parsed;
  }

  // --- ETN_READER_POOL_SIZE / ETN_READER_TASK_TIMEOUT_MS (ADR bec191e6) ----
  let readerPoolSize = DEFAULT_READER_POOL_SIZE;
  const readerPoolSizeRaw = env.ETN_READER_POOL_SIZE?.trim();
  if (readerPoolSizeRaw !== undefined && readerPoolSizeRaw !== '') {
    const parsed = Number.parseInt(readerPoolSizeRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < READER_POOL_SIZE_MIN ||
      parsed > READER_POOL_SIZE_MAX
    ) {
      throw new ConfigError(
        `ETN_READER_POOL_SIZE must be an integer in [${READER_POOL_SIZE_MIN}, ${READER_POOL_SIZE_MAX}], ` +
          `got: ${JSON.stringify(readerPoolSizeRaw)}`,
      );
    }
    readerPoolSize = parsed;
  }

  let readerTaskTimeoutMs = DEFAULT_READER_TASK_TIMEOUT_MS;
  const readerTimeoutRaw = env.ETN_READER_TASK_TIMEOUT_MS?.trim();
  if (readerTimeoutRaw !== undefined && readerTimeoutRaw !== '') {
    const parsed = Number.parseInt(readerTimeoutRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < READER_TASK_TIMEOUT_MIN_MS ||
      parsed > READER_TASK_TIMEOUT_MAX_MS
    ) {
      throw new ConfigError(
        `ETN_READER_TASK_TIMEOUT_MS must be an integer number of milliseconds in ` +
          `[${READER_TASK_TIMEOUT_MIN_MS}, ${READER_TASK_TIMEOUT_MAX_MS}], ` +
          `got: ${JSON.stringify(readerTimeoutRaw)}`,
      );
    }
    readerTaskTimeoutMs = parsed;
  }

  // --- ETN_WRITE_POOL_* (ADR ca3a9218, тех.проект 0df7ccd6) -----------------
  let writePoolSize = DEFAULT_WRITE_POOL_SIZE;
  const writePoolSizeRaw = env.ETN_WRITE_POOL_SIZE?.trim();
  if (writePoolSizeRaw !== undefined && writePoolSizeRaw !== '') {
    const parsed = Number.parseInt(writePoolSizeRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < WRITE_POOL_SIZE_MIN ||
      parsed > WRITE_POOL_SIZE_MAX
    ) {
      throw new ConfigError(
        `ETN_WRITE_POOL_SIZE must be 0 (disabled) or an integer in ` +
          `[${WRITE_POOL_SIZE_MIN}, ${WRITE_POOL_SIZE_MAX}], got: ${JSON.stringify(writePoolSizeRaw)}`,
      );
    }
    writePoolSize = parsed;
  }

  let writeTaskTimeoutMs = DEFAULT_WRITE_TASK_TIMEOUT_MS;
  const writeTimeoutRaw = env.ETN_WRITE_TASK_TIMEOUT_MS?.trim();
  if (writeTimeoutRaw !== undefined && writeTimeoutRaw !== '') {
    const parsed = Number.parseInt(writeTimeoutRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < WRITE_TASK_TIMEOUT_MIN_MS ||
      parsed > WRITE_TASK_TIMEOUT_MAX_MS
    ) {
      throw new ConfigError(
        `ETN_WRITE_TASK_TIMEOUT_MS must be an integer number of milliseconds in ` +
          `[${WRITE_TASK_TIMEOUT_MIN_MS}, ${WRITE_TASK_TIMEOUT_MAX_MS}], ` +
          `got: ${JSON.stringify(writeTimeoutRaw)}`,
      );
    }
    writeTaskTimeoutMs = parsed;
  }

  let writeEvictIdleMs = DEFAULT_WRITE_EVICT_IDLE_MS;
  const writeEvictRaw = env.ETN_WRITE_EVICT_IDLE_MS?.trim();
  if (writeEvictRaw !== undefined && writeEvictRaw !== '') {
    const parsed = Number.parseInt(writeEvictRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < WRITE_EVICT_IDLE_MIN_MS ||
      parsed > WRITE_EVICT_IDLE_MAX_MS
    ) {
      throw new ConfigError(
        `ETN_WRITE_EVICT_IDLE_MS must be an integer number of milliseconds in ` +
          `[${WRITE_EVICT_IDLE_MIN_MS}, ${WRITE_EVICT_IDLE_MAX_MS}], ` +
          `got: ${JSON.stringify(writeEvictRaw)}`,
      );
    }
    writeEvictIdleMs = parsed;
  }

  // --- ETN_WAL_CHECKPOINT_INTERVAL_MS (ошибка dac92886) --------------------
  let walCheckpointIntervalMs = DEFAULT_WAL_CHECKPOINT_INTERVAL_MS;
  const walIntervalRaw = env.ETN_WAL_CHECKPOINT_INTERVAL_MS?.trim();
  if (walIntervalRaw !== undefined && walIntervalRaw !== '') {
    const parsed = Number.parseInt(walIntervalRaw, 10);
    const allowed =
      Number.isInteger(parsed) &&
      (parsed === 0 ||
        (parsed >= WAL_CHECKPOINT_INTERVAL_MIN_MS && parsed <= WAL_CHECKPOINT_INTERVAL_MAX_MS));
    if (!allowed) {
      throw new ConfigError(
        `ETN_WAL_CHECKPOINT_INTERVAL_MS must be 0 (disabled) or an integer number of milliseconds in ` +
          `[${WAL_CHECKPOINT_INTERVAL_MIN_MS}, ${WAL_CHECKPOINT_INTERVAL_MAX_MS}], ` +
          `got: ${JSON.stringify(walIntervalRaw)}`,
      );
    }
    walCheckpointIntervalMs = parsed;
  }

  // --- ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS (ошибка 079163d8) ----------------
  // Сервер читает и пишет файл вложения только внутри каталога вложений сети.
  // Внешние пути (перетаскивание файла в настольном клиенте) обслуживаются
  // лишь явно включённой настройкой: по умолчанию выключена, включает
  // администратор локальной установки. Хеш и дедупликация внешних путей не
  // считаются никогда. Мусорное значение — отказ старта, как у остальных
  // `ETN_*`: молча включённая граница файловой системы хуже явной ошибки.
  const allowExternalAttachmentPathsRaw =
    env.ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS?.trim().toLowerCase() ?? '';
  let allowExternalAttachmentPaths = false;
  if (allowExternalAttachmentPathsRaw !== '') {
    if (BOOLEAN_TRUE_VALUES.includes(allowExternalAttachmentPathsRaw)) {
      allowExternalAttachmentPaths = true;
    } else if (!BOOLEAN_FALSE_VALUES.includes(allowExternalAttachmentPathsRaw)) {
      throw new ConfigError(
        `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS must be one of ${[...BOOLEAN_TRUE_VALUES, ...BOOLEAN_FALSE_VALUES].join(', ')}, ` +
          `got: ${JSON.stringify(allowExternalAttachmentPathsRaw)}`,
      );
    }
  }

  // --- ETN_ALLOW_EXTERNAL_IMPORT_PATHS (ошибка f4895fc1, 0.17.3) -----------
  // `etnx_file` в MCP `import.dry_run`/`import.subgraph` читает только файл
  // внутри каталога импорта сервера (`<dataDir>/imports`). Внешние пути
  // разрешаются лишь явно включённой настройкой — та же семантика, что у
  // `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS`: по умолчанию выключена, её
  // включает администратор локальной настольной установки. Мусорное значение
  // — отказ старта, как у остальных `ETN_*`.
  const allowExternalImportPathsRaw =
    env.ETN_ALLOW_EXTERNAL_IMPORT_PATHS?.trim().toLowerCase() ?? '';
  let allowExternalImportPaths = false;
  if (allowExternalImportPathsRaw !== '') {
    if (BOOLEAN_TRUE_VALUES.includes(allowExternalImportPathsRaw)) {
      allowExternalImportPaths = true;
    } else if (!BOOLEAN_FALSE_VALUES.includes(allowExternalImportPathsRaw)) {
      throw new ConfigError(
        `ETN_ALLOW_EXTERNAL_IMPORT_PATHS must be one of ${[...BOOLEAN_TRUE_VALUES, ...BOOLEAN_FALSE_VALUES].join(', ')}, ` +
          `got: ${JSON.stringify(allowExternalImportPathsRaw)}`,
      );
    }
  }

  // --- ETN_ALLOW_EXTERNAL_EXPORT_PATHS (ошибка 7fe66e8e, 0.17.3) -----------
  // `destination.etnx_file` в MCP `export.subgraph` пишет только внутри
  // каталога экспорта сервера (`<dataDir>/exports`). Внешние пути — лишь явно
  // включённой настройкой, та же семантика, что у импорта `etnx_file`.
  const allowExternalExportPathsRaw =
    env.ETN_ALLOW_EXTERNAL_EXPORT_PATHS?.trim().toLowerCase() ?? '';
  let allowExternalExportPaths = false;
  if (allowExternalExportPathsRaw !== '') {
    if (BOOLEAN_TRUE_VALUES.includes(allowExternalExportPathsRaw)) {
      allowExternalExportPaths = true;
    } else if (!BOOLEAN_FALSE_VALUES.includes(allowExternalExportPathsRaw)) {
      throw new ConfigError(
        `ETN_ALLOW_EXTERNAL_EXPORT_PATHS must be one of ${[...BOOLEAN_TRUE_VALUES, ...BOOLEAN_FALSE_VALUES].join(', ')}, ` +
          `got: ${JSON.stringify(allowExternalExportPathsRaw)}`,
      );
    }
  }

  // --- ETN_CLIENT_* (задача 89a6ea40, сущность «Ответ GET /version») -------
  // Диапазон совместимости, рекомендация, страница релиза и хеш Linux-архива:
  // по умолчанию выводятся из версии сервера (`version.ts`), переменные —
  // аварийные override. Некорректное значение — отказ старта, а не молчаливо
  // сломанный контракт.
  let clientChannel: ClientChannel;
  try {
    clientChannel = resolveClientChannel(env);
  } catch (err) {
    throw new ConfigError((err as Error).message);
  }

  // --- ETN_UPDATE_* (сущность fc0a99ba, задача 8264988a) -------------------
  // Фид по умолчанию — GitHub Releases; канал — серверный параметр (клиент его
  // не выбирает), переход на prerelease только явной настройкой; интервал
  // фоновых проверок — 12 часов, минимум 1 час. Некорректное значение —
  // отказ старта: молча сломанный канал обновлений хуже, чем явная ошибка.
  const feedRaw = env.ETN_UPDATE_FEED?.trim();
  const updateFeedUrl =
    feedRaw !== undefined && feedRaw !== '' ? feedRaw : DEFAULT_UPDATE_CONFIG.feedUrl;
  validateUpdateFeedUrl(updateFeedUrl);

  const channelRaw = env.ETN_UPDATE_CHANNEL?.trim().toLowerCase() ?? '';
  if (channelRaw !== '' && !(UPDATE_CHANNELS as readonly string[]).includes(channelRaw)) {
    throw new ConfigError(
      `ETN_UPDATE_CHANNEL must be one of ${UPDATE_CHANNELS.join(', ')}, got: ${JSON.stringify(channelRaw)}`,
    );
  }
  const updateChannel: UpdateChannel =
    channelRaw === '' ? DEFAULT_UPDATE_CONFIG.channel : (channelRaw as UpdateChannel);

  let updateIntervalMs = DEFAULT_UPDATE_CONFIG.intervalMs;
  const intervalHoursRaw = env.ETN_UPDATE_CHECK_INTERVAL_HOURS?.trim();
  if (intervalHoursRaw !== undefined && intervalHoursRaw !== '') {
    const hours = Number(intervalHoursRaw);
    if (!Number.isFinite(hours) || hours < MIN_UPDATE_CHECK_INTERVAL_MS / HOUR_MS) {
      throw new ConfigError(
        `ETN_UPDATE_CHECK_INTERVAL_HOURS must be a number of hours not less than ` +
          `${MIN_UPDATE_CHECK_INTERVAL_MS / HOUR_MS}, got: ${JSON.stringify(intervalHoursRaw)}`,
      );
    }
    if (hours > MAX_UPDATE_CHECK_INTERVAL_MS / HOUR_MS) {
      // setInterval в Node молча заменяет задержку больше 2^31-1 мс на 1 мс:
      // «месячный» интервал превратился бы в шторм проверок.
      throw new ConfigError(
        `ETN_UPDATE_CHECK_INTERVAL_HOURS must not exceed ` +
          `${MAX_UPDATE_CHECK_INTERVAL_MS / HOUR_MS} hours, got: ${JSON.stringify(intervalHoursRaw)}`,
      );
    }
    updateIntervalMs = Math.round(hours * HOUR_MS);
  }

  // --- ETN_PUBLIC_BASE_URL (задача 0ba37e4d, требование 63e54320) -----------
  // Единственный источник адреса сервера в готовых командах обмена файлами.
  // Проверка формата — при старте: абсолютный http(s)-адрес без пути,
  // запроса, хеша и учётных данных; хвостовой слэш нормализуется. Локальные
  // адреса допустимы — команда может выполняться на той же машине.
  // Пустое значение — обмен файлами через MCP недоступен (предупреждение в
  // `index.ts`), действия `attachments.download`/`attachments.upload`
  // получают от ядра `INTERNAL` с `details.setting`.
  const publicBaseUrlRaw = env.ETN_PUBLIC_BASE_URL?.trim() ?? '';
  const publicBaseUrl =
    publicBaseUrlRaw === '' ? undefined : normalizePublicBaseUrl(publicBaseUrlRaw);

  let deployment: ServerDeployment;
  if (options.deployment !== undefined) {
    deployment = options.deployment;
  } else {
    try {
      deployment = resolveDeployment(env);
    } catch (err) {
      if (err instanceof DeploymentConfigError) {
        throw new ConfigError(err.message);
      }
      throw err;
    }
  }

  return {
    dataDir,
    host,
    port,
    tls,
    logLevel,
    mcp: { enabled: mcpEnabled, port: mcpPort, sessionIdleTtlMs: mcpSessionIdleTtlMs },
    readerPool: { size: readerPoolSize, taskTimeoutMs: readerTaskTimeoutMs },
    writePool: {
      size: writePoolSize,
      taskTimeoutMs: writeTaskTimeoutMs,
      idleEvictionMs: writeEvictIdleMs,
    },
    walCheckpoint: { intervalMs: walCheckpointIntervalMs },
    clientChannel,
    update: {
      feedUrl: updateFeedUrl,
      channel: updateChannel,
      intervalMs: updateIntervalMs,
    },
    deployment,
    allowExternalAttachmentPaths,
    allowExternalImportPaths,
    allowExternalExportPaths,
    publicBaseUrl,
  };
}

/**
 * Validate and normalise `ETN_PUBLIC_BASE_URL` (task 0ba37e4d).
 *
 * The address is pasted into shell commands, so only the bare origin is
 * accepted: absolute `http`/`https`, empty path (`''` or `/`), no query, no
 * hash and no credentials. Local addresses are allowed; behind a reverse proxy
 * with a sub-path the setting is not supported (the limitation is explicit —
 * the MCP command appends `/api/v1/...` to the value). The trailing slash is
 * dropped from the returned value.
 */
function normalizePublicBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(
      `ETN_PUBLIC_BASE_URL must be an absolute http(s) URL, got: ${JSON.stringify(value)}`,
    );
  }
  const originOnly =
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname !== '' &&
    (parsed.pathname === '' || parsed.pathname === '/') &&
    parsed.search === '' &&
    parsed.hash === '' &&
    parsed.username === '' &&
    parsed.password === '';
  if (!originOnly) {
    throw new ConfigError(
      'ETN_PUBLIC_BASE_URL must be an absolute http(s) origin without a path, query, hash or credentials, ' +
        `got: ${JSON.stringify(value)}`,
    );
  }
  return parsed.origin;
}

/**
 * Публичный адрес сервера для готовых команд обмена файлами (задача
 * 0ba37e4d, требование 63e54320): берётся ТОЛЬКО из настройки
 * `ETN_PUBLIC_BASE_URL`. Пустая настройка — `INTERNAL` с
 * `details.setting = "ETN_PUBLIC_BASE_URL"`; MCP-поверхность (задача df30be9e)
 * передаёт текст агенту как есть и не строит адрес сама.
 */
export function resolvePublicBaseUrl(deps: {
  config: Pick<ServerConfig, 'publicBaseUrl'>;
}): string {
  const value = deps.config.publicBaseUrl;
  if (value === undefined || value.trim() === '') {
    throw new EtnError(
      'INTERNAL',
      'ETN_PUBLIC_BASE_URL is not configured: the MCP file exchange is unavailable.',
      { setting: 'ETN_PUBLIC_BASE_URL' },
    );
  }
  return value;
}

/**
 * Validate `ETN_UPDATE_FEED`: an absolute http(s) URL with a non-empty host.
 *
 * `http` is deliberately allowed (unlike `ETN_CLIENT_DOWNLOAD_URL`): a closed
 * network mirror may live on plain HTTP, and the feed carries metadata only —
 * the installer itself is never downloaded during the check.
 */
function validateUpdateFeedUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(
      `ETN_UPDATE_FEED must be an absolute http(s) URL, got: ${JSON.stringify(value)}`,
    );
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname === '') {
    throw new ConfigError(
      `ETN_UPDATE_FEED must be an absolute http(s) URL, got: ${JSON.stringify(value)}`,
    );
  }
}
