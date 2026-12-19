/**
 * Shared helpers for MCP phase-F tests.
 *
 * Builds an in-memory `_system.db` (with migrations, so the seeded L1 settings
 * exist), an admin user with a primary and a read-only API-key, a real network
 * on a temp data directory (created through the same NetworkService the REST
 * tests use, so `data.db` with the HOME thought exists on disk), and a PubSub
 * broker. {@link connectMcpClient} links an SDK `Client` to an MCP server built
 * through the production factory {@link createMcpServer} over the in-process
 * transport pair.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import DatabaseConstructor from 'better-sqlite3';
import type Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpPromptName } from '@etn/shared';

import { SystemDb } from '../src/db/system-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { systemMigrationsDir } from '../src/paths.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { NetworkServiceImpl, type NetworkService } from '../src/domain/network-service.js';
import { createLogger, type Logger } from '../src/logger.js';
import type { MaintenanceState } from '../src/maintenance.js';
import { createApiKeyAuthProvider } from '../src/mcp/auth.js';
import { createMcpServer } from '../src/mcp/index.js';
import { PubSub } from '../src/realtime/pubsub.js';

/** True when the `better-sqlite3` native binding is available. */
export function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Fresh MCP test world: system DB, network, keys, broker. */
export interface McpTestContext {
  sys: SystemDb;
  /** Raw SQLite handle of `_system.db` (for direct settings manipulation). */
  rawDb: Database.Database;
  dataDir: string;
  pubsub: PubSub;
  adminId: string;
  adminKey: string;
  readOnlyKey: string;
  networkId: string;
  homeId: string;
}

/** Optional overrides for {@link buildMcpContext} — useful when pairing an
 * MCP server with a fixture built by the REST helpers (задача 6bcccd2b:
 * паритет `etn.activity.rollup` / `etn.activity.truncate` между REST и MCP).
 * All fields default to «свежий изолированный мир». */
export interface McpContextOverrides {
  /** Existing data directory (e.g. the temp dir of a REST context). */
  dataDir?: string;
  /** Existing network id — used together with `dataDir` to skip the fresh
   * network creation. Admin/API-key must already exist in the existing
   * `systemDb` (passed alongside). */
  networkId?: string;
  /** Existing system DB (must contain the admin user + a primary API-key). */
  systemDb?: SystemDb;
}

/** Build a fresh MCP test world, optionally reusing an existing data dir /
 * system DB / network from a parallel REST context. */
export async function buildMcpContext(overrides: McpContextOverrides = {}): Promise<McpTestContext> {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-'));

  // Reuse the REST fixture's system DB when provided — both contexts already
  // agree on the admin/api-key rows and the network membership. We hold a
  // typed alias for the private `db` field without poking it directly from
  // the outside (callers go through the helper).
  let sys: SystemDb;
  let rawDb: Database.Database;
  let adminId: string;
  let adminKey: string;
  let readOnlyKey: string;

  if (overrides.systemDb !== undefined) {
    sys = overrides.systemDb;
    rawDb = (sys as unknown as { db: Database.Database }).db;
    // The REST fixture's admin is the only user; expose its primary key by
    // walking the API-key table.
    const adminRow = rawDb
      .prepare(`SELECT user_id FROM api_keys WHERE label = 'primary' LIMIT 1`)
      .get() as { user_id: string } | undefined;
    adminId = adminRow?.user_id ?? '';
    adminKey = '';
    readOnlyKey = '';
  } else {
    rawDb = new DatabaseConstructor(':memory:');
    rawDb.pragma('foreign_keys = ON');
    runMigrations(rawDb, systemMigrationsDir());
    sys = new SystemDb(rawDb);

    adminId = randomUUID();
    sys.createUser({
      id: adminId,
      username: 'admin',
      displayName: 'Admin',
      isAdmin: true,
      isFirstUser: true,
    });
    const gen = generateApiKey();
    sys.createApiKey({
      id: randomUUID(),
      userId: adminId,
      label: 'mcp-test',
      keyHash: hashApiKey(gen.key),
      keyPrefix: gen.keyPrefix,
    });
    const ro = generateApiKey();
    sys.createApiKey({
      id: randomUUID(),
      userId: adminId,
      label: 'mcp-test-ro',
      keyHash: hashApiKey(ro.key),
      keyPrefix: ro.keyPrefix,
      readOnly: true,
    });
    adminKey = gen.key;
    readOnlyKey = ro.key;
  }

  const pubsub = new PubSub();

  let networkId: string;
  let homeId: string;
  if (overrides.networkId !== undefined) {
    networkId = overrides.networkId;
    const ndb = openNetworkDb(dataDir, networkId);
    const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as
      | { id: string }
      | undefined;
    homeId = home?.id ?? '';
  } else {
    const network = await new NetworkServiceImpl(sys, dataDir, createLogger('silent')).createNetwork(
      adminId,
      'Test Net',
    );
    networkId = network.id;
    const ndb = openNetworkDb(dataDir, network.id);
    const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
      id: string;
    };
    homeId = home.id;
  }

  return {
    sys,
    rawDb,
    dataDir,
    pubsub,
    adminId,
    adminKey,
    readOnlyKey,
    networkId,
    homeId,
  };
}

/**
 * Вторая сеть В ТОМ ЖЕ мире: тот же `dataDir` и `systemDb`, что у `ctx`.
 *
 * Production-сервер держит все сети в одном каталоге данных и одном реестре,
 * поэтому инструменты, работающие с ДВУМЯ сетями (`copy_subtree`,
 * `import.subgraph`/`export.subgraph`), обязаны видеть сеть-источник в
 * `systemDb` и открывать её по тому же `dataDir`. Два независимых
 * {@link buildMcpContext} создают разные реестры — при проверке доступа к
 * источнику (ошибка 6613839f) пара src→dst из разных миров получала бы
 * `NOT_FOUND` на существующей сети. Сеть-получатель возвращается как
 * самостоятельный контекст (свой `networkId`/`homeId`), но владеет
 * `sys`/`dataDir` базовый контекст — закрывать их дважды нельзя.
 */
export async function createSecondNetwork(
  ctx: McpTestContext,
  displayName = 'Test Net 2',
): Promise<McpTestContext> {
  const network = await new NetworkServiceImpl(
    ctx.sys,
    ctx.dataDir,
    createLogger('silent'),
  ).createNetwork(ctx.adminId, displayName);
  const ndb = openNetworkDb(ctx.dataDir, network.id);
  const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
    id: string;
  };
  return { ...ctx, networkId: network.id, homeId: home.id };
}

/** Tear down: close the network DB first, then the system DB, then the dir.
 *  When the context was built with `systemDb` / `dataDir` overrides (REST
 *  fixture shared with the MCP layer), the system DB and data directory
 *  belong to the caller — skip closing them so a parallel `closeRestContext`
 *  can run cleanly. */
export async function closeMcpContext(
  ctx: McpTestContext,
  overrides: McpContextOverrides = {},
): Promise<void> {
  closeNetworkDb(ctx.networkId);
  if (overrides.systemDb === undefined) ctx.sys.close();
  if (overrides.dataDir === undefined) fs.rmSync(ctx.dataDir, { recursive: true, force: true });
}

/** An SDK client connected to a production-built MCP server for `key`. */
export interface McpClientHandle {
  client: Client;
  close(): Promise<void>;
}

/** Настройки тестового MCP-клиента. */
export interface McpClientOptions {
  /**
   * Провайдер состояния обслуживания (задача 2f599b67): в проде его даёт
   * `createServer` для `/mcp`; тест подставляет состояние напрямую.
   */
  maintenance?: () => MaintenanceState;
  /**
   * Публичный адрес сервера (`ETN_PUBLIC_BASE_URL`, задача df30be9e): в проде
   * его даёт `config.publicBaseUrl` (HTTP-эндпоинт и stdio). Не задан —
   * `attachments.download`/`attachments.upload` отвечают `INTERNAL`.
   */
  publicBaseUrl?: string;
  /**
   * Подмена NetworkService (ошибка d25cdc0b): неожиданный сбой создания сети
   * — не-EtnError — проверяется продуктовым путём `etn.ops networks.write`
   * на заглушке, которая бросает обычный `Error` с текстом внутренней ошибки.
   */
  networkService?: NetworkService;
  /**
   * Журнал транспорта (по умолчанию — `silent`). Подмена нужна тестам
   * «внутренний текст уходит в журнал» (ошибка 9cf5a6b9): `deps.logger` — это
   * ровно тот журнал, куда пишут фасады инструментов.
   */
  logger?: Logger;
}

/**
 * Build the MCP server through {@link createMcpServer} for the given key and
 * connect an SDK client over a linked in-memory transport pair.
 */
export async function connectMcpClient(
  ctx: McpTestContext,
  key: string,
  options: McpClientOptions = {},
): Promise<McpClientHandle> {
  const authProvider = createApiKeyAuthProvider(ctx.sys);
  const auth = authProvider(key);
  assert.notEqual(auth, null, 'test key must resolve');
  const mcp = createMcpServer({
    systemDb: ctx.sys,
    dataDir: ctx.dataDir,
    pubsub: ctx.pubsub,
    authProvider,
    auth: auth!,
    logger: options.logger ?? createLogger('silent'),
    networkService:
      options.networkService ??
      new NetworkServiceImpl(ctx.sys, ctx.dataDir, createLogger('silent')),
    ...(options.maintenance === undefined ? {} : { maintenance: options.maintenance }),
    ...(options.publicBaseUrl === undefined ? {} : { publicBaseUrl: options.publicBaseUrl }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'etn-test-client', version: '0.0.1' });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await mcp.close();
    },
  };
}

/** The (non-task) tool-result shape returned by `Client.callTool`. */
export type ClientCallToolResult = Awaited<ReturnType<Client['callTool']>>;

/**
 * Полный набор аргументов промпта в wire-форме — только строки: протокол
 * `prompts/get` передаёт `Record<string, string>` (ошибка b2223e98), поэтому
 * числовые и массивные аргументы в тестах обязаны идти строкой.
 *
 * Запись типизирована `Record<McpPromptName, …>`: новый промпт без аргументов
 * в этом наборе не скомпилируется, а неизвестное имя даст явную ошибку.
 */
const WIRE_PROMPT_ARGS: Record<
  McpPromptName,
  (networkId: string, thoughtId: string) => Record<string, string>
> = {
  'etn.summarize_thought': (networkId, thoughtId) => ({ network_id: networkId, thought_id: thoughtId }),
  'etn.suggest_links': (networkId, thoughtId) => ({ network_id: networkId, thought_id: thoughtId }),
  'etn.detect_duplicates': (networkId, thoughtId) => ({
    network_id: networkId,
    seed_thought_id: thoughtId,
    radius: '2',
  }),
  'etn.generate_report': (networkId, thoughtId) => ({
    network_id: networkId,
    topic: 'проверка ссылок',
    seed_ids: thoughtId,
    radius: '2',
  }),
  'etn.how_to_merge_partial': (networkId) => ({ network_id: networkId, layer_id: 'probe-layer' }),
  'etn.how_to_purge': (networkId) => ({ network_id: networkId }),
  'etn.how_to_write_batch': (networkId) => ({ network_id: networkId }),
};

/** Wire-аргументы промпта по имени; неизвестное имя — явная ошибка. */
export function wirePromptArguments(
  name: string,
  networkId: string,
  thoughtId: string,
): Record<string, string> {
  const build = WIRE_PROMPT_ARGS[name as McpPromptName];
  if (build === undefined) throw new Error(`нет wire-аргументов для промпта ${name}`);
  return build(networkId, thoughtId);
}

/**
 * Вызвать редкую операцию через `etn.ops` (0.8.3, задача 86ef2ff4): `params` —
 * плоский объект, `confirm` — для деструктивных. Фикстуры тестов снятых
 * инструментов переведены на этот путь.
 */
export async function callOp(
  client: Client,
  action: string,
  params: Record<string, unknown> = {},
  confirm = false,
): Promise<ClientCallToolResult> {
  return client.callTool({
    name: 'etn.ops',
    arguments: { action, params, ...(confirm ? { confirm: true } : {}) },
  });
}

/** Extract the text of a tool result's first content block. */
export function toolText(result: ClientCallToolResult): string {
  if (!('content' in result)) {
    throw new Error('task-based tool result — not used in these tests');
  }
  const block = (result.content as Array<{ type?: string; text?: string }>)[0];
  assert.ok(block !== undefined && block.type === 'text', 'expected a text content block');
  assert.equal(typeof block.text, 'string');
  return block.text as string;
}

/** Parse a tool result's JSON payload. */
export function toolJson<T = unknown>(result: ClientCallToolResult): T {
  return JSON.parse(toolText(result)) as T;
}

// ---------------------------------------------------------------------------
// Миграция тестов с удалённых инструментов (веха 9, задача 937480ca)
// ---------------------------------------------------------------------------
// `etn.thoughts.create`/`update`/`set_active`/`upsert_bundle`,
// `etn.properties.set`, `etn.comments.upsert` удалены в 0.8.2 — их
// единственная замена `etn.thoughts.write`. Фикстуры тестов переведены на
// батч через эти обёртки; форма результатов совпадает со старыми
// инструментами там, где тесты на неё опирались.

/** Один элемент батча `etn.thoughts.write` (тестовое подмножество). */
export interface WriteThoughtFixture {
  ref?: string;
  thought_id?: string;
  /** Item-level правка существующей мысли (`thought_id`), взаимоисключима с `thought`. */
  title?: string;
  synonyms?: string[];
  type?: string;
  type_id?: string | null;
  active?: boolean;
  thought?: {
    title: string;
    synonyms?: string[];
    type_id?: string | null;
    type?: string;
    active?: boolean;
  };
  on_duplicate?: 'fail' | 'reuse' | 'update';
  comment?: { title?: string | null; body_md: string; valid_from?: string; valid_to?: string | null };
  chronicle?: Array<{
    title?: string | null;
    /** Необязателен (требование 26f0aa52): запись создаётся и по заголовку. */
    body_md?: string;
    valid_from?: string;
    valid_to?: string | null;
    /** Флаг «учитывать время» (0.10.1). */
    use_time?: boolean;
  }>;
  properties?: Record<string, unknown>;
  /** Явное снятие целей свойства-связи (0.17.2, блок `properties_remove`). */
  properties_remove?: Record<string, unknown>;
  /** Явная замена набора/значения (0.17.2, блок `properties_replace`). */
  properties_replace?: Record<string, unknown>;
  attachments?: Array<{
    kind: string;
    url?: string | null;
    file_path?: string | null;
    /** Данные файла (задача 75c75a2f): `mime_type` + `data_base64`. */
    mime_type?: string | null;
    data_base64?: string | null;
    title?: string | null;
    description?: string | null;
  }>;
}

/** Один элемент результата `etn.thoughts.write`. */
export interface WriteItemResult {
  id: string;
  version: number;
  thought_action: 'created' | 'updated' | 'reused';
  matched_on: string | null;
  warnings: unknown[];
  comment?: { id: string; version: number; action: 'created' | 'updated' };
  chronicle?: Array<{ id: string; version: number }>;
  properties?: Record<
    string,
    {
      id: string | null;
      targets?: string[];
      added?: Array<{ target_id: string; link_id: string; created: boolean; restored: boolean }>;
      removed?: Array<{ target_id: string; link_id: string; action: string }>;
    }
  >;
  links?: Array<{ id: string; version: number }>;
  default_link_ids?: string[];
  attachments?: Array<{ id: string }>;
}

/** Результат `etn.thoughts.write`. */
export interface WriteToolResult {
  items: WriteItemResult[];
  warnings: unknown[];
  layer: { id: string; title: string };
  request_id?: string;
}

/** Вызвать `etn.thoughts.write` и распарсить результат. */
export async function callWrite(
  client: Client,
  networkId: string,
  thoughts: WriteThoughtFixture[],
): Promise<WriteToolResult> {
  const result = await client.callTool({
    name: 'etn.thoughts.write',
    arguments: { network_id: networkId, thoughts },
  });
  assert.equal(result.isError, undefined, toolText(result));
  return toolJson<WriteToolResult>(result);
}

/** Замена удалённого `etn.thoughts.create`: одна мысль через батч.
 *
 *  `link` ставит структурную связь значением свойства-связи (снятый в 0.17.2
 *  параметр `links[]`, задача b6c867d4): `parent` — «Родители» (цель становится
 *  родителем созданной мысли), `child` — «Потомки» (цель становится потомком).
 */
export async function createThoughtViaWrite(
  client: Client,
  networkId: string,
  args: {
    title: string;
    synonyms?: string[];
    type_id?: string | null;
    type?: string;
    active?: boolean;
    link?: { direction: 'parent' | 'child'; target_thought_id: string };
    properties?: Record<string, unknown>;
    comment?: { body_md: string };
  },
): Promise<{ id: string; version: number }> {
  const linkProperties =
    args.link === undefined
      ? {}
      : {
          [args.link.direction === 'parent' ? 'Родители' : 'Потомки']:
            args.link.target_thought_id,
        };
  const properties =
    args.properties === undefined && args.link === undefined
      ? undefined
      : { ...(args.properties ?? {}), ...linkProperties };
  const result = await callWrite(client, networkId, [
    {
      ref: 'created',
      thought: {
        title: args.title,
        ...(args.synonyms === undefined ? {} : { synonyms: args.synonyms }),
        ...(args.type_id === undefined ? {} : { type_id: args.type_id }),
        ...(args.type === undefined ? {} : { type: args.type }),
        ...(args.active === undefined ? {} : { active: args.active }),
      },
      ...(args.comment === undefined ? {} : { comment: { body_md: args.comment.body_md } }),
      ...(properties === undefined ? {} : { properties }),
    },
  ]);
  return { id: result.items[0]!.id, version: result.items[0]!.version };
}

/** Замена удалённого `etn.properties.set`: свойства через батч. */
export async function setPropertiesViaWrite(
  client: Client,
  networkId: string,
  ownerId: string,
  properties: Record<string, unknown>,
): Promise<{ id: string; version: number }> {
  const result = await callWrite(client, networkId, [
    { thought_id: ownerId, properties },
  ]);
  return { id: result.items[0]!.id, version: result.items[0]!.version };
}

/** Замена удалённого `etn.comments.upsert`: постоянный комментарий через батч. */
export async function upsertPermanentViaWrite(
  client: Client,
  networkId: string,
  ownerId: string,
  bodyMd: string,
): Promise<{ id: string; version: number; action: 'created' | 'updated' }> {
  const result = await callWrite(client, networkId, [
    { thought_id: ownerId, comment: { body_md: bodyMd } },
  ]);
  const comment = result.items[0]!.comment!;
  return { id: comment.id, version: comment.version, action: comment.action };
}

/** Замена удалённого `etn.comments.upsert` (kind=chronological): хроника через батч. */
export async function addChronicleViaWrite(
  client: Client,
  networkId: string,
  ownerId: string,
  bodyMd: string,
  validFrom?: string,
): Promise<{ id: string; version: number }> {
  const result = await callWrite(client, networkId, [
    {
      thought_id: ownerId,
      chronicle: [{ body_md: bodyMd, ...(validFrom === undefined ? {} : { valid_from: validFrom }) }],
    },
  ]);
  const entry = result.items[0]!.chronicle![0]!;
  return { id: entry.id, version: entry.version };
}
