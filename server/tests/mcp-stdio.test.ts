/**
 * MCP stdio end-to-end test (F1): spawns the real CLI (`etn mcp`) as a child
 * process, performs the initialize handshake over stdin/stdout and verifies
 * the process stays alive for the session (regression for the "CLI exited
 * right after connect" bug). Also checks that an invalid key aborts with
 * exit code 1.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { SystemDb } from '../src/db/system-db.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createLogger } from '../src/logger.js';
import { nativeAvailable } from './mcp-helpers.js';
import {
  removeTempDir,
  waitProcessClose,
  watchTransportClose,
} from './process-helpers.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_FILE = path.join(SERVER_DIR, '..', 'src', 'cli.ts');

/** Run `etn init` in a temp data dir and return the printed primary API-key. */
function initServer(dataDir: string): string {
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', CLI_FILE, 'init', '--username', 'stdio-admin'],
    { env: { ...process.env, ETN_DATA_DIR: dataDir }, encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  const match = /^\s{2}(etn_[0-9a-f]{32})\s*$/m.exec(run.stdout);
  assert.ok(match !== null, `no API key in init output: ${run.stdout}`);
  return match[1] as string;
}

/**
 * Сколько ждать ответа initialize. Под полным прогоном серверных тестов
 * (`node --test` запускает десятки файлов параллельно, здесь 373 файла при
 * concurrency 31) старт `tsx` и миграции могут занять больше десяти секунд —
 * запас 30 с, как у rpc в тесте кадров ниже.
 */
const HANDSHAKE_TIMEOUT_MS = 30_000;

/**
 * Сколько ждать закрытия процесса после `kill()`, прежде чем отклонить
 * рукопожатие с диагностикой, а не по общему тайм-ауту теста.
 */
export const HANDSHAKE_CLOSE_TIMEOUT_MS = 2_000;

/** Сколько ждать готовности фикстуры (`ready`) по умолчанию, мс. */
export const HANDSHAKE_READY_TIMEOUT_MS = 30_000;

/** Параметры рукопожатия; тестовые хуки нужны для детерминированного пути тайм-аута. */
export interface HandshakeOptions {
  /** Сколько ждать ответа initialize, мс (по умолчанию HANDSHAKE_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Сколько ждать ready, мс (по умолчанию HANDSHAKE_READY_TIMEOUT_MS). */
  readyTimeoutMs?: number;
  /** Подменить запуск дочернего процесса (только для юнит-теста тайм-аута). */
  spawnChild?: () => ChildProcessWithoutNullStreams;
  /** Дождаться готовности дочернего процесса (открытия `_system.db`) до запуска таймера. */
  ready?: Promise<void>;
}

/** Feed one JSON-RPC line and collect the first initialize response. */
export function handshake(
  dataDir: string,
  key: string,
  options: HandshakeOptions = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? HANDSHAKE_READY_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child =
      options.spawnChild?.() ??
      spawn(process.execPath, ['--import', 'tsx', CLI_FILE, 'mcp'], {
        env: { ...process.env, ETN_DATA_DIR: dataDir, ETN_API_KEY: key },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    let out = '';
    let errOut = '';
    let response: string | null = null;
    let abortReason: 'timeout' | 'ready-timeout' | 'ready-rejected' | null = null;
    let readyError: Error | null = null;
    let settled = false;
    let responseTimer: NodeJS.Timeout | null = null;
    let readyTimer: NodeJS.Timeout | null = null;
    let closeTimer: NodeJS.Timeout | null = null;
    const clearTimers = (): void => {
      if (responseTimer !== null) {
        clearTimeout(responseTimer);
        responseTimer = null;
      }
      if (readyTimer !== null) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    };
    const rejectOnce = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(error);
    };
    const resolveOnce = (value: string): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(value);
    };
    const armCloseDeadline = (): void => {
      if (closeTimer !== null) return;
      closeTimer = setTimeout(() => {
        closeTimer = null;
        if (settled) return;
        const tail = `process pid=${String(child.pid)} did not close within ${HANDSHAKE_CLOSE_TIMEOUT_MS} ms after kill (stderr: ${errOut})`;
        const context =
          response !== null
            ? 'initialize response received'
            : abortReason === 'ready-timeout'
              ? 'timed out waiting for fixture ready before initialize response'
              : abortReason === 'ready-rejected'
                ? 'fixture ready rejected'
                : 'timed out waiting for initialize response';
        rejectOnce(new Error(`${tail}; ${context}`));
      }, HANDSHAKE_CLOSE_TIMEOUT_MS);
    };
    const terminate = (): void => {
      // Дожидаемся `close` ниже: kill без ожидания завершения процесса
      // оставляет `_system.db` занятой, и `rmSync` в finally падает EBUSY,
      // маскируя исходный тайм-аут (ошибка 4902596a). Если процесс не закроется
      // за HANDSHAKE_CLOSE_TIMEOUT_MS — reject с диагностикой (pid, stderr).
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      armCloseDeadline();
    };
    const armResponseTimer = (): void => {
      if (responseTimer !== null || abortReason !== null || settled) return;
      responseTimer = setTimeout(() => {
        responseTimer = null;
        if (settled) return;
        abortReason = 'timeout';
        terminate();
      }, timeoutMs);
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      errOut += chunk;
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      if (response === null && out.includes('"serverInfo"')) {
        response = out;
        terminate();
      }
    });
    child.on('error', (err) => {
      rejectOnce(err);
    });
    // Резолвим и отклоняем ТОЛЬКО после `close` (exit + закрытые stdio):
    // к этому моменту дочерний процесс отпустил SQLite-хендлы, и caller может
    // удалить каталог данных на Windows.
    child.on('close', (code, signal) => {
      if (settled) return;
      if (response !== null) {
        resolveOnce(response);
        return;
      }
      if (abortReason === 'timeout') {
        rejectOnce(
          new Error(
            `timed out waiting for initialize response; got: ${out} (pid=${String(child.pid)}, stderr: ${errOut})`,
          ),
        );
        return;
      }
      if (abortReason === 'ready-timeout') {
        rejectOnce(
          new Error(
            `timed out waiting for fixture ready before initialize response; got: ${out} (pid=${String(child.pid)}, stderr: ${errOut})`,
          ),
        );
        return;
      }
      if (abortReason === 'ready-rejected') {
        rejectOnce(
          readyError ??
            new Error(
              `mcp exited before initialize response (code=${String(code)}, signal=${String(signal)}): ${errOut}`,
            ),
        );
        return;
      }
      rejectOnce(
        new Error(
          `mcp exited before initialize response (code=${String(code)}, signal=${String(signal)}): ${errOut}`,
        ),
      );
    });
    if (options.ready !== undefined) {
      readyTimer = setTimeout(() => {
        readyTimer = null;
        if (settled) return;
        abortReason = 'ready-timeout';
        terminate();
      }, readyTimeoutMs);
      void options.ready.then(
        () => {
          if (readyTimer !== null) {
            clearTimeout(readyTimer);
            readyTimer = null;
          }
          armResponseTimer();
        },
        (err: unknown) => {
          // Отказ фикстуры готовности: kill и reject — только после `close`
          // (как в ветке тайм-аута, 4902596a): иначе уборка каталога данных
          // обгоняет процесс, держащий `_system.db` (EBUSY на Windows).
          if (readyTimer !== null) {
            clearTimeout(readyTimer);
            readyTimer = null;
          }
          if (settled) return;
          readyError = err instanceof Error ? err : new Error(String(err));
          abortReason = 'ready-rejected';
          terminate();
        },
      );
    } else {
      armResponseTimer();
    }
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'stdio-test', version: '0.0.1' },
        },
      }) + '\n',
    );
  });
}

describe('MCP stdio transport (F1)', { skip: !nativeAvailable() }, () => {
  it('answers initialize over stdin and keeps the session alive', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-'));
    try {
      const key = initServer(dataDir);
      const response = await handshake(dataDir, key);
      assert.match(response, /"serverInfo":\{"name":"etn-mcp-server"/);
      assert.match(response, /"tools"/);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('exits with code 1 on an invalid API key', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-'));
    try {
      initServer(dataDir);
      const run = spawnSync(process.execPath, ['--import', 'tsx', CLI_FILE, 'mcp'], {
        env: {
          ...process.env,
          ETN_DATA_DIR: dataDir,
          ETN_API_KEY: 'etn_deadbeef000000000000000000000000',
        },
        encoding: 'utf8',
      });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /API key/);
    } finally {
      removeTempDir(dataDir);
    }
  });
});

describe('MCP stdio: путь тайм-аута рукопожатия (4902596a)', { skip: !nativeAvailable() }, () => {
  it('малый тайм-аут после открытия _system.db: reject, каталог удалён с повторами, процесса нет', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-timeout-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const dbPath = path.join(dataDir, '_system.db');
    const spawnedRef: { current: ChildProcessWithoutNullStreams | null } = { current: null };
    let markReady: (() => void) | undefined;
    let dbOpened = false;
    const ready = new Promise<void>((resolve) => {
      markReady = () => {
        dbOpened = true;
        resolve();
      };
    });
    // Фикстура открывает настоящую `_system.db` и держит хендл, но не отвечает
    // на initialize: тайм-аут рукопожатия бьёт после открытия БД — окно, в
    // котором до фикса kill+reject без ожидания close давал EBUSY на rmSync.
    const fixture = [
      "const Database = require('better-sqlite3');",
      'const db = new Database(process.argv[1]);',
      "db.pragma('journal_mode = WAL');",
      "db.exec('CREATE TABLE IF NOT EXISTS hold (id INTEGER PRIMARY KEY)');",
      "process.stderr.write('db-ready\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    try {
      const result = handshake(dataDir, 'etn_timeout_fixture', {
        timeoutMs: 1,
        spawnChild: () => {
          const spawned = spawn(process.execPath, ['-e', fixture, dbPath], {
            cwd: SERVER_DIR,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          spawnedRef.current = spawned;
          spawned.stderr.setEncoding('utf8');
          spawned.stderr.on('data', (chunk: string) => {
            if (chunk.includes('db-ready')) markReady?.();
          });
          return spawned;
        },
        ready,
      });
      await assert.rejects(result, (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /^timed out waiting for initialize response;/);
        return true;
      });
      assert.equal(dbOpened, true, 'тайм-аут обязан стартовать после открытия _system.db');
      assert.equal(fs.existsSync(dbPath), true, '_system.db должна существовать к моменту тайм-аута');
      const proc = spawnedRef.current;
      assert.ok(proc !== null, 'дочерний процесс фикстуры обязан быть создан');
      assert.ok(
        proc.exitCode !== null || proc.signalCode !== null,
        'reject обязан наступать только после close дочернего процесса (4902596a)',
      );
      assert.throws(
        () => process.kill(proc.pid as number, 0),
        'дочерний процесс не должен остаться живым',
      );
      removeTempDir(root);
      assert.equal(fs.existsSync(root), false, 'временный каталог данных обязан быть удалён');
    } finally {
      const liveChild = spawnedRef.current;
      if (liveChild !== null && liveChild.exitCode === null && liveChild.signalCode === null) {
        liveChild.kill();
        await waitProcessClose(liveChild, { label: 'timeout fixture', timeoutMs: 5_000 });
      }
      if (fs.existsSync(root)) removeTempDir(root);
    }
  });

  it(
    'ready с дедлайном: фикстура не прислала готовность — reject с диагностикой',
    { timeout: 10_000 },
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-ready-'));
      const spawnedRef: { current: ChildProcessWithoutNullStreams | null } = { current: null };
      const neverReady = new Promise<void>(() => {
        // Фикстура не присылает db-ready: дедлайн ready обязан сработать сам.
      });
      let stderrText = '';
      try {
        const fixture = [
          'setInterval(() => {}, 1000);',
        ].join('\n');
        const result = handshake(root, 'etn_ready_timeout_fixture', {
          timeoutMs: 30_000,
          readyTimeoutMs: 50,
          spawnChild: () => {
            const spawned = spawn(process.execPath, ['-e', fixture], {
              cwd: SERVER_DIR,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            spawnedRef.current = spawned;
            spawned.stderr.setEncoding('utf8');
            spawned.stderr.on('data', (chunk: string) => {
              stderrText += chunk;
            });
            return spawned;
          },
          ready: neverReady,
        });
        await assert.rejects(result, (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /^timed out waiting for fixture ready before initialize response;/);
          assert.match(error.message, /pid=\d+/);
          return true;
        });
        const proc = spawnedRef.current;
        assert.ok(proc !== null, 'дочерний процесс фикстуры обязан быть создан');
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'reject обязан наступать только после close дочернего процесса',
        );
      } finally {
        const liveChild = spawnedRef.current;
        if (liveChild !== null && liveChild.exitCode === null && liveChild.signalCode === null) {
          liveChild.kill();
          await waitProcessClose(liveChild, { label: 'ready-timeout fixture', timeoutMs: 5_000 });
        }
        if (fs.existsSync(root)) removeTempDir(root);
      }
      assert.equal(stderrText.trim(), '');
    },
  );

  it(
    'отказ ready: reject наступает только после закрытия процесса (4902596a)',
    { timeout: 10_000 },
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-ready-reject-'));
      const dataDir = path.join(root, 'data');
      fs.mkdirSync(dataDir);
      const dbPath = path.join(dataDir, '_system.db');
      const spawnedRef: { current: ChildProcessWithoutNullStreams | null } = { current: null };
      let rejectReady: ((err: Error) => void) | undefined;
      const ready = new Promise<void>((_resolve, reject) => {
        rejectReady = reject;
      });
      // Фикстура открывает настоящую `_system.db` (WAL) и держит хендл, затем
      // `ready` отклоняется: до фикса ветка reject делала kill и отклонялась
      // сразу, не дожидаясь `close`, — уборка каталога обгоняла процесс.
      const fixture = [
        "const Database = require('better-sqlite3');",
        'const db = new Database(process.argv[1]);',
        "db.pragma('journal_mode = WAL');",
        "db.exec('CREATE TABLE IF NOT EXISTS hold (id INTEGER PRIMARY KEY)');",
        "process.stderr.write('db-ready\\n');",
        'setInterval(() => {}, 1000);',
      ].join('\n');
      try {
        const result = handshake(dataDir, 'etn_ready_reject_fixture', {
          timeoutMs: 30_000,
          readyTimeoutMs: 30_000,
          spawnChild: () => {
            const spawned = spawn(process.execPath, ['-e', fixture, dbPath], {
              cwd: SERVER_DIR,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            spawnedRef.current = spawned;
            spawned.stderr.setEncoding('utf8');
            spawned.stderr.on('data', (chunk: string) => {
              if (chunk.includes('db-ready')) rejectReady?.(new Error('fixture ready failed'));
            });
            return spawned;
          },
          ready,
        });
        await assert.rejects(result, (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, 'fixture ready failed');
          return true;
        });
        const proc = spawnedRef.current;
        assert.ok(proc !== null, 'дочерний процесс фикстуры обязан быть создан');
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'reject обязан наступать только после close дочернего процесса (4902596a)',
        );
        assert.throws(
          () => process.kill(proc.pid as number, 0),
          'дочерний процесс не должен остаться живым',
        );
        removeTempDir(root);
        assert.equal(fs.existsSync(root), false, 'временный каталог данных обязан быть удалён');
      } finally {
        const liveChild = spawnedRef.current;
        if (liveChild !== null && liveChild.exitCode === null && liveChild.signalCode === null) {
          liveChild.kill();
          await waitProcessClose(liveChild, { label: 'ready-reject fixture', timeoutMs: 5_000 });
        }
        if (fs.existsSync(root)) removeTempDir(root);
      }
    },
  );
});

/**
 * Мир для stdio-пробы экспорта: файловая `_system.db` в каталоге данных,
 * администратор, его ключ и сеть с HOME-мыслью. Повторяет боевой bootstrap
 * (`etn init`), но без внешнего процесса: пробе нужен только готовый каталог
 * данных, дальше всё делает поднятый `etn mcp`.
 */
async function seedExportWorld(
  dataDir: string,
): Promise<{ key: string; networkId: string; homeId: string }> {
  const log = createLogger('silent');
  const sys = SystemDb.open(dataDir, log);
  try {
    const adminId = randomUUID();
    sys.createUser({
      id: adminId,
      username: 'stdio-export',
      displayName: 'Stdio Export',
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
      'Stdio Export Net',
    );
    const ndb = openNetworkDb(dataDir, network.id);
    const home = ndb
      .prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1')
      .get() as { id: string };
    // Соединение теста отпускает файл: дальше с сетью работает только дочерний
    // `etn mcp` (на Windows открытый дескриптор мешает удалению каталога).
    closeNetworkDb(network.id);
    return { key: gen.key, networkId: network.id, homeId: home.id };
  } finally {
    sys.close();
  }
}

describe('MCP stdio: stdout несёт только кадры протокола (9cf5a6b9)', { skip: !nativeAvailable() }, () => {
  it('export .etnx: сырой текст сбоя и служебные строки — в stderr, не в stdout', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-export-'));
    const dataDir = path.join(root, 'data');
    // Каталог экспорта сервера (ошибка 7fe66e8e): destination.etnx_file пишет
    // только внутри `<dataDir>/exports`.
    const exportDir = path.join(dataDir, 'exports');
    let client: Client | null = null;
    let transportClosed: Promise<void> | null = null;
    let connected = false;
    try {
      const world = await seedExportWorld(dataDir);
      fs.mkdirSync(exportDir, { recursive: true });
      const spawnEnv: Record<string, string> = {};
      for (const [name, value] of Object.entries({
        ...process.env,
        ETN_DATA_DIR: dataDir,
        ETN_API_KEY: world.key,
        // info нужен явно: проба держит и info-строку манифеста (`etnx manifest
        // built`), которая до фикса уходила в stdout через модульный журнал.
        ETN_LOG_LEVEL: 'info',
      })) {
        if (value !== undefined) spawnEnv[name] = value;
      }

      let stderrText = '';
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', CLI_FILE, 'mcp'],
        cwd: path.join(SERVER_DIR, '..'),
        env: spawnEnv,
        stderr: 'pipe',
      });
      const errStream = transport.stderr;
      assert.ok(errStream !== null && errStream !== undefined, 'stderr клиента обязан быть pipe');
      errStream.on('data', (chunk: Buffer) => {
        stderrText += chunk.toString('utf8');
      });
      transportClosed = watchTransportClose(transport);
      client = new Client({ name: 'etn-stdio-export', version: '0.0.1' }, { capabilities: {} });
      await client.connect(transport);
      connected = true;

      const exportArgs = (target: string): Record<string, unknown> => ({
        network_id: world.networkId,
        seed_ids: [world.homeId],
        radius: 0,
        format: 'etnx',
        destination: { kind: 'etnx_file', path: target },
      });

      // 1. Сбой записи: имя длиннее предела файловой системы. На провод уходит
      //    общий текст каталога кодов; сырой ENOENT/стек — только в stderr.
      //    Любая строка журнала в stdout сломала бы кадр — SDK вернул бы
      //    protocol error вместо результата инструмента.
      const failingTarget = path.join(exportDir, `${'x'.repeat(300)}.etnx`);
      const failed = await client.callTool({
        name: 'etn.ops',
        arguments: { action: 'export.subgraph', params: exportArgs(failingTarget) },
      });
      assert.equal(failed.isError, true, 'сбой записи обязан вернуться ошибкой инструмента');
      const failedBlock = (failed.content as Array<{ type?: string; text?: string }>)[0];
      const failedText = failedBlock?.text ?? '';
      assert.ok(
        failedText.startsWith('ETN error [INTERNAL]: Failed to write the .etnx archive.'),
        `на проводе ждали общий текст INTERNAL: ${failedText}`,
      );
      const detailsAt = failedText.indexOf('\nDetails: ');
      assert.ok(detailsAt > 0, `машинные details потеряны: ${failedText}`);
      const failedMessage = failedText.slice('ETN error [INTERNAL]: '.length, detailsAt);
      // Текст ОС — только в журнале; `details.code` (машинное поле) сохраняется.
      assert.doesNotMatch(failedMessage, /ENOENT|ENAMETOOLONG|no such file/i);
      assert.ok(!failedMessage.includes(failingTarget), `в сообщении повторён путь: ${failedMessage}`);
      const failedDetails = JSON.parse(failedText.slice(detailsAt + '\nDetails: '.length)) as Record<
        string,
        unknown
      >;
      assert.equal(failedDetails.path, failingTarget);
      assert.equal(typeof failedDetails.code, 'string', `ожидали код ОС в details: ${failedText}`);

      // 2. Тот же сеанс: успешный экспорт. Info-строка манифеста тоже не имеет
      //    права попасть в stdout — иначе этот вызов уже не разобрался бы.
      const okTarget = path.join(exportDir, 'ok.etnx');
      const ok = await client.callTool({
        name: 'etn.ops',
        arguments: { action: 'export.subgraph', params: exportArgs(okTarget) },
      });
      assert.notEqual(ok.isError, true, `успешный экспорт упал: ${(ok.content as Array<{ text?: string }>)[0]?.text ?? ''}`);
      assert.equal(fs.existsSync(okTarget), true, 'архив не создан');
      assert.ok(fs.statSync(okTarget).size > 0, 'архив пуст');

      // 3. Журнал сервера (stderr) получил и сырой текст сбоя, и info-строку.
      assert.match(stderrText, /export: failed to write the \.etnx file/);
      assert.match(stderrText, /ENOENT|ENAMETOOLONG/);
      assert.match(stderrText, /etnx manifest built/);
    } finally {
      if (client !== null) await client.close();
      if (connected && transportClosed !== null) await transportClosed;
      removeTempDir(root);
    }
  });

  it('stdout: только кадры JSON-RPC; журнал и текст сбоя — в stderr', async () => {
    // Прямая проверка стандарта stdio: stdout несут только кадры протокола.
    // Любая строка журнала pino (info-строка манифеста, текст сбоя ОС) в stdout
    // сломала бы кадр у строгого MCP-клиента, поэтому здесь stdout разбирается
    // построчно без SDK.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-stdio-frames-'));
    const dataDir = path.join(root, 'data');
    // Каталог экспорта сервера (ошибка 7fe66e8e): destination.etnx_file пишет
    // только внутри `<dataDir>/exports`.
    const exportDir = path.join(dataDir, 'exports');
    let child: ReturnType<typeof spawn> | null = null;
    try {
      const world = await seedExportWorld(dataDir);
      fs.mkdirSync(exportDir, { recursive: true });
      child = spawn(process.execPath, ['--import', 'tsx', CLI_FILE, 'mcp'], {
        env: {
          ...process.env,
          ETN_DATA_DIR: dataDir,
          ETN_API_KEY: world.key,
          ETN_LOG_LEVEL: 'info',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const stdout = child.stdout;
      const stderr = child.stderr;
      const stdin = child.stdin;
      assert.ok(
        stdout !== null && stderr !== null && stdin !== null,
        'stdio-каналы дочернего etn mcp обязаны быть pipe',
      );
      const stdoutLines: string[] = [];
      const stdoutExtra: string[] = [];
      const waiters = new Map<number, (line: string) => void>();
      let stdoutBuffer = '';
      let stderrText = '';
      stdout.setEncoding('utf8');
      stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        for (;;) {
          const nl = stdoutBuffer.indexOf('\n');
          if (nl < 0) break;
          const line = stdoutBuffer.slice(0, nl).trim();
          stdoutBuffer = stdoutBuffer.slice(nl + 1);
          if (line === '') continue;
          stdoutLines.push(line);
          try {
            const frame = JSON.parse(line) as { id?: unknown };
            if (typeof frame.id === 'number') waiters.get(frame.id)?.(line);
          } catch {
            // Не JSON — нарушение стандарта; строка уже сохранена для разбора.
            stdoutExtra.push(line);
          }
        }
      });
      stderr.setEncoding('utf8');
      stderr.on('data', (chunk: string) => {
        stderrText += chunk;
      });

      const rpc = (id: number, method: string, params: unknown): Promise<string> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`нет ответа на ${method}`)), 20_000);
          waiters.set(id, (line) => {
            clearTimeout(timer);
            waiters.delete(id);
            resolve(line);
          });
          stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
      const exportArgs = (target: string): Record<string, unknown> => ({
        network_id: world.networkId,
        seed_ids: [world.homeId],
        radius: 0,
        format: 'etnx',
        destination: { kind: 'etnx_file', path: target },
      });

      await rpc(1, 'initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'etn-stdio-frames', version: '0.0.1' },
      });
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      // Сбой записи и успешный экспорт в одном сеансе: оба пути журналируют.
      const failingTarget = path.join(exportDir, `${'x'.repeat(300)}.etnx`);
      const failedFrame = await rpc(2, 'tools/call', {
        name: 'etn.ops',
        arguments: { action: 'export.subgraph', params: exportArgs(failingTarget) },
      });
      const okTarget = path.join(exportDir, 'frames.etnx');
      const okFrame = await rpc(3, 'tools/call', {
        name: 'etn.ops',
        arguments: { action: 'export.subgraph', params: exportArgs(okTarget) },
      });
      assert.equal(fs.existsSync(okTarget), true, 'архив не создан');

      // Ждём, пока асинхронный pino сбросит журнал в stderr (условие — строка).
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !stderrText.includes('etnx manifest built')) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      // 1. stdin/stdout — только кадры JSON-RPC 2.0, никаких строк журнала.
      const notFrames = new Set(stdoutExtra);
      for (const line of stdoutLines) {
        if (notFrames.has(line)) continue;
        const frame = JSON.parse(line) as { jsonrpc?: unknown; id?: unknown };
        assert.equal(frame.jsonrpc, '2.0', `строка stdout — не кадр протокола: ${line}`);
        assert.equal(typeof frame.id, 'number', `кадр без id в stdout: ${line}`);
      }
      assert.deepEqual(
        stdoutExtra,
        [],
        `в stdout попали строки, не являющиеся кадрами JSON-RPC: ${stdoutExtra.join(' | ')}`,
      );
      // Сбой записи: сообщение на проводе — общий текст, текст ОС и стек — нет;
      // машинный `details.code` (это не текст ошибки) сохраняется.
      const failed = JSON.parse(failedFrame) as {
        result: { content: Array<{ text?: string }>; isError?: boolean };
      };
      assert.equal(failed.result.isError, true, 'сбой записи обязан вернуться ошибкой инструмента');
      const failedText = failed.result.content[0]?.text ?? '';
      const detailsAt = failedText.indexOf('\nDetails: ');
      assert.ok(detailsAt > 0, `машинные details потеряны: ${failedText}`);
      const failedMessage = failedText.slice(0, detailsAt);
      assert.match(failedMessage, /ETN error \[INTERNAL\]: Failed to write the \.etnx archive/);
      assert.doesNotMatch(failedMessage, /ENOENT|ENAMETOOLONG|no such file/i);
      const failedDetails = JSON.parse(failedText.slice(detailsAt + '\nDetails: '.length)) as Record<
        string,
        unknown
      >;
      assert.equal(typeof failedDetails.code, 'string', `ожидали код ОС в details: ${failedText}`);
      const ok = JSON.parse(okFrame) as { result?: { isError?: boolean } };
      assert.notEqual(ok.result?.isError, true, 'успешный экспорт вернул ошибку инструмента');

      // 2. Журнал (stderr) получил и info-строку манифеста, и текст сбоя ОС.
      assert.match(stderrText, /etnx manifest built/);
      assert.match(stderrText, /export: failed to write the \.etnx file/);
      assert.match(stderrText, /ENOENT|ENAMETOOLONG/);
    } finally {
      if (child !== null) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
          await waitProcessClose(child, { label: 'frames child', timeoutMs: 5_000 });
        }
      }
      removeTempDir(root);
    }
  });
});

describe('MCP stdio: ожидание close, а не exit (ebe37163, класс 4902596a)', () => {
  it(
    'waitProcessClose ждёт close: внук держит stdio-пайпы после exit дочернего',
    { timeout: 15_000 },
    async () => {
      const fixture = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true, windowsHide: true });",
        "g.on('spawn', () => { g.unref(); fs.writeSync(1, String(g.pid) + String.fromCharCode(10)); });",
        "g.on('error', (e) => fs.writeSync(2, 'spawn error ' + e.message));",
      ].join('\n');
      const child = spawn(process.execPath, ['-e', fixture], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let grandchildPid: number | null = null;
      let settled = false;
      try {
        const pidLine = new Promise<string>((resolve) => {
          let buffer = '';
          child.stdout.setEncoding('utf8');
          child.stdout.on('data', (chunk: string) => {
            buffer += chunk;
            const nl = buffer.indexOf('\n');
            if (nl >= 0) resolve(buffer.slice(0, nl).trim());
          });
        });
        const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
        const closed = waitProcessClose(child, {
          label: 'grandchild probe',
          timeoutMs: 10_000,
        }).then(() => {
          settled = true;
        });
        const [pidText] = await Promise.all([pidLine, exited]);
        grandchildPid = Number(pidText);
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0, `pid внука: ${pidText}`);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(settled, false, 'exit уже наступил, а close ещё нет — ждать нужно close');
        process.kill(grandchildPid);
        await closed;
        assert.equal(settled, true);
      } finally {
        if (grandchildPid !== null) {
          try {
            process.kill(grandchildPid);
          } catch {
            // Внук уже завершён.
          }
        }
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
    },
  );

  it('watchTransportClose: тайм-аут даёт reject с pid и stderr-хвостом', { timeout: 3_000 }, async () => {
    const stderr = new PassThrough();
    const fake = {
      onclose: undefined,
      pid: 4321,
      stderr,
    } as unknown as StdioClientTransport;
    const closed = watchTransportClose(fake, { timeoutMs: 50 });
    stderr.write('stderr-tail-marker\n');
    await assert.rejects(closed, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /timed out waiting for stdio transport close/);
      assert.match(error.message, /pid=4321/);
      assert.match(error.message, /stderr-tail-marker/);
      return true;
    });
  });

  it('watchTransportClose резолвится по onclose, а не по exit процесса', async () => {
    const fakeProcess = new EventEmitter();
    const fake = {
      onclose: undefined,
      pid: 99,
      stderr: null,
      _process: fakeProcess,
    } as unknown as StdioClientTransport;
    let settled = false;
    const closed = watchTransportClose(fake, { timeoutMs: 5_000 }).then(() => {
      settled = true;
    });
    fakeProcess.emit('exit', 0, null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(settled, false, 'exit процесса не повод резолвить: ждём onclose транспорта');
    fake.onclose?.();
    await closed;
    assert.equal(settled, true);
  });

  it(
    'handshake ждёт close: exit дочернего при живом внуке не завершает рукопожатие',
    { timeout: 15_000 },
    async () => {
      const fixture = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true, windowsHide: true });",
        "g.on('spawn', () => fs.writeSync(2, 'db-ready grandchild=' + g.pid + String.fromCharCode(10)));",
        'setInterval(() => {}, 1000);',
      ].join('\n');
      const spawnedRef: { current: ChildProcessWithoutNullStreams | null } = { current: null };
      let grandchildPid: number | null = null;
      let markReady: (() => void) | undefined;
      const ready = new Promise<void>((resolve) => {
        markReady = resolve;
      });
      let settled = false;
      try {
        const result = handshake('/nonexistent-ready-dir', 'etn_close_probe_fixture', {
          timeoutMs: 1,
          spawnChild: () => {
            const child = spawn(process.execPath, ['-e', fixture], {
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            spawnedRef.current = child;
            let errBuffer = '';
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk: string) => {
              errBuffer += chunk;
              const match = /grandchild=(\d+)/.exec(errBuffer);
              if (match !== null && grandchildPid === null) {
                grandchildPid = Number(match[1]);
                markReady?.();
              }
            });
            return child;
          },
          ready,
        });
        void result.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        const spawned = spawnedRef.current;
        assert.ok(spawned !== null, 'фикстура обязана быть запущена синхронно');
        await new Promise<void>((resolve) => spawned.once('exit', () => resolve()));
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(settled, false, 'exit уже наступил, а close держит внук — ждать нужно close');
        assert.ok(grandchildPid !== null, 'фикстура обязана сообщить pid внука');
        process.kill(grandchildPid);
        await assert.rejects(result, (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /^timed out waiting for initialize response;/);
          assert.match(error.message, /pid=\d+/);
          return true;
        });
      } finally {
        if (grandchildPid !== null) {
          try {
            process.kill(grandchildPid);
          } catch {
            // Внук уже завершён.
          }
        }
        const spawned = spawnedRef.current;
        if (spawned !== null && spawned.exitCode === null && spawned.signalCode === null) {
          spawned.kill();
        }
      }
    },
  );
});
