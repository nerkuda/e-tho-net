/**
 * `.etnx` переносит ВСЕ привязки хронологической записи (ошибка 07f44e0b,
 * остаток класса 5b0dba7d).
 *
 * Дефекты на HEAD до правки:
 *   1. экспорт: `collectComments` отдаёт запись по разу на каждого владельца,
 *      а плоская секция `comment_targets` пишет владельцев без `comment_id`;
 *   2. импорт: цикл комментариев читает только `c.owner_id` и игнорирует
 *      `c.targets` — у записи остаётся одна привязка;
 *   3. импорт: если первичный владелец не входит в срез, запись пропадает
 *      целиком (`continue`), хотя резолвится другая цель.
 *
 * Спецификация: сущность `ae3a1ad4` (полный набор привязок — в
 * `comment_targets`), операции `80acb4cf`/`30853ec2` (видна у каждого
 * владельца), сущность формата `2075182d` (`comments[].targets`).
 *
 * Сценарии идут продуктовыми путями (REST как клиент): мысли и связи — REST,
 * комментарии — `POST /comments` с targets, экспорт — job `/export` +
 * `/jobs/{id}/download`, импорт — `/import/commit`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Comment } from '@etn/shared';
import archiver from 'archiver';

import { listComments } from '../src/domain/comment-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { logger } from '../src/logger.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';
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

/** Мысль под HOME тестовой сети; возвращает её id. */
async function createThought(
  ctx: RestTestContext,
  title: string,
  parentId: string = ctx.homeId,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: parentId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** id ребра между двумя мыслями (создано продуктово через `create_link`). */
function linkBetween(ctx: RestTestContext, a: string, b: string): string {
  const row = ctx.ndb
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

/** Свежая сеть через продуктовый REST и импорт архива продуктовым маршрутом. */
async function importIntoFreshNetwork(
  ctx: RestTestContext,
  archive: Buffer,
  stamp: string,
): Promise<{ netId: string; homeId: string; summary: Json }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  // Читаем HOME и сразу закрываем соединение: иначе, если import/commit
  // упадёт, утёкший handle сети B залочит `data.db` и `closeRestContext`
  // упадёт на rimraf с EBUSY, замаскировав настоящую ошибку импорта.
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  let homeId: string;
  try {
    homeId = (
      ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as { id: string }
    ).id;
  } finally {
    closeNetworkDb(netId);
  }
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeId,
  });
  assert.equal(commit.status, 200, commit.body);
  return { netId, homeId, summary: dataOf(commit) };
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

/** Отсортированный набор ключей привязок записи. */
function targetKeys(comment: Comment): string[] {
  return comment.targets.map((t) => `${t.owner_type}:${t.owner_id}`).sort();
}

function thoughtIdByTitle(ndb: ReturnType<typeof openNetworkDb>, title: string): string {
  const row = ndb.prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1').get(title) as
    | { id: string }
    | undefined;
  assert.ok(row !== undefined, `мысль «${title}» импортирована`);
  return row.id;
}

/** Сцена теста: A (первичный владелец), B, ребро L, постоянник и хроно с 3 целями. */
async function buildThreeTargetScene(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ a: string; b: string; l: string; permanentId: string; chronoId: string }> {
  const a = await createThought(ctx, `${stamp} A`);
  // B создаётся со связью на A — ребро L существует в исходной сети.
  const b = await createThought(ctx, `${stamp} B`, a);
  const l = linkBetween(ctx, a, b);

  const permanent = await call(
    ctx,
    'POST',
    `/networks/${ctx.networkId}/thoughts/${a}/comments`,
    { kind: 'permanent', body_md: `${stamp} постоянный` },
  );
  assert.equal(permanent.status, 201, permanent.body);
  const permanentId = dataOf(permanent).id as string;

  // Хроно с целью-связью — ЛЕГАСИ (ADR 45f3d9a4, ошибка 4fecb0c6): домен
  // такие записи не создаёт, поэтому кладём строку прямой вставкой — ровно
  // такую, какую оставил продукт до запрета, и проверяем её перенос.
  const chronoNdb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const chronoId = seedLegacyLinkChronology(
    chronoNdb,
    [
      { owner_type: 'thought', owner_id: a },
      { owner_type: 'thought', owner_id: b },
      { owner_type: 'link', owner_id: l },
    ],
    {
      title: `${stamp} событие`,
      body_md: `${stamp} хроно`,
      valid_from: '2025-03-04T05:06:07.000Z',
      valid_to: '2025-03-04T06:07:08.000Z',
      use_time: true,
    },
    ctx.adminId,
  );
  return { a, b, l, permanentId, chronoId };
}

/** Записать минимальный zip с заданным manifest.json. */
async function writeArchive(manifest: unknown, outPath: string): Promise<void> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  await archive.finalize();
  await done;
}

describe(
  '.etnx: привязки хронологической записи (07f44e0b)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('экспорт: запись один раз в comments[], плоская секция без владельцев', async () => {
      const ctx = await buildRestContext();
      const stamp = `CTA ${randomUUID().slice(0, 6)}`;
      try {
        const { a, b, l, chronoId } = await buildThreeTargetScene(ctx, stamp);
        const { manifest } = await exportRest(ctx, [ctx.homeId, a, b]);

        const rows = manifest.comments.filter((c) => c.id === chronoId);
        assert.equal(rows.length, 1, 'запись — ровно один раз, а не по разу на владельца');
        const row = rows[0];
        assert.ok(row !== undefined, 'запись найдена в манифесте');
        assert.deepEqual(
          row.targets.map((t) => t.owner_id).sort(),
          [a, b, l].sort(),
          'в записи манифеста — все три цели',
        );
        assert.equal(
          manifest.comment_targets.length,
          0,
          'плоская секция не пишет владельцев без comment_id (цели — в comments[].targets)',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('полный импорт: запись видна у мысли A и мысли B; связь-цель отброшена, повтор не плодит целей', async () => {
      const ctx = await buildRestContext();
      const stamp = `CTB ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { a, b, l, permanentId, chronoId } = await buildThreeTargetScene(ctx, stamp);
        const { archive } = await exportRest(ctx, [ctx.homeId, a, b]);
        const { netId, homeId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;

        const ndbB = openNetworkDb(ctx.dataDir, netId);
        const a2 = thoughtIdByTitle(ndbB, `${stamp} A`);
        const b2 = thoughtIdByTitle(ndbB, `${stamp} B`);
        const linkRow = ndbB.prepare('SELECT id FROM links_v WHERE id = ?').get(l) as
          | { id: string }
          | undefined;
        assert.ok(linkRow !== undefined, 'связь L перенесена (id сохраняется)');
        const counts = ndbB
          .prepare(
            `SELECT (SELECT COUNT(*) FROM comments_v WHERE id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets_v WHERE comment_id = ?) AS targets`,
          )
          .get(chronoId, chronoId) as { comments: number; targets: number };
        assert.equal(counts.comments, 1, 'одна строка записи');
        assert.equal(counts.targets, 2, 'две живые привязки — только мысли');

        const listA = await commentsOf(ctx, netId, 'thoughts', a2);
        const listB = await commentsOf(ctx, netId, 'thoughts', b2);
        const listL = await commentsOf(ctx, netId, 'links', l);

        const atA = listA.find((c) => c.id === chronoId);
        assert.ok(atA !== undefined, 'запись видна у первичного владельца A');
        assert.equal(atA.owner_id, a2, 'первичный владелец — импортированная A');
        assert.deepEqual(
          targetKeys(atA),
          [`thought:${a2}`, `thought:${b2}`].sort(),
          'цели — только мысли по remap; цель-связь L при импорте отброшена',
        );
        assert.equal(atA.valid_from, '2025-03-04T05:06:07.000Z', 'valid_from из манифеста');
        assert.equal(atA.valid_to, '2025-03-04T06:07:08.000Z', 'valid_to из манифеста');
        assert.equal(atA.use_time, true, 'use_time из манифеста');

        assert.ok(
          listB.some((c) => c.id === chronoId),
          'запись видна у второй мысли B',
        );
        assert.equal(
          listL.some((c) => c.id === chronoId),
          false,
          'у связи L хронологии нет: цель-связь при импорте отброшена (ADR 45f3d9a4)',
        );
        assert.equal(
          summary.chronological_comments_added,
          1,
          'счётчик импорта — одна запись, а не по разу на вхождение в манифесте',
        );
        assert.equal(
          summary.chronological_link_targets_skipped,
          1,
          'цель-связь смешанной записи посчитана в счётчике пропуска',
        );

        const permanents = listA.filter((c) => c.kind === 'permanent');
        assert.equal(permanents.length, 1, 'постоянный комментарий — ровно один у владельца');
        assert.equal(permanents[0]?.id, permanentId, 'постоянник перенесён');

        // Повторный импорт того же архива: цели не дублируются.
        const again = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
          archive_b64: archive.toString('base64'),
          parent_thought_id: homeId,
        });
        assert.equal(again.status, 200, again.body);
        const counts2 = ndbB
          .prepare(
            `SELECT (SELECT COUNT(*) FROM comments_v WHERE id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets_v WHERE comment_id = ?) AS targets`,
          )
          .get(chronoId, chronoId) as { comments: number; targets: number };
        assert.equal(counts2.comments, 1, 'повторный импорт не плодит строк записи');
        assert.equal(counts2.targets, 2, 'повторный импорт не плодит целей');
        // Счётчики равны факту (норма 07f44e0b, доработка 12г): на повторе
        // строка хронологии не вставлена, добавлений ноль. Постоянный
        // комментарий с совпадающим текстом не переписывается (слияние 2.3,
        // задача d4625178) — счётчик 0.
        const againSummary = dataOf(again);
        assert.equal(
          againSummary.chronological_comments_added,
          0,
          'на повторном импорте добавлений хронологии нет',
        );
        assert.equal(
          againSummary.permanent_comments_updated,
          0,
          'совпавший постоянник не переписывается',
        );
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('срез без первичного владельца: первичной становится первая резолвнувшаяся цель', async () => {
      const ctx = await buildRestContext();
      const stamp = `CTC ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const a = await createThought(ctx, `${stamp} A`);
        const b = await createThought(ctx, `${stamp} B`);
        const c = await createThought(ctx, `${stamp} C`, b);
        const l = linkBetween(ctx, b, c);
        // Легаси-запись с целью-связью (ADR 45f3d9a4, ошибка 4fecb0c6).
        const chronoId = seedLegacyLinkChronology(
          openNetworkDb(ctx.dataDir, ctx.networkId),
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
            { owner_type: 'link', owner_id: l },
          ],
          { body_md: `${stamp} вне среза`, valid_from: '2025-05-06T07:08:09.000Z' },
          ctx.adminId,
        );

        // Срез: B и C (ребро L между ними), первичный владелец A — вне среза.
        const { archive, manifest } = await exportRest(ctx, [b, c]);
        const row = manifest.comments.find((x) => x.id === chronoId);
        assert.ok(row !== undefined, 'запись в манифесте: видна по цели B');
        assert.deepEqual(
          row.targets.map((t) => t.owner_id).sort(),
          [a, b, l].sort(),
          'цели среза — B и L, вне среза — A (в targets запись полная)',
        );

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.chronological_comments_added, 1, 'запись перенесена');
        assert.equal(
          summary.chronological_link_targets_skipped,
          1,
          'цель-связь смешанной записи посчитана в счётчике пропуска',
        );

        const ndbB = openNetworkDb(ctx.dataDir, netId);
        const b2 = thoughtIdByTitle(ndbB, `${stamp} B`);
        const listB = await commentsOf(ctx, netId, 'thoughts', b2);
        const atB = listB.find((x) => x.id === chronoId);
        assert.ok(atB !== undefined, 'запись видна у B — первичная стала первая резолвнувшаяся цель');
        assert.equal(atB.owner_id, b2, 'первичный владелец — B (A недоступна)');
        assert.deepEqual(
          targetKeys(atB),
          [`thought:${b2}`],
          'привязки — только резолвнувшиеся цели-мысли; связь L отброшена',
        );
        const listL = await commentsOf(ctx, netId, 'links', l);
        assert.equal(
          listL.some((x) => x.id === chronoId),
          false,
          'запись не видна у связи L: хроника у связей запрещена (ADR 45f3d9a4)',
        );
      } finally {
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('архив прежней версии: цели только у первичного владельца, плоская секция игнорируется', async () => {
      const ctx = await buildRestContext();
      const stamp = `CTD ${randomUUID().slice(0, 6)}`;
      const outPath = path.join(tmpdir(), `etnx-ct-legacy-${randomUUID()}.zip`);
      let netB: string | null = null;
      try {
        const now = new Date().toISOString();
        const thoughtId = randomUUID();
        const permanentId = randomUUID();
        const chronoId = randomUUID();
        const primary = { owner_type: 'thought', owner_id: thoughtId };
        const rowBase = {
          owner_type: 'thought',
          owner_id: thoughtId,
          targets: [primary],
          version: 1,
          created_at: now,
          updated_at: now,
          created_at_ms: Date.parse(now),
          updated_at_ms: Date.parse(now),
          created_by: 'seed',
          updated_by: 'seed',
        };
        const manifest = {
          format: 'etnx',
          version: '1.2',
          exported_at: now,
          source: { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'seed' },
          thought_types: [],
          link_types: [],
          properties: [],
          type_properties: [],
          thoughts: [
            {
              id: thoughtId,
              title: `${stamp} старая`,
              type_id: null,
              icon: null,
              icon_kind: 'emoji',
              active: true,
              created_at: now,
              created_by: 'seed',
            },
          ],
          thought_synonyms: [],
          links: [],
          comments: [
            {
              ...rowBase,
              id: permanentId,
              kind: 'permanent',
              title: null,
              body_md: `${stamp} старый постоянный`,
              body_html: '<p>старый постоянный</p>',
              valid_from: now,
              valid_to: null,
              use_time: false,
            },
            {
              ...rowBase,
              id: chronoId,
              kind: 'chronological',
              title: 'старое событие',
              body_md: `${stamp} старое хроно`,
              body_html: '<p>старое хроно</p>',
              valid_from: '2025-01-02T03:04:05.000Z',
              valid_to: '2025-01-02T04:05:06.000Z',
              use_time: true,
            },
          ],
          // Старый экспорт писал плоскую секцию (без comment_id) — импорт её не
          // применяет, но и не должен на ней падать (секция намеренно не валидируется).
          comment_targets: [primary, primary],
          property_values: [],
          attachments: [],
        };
        await writeArchive(manifest, outPath);
        const archive = readFileSync(outPath);
        const parsed = await readManifestFromBuffer(archive, logger);
        assert.equal(parsed.comment_targets.length, 2, 'старая плоская секция прочитана');

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.chronological_comments_added, 1, 'хронологическая запись перенесена');

        const ndbB = openNetworkDb(ctx.dataDir, netId);
        const importedId = thoughtIdByTitle(ndbB, `${stamp} старая`);
        const rows = listComments(ndbB, 'thought', importedId);
        const permanent = rows.find((r) => r.id === permanentId);
        const chrono = rows.find((r) => r.id === chronoId);
        assert.ok(permanent !== undefined, 'постоянный комментарий импортирован');
        assert.ok(chrono !== undefined, 'хронологическая запись импортирована');
        assert.deepEqual(
          permanent.targets.map((t) => `${t.owner_type}:${t.owner_id}`),
          [`thought:${importedId}`],
          'постоянник — ровно одна привязка',
        );
        assert.deepEqual(
          chrono.targets.map((t) => `${t.owner_type}:${t.owner_id}`),
          [`thought:${importedId}`],
          'цели прежних архивов — только первичный владелец, как раньше',
        );
        assert.equal(chrono.valid_from, '2025-01-02T03:04:05.000Z', 'valid_from сохранён');
        assert.equal(chrono.use_time, true, 'use_time сохранён');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);
