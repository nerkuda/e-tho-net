/**
 * MCP runtime context + shared helpers for tool/resource handlers.
 *
 * {@link McpRuntime} bundles the injected deps with the resolved limits and
 * the per-session write budget. The helpers here implement the three
 * cross-cutting rules of the MCP facade (docs/05-mcp-server.md):
 *   * every network-scoped call re-checks membership (`getMemberRole`) —
 *     the agent sees exactly the networks of its key's user (05 §2.1);
 *   * read-only keys are rejected on mutating tools (05 §6.3);
 *   * domain errors are surfaced as MCP tool errors with the canonical
 *     `ETN error [CODE]` text so the agent gets actionable messages.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  BASE_LAYER_ID,
  EtnError,
  PREF_KEY,
  type LayerEcho,
  type ServerUpdatingErrorDetails,
} from '@etn/shared';

import { openNetworkDb, type NetworkDb } from '../db/network-db.js';
import { recordAudit } from '../auth/audit.js';
import { createStderrLogger } from '../logger.js';
import { SERVER_UPDATING_MESSAGE } from '../maintenance.js';
import { resolveSessionLayer } from '../domain/layer-service.js';
import type { CrossNetworkAccessContext } from '../domain/cross-network-ref-service.js';
import { emitDomainEvent, type DomainEventActor } from '../realtime/emit.js';
import type { ResolvedMcpLimits } from './limits.js';
import { resolveMcpLimits, WriteRateLimiter } from './limits.js';
import type { McpDeps } from './types.js';

/** Everything a tool/resource handler needs during one MCP call. */
export interface McpRuntime {
  deps: McpDeps;
  /** Resolved operation limits (F6). */
  limits: ResolvedMcpLimits;
  /** Per-session sliding-window write budget (F6). */
  writes: WriteRateLimiter;
}

/** Build the runtime for a deps bundle (limits resolved once per server). */
export function createRuntime(deps: McpDeps): McpRuntime {
  const limits = resolveMcpLimits(deps.systemDb, deps.auth.maxWritesPerMinute);
  return { deps, limits, writes: new WriteRateLimiter(limits.maxWritesPerMinute) };
}

/**
 * Доступ к сети для MCP-инструмента (0.14.1, ошибка 2c3a42cd): сеть обязана
 * СУЩЕСТВОВАТЬ в реестре, а пользователь — быть её участником либо глобальным
 * администратором. До фикса администратор получал `true` для любого id, и
 * `openMemberNetwork` открывал (и создавал!) БД несуществующей сети.
 */
function resolveNetworkAccess(
  rt: McpRuntime,
  networkId: string,
): 'allowed' | 'forbidden' | 'missing' {
  if (rt.deps.systemDb.getNetworkById(networkId) === null) {
    return 'missing';
  }
  if (rt.deps.auth.isAdmin) {
    return 'allowed';
  }
  return rt.deps.systemDb.getMemberRole(rt.deps.auth.userId, networkId) !== null
    ? 'allowed'
    : 'forbidden';
}

/**
 * Whether the authenticated principal may access this network: the network
 * exists in the registry AND the principal is an explicit `network_members`
 * row or a global system administrator, who holds owner-equivalent access to
 * every network regardless of membership (06-auth.md §4.1, task 0.4.2
 * bug-fix). Single source of truth for every network-scoped MCP
 * tool/resource — mirrors the REST `requireNetworkMember` guard in
 * `auth/access-control.ts`.
 */
export function hasNetworkAccess(rt: McpRuntime, networkId: string): boolean {
  return resolveNetworkAccess(rt, networkId) === 'allowed';
}

/** Throw unless {@link hasNetworkAccess} holds for this network. */
export function assertNetworkAccess(rt: McpRuntime, networkId: string): void {
  const access = resolveNetworkAccess(rt, networkId);
  if (access === 'missing') {
    // Неизвестный id — ошибка, а не «пустая сеть»: до фикса (ошибка 2c3a42cd)
    // любой администратор получал пустую страницу и фантомную `data.db`.
    throw new EtnError('NOT_FOUND', `Network ${networkId} not found.`, {
      entity: 'network',
      id: networkId,
    });
  }
  if (access === 'forbidden') {
    throw new EtnError(
      'FORBIDDEN',
      `You are not a member of network ${networkId}; this API key cannot access it.`,
      { network_id: networkId },
    );
  }
}

/**
 * Synthetic "client id" MCP sessions use for `session_layers` (task S10,
 * 13-layers.md §7.1). MCP has no per-installation `Client-Id` concept (05
 * §2.2 — an agent just passes `network_id` in every call), so the API key is
 * the closest thing to a stable channel identity: each key keeps its own
 * independently selected layer, the same way two REST clients with different
 * `Client-Id` headers never share one. Prefixed so it can never collide with
 * a real REST client UUID.
 */
export function mcpLayerClientId(rt: McpRuntime): string {
  return `mcp:${rt.deps.auth.keyId}`;
}

/**
 * Resolve the calling API key's current layer for `networkId` (task S10,
 * 13-layers.md §7.1) — the MCP counterpart of `routes/helpers.ts`'s
 * `resolveRequestLayer`, keyed by {@link mcpLayerClientId} instead of a REST
 * `Client-Id`. Always re-reads `session_layers`: unlike a REST request, one
 * {@link McpRuntime} outlives many tool calls, possibly against different
 * networks, so nothing is memoised on `rt` itself.
 */
export function resolveRuntimeLayer(rt: McpRuntime, networkId: string): LayerEcho {
  const base = openNetworkDb(rt.deps.dataDir, networkId, rt.deps.logger, BASE_LAYER_ID);
  return resolveSessionLayer(base, rt.deps.auth.userId, mcpLayerClientId(rt));
}

/**
 * Кросс-сетевой контекст для операций со значениями вида `cross_network_ref`
 * (задача 7849008a, требование aa89940c): запись значения делает один живой
 * резолв цели в чужой сети, а `etn.properties.resolve` — явный резолв. Те же
 * данные, что REST-роут собирает в `routes/properties.ts`: `dataDir` для
 * открытия целевой сети, список доступных пользователю сетей для фильтра прав
 * и `currentNetworkId` для запрета адреса собственной сети. `clientId` — синтетический
 * MCP-идентификатор сессии, target-сеть открывается в слое вызывающего.
 */
export function mcpCrossNetworkAccess(
  rt: McpRuntime,
  networkId: string,
): CrossNetworkAccessContext {
  return {
    dataDir: rt.deps.dataDir,
    userId: rt.deps.auth.userId,
    clientId: mcpLayerClientId(rt),
    logger: rt.deps.logger,
    accessibleNetworkIds: new Set(
      rt.deps.systemDb.listNetworksForUser(rt.deps.auth.userId).map((n) => n.id),
    ),
    currentNetworkId: networkId,
  };
}

/**
 * Open the network's `data.db` **in the session's current layer** (task S10,
 * 13-layers.md §10.2), asserting the authenticated user has access first
 * ({@link assertNetworkAccess} — member or global admin). This is the default
 * open path used by every read/write tool, so layer-awareness is a property
 * of this one function rather than a change repeated at each call site —
 * matching the spec's "не отдельный набор инструментов, а сквозное свойство
 * существующих" (13-layers.md §10.2).
 */
export function openMemberNetwork(rt: McpRuntime, networkId: string): NetworkDb {
  assertNetworkAccess(rt, networkId);
  const layer = resolveRuntimeLayer(rt, networkId);
  return openNetworkDb(rt.deps.dataDir, networkId, rt.deps.logger, layer.id);
}

/**
 * Open the network's `data.db` **on the base layer** regardless of the
 * session's selection — for the layer-management tools themselves (`layers`
 * and `session_layers` are not branchable, 13-layers.md §3) and for merge,
 * which must replay physically into the target layer's own connection.
 * Mirrors `routes/helpers.ts`'s `openRouteNetworkDbBase`.
 */
export function openMemberNetworkBase(rt: McpRuntime, networkId: string): NetworkDb {
  assertNetworkAccess(rt, networkId);
  return openNetworkDb(rt.deps.dataDir, networkId, rt.deps.logger, BASE_LAYER_ID);
}

/** Reject mutating tools for read-only keys (05 §6.3). */
export function requireWritable(rt: McpRuntime): void {
  if (rt.deps.auth.readOnly) {
    throw new EtnError(
      'FORBIDDEN',
      'This API key is read-only: it can use resources and read tools, but not mutating tools.',
    );
  }
}

/**
 * Настройка сети «Показывать неактуальные мысли и связи» у владельца ключа
 * (0.16.1): её спрашивают per-user чтения, где неактуальность решает сервер
 * (`reminders.list`, `meta` карточек). Единая точка — чтобы MCP-фасады не
 * расходились в трактовке настройки.
 */
export function showInactiveFor(rt: McpRuntime, networkId: string): boolean {
  const pref = rt.deps.systemDb.getNetworkPreference(
    rt.deps.auth.userId,
    networkId,
    PREF_KEY.SHOW_INACTIVE,
  );
  return pref?.value === true;
}

/**
 * Настройка «Показывать содержимое корзины» у владельца ключа (0.16.1, пачка 11,
 * задача 173e8368): `false` — записи помеченных сущностей и задачи, адресованные
 * помеченной мысли, не отдаются. Единая точка для MCP-фасадов, спрашивающих ту
 * же видимость, что REST (`resolveShowTrash`). По умолчанию — да.
 */
export function showTrashFor(rt: McpRuntime, networkId: string): boolean {
  const pref = rt.deps.systemDb.getNetworkPreference(
    rt.deps.auth.userId,
    networkId,
    PREF_KEY.SHOW_TRASH,
  );
  return pref?.value !== false;
}

/** Consume one write-budget slot, raising `RATE_LIMITED` when exhausted (F6). */
export function requireWriteBudget(rt: McpRuntime): void {
  if (!rt.writes.tryConsume()) {
    throw new EtnError(
      'RATE_LIMITED',
      `MCP write limit exceeded: at most ${rt.limits.maxWritesPerMinute} writes per minute. ` +
        'Wait and retry.',
    );
  }
}

/**
 * Гейт обслуживания сервера для изменяющих MCP-инструментов (задача 2f599b67,
 * требование f84db18e; состояние — сущность aa55d459).
 *
 * Пока сервер в состоянии `updating`, изменяющий инструмент возвращает ошибку
 * `SERVER_UPDATING` вместо выполнения — частичных записей и «тихих» успехов
 * нет, TCP-соединение не рвётся, чтобы клиент получил ошибку инструмента.
 * `details.retry_after` — пауза до повтора в секундах. Читающие инструменты не
 * блокируются (карточка задачи; расхождение с f84db18e зафиксировано в хроно).
 *
 * Проверка живёт в диспетчере, общем для обоих транспортов (`mcp/server.ts`
 * для основных инструментов, `tools/ops.ts` — для действий `etn.ops`), а не в
 * HTTP-хуке: `/mcp` на отдельном порту обслуживается сырым node-http и в хуки
 * Fastify не попадает.
 *
 * @returns `null` — сервер не на обслуживании; иначе готовый MCP-ответ отказа
 *   (`isError: true`, канонический текст `ETN error [SERVER_UPDATING]: …`).
 */
export function serverUpdatingToolResult(rt: McpRuntime): CallToolResult | null {
  const state = rt.deps.maintenance?.();
  if (state === undefined || state.state !== 'updating') {
    return null;
  }
  const details: ServerUpdatingErrorDetails = {
    retry_after: state.retry_after,
    target_version: state.target_version,
  };
  const error = new EtnError('SERVER_UPDATING', SERVER_UPDATING_MESSAGE, details);
  return { content: [{ type: 'text', text: etnErrorText(error) }], isError: true };
}

/** Real-time actor of MCP mutations: the key's user, no client id. */
export function actorOf(rt: McpRuntime): DomainEventActor {
  return { user_id: rt.deps.auth.userId, client_id: null };
}

export type { WriteFx } from '../domain/write-wrapper.js';
export { actionOfChanges, runWrite } from '../domain/write-wrapper.js';
import type { WriteFx } from '../domain/write-wrapper.js';

/**
 * Контекст записи MCP-фасада для обёртки домена ({@link runWrite},
 * ADR 162d8e7a): актор — владелец API-ключа, слой — сессия ключа, транспорт
 * событий — тот же, что у REST (04-realtime.md §7), аудит — одна строка
 * `category=data` на tool-вызов (05 §6.1). События с опцией `layerId`
 * атрибутируются ей (например, `layer.merged` — целевому слою).
 */
export function mcpWriteFx(
  rt: McpRuntime,
  networkId: string,
  requestId?: string | number,
): WriteFx {
  return {
    networkId,
    userId: rt.deps.auth.userId,
    layerId: resolveRuntimeLayer(rt, networkId).id,
    emit: (type, data, options) =>
      emitDomainEvent(
        { systemDb: rt.deps.systemDb, pubsub: rt.deps.pubsub },
        networkId,
        type,
        data,
        actorOf(rt),
        {
          ...(requestId === undefined ? {} : { meta: { request_id: String(requestId) } }),
          ...(options?.audience !== undefined ? { audience: options.audience } : {}),
          layerId: options?.layerId ?? resolveRuntimeLayer(rt, networkId).id,
        },
      ),
    audit: (entry) =>
      auditAgentCall(rt, entry.action, networkId, entry.targetType, entry.targetId, entry.details),
  };
}

/**
 * Append an `audit_log` row for a mutating tool call (05 §6.1): category
 * `data`, action = tool name, details = call parameters. Failures never break
 * the tool result ({@link recordAudit} logs and swallows).
 */
export function auditAgentCall(
  rt: McpRuntime,
  tool: string,
  networkId: string | null,
  targetType: string | null,
  targetId: string | null,
  details: unknown,
): void {
  recordAudit(
    rt.deps.systemDb,
    {
      actorUserId: rt.deps.auth.userId,
      networkId,
      category: 'data',
      action: tool,
      targetType,
      targetId,
      details,
    },
    rt.deps.logger,
  );
}

/**
 * Журнал MCP-границы — в stderr: в stdio-режиме stdout занят кадрами
 * протокола (как у write-/reader-воркеров, задача 760402ba). При обычном
 * запуске тот же поток попадает в журнал сервера.
 */
const logger = createStderrLogger();

/**
 * Render any thrown value into the agent-facing text of a failed tool call.
 *
 * Доменная ошибка (`EtnError`) отдаётся каноническим конвертом с кодом и
 * `details`. Неожиданный сбой вне домена (не-`EtnError`: SQL, ОС, стек) —
 * это `INTERNAL`: текст исключения пишется только в журнал сервера, агент
 * получает общий текст каталога кодов и машиночитаемый код (ошибка d25cdc0b,
 * класс 64f01b78).
 */
export function etnErrorText(err: unknown): string {
  if (err instanceof EtnError) {
    const details = err.details === undefined ? '' : `\nDetails: ${JSON.stringify(err.details)}`;
    return `ETN error [${err.code}]: ${err.message}${details}`;
  }
  logger.error({ err }, 'mcp: unexpected failure outside the domain');
  return 'ETN error [INTERNAL]: Internal server error';
}

/** Wrap a JSON value into an MCP tool result (pretty-printed for the agent). */
export function jsonToolResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** Wrap a plain-text document into an MCP tool result. */
export function textToolResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

/**
 * Run a tool handler and convert any thrown {@link EtnError} (or unexpected
 * error) into an MCP error result carrying the canonical
 * `ETN error [CODE]: …` message instead of failing the JSON-RPC request.
 */
export async function runTool(fn: () => unknown | Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonToolResult(await fn());
  } catch (err) {
    return { content: [{ type: 'text', text: etnErrorText(err) }], isError: true };
  }
}

/** Add a `layer` echo field to one mutation result (object) or every element
 * of an array of them; anything else (there is none on MVP) passes through. */
function withLayerEcho(value: unknown, layer: LayerEcho): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => withLayerEcho(item, layer));
  }
  if (typeof value === 'object' && value !== null) {
    return { ...(value as Record<string, unknown>), layer };
  }
  return value;
}

/**
 * {@link runTool}, but for mutating tools: echoes the calling session's
 * current layer on the result — `layer: { id, title }` — matching the REST
 * `meta.layer` echo required by 13-layers.md §7.1 ("каждый ответ на запись…
 * обязан содержать эхо текущего слоя"). REST implements the same rule via a
 * single `onSend` hook (server.ts); MCP has no equivalent middleware stage,
 * so this wrapper is the one place every mutating tool funnels through.
 */
export async function runWriteTool(
  rt: McpRuntime,
  networkId: string,
  fn: () => unknown | Promise<unknown>,
): Promise<CallToolResult> {
  try {
    const result = await fn();
    const layer = resolveRuntimeLayer(rt, networkId);
    return jsonToolResult(withLayerEcho(result, layer));
  } catch (err) {
    return { content: [{ type: 'text', text: etnErrorText(err) }], isError: true };
  }
}
