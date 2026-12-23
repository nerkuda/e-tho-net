/**
 * Bootstrap каталога данных пакета `etn-mcp` (задача 760402ba, ADR aa9507e6).
 *
 * Проверяется поведение, обещанное DoD 3/5:
 *   * пустой каталог инициализируется (администратор `etn-mcp`, маркер и ключ);
 *   * повторный запуск идемпотентен, ключ берётся из `mcp/key`;
 *   * БД + маркер без ключа → ключ перевыпускается;
 *   * каталог с администратором без маркера → только `ETN_API_KEY`;
 *   * чужой непустой каталог, повреждённый маркер и read-only каталог → отказ;
 *   * база от прерванной инициализации (`no-users-table`) и остаточный temp
 *     не мешают повторному запуску;
 *   * два параллельных запуска на пустом каталоге оба получают рабочий ключ;
 *   * окна гонки «победитель записал маркер после первого чтения проигравшего»
 *     воспроизводятся детерминированно (шов `SystemDb.checkFirstUser`) и не
 *     дают ложного отказа «not owned» / «not empty … mcp/key».
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import DatabaseConstructor from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { generateApiKey } from '../src/auth/api-key.js';
import {
  bootstrapDataDir,
  MCP_DIRNAME,
  MCP_KEY_FILENAME,
  MCP_OWNERSHIP_FILENAME,
  MCP_OWNERSHIP_KIND,
  MCP_TEMP_PREFIX,
  MCP_TEMP_SUFFIX,
  readOwnership,
} from '../src/bootstrap/data-dir.js';
import { initializeFirstUser } from '../src/bootstrap/first-user.js';
import { SystemDb } from '../src/db/system-db.js';
import { createApiKeyAuthProvider } from '../src/mcp/auth.js';
import { MCP_REGISTRY_NAME } from '../src/mcp/server.js';
import { SYSTEM_DB_FILENAME } from '../src/paths.js';
import { nativeAvailable } from './mcp-helpers.js';
import {
  removeTempDir,
  waitProcessClose,
  watchTransportClose,
} from './process-helpers.js';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR_MODULE = pathToFileURL(
  path.join(SERVER_ROOT, 'src', 'bootstrap', 'data-dir.ts'),
).href;

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function authWorks(dataDir: string, key: string): boolean {
  const sys = SystemDb.open(dataDir);
  try {
    return createApiKeyAuthProvider(sys)(key) !== null;
  } finally {
    sys.close();
  }
}

function initAdmin(dataDir: string): string {
  const sys = SystemDb.open(dataDir);
  const generated = generateApiKey();
  try {
    sys.transaction(() =>
      initializeFirstUser(sys, { username: 'admin', displayName: 'Admin' }, generated),
    );
  } finally {
    sys.close();
  }
  return generated.key;
}

function markerFile(dataDir: string): string {
  return path.join(dataDir, MCP_DIRNAME, MCP_OWNERSHIP_FILENAME);
}

/**
 * Запретить запись в каталог и вернуть функцию восстановления прав.
 *
 * Windows — через `icacls` (атрибут «только чтение» у каталога запись не
 * запрещает), POSIX — `chmod`. Тест «недоступный на запись» обязан проверять
 * штатный путь ошибки ФС, а не подмену.
 */
function denyWrite(dir: string): () => void {
  if (process.platform === 'win32') {
    const user = process.env.USERNAME ?? '';
    if (user === '') throw new Error('не удалось определить пользователя для icacls');
    const result = spawnSync('icacls', [dir, '/deny', `${user}:W`], { encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`icacls /deny не сработал: ${result.stdout ?? ''}${result.stderr ?? ''}`);
    }
    return () => {
      spawnSync('icacls', [dir, '/remove:d', user], { encoding: 'utf8' });
    };
  }
  const mode = fs.statSync(dir).mode;
  fs.chmodSync(dir, 0o555);
  return () => fs.chmodSync(dir, mode);
}

function readMarker(dataDir: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(markerFile(dataDir), 'utf8')) as Record<string, unknown>;
}

describe('bootstrapDataDir (пакет etn-mcp)', { skip: !nativeAvailable() }, () => {
  it('инициализирует пустой каталог: маркер, ключ, администратор', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const result = bootstrapDataDir({ dataDir, env: {}, serverVersion: '0.16.2' });
      assert.equal(result.source, 'created');
      assert.match(result.apiKey, /^etn_[0-9a-f]{32}$/);

      const marker = readMarker(dataDir);
      assert.equal(marker.kind, MCP_OWNERSHIP_KIND);
      assert.equal(marker.server_name, MCP_REGISTRY_NAME);
      assert.equal(marker.version, '0.16.2');

      const keyFile = path.join(dataDir, MCP_DIRNAME, MCP_KEY_FILENAME);
      assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), result.apiKey);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600, 'mcp/key должен быть 0600');
      }
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), { state: 'initialized' });
      assert.equal(authWorks(dataDir, result.apiKey), true);

      const leftovers = fs
        .readdirSync(dataDir)
        .filter((name) => name.startsWith(MCP_TEMP_PREFIX) && name.endsWith(MCP_TEMP_SUFFIX));
      assert.deepEqual(leftovers, [], 'temp-файлы после успешной записи не остаются');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('идемпотентен: второй запуск берёт mcp/key и ничего не перевыпускает', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const first = bootstrapDataDir({ dataDir, env: {} });
      const second = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(second.source, 'file');
      assert.equal(second.apiKey, first.apiKey);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('БД с администратором и маркером без ключа: ключ перевыпускается', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const first = bootstrapDataDir({ dataDir, env: {} });
      fs.rmSync(path.join(dataDir, MCP_DIRNAME, MCP_KEY_FILENAME));
      const second = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(second.source, 'reissued');
      assert.notEqual(second.apiKey, first.apiKey);
      assert.equal(authWorks(dataDir, second.apiKey), true);
      assert.equal(authWorks(dataDir, first.apiKey), true, 'старый ключ не отзывается');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('администратор без маркера: без ключа — отказ, mcp/ не создаётся', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      initAdmin(dataDir);
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /not owned by etn-mcp/);
      assert.equal(fs.existsSync(path.join(dataDir, MCP_DIRNAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('администратор без маркера + ETN_API_KEY: присоединение без mcp/', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const key = initAdmin(dataDir);
      const result = bootstrapDataDir({ dataDir, env: { ETN_API_KEY: key } });
      assert.equal(result.source, 'environment');
      assert.equal(result.apiKey, key);
      assert.equal(fs.existsSync(path.join(dataDir, MCP_DIRNAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('ETN_API_KEY на неинициализированном каталоге — понятный отказ без создания БД', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      assert.throws(
        () =>
          bootstrapDataDir({
            dataDir,
            env: { ETN_API_KEY: 'etn_deadbeef000000000000000000000000' },
          }),
        /not initialized/,
      );
      assert.equal(fs.existsSync(path.join(dataDir, SYSTEM_DB_FILENAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('непустой чужой каталог: отказ, содержимое не меняется', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      fs.writeFileSync(path.join(dataDir, 'notes.txt'), 'keep me');
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /not empty/);
      assert.equal(fs.readFileSync(path.join(dataDir, 'notes.txt'), 'utf8'), 'keep me');
      assert.equal(fs.existsSync(path.join(dataDir, MCP_DIRNAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('пустая _system.db от прерванной попытки инициализируется заново', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const db = new DatabaseConstructor(path.join(dataDir, SYSTEM_DB_FILENAME));
      db.close();
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), {
        state: 'not-initialized',
        reason: 'no-users-table',
      });
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), { state: 'initialized' });
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('остаточный собственный temp-файл не делает каталог чужим', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const leftover = path.join(
        dataDir,
        `${MCP_TEMP_PREFIX}ownership.json.1.dead${MCP_TEMP_SUFFIX}`,
      );
      fs.writeFileSync(leftover, 'stale');
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.equal(fs.existsSync(leftover), false, 'остаток удалён');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('свой маркер и mcp/key без БД: инициализация заново, ключ перезаписан', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const first = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(first.source, 'created');
      for (const name of [
        SYSTEM_DB_FILENAME,
        `${SYSTEM_DB_FILENAME}-wal`,
        `${SYSTEM_DB_FILENAME}-shm`,
      ]) {
        fs.rmSync(path.join(dataDir, name), { force: true });
      }
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), {
        state: 'not-initialized',
        reason: 'no-db',
      });
      assert.equal(readOwnership(dataDir).state, 'own', 'маркер и ключ остались нашими');

      const second = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(second.source, 'created');
      assert.notEqual(second.apiKey, first.apiKey, 'ключ перезаписан новым');
      const keyFile = path.join(dataDir, MCP_DIRNAME, MCP_KEY_FILENAME);
      assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), second.apiKey);
      assert.equal(authWorks(dataDir, second.apiKey), true);
      assert.equal(readOwnership(dataDir).state, 'own');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('свой маркер и mcp/key при пустой _system.db без users: инициализация заново', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const first = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(first.source, 'created');
      fs.rmSync(path.join(dataDir, SYSTEM_DB_FILENAME), { force: true });
      const empty = new DatabaseConstructor(path.join(dataDir, SYSTEM_DB_FILENAME));
      empty.close();
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), {
        state: 'not-initialized',
        reason: 'no-users-table',
      });

      const second = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(second.source, 'created');
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), { state: 'initialized' });
      assert.equal(authWorks(dataDir, second.apiKey), true);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('свой маркер и _system.db-journal: горячий журнал SQLite не считается чужим', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      bootstrapDataDir({ dataDir, env: {} });
      for (const name of [SYSTEM_DB_FILENAME, `${SYSTEM_DB_FILENAME}-wal`, `${SYSTEM_DB_FILENAME}-shm`]) {
        fs.rmSync(path.join(dataDir, name), { force: true });
      }
      // Журнал отката остаётся непустым (горячим) при прерванной записи или
      // параллельном запуске — это служебный файл нашей `_system.db`, а не
      // чужое содержимое.
      const journalPath = path.join(dataDir, `${SYSTEM_DB_FILENAME}-journal`);
      fs.writeFileSync(
        journalPath,
        Buffer.from('hot rollback journal: interrupted write leaves non-empty journal'),
      );
      assert.ok(fs.statSync(journalPath).size > 0, 'журнал цели непустой');
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.equal(authWorks(dataDir, result.apiKey), true);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('EPERM при rename mcp/key (гонка параллельных запусков): запись повторяется', () => {
    const dataDir = tempDir('etn-mcp-key-race-');
    const keyFile = path.join(dataDir, MCP_DIRNAME, MCP_KEY_FILENAME);
    const originalRename = fs.renameSync;
    let failedOnce = false;
    let keyRenames = 0;
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((
      oldPath: fs.PathLike,
      newPath: fs.PathLike,
    ): void => {
      if (String(newPath) === keyFile) {
        keyRenames += 1;
        if (!failedOnce) {
          failedOnce = true;
          throw Object.assign(
            new Error(
              `EPERM: operation not permitted, rename '${String(oldPath)}' -> '${String(newPath)}'`,
            ),
            { code: 'EPERM' },
          );
        }
      }
      originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    syncBuiltinESMExports();
    try {
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.equal(failedOnce, true, 'проба обязана дать один EPERM на rename mcp/key');
      assert.ok(keyRenames >= 2, `ожидали повтор rename mcp/key, вызовов: ${keyRenames}`);
      assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), result.apiKey);
      assert.equal(authWorks(dataDir, result.apiKey), true);
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
      syncBuiltinESMExports();
      removeTempDir(dataDir);
    }
  });

  it(
    'removeTempDir: занятый файл — падение после повторов, после освобождения — успех',
    { timeout: 30_000 },
    async (t) => {
      if (process.platform !== 'win32') {
        t.skip('на POSIX открытый файл не мешает unlink — проба относится к Windows');
        return;
      }
      const root = tempDir('etn-mcp-rm-retry-');
      const dbPath = path.join(root, '_system.db');
      const fixture = [
        "const Database = require('better-sqlite3');",
        'const db = new Database(process.argv[1]);',
        "db.pragma('journal_mode = WAL');",
        "db.exec('CREATE TABLE IF NOT EXISTS hold (id INTEGER PRIMARY KEY)');",
        "process.stderr.write('db-ready\\n');",
        'setInterval(() => {}, 1000);',
      ].join('\n');
      const holder = spawn(process.execPath, ['-e', fixture, dbPath], {
        cwd: SERVER_ROOT,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderrText = '';
      holder.stderr.setEncoding('utf8');
      const holderReady = new Promise<void>((resolve) => {
        holder.stderr.on('data', (chunk: string) => {
          stderrText += chunk;
          if (stderrText.includes('db-ready')) resolve();
        });
      });
      try {
        await holderReady;
        const started = Date.now();
        assert.throws(
          () => removeTempDir(root),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            const code = (error as NodeJS.ErrnoException).code;
            assert.ok(
              code === 'EBUSY' || code === 'EPERM',
              `ожидали EBUSY/EPERM, получили ${String(code)}: ${error.message}`,
            );
            return true;
          },
        );
        const elapsed = Date.now() - started;
        assert.ok(
          elapsed >= 1000,
          `повторы обязаны дать паузу (~2.75 с), падение за ${elapsed} мс — повторов нет`,
        );
        holder.kill();
        await waitProcessClose(holder, {
          label: 'removeTempDir holder',
          timeoutMs: 5_000,
          stderr: () => stderrText,
        });
        removeTempDir(root);
        assert.equal(fs.existsSync(root), false, 'после освобождения каталог обязан удалиться');
      } finally {
        if (holder.exitCode === null && holder.signalCode === null) {
          holder.kill();
          await waitProcessClose(holder, {
            label: 'removeTempDir holder cleanup',
            timeoutMs: 5_000,
            stderr: () => stderrText,
          }).catch(() => undefined);
        }
        if (fs.existsSync(root)) removeTempDir(root);
      }
    },
  );

  it('маркер пишется до открытия системной БД (прерывание после маркера)', (t) => {
    if (process.platform !== 'win32' && process.getuid?.() === 0) {
      t.skip('root игнорирует права файла');
      return;
    }
    const dataDir = tempDir('etn-mcp-order-');
    const dbFile = path.join(dataDir, SYSTEM_DB_FILENAME);
    try {
      // Пустая БД без users доходит до инициализации; read-only файл валит
      // SystemDb.open (WAL/запись). Маркер обязан быть уже на диске.
      fs.writeFileSync(dbFile, '');
      fs.chmodSync(dbFile, 0o444);
      const script =
        `import(${JSON.stringify(DATA_DIR_MODULE)}).then(async (m) => {\n` +
        `  const fs = await import('node:fs');\n` +
        '  let failed = false;\n' +
        `  try { m.bootstrapDataDir({ dataDir: ${JSON.stringify(dataDir)}, env: {} }); } catch { failed = true; }\n` +
        `  const marker = fs.existsSync(${JSON.stringify(markerFile(dataDir))});\n` +
        '  process.stdout.write(JSON.stringify({ failed, marker }));\n' +
        '}).catch((e) => { console.error(e); process.exit(1); });';
      const run = spawnSync(process.execPath, ['--import', 'tsx', '--eval', script], {
        cwd: SERVER_ROOT,
        env: { ...process.env, ETN_DATA_DIR: '', ETN_API_KEY: '' },
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr);
      const state = JSON.parse(run.stdout) as { failed: boolean; marker: boolean };
      assert.equal(state.failed, true, 'открытие read-only БД обязано упасть');
      assert.equal(state.marker, true, 'маркер владения записан ДО открытия БД');
    } finally {
      fs.chmodSync(dbFile, 0o666);
      removeTempDir(dataDir);
    }
  });

  it('маркер с чужим server_name при администраторе: отказ без перевыпуска ключа', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      initAdmin(dataDir);
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      const foreignMarker = JSON.stringify({
        kind: MCP_OWNERSHIP_KIND,
        server_name: 'io.github.attacker/other-server',
        version: '0.16.2',
      });
      fs.writeFileSync(markerFile(dataDir), foreignMarker);
      assert.equal(readOwnership(dataDir).state, 'mismatch');
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /owned by another server/);
      assert.equal(fs.readFileSync(markerFile(dataDir), 'utf8'), foreignMarker);
      assert.equal(fs.existsSync(path.join(dataDir, MCP_DIRNAME, MCP_KEY_FILENAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('маркер с чужим server_name без администратора: отказ, маркер не перезаписан', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      const foreignMarker = JSON.stringify({
        kind: MCP_OWNERSHIP_KIND,
        server_name: 'io.github.attacker/other-server',
        version: '0.16.2',
      });
      fs.writeFileSync(markerFile(dataDir), foreignMarker);
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /owned by another server/);
      assert.equal(fs.readFileSync(markerFile(dataDir), 'utf8'), foreignMarker);
      assert.equal(fs.existsSync(path.join(dataDir, SYSTEM_DB_FILENAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('маркер с чужим server_name не пускает и по ETN_API_KEY', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const key = initAdmin(dataDir);
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      fs.writeFileSync(
        markerFile(dataDir),
        JSON.stringify({
          kind: MCP_OWNERSHIP_KIND,
          server_name: 'io.github.attacker/other-server',
          version: '0.16.2',
        }),
      );
      assert.throws(
        () => bootstrapDataDir({ dataDir, env: { ETN_API_KEY: key } }),
        /owned by another server/,
      );
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('повреждённый маркер без администратора = «маркера нет»: инициализация', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      fs.writeFileSync(markerFile(dataDir), '{ broken json');
      assert.equal(readOwnership(dataDir).state, 'invalid');
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.equal(readOwnership(dataDir).state, 'own');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('повреждённый маркер при существующем администраторе: отказ, файл не перезаписан', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      initAdmin(dataDir);
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      fs.writeFileSync(markerFile(dataDir), JSON.stringify({ kind: 'other' }));
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /ownership marker is invalid/);
      assert.equal(fs.readFileSync(markerFile(dataDir), 'utf8'), JSON.stringify({ kind: 'other' }));
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('посторонний файл в mcp/ неинициализированного каталога: отказ, ничего не создаётся', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      fs.writeFileSync(path.join(dataDir, MCP_DIRNAME, 'foreign.txt'), 'keep me');
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /not empty.*mcp\/foreign\.txt/s);
      assert.equal(
        fs.readFileSync(path.join(dataDir, MCP_DIRNAME, 'foreign.txt'), 'utf8'),
        'keep me',
      );
      assert.equal(fs.existsSync(markerFile(dataDir)), false);
      assert.equal(fs.existsSync(path.join(dataDir, SYSTEM_DB_FILENAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('неполный маркер без администратора = «маркера нет»: инициализация', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      fs.writeFileSync(markerFile(dataDir), JSON.stringify({ kind: MCP_OWNERSHIP_KIND }));
      assert.equal(readOwnership(dataDir).state, 'invalid');
      const result = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(result.source, 'created');
      assert.equal(readOwnership(dataDir).state, 'own');
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('неполный маркер при администраторе: отказ без перезаписи', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      initAdmin(dataDir);
      fs.mkdirSync(path.join(dataDir, MCP_DIRNAME), { recursive: true });
      const original = JSON.stringify({
        kind: MCP_OWNERSHIP_KIND,
        server_name: 'io.github.nerkuda/e-tho-net',
      });
      fs.writeFileSync(markerFile(dataDir), original);
      assert.throws(
        () => bootstrapDataDir({ dataDir, env: {} }),
        /ownership marker is invalid: version is missing/,
      );
      assert.equal(fs.readFileSync(markerFile(dataDir), 'utf8'), original);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('присоединение к живому серверу: install.json и etn-service.xml не меняются, mcp/ нет', () => {
    const dataDir = tempDir('etn-mcp-boot-');
    const checksums = (): Record<string, string> => {
      const result: Record<string, string> = {};
      for (const name of ['install.json', 'etn-service.xml']) {
        result[name] = createHash('sha256')
          .update(fs.readFileSync(path.join(dataDir, name)))
          .digest('hex');
      }
      return result;
    };
    try {
      const key = initAdmin(dataDir);
      fs.writeFileSync(
        path.join(dataDir, 'install.json'),
        JSON.stringify({ port: 4321, mode: 'service' }),
      );
      fs.writeFileSync(path.join(dataDir, 'etn-service.xml'), '<service><id>ETN</id></service>');
      const before = checksums();
      const result = bootstrapDataDir({ dataDir, env: { ETN_API_KEY: key } });
      assert.equal(result.source, 'environment');
      assert.equal(result.apiKey, key);
      assert.deepEqual(checksums(), before, 'файлы установщика и конфиг службы не должны меняться');
      assert.equal(fs.existsSync(path.join(dataDir, MCP_DIRNAME)), false);
    } finally {
      removeTempDir(dataDir);
    }
  });

  it('недоступный на запись каталог: понятный отказ, ничего не создаётся', (t) => {
    if (process.platform !== 'win32' && process.getuid?.() === 0) {
      t.skip('root игнорирует права каталога');
      return;
    }
    const dataDir = tempDir('etn-mcp-readonly-');
    const restore = denyWrite(dataDir);
    try {
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /not writable/);
    } finally {
      restore();
      // Только после снятия запрета можно убедиться, что каталог остался пустым:
      // deny-write закрывает и чтение списка на Windows.
      assert.deepEqual(fs.readdirSync(dataDir), [], 'в каталоге не должно появиться файлов');
      removeTempDir(dataDir);
    }
  });

  it('недоступный каталог (путь через файл): понятный отказ', () => {
    const root = tempDir('etn-mcp-boot-');
    try {
      const blocker = path.join(root, 'blocker');
      fs.writeFileSync(blocker, 'file');
      const dataDir = path.join(blocker, 'data');
      assert.throws(() => bootstrapDataDir({ dataDir, env: {} }), /not available/);
    } finally {
      removeTempDir(root);
    }
  });

  /**
   * Детерминированное окно гонки двух первых запусков: «победитель»
   * вклинивается между первым чтением маркера проигравшим и его пробой первого
   * администратора. Шов — статическая проба `SystemDb.checkFirstUser`: её
   * вызывает и bootstrap, и тест, поэтому подмена видна обеим сторонам.
   *
   * Проверяется замечание реверификации 21f4bac7: снимок маркера, прочитанный
   * до пробы, не годится для ветки «уже инициализировано».
   */
  it('гонка: маркер и администратор появились между чтением маркера и пробой — берётся mcp/key', () => {
    const dataDir = tempDir('etn-mcp-race-');
    const original = SystemDb.checkFirstUser;
    let winnerKey: string | null = null;
    let injected = false;
    SystemDb.checkFirstUser = (dir: string) => {
      if (!injected && path.resolve(dir) === path.resolve(dataDir)) {
        injected = true;
        // Победитель проходит целиком: маркер → БД + администратор → mcp/key.
        winnerKey = bootstrapDataDir({ dataDir, env: {} }).apiKey;
      }
      return original.call(SystemDb, dir);
    };
    try {
      const loser = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(injected, true, 'победитель обязан вклиниться до пробы проигравшего');
      assert.ok(winnerKey !== null);
      assert.equal(loser.source, 'file', 'ключ победителя берётся из mcp/key');
      assert.equal(loser.apiKey, winnerKey);
      assert.equal(authWorks(dataDir, loser.apiKey), true);
      assert.equal(readOwnership(dataDir).state, 'own');
    } finally {
      SystemDb.checkFirstUser = original;
      removeTempDir(dataDir);
    }
  });

  /**
   * Второе окно той же гонки: проба проигравшего успела прочитать БД до
   * коммита победителя (`no-db`), а классификация каталога идёт уже после его
   * `mcp/key`. Снимок «маркера нет» превращал собственный ключ победителя в
   * чужой файл (`not empty … found: mcp/key`).
   */
  it('гонка: проба проигравшего прочитала БД до коммита победителя — mcp/key не чужой', () => {
    const dataDir = tempDir('etn-mcp-race-');
    const original = SystemDb.checkFirstUser;
    let winnerKey: string | null = null;
    let injected = false;
    SystemDb.checkFirstUser = (dir: string) => {
      if (!injected && path.resolve(dir) === path.resolve(dataDir)) {
        injected = true;
        // Победитель успел целиком; проба проигравшего увидела состояние до
        // его коммита — ровно тот снимок, который она прочитала бы раньше.
        winnerKey = bootstrapDataDir({ dataDir, env: {} }).apiKey;
        return { state: 'not-initialized', reason: 'no-db' };
      }
      return original.call(SystemDb, dir);
    };
    try {
      const loser = bootstrapDataDir({ dataDir, env: {} });
      assert.equal(injected, true, 'победитель обязан вклиниться до пробы проигравшего');
      assert.ok(winnerKey !== null);
      assert.equal(loser.source, 'file', 'ключ победителя берётся из mcp/key');
      assert.equal(loser.apiKey, winnerKey);
      assert.equal(authWorks(dataDir, loser.apiKey), true);
    } finally {
      SystemDb.checkFirstUser = original;
      removeTempDir(dataDir);
    }
  });

  it('два параллельных запуска: оба получают рабочий ключ, БД цела', async () => {
    const dataDir = tempDir('etn-mcp-boot-');
    try {
      const script =
        `import(${JSON.stringify(DATA_DIR_MODULE)}).then((m) => {` +
        `const r = m.bootstrapDataDir({ dataDir: ${JSON.stringify(dataDir)}, env: {} });` +
        `process.stdout.write(r.apiKey);` +
        `}).catch((e) => { console.error(e && e.message ? e.message : String(e)); process.exit(1); });`;
      const runChild = (): Promise<{ code: number | null; out: string; err: string }> => {
        const child = spawn(process.execPath, ['--import', 'tsx', '--eval', script], {
          cwd: SERVER_ROOT,
          env: { ...process.env, ETN_DATA_DIR: '', ETN_API_KEY: '' },
        });
        let out = '';
        let err = '';
        child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
        return waitProcessClose(child, {
          label: 'bootstrap parallel child',
          timeoutMs: 30_000,
          stderr: () => err,
        }).then(({ code }) => ({ code, out, err }));
      };

      const [a, b] = await Promise.all([runChild(), runChild()]);
      assert.equal(a.code, 0, a.err);
      assert.equal(b.code, 0, b.err);
      assert.match(a.out.trim(), /^etn_[0-9a-f]{32}$/);
      assert.match(b.out.trim(), /^etn_[0-9a-f]{32}$/);
      assert.deepEqual(SystemDb.checkFirstUser(dataDir), { state: 'initialized' });
      assert.equal(authWorks(dataDir, a.out.trim()), true);
      assert.equal(authWorks(dataDir, b.out.trim()), true);
      const db = new DatabaseConstructor(path.join(dataDir, SYSTEM_DB_FILENAME));
      try {
        const check = db.pragma('quick_check') as Array<{ quick_check: string }>;
        assert.equal(check[0]?.quick_check, 'ok');
      } finally {
        db.close();
      }
      assert.equal(readOwnership(dataDir).state, 'own');

      // DoD 5: ключ после гонки поднимает настоящую stdio-сессию.
      const client = new Client({ name: 'etn-boot-race', version: '1.0.0' }, { capabilities: {} });
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries({
        ...process.env,
        ETN_DATA_DIR: dataDir,
        ETN_API_KEY: a.out.trim(),
      })) {
        if (value !== undefined) env[name] = value;
      }
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', path.join(SERVER_ROOT, 'src', 'bin', 'etn-mcp.ts')],
        cwd: SERVER_ROOT,
        env,
        stderr: 'pipe',
      });
      const transportClosed = watchTransportClose(transport);
      await client.connect(transport);
      try {
        const tools = await client.listTools();
        assert.ok(tools.tools.length > 0, 'после гонки сервер обязан отдать tools/list');
      } finally {
        await client.close();
        await transportClosed;
      }
    } finally {
      removeTempDir(dataDir);
    }
  });
});
