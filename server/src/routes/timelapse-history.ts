/**
 * Метаданные истории таймлапса (0.18.1, задача 3ebe4827; операция API
 * `31f2bcdc`, ADR `b1a6fe13`, требования `137a72d1`, `00ef739e`, `6fa5641a`).
 *
 *   GET /networks/:networkId/timelapse-history — снимок всей истории сети
 *
 * Ответ — `{ data: { thoughts, links, diary }, meta: { request_id } }`: массивы
 * компактных кортежей без имён полей (см. `TimelapseHistory` в `@etn/shared`),
 * времена — UTC-мс, периоды записей — полуоткрытые `[valid_from, valid_to)`.
 * Снимок строится в слое сессии запроса и кэшируется `view-result-cache`
 * (см. `domain/timelapse-history-read.ts`); условный запрос с совпавшим
 * `If-None-Match` получает 304 без чтения БД. Сжатие ответа (br/gzip) —
 * глобальное, `@fastify/compress` в `http/server.ts`.
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import { parseRest, RestTimelapseHistory } from '../contracts.js';
import { sendSuccessJson } from '../http/responses.js';
import { readTimelapseHistory } from '../domain/timelapse-history-read.js';
import { openRouteNetworkDb, type RouteDeps } from './helpers.js';

/** `/api/v1/networks/:networkId/timelapse-history` route plugin factory. */
export function createTimelapseHistoryRoutes(deps: RouteDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    const { requireNetworkMember } = app.accessControl;

    app.get(
      '/networks/:networkId/timelapse-history',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const input = parseRest(RestTimelapseHistory, req);
        const ndb = openRouteNetworkDb(deps, req, input.network_id, app.appLogger);
        const result = await readTimelapseHistory(ndb, req.headers['if-none-match']);
        reply.header('etag', result.etag);
        if (result.json === null) {
          // ETag совпал с If-None-Match: 304 без тела (снимок не читался).
          reply.code(304).send();
          return;
        }
        sendSuccessJson(reply, result.json, { request_id: req.id });
      },
    );
  };
}
