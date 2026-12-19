/**
 * Проводка настройки `ETN_ALLOW_EXTERNAL_EXPORT_PATHS` в MCP stdio (ошибка
 * 7fe66e8e, круг 1, версия 0.17.3).
 *
 * Поднятый `etn mcp` читает настройку из конфига CLI и передаёт её через
 * `runStdioMcp` в `McpDeps`: с `ETN_ALLOW_EXTERNAL_EXPORT_PATHS=1` внешний
 * файл `destination.etnx_file` в `export.subgraph` пишется, без настройки —
 * `FORBIDDEN` с `details.reason = "outside_export_dir"`. Снятие проводки в
 * `cli.ts` или `stdio.ts` краснит этот тест.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { SystemDb } from '../src/db/system-db.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createLogger } from '../src/logger.js';
import { callOp, nativeAvailable, toolText } from './mcp-helpers.js';
import { removeTempDir, watchTransportClose } from './process-helpers.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_FILE = path.join(SERVER_DIR, '..', 'src', 'cli.ts');

/** Детали MCP-ошибки `Details: {...}` из текста ответа инструмента. */
function errorDetails(text: string): Record<string, unknown> {
  const marker = 'Details: ';
  const index = text.indexOf(marker);
  assert.ok(index >= 0, `в ошибке нет блока Details: ${text}`);
  return JSON.parse(text.slice(index + marker.length)) as Record<string, unknown>;
}

/** Мир stdio-пробы: файловая `_system.db`, администратор, ключ, сеть и HOME. */
async function seedStdioWorld(
  dataDir: string,
): Promise<{ key: string; networkId: string; homeId: string }> {
  const log = createLogger('silent');
  const sys = SystemDb.open(dataDir, log);
  try {
    const adminId = randomUUID();
    sys.createUser({
      id: adminId,
      username: 'stdio-export-boundary',
      displayName: 'Stdio Export Boundary',
      isAdmin: true,
      isFirstUser: true,
    });
    const gen = generateApiKey();
    sys.createApiKey({
      id: randomUUID(),
      userId: adminId,
      label: 'primary',
      keyHash: hashApiKey(gen.key),
      keyPrefix: gen.keyPrefix,
    });
    const network = await new NetworkServiceImpl(sys, dataDir, log).createNetwork(
      adminId,
      'Stdio Export Boundary Net',
    );
    const ndb = openNetworkDb(dataDir, network.id);
    const home = ndb
      .prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1')
      .get() as { id: string };
    // Соединение теста отпускает файл: с сетью дальше работает только
    // дочерний `etn mcp` (на Windows открытый дескриптор мешает удалению).
    closeNetworkDb(network.id);
    return { key: gen.key, networkId: network.id, homeId: home.id };
  } finally {
    sys.close();
  }
}

/** Вызвать `export.subgraph` через настоящий `etn mcp` (stdio) и вернуть ответ. */
async function callExportViaStdio(
  dataDir: string,
  world: { key: string; networkId: string; homeId: string },
  filePath: string,
  allowExternalExportPaths: boolean | undefined,
): Promise<{ isError: unknown; text: string }> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name.toUpperCase() === 'ETN_ALLOW_EXTERNAL_EXPORT_PATHS') continue;
    env[name] = value;
  }
  env.ETN_DATA_DIR = dataDir;
  env.ETN_API_KEY = world.key;
  if (allowExternalExportPaths !== undefined) {
    env.ETN_ALLOW_EXTERNAL_EXPORT_PATHS = allowExternalExportPaths ? '1' : '0';
  }
  let client: Client | null = null;
  let transportClosed: Promise<void> | null = null;
  let connected = false;
  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', CLI_FILE, 'mcp'],
      cwd: path.join(SERVER_DIR, '..'),
      env,
      stderr: 'pipe',
    });
    transportClosed = watchTransportClose(transport);
    client = new Client(
      { name: 'etn-stdio-export-boundary', version: '0.0.1' },
      { capabilities: {} },
    );
    await client.connect(transport);
    connected = true;
    const result = await callOp(client, 'export.subgraph', {
      network_id: world.networkId,
      seed_ids: [world.homeId],
      radius: 0,
      format: 'etnx',
      destination: { kind: 'etnx_file', path: filePath },
    });
    return { isError: result.isError, text: toolText(result) };
  } finally {
    if (client !== null) await client.close();
    if (connected && transportClosed !== null) await transportClosed;
  }
}

describe(
  'MCP stdio: ETN_ALLOW_EXTERNAL_EXPORT_PATHS для destination.etnx_file (7fe66e8e)',
  { skip: !nativeAvailable() },
  () => {
    it('ETN_ALLOW_EXTERNAL_EXPORT_PATHS=1: внешний путь в export.subgraph пишется', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-export-flag-'));
      const dataDir = path.join(root, 'data');
      const outsideDir = path.join(root, 'outside');
      fs.mkdirSync(outsideDir, { recursive: true });
      try {
        const world = await seedStdioWorld(dataDir);
        const outsidePath = path.join(outsideDir, 'external.etnx');
        assert.equal(fs.existsSync(outsidePath), false, 'внешнего файла ещё нет');
        const result = await callExportViaStdio(dataDir, world, outsidePath, true);
        assert.equal(result.isError, undefined, result.text);
        const data = JSON.parse(result.text) as { path?: string; size?: number };
        assert.equal(data.path, outsidePath);
        assert.ok((data.size ?? 0) > 0, 'size положительный');
        assert.equal(
          fs.existsSync(outsidePath),
          true,
          'внешний файл записан при включённой настройке',
        );
        assert.ok(fs.statSync(outsidePath).size > 0, 'архив не пуст');
      } finally {
        removeTempDir(root);
      }
    });

    it('без настройки: внешний путь в export.subgraph — FORBIDDEN outside_export_dir', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-export-deny-'));
      const dataDir = path.join(root, 'data');
      const outsideDir = path.join(root, 'outside');
      fs.mkdirSync(outsideDir, { recursive: true });
      try {
        const world = await seedStdioWorld(dataDir);
        const outsidePath = path.join(outsideDir, 'external.etnx');
        const result = await callExportViaStdio(dataDir, world, outsidePath, undefined);
        assert.equal(result.isError, true, result.text);
        assert.match(result.text, /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(result.text).reason, 'outside_export_dir');
        assert.equal(fs.existsSync(outsidePath), false, 'внешний файл не создан без настройки');
      } finally {
        removeTempDir(root);
      }
    });
  },
);
