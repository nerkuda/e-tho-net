/**
 * REST-маршруты внетиповых отборов мысли (0.14.1, задача a28d444b; операция
 * 5e55b7bb «CRUD /thoughts/{id}/views», контракт событий 5d447380).
 *
 *   GET    /api/v1/networks/{nid}/thoughts/{id}/views
 *   POST   /api/v1/networks/{nid}/thoughts/{id}/views
 *   GET    /api/v1/networks/{nid}/thoughts/{id}/views/{viewId}
 *   PATCH  /api/v1/networks/{nid}/thoughts/{id}/views/{viewId}
 *   DELETE /api/v1/networks/{nid}/thoughts/{id}/views/{viewId}
 *   POST   /api/v1/networks/{nid}/thoughts/{id}/views/{viewId}/move-to-type
 *          (перенос владельца «вне типа → тип», операция 85414fbd)
 *
 * GET без параметров отдаёт СОБСТВЕННЫЕ внетиповые отборы мысли в текущем
 * слое (контракт зеркален `GET /thought-types/{id}/views`). `?include_effective=true`
 * добавляет в `meta.effective` полный эффективный набор (типовые по цепочке +
 * внетиповые, со `scope`/`defined_on` и перекрытием) — единая точка полосы
 * отборов (требование 045f539a).
 *
 * Вложенные GET/PATCH/DELETE проверяют владельца: чужой `:viewId` (отбор другой
 * мысли) даёт 404. Права — `requireNetworkMember()`, как на правку мысли;
 * захват объекта (`edit.acquired`) правку отборов не блокирует (операция
 * 5e55b7bb).
 *
 * События `thought-custom-view.*` публикует обёртка записи `runWrite` (ADR
 * 162d8e7a); слой-видимость обеспечивает `layer-visibility.ts` по строке
 * `thought_custom_views` (ветвимая таблица). Payload — полная карточка отбора,
 * включая `definition` (контракт 5d447380).
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import {
  EtnError,
  type CustomViewMoveToTypeResult,
  type ThoughtCustomView,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import type { WriteActivityEntry } from '../domain/write-wrapper.js';

import { sendCreated, sendList, sendSuccess } from '../http/responses.js';
import {
  openRouteNetworkDb,
  requestBody,
  restWriteFx,
  runWrite,
  type RouteDeps,
} from './helpers.js';
import {
  parseRest,
  RestIfMatch,
} from '../contracts.js';
import { getThought } from '../domain/thought-service.js';
import {
  createThoughtCustomView,
  deleteThoughtCustomView,
  getThoughtCustomView,
  listThoughtCustomViews,
  toEffectiveCustomView,
  updateThoughtCustomView,
} from '../domain/thought-custom-views-service.js';
import { getEffectiveViewsForThought } from '../domain/thought-type-views-service.js';
import { getThoughtType } from '../domain/thought-type-service.js';
import { moveThoughtCustomViewToType } from '../domain/thought-view-transfer.js';
import { parseViewCreateBody, parseViewUpdateBody } from './thought-type-views.js';

/** Route params для `:networkId` + `:id` (id мысли-владельца). */
interface ThoughtIdParams {
  networkId: string;
  id: string;
}

/** Route params для `:networkId` + `:id` + `:viewId`. */
interface ViewIdParams {
  networkId: string;
  id: string;
  viewId: string;
}

/** Мысль-владелец должна существовать и быть видимой в слое сессии (404). */
function requireThought(
  ndb: NetworkDb,
  thoughtId: string,
  requestId: string,
): { id: string; type_id: string | null } {
  const thought = getThought(ndb, thoughtId);
  if (thought === null) {
    throw new EtnError(
      'NOT_FOUND',
      `Thought ${thoughtId} not found.`,
      { entity: 'thought', id: thoughtId },
      requestId,
    );
  }
  return { id: thought.id, type_id: thought.type_id };
}

/**
 * Отбор обязан принадлежать этой мысли: чужой `:viewId` — 404, не 403
 * (операция 5e55b7bb).
 */
function requireOwnedView(
  ndb: NetworkDb,
  thoughtId: string,
  viewId: string,
  requestId: string,
): ThoughtCustomView {
  const view = getThoughtCustomView(ndb, viewId);
  if (view === null || view.thought_id !== thoughtId) {
    throw new EtnError(
      'NOT_FOUND',
      `Thought ${thoughtId} has no view ${viewId}.`,
      { entity: 'thought_custom_view', id: viewId, thought_id: thoughtId },
      requestId,
    );
  }
  return view;
}

/** `?include_effective=true` — как у отборов типа (b90bb6e6). */
function wantsEffective(query: Record<string, unknown>): boolean {
  const raw = Array.isArray(query.include_effective)
    ? query.include_effective[0]
    : query.include_effective;
  return raw === 'true' || raw === true;
}

/**
 * Фабрика плагина маршрутов внетиповых отборов мысли.
 */
export function createThoughtCustomViewsRoutes(deps: RouteDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    const { requireNetworkMember } = app.accessControl;

    // --- GET /thoughts/{id}/views ------------------------------------------

    app.get(
      '/networks/:networkId/thoughts/:id/views',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id } = req.params as ThoughtIdParams;
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        const thought = requireThought(ndb, id, req.id);
        // Собственные определения в текущем слое — без подтягивания базового
        // слоя до слияния (как `GET /thought-types/{id}/views`). Эффективный
        // набор (`meta.effective`) показывает и унаследованное, и базовое.
        const views = listThoughtCustomViews(ndb, thought.id, { currentLayerOnly: true });
        const meta: Record<string, unknown> = {};
        if (wantsEffective(req.query as Record<string, unknown>)) {
          meta.effective = getEffectiveViewsForThought(ndb, {
            id: thought.id,
            type_id: thought.type_id,
          });
        }
        sendList(reply, views, views.length, 0, views.length, meta);
      },
    );

    // --- POST /thoughts/{id}/views -----------------------------------------

    app.post(
      '/networks/:networkId/thoughts/:id/views',
      { preHandler: [app.authPreHandler, requireNetworkMember(), app.idempotency.preHandler] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id } = req.params as ThoughtIdParams;
        const input = parseViewCreateBody(requestBody(req), req.id);
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        const view = runWrite(ndb, restWriteFx(deps, req, networkId), () => {
          const created = createThoughtCustomView(ndb, id, input, req.auth!.user.id, req.id);
          // Отбор мысли — её настройка отображения: изменение журналируется
          // строкой обновления мысли-владельца (51a1f579, b0c7a57c), по образцу
          // отборов типа (`thought-type updated`, f0e194a3/b0aa157f).
          const ownerThought = getThought(ndb, created.thought_id);
          return {
            result: created,
            events: [
              {
                type: 'thought-custom-view.created',
                data: { thought_id: created.thought_id, view: toEffectiveCustomView(created) },
              },
            ],
            ...(ownerThought === null
              ? {}
              : {
                  activity: [
                    {
                      kind: 'thought' as const,
                      action: 'updated' as const,
                      thought: ownerThought,
                    },
                  ],
                }),
          };
        });
        sendCreated(reply, view, {
          version: view.version,
          updated_at: view.updated_at,
          request_id: req.id,
        });
      },
    );

    // --- GET /thoughts/{id}/views/{viewId} ---------------------------------

    app.get(
      '/networks/:networkId/thoughts/:id/views/:viewId',
      { preHandler: [app.authPreHandler, requireNetworkMember()] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id, viewId } = req.params as ViewIdParams;
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        const view = requireOwnedView(ndb, id, viewId, req.id);
        sendSuccess(reply, view, {
          version: view.version,
          updated_at: view.updated_at,
          request_id: req.id,
        });
      },
    );

    // --- PATCH /thoughts/{id}/views/{viewId} -------------------------------

    app.patch(
      '/networks/:networkId/thoughts/:id/views/:viewId',
      { preHandler: [app.authPreHandler, requireNetworkMember(), app.idempotency.preHandler] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id, viewId } = req.params as ViewIdParams;
        const expectedVersion = parseRest(RestIfMatch, req).expected_version;
        const changes = parseViewUpdateBody(requestBody(req), req.id);
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        requireOwnedView(ndb, id, viewId, req.id);
        const view = runWrite(ndb, restWriteFx(deps, req, networkId), () => {
          const updated = updateThoughtCustomView(
            ndb,
            viewId,
            changes,
            expectedVersion,
            req.id,
          );
          const ownerThought = getThought(ndb, updated.thought_id);
          return {
            result: updated,
            events: [
              {
                type: 'thought-custom-view.updated',
                data: {
                  thought_id: updated.thought_id,
                  view_id: viewId,
                  changes,
                  version: updated.version,
                  view: toEffectiveCustomView(updated),
                },
              },
            ],
            // Правка отбора — строка обновления мысли-владельца (51a1f579).
            ...(ownerThought === null
              ? {}
              : {
                  activity: [
                    {
                      kind: 'thought' as const,
                      action: 'updated' as const,
                      thought: ownerThought,
                    },
                  ],
                }),
          };
        });
        sendSuccess(reply, view, {
          version: view.version,
          updated_at: view.updated_at,
          request_id: req.id,
        });
      },
    );

    // --- DELETE /thoughts/{id}/views/{viewId} ------------------------------

    app.delete(
      '/networks/:networkId/thoughts/:id/views/:viewId',
      { preHandler: [app.authPreHandler, requireNetworkMember(), app.idempotency.preHandler] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id, viewId } = req.params as ViewIdParams;
        const expectedVersion = parseRest(RestIfMatch, req).expected_version;
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        const before = requireOwnedView(ndb, id, viewId, req.id);
        // Оптимистическая блокировка — на маршруте (сервис удаления её не
        // делает; паритет с отборами типа).
        if (expectedVersion !== undefined && before.version !== expectedVersion) {
          throw new EtnError(
            'VERSION_CONFLICT',
            "The view version changed since it was read.",
            {
              entity: 'thought_custom_view',
              id: viewId,
              expected: expectedVersion,
              current: before.version,
            },
            req.id,
          );
        }
        runWrite(ndb, restWriteFx(deps, req, networkId), () => {
          deleteThoughtCustomView(ndb, viewId, req.id);
          // Удаление отбора — строка обновления мысли-владельца (51a1f579).
          const ownerThought = getThought(ndb, before.thought_id);
          return {
            result: undefined,
            events: [
              {
                type: 'thought-custom-view.deleted',
                // Полная карточка — как у created/updated (контракт 5d447380):
                // карточка уже прочитана в `before`, лишнего GET не нужно.
                data: {
                  thought_id: before.thought_id,
                  view_id: viewId,
                  view: toEffectiveCustomView(before),
                },
              },
            ],
            ...(ownerThought === null
              ? {}
              : {
                  activity: [
                    {
                      kind: 'thought' as const,
                      action: 'updated' as const,
                      thought: ownerThought,
                    },
                  ],
                }),
          };
        });
        reply.code(204).send();
      },
    );

    // --- POST /thoughts/{id}/views/{viewId}/move-to-type --------------------
    //
    // Перенос владельца «вне типа → тип» (0.14.1, операция 85414fbd): отбор
    // становится отбором типа мысли-владельца и появляется у всех мыслей
    // типа. Одна транзакция: upsert в `thought_type_views` + надгробие/удаление
    // источника. Ответ 200 — карточка у НОВОГО владельца (version=1,
    // updated_at, position) + `meta.layer` из общего эха.
    //
    // События пары: `thought-custom-view.deleted` (полная карточка источника,
    // `reason:'moved'` + `moved_to` = id типа) и `thought-type-view.created`
    // (`EffectiveThoughtTypeView`, чтобы клиент не делал лишний GET).
    app.post(
      '/networks/:networkId/thoughts/:id/views/:viewId/move-to-type',
      { preHandler: [app.authPreHandler, requireNetworkMember(), app.idempotency.preHandler] },
      async (req: FastifyRequest, reply) => {
        const { networkId, id, viewId } = req.params as ViewIdParams;
        const ndb = openRouteNetworkDb(deps, req, networkId, app.appLogger);
        const moved = runWrite(ndb, restWriteFx(deps, req, networkId), () => {
          const result = moveThoughtCustomViewToType(ndb, id, viewId, req.id);
          // Эффективная карточка — после переноса: отбор уже собственный у типа
          // (`defined_on` = тип, `inherited: false`).
          const effective = getEffectiveViewsForThought(ndb, { type_id: result.type_id });
          const created = effective.find((v) => v.id === result.view.id) ?? {
            ...result.view,
            defined_on: result.type_id,
            inherited: false,
            own_default: result.view.is_default,
          };
          const ownerTypeCard = getThoughtType(ndb, result.type_id);
          // Перенос меняет обоих владельцев (51a1f579): тип получает отбор
          // (f0e194a3 — строка обновления типа), у мысли-источника отбор
          // исчезает — строка обновления мысли.
          const activity: WriteActivityEntry[] = [];
          const sourceThought = getThought(ndb, result.source.thought_id);
          if (sourceThought !== null) {
            activity.push({ kind: 'thought', action: 'updated', thought: sourceThought });
          }
          if (ownerTypeCard !== null) {
            activity.push({ kind: 'thought-type', action: 'updated', type: ownerTypeCard });
          }
          return {
            result: result.view,
            events: [
              {
                type: 'thought-custom-view.deleted',
                data: {
                  thought_id: result.source.thought_id,
                  view_id: viewId,
                  view: toEffectiveCustomView(result.source),
                  reason: 'moved',
                  moved_to: result.type_id,
                },
              },
              {
                type: 'thought-type-view.created',
                data: { thought_type_id: result.type_id, view: created },
              },
            ],
            ...(activity.length === 0 ? {} : { activity }),
          };
        });
        sendSuccess(reply, moved satisfies CustomViewMoveToTypeResult, {
          version: moved.version,
          updated_at: moved.updated_at,
          request_id: req.id,
        });
      },
    );
  };
}
