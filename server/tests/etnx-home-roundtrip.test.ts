/**
 * HOME сети в цикле «экспорт → импорт» `.etnx` (задача 1013b281, 0.17.2,
 * требование `7de2f3e0`).
 *
 * Дефект до 0.17.2: признаки HOME (`is_root`/`is_protected`) в архиве
 * сбрасывались, и импорт оставлял входом собственную HOME целевой сети —
 * назначенный в источнике вход терялся. Теперь архив несёт отдельное поле
 * `manifest.home_thought_id`: импорт восстанавливает вход на пересопоставленной
 * мысли и снимает признаки с прежней HOME целевой сети. Старые архивы без
 * поля HOME целевой сети не трогают.
 *
 * Полный сценарий — через продуктовые REST-маршруты и `exportToEtnx`/
 * `readManifestFromBuffer`, как в остальных etnx-roundtrip тестах.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';
import archiver from 'archiver';

import { exportToEtnx } from '../src/domain/export-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

async function call(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: string; json: Json }> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...authHeaders(ctx),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  let json: Json = {};
  try {
    json = JSON.parse(res.body) as Json;
  } catch {
    json = {};
  }
  return { status: res.statusCode, body: res.body, json };
}

function dataOf(res: { json: Json }): Json {
  return (res.json.data ?? {}) as Json;
}

/** Мысль под HOME тестовой сети; возвращает её id. */
async function createThought(ctx: RestTestContext, title: string): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: ctx.homeId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** Признаки HOME физической строки основы. */
function baseFlags(
  ndb: ReturnType<typeof openNetworkDb>,
  thoughtId: string,
): { is_root: number; is_protected: number } {
  const row = ndb
    .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ?')
    .get(thoughtId, BASE_LAYER_ID) as { is_root: number; is_protected: number } | undefined;
  assert.ok(row !== undefined, `нет строки основы для мысли ${thoughtId}`);
  return row;
}

/** Экспорт среза продуктовым кодом и чтение манифеста. */
async function exportSlice(
  ctx: RestTestContext,
  thoughtIds: string[],
  outPath: string,
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  await exportToEtnx(
    ctx.ndb,
    thoughtIds,
    { include_types: false, include_attachments: false, include_chronology: false },
    { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test' },
    outPath,
  );
  const archive = readFileSync(outPath);
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Пересобрать архив с заданным manifest.json (архив «до 0.17.2»). */
async function writeManifestArchive(manifest: unknown, outPath: string): Promise<void> {
  const zip = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.on('error', reject);
  });
  zip.pipe(out);
  zip.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  await zip.finalize();
  await done;
}

/** Свежая сеть через продуктовый REST и импорт архива в неё; id HOME цели. */
async function importIntoFreshNetwork(
  ctx: RestTestContext,
  archive: Buffer,
  stamp: string,
): Promise<{ netId: string; targetHomeId: string }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  // Сразу закрываем соединение: утёкший handle залочит data.db и
  // closeRestContext упадёт на rimraf с EBUSY, замаскировав ошибку импорта.
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  let targetHomeId: string;
  try {
    targetHomeId = (
      ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as { id: string }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: targetHomeId,
  });
  assert.equal(commit.status, 200, commit.body);
  return { netId, targetHomeId };
}

describe(
  'HOME .etnx: экспорт → импорт (1013b281)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('архив несёт manifest.home_thought_id, импорт восстанавливает вход и снимает прежний', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-home-${randomUUID()}.etnx`);
      try {
        const stamp = `HOME ${randomUUID().slice(0, 6)}`;
        const newHomeId = await createThought(ctx, `${stamp} новый вход`);
        // Вход источника назначается доменной операцией через REST.
        const assign = await call(ctx, 'PATCH', `/networks/${ctx.networkId}`, {
          home_thought_id: newHomeId,
        });
        assert.equal(assign.status, 200, assign.body);

        const { archive, manifest } = await exportSlice(
          ctx,
          [ctx.homeId, newHomeId],
          outPath,
        );
        // Вход сети едет отдельным полем манифеста; в строке мысли его нет.
        assert.equal(manifest.home_thought_id, newHomeId);
        const exportedRow = manifest.thoughts.find((row) => row.id === newHomeId);
        assert.ok(exportedRow !== undefined);
        assert.equal(exportedRow.is_root, false, 'признаки HOME в строке не едут');
        assert.equal(exportedRow.is_protected, false);

        const imported = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, imported.netId);
        try {
          const importedHome = ndbB
            .prepare('SELECT id FROM thoughts WHERE title = ? AND layer_id = ?')
            .get(`${stamp} новый вход`, BASE_LAYER_ID) as { id: string } | undefined;
          assert.ok(importedHome !== undefined, 'мысль входа импортирована');
          // Вход цели — импортированная мысль (id пересопоставлен), прежняя
          // HOME цели снята; в сети ровно один корень.
          assert.deepEqual(baseFlags(ndbB, importedHome.id), { is_root: 1, is_protected: 1 });
          assert.deepEqual(baseFlags(ndbB, imported.targetHomeId), { is_root: 0, is_protected: 0 });
          const roots = ndbB.prepare('SELECT COUNT(*) AS c FROM thoughts_v WHERE is_root = 1').get() as {
            c: number;
          };
          assert.equal(roots.c, 1);
        } finally {
          closeNetworkDb(imported.netId);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('старый архив без поля HOME (вход не в срезе) HOME целевой сети не сбрасывает', async () => {
      const ctx = await buildRestContext();
      const exportedPath = path.join(tmpdir(), `etnx-home-old-src-${randomUUID()}.etnx`);
      const legacyPath = path.join(tmpdir(), `etnx-home-old-${randomUUID()}.etnx`);
      try {
        const stamp = `HOMEOLD ${randomUUID().slice(0, 6)}`;
        const childId = await createThought(ctx, `${stamp} ребёнок`);
        // Срез без HOME: экспорт 0.17.2 пишет home_thought_id: null.
        const { manifest } = await exportSlice(ctx, [childId], exportedPath);
        assert.equal(manifest.home_thought_id, null);

        // Архив «до 0.17.2» поля не несёт вовсе: пересобираем манифест без
        // ключа и проверяем именно отсутствие поля, а не null.
        const legacyManifest: Record<string, unknown> = { ...manifest };
        delete legacyManifest['home_thought_id'];
        assert.equal('home_thought_id' in legacyManifest, false, 'в манифесте поля нет');
        await writeManifestArchive(legacyManifest, legacyPath);
        const archive = readFileSync(legacyPath);
        // Читатель нормализует отсутствие в null — HOME приёмника не трогаем.
        const reread = await readManifestFromBuffer(archive, logger);
        assert.equal(reread.home_thought_id, null);

        const imported = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, imported.netId);
        try {
          assert.deepEqual(baseFlags(ndbB, imported.targetHomeId), { is_root: 1, is_protected: 1 });
        } finally {
          closeNetworkDb(imported.netId);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
