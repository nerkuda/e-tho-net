/**
 * Дневниковые подписи таймлапса (0.18.1, волна 19, задача bf964f1d;
 * требование `b7227b2b` «Полоса дневниковых записей таймлапса»).
 *
 *   GET /networks/:networkId/timelapse-diary — подписи хронологических записей
 *
 * Ответ — `{ data: TimelapseDiaryLabel[], meta: { request_id } }`: массив
 * подписей (`id`, `displayTitle`, `title`, `valid_from`, `valid_to`,
 * `use_time`; см. `TimelapseDiaryLabel` в `@etn/shared`), порядок — по `id`.
 * Выдача строится в слое сессии запроса и кэшируется `view-result-cache`
 * (см. `domain/timelapse-diary-read.ts`); условный запрос с совпавшим
 * `If-None-Match` получает 304 без чтения БД. Сжатие ответа (br/gzip) —
 * глобальное, `@fastify/compress` в `http/server.ts`.
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import { parseRest, RestTimelapseDiary } from '../contracts.js';
import { sendSuccessJson } from '../http/responses.js';
import { readTimelapseDiary } from '../domain/timelapse-diary-read.js';
import { openRouteNetworkDb, type RouteDeps } from './helpers.js';

/** `/api/v1/networks/:networkId/timelapse-diary` route plugin factory. */
export function createTimelapseDiaryRoutes(deps: RouteDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    const { requireNetworkMember } = app.accessControl;

    app.get(
      '/networks/:networkId/timelapse-diary',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const input = parseRest(RestTimelapseDiary, req);
        const ndb = openRouteNetworkDb(deps, req, input.network_id, app.appLogger);
        const result = await readTimelapseDiary(ndb, req.headers['if-none-match']);
        reply.header('etag', result.etag);
        if (result.json === null) {
          // ETag совпал с If-None-Match: 304 без тела (подписи не читались).
          reply.code(304).send();
          return;
        }
        sendSuccessJson(reply, result.json, { request_id: req.id });
      },
    );
  };
}
