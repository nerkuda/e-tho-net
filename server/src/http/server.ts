/**
 * Fastify server factory, plugins and system routes (task B7,
 * 03-server-api.md §1, §2, §16).
 *
 * {@link createServer} wires the shared dependencies (`systemDb`, `logger`,
 * `config`) onto a fresh Fastify instance, registers CORS and the WebSocket
 * plugin (routes added later in phase E), installs a single error handler that
 * emits the canonical `{ error: { code, message, details?, request_id? } }`
 * body, and exposes `/health` and `/version`. The instance is returned without
 * being started so callers (and tests) can register additional routes first.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { constants as zlibConstants } from 'node:zlib';

import { BASE_LAYER_ID, type HealthDbStatus } from '@etn/shared';

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import compressPlugin from '@fastify/compress';
import corsPlugin from '@fastify/cors';
import websocketPlugin from '@fastify/websocket';

import type { ServerConfig } from '../config.js';
import type { SystemDb } from '../db/system-db.js';
import type { Logger } from '../logger.js';
import { createAuthPreHandler, ensureAuthDecorator } from '../auth/auth-middleware.js';
import { createClientVersionGuard } from '../auth/client-version-guard.js';
import { AuthRateLimiter } from '../auth/rate-limiter.js';
import { createAccessControl } from '../auth/access-control.js';
import { NetworkMembersService } from '../domain/network-members-service.js';
import { PubSub } from '../realtime/pubsub.js';
import { startEventLogCleanup } from '../realtime/event-log-cleanup.js';
import { startAttachmentTokenCleanup } from '../domain/attachment-token-service.js';
import { EventLogRelay } from '../realtime/event-log-relay.js';
import { RealtimeGateway, type RealtimeGatewayOptions } from '../realtime/gateway.js';
import { createIdempotencyMiddleware, registerIdempotencyHooks } from './idempotency.js';
import { sendEtnError, sendNormalisedError } from './errors.js';
import { createMaintenanceGuard } from './maintenance-guard.js';
import { SERVER_UPDATING_MESSAGE, createMaintenanceService } from '../maintenance.js';
import { createUpdateChecker } from '../update/checker.js';
import {
  createUpdateApplyService,
  type UpdateApplyServiceOptions,
} from '../update/apply.js';
import { meRoutes } from '../routes/me.js';
import { languageRoutes } from '../routes/language.js';
import { systemUpdateRoutes } from '../routes/system-update.js';
import { createImportRoutes } from '../routes/import.js';
import { usersRoutes } from '../routes/users.js';
import { createUserFilesRoutes } from '../routes/user-files.js';
import { createNetworksRoutes } from '../routes/networks.js';
import { createInstructionsRoutes } from '../routes/instructions.js';
import { auditRoutes } from '../routes/audit.js';
import { createThoughtsRoutes } from '../routes/thoughts.js';
import { createLinksRoutes } from '../routes/links.js';
import { createStructuresRoutes } from '../routes/structures.js';
import { createChronicleRoutes } from '../routes/chronicle.js';
import { createPinsRoutes } from '../routes/pins.js';
import { createRemindersRoutes } from '../routes/reminders.js';
import { createTasksRoutes } from '../routes/tasks.js';
import { createTimelapseHistoryRoutes } from '../routes/timelapse-history.js';
import { createTimelapseDiaryRoutes } from '../routes/timelapse-diary.js';
import { createTypesRoutes } from '../routes/types.js';
import { createThoughtTypeViewsRoutes } from '../routes/thought-type-views.js';
import { createThoughtCustomViewsRoutes } from '../routes/thought-custom-views.js';
import { createPropertiesRoutes } from '../routes/properties.js';
import { createPropertiesRegistryRoutes } from '../routes/properties-registry.js';
import { createCommentsRoutes } from '../routes/comments.js';
import { createAttachmentsRoutes } from '../routes/attachments.js';
import { createLocksRoutes } from '../routes/locks.js';
import { createSearchRoutes } from '../routes/search.js';
import { createTrashRoutes } from '../routes/trash.js';
import { createActivityRoutes } from '../routes/activity.js';
import { createPublicationsRoutes } from '../routes/publications.js';
import { createLayersRoutes } from '../routes/layers.js';
import { createAdminNetworksRoutes } from '../routes/admin-networks.js';
import { createStatisticsRoutes } from '../routes/statistics.js';
import { systemLoggingRoutes } from '../routes/system-logging.js';
import { FileLog, type FileLogLevel } from '../log/file-log.js';
import { startEventLoopMonitor } from '../log/event-loop-monitor.js';
import { resolveRequestLayer, type RouteDeps } from '../routes/helpers.js';
import { emitDomainEvent } from '../realtime/emit.js';
import { NetworkServiceImpl } from '../domain/network-service.js';
import { createApiKeyAuthProvider } from '../mcp/auth.js';
import { createMcpHttpEndpoint } from '../mcp/http.js';
import { systemDbPath } from '../paths.js';
import { createDbHealthCheck } from '../db/db-health.js';
import {
  HEALTH_STARTED_AT,
  HEALTH_RESPONSE,
  SERVER_VERSION,
  buildVersionPayload,
} from '../version.js';

/** Interval between rate-limiter cleanup sweeps (06-auth.md §9), in milliseconds. */
const RATE_LIMITER_CLEANUP_MS = 60_000;

/**
 * Проверка БД для `GET /api/v1/health` (задача 0178253c): `ok` — лёгкое
 * чтение через reader pool прошло, `error` — нет. Дефолт — кешированная
 * проверка системной БД (`createDbHealthCheck`), но чистая функция-зависимость
 * позволяет тестам подменить источник.
 */
export type DbHealthCheck = () => Promise<HealthDbStatus>;

/** Dependencies injected into {@link createServer}. */
export interface ServerDeps {
  /** Validated server configuration (env-driven). */
  config: ServerConfig;
  /** Open `_system.db` accessor. */
  systemDb: SystemDb;
  /** Application logger (pino). */
  logger: Logger;
  /** Optional WebSocket gateway tuning (mainly for tests). */
  realtimeOptions?: Partial<RealtimeGatewayOptions>;
  /**
   * Настройки задания обновления сервера (задача 0a27a63b; тесты подменяют
   * HTTP-клиент и процесс установщика, чтобы не запускать настоящий exe, и
   * версию сервера для восстановления итога задания).
   */
  updateApplyOptions?: Pick<UpdateApplyServiceOptions, 'runnerOptions' | 'now' | 'serverVersion'>;
  /**
   * Проверка БД для `/health` (задача 0178253c). По умолчанию — лёгкое чтение
   * системной БД через процессный reader-пул с кешем 1.5 с. Тесты подменяют
   * пробу: их системная БД — `:memory:`, которую вторым соединением не
   * открыть; реальный путь проверяется в `health-db.test.ts`.
   */
  dbHealth?: DbHealthCheck;
}

/** Name of the reply header carrying the correlation id for every request. */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Порог сжатия ответа в байтах (задача ad25a8b4, ADR `3d8f580c`): ответы
 * короче порога не сжимаются — заголовок `content-encoding` и работа кодека
 * дороже выигрыша.
 */
export const HTTP_COMPRESSION_THRESHOLD_BYTES = 1024;

/**
 * Уровень gzip для ответов (задача ad25a8b4): замер представительного снимка
 * 30k/300k — уровень 5 даёт +1,3 % объёма к уровню 6 при ~40 % экономии
 * времени сжатия.
 */
export const HTTP_GZIP_LEVEL = 5;

/**
 * Качество brotli для ответов (задача ad25a8b4): 4 — рекомендуемый компромисс
 * (быстрее gzip-6 и на ~24 % меньше на представительном снимке).
 */
export const HTTP_BROTLI_QUALITY = 4;

/**
 * Resolve the request id for correlation/logging. Prefers the client-supplied
 * `Client-Request-Id` (which also drives idempotency, task B11); falls back to
 * a freshly generated UUID so every request has a stable handle.
 */
export function resolveRequestId(req: FastifyRequest): string {
  const headerValue = req.headers['client-request-id'];
  if (typeof headerValue === 'string' && headerValue.length > 0) {
    return headerValue;
  }
  return randomUUID();
}

/**
 * Build a Fastify instance with plugins, error handler and system routes.
 *
 * TLS is enabled when `config.tls` is set (both `ETN_TLS_CERT`/`ETN_TLS_KEY`
 * resolved by `config.ts`); the certificate files are read here, not in
 * `config.ts`, so configuration validation stays free of filesystem side
 * effects.
 *
 * @returns an un-started Fastify instance; call `.listen()` (or pass to the
 *   entry point) to bind.
 */
export async function createServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { config, systemDb, logger } = deps;

  const httpsOptions =
    config.tls !== null
      ? {
          https: {
            cert: readFileSync(config.tls.cert),
            key: readFileSync(config.tls.key),
          },
        }
      : {};

  // --- File journal (task 1dd33e23, spec: подсистема «Логирование») --------
  // Plain-text daily journal under <dataDir>/logs/: ERROR entries are always
  // written, other levels only while the in-memory flag is on (off at every
  // start). Deliberately separate from the stdout pino logger.
  const fileLog = new FileLog(config.dataDir);

  const app = Fastify({
    logger: false, // we use the injected pino logger explicitly
    trustProxy: true,
    ...httpsOptions,
  });

  app.decorate('fileLog', fileLog);
  // better-sqlite3 is synchronous — a blocked loop is the prime suspect for
  // the intermittent client freezes; sample it and WARN past 100 ms.
  const stopLagMonitor = startEventLoopMonitor(fileLog);
  app.addHook('onClose', () => stopLagMonitor());

  // --- Error handler (03-server-api.md §2) ---------------------------------
  // Registered before any plugin/route so encapsulated child contexts inherit
  // the canonical { error: { code, message, details?, request_id? } } shape.
  app.setErrorHandler((err, req, reply) => {
    sendNormalisedError(err, req, reply, logger);
  });

  // Correlation id on every request: surface it back via X-Request-Id so
  // clients/logs can tie a response to its origin. The same hook stamps the
  // file-journal start time used by the onResponse access entry below.
  app.decorateRequest('fileLogStart', 0);
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    req.fileLogStart = performance.now();
    const requestId = resolveRequestId(req);
    req.id = requestId;
    reply.header(REQUEST_ID_HEADER, requestId);
  });

  // --- Защита от гонки wrapThenable при потоковом теле ответа ----------------
  // Fastify v4 (`wrapThenable.js`) повторно зовёт `reply.send(undefined)`,
  // если async-хендлер уже вызвал `reply.send()` и резолвился с `undefined`
  // раньше, чем ответ закончен. Строковое тело `onSendEnd` записывает и
  // закрывает синхронно, а потоковое (сжатие `@fastify/compress`, файловые
  // отдачи) — нет: `reply.sent`/`raw.headersSent` ещё ложны, и второй send
  // затирает тело (`content-length: 0`) — грабля 4f9ebe66. Обёртка гасит
  // ровно хвостовой повторный `send(undefined)` после уже начатой отправки:
  // первый `send(undefined)` (204/304) и возврат значения проходят как есть.
  app.addHook('onRequest', async (_req: FastifyRequest, reply: FastifyReply) => {
    const send = reply.send.bind(reply);
    let dispatched = false;
    reply.send = ((payload?: unknown) => {
      if (dispatched && payload === undefined) {
        return reply;
      }
      dispatched = true;
      return send(payload);
    }) as typeof reply.send;
  });

  // Structured access log. `req.id` is the correlation id assigned above.
  app.addHook('onResponse', async (req: FastifyRequest, reply: FastifyReply) => {
    logger.info(
      {
        method: req.method,
        url: req.url,
        status: reply.statusCode,
        request_id: req.id,
      },
      'request completed',
    );
    logRequestToJournal(fileLog, req, reply);
  });

  // --- Layer echo (task S7, 13-layers.md §7.1) ------------------------------
  // Every successful mutating REST response of a network carries the session's
  // current layer: `meta.layer: { id, title }` in JSON bodies, and the
  // `X-Etn-Layer`/`X-Etn-Layer-Title` headers on bodiless 204 replies. The
  // hidden per-session default is dangerous exactly because a restarted
  // client could write into the wrong layer — the echo makes it discoverable
  // immediately. Registered before any route so it applies to all of them.
  registerLayerEchoHook(app, config.dataDir);

  // --- Maintenance state and REST gate (задача 2f599b67, требование 20be64a8) ---
  // Состояние обслуживания живёт в памяти процесса и после старта всегда
  // `idle` (сущность aa55d459); сервис декорируется на приложение — задание
  // обновления (`0a27a63b`) вызовет `app.maintenance.beginUpdating(...)` перед
  // запуском установщика.
  // Сам гейт (`onRequest`) регистрируется НИЖЕ, после плагина CORS: иначе 503
  // уходил без `access-control-allow-origin` (замечание приёмки 2f599b67), и
  // браузерный клиент видел сетевую ошибку вместо причины. Приоритет 503 над
  // 426/401 сохраняется: гейт по-прежнему onRequest, а версия клиента
  // проверяется позже в preHandler.
  // Гейтвей создаётся позже (после WS-плагина); до этого сокетов нет, и
  // замыкание `announce` читает переменную на момент вызова.
  let realtimeGatewayForClose: RealtimeGateway | null = null;
  const maintenance = createMaintenanceService({
    announce: async (frame) => {
      await realtimeGatewayForClose?.announceMaintenance(frame);
    },
  });
  app.decorate('maintenance', maintenance);
  const maintenanceGuard = createMaintenanceGuard({ getState: () => maintenance.getState() });

  // --- Проверка канала обновлений и кеш версий (задача 8264988a) ------------
  // Сервис только держит кеш и умеет `checkNow()`; фоновая проверка (старт и
  // каждые `ETN_UPDATE_CHECK_INTERVAL_HOURS`) запускается в `index.ts`, а
  // admin-эндпоинты `GET/POST /system/update*` — задача 0a27a63b.
  app.decorate(
    'updateChecker',
    createUpdateChecker({
      feedUrl: config.update.feedUrl,
      channel: config.update.channel,
      currentVersion: SERVER_VERSION,
      deployment: config.deployment,
      logger,
    }),
  );

  // --- Задание обновления сервера (задача 0a27a63b) ------------------------
  // Прогресс — в системной БД (`update_jobs`); создание сервиса — точка
  // «старта процесса»: установщик убивает сервер до записи итога, поэтому
  // незавершённое задание завершается здесь — `done`, если запущенная версия
  // достигла `target_version`, иначе `failed`; возобновления нет (сущность
  // 1f39811c). Runner установщика создаётся здесь же; тесты подменяют его
  // HTTP-клиент и процесс через `updateApplyOptions`.
  app.decorate(
    'updateApply',
    createUpdateApplyService({
      systemDb,
      deployment: config.deployment,
      maintenance,
      getCache: () => app.updateChecker.getCache(),
      logger,
      ...deps.updateApplyOptions,
    }),
  );

  // --- Plugins -------------------------------------------------------------
  await app.register(corsPlugin, {
    origin: true, // reflect request origin; credentials not used (bearer keys)
  });

  // --- Сжатие ответов (задача ad25a8b4, ADR `3d8f580c`) --------------------
  // gzip/br по `Accept-Encoding` через `@fastify/compress`: плагин сам
  // разбирает q-веса (`@fastify/accept-negotiator`), ставит `Vary:
  // accept-encoding`, снимает `content-length` и сжимает потоком (zlib в
  // libuv-пуле, событийный цикл не блокируется). Типы ответов — по
  // умолчанию плагина: текст/JSON/XML сжимаются, `text/event-stream` и
  // уже сжатые типы (zip, изображения, pdf — по `mime-db`) пропускаются;
  // бинарные отдачи файлов отключают сжатие у себя (`compress: false`).
  // Регистрация ДО маршрутов: плагин вешает `onSend` на каждый маршрут
  // через собственный `onRoute`-хук. Глобальный `onSend`-хук эха слоя
  // выполняется раньше маршрутного (Fastify склеивает хуки инстанса и
  // маршрута в этом порядке), поэтому `meta.layer` попадает в тело до сжатия.
  await app.register(compressPlugin, {
    global: true,
    encodings: ['br', 'gzip', 'identity'],
    threshold: HTTP_COMPRESSION_THRESHOLD_BYTES,
    zlibOptions: { level: HTTP_GZIP_LEVEL },
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: HTTP_BROTLI_QUALITY } },
  });

  // Гейт обслуживания — ПОСЛЕ CORS (замечание приёмки 2f599b67): 503 обязан
  // нести `access-control-allow-origin`, иначе браузерный клиент не увидит
  // причину отказа. Порядок хуков — порядок регистрации: CORS успевает
  // проставить заголовки, затем гейт отправляет 503. Приоритет 503 над 426/401
  // не меняется: оба гейта смотрят onRequest/preHandler.
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const rejection = maintenanceGuard(req);
    if (rejection === null) {
      return;
    }
    reply.header('retry-after', String(rejection.retry_after));
    sendEtnError(reply, 'SERVER_UPDATING', SERVER_UPDATING_MESSAGE, rejection, req.id);
  });
  // Realtime gateway instance is created after the WS plugin (it needs the
  // plugin's routes context); the hook closure reads it lazily. The variable
  // itself is declared above — the maintenance announcer needs it too.
  // Planned-shutdown close frame (defect de34b35b): `@fastify/websocket` adds
  // its own `preClose` on registration and runs FIRST when it was registered
  // earlier — it would drop sockets with 1005, hiding the reason from the
  // client. Registering our hook BEFORE the plugin makes it run first and send
  // 1001 `server shutdown`, waiting briefly for the close handshake.
  app.addHook('preClose', async () => {
    await realtimeGatewayForClose?.closeAllGracefully();
  });
  // WebSocket plugin: registered now so phase E can attach routes; no routes yet.
  await app.register(websocketPlugin);

  // --- Auth infrastructure (task B8) ---------------------------------------
  ensureAuthDecorator(app);
  const rateLimiter = new AuthRateLimiter();
  app.decorate('rateLimiter', rateLimiter);
  // Версия desktop-клиента проверяется на изменяющих запросах (задача
  // c3f33e6a). Источник диапазона — тот же `config.clientChannel`, из которого
  // собран `GET /version`: второго диапазона в проекте нет (ADR 6ded6a87).
  app.decorate(
    'authPreHandler',
    createAuthPreHandler({
      systemDb,
      rateLimiter,
      logger,
      clientVersionGuard: createClientVersionGuard({
        clientChannel: config.clientChannel,
        serverVersion: SERVER_VERSION,
      }),
    }),
  );
  // Periodic eviction of expired failure/ban entries.
  const cleanupTimer = setInterval(() => rateLimiter.cleanup(), RATE_LIMITER_CLEANUP_MS);
  cleanupTimer.unref?.();
  app.addHook('onClose', () => clearInterval(cleanupTimer));

  // --- Access control (task B9) --------------------------------------------
  const members = new NetworkMembersService(systemDb);
  app.decorate('members', members);
  app.decorate('accessControl', createAccessControl(members));

  // --- Real-time pub/sub (task B10) ----------------------------------------
  const pubsub = new PubSub();
  app.decorate('pubsub', pubsub);

  // --- Real-time WebSocket gateway + event-log retention (tasks E1–E6) ------
  const gateway = new RealtimeGateway({
    systemDb,
    pubsub,
    dataDir: config.dataDir,
    logger,
    options: deps.realtimeOptions,
    fileLog,
    // Новые сокеты в период обслуживания не принимаются: сервер закроет их
    // кодом 1012, чтобы клиент остался в режиме «сервер обновляется» и не
    // принял скорую остановку службы за сетевую аварию (требование 20be64a8:
    // установленный WebSocket — признак, что обслуживание закончилось).
    isServerUpdating: () => maintenance.getState().state === 'updating',
  });
  gateway.register(app);
  realtimeGatewayForClose = gateway;
  // Task S9 (13-layers.md §12): routes/layers.ts pushes forced-resync control
  // frames after a session's layer changes server-side.
  app.decorate('realtimeGateway', gateway);
  const stopEventLogCleanup = startEventLogCleanup(systemDb, logger);
  app.addHook('onClose', () => stopEventLogCleanup());
  // Retention of the attachment action tokens (0.17.2, task 0ba37e4d): rows
  // live 24 h past expiry and are swept by the same shape of job — the token
  // table is not pruned on issue, so `expired_token`/`token_exhausted` stay
  // distinguishable in the rejection matrix (revision 2026-12-15).
  const stopAttachmentTokenCleanup = startAttachmentTokenCleanup(systemDb, logger);
  app.addHook('onClose', () => stopAttachmentTokenCleanup());

  // --- Event-log relay (04-realtime.md §5) ----------------------------------
  // The broker is in-memory, so events written by a foreign process (the stdio
  // MCP CLI) never reach the gateway on their own. The relay polls the log and
  // broadcasts them, bounded by pollIntervalMs; own writes are tracked via the
  // broker subscription and never re-broadcast.
  const eventLogRelay = new EventLogRelay({ systemDb, pubsub, logger });
  eventLogRelay.start();
  app.addHook('onClose', () => eventLogRelay.stop());

  // --- Idempotency (task B11) ----------------------------------------------
  app.decorateRequest('idempotency', null);
  app.decorate('idempotency', createIdempotencyMiddleware(systemDb, logger));
  registerIdempotencyHooks(app, systemDb, logger);

  // --- Shared dependencies for routes (tasks B12+) -------------------------
  app.decorate('systemDb', systemDb);
  app.decorate('appLogger', logger);
  // Absolute ETN data directory — needed by system-level routes that have to
  // walk per-network databases (e.g. the authorship guard on DELETE /admin/users).
  app.decorate('dataDir', config.dataDir);

  // --- Route plugins (tasks B12+) ------------------------------------------
  await app.register(meRoutes, { prefix: '/api/v1' });
  await app.register(languageRoutes, { prefix: '/api/v1' });
  await app.register(usersRoutes, { prefix: '/api/v1' });
  // NetworkService: directory + data.db + HOME seeding (task C10). One
  // instance is shared between the regular routes, the admin routes and the
  // MCP facade (task ba024a45 / 0.7.2) so an agent and a human act through
  // the same code path.
  const networkService = new NetworkServiceImpl(systemDb, config.dataDir, logger);
  await app.register(createNetworksRoutes(networkService), { prefix: '/api/v1' });
  await app.register(auditRoutes, { prefix: '/api/v1' });
  // Admin network routes (task D7, 03-server-api.md §4.2).
  await app.register(createAdminNetworksRoutes(networkService), { prefix: '/api/v1' });

  // Real-time event emission for phase-D routes (task E3): derive the actor
  // from the request auth context and publish catalogue-typed events.
  const routeDeps: RouteDeps = {
    dataDir: config.dataDir,
    emit: (req, networkId, type, data, options) => {
      const auth = req.auth;
      emitDomainEvent(
        { systemDb, pubsub },
        networkId,
        type,
        data,
        { user_id: auth?.user.id ?? '', client_id: auth?.clientId ?? null },
        {
          ...(options?.audience !== undefined ? { audience: options.audience } : {}),
          meta: { request_id: req.id },
          // Task S9, 13-layers.md §12: tag the event with the write's layer so
          // the gateway/changes.list can compute per-subscriber visibility.
          // `req.layerEcho` is already memoised by the route's
          // `openRouteNetworkDb` call before it emits. Task S8: the merge
          // route attributes its `layer.merged` event to the merge target
          // explicitly — the acting session may sit anywhere.
          layerId: options?.layerId ?? req.layerEcho?.id ?? BASE_LAYER_ID,
        },
      );
    },
  };

  // Thought routes (task D1): CRUD, focus, neighbours, batch, resolve,
  // mentions, focus preferences/order (03-server-api.md §6).
  await app.register(createThoughtsRoutes(routeDeps), { prefix: '/api/v1' });

  // REST-аналог витрины инструкций (ADR 8c93f03a, веха 7 версии 0.8.2):
  // паритет с `etn.instructions` через общий доменный сервис.
  await app.register(createInstructionsRoutes(routeDeps), { prefix: '/api/v1' });

  // Link routes (task D2): CRUD + grouped editor listing (03-server-api.md §7).
  await app.register(createLinksRoutes(routeDeps), { prefix: '/api/v1' });

  // Structures-view routes (L15): filter query, hierarchy expansion and saved
  // filters (03-server-api.md §6.10, §6.11, §18).
  await app.register(createStructuresRoutes(routeDeps), { prefix: '/api/v1' });

  // Chronicle-view routes (L20): two-phase chronological-comment query
  // (03-server-api.md §20).
  await app.register(createChronicleRoutes(routeDeps), { prefix: '/api/v1' });

  // Pinned-thoughts routes (L18): per-user ordered list (03-server-api.md §19).
  await app.register(createPinsRoutes(routeDeps), { prefix: '/api/v1' });

  // Напоминания (0.16.1, задача b47f1fd2; операции ae19b1bf/500d1b3d):
  // per-user CRUD, раскрытие повторов на период, snooze/dismiss вхождения.
  await app.register(createRemindersRoutes(routeDeps), { prefix: '/api/v1' });

  // Задачи (0.16.1, задача 632eca85; операции e6d65f51/de4cee18): выборка из
  // материализованной проекции и правка строк источников.
  await app.register(createTasksRoutes(routeDeps), { prefix: '/api/v1' });

  // Метаданные истории таймлапса (0.18.1, задача 3ebe4827; операция 31f2bcdc):
  // снимок всей истории сети в слое сессии, кэш view-result-cache + ETag/304,
  // тяжёлое чтение через reader-пул, сжатие — глобальное.
  await app.register(createTimelapseHistoryRoutes(routeDeps), { prefix: '/api/v1' });

  // Дневниковые подписи таймлапса (0.18.1, волна 19, задача bf964f1d):
  // коллекция подписей хронологических записей сети в слое сессии, кэш
  // view-result-cache + ETag/304, тяжёлое чтение через reader-пул.
  await app.register(createTimelapseDiaryRoutes(routeDeps), { prefix: '/api/v1' });

  // Type routes (task D3): thought/link types + type_properties (03-server-api.md §8).
  await app.register(createTypesRoutes(routeDeps), { prefix: '/api/v1' });

  // Thought-type views (задача 65de7eaa): CRUD отборов типов мыслей +
  // POST /thoughts/{id}/views/{view}/run + события thought-type-view.*
  // (03-server-api.md §8a, контракт c643fd7b).
  await app.register(createThoughtTypeViewsRoutes(routeDeps), { prefix: '/api/v1' });

  // Thought-custom views (0.14.1, задача a28d444b): CRUD внетиповых отборов
  // мысли + события thought-custom-view.* (операции 5e55b7bb/5d447380).
  await app.register(createThoughtCustomViewsRoutes(routeDeps), { prefix: '/api/v1' });

  // Property-value routes (task D4): per-thought/per-link values by key (03-server-api.md §9).
  await app.register(createPropertiesRoutes(routeDeps), { prefix: '/api/v1' });

  // Property-registry routes (task 75404197): CRUD + usage of the network's
  // property dictionary (`properties` table). Lives next to property-value
  // routes; the registry is the single source of a property's nature
  // (03-server-api.md §8a).
  await app.register(createPropertiesRegistryRoutes(routeDeps), { prefix: '/api/v1' });

  // Comment and attachment routes (task D5, 03-server-api.md §10–11).
  await app.register(createCommentsRoutes(routeDeps), { prefix: '/api/v1' });
  await app.register(createAttachmentsRoutes(routeDeps), { prefix: '/api/v1' });

  // Файлы пользователя серверного уровня (0.16.1, задача 8e007e63): фоновая
  // картинка карты — `user_files` в _system.db и `/users/me/wallpaper`
  // (операция 31ef478a, ADR a5888535). Вне сетей, real-time-событий нет.
  await app.register(createUserFilesRoutes(routeDeps), { prefix: '/api/v1' });

  // Object-lock routes (task 2031df5e, 03-server-api.md §13c):
  // acquire/release/clear/list поверх таблицы object_locks.
  await app.register(createLocksRoutes(routeDeps), { prefix: '/api/v1' });

  // Publication & shelf routes (задача c59ce742, 0.11.1): карточки каталога
  // «Публикации» — CRUD, жизненный цикл, порядок, исключения, пересборка,
  // сборка, кандидаты, использование мысли и полки библиотеки.
  await app.register(createPublicationsRoutes(routeDeps), { prefix: '/api/v1' });

  // Activity-log routes (task f2eca5a4, 03-server-api.md §13d):
  // GET /activity — лента журнала с фильтрами и пагинацией.
  await app.register(createActivityRoutes(routeDeps), { prefix: '/api/v1' });

  // Search, export and job routes (task D6, 03-server-api.md §12, §14).
  await app.register(createSearchRoutes(routeDeps), { prefix: '/api/v1' });

  // Trash routes (task S13, 03-server-api.md §14b).
  await app.register(createTrashRoutes(routeDeps), { prefix: '/api/v1' });

  // Change-layer routes (task S7, 03-server-api.md §5a): list/create/rename/
  // delete layers and switch the session's current layer.
  await app.register(createLayersRoutes(routeDeps), { prefix: '/api/v1' });

  // Статистика мыслесети (задача c69b078d, 0.9.1): сводка по всей сети —
  // сумма по всем слоям (`GET /networks/:id/statistics`).
  await app.register(createStatisticsRoutes(routeDeps), { prefix: '/api/v1' });

  // Import routes (phase P, P4): preview + commit a `.etnx` archive.
  await app.register(createImportRoutes(routeDeps), { prefix: '/api/v1' });

  // --- System routes (03-server-api.md §16) --------------------------------
  // `GET /health` (операция ae4ae06f, требование 0a79d9de, задача 0178253c):
  // 200 `{status:"ok", version, uptime, db:"ok"}`, пока лёгкое чтение БД через
  // reader pool проходит. Сбой чтения — 503 `{status:"error", …, db:"error"}`:
  // установщик обновления (`bb063ac3`) разбирает тело, а не только код, и по
  // `db:"error"` уходит в откат. Проверка кешируется на 1.5 с, поэтому
  // частый опрос не бьёт БД. Гейт обслуживания (2f599b67) блокирует только
  // изменяющие запросы — health в обслуживании остаётся 200.
  const dbHealth: DbHealthCheck =
    deps.dbHealth ?? createDbHealthCheck({ dbPath: systemDbPath(config.dataDir) });
  app.get('/api/v1/health', async (_req, reply) => {
    const db = await dbHealth();
    const uptime = Math.round(process.uptime() * 1000) / 1000;
    if (db !== 'ok') {
      reply.code(503);
      return { ...HEALTH_RESPONSE, status: 'error', db, uptime };
    }
    return { ...HEALTH_RESPONSE, db, uptime };
  });

  // Нормативный контракт версии и канала обновления клиента (сущность
  // «Ответ GET /version», задача 89a6ea40). Поля неизменны в течение жизни
  // процесса: `loadConfig` вывел их из версии сервера и провалидировал
  // override на старте. Публичный, всегда 200 — в том числе в обслуживании.
  const versionPayload = buildVersionPayload(config.clientChannel);
  app.get('/api/v1/version', async () => versionPayload);

  // File-journal management (task 1dd33e23 §4): admin-only status/toggle and
  // per-file download/delete endpoints.
  await app.register(systemLoggingRoutes, { prefix: '/api/v1' });

  // Admin-эндпоинты обновления сервера (задача 0a27a63b): статус кеша
  // (841a2515), принудительная проверка (5b9b064c), создание задания
  // (8a2972c2) и прогресс (3bc8a9c3). Все — только администратору.
  await app.register(systemUpdateRoutes, { prefix: '/api/v1' });

  // --- MCP StreamableHTTP endpoint (phase F, 05-mcp-server.md §2) -----------
  // Mounted when ETN_MCP_ENABLED=1; agents authenticate with the same
  // API-keys as REST (Bearer). With ETN_MCP_PORT set, the entry point
  // additionally serves the endpoint on a dedicated listener (see index.ts).
  // The idle session TTL comes from ETN_MCP_SESSION_IDLE_TTL_MS (24 h default).
  if (config.mcp.enabled) {
    const mcpHttp = createMcpHttpEndpoint(
      {
        systemDb,
        dataDir: config.dataDir,
        pubsub,
        authProvider: createApiKeyAuthProvider(systemDb),
        logger,
        networkService,
        fileLog,
        // Диспетчер MCP проверяет обслуживание сам (требование f84db18e):
        // `/mcp` не перехватывается общим REST-503.
        maintenance: () => maintenance.getState(),
        // Публичный адрес готовых команд обмена файлами (задача df30be9e):
        // единственный источник — `ETN_PUBLIC_BASE_URL`; из запроса адрес не
        // берётся (сценарий `d5993dac`).
        publicBaseUrl: config.publicBaseUrl,
        // Граница чтения `etnx_file` (ошибка f4895fc1, 0.17.3): та же
        // настройка конфига, что и у stdio-транспорта.
        allowExternalImportPaths: config.allowExternalImportPaths === true,
        // Граница записи `destination.etnx_file` (ошибка 7fe66e8e, 0.17.3):
        // та же настройка конфига, что и у stdio-транспорта.
        allowExternalExportPaths: config.allowExternalExportPaths === true,
      },
      { sessionIdleTtlMs: config.mcp.sessionIdleTtlMs },
    );
    await mcpHttp.register(app);
    app.decorate('mcpHttp', mcpHttp);
    app.addHook('onClose', () => mcpHttp.close());
    logger.info(
      { sessionIdleTtlMs: config.mcp.sessionIdleTtlMs },
      'MCP endpoint enabled: /mcp (StreamableHTTP)',
    );
  }

  return app;
}

/** Process start timestamp, frozen at module load for `uptime` reporting. */
export { HEALTH_STARTED_AT };

/** Health response skeleton (uptime filled in per-request). */
export { HEALTH_RESPONSE };

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * `performance.now()` stamped by the onRequest hook — the basis of the
     * file-journal request duration (task 1dd33e23 §3). `0` until stamped.
     */
    fileLogStart: number;
  }
}

/** REST request duration past which the journal entry becomes a slow WARN. */
const SLOW_REQUEST_MS = 1_000;

/**
 * One file-journal entry per completed request (task 1dd33e23 §3):
 * method, path, status, duration, request_id, client_id. Levels — 5xx ERROR
 * (always, even with the flag off), slow (>1 s) WARN, 4xx WARN, else INFO;
 * non-ERROR levels only land while logging is enabled (`FileLog.log` filters).
 */
function logRequestToJournal(
  fileLog: FileLog,
  req: FastifyRequest,
  reply: FastifyReply,
): void {
  const status = reply.statusCode;
  const startedAt = req.fileLogStart > 0 ? req.fileLogStart : performance.now();
  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  const slow = durationMs >= SLOW_REQUEST_MS;
  const level: FileLogLevel = status >= 500 ? 'ERROR' : slow || status >= 400 ? 'WARN' : 'INFO';
  fileLog.log(
    level,
    'http',
    slow ? 'slow request completed' : 'request completed',
    {
      method: req.method,
      path: (req.url ?? '').split('?')[0] ?? '',
      status,
      duration_ms: durationMs,
      request_id: req.id,
      client_id: req.auth?.clientId ?? null,
      ...(slow ? { slow: true } : {}),
    },
  );
}

/** Response header carrying the echoed layer id (13-layers.md §7.1, task S7). */
export const LAYER_ECHO_HEADER = 'x-etn-layer';

/** Response header carrying the echoed layer title (pairs with the id one). */
export const LAYER_ECHO_TITLE_HEADER = 'x-etn-layer-title';

/** Mutating HTTP methods whose network responses echo the session layer. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Matches `/api/v1/networks/<uuid>` and captures the network id. */
const NETWORK_URL_RE = /^\/api\/v1\/networks\/([^/?#]+)/;

/** The base-layer echo used when no session default can be resolved. */
const BASE_ECHO = { id: BASE_LAYER_ID, title: 'Основа' } as const;

/**
 * onSend hook implementing the layer echo (13-layers.md §7.1, task S7): every
 * successful mutating response under `/api/v1/networks…` carries the
 * session's current layer — `meta.layer: { id, title }` merged into JSON
 * bodies, and the {@link LAYER_ECHO_HEADER}/{@link LAYER_ECHO_TITLE_HEADER}
 * headers on bodiless 204 replies (a 204 has no meta to extend; the headers
 * are the additive way to keep the DELETE contract unchanged). Responses to
 * reads carry no layer echo by design (§7.1) — the read is already implicitly bound
 * to the session layer.
 */
/**
 * onSend hook implementing the layer echo (13-layers.md §7.1, task S7): every
 * successful mutating response under `/api/v1/networks…` carries the
 * session's current layer — `meta.layer: { id, title }` merged into JSON
 * bodies, and the {@link LAYER_ECHO_HEADER}/{@link LAYER_ECHO_TITLE_HEADER}
 * headers on bodiless 204 replies (a 204 has no meta to extend; the headers
 * are the additive way to keep the DELETE contract unchanged). Responses to
 * reads carry no layer echo by design (§7.1) — the read is already implicitly bound
 * to the session layer.
 *
 * Deliberately a **synchronous done-style** hook: an extra async onSend hook
 * adds a microtask hop to the send chain and changes the outcome of Fastify's
 * `wrapThenable` race (an async handler that already called `reply.send` and
 * resolves before the headers are flushed triggers a duplicate
 * `reply.send(undefined)`, ERR_HTTP_HEADERS_SENT). The session-layer lookup is
 * synchronous anyway (better-sqlite3), so no await is needed.
 */
function registerLayerEchoHook(app: FastifyInstance, dataDir: string): void {
  app.addHook(
    'onSend',
    (req: FastifyRequest, reply: FastifyReply, payload: unknown, done: (err?: Error | null, res?: unknown) => void) => {
      if (!MUTATING_METHODS.has(req.method)) {
        done();
        return;
      }
      const status = reply.statusCode;
      if (status < 200 || status >= 300) {
        done();
        return;
      }
      const path = (req.url ?? '').split('?')[0] ?? '';
      if (!path.startsWith('/api/v1/networks')) {
        done();
        return;
      }

      const match = NETWORK_URL_RE.exec(path);
      let layer = req.layerEcho ?? BASE_ECHO;
      if (match !== null && req.layerEcho === undefined && req.auth !== null) {
        // The handler never opened the network db (e.g. member/preference
        // routes): resolve the session default now — access was already
        // checked by the route, the status is a success. Any failure degrades
        // to the base echo instead of failing an otherwise-successful response.
        try {
          layer = resolveRequestLayer(dataDir, req, match[1] as string);
        } catch {
          layer = BASE_ECHO;
        }
      }

      // JSON bodies get meta.layer; everything else (204 empty, buffers,
      // streams, non-JSON strings) gets the header pair. Header values must be
      // ASCII, so the title is percent-encoded there (decodeURIComponent on
      // the client).
      if (typeof payload === 'string' && payload.startsWith('{')) {
        const contentType = reply.getHeader('content-type');
        if (typeof contentType === 'string' && contentType.includes('application/json')) {
          try {
            const body = JSON.parse(payload) as { meta?: Record<string, unknown> } | null;
            if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
              body.meta = { ...(body.meta ?? {}), layer };
              done(null, JSON.stringify(body));
              return;
            }
          } catch {
            // malformed body string — fall through to the header fallback
          }
        }
      }
      reply.header(LAYER_ECHO_HEADER, layer.id);
      reply.header(LAYER_ECHO_TITLE_HEADER, encodeURIComponent(layer.title));
      done();
    },
  );
}
