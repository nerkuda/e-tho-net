/**
 * Activity-log REST route (задача f2eca5a4 «Журнал activity_log: запись,
 * миграция, REST /activity», операция 70dfe81d «/activity — лента, свёртка
 * и обрезка», docs/03-server-api.md §13d; задача 6bcccd2b «Свёртка и
 * обрезка журнала, авто-свёртка при слиянии слоёв»).
 *
 *   GET   /api/v1/networks/:nid/activity
 *         ?from_ms&to_ms&user_id&entity_type&entity_id&limit&offset
 *         → 200 { data: ActivityRow[], meta: { total, offset, limit } }
 *
 *   POST  /api/v1/networks/:nid/activity/rollup   { until_ms }
 *         → 200 { removed, kept }
 *
 *   POST  /api/v1/networks/:nid/activity/truncate { until_ms }
 *         → 200 { removed }
 *
 * Чтение (`GET`) доступно любому участнику сети. Запись идёт отдельной
 * транзакцией из мутирующих роутов (см. `domain/activity-service.ts`).
 * Обслуживание (`POST rollup`/`truncate`) тоже доступно любому участнику
 * сети: это публичные операции сети (требование 9ac48831 «равноправие»).
 *
 * Операции обслуживания необратимы; UI/клиент должен показывать
 * подтверждение, сервер сам по себе ничего не блокирует (требование 6bcccd2b).
 *
 * Веха 8 (задача c9d5f21e): вход — единые контракты из `contracts.ts`.
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import type { ActivityRollupResult, ActivityTruncateResult } from '@etn/shared';

import { sendList, sendSuccess } from '../http/responses.js';
import {
  listActivity,
  parseActivityListQuery,
  rollupActivity,
  truncateActivity,
} from '../domain/activity-service.js';
import { openRouteNetworkDb, type RouteDeps } from './helpers.js';
import { parseRest, RestActivityList, RestActivityRollup, RestActivityTruncate } from '../contracts.js';

/** `/api/v1/networks*` activity routes plugin factory. */
export function createActivityRoutes(deps: RouteDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    const { requireNetworkMember } = app.accessControl;

    /**
     * Имя автора события для `user_name` (ошибка df668ddb): отображаемое имя
     * из системной таблицы `users`, фолбэк — `username`; пользователя нет —
     * `null`. Резолв на уровне роута: домен о пользователях не знает.
     */
    const resolveUserName = (userId: string): string | null => {
      const user = app.systemDb.getUserById(userId);
      return user === null ? null : (user.display_name ?? user.username);
    };

    // -------------------------------------------------------------------------
    // GET /api/v1/networks/:nid/activity — list (filters + pagination)
    // -------------------------------------------------------------------------
    app.get(
      '/networks/:networkId/activity',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const input = parseRest(RestActivityList, req);
        const params = parseActivityListQuery({ ...input }, req.id);
        const ndb = openRouteNetworkDb(deps, req, input.network_id, app.appLogger);
        // Контекст профиля «события» (требование 0095daad, ADR 0c02ab4f):
        // первый день недели сети для `$weekStart`/`$weekEnd`; профиль несёт
        // время (токены `$now`/`$hour*`). Настроек сети у домена нет — берём здесь.
        const network = app.systemDb.getNetworkById(input.network_id);
        const result = listActivity(ndb, params, {
          userId: req.auth!.user.id,
          nowMs: Date.now(),
          ...(network !== null && network.first_day_of_week !== undefined
            ? { firstDayOfWeek: network.first_day_of_week }
            : {}),
          resolveUserName,
          requestId: req.id,
        });
        sendList(
          reply,
          result.data,
          result.total,
          result.offset,
          result.limit,
          // Ошибка b23a7104: жёлтая диагностика ядра отбора в конверте —
          // семантика «пусто — поля нет», как у хроники и `etn.views.run`.
          result.warnings !== undefined && result.warnings.length > 0
            ? { warnings: result.warnings }
            : undefined,
        );
      },
    );

    // -------------------------------------------------------------------------
    // POST /api/v1/networks/:nid/activity/rollup — свёртка журнала до until_ms
    // (задача 6bcccd2b, требование 76443b7e «свёртка»).
    //
    // Тело: { until_ms: number } — все строки с `occurred_at_ms <= until_ms`
    // сворачиваются по семантике rollupActivity. Возвращает счётчики.
    // -------------------------------------------------------------------------
    app.post(
      '/networks/:networkId/activity/rollup',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const input = parseRest(RestActivityRollup, req);
        const ndb = openRouteNetworkDb(deps, req, input.network_id, app.appLogger);
        const result: ActivityRollupResult = rollupActivity(ndb, input.network_id, input.until_ms);
        sendSuccess(reply, result);
      },
    );

    // -------------------------------------------------------------------------
    // POST /api/v1/networks/:nid/activity/truncate — обрезка журнала до until_ms
    // (задача 6bcccd2b, требование 9921a32b «обрезка»).
    //
    // Тело: { until_ms: number } — все строки с `occurred_at_ms <= until_ms`
    // удаляются безусловно.
    // -------------------------------------------------------------------------
    app.post(
      '/networks/:networkId/activity/truncate',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const input = parseRest(RestActivityTruncate, req);
        const ndb = openRouteNetworkDb(deps, req, input.network_id, app.appLogger);
        const result: ActivityTruncateResult = truncateActivity(ndb, input.network_id, input.until_ms);
        sendSuccess(reply, result);
      },
    );
  };
}
