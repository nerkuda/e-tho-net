/**
 * Импорт `.etnx`: хронологическая запись со смешанными целями (мысль + связь)
 * не создаёт привязку к связи (ошибка 80cb9639-c5f1-4493-b678-4845af2cab24,
 * ADR 45f3d9a4, норма f009d46e: «Хроника остаётся у мыслей»).
 *
 * Дефект на HEAD до правки: цикл комментариев `applyManifest` пишет в
 * `comment_targets` полный набор резолвнувшихся целей (`owners = targets`) —
 * если среди них есть мысль и связь, запись переносится с привязкой к связи,
 * минуя доменный запрет `assertChronologyHasNoLinkOwners` (REST/MCP его
 * соблюдают). Чистая часть записи (цель-мысль) должна импортироваться как
 * прежде, цель-связь — не писаться, пропуск виден по счётчику
 * `chronological_link_targets_skipped`. Легаси-строки существующей базы
 * импорт не трогает.
 *
 * Сценарии идут продуктовыми путями: мысли/связи/комментарии — REST,
 * экспорт — job `/export` + `/jobs/{id}/download`, импорт — `/import/commit`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { Comment } from '@etn/shared';

import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { logger } from '../src/logger.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  toolJson,
  toolText,
} from './mcp-helpers.js';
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
  method: 'GET' | 'POST',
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

/** Мысль под HOME тестовой сети (или под указанным родителем). */
async function createThought(
  ctx: RestTestContext,
  title: string,
  parentId: string = ctx.homeId,
): Promise<string> {
  return createThoughtIn(ctx, ctx.networkId, parentId, title);
}

/** Мысль в указанной сети; `create_link` ставит структурное ребро к родителю. */
async function createThoughtIn(
  ctx: RestTestContext,
  netId: string,
  parentId: string,
  title: string,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${netId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: parentId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/**
 * id ребра между двумя мыслями (создано продуктово через `create_link`).
 * Соединение сети не закрываем здесь: им владеет контекст теста или общий
 * `closeNetworkDb(netId)` в `finally`.
 */
function linkBetween(ctx: RestTestContext, netId: string, a: string, b: string): string {
  const ndb = netId === ctx.networkId ? ctx.ndb : openNetworkDb(ctx.dataDir, netId);
  const row = ndb
    .prepare(
      `SELECT id FROM links_v
       WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)
       LIMIT 1`,
    )
    .get(a, b, b, a) as { id: string } | undefined;
  assert.ok(row !== undefined, 'связь между мыслями создана');
  return row.id;
}

/** Экспорт продуктовым job-маршрутом; архив и разобранный манифест. */
async function exportRest(
  ctx: RestTestContext,
  thoughtIds: string[],
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  const start = await call(ctx, 'POST', `/networks/${ctx.networkId}/export`, {
    thought_ids: thoughtIds,
    format: 'etnx',
    etnx: { include_chronology: true },
  });
  assert.equal(start.status, 202, start.body);
  const jobId = dataOf(start).job_id as string;
  const download = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/jobs/${jobId}/download`,
    headers: authHeaders(ctx),
  });
  assert.equal(download.statusCode, 200, download.body);
  const archive = download.rawPayload;
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Импорт архива продуктовым маршрутом в существующую сеть. */
async function importIntoNetwork(
  ctx: RestTestContext,
  netId: string,
  homeId: string,
  archive: Buffer,
): Promise<Json> {
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeId,
  });
  assert.equal(commit.status, 200, commit.body);
  return dataOf(commit);
}

/** Комментарии владельца через REST (мысль или связь). */
async function commentsOf(
  ctx: RestTestContext,
  netId: string,
  ownerKind: 'thoughts' | 'links',
  ownerId: string,
): Promise<Comment[]> {
  const res = await call(ctx, 'GET', `/networks/${netId}/${ownerKind}/${ownerId}/comments`);
  assert.equal(res.status, 200, res.body);
  return (res.json.data as Comment[] | undefined) ?? [];
}

function thoughtIdByTitle(ndb: ReturnType<typeof openNetworkDb>, title: string): string {
  const row = ndb.prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1').get(title) as
    | { id: string }
    | undefined;
  assert.ok(row !== undefined, `мысль «${title}» импортирована`);
  return row.id;
}

interface MixedScene {
  a: string;
  b: string;
  d: string;
  c: string;
  l1: string;
  l2: string;
  mixedId: string;
  cleanId: string;
}

/**
 * Источник: A с ветвями B, D, C; в архиве — легаси-запись хронологии с
 * целями «мысль C + рёбра L1 и L2» и чистая хроно-запись мысли C.
 */
async function buildMixedScene(ctx: RestTestContext, stamp: string): Promise<MixedScene> {
  const a = await createThought(ctx, `${stamp} A`);
  const b = await createThought(ctx, `${stamp} B`, a);
  const d = await createThought(ctx, `${stamp} D`, a);
  const c = await createThought(ctx, `${stamp} C`, a);
  const l1 = linkBetween(ctx, ctx.networkId, a, b);
  const l2 = linkBetween(ctx, ctx.networkId, a, d);

  const mixedId = seedLegacyLinkChronology(
    ctx.ndb,
    [
      { owner_type: 'thought', owner_id: c },
      { owner_type: 'link', owner_id: l1 },
      { owner_type: 'link', owner_id: l2 },
    ],
    {
      title: `${stamp} смешанная`,
      body_md: `${stamp} хроно с целями-связями`,
      valid_from: '2025-02-03T04:05:06.000Z',
      valid_to: '2025-02-03T05:06:07.000Z',
      use_time: true,
    },
    ctx.adminId,
  );

  const clean = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts/${c}/comments`, {
    kind: 'chronological',
    title: `${stamp} чистая`,
    body_md: `${stamp} хроно мысли`,
    valid_from: '2025-02-04T04:05:06.000Z',
    valid_to: '2025-02-04T05:06:07.000Z',
  });
  assert.equal(clean.status, 201, clean.body);
  const cleanId = dataOf(clean).id as string;

  return { a, b, d, c, l1, l2, mixedId, cleanId };
}

describe(
  'импорт .etnx: смешанные цели хронологии (ошибка 80cb9639)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('смешанные цели (мысль + связи): связь не пишется в comment_targets, мысль-часть импортирована, счётчик', async () => {
      const ctx = await buildRestContext();
      const stamp = `MIX ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const scene = await buildMixedScene(ctx, stamp);
        const { archive, manifest } = await exportRest(ctx, [scene.a, scene.b, scene.d, scene.c]);

        const inManifest = manifest.comments.find((x) => x.id === scene.mixedId);
        assert.ok(inManifest !== undefined, 'смешанная запись в манифесте');
        assert.deepEqual(
          inManifest.targets.map((t) => t.owner_type).sort(),
          ['link', 'link', 'thought'],
          'манифест несёт все три привязки (мысль + две связи)',
        );

        const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
        assert.equal(created.status, 201, created.body);
        netB = dataOf(created).id as string;
        const ndbHome = openNetworkDb(ctx.dataDir, netB);
        let homeId: string;
        try {
          homeId = (
            ndbHome.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
              id: string;
            }
          ).id;
        } finally {
          closeNetworkDb(netB);
        }

        const summary = await importIntoNetwork(ctx, netB, homeId, archive);

        let importedMixedBody = '';
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        try {
          const c2 = thoughtIdByTitle(ndbB, `${stamp} C`);
          const mixedRow = ndbB
            .prepare(
              `SELECT owner_type, owner_id, title, body_md, valid_from, valid_to
                 FROM comments_v WHERE id = ? AND kind = 'chronological'`,
            )
            .get(scene.mixedId) as
            | {
                owner_type: string;
                owner_id: string;
                title: string | null;
                body_md: string;
                valid_from: string;
                valid_to: string | null;
              }
            | undefined;
          assert.ok(mixedRow !== undefined, 'смешанная запись импортирована');
          assert.equal(mixedRow.owner_type, 'thought', 'первичный владелец — мысль');
          assert.equal(mixedRow.owner_id, c2, 'владелец — импортированная мысль C');
          assert.equal(mixedRow.title, `${stamp} смешанная`, 'заголовок сохранён');
          // Q11: пропуск цели-связи фиксируется в начале текста записи с
          // указанием, что пропущено, ID и именем пропущенного; исходный текст
          // сохранён после пометки, отдельного элемента warnings[] нет.
          assert.ok(
            mixedRow.body_md.startsWith('Пропущено при импорте:'),
            'пометка Q11 стоит в начале текста импортированной записи',
          );
          assert.ok(mixedRow.body_md.includes(scene.l1), 'ID первой пропущенной связи в пометке');
          assert.ok(mixedRow.body_md.includes(scene.l2), 'ID второй пропущенной связи в пометке');
          assert.ok(
            mixedRow.body_md.includes(`${stamp} A → ${stamp} B`),
            'имя пропущенной связи (концы структурного ребра) в пометке',
          );
          assert.ok(
            mixedRow.body_md.includes(`${stamp} A → ${stamp} D`),
            'имя второй пропущенной связи в пометке',
          );
          assert.ok(
            mixedRow.body_md.endsWith(`\n\n${stamp} хроно с целями-связями`),
            'исходный текст записи сохранён после пометки',
          );
          importedMixedBody = mixedRow.body_md;

          const mixedTargets = ndbB
            .prepare(
              'SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ? ORDER BY owner_type',
            )
            .all(scene.mixedId) as Array<{ owner_type: string; owner_id: string }>;
          assert.deepEqual(
            mixedTargets,
            [{ owner_type: 'thought', owner_id: c2 }],
            'цель-связь не пишется в comment_targets — только мысль',
          );

          const cleanRow = ndbB
            .prepare(
              `SELECT owner_type, owner_id FROM comments_v
                WHERE id = ? AND kind = 'chronological'`,
            )
            .get(scene.cleanId) as { owner_type: string; owner_id: string } | undefined;
          assert.ok(cleanRow !== undefined, 'чистая запись импортирована');
          assert.equal(cleanRow.owner_type, 'thought', 'чистая запись — у мысли');
          assert.equal(cleanRow.owner_id, c2, 'чистая запись — у импортированной C');

          const targetLinks = ndbB
            .prepare(
              `SELECT COUNT(*) AS n FROM links_v WHERE id IN (?, ?)`,
            )
            .get(scene.l1, scene.l2) as { n: number };
          assert.equal(targetLinks.n, 2, 'рёбра-цели существуют в сети-приёмнике');
        } finally {
          // закрывается одним `closeNetworkDb(netB)` в общем `finally`
        }

        assert.equal(summary.chronological_comments_added, 2, 'обе записи перенесены');
        assert.equal(summary.chronological_comments_skipped, 0, 'записи не пропущены целиком');
        assert.equal(
          summary.chronological_link_targets_skipped,
          2,
          'счётчик пропущенных целей-связей хронологии — 2',
        );
        assert.equal(
          ((summary.warnings as Array<{ code?: string; entity_id?: string }> | undefined) ?? []).some(
            (w) => w.code === 'chronology_link_target_skipped' && w.entity_id === scene.mixedId,
          ),
          false,
          'Q11: смешанная запись не порождает warning — пропуск в пометке текста',
        );

        // Повтор импорта идемпотентен: пометка и текст не задваиваются.
        const repeat = await importIntoNetwork(ctx, netB, homeId, archive);
        assert.equal(repeat.chronological_comments_added, 0, 'повтор не добавляет запись');
        assert.equal(
          repeat.chronological_link_targets_skipped,
          2,
          'счётчик пропущенных целей-связей считается и на повторе',
        );
        const ndbAfterRepeat = openNetworkDb(ctx.dataDir, netB);
        const repeatedRow = ndbAfterRepeat
          .prepare('SELECT body_md FROM comments_v WHERE id = ?')
          .get(scene.mixedId) as { body_md: string } | undefined;
        assert.equal(
          repeatedRow?.body_md,
          importedMixedBody,
          'повтор не задваивает пометку Q11 и текст',
        );
        assert.equal(
          (repeatedRow?.body_md.match(/Пропущено при импорте:/g) ?? []).length,
          1,
          'пометка Q11 в тексте одна',
        );

        const listL1 = await commentsOf(ctx, netB, 'links', scene.l1);
        const listL2 = await commentsOf(ctx, netB, 'links', scene.l2);
        assert.equal(
          listL1.some((x) => x.id === scene.mixedId),
          false,
          'хронология не видна у связи L1',
        );
        assert.equal(
          listL2.some((x) => x.id === scene.mixedId),
          false,
          'хронология не видна у связи L2',
        );
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('легаси-строки существующей базы импорт не трогает', async () => {
      const ctx = await buildRestContext();
      const stamp = `LEG ${randomUUID().slice(0, 6)}`;
      let targetNet: string | null = null;
      let targetHome: string | null = null;
      try {
        // Архив с одной смешанной записью (мысль + связь).
        const srcA = await createThought(ctx, `${stamp} SRC A`);
        const srcB = await createThought(ctx, `${stamp} SRC B`, srcA);
        const srcC = await createThought(ctx, `${stamp} SRC C`, srcA);
        const srcL = linkBetween(ctx, ctx.networkId, srcA, srcB);
        const srcMixedId = seedLegacyLinkChronology(
          ctx.ndb,
          [
            { owner_type: 'thought', owner_id: srcC },
            { owner_type: 'link', owner_id: srcL },
          ],
          { body_md: `${stamp} смешанная` },
          ctx.adminId,
        );
        const { archive } = await exportRest(ctx, [srcA, srcB, srcC]);

        // Сеть-приёмник с собственной легаси-строкой хронологии у связи.
        const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} T` });
        assert.equal(created.status, 201, created.body);
        targetNet = dataOf(created).id as string;
        const ndbT0 = openNetworkDb(ctx.dataDir, targetNet);
        try {
          targetHome = (
            ndbT0.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
              id: string;
            }
          ).id;
        } finally {
          closeNetworkDb(targetNet);
        }
        const tx = await createThoughtIn(ctx, targetNet, targetHome, `${stamp} T X`);
        const ty = await createThoughtIn(ctx, targetNet, tx, `${stamp} T Y`);
        const tl = linkBetween(ctx, targetNet, tx, ty);

        const ndbT1 = openNetworkDb(ctx.dataDir, targetNet);
        let legacyId: string;
        try {
          legacyId = seedLegacyLinkChronology(
            ndbT1,
            [
              { owner_type: 'thought', owner_id: tx },
              { owner_type: 'link', owner_id: tl },
            ],
            {
              title: `${stamp} легаси`,
              body_md: `${stamp} легаси-хроно связи`,
              valid_from: '2024-01-02T03:04:05.000Z',
              valid_to: '2024-01-02T04:05:06.000Z',
              use_time: true,
            },
            ctx.adminId,
          );
        } finally {
          closeNetworkDb(targetNet);
        }

        const summary = await importIntoNetwork(ctx, targetNet, targetHome, archive);

        const ndbT2 = openNetworkDb(ctx.dataDir, targetNet);
        try {
          const importedTargets = ndbT2
            .prepare(
              'SELECT owner_type FROM comment_targets_v WHERE comment_id = ?',
            )
            .all(srcMixedId) as Array<{ owner_type: string }>;
          assert.deepEqual(
            importedTargets.map((t) => t.owner_type),
            ['thought'],
            'у импортированной записи только мысль-цель',
          );

          const legacyRow = ndbT2
            .prepare(
              `SELECT owner_type, owner_id, title, body_md, valid_from, valid_to, use_time
                 FROM comments_v WHERE id = ? AND kind = 'chronological'`,
            )
            .get(legacyId) as
            | {
                owner_type: string;
                owner_id: string;
                title: string | null;
                body_md: string;
                valid_from: string;
                valid_to: string | null;
                use_time: number;
              }
            | undefined;
          assert.ok(legacyRow !== undefined, 'легаси-строка на месте');
          assert.equal(legacyRow.owner_type, 'thought', 'владелец легаси не изменён');
          assert.equal(legacyRow.owner_id, tx, 'id владельца легаси не изменён');
          assert.equal(legacyRow.title, `${stamp} легаси`, 'заголовок легаси не изменён');
          assert.equal(legacyRow.body_md, `${stamp} легаси-хроно связи`, 'текст легаси не изменён');
          assert.equal(legacyRow.valid_from, '2024-01-02T03:04:05.000Z', 'valid_from не изменён');
          assert.equal(legacyRow.use_time, 1, 'use_time не изменён');

          const legacyTargets = ndbT2
            .prepare(
              'SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ? ORDER BY owner_type, owner_id',
            )
            .all(legacyId) as Array<{ owner_type: string; owner_id: string }>;
          assert.deepEqual(
            legacyTargets,
            [
              { owner_type: 'link', owner_id: tl },
              { owner_type: 'thought', owner_id: tx },
            ],
            'легаси-привязка к связи не удалена и не переписана',
          );
        } finally {
          // закрывается одним `closeNetworkDb(targetNet)` в общем `finally`
        }

        assert.equal(summary.chronological_link_targets_skipped, 1, 'счётчик пропуска связи');
        assert.equal(summary.chronological_comments_added, 1, 'смешанная запись перенесена');
      } finally {
        if (targetNet !== null) closeNetworkDb(targetNet);
        await closeRestContext(ctx);
      }
    });

    it('MCP import.subgraph: счётчик chronological_link_targets_skipped в imported (паритет с REST)', async () => {
      const ctx = await buildRestContext();
      const mcp = await buildMcpContext({
        dataDir: ctx.dataDir,
        networkId: ctx.networkId,
        systemDb: ctx.sys,
      });
      const handle = await connectMcpClient(mcp, ctx.adminKey);
      const stamp = `MCP ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const scene = await buildMixedScene(ctx, stamp);
        const { archive } = await exportRest(ctx, [scene.a, scene.b, scene.d, scene.c]);

        const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
        assert.equal(created.status, 201, created.body);
        netB = dataOf(created).id as string;
        const ndbHome = openNetworkDb(ctx.dataDir, netB);
        let homeId: string;
        try {
          homeId = (
            ndbHome.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
              id: string;
            }
          ).id;
        } finally {
          closeNetworkDb(netB);
        }

        const res = await callOp(
          handle.client,
          'import.subgraph',
          {
            network_id: netB,
            source: { kind: 'etnx_base64', content_base64: archive.toString('base64') },
            parent_thought_id: homeId,
          },
          true,
        );
        assert.equal(res.isError, undefined, toolText(res));
        const { imported } = toolJson<{
          imported: {
            chronological_comments_added: number;
            chronological_comments_skipped: number;
            chronological_link_targets_skipped: number;
          };
        }>(res);
        assert.equal(imported.chronological_comments_added, 2, 'обе записи перенесены');
        assert.equal(imported.chronological_comments_skipped, 0, 'записи не пропущены целиком');
        assert.equal(
          imported.chronological_link_targets_skipped,
          2,
          'MCP-ответ несёт счётчик пропущенных целей-связей хронологии',
        );
      } finally {
        await handle.close();
        if (netB !== null) closeNetworkDb(netB);
        await closeMcpContext(mcp, {
          dataDir: ctx.dataDir,
          networkId: ctx.networkId,
          systemDb: ctx.sys,
        });
        await closeRestContext(ctx);
      }
    });
  },
);
