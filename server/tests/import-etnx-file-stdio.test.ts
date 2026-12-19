/**
 * Проводка настройки `ETN_ALLOW_EXTERNAL_IMPORT_PATHS` в MCP stdio (ошибка
 * f4895fc1, круг 1, версия 0.17.3).
 *
 * Поднятый `etn mcp` читает настройку из конфига CLI и передаёт её через
 * `runStdioMcp` в `McpDeps`: с `ETN_ALLOW_EXTERNAL_IMPORT_PATHS=1` внешний
 * файл `etnx_file` в `import.dry_run` читается, без настройки — `FORBIDDEN`
 * с `details.reason = "outside_import_dir"`. Снятие проводки в `cli.ts` или
 * `stdio.ts` краснит этот тест.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { SystemDb } from '../src/db/system-db.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createLogger } from '../src/logger.js';
import { callOp, nativeAvailable, toolText } from './mcp-helpers.js';
import { removeTempDir, watchTransportClose } from './process-helpers.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_FILE = path.join(SERVER_DIR, '..', 'src', 'cli.ts');

/** Собрать zip в память (без временных файлов на диске). */
async function buildZipBuffer(
  entries: Array<{ name: string; data: Buffer | string }>,
): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  return await done;
}

/** Минимальный валидный `.etnx`-архив (пустой граф). */
async function emptyEtnxArchive(): Promise<Buffer> {
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: new Date().toISOString(),
    source: { network_id: 'test', network_name: 'test', user_id: 'test' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [],
  };
  return await buildZipBuffer([{ name: 'manifest.json', data: JSON.stringify(manifest) }]);
}

/** Детали MCP-ошибки `Details: {...}` из текста ответа инструмента. */
function errorDetails(text: string): Record<string, unknown> {
  const marker = 'Details: ';
  const index = text.indexOf(marker);
  assert.ok(index >= 0, `в ошибке нет блока Details: ${text}`);
  return JSON.parse(text.slice(index + marker.length)) as Record<string, unknown>;
}

/** Мир stdio-пробы: файловая `_system.db`, администратор, ключ и сеть. */
async function seedStdioWorld(dataDir: string): Promise<{ key: string; networkId: string }> {
  const log = createLogger('silent');
  const sys = SystemDb.open(dataDir, log);
  try {
    const adminId = randomUUID();
    sys.createUser({
      id: adminId,
      username: 'stdio-import',
      displayName: 'Stdio Import',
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
      'Stdio Import Net',
    );
    // `createNetwork` закрывает соединение сети сам: с ней дальше работает
    // только дочерний `etn mcp` (на Windows открытый дескриптор мешает удалению).
    return { key: gen.key, networkId: network.id };
  } finally {
    sys.close();
  }
}

/** Вызвать `import.dry_run` через настоящий `etn mcp` (stdio) и вернуть ответ. */
async function callImportDryRunViaStdio(
  dataDir: string,
  key: string,
  networkId: string,
  filePath: string,
  allowExternalImportPaths: boolean | undefined,
): Promise<{ isError: unknown; text: string }> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name.toUpperCase() === 'ETN_ALLOW_EXTERNAL_IMPORT_PATHS') continue;
    env[name] = value;
  }
  env.ETN_DATA_DIR = dataDir;
  env.ETN_API_KEY = key;
  if (allowExternalImportPaths !== undefined) {
    env.ETN_ALLOW_EXTERNAL_IMPORT_PATHS = allowExternalImportPaths ? '1' : '0';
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
      { name: 'etn-stdio-import-boundary', version: '0.0.1' },
      { capabilities: {} },
    );
    await client.connect(transport);
    connected = true;
    const result = await callOp(client, 'import.dry_run', {
      network_id: networkId,
      source: { kind: 'etnx_file', path: filePath },
    });
    return { isError: result.isError, text: toolText(result) };
  } finally {
    if (client !== null) await client.close();
    if (connected && transportClosed !== null) await transportClosed;
  }
}

describe(
  'MCP stdio: ETN_ALLOW_EXTERNAL_IMPORT_PATHS для etnx_file (f4895fc1)',
  { skip: !nativeAvailable() },
  () => {
    it('ETN_ALLOW_EXTERNAL_IMPORT_PATHS=1: внешний путь в import.dry_run читается', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-import-flag-'));
      const dataDir = path.join(root, 'data');
      const outsideDir = path.join(root, 'outside');
      fs.mkdirSync(outsideDir, { recursive: true });
      try {
        const world = await seedStdioWorld(dataDir);
        const outsidePath = path.join(outsideDir, 'outside.etnx');
        fs.writeFileSync(outsidePath, await emptyEtnxArchive());
        const result = await callImportDryRunViaStdio(
          dataDir,
          world.key,
          world.networkId,
          outsidePath,
          true,
        );
        assert.equal(result.isError, undefined, result.text);
        assert.match(result.text, /"ok":\s*true/);
      } finally {
        removeTempDir(root);
      }
    });

    it('без настройки: внешний путь в import.dry_run — FORBIDDEN outside_import_dir', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-import-deny-'));
      const dataDir = path.join(root, 'data');
      const outsideDir = path.join(root, 'outside');
      fs.mkdirSync(outsideDir, { recursive: true });
      try {
        const world = await seedStdioWorld(dataDir);
        const outsidePath = path.join(outsideDir, 'outside.etnx');
        fs.writeFileSync(outsidePath, await emptyEtnxArchive());
        const result = await callImportDryRunViaStdio(
          dataDir,
          world.key,
          world.networkId,
          outsidePath,
          undefined,
        );
        assert.equal(result.isError, true, result.text);
        assert.match(result.text, /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(result.text).reason, 'outside_import_dir');
      } finally {
        removeTempDir(root);
      }
    });
  },
);
