/**
 * Import routes (phase P, task P4; docs/02-data-model.md §9).
 *
 *   POST /networks/:networkId/import/preview — read-only manifest summary
 *   POST /networks/:networkId/import/commit  — apply a `.etnx` archive (base64)
 *
 * Both endpoints require network membership. The commit endpoint is
 * idempotent via the standard `Client-Request-Id` header (replays return the
 * cached response without re-applying the archive). After a successful commit
 * the route fires realtime events (`thought.created`, `link.created`,
 * `comment.updated`) for every newly created / overwritten entity so the
 * canvas, focus history and selection panels refresh without a manual reload.
 *
 * The archive body is sent as `archive_b64` (base64-encoded zip) inside the
 * JSON envelope; the route decodes it into a `Buffer` and hands it off to
 * `import-service.ts`. The maximum archive size is `ETNX_MAX_BYTES` (50 MiB,
 * domain check → 422); the JSON body may be up to `ETNX_JSON_BODY_MAX_BYTES`
 * (68 MiB — base64 of 50 MiB plus the envelope), set as the route-level
 * `bodyLimit` below. The global Fastify `bodyLimit` stays at its 1 MiB default
 * (ошибка 02c97661).
 */

import { Buffer } from 'node:buffer';

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import { EtnError, ETNX_JSON_BODY_MAX_BYTES, ETNX_MAX_BYTES, type ImportSummary } from '@etn/shared';

import { isPayloadTooLargeError, sendNormalisedError } from '../http/errors.js';
import { sendSuccess } from '../http/responses.js';
import {
  openRouteNetworkDb,
  restWriteFx,
  runWrite,
  type AnyWriteEvent,
  type RouteDeps,
  type WriteActivityEntry,
} from './helpers.js';
import { parseRest, RestImportCommit, RestImportPreview } from '../contracts.js';
import { importFromEtnx, previewFromEtnx } from '../domain/import-service.js';
import { getThought } from '../domain/thought-service.js';
import { getLink } from '../domain/link-service.js';
import { getComment } from '../domain/comment-service.js';
import { getAttachment } from '../domain/attachment-service.js';
import { thoughtUpdatedData, linkUpdatedData } from '../realtime/updated-event.js';

/** `/api/v1/networks*` import routes plugin factory. */
export function createImportRoutes(deps: RouteDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    const { requireNetworkMember } = app.accessControl;

    // Предел тела — только у двух маршрутов импорта (route-level `bodyLimit`,
    // константа `ETNX_JSON_BODY_MAX_BYTES`); глобальный `bodyLimit` Fastify не
    // меняется. Скоуповый обработчик ошибок нужен, чтобы отказ парсера тела
    // (`FST_ERR_CTP_BODY_TOO_LARGE`, 413) получил понятный текст о пределе и
    // base64-архиве (ошибка 02c97661, прецедент `mcp/http.ts` и
    // `routes/user-files.ts`); прочие отказы — общий конвейер сервера.
    app.setErrorHandler((err, req, reply) => {
      if (isPayloadTooLargeError(err)) {
        // `statusCode: 413` в общем конвейере даёт `VALIDATION_ERROR` +
        // `request_id` (`clientErrorCodeForStatus`), текст — о пределе тела.
        sendNormalisedError(
          { statusCode: 413, message: etnxBodyTooLargeMessage() },
          req,
          reply,
          app.appLogger,
        );
        return;
      }
      sendNormalisedError(err, req, reply, app.appLogger);
    });

    // -- POST /networks/:networkId/import/preview --------------------------
    app.post(
      '/networks/:networkId/import/preview',
      {
        preHandler: [app.authPreHandler, requireNetworkMember()],
        bodyLimit: ETNX_JSON_BODY_MAX_BYTES,
      },
      async (request: FastifyRequest, reply) => {
        const input = parseRest(RestImportPreview, request);
        const networkId = input.network_id;
        // Слой соединения резолвится и для превью: временная мера (задача
        // 8d7ba446) отклоняет импорт в сессии небазового слоя до записи.
        const ndb = openRouteNetworkDb(deps, request, networkId, app.appLogger);
        const archiveB64 = input.archive_b64 as string;
        const buf = decodeArchive(archiveB64, request.id);
        const preview = await previewFromEtnx(
          ndb,
          buf,
          app.appLogger,
          request.auth!.user.id,
        );
        return sendSuccess(reply, preview);
      },
    );

    // -- POST /networks/:networkId/import/commit ---------------------------
    app.post(
      '/networks/:networkId/import/commit',
      {
        preHandler: [app.authPreHandler, requireNetworkMember(), app.idempotency.preHandler],
        bodyLimit: ETNX_JSON_BODY_MAX_BYTES,
      },
      async (request: FastifyRequest, reply) => {
        const input = parseRest(RestImportCommit, request);
        const networkId = input.network_id;
        const ndb = openRouteNetworkDb(deps, request, networkId, app.appLogger);
        const archiveB64 = input.archive_b64 as string;
        const parentThoughtId = input.parent_thought_id as string;

        // Существование родителя проверяет домен (`applyManifest` до
        // транзакции) — одна проверка для REST и MCP (ошибка ab854c72).
        const buf = decodeArchive(archiveB64, request.id);
        const actorUserId = request.auth!.user.id;
        const slices = input.etnx as Parameters<typeof importFromEtnx>[2]['slices'] | undefined;
        // `importFromEtnx` сам держит весь импорт одной транзакцией; она же
        // асинхронна (разбор zip), поэтому обёртка здесь исполняет только
        // пост-коммитные эффекты: события и журнал — из результата импорта.
        const result = await importFromEtnx(
          ndb,
          buf,
          { actorUserId, parentThoughtId, slices },
          app.appLogger,
        );

        // Fire realtime events so other clients (and the importer's own
        // canvas/panels) refresh — the canvas, focus history, and selection
        // cache all listen to thought.created / link.created / comment.updated.
        runWrite(ndb, restWriteFx(deps, request, networkId), () => {
          const events: AnyWriteEvent[] = [];
          const activity: WriteActivityEntry[] = [];
          for (const id of result.createdThoughtIds) {
            const thought = getThought(ndb, id);
            if (thought === null) continue;
            events.push({ type: 'thought.created', data: { thought } });
            activity.push({ kind: 'thought', action: 'created', thought });
          }
          for (const id of result.createdLinkIds) {
            const link = getLink(ndb, id);
            if (link === null) continue;
            events.push({ type: 'link.created', data: { link } });
            activity.push({ kind: 'link', action: 'created', link });
          }
          for (const id of result.updatedThoughtIds) {
            const thought = getThought(ndb, id);
            if (thought === null) continue;
            events.push({ type: 'thought.updated', data: thoughtUpdatedData(thought, {}) });
            activity.push({ kind: 'thought', action: 'updated', thought });
          }
          // Обновлённые при слиянии связи публикуют `link.updated` (норма
          // 09443c54): совпавшее по ID/тройке или восстановленное ребро,
          // чьи данные владельца-связи изменились.
          for (const id of result.updatedLinkIds) {
            const link = getLink(ndb, id);
            if (link === null) continue;
            events.push({ type: 'link.updated', data: linkUpdatedData(link, {}) });
            activity.push({ kind: 'link', action: 'updated', link });
          }
          for (const id of result.updatedCommentIds) {
            const comment = getComment(ndb, id);
            if (comment === null) continue;
            events.push({
              type: 'comment.updated',
              data: {
                id: comment.id,
                owner_id: comment.owner_id,
                owner_type: comment.owner_type,
                kind: comment.kind,
                changes: {
                  body_md: comment.body_md,
                  body_html: comment.body_html,
                  title: comment.title,
                },
                version: comment.version,
              },
            });
            activity.push({ kind: 'comment', action: 'updated', comment });
          }
          for (const id of result.createdAttachmentIds) {
            const attachment = getAttachment(ndb, id);
            if (attachment === null) continue;
            events.push({ type: 'attachment.created', data: { attachment } });
            activity.push({ kind: 'attachment', action: 'created', attachment });
          }
          // Обновлённые при слиянии вложения публикуют `attachment.created`
          // (норма 09443c54), журнал — `updated`.
          for (const id of result.updatedAttachmentIds) {
            const attachment = getAttachment(ndb, id);
            if (attachment === null) continue;
            events.push({ type: 'attachment.created', data: { attachment } });
            activity.push({ kind: 'attachment', action: 'updated', attachment });
          }
          return { result: undefined, events, activity };
        });

        const {
          thoughtIdRemap: _remap,
          createdThoughtIds: _t,
          createdLinkIds: _l,
          updatedLinkIds: _ul,
          updatedThoughtIds: _u,
          updatedCommentIds: _c,
          createdAttachmentIds: _ca,
          updatedAttachmentIds: _ua,
          ...summary
        } = result;
        void _remap;
        void _t;
        void _l;
        void _ul;
        void _u;
        void _c;
        void _ca;
        void _ua;
        const responseSummary: ImportSummary = summary;
        return sendSuccess(reply, responseSummary);
      },
    );
  };
}

/**
 * Canonical text of the "import body is over the route limit" rejection: the
 * limit, the fact that the body carries a base64 `.etnx`, and the archive
 * bound. Single source for the scoped error handler and the tests.
 */
export function etnxBodyTooLargeMessage(): string {
  const bodyMib = Math.round(ETNX_JSON_BODY_MAX_BYTES / (1024 * 1024));
  const archiveMib = Math.round(ETNX_MAX_BYTES / (1024 * 1024));
  return (
    `Import request body exceeds the ${bodyMib} MiB limit; the .etnx archive is sent as ` +
    `base64 inside the JSON body ("archive_b64") and must be at most ${archiveMib} MiB ` +
    `before encoding.`
  );
}

/**
 * Decode a base64 archive string and check its size against the configured
 * maximum. The actual archive parsing (zip layout, manifest schema) happens
 * inside `import-service.ts` — this is just transport-level validation.
 */
function decodeArchive(archiveB64: string, requestId: string): Buffer {
  const buf = Buffer.from(archiveB64, 'base64');
  if (buf.length === 0) {
    throw new EtnError('VALIDATION_ERROR', "The archive is empty or not base64.", undefined, requestId);
  }
  if (buf.length > ETNX_MAX_BYTES) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `The archive size ${buf.length} bytes exceeded the limit ${ETNX_MAX_BYTES}.`,
      { limit: ETNX_MAX_BYTES, actual: buf.length },
      requestId,
    );
  }
  return buf;
}
