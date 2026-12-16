/**
 * Integration tests for /networks routes (task B13) via app.inject.
 *
 * Requires the `better-sqlite3` native binding; skipped otherwise. Most flows
 * seed networks + memberships directly into `_system.db` and exercise
 * GET/PATCH/members/preferences; the POST test (updated in C10) drives the real
 * {@link NetworkServiceImpl} against a throwaway data directory.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import {
  DEFAULT_MCP_SESSION_IDLE_TTL_MS,
  DEFAULT_UPDATE_CONFIG,
} from '../src/config.js';
import type { ServerConfig } from '../src/config.js';
import { resolveClientChannel } from '../src/version.js';
import { SystemDb } from '../src/db/system-db.js';
import { closeAll as closeAllNetworkDbs, closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { systemMigrationsDir } from '../src/paths.js';
import { createServer } from '../src/http/server.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createLogger } from '../src/logger.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Одноразовый dataDir прогона: маршруты пишут сети на диск, поэтому общий
 * `/tmp/etn-test` копил каталоги сетей между прогонами (ошибка ffe6edd2).
 * Тесты, которым нужен собственный каталог, переопределяют `dataDir` ниже.
 */
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-routes-networks-'));

after(() => {
  // На Windows открытая сеть держит data.db — без закрытия rmSync падает EBUSY.
  closeAllNetworkDbs();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

const TEST_CONFIG: ServerConfig = {
  dataDir: TEST_DATA_DIR,
  host: '127.0.0.1',
  port: 0,
  tls: null,
  logLevel: 'silent',
  mcp: { enabled: false, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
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

interface SeededUser {
  userId: string;
  key: string;
}

/** Build the app with an admin and (optionally) a seeded network. */
async function buildApp(): Promise<{
  app: FastifyInstance;
  sys: SystemDb;
  db: Database.Database;
  admin: SeededUser;
}> {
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
  const app = await createServer({
    config: TEST_CONFIG,
    systemDb: sys,
    logger: createLogger('silent'),
  });
  return { app, sys, db, admin: { userId: adminId, key: gen.key } };
}

/** Seed a network + owner membership directly. */
function seedNetwork(db: Database.Database, ownerId: string): string {
  const networkId = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO networks (id, display_name, owner_id, description, created_at, updated_at) VALUES (?, 'Net', ?, 'desc', ?, ?)",
  ).run(networkId, ownerId, now, now);
  db.prepare(
    "INSERT INTO network_members (network_id, user_id, role, added_at, added_by) VALUES (?, ?, 'owner', ?, ?)",
  ).run(networkId, ownerId, now, ownerId);
  return networkId;
}

/** Seed a non-owner user + key + membership in a network. */
function seedMember(
  sys: SystemDb,
  db: Database.Database,
  networkId: string,
  addedBy: string,
  username: string,
): SeededUser {
  const userId = randomUUID();
  sys.createUser({ id: userId, username, displayName: username });
  const gen = generateApiKey();
  sys.createApiKey({
    id: randomUUID(),
    userId,
    label: 'p',
    keyHash: hashApiKey(gen.key),
    keyPrefix: gen.keyPrefix,
  });
  db.prepare(
    "INSERT INTO network_members (network_id, user_id, role, added_at, added_by) VALUES (?, ?, 'member', ?, ?)",
  ).run(networkId, userId, new Date().toISOString(), addedBy);
  return { userId, key: gen.key };
}

describe(
  '/networks routes',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('lists networks the user belongs to', async () => {
      const { app, sys, db, admin } = await buildApp();
      seedNetwork(db, admin.userId);
      try {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(res.statusCode, 200);
        const data = res.json().data as Array<{ id: string; role: string; members_count: number }>;
        assert.equal(data.length, 1);
        assert.equal(data[0]?.role, 'owner');
        assert.equal(data[0]?.members_count, 1);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('rejects a non-member from reading a network (403)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      const outsider = randomUUID();
      sys.createUser({ id: outsider, username: 'out', displayName: 'Out' });
      const gen = generateApiKey();
      sys.createApiKey({
        id: randomUUID(),
        userId: outsider,
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      try {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${gen.key}` },
        });
        assert.equal(res.statusCode, 403);
        assert.equal(res.json().error.code, 'FORBIDDEN');
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('POST /networks creates a real network (C10)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-post-'));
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
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Brand new' },
        });
        assert.equal(res.statusCode, 201);
        const created = res.json().data as { id: string; display_name: string; owner_id: string };
        assert.equal(created.display_name, 'Brand new');
        assert.equal(created.owner_id, adminId);
        // The per-network directory and data.db were created on disk.
        assert.ok(fs.existsSync(path.join(dataDir, 'networks', created.id, 'data.db')));
        // The owner membership was recorded in _system.db.
        assert.equal(sys.getMemberRole(adminId, created.id), 'owner');
      } finally {
        await app.close();
        sys.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('POST /networks: непустые type_roles валидируются до регистрации сети (9ea7fe0b)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-post-roles-'));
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
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      const headers = { authorization: `Bearer ${gen.key}` };
      const networksDir = path.join(dataDir, 'networks');
      const networkDirs = (): string[] =>
        fs.existsSync(networksDir) ? fs.readdirSync(networksDir).sort() : [];
      try {
        // 1. Несуществующий id типа в роли — 422, сети нет и её БД не осталась.
        const missing = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: {
            display_name: 'Bad roles',
            type_roles: { table_of_contents: randomUUID() },
          },
        });
        assert.equal(missing.statusCode, 422, missing.body);
        const err = missing.json().error as { code: string; details?: Record<string, unknown> };
        assert.equal(err.code, 'VALIDATION_ERROR');
        assert.match(
          String(err.details?.field ?? ''),
          /^type_roles\./,
          'адрес поля роли в details',
        );
        assert.deepEqual(sys.listNetworksForUser(adminId), [], 'сеть не создана');
        assert.deepEqual(networkDirs(), [], 'каталог и data.db не остались');

        // 2. Корневой тип, созданный миграцией вместе с сетью, допустим: 201,
        // роль сохранена, has_structure включён.
        const rootTypeId = '00000000-0000-4000-8000-000000000001';
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Root role', type_roles: { table_of_contents: rootTypeId } },
        });
        assert.equal(created.statusCode, 201, created.body);
        const dto = created.json().data as {
          id: string;
          type_roles: Record<string, string | null>;
          has_structure: boolean;
        };
        assert.equal(dto.type_roles.table_of_contents, rootTypeId);
        assert.equal(dto.has_structure, true, 'роль оглавления видна в структуре сети');
        assert.deepEqual(networkDirs(), [dto.id], 'каталог только у созданной сети');

        // 3. Неизвестный ключ роли — 422, новая сеть не создаётся.
        const badKey = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Bad key', type_roles: { unknown_role: null } },
        });
        assert.equal(badKey.statusCode, 422);
        assert.equal((badKey.json().error as { code: string }).code, 'VALIDATION_ERROR');
        assert.deepEqual(networkDirs(), [dto.id], 'нового каталога нет');

        // 4. Отсутствующий и пустой словарь — 201 как раньше.
        for (const payload of [
          { display_name: 'No roles' },
          { display_name: 'Empty roles', type_roles: {} },
          { display_name: 'Null role', type_roles: { table_of_contents: null } },
        ]) {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/networks',
            headers,
            payload,
          });
          assert.equal(res.statusCode, 201, `${JSON.stringify(payload)}: ${res.body}`);
        }
      } finally {
        await app.close();
        sys.close();
        closeAllNetworkDbs();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('PATCH /networks/{id}: home_thought_id назначает HOME, переназначает и отказывает (1013b281)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-home-patch-'));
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
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      const headers = { authorization: `Bearer ${gen.key}` };
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Home net' },
        });
        assert.equal(created.statusCode, 201);
        const networkId = (created.json().data as { id: string }).id;

        const ndb = openNetworkDb(dataDir, networkId);
        const seededHome = ndb
          .prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1')
          .get() as { id: string };
        const flags = (id: string): { is_root: number; is_protected: number } =>
          ndb
            .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(id, BASE_LAYER_ID) as {
            is_root: number;
            is_protected: number;
          };
        const homeIds = (): string[] =>
          (
            ndb.prepare('SELECT id FROM thoughts_v WHERE is_root = 1').all() as Array<{ id: string }>
          ).map((row) => row.id);

        const makeThought = async (title: string): Promise<string> => {
          const res = await app.inject({
            method: 'POST',
            url: `/api/v1/networks/${networkId}/thoughts`,
            headers,
            payload: { title },
          });
          assert.equal(res.statusCode, 201, res.body);
          return (res.json().data as { id: string }).id;
        };
        const one = await makeThought('One');
        const two = await makeThought('Two');
        const three = await makeThought('Three');

        // Назначение: прежняя HOME теряет признаки, новая получает, вход один.
        const assignOne = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: one },
        });
        assert.equal(assignOne.statusCode, 200, assignOne.body);
        assert.deepEqual(flags(one), { is_root: 1, is_protected: 1 });
        assert.deepEqual(flags(seededHome.id), { is_root: 0, is_protected: 0 });
        assert.deepEqual(homeIds(), [one]);

        // Изменение зафиксировано в журнале и событием network.updated.
        const audit = sys.queryAudit({ category: 'network' });
        assert.equal(audit.length, 2, 'network.create + network.update');
        const updateRow = audit.find((row) => row.action === 'network.update');
        assert.ok(updateRow !== undefined);
        assert.equal(
          (updateRow.details as { home_thought_id?: string }).home_thought_id,
          one,
        );
        const events = db
          .prepare('SELECT type, data FROM event_log WHERE network_id = ? ORDER BY seq')
          .all(networkId) as Array<{ type: string; data: string }>;
        const homeEvent = events.filter((row) => row.type === 'network.updated').at(-1);
        assert.ok(homeEvent !== undefined, 'network.updated отправлен');
        // `event_log.data` — конверт события целиком: полезная нагрузка в `.data`.
        const homePayload = (JSON.parse(homeEvent.data) as {
          data?: { home_thought_id?: string };
        }).data;
        assert.equal(homePayload?.home_thought_id, one);

        // Переназначение на другую мысль: та же инвариантность.
        const assignTwo = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: two },
        });
        assert.equal(assignTwo.statusCode, 200, assignTwo.body);
        assert.deepEqual(flags(one), { is_root: 0, is_protected: 0 });
        assert.deepEqual(flags(two), { is_root: 1, is_protected: 1 });
        assert.deepEqual(homeIds(), [two]);

        // Повтор того же значения — no-op: входа не меняет и следа не оставляет.
        const eventCount = (): number =>
          (
            db.prepare('SELECT COUNT(*) AS c FROM event_log WHERE network_id = ?').get(networkId) as {
              c: number;
            }
          ).c;
        const auditCount = (): number => sys.queryAudit({ category: 'network' }).length;
        const eventsBefore = eventCount();
        const auditsBefore = auditCount();
        const networkUpdatedBefore = sys.getNetworkById(networkId)?.updated_at;
        // Пауза: разрешение `updated_at` — миллисекунды, иначе ложная запись
        // могла бы дать ту же строку и тест не поймал бы её.
        await new Promise((resolve) => setTimeout(resolve, 5));
        const repeat = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: two },
        });
        assert.equal(repeat.statusCode, 200, repeat.body);
        assert.equal(eventCount(), eventsBefore, 'повтор HOME события не порождает');
        assert.equal(auditCount(), auditsBefore, 'повтор HOME audit_log не пишет');
        assert.equal(
          sys.getNetworkById(networkId)?.updated_at,
          networkUpdatedBefore,
          'повтор HOME не двигает updated_at сети',
        );

        // Отказы: несуществующая, неактивная, помеченная, из другой сети.
        const missing = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: randomUUID() },
        });
        assert.equal(missing.statusCode, 404);
        assert.equal((missing.json() as { error: { code: string } }).error.code, 'NOT_FOUND');

        const deactivate = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}/thoughts/${three}`,
          headers,
          payload: { active: false },
        });
        assert.equal(deactivate.statusCode, 200, deactivate.body);
        const inactive = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: three },
        });
        assert.equal(inactive.statusCode, 422);
        assert.deepEqual(
          (inactive.json() as { error: { code: string; details: unknown } }).error.details,
          { field: 'home_thought_id', value: three, reason: 'inactive' },
        );

        await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}/thoughts/${three}`,
          headers,
          payload: { active: true, marked_for_deletion: true },
        });
        const trashed = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: three },
        });
        assert.equal(trashed.statusCode, 422);
        assert.equal(
          (trashed.json() as { error: { details: { reason: string } } }).error.details.reason,
          'trashed',
        );

        const otherNet = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers,
          payload: { display_name: 'Other net' },
        });
        const otherId = (otherNet.json().data as { id: string }).id;
        const otherHome = openNetworkDb(dataDir, otherId)
          .prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1')
          .get() as { id: string };
        const foreign = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: otherHome.id },
        });
        assert.equal(foreign.statusCode, 404, 'мысль другой сети — NOT_FOUND');

        // HOME защищена: деактивация и удаление — PROTECTED_ENTITY.
        const deactivateHome = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}/thoughts/${two}`,
          headers,
          payload: { active: false },
        });
        assert.equal(deactivateHome.statusCode, 422);
        assert.equal(
          (deactivateHome.json() as { error: { code: string } }).error.code,
          'PROTECTED_ENTITY',
        );
        const deleteHome = await app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${networkId}/thoughts/${two}`,
          headers,
        });
        assert.equal(deleteHome.statusCode, 422);
        assert.equal(
          (deleteHome.json() as { error: { code: string } }).error.code,
          'PROTECTED_ENTITY',
        );
        // Вход не сдвинулся ни одним отказом.
        assert.deepEqual(homeIds(), [two]);

        // Аномалия «два корня» чистится даже назначением уже текущей HOME:
        // до доработки ветка no-op отвечала 200 и оставляла оба корня.
        ndb
          .prepare('UPDATE thoughts SET is_root = 1, is_protected = 1 WHERE id = ? AND layer_id = ?')
          .run(one, BASE_LAYER_ID);
        assert.equal(homeIds().length, 2, 'аномалия воспроизведена');
        // Запрашиваем первый по id корень: именно его возвращает
        // `getHomeThoughtId` (ORDER BY id), поэтому путь — ветка no-op.
        const currentHome = homeIds().sort()[0]!;
        const repair = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers,
          payload: { home_thought_id: currentHome },
        });
        assert.equal(repair.statusCode, 200, repair.body);
        assert.deepEqual(homeIds(), [currentHome], 'лишний корень вычищен');
        assert.deepEqual(flags(currentHome), { is_root: 1, is_protected: 1 });
        assert.deepEqual(
          flags(currentHome === one ? two : one),
          { is_root: 0, is_protected: 0 },
          'у лишнего корня признаки сняты',
        );
      } finally {
        await app.close();
        sys.close();
        closeAllNetworkDbs();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('POST /networks: предел 600 code points; 601 → 422 без сети, каталога и audit_log (5a5adeaa)', async () => {
      const { app, sys, admin } = await buildApp();
      try {
        const networksDir = path.join(TEST_DATA_DIR, 'networks');
        const dirsBefore = fs.existsSync(networksDir) ? fs.readdirSync(networksDir).length : 0;

        // 601 code point: доменная VALIDATION_ERROR должна дойти до клиента
        // (K1), сеть не создаётся, orphan-каталога и строк audit_log нет.
        const over = '😀'.repeat(601);
        const bad = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Over the limit', description: over },
        });
        assert.equal(bad.statusCode, 422);
        const badBody = bad.json() as {
          error: { code: string; message: string; details: { field: string; value: string } };
        };
        assert.equal(badBody.error.code, 'VALIDATION_ERROR');
        assert.deepEqual(badBody.error.details, { field: 'description', value: over });
        assert.equal(sys.listNetworksForUser(admin.userId).length, 0, 'сеть не создана');
        const dirsAfterFail = fs.existsSync(networksDir) ? fs.readdirSync(networksDir).length : 0;
        assert.equal(dirsAfterFail, dirsBefore, 'orphan-каталога нет');
        assert.equal(sys.queryAudit({ category: 'network' }).length, 0, 'доменных строк нет');
        assert.equal(sys.queryAudit({ category: 'data' }).length, 0, 'строк вызова нет');

        // Ровно 600 code points (300 суррогатных пар + 300 знаков) проходят,
        // значение сохраняется целиком.
        const exactly600 = `${'😀'.repeat(300)}${'я'.repeat(300)}`;
        const ok = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'At the limit', description: exactly600 },
        });
        assert.equal(ok.statusCode, 201);
        const okBody = ok.json().data as { id: string; description: string | null };
        assert.equal(okBody.description, exactly600, 'значение не обрезано');
        assert.equal(sys.queryAudit({ category: 'network' }).length, 1, 'одна network.create');
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('POST /networks: многострочный description 600 проходит, 601 → 422 (5a5adeaa)', async () => {
      const { app, sys, admin } = await buildApp();
      try {
        const multiline600 = 'абв\n'.repeat(150);
        const ok = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Multiline 600', description: multiline600 },
        });
        assert.equal(ok.statusCode, 201);
        assert.equal((ok.json().data as { description: string }).description, multiline600);

        const multiline601 = `${multiline600}х`;
        const bad = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Multiline 601', description: multiline601 },
        });
        assert.equal(bad.statusCode, 422);
        assert.deepEqual(
          (bad.json() as { error: { details: unknown } }).error.details,
          { field: 'description', value: multiline601 },
        );
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('K1: POST /networks пробрасывает доменную EtnError — 422 с теми же details, не 500 (5a5adeaa)', async () => {
      const { app, sys, admin } = await buildApp();
      // Сервис-заглушка: доменная ошибка предела обязана дойти без обёртки в
      // INTERNAL. Патчим прототип, потому что `createServer` конструирует
      // NetworkServiceImpl сам.
      const originalCreate = NetworkServiceImpl.prototype.createNetwork;
      const stubDetails = { field: 'description', value: 'stub-601-5a5adeaa' };
      NetworkServiceImpl.prototype.createNetwork = async function () {
        throw new EtnError('VALIDATION_ERROR', 'stub: description over the limit', stubDetails);
      };
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Stub throws' },
        });
        assert.equal(res.statusCode, 422, 'доменный 422 не должен превращаться в 500');
        const body = res.json() as {
          error: { code: string; message: string; details: unknown };
        };
        assert.equal(body.error.code, 'VALIDATION_ERROR');
        assert.equal(body.error.message, 'stub: description over the limit');
        assert.deepEqual(body.error.details, stubDetails);
      } finally {
        NetworkServiceImpl.prototype.createNetwork = originalCreate;
        await app.close();
        sys.close();
      }
    });

    it('PATCH /networks/{id}: изменённый 601 → 422 без записи, 600 проходит (5a5adeaa)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      try {
        const over = 'ж'.repeat(601);
        const bad = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Renamed anyway', description: over },
        });
        assert.equal(bad.statusCode, 422);
        assert.deepEqual(
          (bad.json() as { error: { details: unknown } }).error.details,
          { field: 'description', value: over },
        );
        // Ни одно поле не записано, audit_log пуст.
        assert.equal(sys.getNetworkById(networkId)?.display_name, 'Net');
        assert.equal(sys.getNetworkById(networkId)?.description, 'desc');
        assert.equal(sys.queryAudit({ category: 'network' }).length, 0);

        const exactly600 = 'я'.repeat(600);
        const ok = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { description: exactly600 },
        });
        assert.equal(ok.statusCode, 200);
        assert.equal((ok.json().data as { description: string }).description, exactly600);
        assert.equal(sys.queryAudit({ category: 'network' }).length, 1, 'одна network.update');
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('PATCH /networks/{id}: неизменённое длинное самоописание не блокирует правку (7faff500)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      const longDescription = 'я'.repeat(900);
      const longWhenToUse = 'ж'.repeat(900);
      db.prepare('UPDATE networks SET description = ?, when_to_use = ? WHERE id = ?').run(
        longDescription,
        longWhenToUse,
        networkId,
      );
      try {
        // Сеть с длинным значением читается целиком.
        const get = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(get.statusCode, 200);
        const got = get.json().data as { description: string; when_to_use: string };
        assert.equal(got.description, longDescription);
        assert.equal(got.when_to_use, longWhenToUse);

        // Неизменённое длинное описание + правка другого поля — проходит.
        const renamed = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { display_name: 'Renamed', description: longDescription },
        });
        assert.equal(renamed.statusCode, 200);
        const renamedDto = renamed.json().data as {
          display_name: string;
          description: string;
          when_to_use: string;
        };
        assert.equal(renamedDto.display_name, 'Renamed');
        assert.equal(renamedDto.description, longDescription, 'значение не обрезано');
        assert.equal(sys.getNetworkById(networkId)?.description, longDescription);

        // Неизменённый длинный when_to_use + правка conventions — проходит.
        const conventions = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { when_to_use: longWhenToUse, conventions: 'Новые правила.' },
        });
        assert.equal(conventions.statusCode, 200);
        assert.equal((conventions.json().data as { when_to_use: string }).when_to_use, longWhenToUse);
        assert.equal(sys.getNetworkById(networkId)?.conventions, 'Новые правила.');

        // Изменённый when_to_use сверх предела — 422, значения не меняются.
        const overWhen = 'ж'.repeat(601);
        const bad = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { when_to_use: overWhen },
        });
        assert.equal(bad.statusCode, 422);
        assert.deepEqual(
          (bad.json() as { error: { details: unknown } }).error.details,
          { field: 'when_to_use', value: overWhen },
        );
        assert.equal(sys.getNetworkById(networkId)?.when_to_use, longWhenToUse);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('owner adds and removes a member, and lists them', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      const other = randomUUID();
      sys.createUser({ id: other, username: 'other', displayName: 'Other' });
      try {
        const add = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { user_id: other },
        });
        assert.equal(add.statusCode, 201);
        assert.equal(add.json().data.role, 'member');

        const list = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(list.statusCode, 200);
        assert.equal((list.json().data as unknown[]).length, 2);

        const del = await app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${networkId}/members/${other}`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(del.statusCode, 204);

        const list2 = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal((list2.json().data as unknown[]).length, 1);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('transfers ownership atomically', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      const member = seedMember(sys, db, networkId, admin.userId, 'member1');
      try {
        const res = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}/members/${member.userId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { role: 'owner' },
        });
        assert.equal(res.statusCode, 204);
        // The previous owner is now a member; the network owner_id changed.
        const net = sys.getNetworkById(networkId);
        assert.equal(net!.owner_id, member.userId);
        assert.equal(sys.getMemberRole(admin.userId, networkId), 'member');
        assert.equal(sys.getMemberRole(member.userId, networkId), 'owner');
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('a plain member (not owner, not admin) may only read the member list, not manage it (task 0.4.2)', async () => {
      const { app, sys, db } = await buildApp();
      // A genuinely non-admin owner, so the outcome is not muddied by the
      // separate global-admin bypass (`buildApp`'s own `admin` is a global
      // admin used only to seed the server; the network owner here is not).
      const ownerId = randomUUID();
      sys.createUser({ id: ownerId, username: 'owner', displayName: 'Owner' });
      const ownerGen = generateApiKey();
      sys.createApiKey({
        id: randomUUID(),
        userId: ownerId,
        label: 'p',
        keyHash: hashApiKey(ownerGen.key),
        keyPrefix: ownerGen.keyPrefix,
      });
      const networkId = seedNetwork(db, ownerId);
      const member = seedMember(sys, db, networkId, ownerId, 'member1');
      const other = randomUUID();
      sys.createUser({ id: other, username: 'other', displayName: 'Other' });
      try {
        // The member can list members (read-only).
        const list = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${member.key}` },
        });
        assert.equal(list.statusCode, 200);
        assert.equal((list.json().data as unknown[]).length, 2);

        // The member cannot add another member.
        const add = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${member.key}` },
          payload: { user_id: other },
        });
        assert.equal(add.statusCode, 403);
        assert.equal(add.json().error.code, 'FORBIDDEN');

        // Nor remove one.
        const del = await app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${networkId}/members/${member.userId}`,
          headers: { authorization: `Bearer ${member.key}` },
        });
        assert.equal(del.statusCode, 403);

        // The owner, in contrast, can add.
        const ownerAdd = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${ownerGen.key}` },
          payload: { user_id: other },
        });
        assert.equal(ownerAdd.statusCode, 201);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('a global admin manages membership and reads a network without an explicit membership row (task 0.4.2)', async () => {
      const { app, sys, db, admin } = await buildApp();
      // `admin` is a global admin but is never added to `network_members`.
      const ownerId = randomUUID();
      sys.createUser({ id: ownerId, username: 'owner2', displayName: 'Owner2' });
      const networkId = seedNetwork(db, ownerId);
      const other = randomUUID();
      sys.createUser({ id: other, username: 'other2', displayName: 'Other2' });
      try {
        assert.equal(sys.getMemberRole(admin.userId, networkId), null);

        const read = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(read.statusCode, 200);

        const add = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${networkId}/members`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { user_id: other },
        });
        assert.equal(add.statusCode, 201);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('sets and reads a preference (show_inactive)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      try {
        const put = await app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${networkId}/preferences/show_inactive`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { value: true },
        });
        assert.equal(put.statusCode, 200);
        const get = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}/preferences`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal(get.statusCode, 200);
        const prefs = get.json().data as Array<{ key: string; value: unknown }>;
        const si = prefs.find((p) => p.key === 'show_inactive');
        assert.ok(si);
        assert.equal(si!.value, true);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('GET /networks/{id} returns all four markdown self-description fields (O5)', async () => {
      // Real network on disk so `validateNodeSectionType` can see data.db.
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-self-desc-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let createdId: string | null = null;
      try {
        // Create the network through the real POST endpoint.
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Self-desc' },
        });
        assert.equal(created.statusCode, 201);
        const createdDto = created.json().data as {
          id: string;
          description: string | null;
          when_to_use: string | null;
          conventions: string | null;
          examples: string | null;
          type_roles: Record<string, string | null>;
          has_structure: boolean;
        };
        createdId = createdDto.id;
        assert.equal(createdDto.description, null);
        assert.equal(createdDto.when_to_use, null);
        assert.equal(createdDto.conventions, null);
        assert.equal(createdDto.examples, null);
        assert.deepEqual(createdDto.type_roles, {});
        assert.equal(createdDto.has_structure, false);

        const get = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${createdDto.id}`,
          headers: { authorization: `Bearer ${gen.key}` },
        });
        assert.equal(get.statusCode, 200);
        const dto = get.json().data as typeof createdDto;
        assert.equal(dto.description, null);
        assert.equal(dto.when_to_use, null);
        assert.equal(dto.conventions, null);
        assert.equal(dto.examples, null);
        assert.deepEqual(dto.type_roles, {});
        assert.equal(dto.has_structure, false);
      } finally {
        await app.close();
        sys.close();
        if (createdId !== null) closeNetworkDb(createdId);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('PATCH /networks/{id} updates the four markdown fields (O5)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      try {
        const patch = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: {
            display_name: 'Renamed',
            description: 'What the network is about.',
            when_to_use: 'Coding tasks → conventions.',
            conventions: 'Always chronicle changes.',
            examples: 'Good: ... ; Bad: ...',
          },
        });
        assert.equal(patch.statusCode, 200);
        const dto = patch.json().data as {
          display_name: string;
          description: string | null;
          when_to_use: string | null;
          conventions: string | null;
          examples: string | null;
          type_roles: Record<string, string | null>;
          has_structure: boolean;
        };
        assert.equal(dto.display_name, 'Renamed');
        assert.equal(dto.description, 'What the network is about.');
        assert.equal(dto.when_to_use, 'Coding tasks → conventions.');
        assert.equal(dto.conventions, 'Always chronicle changes.');
        assert.equal(dto.examples, 'Good: ... ; Bad: ...');
        assert.deepEqual(dto.type_roles, {});
        assert.equal(dto.has_structure, false);

        // GET round-trip.
        const get = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        const got = get.json().data as typeof dto;
        assert.equal(got.description, 'What the network is about.');
        assert.equal(got.conventions, 'Always chronicle changes.');
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('PATCH /networks/{id} sets first_day_of_week; invalid value → 422 (0.13.1, 0f1b9892)', async () => {
      const { app, sys, db, admin } = await buildApp();
      const networkId = seedNetwork(db, admin.userId);
      try {
        const ok = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { first_day_of_week: 7 },
        });
        assert.equal(ok.statusCode, 200);
        assert.equal((ok.json().data as { first_day_of_week: number }).first_day_of_week, 7);

        // GET отдаёт настройку.
        const get = await app.inject({
          method: 'GET',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
        });
        assert.equal((get.json().data as { first_day_of_week: number }).first_day_of_week, 7);

        // Вне диапазона 1..7 — VALIDATION_ERROR.
        const bad = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${networkId}`,
          headers: { authorization: `Bearer ${admin.key}` },
          payload: { first_day_of_week: 9 },
        });
        assert.equal(bad.statusCode, 422);
      } finally {
        await app.close();
        sys.close();
      }
    });

    it('PATCH /networks/{id} rejects an unknown type_roles.table_of_contents (O5 / ba024a45)', async () => {
      // Real data directory so the network has a data.db to query.
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-bad-section-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let nid: string | null = null;
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Bad section' },
        });
        nid = (created.json().data as { id: string }).id;
        const patch = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { table_of_contents: randomUUID() } },
        });
        assert.equal(patch.statusCode, 422);
        const err = patch.json().error as { code: string };
        assert.equal(err.code, 'VALIDATION_ERROR');
      } finally {
        await app.close();
        sys.close();
        if (nid !== null) closeNetworkDb(nid);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('PATCH /networks/{id} rejects an unknown type_role key (ba024a45)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-bad-role-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let nid: string | null = null;
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Bad role key' },
        });
        nid = (created.json().data as { id: string }).id;
        const patch = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { unknown_role: null } },
        });
        assert.equal(patch.statusCode, 422);
        const err = patch.json().error as { code: string };
        assert.equal(err.code, 'VALIDATION_ERROR');
      } finally {
        await app.close();
        sys.close();
        if (nid !== null) closeNetworkDb(nid);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('PATCH /networks/{id} accepts a real type_roles.table_of_contents and sets has_structure (O5 / ba024a45)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-ok-section-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let nid: string | null = null;
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Has structure' },
        });
        nid = (created.json().data as { id: string }).id;

        // Create a thought type inside the network.
        const tt = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { name: 'Раздел' },
        });
        assert.equal(tt.statusCode, 201);
        const sectionTypeId = (tt.json().data as { id: string }).id;

        const patch = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { table_of_contents: sectionTypeId } },
        });
        assert.equal(patch.statusCode, 200);
        const dto = patch.json().data as {
          type_roles: Record<string, string | null>;
          has_structure: boolean;
        };
        assert.equal(dto.type_roles.table_of_contents, sectionTypeId);
        assert.equal(dto.has_structure, true);

        // Clearing it back to null flips has_structure back off.
        const clear = await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { table_of_contents: null } },
        });
        assert.equal(clear.statusCode, 200);
        const cleared = clear.json().data as typeof dto;
        assert.equal(cleared.type_roles.table_of_contents, null);
        assert.equal(cleared.has_structure, false);
      } finally {
        await app.close();
        sys.close();
        if (nid !== null) closeNetworkDb(nid);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('DELETE /networks/{id}/thought-types/{tid} refuses the network table_of_contents type (O5 / ba024a45)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-section-guard-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let nid: string | null = null;
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Section guard' },
        });
        nid = (created.json().data as { id: string }).id;
        const tt = await app.inject({
          method: 'POST',
          url: `/api/v1/networks/${nid}/thought-types`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { name: 'Раздел' },
        });
        const sectionTypeId = (tt.json().data as { id: string }).id;
        // Pin the type as the network's table_of_contents role.
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { table_of_contents: sectionTypeId } },
        });

        // Try to delete with `force=true` — should still be refused.
        const del = await app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/thought-types/${sectionTypeId}?force=true`,
          headers: { authorization: `Bearer ${gen.key}` },
        });
        assert.equal(del.statusCode, 422);
        const err = del.json().error as { code: string };
        assert.equal(err.code, 'VALIDATION_ERROR');

        // After clearing the role, deletion must succeed.
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { type_roles: { table_of_contents: null } },
        });
        const delOk = await app.inject({
          method: 'DELETE',
          url: `/api/v1/networks/${nid}/thought-types/${sectionTypeId}`,
          headers: { authorization: `Bearer ${gen.key}` },
        });
        assert.equal(delOk.statusCode, 204);
      } finally {
        await app.close();
        sys.close();
        if (nid !== null) closeNetworkDb(nid);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('GET /networks includes description/when_to_use/has_structure in the list (O5)', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-list-self-'));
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
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const app = await createServer({
        config: { ...TEST_CONFIG, dataDir },
        systemDb: sys,
        logger: createLogger('silent'),
      });
      let nid: string | null = null;
      try {
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { display_name: 'Listed', description: 'Short desc' },
        });
        nid = (created.json().data as { id: string }).id;
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${nid}`,
          headers: { authorization: `Bearer ${gen.key}` },
          payload: { when_to_use: 'Coding → conventions' },
        });

        const list = await app.inject({
          method: 'GET',
          url: '/api/v1/networks',
          headers: { authorization: `Bearer ${gen.key}` },
        });
        assert.equal(list.statusCode, 200);
        const data = list.json().data as Array<{
          id: string;
          description: string | null;
          when_to_use: string | null;
          has_structure: boolean;
          // These two must NOT be present (compact list, O5).
          conventions?: unknown;
          examples?: unknown;
        }>;
        assert.equal(data.length, 1);
        const item = data[0]!;
        assert.equal(item.id, nid);
        assert.equal(item.description, 'Short desc');
        assert.equal(item.when_to_use, 'Coding → conventions');
        assert.equal(item.has_structure, false);
        assert.equal(item.conventions, undefined);
        assert.equal(item.examples, undefined);
      } finally {
        await app.close();
        sys.close();
        if (nid !== null) closeNetworkDb(nid);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });
  },
);
