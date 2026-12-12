/**
 * MCP StreamableHTTP endpoint tests (F1 DoD, F2 auth).
 *
 * Builds the real Fastify server with `ETN_MCP_ENABLED=1` semantics
 * (`config.mcp.enabled`), then drives the MCP handshake over `app.inject`:
 * initialize → session id → tools/list → callTool. Auth failures (missing,
 * invalid, read-only keys) and session protocol violations are checked.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';

import {
  DEFAULT_MCP_SESSION_IDLE_TTL_MS,
  DEFAULT_UPDATE_CONFIG,
} from '../src/config.js';
import type { ServerConfig } from '../src/config.js';
import { resolveClientChannel } from '../src/version.js';
import { SystemDb } from '../src/db/system-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { systemMigrationsDir } from '../src/paths.js';
import { createServer } from '../src/http/server.js';
import { handleMcpNodeRequest } from '../src/mcp/http.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createLogger } from '../src/logger.js';
import { MCP_TOOL_NAMES, parseSemver } from '@etn/shared';

import { nativeAvailable } from './mcp-helpers.js';

/** JSON-RPC initialize request body (protocol version of the current SDK era). */
function initializeBody(): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'etn-http-test', version: '0.0.1' },
    },
  };
}

/**
 * Предел тела POST /mcp — 10 МиБ на обоих путях (ошибка 4be85dc3): столько же,
 * сколько у выделенного `ETN_MCP_PORT` (`MAX_MCP_BODY_BYTES` в
 * `server/src/mcp/http.ts`).
 */
const MCP_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

/**
 * Канонический текст отказа «тело больше предела». Одна формулировка на оба
 * пути (основной порт и `ETN_MCP_PORT`): предел и совет дробить батч.
 */
const MCP_BODY_TOO_LARGE_MESSAGE =
  'MCP request body exceeds the 10 MiB limit; split the call into smaller ' +
  'batches (e.g. fewer thoughts[] items per etn.thoughts.write).';

/** `initialize` JSON, добитый пробелами до точного размера в байтах (ASCII). */
function paddedInitialize(size: number): string {
  const base = JSON.stringify(initializeBody());
  assert.ok(base.length <= size, 'размер тела меньше базового initialize');
  return base + ' '.repeat(size - base.length);
}

/** A running app with MCP enabled and one admin key. */
async function buildHttpContext(): Promise<{
  app: FastifyInstance;
  sys: SystemDb;
  dataDir: string;
  adminKey: string;
  readOnlyKey: string;
  networkId: string;
  homeId: string;
}> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-http-'));
  const db: Database.Database = new DatabaseConstructor(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, systemMigrationsDir());
  const sys = new SystemDb(db);

  const adminId = randomUUID();
  sys.createUser({
    id: adminId,
    username: 'admin',
    displayName: 'Admin',
    isAdmin: true,
    isFirstUser: true,
  });
  const key = generateApiKey();
  sys.createApiKey({
    id: randomUUID(),
    userId: adminId,
    label: 'http',
    keyHash: hashApiKey(key.key),
    keyPrefix: key.keyPrefix,
  });
  const ro = generateApiKey();
  sys.createApiKey({
    id: randomUUID(),
    userId: adminId,
    label: 'http-ro',
    keyHash: hashApiKey(ro.key),
    keyPrefix: ro.keyPrefix,
    readOnly: true,
  });

  const config: ServerConfig = {
    dataDir,
    host: '127.0.0.1',
    port: 0,
    tls: null,
    logLevel: 'silent',
    mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
    readerPool: { size: 1, taskTimeoutMs: 30000 },
  // Фоновый чекпойнт WAL в тестах выключен: сеть чекпойнтит сам тест.
  walCheckpoint: { intervalMs: 0 },
  // Пул записи в тестах выключен: пути записи переводит отдельная задача (c8920d04).
  writePool: { size: 0, taskTimeoutMs: 120000, idleEvictionMs: 30000 },
  clientChannel: resolveClientChannel({}),
  update: DEFAULT_UPDATE_CONFIG,
  allowExternalAttachmentPaths: false,
  deployment: 'standalone',
  };
  const app = await createServer({ config, systemDb: sys, logger: createLogger('silent') });

  // Create a real network so tool calls have something to touch.
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/networks',
    headers: { authorization: `Bearer ${key.key}` },
    payload: { display_name: 'Net' },
  });
  assert.equal(created.statusCode, 201);
  const networkId = (created.json().data as { id: string }).id;
  const { openNetworkDb } = await import('../src/db/network-db.js');
  const ndb = openNetworkDb(dataDir, networkId);
  const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
    id: string;
  };

  return { app, sys, dataDir, adminKey: key.key, readOnlyKey: ro.key, networkId, homeId: home.id };
}

async function closeHttpContext(ctx: Awaited<ReturnType<typeof buildHttpContext>>): Promise<void> {
  await ctx.app.close();
  const { closeNetworkDb } = await import('../src/db/network-db.js');
  closeNetworkDb(ctx.networkId);
  ctx.sys.close();
  fs.rmSync(ctx.dataDir, { recursive: true, force: true });
}

describe('MCP HTTP endpoint (F1/F2)', { skip: !nativeAvailable() }, () => {
  it('initialize creates a session; tools/list returns the catalogue', async () => {
    const ctx = await buildHttpContext();
    try {
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200, init.body);
      const sessionId = init.headers['mcp-session-id'];
      assert.ok(typeof sessionId === 'string' && sessionId !== '', 'expected Mcp-Session-Id');

      const listed = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': sessionId as string,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      });
      assert.equal(listed.statusCode, 200, listed.body);
      const names = (listed.json().result.tools as Array<{ name: string }>)
        .map((t) => t.name)
        .sort();
      assert.deepEqual(names, [...MCP_TOOL_NAMES].sort());

      // A tool call in the same session works.
      const called = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': sessionId as string,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
          },
        },
      });
      assert.equal(called.statusCode, 200, called.body);
      const content = called.json().result.content as Array<{ type: string; text: string }>;
      assert.ok(content.length > 0);
      const thought = JSON.parse(content[0]!.text) as { title: string };
      assert.equal(thought.title, 'HOME');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('MCP не проходит проверку версии desktop-клиента: 426 к /mcp не применяется', async () => {
    const ctx = await buildHttpContext();
    try {
      // Версия заведомо вне client_compatibility сервера: REST с такими
      // заголовками получил бы 426 на изменяющем запросе (задача c3f33e6a),
      // но у MCP собственный транспорт (требование e5e8d1da, ADR 6ded6a87).
      const channel = resolveClientChannel({});
      const lower = parseSemver(channel.min_client);
      assert.ok(lower !== null, 'min_client обязан быть версией');
      const incompatible = `${lower.major}.${lower.minor + 1}.0`;
      const clientHeaders = { 'client-id': 'mcp-version-probe', 'client-version': incompatible };

      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...clientHeaders,
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200, init.body);
      const sessionId = init.headers['mcp-session-id'] as string;

      const called = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...clientHeaders,
        },
        payload: {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: {
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'mcp', thought: { title: 'MCP без проверки версии' } }],
            },
          },
        },
      });
      assert.equal(called.statusCode, 200, called.body);
      const content = called.json().result.content as Array<{ type: string; text: string }>;
      assert.doesNotMatch(content[0]!.text, /CLIENT_VERSION_UNSUPPORTED/);
      // Изменение реально произошло: мысль создана, а не отклонена guard'ом.
      const written = JSON.parse(content[0]!.text) as {
        items: Array<{ thought_action: string; id: string }>;
      };
      assert.equal(written.items[0]?.thought_action, 'created');
      assert.equal(typeof written.items[0]?.id, 'string');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('rejects missing or invalid keys with 401', async () => {
    const ctx = await buildHttpContext();
    try {
      const missing = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        payload: initializeBody(),
      });
      assert.equal(missing.statusCode, 401);
      assert.equal(missing.json().error.code, 'UNAUTHORIZED');

      const bogus = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: 'Bearer etn_deadbeef000000000000000000000000',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(bogus.statusCode, 401);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('enforces session protocol: no session id, unknown session, GET without stream', async () => {
    const ctx = await buildHttpContext();
    try {
      const noSession = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      });
      assert.equal(noSession.statusCode, 400);

      const bogusSession = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': '00000000-0000-0000-0000-000000000000',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      });
      assert.equal(bogusSession.statusCode, 404);
      // Каноническое тело отказа: по нему клиент понимает, что нужен re-initialize.
      const bogusError = bogusSession.json().error as { code?: string; message?: string };
      assert.equal(bogusError.code, 'NOT_FOUND');
      assert.match(bogusError.message ?? '', /re-run initialize/);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('DELETE /mcp завершает живую сессию; 404 — только для неизвестной (Fastify-маршрут)', async () => {
    const ctx = await buildHttpContext();
    try {
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200, init.body);
      const sessionId = init.headers['mcp-session-id'] as string;
      assert.ok(typeof sessionId === 'string' && sessionId !== '', 'expected Mcp-Session-Id');

      const del = await ctx.app.inject({
        method: 'DELETE',
        url: '/mcp',
        headers: { authorization: `Bearer ${ctx.adminKey}`, 'mcp-session-id': sessionId },
      });
      assert.ok(
        del.statusCode === 200 || del.statusCode === 204,
        `DELETE живой сессии: ${del.statusCode} ${del.body}`,
      );

      // Сессия закрыта и забыта: повторный DELETE и POST с тем же id — 404,
      // закрытый транспорт не переиспользуется.
      const repeat = await ctx.app.inject({
        method: 'DELETE',
        url: '/mcp',
        headers: { authorization: `Bearer ${ctx.adminKey}`, 'mcp-session-id': sessionId },
      });
      assert.equal(repeat.statusCode, 404, repeat.body);
      assert.equal(repeat.json().error.code, 'NOT_FOUND', repeat.body);

      const reused = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} },
      });
      assert.equal(reused.statusCode, 404, reused.body);
      assert.equal(reused.json().error.code, 'NOT_FOUND', reused.body);

      const unknown = await ctx.app.inject({
        method: 'DELETE',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': '00000000-0000-0000-0000-000000000000',
        },
      });
      assert.equal(unknown.statusCode, 404, unknown.body);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('выделенный слушатель ETN_MCP_PORT завершает сессию по DELETE так же, как /mcp', async () => {
    const ctx = await buildHttpContext();
    const listener = http.createServer((req, res) => {
      void handleMcpNodeRequest(ctx.app.mcpHttp, req, res).catch(() => {
        res.destroy();
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', () => resolve());
      });
      const { port } = listener.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/mcp`;
      const call = async (
        method: string,
        headers: Record<string, string>,
        body?: string,
      ): Promise<{ status: number; text: string; sessionId: string | null }> => {
        const res = await fetch(url, { method, headers, body });
        return {
          status: res.status,
          text: await res.text(),
          sessionId: res.headers.get('mcp-session-id'),
        };
      };

      const init = await call(
        'POST',
        {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        JSON.stringify(initializeBody()),
      );
      assert.equal(init.status, 200, init.text);
      const sessionId = init.sessionId;
      assert.ok(sessionId !== null && sessionId !== '', 'expected Mcp-Session-Id');

      const del = await call('DELETE', {
        authorization: `Bearer ${ctx.adminKey}`,
        'mcp-session-id': sessionId,
      });
      assert.ok(
        del.status === 200 || del.status === 204,
        `DELETE живой сессии: ${del.status} ${del.text}`,
      );

      const repeat = await call('DELETE', {
        authorization: `Bearer ${ctx.adminKey}`,
        'mcp-session-id': sessionId,
      });
      assert.equal(repeat.status, 404, repeat.text);
      assert.match(repeat.text, /"code":"NOT_FOUND"/);

      const reused = await call(
        'POST',
        {
          authorization: `Bearer ${ctx.adminKey}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/list', params: {} }),
      );
      assert.equal(reused.status, 404, reused.text);
      assert.match(reused.text, /"code":"NOT_FOUND"/);

      const unknown = await call('DELETE', {
        authorization: `Bearer ${ctx.adminKey}`,
        'mcp-session-id': '00000000-0000-0000-0000-000000000000',
      });
      assert.equal(unknown.status, 404, unknown.text);
    } finally {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      await closeHttpContext(ctx);
    }
  });

  it('ответ на POST приходит телом того же запроса, а GET SSE-поток пуст (enableJsonResponse)', async () => {
    const ctx = await buildHttpContext();
    try {
      await ctx.app.listen({ host: '127.0.0.1', port: 0 });
      const address = ctx.app.server.address();
      assert.ok(address !== null && typeof address !== 'string', 'expected a listening port');
      const base = `http://127.0.0.1:${address.port}/mcp`;

      const init = await fetch(base, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(initializeBody()),
      });
      const initText = await init.text();
      assert.equal(init.status, 200, initText);
      const sessionId = init.headers.get('mcp-session-id');
      assert.ok(sessionId !== null && sessionId !== '', 'expected Mcp-Session-Id');

      // Стоячий GET SSE-поток сессии — канал server-initiated сообщений.
      const abort = new AbortController();
      const chunks: string[] = [];
      let readLoop: Promise<void> = Promise.resolve();
      try {
        const sse = await fetch(base, {
          method: 'GET',
          headers: {
            authorization: `Bearer ${ctx.adminKey}`,
            accept: 'text/event-stream',
            'mcp-session-id': sessionId,
          },
          signal: abort.signal,
        });
        assert.equal(sse.status, 200);
        assert.match(sse.headers.get('content-type') ?? '', /^text\/event-stream/);
        const reader = sse.body?.getReader();
        readLoop = (async () => {
          if (reader === undefined) return;
          const decoder = new TextDecoder();
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              chunks.push(decoder.decode(value));
            }
          } catch {
            // Поток оборван abort'ом — ожидаемо.
          }
        })();

        const call = await fetch(base, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ctx.adminKey}`,
            'mcp-session-id': sessionId,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 7,
            method: 'tools/call',
            params: {
              name: 'etn.thoughts.get',
              arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
            },
          }),
        });
        const callText = await call.text();
        assert.equal(call.status, 200, callText);
        assert.match(call.headers.get('content-type') ?? '', /^application\/json/);
        const payload = JSON.parse(callText) as { id?: unknown; result?: unknown };
        assert.equal(payload.id, 7, callText);
        assert.ok('result' in payload, callText);

        // Даём серверу возможность что-то отправить в GET-поток.
        await new Promise((resolve) => setTimeout(resolve, 300));
      } finally {
        // Обрыв стоячего потока до закрытия приложения: иначе close() ждёт соединение.
        abort.abort();
        await readLoop;
      }
      assert.equal(chunks.join(''), '', 'ответы на запросы не должны уходить в GET SSE-поток');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('read-only key authenticates but mutating tools are rejected (F2)', async () => {
    const ctx = await buildHttpContext();
    try {
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.readOnlyKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200);
      const sessionId = init.headers['mcp-session-id'] as string;

      const called = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.readOnlyKey}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'x', thought: { title: 'Нет' } }],
            },
          },
        },
      });
      assert.equal(called.statusCode, 200);
      const content = called.json().result.content as Array<{ type: string; text: string }>;
      assert.match(content[0]!.text, /read-only/);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('во время обслуживания /mcp не перехватывается REST-503: чтение работает, запись — SERVER_UPDATING', async () => {
    const ctx = await buildHttpContext();
    try {
      await ctx.app.maintenance.beginUpdating({ target_version: '0.99.0', retry_after: 60 });

      // Общий REST-гейт изменяющий REST-запрос уже отклоняет…
      const rest = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/networks',
        headers: { authorization: `Bearer ${ctx.adminKey}` },
        payload: { display_name: 'Нет' },
      });
      assert.equal(rest.statusCode, 503, rest.body);
      assert.equal(rest.json().error.code, 'SERVER_UPDATING');

      // …а `/mcp` не перехватывается: initialize и чтение проходят.
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200, init.body);
      const sessionId = init.headers['mcp-session-id'] as string;

      const call = async (
        id: number,
        name: string,
        args: Record<string, unknown>,
      ): Promise<{ statusCode: number; body: string; json: () => Record<string, unknown> }> => {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            authorization: `Bearer ${ctx.adminKey}`,
            'mcp-session-id': sessionId,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
        });
        return { statusCode: res.statusCode, body: res.body, json: () => res.json() };
      };

      const read = await call(2, 'etn.thoughts.get', {
        network_id: ctx.networkId,
        thought_id: ctx.homeId,
      });
      assert.equal(read.statusCode, 200, read.body);
      const readResult = read.json().result as { content: Array<{ text: string }>; isError?: boolean };
      assert.equal(readResult.isError, undefined, readResult.content[0]!.text);

      const write = await call(3, 'etn.thoughts.write', {
        network_id: ctx.networkId,
        thoughts: [{ ref: 'x', thought: { title: 'Нет' } }],
      });
      assert.equal(write.statusCode, 200, write.body);
      const writeResult = write.json().result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      assert.equal(writeResult.isError, true);
      assert.match(writeResult.content[0]!.text, /ETN error \[SERVER_UPDATING\]/);
      assert.match(writeResult.content[0]!.text, /"retry_after":60/);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('тело POST /mcp между 1 и 10 МиБ доходит до обработчика на основном порту', async () => {
    const ctx = await buildHttpContext();
    try {
      // 2 МиБ: выше глобального bodyLimit Fastify (1 МиБ), но ниже предела /mcp.
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: paddedInitialize(2 * 1024 * 1024),
      });
      assert.equal(init.statusCode, 200, init.body.slice(0, 500));
      const sessionId = init.headers['mcp-session-id'];
      assert.ok(typeof sessionId === 'string' && sessionId !== '', 'expected Mcp-Session-Id');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('тело сверх предела — 413 VALIDATION_ERROR с текстом о пределе и request_id', async () => {
    const ctx = await buildHttpContext();
    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: paddedInitialize(MCP_BODY_LIMIT_BYTES + 1),
      });
      assert.equal(res.statusCode, 413, res.body.slice(0, 300));
      const error = res.json().error as { code?: string; message?: string; request_id?: string };
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.equal(error.message, MCP_BODY_TOO_LARGE_MESSAGE);
      assert.equal(typeof error.request_id, 'string');
      assert.notEqual(error.request_id, '');
      // Тот же идентификатор, что уходит клиенту заголовком (общий конвейер).
      assert.equal(error.request_id, res.headers['x-request-id']);
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('тело ровно в предел (10 МиБ) проходит', async () => {
    const ctx = await buildHttpContext();
    try {
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: paddedInitialize(MCP_BODY_LIMIT_BYTES),
      });
      assert.equal(init.statusCode, 200, init.body.slice(0, 500));
      assert.ok(typeof init.headers['mcp-session-id'] === 'string');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('текст отказа сверх предела дословно совпадает на основном порту и ETN_MCP_PORT', async () => {
    const ctx = await buildHttpContext();
    const listener = http.createServer((req, res) => {
      void handleMcpNodeRequest(ctx.app.mcpHttp, req, res).catch(() => {
        res.destroy();
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', () => resolve());
      });
      const { port } = listener.address() as AddressInfo;
      const body = paddedInitialize(MCP_BODY_LIMIT_BYTES + 1);

      const main = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: body,
      });
      assert.equal(main.statusCode, 413, main.body.slice(0, 300));
      const mainMessage = (main.json().error as { message?: string }).message;

      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body,
      });
      const text = await res.text();
      assert.equal(res.status, 413, text);
      const dedicatedMessage = (JSON.parse(text) as { error: { message?: string } }).error.message;

      assert.equal(mainMessage, MCP_BODY_TOO_LARGE_MESSAGE);
      assert.equal(dedicatedMessage, MCP_BODY_TOO_LARGE_MESSAGE);
      assert.equal(mainMessage, dedicatedMessage);
    } finally {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      await closeHttpContext(ctx);
    }
  });

  it('скоуповый обработчик ошибок /mcp не меняет отказы эндпоинта: 403 чужого ключа, 400 битого JSON', async () => {
    const ctx = await buildHttpContext();
    try {
      const init = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: initializeBody(),
      });
      assert.equal(init.statusCode, 200, init.body);
      const sessionId = init.headers['mcp-session-id'] as string;

      // Тот же пользователь, но другой ключ: сессия привязана к первому.
      const foreign = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.readOnlyKey}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 31, method: 'tools/list', params: {} },
      });
      assert.equal(foreign.statusCode, 403, foreign.body);
      assert.equal(foreign.json().error.code, 'FORBIDDEN');

      // Битый JSON по-прежнему отказ парсера тела в каноническом конверте.
      const malformed = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${ctx.adminKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: '{"jsonrpc": "2.0",',
      });
      assert.equal(malformed.statusCode, 400, malformed.body);
      assert.equal(malformed.json().error.code, 'BAD_REQUEST');
    } finally {
      await closeHttpContext(ctx);
    }
  });

  it('MCP endpoint is absent when disabled (default config)', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-off-'));
    const db: Database.Database = new DatabaseConstructor(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, systemMigrationsDir());
    const sys = new SystemDb(db);
    sys.createUser({
      id: randomUUID(),
      username: 'admin',
      displayName: null,
      isAdmin: true,
      isFirstUser: true,
    });
    try {
      const app = await createServer({
        config: {
          dataDir,
          host: '127.0.0.1',
          port: 0,
          tls: null,
          logLevel: 'silent',
          mcp: { enabled: false, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
          readerPool: { size: 1, taskTimeoutMs: 30000 },
          // Пул записи в тестах выключен: пути записи переводит отдельная
          // задача (c8920d04).
          writePool: { size: 0, taskTimeoutMs: 120000, idleEvictionMs: 30000 },
          clientChannel: resolveClientChannel({}),
          update: DEFAULT_UPDATE_CONFIG,
          allowExternalAttachmentPaths: false,
          deployment: 'standalone',
          // Фоновый чекпойнт WAL в тестах выключен: сеть чекпойнтит сам тест.
          walCheckpoint: { intervalMs: 0 },
        },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      const probe = await app.inject({ method: 'POST', url: '/mcp', payload: initializeBody() });
      assert.equal(probe.statusCode, 404);
      await app.close();
    } finally {
      sys.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
