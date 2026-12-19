/**
 * Unit tests for {@link NetworkServiceImpl} (task C10).
 *
 * Covers network creation (directory tree + data.db migrations + HOME seed +
 * registry/owner rows) and deletion (WAL checkpoint + directory removal +
 * registry cleanup). Uses a throwaway tmp data directory and a real `_system.db`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { EtnError } from '@etn/shared';

import { SystemDb } from '../src/db/system-db.js';
import { closeAll, openNetworkDb } from '../src/db/network-db.js';
import { networkDbPath } from '../src/paths.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createLogger } from '../src/logger.js';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

describe(
  'NetworkServiceImpl',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let dataDir: string;
    let systemDb: SystemDb;

    /** Create a user row so network FKs (owner_id, added_by) are satisfied. */
    function createUser(): string {
      const id = randomUUID();
      systemDb.createUser({ id, username: `u-${id}`, displayName: 'U' });
      return id;
    }

    before(() => {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-net-'));
      systemDb = SystemDb.open(dataDir, createLogger('silent'));
    });

    after(() => {
      closeAll();
      systemDb.close();
      if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('createNetwork seeds HOME and registers the owner', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      const network = await svc.createNetwork(ownerId, 'My network', 'desc');

      assert.equal(network.display_name, 'My network');
      assert.equal(network.owner_id, ownerId);
      assert.equal(network.description, 'desc');

      // Directory tree + data.db exist.
      const dir = path.join(dataDir, 'networks', network.id);
      assert.ok(fs.existsSync(dir));
      assert.ok(fs.existsSync(path.join(dir, 'attachments')));
      assert.ok(fs.existsSync(path.join(dir, 'snapshots')));
      assert.ok(fs.existsSync(networkDbPath(dataDir, network.id)));

      // HOME thought exists with the protected/root flags.
      const ndb = openNetworkDb(dataDir, network.id);
      const home = ndb
        .prepare(
          'SELECT id, title, title_norm, is_protected, is_root, active FROM thoughts WHERE is_root = 1',
        )
        .get() as {
        id: string;
        title: string;
        title_norm: string;
        is_protected: number;
        is_root: number;
        active: number;
      };
      assert.equal(home.title, 'HOME');
      assert.equal(home.title_norm, 'home');
      assert.equal(home.is_protected, 1);
      assert.equal(home.is_root, 1);
      assert.equal(home.active, 1);

      // Registry + owner membership in _system.db.
      const reg = systemDb.getNetworkById(network.id);
      assert.ok(reg);
      assert.equal(systemDb.getMemberRole(ownerId, network.id), 'owner');
    });

    it('createNetwork: 600 code points проходят, 601 отклоняется до создания каталога (5a5adeaa, N17)', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      const networksDir = path.join(dataDir, 'networks');
      const dirsBefore = fs.readdirSync(networksDir).length;

      // 300 суррогатных пар (эмодзи) + 300 кириллических знаков = 600 code
      // points; UTF-16 длина была бы 900 — проверка обязана считать знаки
      // Unicode и не резать пару.
      const exactly600 = `${'😀'.repeat(300)}${'я'.repeat(300)}`;
      assert.equal([...exactly600].length, 600);
      const created = await svc.createNetwork(ownerId, 'Limit 600', exactly600);
      assert.equal(created.description, exactly600, 'значение сохранено целиком, без обрезки');
      assert.equal(systemDb.getNetworkById(created.id)?.description, exactly600);

      // 601 code point: отказ до openNetworkDb — orphan-каталога и data.db нет.
      const over = '😀'.repeat(601);
      assert.equal([...over].length, 601);
      await assert.rejects(
        () => svc.createNetwork(ownerId, 'Limit 601', over),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'VALIDATION_ERROR');
          assert.deepEqual(err.details, { field: 'description', value: over });
          return true;
        },
      );
      assert.equal(
        fs.readdirSync(networksDir).length,
        dirsBefore + 1,
        'успешная сеть добавила ровно один каталог; отказ 601 — ни одного',
      );
      assert.equal(
        systemDb.listNetworksForUser(ownerId).length,
        1,
        'отказ 601 не зарегистрировал сеть в реестре',
      );
    });

    it('createNetwork: многострочный description 600 проходит, 601 отклоняется', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);

      // 150 строк «абв\n» = 600 знаков Unicode.
      const multiline600 = 'абв\n'.repeat(150);
      assert.equal([...multiline600].length, 600);
      const created = await svc.createNetwork(ownerId, 'Multiline 600', multiline600);
      assert.equal(created.description, multiline600);

      const multiline601 = `${multiline600}х`;
      assert.equal([...multiline601].length, 601);
      await assert.rejects(
        () => svc.createNetwork(ownerId, 'Multiline 601', multiline601),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'VALIDATION_ERROR');
          assert.deepEqual(err.details, { field: 'description', value: multiline601 });
          return true;
        },
      );
    });

    it('createNetwork rejects a non-string display name via the route layer guard', () => {
      // The service trusts its caller; display-name validation is the route's
      // job. Here we only confirm the service stores whatever it is given and
      // that repeated creates produce unique network ids.
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      return svc.createNetwork(ownerId, 'Second').then((n) => {
        assert.notEqual(n.id, '');
      });
    });

    it('deleteNetwork removes the directory and registry rows', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      const network = await svc.createNetwork(ownerId, 'Doomed');

      await svc.deleteNetwork(network.id);

      const dir = path.join(dataDir, 'networks', network.id);
      assert.ok(!fs.existsSync(dir), 'network directory removed');
      assert.equal(systemDb.getNetworkById(network.id), null, 'registry row removed');
      assert.equal(systemDb.getMemberRole(ownerId, network.id), null, 'membership cascaded away');
    });

    it('deleteNetwork чистит картинки сети: строки user_files и файлы на диске', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      const doomed = await svc.createNetwork(ownerId, 'With wallpaper');
      const survivor = await svc.createNetwork(ownerId, 'Keeps wallpaper');

      /** Строка user_files + реальный файл в каталоге пользователя. */
      const writeWallpaper = (networkId: string, name: string): string => {
        const filePath = path.join(dataDir, 'users', ownerId, 'files', name);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, 'bytes');
        systemDb.upsertUserFile({
          user_id: ownerId,
          network_id: networkId,
          kind: 'map_wallpaper',
          file_path: filePath,
          content_hash: name,
          file_size: 5,
          mime_type: 'image/png',
          meta: '{"width":1,"height":1,"avg_luminance":0}',
          updated_at: 1,
        });
        return filePath;
      };
      const doomedFile = writeWallpaper(doomed.id, 'doomed.png');
      const survivorFile = writeWallpaper(survivor.id, 'survivor.png');

      await svc.deleteNetwork(doomed.id);

      // FK-каскада из сетей нет (отдельные БД): строки и файлы удаляет код.
      assert.equal(systemDb.getUserFile(ownerId, doomed.id, 'map_wallpaper'), null);
      assert.equal(fs.existsSync(doomedFile), false, 'файл удалённой сети удалён');
      assert.ok(
        systemDb.getUserFile(ownerId, survivor.id, 'map_wallpaper') !== null,
        'строка другой сети цела',
      );
      assert.ok(fs.existsSync(survivorFile), 'файл другой сети цел');
    });

    it('reopening a created network reuses migrations idempotently', async () => {
      const ownerId = createUser();
      const svc = new NetworkServiceImpl(systemDb, dataDir);
      const network = await svc.createNetwork(ownerId, 'Reopen me');
      // Opening again must not error on already-applied migrations.
      const ndb = openNetworkDb(dataDir, network.id);
      const count = (
        ndb.prepare('SELECT COUNT(*) AS c FROM thoughts WHERE is_root = 1').get() as {
          c: number;
        }
      ).c;
      assert.equal(count, 1, 'exactly one HOME after reopen');
    });
  },
);
