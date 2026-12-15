/**
 * File-journal management routes (task 1dd33e23 §4, 03-server-api.md §16).
 *
 *   GET    /api/v1/system/logging            — flag state + retention + file list
 *   PUT    /api/v1/system/logging            — toggle the in-memory logging flag
 *   GET    /api/v1/system/logs/:filename     — download one journal file (text/plain)
 *   DELETE /api/v1/system/logs/:filename     — remove one file (current day: truncate)
 *   DELETE /api/v1/system/logs               — remove every file (current day: truncate)
 *
 * All routes are admin-only (`requireAdmin` — system-level, no network scope).
 * The `:filename` parameter must match `^server-\d{4}-\d{2}-\d{2}\.log$`
 * strictly, which rules out path traversal by construction.
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream } from 'node:fs';

import { EtnError, type SystemLoggingStatus } from '@etn/shared';

import { FileLog, RETENTION_DAYS } from '../log/file-log.js';
import { buildContentDisposition } from '../http/content-disposition.js';
import { sendSuccess } from '../http/responses.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Shared file journal (created once per server process in `createServer`). */
    fileLog: FileLog;
  }
}

/** Full status payload for `GET`/`PUT /system/logging`. */
function statusPayload(fileLog: FileLog): SystemLoggingStatus {
  return {
    enabled: fileLog.enabled,
    logDir: fileLog.dir,
    retentionDays: RETENTION_DAYS,
    files: fileLog.listFiles(),
  };
}

/** `/api/v1/system/logging*` + `/api/v1/system/logs*` route plugin (admin only). */
export const systemLoggingRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  const { requireAdmin } = app.accessControl;
  const fileLog = app.fileLog;

  app.get(
    '/system/logging',
    { preHandler: [app.authPreHandler, requireAdmin] },
    async (_req, reply) => {
      sendSuccess(reply, statusPayload(fileLog));
    },
  );

  app.put(
    '/system/logging',
    { preHandler: [app.authPreHandler, requireAdmin] },
    async (req: FastifyRequest, reply) => {
      const body = (req.body ?? {}) as { enabled?: unknown };
      if (typeof body.enabled !== 'boolean') {
        throw new EtnError(
          'VALIDATION_ERROR',
          "The enabled field is required and must be a boolean (true/false).",
          { field: 'enabled' },
          req.id,
        );
      }
      // The toggle itself is always journaled (with the acting admin) even
      // though WARN normally requires the flag — see FileLog.setEnabled.
      fileLog.setEnabled(body.enabled, req.auth?.user.username);
      sendSuccess(reply, statusPayload(fileLog));
    },
  );

  // Потоковая отдача журнала (ошибка 24d75c96): не читаем файл целиком в
  // память; `content-length` — из `stat`. Обработчик именован: сторож
  // `guard-file-streaming` привязан к обработчику маршрута, а не к файлу
  // (0.17.2, задача 0ba37e4d).
  const streamLogFile = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    const { filename } = req.params as { filename: string };
    if (!FileLog.isValidLogFilename(filename)) {
      throw new EtnError(
        'VALIDATION_ERROR',
        "The log file name must have the form server-YYYY-MM-DD.log.",
        { field: 'filename' },
        req.id,
      );
    }
    const file = fileLog.fileStat(filename);
    if (file === null) {
      throw new EtnError('NOT_FOUND', `Log file ${filename} not found.`, undefined, req.id);
    }
    return reply
      .header('content-type', 'text/plain; charset=utf-8')
      .header('content-length', String(file.size))
      .header('content-disposition', buildContentDisposition('attachment', filename))
      .send(createReadStream(file.filePath));
  };

  app.get(
    '/system/logs/:filename',
    { preHandler: [app.authPreHandler, requireAdmin] },
    streamLogFile,
  );

  app.delete(
    '/system/logs/:filename',
    { preHandler: [app.authPreHandler, requireAdmin] },
    async (req: FastifyRequest, reply) => {
      const { filename } = req.params as { filename: string };
      if (!FileLog.isValidLogFilename(filename)) {
        throw new EtnError(
          'VALIDATION_ERROR',
          "The log file name must have the form server-YYYY-MM-DD.log.",
          { field: 'filename' },
          req.id,
        );
      }
      const result = fileLog.deleteFile(filename, req.auth?.user.username);
      if (result === null) {
        throw new EtnError('NOT_FOUND', `Log file ${filename} not found.`, undefined, req.id);
      }
      reply.code(204).send();
    },
  );

  app.delete(
    '/system/logs',
    { preHandler: [app.authPreHandler, requireAdmin] },
    async (req: FastifyRequest, reply) => {
      fileLog.deleteAll(req.auth?.user.username);
      reply.code(204).send();
    },
  );
};
