/**
 * Видимость вложений в цикле «экспорт → импорт» `.etnx` (ошибка 6da6de72,
 * остаток класса 5b0dba7d): `insertAttachment` в импорте писал только
 * legacy-колонки `attachments`, а доменное чтение `listAttachments` и REST
 * `GET …/thoughts/:id/attachments` (путь клиента) читают владения из
 * `attachment_owners_v`. После импорта в свежую сеть физические строки были,
 * а вложений не видел никто.
 *
 * Тесты закрепляют:
 *   1. экспорт продуктовым кодом → импорт продуктовым маршрутом в свежую сеть →
 *      `listAttachments` и REST возвращают оба вложения с верным владельцем,
 *      порядком и видом;
 *   2. мульти-владение (ADR 9f90b010): вложение с двумя владельцами после
 *      импорта в свежую сеть принадлежит обоим, без потери и дублей.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { exportToEtnx } from '../src/domain/export-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { listAttachments } from '../src/domain/attachment-service.js';
import { getThought } from '../src/domain/thought-service.js';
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
  method: 'GET' | 'POST' | 'PATCH',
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

/** Типизированное ребро t1 → (родитель) t2; возвращает участников и id ребра. */
async function createTypedLink(
  ctx: RestTestContext,
  stamp: string,
): Promise<{ t1: string; t2: string; linkId: string }> {
  const linkProperty = await call(ctx, 'POST', `/networks/${ctx.networkId}/properties`, {
    name: `${stamp} связан с`,
    value_type: 'link',
    name_forward: `${stamp} связан с`,
    name_reverse: `${stamp} связаны`,
  });
  assert.equal(linkProperty.status, 201, linkProperty.body);
  const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;
  const t1 = await createThought(ctx, `${stamp} A`);
  const t2 = await createThought(ctx, `${stamp} B`);
  const link = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts/batch`, {
    ids: [t1],
    op: 'link_parents',
    args: { parent_ids: [t2], link_type_id: linkTypeId },
  });
  assert.equal(link.status, 200, link.body);
  const row = ctx.ndb
    .prepare('SELECT id FROM links_v WHERE type_id = ? LIMIT 1')
    .get(linkTypeId) as { id: string } | undefined;
  assert.ok(row, 'ребро создано');
  return { t1, t2, linkId: row.id };
}

/** Экспорт продуктовым кодом в файл и чтение архива. */
async function exportSlice(
  ctx: RestTestContext,
  thoughtIds: string[],
  outPath: string,
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  await exportToEtnx(
    ctx.ndb,
    thoughtIds,
    { include_types: true, include_attachments: true, include_chronology: true },
    { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test' },
    outPath,
  );
  const archive = readFileSync(outPath);
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Свежая сеть через продуктовый REST и импорт архива в неё продуктовым маршрутом. */
async function importIntoFreshNetwork(
  ctx: RestTestContext,
  archive: Buffer,
  stamp: string,
): Promise<{ netId: string; summary: Json }> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
    id: string;
  };
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeB.id,
  });
  assert.equal(commit.status, 200, commit.body);
  return { netId, summary: dataOf(commit) };
}

describe(
  'вложения в .etnx: экспорт → импорт в свежую сеть (6da6de72)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('listAttachments и REST видят URL- и файловое вложение импортированной мысли', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-roundtrip-${randomUUID()}.etnx`);
      const stamp = `ATT ${randomUUID().slice(0, 6)}`;
      const fileBytes = Buffer.from(`содержимое файла ${stamp}`, 'utf8');
      let netB: string | null = null;
      try {
        const tId = await createThought(ctx, `${stamp} мысль`);
        const urlAtt = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/attachments`,
          { kind: 'url', url: 'https://example.com/att-roundtrip', title: `${stamp} ссылка`, position: 0 },
        );
        assert.equal(urlAtt.status, 201, urlAtt.body);
        const fileAtt = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/attachments/file`,
          { title: `${stamp} файл`, mime_type: 'text/plain', data_base64: fileBytes.toString('base64') },
        );
        assert.equal(fileAtt.status, 201, fileAtt.body);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestAtts = manifest.attachments.filter((a) => a.owner_id === tId);
        assert.deepEqual(
          manifestAtts.map((a) => a.kind).sort(),
          ['file', 'url'],
          'манифест несёт оба вложения',
        );

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.attachments_imported, 2, 'оба вложения импортированы');
        assert.equal(summary.attachments_skipped, 0, 'ни одно не пропущено');

        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const importedThought = ndbB
          .prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1')
          .get(`${stamp} мысль`) as { id: string } | undefined;
        assert.ok(importedThought, 'мысль импортирована');
        const importedId = importedThought.id;

        const visible = listAttachments(ndbB, 'thought', importedId);
        assert.equal(visible.length, 2, 'доменное чтение видит оба вложения');
        assert.deepEqual(visible.map((a) => a.kind), ['url', 'file'], 'порядок из манифеста');
        assert.deepEqual(visible.map((a) => a.position), [0, 1], 'позиции вложений сохранены');
        for (const a of visible) {
          assert.equal(a.owner_type, 'thought', 'владелец — мысль');
          assert.equal(a.owner_id, importedId, 'владелец после remap');
        }
        const fileStored = visible.find((a) => a.kind === 'file');
        assert.ok(fileStored !== undefined);
        assert.ok(
          fileStored.file_path !== null && existsSync(fileStored.file_path),
          'файл вложения распакован на диск',
        );

        // Путь клиента: REST-список вложений мысли.
        const restList = await call(
          ctx,
          'GET',
          `/networks/${netB}/thoughts/${importedId}/attachments`,
        );
        assert.equal(restList.status, 200, restList.body);
        const restAtts = (restList.json.data ?? []) as Json[];
        assert.equal(restAtts.length, 2, 'REST-чтение (клиент) видит оба вложения');
        assert.deepEqual(
          restAtts.map((a) => a.id),
          visible.map((a) => a.id),
          'REST отдаёт те же вложения',
        );
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('мульти-владение: импорт в свежую сеть восстанавливает всех владельцев без дублей', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-multi-${randomUUID()}.etnx`);
      const stamp = `MUL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const t1 = await createThought(ctx, `${stamp} первый`);
        const t2 = await createThought(ctx, `${stamp} второй`);
        const created = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${t1}/attachments`,
          { kind: 'url', url: 'https://example.com/multi-owner', title: `${stamp} общая ссылка` },
        );
        assert.equal(created.status, 201, created.body);
        const attId = dataOf(created).id as string;
        const addOwner = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/attachments/${attId}/owners`,
          { owner_type: 'thought', owner_ids: [t2] },
        );
        assert.equal(addOwner.status, 200, addOwner.body);
        assert.equal(listAttachments(ctx.ndb, 'thought', t1).length, 1);
        assert.equal(listAttachments(ctx.ndb, 'thought', t2).length, 1);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, t1, t2], outPath);
        const rows = manifest.attachments.filter((a) => a.id === attId);
        assert.equal(rows.length, 2, 'манифест несёт по строке на каждого владельца');
        assert.deepEqual(
          rows.map((a) => a.owner_id).sort(),
          [t1, t2].sort(),
          'в манифесте оба владельца',
        );

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.attachments_imported, 1, 'строка вложения одна');
        assert.equal(summary.attachments_skipped, 1, 'вторая строка — владение той же строки');

        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const thoughtB = (title: string): string => {
          const row = ndbB.prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1').get(title) as
            | { id: string }
            | undefined;
          assert.ok(row, `мысль «${title}» импортирована`);
          return row.id;
        };
        const t1B = thoughtB(`${stamp} первый`);
        const t2B = thoughtB(`${stamp} второй`);

        const physical = ndbB
          .prepare('SELECT id FROM attachments WHERE id = ?')
          .all(attId) as { id: string }[];
        assert.equal(physical.length, 1, 'вложение не продублировано');
        const ownerships = ndbB
          .prepare(
            `SELECT owner_type, owner_id, position FROM attachment_owners
              WHERE attachment_id = ? AND deleted = 0 ORDER BY owner_id`,
          )
          .all(attId) as { owner_type: string; owner_id: string; position: number }[];
        assert.deepEqual(
          ownerships.map((o) => `${o.owner_type}:${o.owner_id}`).sort(),
          [`thought:${t1B}`, `thought:${t2B}`].sort(),
          'владения обоих владельцев восстановлены',
        );
        const t1Atts = listAttachments(ndbB, 'thought', t1B);
        const t2Atts = listAttachments(ndbB, 'thought', t2B);
        assert.deepEqual(t1Atts.map((a) => a.id), [attId], 'первый владелец видит вложение');
        assert.deepEqual(t2Atts.map((a) => a.id), [attId], 'второй владелец видит то же вложение');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('иконка-вложение мысли переживает импорт доменным чтением и REST (6da6de72)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-icon-${randomUUID()}.etnx`);
      const stamp = `ICO ${randomUUID().slice(0, 6)}`;
      // Минимальный «PNG»: содержимое не валидируется, важен mime image/png.
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
      let netB: string | null = null;
      try {
        const tId = await createThought(ctx, `${stamp} мысль с иконкой`);
        const iconAtt = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${tId}/attachments/file`,
          { title: `${stamp} картинка`, mime_type: 'image/png', data_base64: png.toString('base64') },
        );
        assert.equal(iconAtt.status, 201, iconAtt.body);
        const attId = dataOf(iconAtt).id as string;
        const patch = await call(ctx, 'PATCH', `/networks/${ctx.networkId}/thoughts/${tId}`, {
          icon: dataUrl,
          icon_kind: 'image',
          icon_attachment_id: attId,
        });
        assert.equal(patch.status, 200, patch.body);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestThought = manifest.thoughts.find((t) => t.id === tId);
        assert.ok(manifestThought, 'мысль в манифесте');
        assert.equal(manifestThought.icon_attachment_id, attId, 'манифест несёт иконку-вложение');
        assert.equal(manifestThought.icon_kind, 'image');
        assert.equal(manifestThought.icon, dataUrl);

        const { netId } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const importedRow = ndbB
          .prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1')
          .get(`${stamp} мысль с иконкой`) as { id: string } | undefined;
        assert.ok(importedRow, 'мысль импортирована');
        const importedId = importedRow.id;

        const thought = getThought(ndbB, importedId);
        assert.ok(thought !== null);
        assert.equal(thought.icon_kind, 'image', 'вид иконки перенесён');
        assert.equal(thought.icon_attachment_id, attId, 'иконка-вложение перенесена');
        assert.equal(thought.icon, dataUrl, 'превью иконки перенесено');
        assert.deepEqual(
          listAttachments(ndbB, 'thought', importedId).map((a) => a.id),
          [attId],
          'вложение-иконка видно у мысли',
        );

        // Путь клиента: иконка читается из карточки мысли и по REST за байтами.
        const restThought = await call(ctx, 'GET', `/networks/${netB}/thoughts/${importedId}`);
        assert.equal(restThought.status, 200, restThought.body);
        const card = dataOf(restThought);
        assert.equal(card.icon_attachment_id, attId, 'REST-карточка отдаёт иконку-вложение');
        assert.equal(card.icon_kind, 'image');
        // Байты картинки клиент берёт по пути серверной копии (etnimg → raw).
        const iconRow = listAttachments(ndbB, 'thought', importedId).find((a) => a.id === attId);
        assert.ok(iconRow?.file_path, 'серверная копия иконки на месте');
        const raw = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/networks/${netB}/attachments/raw?path=${encodeURIComponent(iconRow.file_path)}`,
          headers: authHeaders(ctx),
        });
        assert.equal(raw.statusCode, 200, raw.body);
        assert.deepEqual(raw.rawPayload, png, 'байты иконки читаются REST-ом');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
    it('вложение связи пропускается при импорте (Q18): warning link_attachment_skipped, файлы не разложены', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-link-${randomUUID()}.etnx`);
      const stamp = `LNKATT ${randomUUID().slice(0, 6)}`;
      const fileBytes = Buffer.from(`файл ребра ${stamp}`, 'utf8');
      let netB: string | null = null;
      try {
        const { t1, t2, linkId } = await createTypedLink(ctx, stamp);
        const urlAtt = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/links/${linkId}/attachments`,
          { kind: 'url', url: 'https://example.com/link-att', title: `${stamp} ссылка ребра` },
        );
        assert.equal(urlAtt.status, 201, urlAtt.body);
        const fileAtt = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/links/${linkId}/attachments/file`,
          { title: `${stamp} файл ребра`, mime_type: 'text/plain', data_base64: fileBytes.toString('base64') },
        );
        assert.equal(fileAtt.status, 201, fileAtt.body);
        assert.equal(listAttachments(ctx.ndb, 'link', linkId).length, 2, 'до экспорта вложения у ребра');

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, t1, t2], outPath);
        const linkRows = manifest.attachments.filter((a) => a.owner_type === 'link');
        assert.equal(linkRows.length, 2, 'манифест несёт оба вложения связи');
        assert.deepEqual(
          linkRows.map((a) => a.owner_id),
          [linkId, linkId],
          'владелец строк — id ребра',
        );

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.attachments_imported, 0, 'вложения связи не импортируются (Q18)');
        assert.equal(summary.attachments_skipped, 2, 'обе строки вложений связи пропущены');
        const warnings = (summary.warnings ?? []) as Json[];
        const skippedWarnings = warnings.filter(
          (w) => w.code === 'link_attachment_skipped',
        );
        assert.deepEqual(
          skippedWarnings.map((w) => w.entity_id).sort(),
          linkRows.map((a) => a.id).sort(),
          'warning на каждое вложение связи',
        );
        for (const w of skippedWarnings) {
          assert.equal(w.entity_type, 'attachment');
          assert.deepEqual(w.details, { link_id: linkId });
        }

        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const linkRow = ndbB.prepare('SELECT id FROM links_v WHERE id = ?').get(linkId) as
          | { id: string }
          | undefined;
        assert.ok(linkRow, 'ребро импортировано с тем же id');
        const visible = listAttachments(ndbB, 'link', linkId);
        assert.equal(visible.length, 0, 'доменное чтение не видит вложений ребра');
        const physical = ndbB
          .prepare(
            `SELECT COUNT(*) AS c FROM attachments WHERE id IN (${linkRows.map(() => '?').join(', ')})`,
          )
          .get(...linkRows.map((a) => a.id)) as { c: number };
        assert.equal(physical.c, 0, 'строки вложений связи не созданы');

        // Путь клиента: REST-список вложений ребра пуст.
        const restList = await call(ctx, 'GET', `/networks/${netB}/links/${linkId}/attachments`);
        assert.equal(restList.status, 200, restList.body);
        const restAtts = (restList.json.data ?? []) as Json[];
        assert.equal(restAtts.length, 0, 'REST-чтение не видит вложений ребра');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('мульти-владение «мысль + связь»: импорт сохраняет только владение-мысль, связь пропущена (Q18)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-link-multi-${randomUUID()}.etnx`);
      const stamp = `LNKMUL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const { t1, t2, linkId } = await createTypedLink(ctx, stamp);
        const created = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/thoughts/${t1}/attachments`,
          { kind: 'url', url: 'https://example.com/link-thought-shared', title: `${stamp} общая` },
        );
        assert.equal(created.status, 201, created.body);
        const attId = dataOf(created).id as string;
        const addOwner = await call(
          ctx,
          'POST',
          `/networks/${ctx.networkId}/attachments/${attId}/owners`,
          { owner_type: 'link', owner_ids: [linkId] },
        );
        assert.equal(addOwner.status, 200, addOwner.body);
        assert.equal(listAttachments(ctx.ndb, 'thought', t1).length, 1);
        assert.equal(listAttachments(ctx.ndb, 'link', linkId).length, 1);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, t1, t2], outPath);
        const rows = manifest.attachments.filter((a) => a.id === attId);
        assert.deepEqual(
          rows.map((a) => `${a.owner_type}:${a.owner_id}`).sort(),
          [`link:${linkId}`, `thought:${t1}`].sort(),
          'манифест несёт строку на каждого владельца',
        );

        const { netId, summary } = await importIntoFreshNetwork(ctx, archive, stamp);
        netB = netId;
        assert.equal(summary.attachments_imported, 1, 'вложение мысли импортировано');
        assert.equal(summary.attachments_skipped, 1, 'строка-владение связи пропущена (Q18)');
        const warnings = (summary.warnings ?? []) as Json[];
        assert.ok(
          warnings.some(
            (w) =>
              w.code === 'link_attachment_skipped' &&
              w.entity_id === attId &&
              (w.details as Json | undefined)?.link_id === linkId,
          ),
          'warning link_attachment_skipped для строки-владения связи',
        );

        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const thoughtRow = ndbB
          .prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1')
          .get(`${stamp} A`) as { id: string } | undefined;
        assert.ok(thoughtRow, 'мысль A импортирована');
        const t1B = thoughtRow.id;
        const physical = ndbB
          .prepare('SELECT id FROM attachments WHERE id = ?')
          .all(attId) as { id: string }[];
        assert.equal(physical.length, 1, 'вложение не продублировано');
        const ownerships = ndbB
          .prepare(
            `SELECT owner_type, owner_id FROM attachment_owners
              WHERE attachment_id = ? AND deleted = 0`,
          )
          .all(attId) as { owner_type: string; owner_id: string }[];
        assert.deepEqual(
          ownerships.map((o) => `${o.owner_type}:${o.owner_id}`).sort(),
          [`thought:${t1B}`],
          'владение восстановлено только для мысли',
        );
        assert.deepEqual(
          listAttachments(ndbB, 'thought', t1B).map((a) => a.id),
          [attId],
          'мысль видит вложение',
        );
        assert.deepEqual(
          listAttachments(ndbB, 'link', linkId).map((a) => a.id),
          [],
          'связь не видит вложение (Q18)',
        );
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);
