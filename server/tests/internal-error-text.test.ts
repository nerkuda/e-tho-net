/**
 * Текст внутренней ошибки не уходит на провод (ошибка d25cdc0b, класс
 * 64f01b78; остаток аудита 9cf5a6b9).
 *
 * Два места и общий контракт:
 *   * `POST /networks` — неожиданный сбой создания сети (не-`EtnError`: отказ
 *     ОС, SQL, имя слоя) отвечал `INTERNAL` с `(err as Error).message`;
 *   * `etnErrorText` (`src/mcp/context.ts`) — не-`EtnError` отдавался агенту
 *     как `Unexpected error: <текст>` без машиночитаемого кода.
 *
 * После правки на проводе — общий текст каталога кодов (`Internal server
 * error`) и машинные поля (`code`, `request_id`; для MCP — код в конверте
 * `ETN error [INTERNAL]`), текст исключения пишется только в журнал сервера.
 *
 * Тесты идут продуктовыми путями: настоящий Fastify-сервер с реальным отказом
 * файловой системы (каталог данных внутри обычного файла → `ENOTDIR`) и
 * настоящий MCP-диспетчер `etn.ops` с заглушкой `NetworkService`, которая
 * бросает обычный `Error` с текстом внутренней ошибки. Журнал MCP-границы
 * проверяется отдельным процессом: `createStderrLogger` пишет в fd 2, и тест
 * доказывает, что текст сбоя уходит в stderr, а stdout (в stdio-режиме —
 * кадры протокола) остаётся чистым.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import DatabaseConstructor from 'better-sqlite3';
import type Database from 'better-sqlite3';
import pino from 'pino';

import type { NetworkService } from '../src/domain/network-service.js';
import { SystemDb } from '../src/db/system-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { systemMigrationsDir } from '../src/paths.js';
import { createServer } from '../src/http/server.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import type { Logger } from '../src/logger.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
} from './mcp-helpers.js';
import { testServerConfig } from './rest-helpers.js';

/** Системная БД в памяти с администратором и его API-ключом. */
function buildSystemDb(): { sys: SystemDb; key: string } {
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
  const gen = generateApiKey();
  sys.createApiKey({
    id: randomUUID(),
    userId: adminId,
    label: 'primary',
    keyHash: hashApiKey(gen.key),
    keyPrefix: gen.keyPrefix,
  });
  return { sys, key: gen.key };
}

/** pino-логгер, копящий строки: проверяем, что внутренний текст дошёл до журнала. */
function captureLogger(): { log: Logger; text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb): void {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });
  return {
    log: pino({ level: 'error' }, stream),
    text: () => Buffer.concat(chunks).toString('utf8'),
  };
}

describe('текст внутренней ошибки не уходит на провод (d25cdc0b)', { skip: !nativeAvailable() }, () => {
  it('POST /networks при неожиданном сбое: общий текст INTERNAL, текст ОС — в журнале', async () => {
    // Каталог данных внутри обычного файла: каталог создать нельзя, и отказ
    // приходит из `mkdirSync` (`ENOTDIR`) — не-EtnError, ровно граница маршрута.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-net-create-fail-'));
    const blocker = path.join(tmp, 'not-a-directory');
    fs.writeFileSync(blocker, 'file blocks the directory');
    const dataDir = path.join(blocker, 'data');
    const { sys, key } = buildSystemDb();
    const capture = captureLogger();
    const app = await createServer({
      config: testServerConfig(dataDir),
      systemDb: sys,
      logger: capture.log,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/networks',
        headers: { authorization: `Bearer ${key}` },
        payload: { display_name: 'Сбой создания' },
      });
      assert.equal(res.statusCode, 500, res.body);
      const body = res.json() as {
        error: { code: string; message: string; request_id?: string; details?: unknown };
      };
      assert.equal(body.error.code, 'INTERNAL');
      // Текст исключения (код ОС, путь) на провод не уходит: только общий
      // текст каталога кодов (ошибка d25cdc0b).
      assert.equal(body.error.message, 'Internal server error');
      // Машинные поля сохранены: код и корреляционный id запроса.
      assert.equal(typeof body.error.request_id, 'string', `request_id потерян: ${res.body}`);
      assert.ok(!res.body.includes('ENOTDIR'), `текст ОС на проводе: ${res.body}`);
      assert.ok(!res.body.includes(blocker), `путь на проводе: ${res.body}`);
      // Внутренний текст — в журнале сервера (журнал не провод).
      const journal = capture.text();
      assert.ok(
        journal.includes('ENOTDIR'),
        `в журнале нет текста отказа ОС — внутренний текст потерян: ${journal}`,
      );
    } finally {
      await app.close();
      sys.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('MCP: неожиданный сбой (не-EtnError) — ETN error [INTERNAL] с общим текстом', async () => {
    // Текст, который не должен попасть агенту: SQL, путь, платформа.
    const internal =
      'SQLITE_IOERR: disk I/O error while opening C:\\Users\\secret\\etn\\networks\\x\\data.db';
    const failing: NetworkService = {
      createNetwork: async () => {
        throw new Error(internal);
      },
      deleteNetwork: async () => {
        throw new Error('unused in this test');
      },
      validateTypeRoles: () => {
        throw new Error('unused in this test');
      },
      setHomeThought: () => {
        throw new Error('unused in this test');
      },
    };
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey, { networkService: failing });
      try {
        // Продуктовый путь: `etn.ops` действие `networks.write` (создание
        // сети) → настоящий диспетчер → `etnErrorText` для не-EtnError.
        const res = await callOp(handle.client, 'networks.write', {
          display_name: 'Сбой MCP',
        });
        assert.equal(res.isError, true, toolText(res));
        const text = toolText(res);
        // Машиночитаемый код сохранён, текст — общий (ошибка d25cdc0b).
        assert.equal(text, 'ETN error [INTERNAL]: Internal server error');
        assert.ok(!text.includes('SQLITE_IOERR'), `внутренний текст на проводе: ${text}`);
        assert.ok(!text.includes('secret'), `путь на проводе: ${text}`);
        assert.ok(!text.includes('Unexpected error'), `снятый префикс вернулся: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('MCP: журнал MCP-границы идёт в stderr, stdout (stdio-протокол) остаётся чистым', () => {
    // `etnErrorText` пишет текст исключения через модульный
    // `createStderrLogger` в fd 2 — in-process этот поток не перехватить,
    // поэтому проверка отдельным процессом: агент в stdio-режиме видит stdout,
    // и внутренний текст там появляться не должен (замечание приёмки).
    const contextModule = pathToFileURL(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'mcp', 'context.ts'),
    ).href;
    const script =
      `import(${JSON.stringify(contextModule)}).then((m) => {\n` +
      "  process.stdout.write('WIRE:' + m.etnErrorText(new Error('BOOM-INTERNAL')) + '\\n');\n" +
      '}).catch((e) => { console.error(e); process.exit(1); });';
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--eval', script], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(run.status, 0, run.stderr);
    const stdout = run.stdout;
    // На проводе — общий текст с кодом; ни текста исключения, ни снятого префикса.
    assert.ok(stdout.includes('WIRE:ETN error [INTERNAL]: Internal server error'), stdout);
    assert.ok(!stdout.includes('BOOM-INTERNAL'), `текст исключения в stdout: ${stdout}`);
    assert.ok(!stdout.includes('Unexpected error'), `снятый префикс в stdout: ${stdout}`);
    // Внутренний текст — в журнале сервера (stderr) вместе с сообщением границы.
    assert.ok(run.stderr.includes('BOOM-INTERNAL'), `в журнале нет текста сбоя: ${run.stderr}`);
    assert.ok(
      run.stderr.includes('mcp: unexpected failure outside the domain'),
      `журнал MCP-границы не сработал: ${run.stderr}`,
    );
  });
});
