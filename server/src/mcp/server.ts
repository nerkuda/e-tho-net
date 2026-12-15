/**
 * SDK MCP-server construction (task F1, docs/05-mcp-server.md §1–2).
 *
 * Builds a `@modelcontextprotocol/sdk` {@link McpServer} with the full
 * catalogue registered: all `etn://` resources (F3), all `etn.*` tools (F4)
 * and the four prompt templates (F5). The SDK performs the `initialize`
 * handshake automatically and advertises `protocolVersion` and the server
 * capabilities; tools/resources/prompts are enumerated from the registrations.
 *
 * The returned server is transport-agnostic — the same instance kind is served
 * over stdio (`etn mcp`) and StreamableHTTP (`/mcp`) by the entry points in
 * `mcp/stdio.ts` / `mcp/http.ts`.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { EtnError, MCP_MAX_THOUGHTS_PER_WRITE, MCP_TOOL_ANNOTATIONS, type McpToolName } from '@etn/shared';

import { SERVER_VERSION } from '../version.js';
import { contractFor, mcpValidationError } from '../contracts.js';
import {
  createRuntime,
  etnErrorText,
  serverUpdatingToolResult,
  type McpRuntime,
} from './context.js';
import { normalizeThoughtIdArgs } from './id-args.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import { normalizeToolCallArguments, type ToolCallParams } from './tool-call-args.js';
import { registerTools } from './tools.js';

/** Server identity announced in `initialize` (05 §9). */
export const MCP_SERVER_NAME = 'etn-mcp-server';

/**
 * Registry identity of the server (ADR d17c3a29, задача 760402ba).
 *
 * Used only where the official MCP Registry checks ownership: `mcpName` in the
 * published `package.json`, `name` in `server.json`, and the OCI label of the
 * stdio image. It never replaces {@link MCP_SERVER_NAME}: the handshake
 * (`initialize` -> `serverInfo`) keeps the old name, so `mcp-stdio.test.ts` and
 * 05 §9 stay unchanged.
 */
export const MCP_REGISTRY_NAME = 'io.github.nerkuda/e-tho-net';

/** Usage guidance advertised to the client alongside the capability list. */
const MCP_INSTRUCTIONS =
  'ETN graph-of-thoughts MCP server. The agent acts as the user whose API key ' +
  'authenticated the session and can only touch networks that user belongs to. ' +
  'Before creating a thought, always call etn.thoughts.find_duplicates. ' +
  'Mutating tools emit real-time events to all network participants. ' +
  'File attachments have two kinds. A server copy (data_base64, or a file already inside ' +
  'the network attachment directory) is stored, hashed and deduplicated; a file_path outside ' +
  'that directory points at a file on the SERVER machine and is never copied, hashed or deduplicated. Inline ' +
  'file data is capped at 512 KiB — larger files travel by the ready command of ' +
  'etn.ops { action: "attachments.upload" }; no response carries file bytes. The CONTENT of ' +
  'an external path needs ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS (off by default; only a local desktop ' +
  'installation enables it): the add is accepted, while the content routes answer not_server_stored — ' +
  'reading or writing such a path must not be promised.';

/**
 * Wrap every registered tool callback so that each call lands in the aggregate
 * telemetry table `mcp_tool_call_metrics` (task 940a499d, entity b05c48df) and,
 * when the caller passed a file journal, its name + duration land in that
 * journal too (task 1dd33e23 §3).
 *
 * The wrapper is the single shared registration seam: a newly registered tool
 * is counted automatically — there is no per-tool hook to forget. Rules
 * (entity b05c48df): every call counts, reads and writes, successes and
 * errors; read-only keys are counted the same; nothing goes to `audit_log`,
 * real-time or the write budget; arguments are never stored (only the tool
 * name, the `network_id` extracted from the parsed arguments, and the calling
 * key's id). A telemetry failure must never break the call itself — the
 * increment is fully guarded and only logs.
 *
 * The override is an untyped-through wrapper around the SDK's generic
 * `registerTool` — hence the single cast; arguments pass through untouched.
 */
function instrumentToolCalls(mcp: McpServer, rt: McpRuntime): void {
  const fileLog = rt.deps.fileLog;
  const recordMetric = (name: string, args: unknown, isError: boolean): void => {
    try {
      // `network_id` берём с верхнего уровня аргументов, а для диспетчера
      // `etn.ops` (0.8.3, задача 86ef2ff4) — из вложенного `params`, чтобы
      // телеметрия редких операций сохраняла привязку к сети.
      const a = (typeof args === 'object' && args !== null ? args : {}) as {
        network_id?: unknown;
        params?: { network_id?: unknown };
      };
      const networkId =
        typeof a.network_id === 'string'
          ? a.network_id
          : typeof a.params?.network_id === 'string'
            ? a.params.network_id
            : null;
      rt.deps.systemDb.recordToolCallMetric({
        toolName: name,
        networkId,
        apiKeyId: rt.deps.auth.keyId,
        isError,
        now: new Date().toISOString(),
      });
    } catch (err) {
      rt.deps.logger.warn({ err, tool: name }, 'mcp tool-call metric increment failed');
    }
  };
  type RegisterToolFn = McpServer['registerTool'];
  const original = mcp.registerTool.bind(mcp) as RegisterToolFn;
  const wrapped = ((name: string, config: Parameters<RegisterToolFn>[1], cb: never) => {
    const timedCb = async (...args: unknown[]) => {
      const startedAt = performance.now();
      try {
        const result = await (cb as unknown as (...a: unknown[]) => unknown)(...args);
        recordMetric(name, args[0], isToolErrorResult(result));
        return result;
      } catch (err) {
        recordMetric(name, args[0], true);
        throw err;
      } finally {
        fileLog?.mcpToolCall(name, performance.now() - startedAt);
      }
    };
    return (original as unknown as (n: string, c: unknown, f: unknown) => unknown)(
      name,
      config,
      timedCb,
    ) as ReturnType<RegisterToolFn>;
  }) as unknown as RegisterToolFn;
  mcp.registerTool = wrapped;
}

/** Whether a tool-callback result represents a failed call (`runTool` marks
 *  domain/schema errors with `isError: true`; a thrown error is handled by the
 *  wrapper's catch arm). */
function isToolErrorResult(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { isError?: unknown }).isError === true
  );
}

/**
 * Распознать `ref`, положенный ВНУТРЬ блока `thought` (ошибка f87ca85d).
 *
 * Прежнее описание инструмента читалось как «блок `thought` обязан нести
 * `ref`», и агенты клали поле внутрь блока. Схема элемента — `.strict()`,
 * поэтому zod отбрасывал ключ и отдавал голое «Неизвестные поля: ref» без
 * указания правильного места. Пока аргументы сырые, ищем такой `ref` и
 * отвечаем `VALIDATION_ERROR` с уровнем элемента и корректным примером.
 */
function misplacedRefError(items: unknown[]): EtnError | null {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const record = item as { ref?: unknown; thought?: unknown };
    if (record.ref !== undefined) continue;
    const thought = record.thought;
    if (typeof thought !== 'object' || thought === null || Array.isArray(thought)) continue;
    if (!Object.prototype.hasOwnProperty.call(thought, 'ref')) continue;
    return new EtnError(
      'VALIDATION_ERROR',
      `the ref of a new thought is set at the thoughts[${index}] item level, next to the ` +
        "`thought` block, not inside it: `{ \"ref\": \"a\", \"thought\": { \"title\": \"…\" } }`. " +
        "Inside `thought` there is no `ref` field — move it to the item.",
      {
        field: `thoughts.${index}.thought.ref`,
        correct_field: `thoughts.${index}.ref`,
        example: { ref: 'a', thought: { title: '…' } },
        how_to: 'etn.how_to_write_batch',
      },
    );
  }
  return null;
}

/**
 * Распознать неинформативный сбой разбора аргументов КРУПНОГО вызова и
 * заменить его понятной ошибкой (ошибка a64c66f7-8c7a-431d-a91b-90a57b99928f).
 *
 * Симптом: длинный `etn.thoughts.write` с экранированием приходил на сервер
 * как `thoughts`, переданный СТРОКОЙ, и отвергался либо хостом («thoughts
 * expected as array but provided as string»), либо общей схемой — без
 * указания причины и лимита. Здесь, пока аргументы ещё сырые, проверяем тип
 * `thoughts` ДО канонической валидации и отдаём `VALIDATION_ERROR` с полем,
 * полученным типом, причиной и лимитом батча. Там же — подсказка для `ref`,
 * положенного внутрь `thought` ({@link misplacedRefError}, ошибка f87ca85d).
 *
 * Транспортные лимиты, о которых стоит помнить вызывающему: тело POST /mcp —
 * 10 МиБ (`MAX_MCP_BODY_BYTES` в `http.ts`); на отдельном `ETN_MCP_PORT` тот же
 * предел. Дробить вызов на батчи по `MCP_MAX_THOUGHTS_PER_WRITE` мыслей — и
 * штатный, и рекомендованный способ обхода.
 */
function preflightToolArgs(name: string, args: unknown): EtnError | null {
  if (name !== 'etn.thoughts.write') return null;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  const thoughts = (args as { thoughts?: unknown }).thoughts;
  if (thoughts === undefined) return null;
  if (Array.isArray(thoughts)) return misplacedRefError(thoughts);
  const received = thoughts === null ? 'null' : typeof thoughts;
  return new EtnError(
    'VALIDATION_ERROR',
    `thoughts must be an array, but ${received} was received — the argument was probably passed ` +
      `as a JSON string or truncated because of payload size/escaping. ` +
      `Split the call: at most ${MCP_MAX_THOUGHTS_PER_WRITE} thoughts per batch, ` +
      `large texts — in separate calls (step by step — etn.guide { topic: "how_to_write_batch" }).`,
    {
      field: 'thoughts',
      received,
      max_items: MCP_MAX_THOUGHTS_PER_WRITE,
      how_to: 'etn.how_to_write_batch',
    },
  );
}

/**
 * Инструмент объявлен read-only в витрине (аннотации O7, `MCP_TOOL_NAMES`)?
 *
 * Единственный источник «этот инструмент только читает» — таблица
 * `MCP_TOOL_ANNOTATIONS` из `@etn/shared`: своего списка изменяющих
 * инструментов гейт обслуживания не заводит. Инструмент без аннотации
 * считается изменяющим (fail-closed): новый read-only инструмент обязан
 * объявить `readOnlyHint: true` вместе с регистрацией.
 */
function isReadOnlyTool(name: string): boolean {
  return MCP_TOOL_ANNOTATIONS[name as McpToolName]?.readOnlyHint === true;
}

/**
 * Единая валидация входа (задача c9d5f21e, веха 8 версии 0.8.2): SDK
 * проверяет `inputSchema` инструмента ДО вызова обработчика и на неудаче
 * возвращает собственный английский текст. Перехватчик регистрирует
 * `tools/call`-обёртку поверх SDK-обработчика: вход каждого инструмента
 * сначала валидируется его контрактом из {@link contractFor}, и одинаковый
 * невалидный вход даёт тот же код и то же сообщение, что REST — в
 * стандартном MCP-виде `ETN error [VALIDATION_ERROR]: …`.
 *
 * Точка подключения — патч `mcp.server.setRequestHandler` ДО первой
 * регистрации инструмента: SDK ставит свой `tools/call`-обработчик при
 * первом `registerTool`, и обёртка ложится вокруг него (тот же приём, что
 * `instrumentToolCalls` использует для `registerTool`).
 *
 * Там же — гейт обслуживания сервера (задача 2f599b67, требование f84db18e):
 * изменяющий инструмент отвечает `SERVER_UPDATING` до валидации и выполнения,
 * читающие проходят; `etn.ops` проверяется по флагу своего действия в
 * `tools/ops.ts` (read-only задан на уровне действия, а не инструмента).
 *
 * Там же (ошибка d8893a1f) — единая нормализация коротких id мыслей: после
 * успешной валидации аргументы прогоняются через {@link normalizeThoughtIdArgs},
 * и обработчик видит только полные id. SQL за этим не следует — он остаётся
 * в домене (см. `mcp/id-args.ts`).
 */
function installCanonicalToolValidation(mcp: McpServer, rt: McpRuntime): void {
  const server = mcp.server;
  const original = server.setRequestHandler.bind(server);
  const methodOf = (schema: unknown): string | undefined => {
    const shape = (schema as { shape?: { method?: { value?: unknown } } })?.shape;
    return shape?.method?.value === undefined ? undefined : String(shape.method.value);
  };
  const wrapped = ((requestSchema: unknown, handler: unknown) => {
    if (methodOf(requestSchema) === 'tools/call') {
      const inner = handler as (request: unknown, extra: unknown) => Promise<unknown> | unknown;
      const validating = (request: unknown, extra: unknown): Promise<unknown> | unknown => {
        const params = (request as { params?: ToolCallParams }).params;
        // `arguments` в `tools/call` — необязательное поле протокола MCP
        // (ошибка 6e88635e): беспараметровый инструмент вызывается и без него.
        // Нормализация подставляет `{}` ДО валидации и только вместо
        // отсутствующего поля; правило `=== undefined` и причина, по которой
        // здесь не годится `??=`, — в `tool-call-args.ts`.
        if (params !== undefined) {
          normalizeToolCallArguments(params);
        }
        const name = typeof params?.name === 'string' ? params.name : undefined;
        if (name !== undefined && name !== 'etn.ops' && !isReadOnlyTool(name)) {
          const rejection = serverUpdatingToolResult(rt);
          if (rejection !== null) {
            return rejection;
          }
        }
        if (name !== undefined) {
          const preflight = preflightToolArgs(name, params?.arguments);
          if (preflight !== null) {
            return { content: [{ type: 'text', text: etnErrorText(preflight) }], isError: true };
          }
        }
        const contract = name === undefined ? undefined : contractFor(name);
        if (contract !== undefined) {
          const err = mcpValidationError(contract, params?.arguments);
          if (err !== null) {
            return {
              content: [{ type: 'text', text: etnErrorText(err) }],
              isError: true,
            };
          }
        }
        if (name !== undefined) {
          try {
            normalizeThoughtIdArgs(rt, name, params?.arguments);
          } catch (e) {
            return { content: [{ type: 'text', text: etnErrorText(e) }], isError: true };
          }
        }
        return inner(request, extra);
      };
      return original(requestSchema as never, validating as never);
    }
    return original(requestSchema as never, handler as never);
  }) as unknown as typeof server.setRequestHandler;
  server.setRequestHandler = wrapped;
}

/**
 * Assemble an SDK {@link McpServer} over the given runtime (deps + auth +
 * limits). Registration order is fixed: resources, tools, prompts.
 */
export function buildEtnMcpServer(rt: McpRuntime): McpServer {
  const mcp = new McpServer(
    { name: MCP_SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: {
        resources: { listChanged: false },
        tools: { listChanged: false },
        prompts: { listChanged: false },
      },
      instructions: MCP_INSTRUCTIONS,
    },
  );
  instrumentToolCalls(mcp, rt);
  installCanonicalToolValidation(mcp, rt);
  registerResources(mcp, rt);
  registerTools(mcp, rt);
  registerPrompts(mcp, rt);
  return mcp;
}

/** Build the runtime (resolves L1 limits) and hand it to the SDK builder. */
export function createMcpServerFromRuntime(deps: Parameters<typeof createRuntime>[0]): McpServer {
  return buildEtnMcpServer(createRuntime(deps));
}
