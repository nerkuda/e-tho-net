/**
 * ETN server entry point (task B7).
 *
 * Reads configuration from the environment, opens `_system.db`, refuses to
 * start when the server has not been initialised (no first admin exists — see
 * docs/06-auth.md §8), builds the Fastify instance and binds it to
 * `ETN_HOST:ETN_PORT`. Handles graceful shutdown on SIGINT/SIGTERM.
 */

import { fileURLToPath } from 'node:url';
import http from 'node:http';

import { ConfigError, loadConfig } from './config.js';
import { isEntryPoint } from './bin/entry-point.js';
import { SystemDb } from './db/system-db.js';
import { closeReaderPool, configureReaderPool } from './db/reader-pool.js';
import { closeWritePool, configureWritePool, drainWritePool } from './db/write-pool.js';
import {
  checkpointAndCloseAllNetworkDbs,
  startWalCheckpointScheduler,
  type WalCheckpointScheduler,
} from './db/wal-checkpoint.js';
import { sweepCommentHtml } from './domain/markdown-sweep.js';
import { sweepTaskProjection } from './domain/task-projection.js';
import { configureAttachmentPaths } from './domain/attachment-service.js';
import { sweepAttachmentOwnerShadows } from './domain/attachment-owner-shadow-repair.js';
import { createServer } from './http/server.js';
import { logger } from './logger.js';
import { handleMcpNodeRequest } from './mcp/http.js';
import { startUpdateCheckScheduler } from './update/checker.js';
import { SERVER_VERSION } from './version.js';

/** Run the server against `env`/`argv`. Exported for tests. */
export async function startServer(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    const msg = err instanceof ConfigError ? err.message : (err as Error).message;
    logger.fatal({ err }, `Configuration error: ${msg}`);
    throw err;
  }

  logger.info(
    { dataDir: config.dataDir, host: config.host, port: config.port, tls: config.tls !== null },
    'Starting ETN server',
  );

  const systemDb = SystemDb.open(config.dataDir, logger);

  // Пул reader-воркеров тяжёлых чтений (ADR bec191e6): процессный ресурс,
  // настраивается на старте. Тяжёлые выборки уходят в воркеры, чтобы
  // синхронный better-sqlite3 не блокировал цикл событий. Запись сети — в своём
  // пуле воркеров (ниже, ADR ca3a9218): писатель у каждой сети единственный.
  // Воркеры обоих пулов поднимаются лениво.
  configureReaderPool({
    size: config.readerPool.size,
    taskTimeoutMs: config.readerPool.taskTimeoutMs,
    logger,
  });

  // Пул записи (ADR ca3a9218, тех.проект 0df7ccd6): тоже процессный ресурс и
  // тоже поднимает воркеры лениво. Батч-запись мыслей уже идёт через него
  // (задача c8920d04, фасад `domain/heavy-write.ts`), остальные пути записи
  // переводятся поэтапно и пока исполняются в главном потоке.
  // `ETN_WRITE_POOL_SIZE=0` выключает пул: задача записи исполняется синхронно.
  const writePool = configureWritePool({
    size: config.writePool.size,
    taskTimeoutMs: config.writePool.taskTimeoutMs,
    idleEvictionMs: config.writePool.idleEvictionMs,
    logger,
  });
  if (writePool === null) {
    logger.info("Write pool disabled (ETN_WRITE_POOL_SIZE=0): writes run on the main thread");
  } else {
    logger.info(
      {
        size: writePool.size,
        taskTimeoutMs: writePool.taskTimeoutMs,
        idleEvictionMs: writePool.idleEvictionMs,
      },
      'Write pool configured',
    );
  }

  // Граница серверного хранения файлов вложений (ошибка 079163d8, решение
  // пользователя 12.12.2026): сервер читает и пишет файл вложения только
  // внутри каталога вложений сети; внешние пути (перетаскивание файла в
  // настольном клиенте) обслуживаются лишь явно включённой настройкой.
  // По умолчанию выключена — её включает администратор локальной установки.
  // Хеш и дедупликация внешних путей не считаются никогда: настройка разрешает
  // только чтение и запись содержимого.
  configureAttachmentPaths({ allowExternalPaths: config.allowExternalAttachmentPaths });
  if (config.allowExternalAttachmentPaths) {
    logger.warn(
      'External attachment paths are allowed (ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS): ' +
        'the server reads and writes files outside the network attachments directory',
    );
  }

  // Публичный адрес сервера в готовых командах обмена файлами (0.17.2, задача
  // 0ba37e4d, требование 63e54320). Без настройки действия MCP
  // `attachments.download`/`attachments.upload` получают от ядра `INTERNAL` с
  // `details.setting` — оператор узнаёт об этом при старте, а не в момент
  // запроса агента. Формат проверен `loadConfig` (отказ старта).
  if (config.publicBaseUrl === undefined) {
    logger.warn(
      'ETN_PUBLIC_BASE_URL is not set: the MCP attachment file exchange ' +
        '(etn.ops attachments.download / attachments.upload) is unavailable. ' +
        'Set it to the public http(s) origin of this server.',
    );
  } else {
    logger.info({ publicBaseUrl: config.publicBaseUrl }, 'Public base URL configured');
  }

  if (!systemDb.hasFirstUser()) {
    systemDb.close();
    const msg =
      'Server is not initialised: no first administrator exists. ' +
      'Run `etn init --username <login> [--display-name "<name>"]` first (docs/06-auth.md §8).';
    logger.fatal(msg);
    throw new Error(msg);
  }

  // Re-render the cached comment HTML once when the rendering pipeline version
  // changed (task M1, @etn/markdown).
  sweepCommentHtml(config.dataDir, systemDb, logger);

  // Разово достроить материализованную проекцию задач в сетях, созданных до
  // 0.16.1 (задача 632eca85): задачи уже написаны, строк проекции ещё нет.
  sweepTaskProjection(config.dataDir, systemDb, logger);

  // Разово материализовать тень владельца для владений вложений, записанных в
  // неосновные слои до фикса f9e2a5ec (ошибка 30817bd2): без тени инверсия
  // ребра в родителе проходит под живым вложением, а merge оставляет владение
  // на мёртвом id.
  sweepAttachmentOwnerShadows(config.dataDir, systemDb, logger);

  const app = await createServer({ config, systemDb, logger });
  const fileLog = app.fileLog;

  await app.listen({ host: config.host, port: config.port });
  logger.info(
    `ETN server listening on ${config.tls !== null ? 'https' : 'http'}://${config.host}:${config.port}`,
  );
  // File journal: startup entry (INFO — only lands while logging is enabled,
  // task 1dd33e23 §3). Config fields are secret-free by design (TLS paths,
  // not contents; no keys are ever logged).
  fileLog.info('server', 'ETN server started', {
    version: SERVER_VERSION,
    platform: `${process.platform}/${process.arch}`,
    node: process.version,
    host: config.host,
    port: config.port,
    tls: config.tls !== null,
    mcp_enabled: config.mcp.enabled,
    log_level: config.logLevel,
    data_dir: config.dataDir,
  });

  // Dedicated MCP listener (05-mcp-server.md §2): when ETN_MCP_ENABLED=1 and
  // ETN_MCP_PORT is set, /mcp is additionally served on its own port so agent
  // traffic stays isolated from the REST API.
  const mcpListener: http.Server | null =
    config.mcp.enabled && config.mcp.port !== null
      ? http.createServer((req, res) => {
          void handleMcpNodeRequest(app.mcpHttp, req, res).catch((err: unknown) => {
            logger.error({ err }, 'mcp: dedicated listener failed');
            if (!res.headersSent) {
              res.writeHead(500, { 'content-type': 'application/json' });
            }
            res.end(
              JSON.stringify({ error: { code: 'INTERNAL', message: 'MCP endpoint failure' } }),
            );
          });
        })
      : null;
  if (mcpListener !== null) {
    mcpListener.listen(config.mcp.port as number, config.host, () => {
      logger.info(`ETN MCP endpoint listening on http://${config.host}:${config.mcp.port}/mcp`);
    });
  }

  // Фоновый чекпойнт WAL сетей и системной БД (ошибки dac92886, 49e05ea0;
  // задача 28c2a2f2): авто-чекпойнт SQLite — PASSIVE и не продвигается, пока
  // читатель держит снапшот, а `-wal` не усекается вовсе. Таймер `unref()`-нут
  // и работает между запросами (better-sqlite3 синхронный), интервал —
  // `ETN_WAL_CHECKPOINT_INTERVAL_MS`.
  const walCheckpoint: WalCheckpointScheduler | null =
    config.walCheckpoint.intervalMs > 0
      ? startWalCheckpointScheduler({ intervalMs: config.walCheckpoint.intervalMs, logger, systemDb })
      : null;
  if (walCheckpoint === null) {
    logger.info('WAL background checkpoint disabled (ETN_WAL_CHECKPOINT_INTERVAL_MS=0)');
  }

  // Проверка канала обновлений (задача 8264988a, требование d3ed341b): стартовая
  // проверка не ожидается — сервер уже слушает порт, недоступный фид не
  // задерживает и не роняет старт; далее — каждые
  // `ETN_UPDATE_CHECK_INTERVAL_HOURS` (12 по умолчанию). Таймер `unref()`-нут,
  // ошибки проверки остаются в кеше (`app.updateChecker`).
  const updateChecks = startUpdateCheckScheduler({
    checker: app.updateChecker,
    intervalMs: config.update.intervalMs,
    logger,
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down ETN server');
    fileLog.info('server', 'ETN server shutting down', { signal });
    updateChecks.stop();
    walCheckpoint?.stop();
    if (mcpListener !== null) {
      await new Promise<void>((resolve) => mcpListener.close(() => resolve()));
    }
    await app.close();
    // Записи — раньше всего остального: сначала дожидаемся слива очередей пула
    // (подтверждённые задачи не теряем), затем закрываем воркеры — их
    // writer-соединения не должны пережить остановку, иначе чекпойнт WAL
    // ниже не сможет усечь журнал.
    const drained = await drainWritePool();
    if (!drained.drained) {
      logger.warn({ ...drained }, "write pool: the queue did not drain within the allotted time");
    }
    await closeWritePool();
    // Читатели закрываются ДО чекпойнта: их снапшоты мешали бы усечь журнал.
    await closeReaderPool();
    // Чекпойнт всех БД и закрытие соединений сетей (ошибка dac92886): иначе
    // `-wal` остаётся «высокой водой», а `process.exit` не даёт SQLite
    // выполнить собственный чекпойнт при закрытии последнего соединения.
    // Системная БД чекпойнтится отдельно и после сетей — порядок остановки
    // этой задачей (28c2a2f2) не менялся.
    checkpointAndCloseAllNetworkDbs({ logger });
    systemDb.checkpointWal();
    systemDb.close();
    logger.info('ETN server stopped');
    fileLog.info('server', 'ETN server stopped');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

// Run when invoked directly as the process entry point.
if (isEntryPoint(process.argv[1], fileURLToPath(import.meta.url))) {
  startServer().catch((err) => {
    logger.fatal({ err }, err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
