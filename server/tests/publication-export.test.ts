/**
 * Экспорт документа публикации (0.11.1, задача 6d87f1f2; операции 1f161c74 и
 * 074d7a97). Покрытие DoD: два экспорта подряд — байтово идентичный zip;
 * недоступное вложение — предупреждение, не падение; внутренний якорь в HTML
 * кликабелен (цель ссылки существует); пакетный экспорт с суффиксом коллизии.
 *
 * Пропускается, когда нативная сборка `better-sqlite3` недоступна.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, it } from 'node:test';

import yauzl from 'yauzl';

import { publicationAnchor, shortId } from '@etn/markdown';
import type { PublicationExportIssue } from '@etn/shared';

import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createTypeProperty } from '../src/domain/property-service.js';
import { createPublication } from '../src/domain/publication-service.js';
import { publicationSlug, renderPublicationPrintHtml } from '../src/domain/publication-export-service.js';
import { createAttachment, createAttachmentFile } from '../src/domain/attachment-service.js';
import type { NetworkDb } from '../src/db/network-db.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const yauzlFromBuffer = promisify<Buffer, yauzl.Options, yauzl.ZipFile>(yauzl.fromBuffer);

const skip = !nativeAvailable();
const NOW = '2024-01-01T00:00:00Z';

/** Seed a thought of `typeId` directly. */
function seedThought(ndb: NetworkDb, title: string, typeId: string | null, user: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, 1, 0, 0, 1, ?, ?, ?, ?)`,
    )
    .run(id, ndb.layerId, title, title.toLowerCase(), typeId, NOW, user, NOW, user);
  return id;
}

/** Seed a link (typed or untyped). */
function seedLink(
  ndb: NetworkDb,
  source: string,
  target: string,
  typeId: string | null,
  position: number,
  user: string,
): void {
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, deleted, base_version, source_id, target_id, type_id,
                          position, active, marked_for_deletion, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, 0, 0, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), ndb.layerId, source, target, typeId, position, NOW, NOW, user, user);
}

/** Seed a permanent comment. */
function seedComment(ndb: NetworkDb, thoughtId: string, bodyMd: string, user: string): void {
  ndb
    .prepare(
      `INSERT INTO comments (id, owner_type, owner_id, kind, title, body_md, body_html,
                             valid_from, valid_to, version, created_at, updated_at, created_by, updated_by)
       VALUES (?, 'thought', ?, 'permanent', NULL, ?, '', ?, NULL, 1, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), thoughtId, bodyMd, NOW, NOW, NOW, user, user);
}

/** Typed link property for texts; returns its id. */
function seedTextProperty(ndb: NetworkDb, typeId: string, user: string): string {
  const linkType = createLinkType(ndb, { name_forward: 'Текст', name_reverse: 'Раздел' }, user);
  const prop = createTypeProperty(
    ndb,
    'thought_type',
    typeId,
    { key: `texts-${randomUUID().slice(0, 8)}`, value_type: 'link', config: { link_type_id: linkType.id } },
    user,
  );
  return prop.property_id;
}

/** Absolute path → `etnimg://` URL (mirrors the client helper). */
function etnimgUrl(filePath: string): string {
  const segments = filePath.replace(/\\/g, '/').split('/').filter((s) => s !== '');
  const encoded = segments.map((seg, i) =>
    i === 0 && /^[a-zA-Z]:$/.test(seg) ? seg[0]!.toLowerCase() : encodeURIComponent(seg),
  );
  return `etnimg://${encoded.join('/')}`;
}

interface ZipEntrySummary {
  fileName: string;
  uncompressedSize: number;
}

/** List file entries of a zip buffer (directories skipped). */
async function listZipEntries(buffer: Buffer): Promise<ZipEntrySummary[]> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  const out: ZipEntrySummary[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (!/\/$/.test(entry.fileName)) {
        out.push({ fileName: entry.fileName, uncompressedSize: entry.uncompressedSize });
      }
      zip.readEntry();
    });
    zip.on('end', () => resolve());
    zip.on('error', reject);
    zip.readEntry();
  });
  zip.close();
  return out;
}

/** Read one entry's contents from a zip buffer as a Buffer. */
async function readZipEntry(buffer: Buffer, fileName: string): Promise<Buffer> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  return new Promise<Buffer>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName === fileName) {
        zip.openReadStream(entry, (err, stream) => {
          if (err !== null) {
            reject(err);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => resolve(Buffer.concat(chunks)));
          stream.on('error', reject);
        });
      } else {
        zip.readEntry();
      }
    });
    zip.on('end', () => reject(new Error(`entry not found: ${fileName}`)));
    zip.on('error', reject);
    zip.readEntry();
  });
}

/** Start an export and return the job id. */
async function startExport(
  ctx: RestTestContext,
  publicationId: string,
  format: 'md' | 'html',
): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/publications/${publicationId}/export`,
    headers: authHeaders(ctx),
    payload: { format },
  });
  assert.equal(res.statusCode, 202);
  return (res.json().data as { job_id: string }).job_id;
}

/** Download a finished job's zip as a Buffer. */
async function downloadJob(ctx: RestTestContext, jobId: string): Promise<Buffer> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/jobs/${jobId}/download`,
    headers: authHeaders(ctx),
  });
  assert.equal(res.statusCode, 200);
  return res.rawPayload;
}

/** Job status document from `GET /jobs/{id}`. */
async function getJob(
  ctx: RestTestContext,
  jobId: string,
): Promise<{
  status: string;
  filename?: string;
  report?: {
    publications: Array<{ status: string; slug: string; warnings: PublicationExportIssue[] }>;
    warnings: PublicationExportIssue[];
  };
}> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/jobs/${jobId}`,
    headers: authHeaders(ctx),
  });
  assert.equal(res.statusCode, 200);
  return res.json().data;
}

/**
 * Публикация «Вставка» для проверок сбора ассетов из трансклюзий (ошибка
 * `6ab79f3d`): раздел публикации несёт СВОЮ картинку (адрес по пути) и
 * трансклюзию `![[#<id>]]` на мысль ВНЕ публикации, в чьём тексте — та же
 * картинка, но адресованная по id вложения. Хеш содержимого один → ассет
 * должен быть один, а обе ссылки — переписаны.
 */
function seedTransclusionImagePublication(ctx: RestTestContext): string {
  const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
  const plainType = createThoughtType(ctx.ndb, { name: 'Plain' }, ctx.adminId);
  const section = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);
  const source = seedThought(ctx.ndb, 'Источник вставки', plainType.id, ctx.adminId);

  const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const imgPath = path.join(attachmentsDir, 'pic.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 5, 5]);
  fs.writeFileSync(imgPath, bytes);
  const att = createAttachmentFile(
    ctx.ndb,
    'thought',
    source,
    { title: 'pic', mime_type: 'image/png', data_base64: bytes.toString('base64') },
    ctx.adminId,
  );
  assert.equal(att.kind, 'file');

  seedComment(ctx.ndb, source, `Вставка.\n\n![src](etnimg://attachment/${att.id})`, ctx.adminId);
  seedComment(
    ctx.ndb,
    section,
    `Начало.\n\n![own](${etnimgUrl(imgPath)})\n\n![[#${source}]]`,
    ctx.adminId,
  );

  const pub = createPublication(
    ctx.ndb,
    { title: 'Вставка', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
    ctx.adminId,
  );
  return pub.id;
}

describe('publication-export: одиночный экспорт', { skip }, () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it('markdown: титул, якоря, ссылки, ассеты и предупреждения о недоступных вложениях', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const plainType = createThoughtType(ctx.ndb, { name: 'Plain' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);
    const b = seedThought(ctx.ndb, 'Раздел B', docType.id, ctx.adminId);
    const outside = seedThought(ctx.ndb, 'Вне документа', plainType.id, ctx.adminId);
    const text = seedThought(ctx.ndb, 'Текст', plainType.id, ctx.adminId);
    seedLink(ctx.ndb, a, b, null, 0, ctx.adminId);
    const prop = seedTextProperty(ctx.ndb, docType.id, ctx.adminId);
    const linkTypeId = (
      JSON.parse(
        (ctx.ndb.prepare('SELECT config FROM properties_v WHERE id = ?').get(prop) as { config: string })
          .config,
      ) as { link_type_id: string }
    ).link_type_id;
    seedLink(ctx.ndb, a, text, linkTypeId, 1, ctx.adminId);
    seedComment(ctx.ndb, text, 'Текст раздела', ctx.adminId);

    // Реальная доступная серверу картинка + отсутствующая ссылка на файл.
    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const missingUrl = etnimgUrl(path.join(attachmentsDir, 'nope.png'));

    seedComment(
      ctx.ndb,
      a,
      `# Предисловие\n\nСм. [[#${b}]] и [[#${outside}]].\n\n![pic](${etnimgUrl(imgPath)})\n\n![gone](${missingUrl})`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Моя Публикация',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
        text_sources: [prop],
        numbering_from: 1,
        numbering_to: 6,
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.filename, 'moya-publikaciya.zip');
    assert.equal(job.report?.publications[0]?.status, 'ok');
    assert.equal(job.report?.publications[0]?.slug, 'moya-publikaciya');
    assert.ok(
      job.report?.publications[0]?.warnings.some(
        (w) => w.code === 'attachment_unavailable' && !/[\u0400-\u04FF]/.test(w.message),
      ),
      `ожидалось машиночитаемое английское предупреждение о вложении: ${JSON.stringify(job.report)}`,
    );

    const zip = await downloadJob(ctx, jobId);
    const entries = await listZipEntries(zip);
    const names = entries.map((e) => e.fileName);
    assert.ok(names.includes('moya-publikaciya.md'), names.join(', '));
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));

    const md = (await readZipEntry(zip, 'moya-publikaciya.md')).toString('utf8');
    assert.match(md, /^# Моя Публикация/);
    assert.match(md, /## 1\. Раздел A/);
    // Внутренняя ссылка — якорь блока; сам якорь блока присутствует.
    assert.ok(md.includes(`[Раздел B](#${publicationAnchor(b)})`), md);
    assert.ok(md.includes(`<a id="${publicationAnchor(b)}"></a>`), md);
    // Ссылка на мысль вне документа — названием текстом (без якоря).
    assert.ok(md.includes('Вне документа'), md);
    assert.ok(!md.includes(`#${publicationAnchor(outside)}`), md);
    // Картинка переписана на относительный путь ассета; недоступная не сломала документ.
    assert.ok(md.includes(`](${asset})`), md);
    assert.ok(md.includes(`![gone](${missingUrl})`), md);
    assert.match(md, /Текст раздела/);
  });

  it('markdown-режим «файл»: один .md без архива и вложений (задача 3335ed37)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    // Доступная картинка-вложение: в режиме «файл» она не попадает в артефакт.
    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
    seedComment(
      ctx.ndb,
      a,
      '## Предисловие\n\nЧитаемый текст.\n\n![pic](' + etnimgUrl(imgPath) + ')',
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      { title: 'Файл', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );
    const slug = publicationSlug('Файл');

    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/export`,
      headers: authHeaders(ctx),
      payload: { format: 'md', archive: false },
    });
    assert.equal(res.statusCode, 202);
    const jobId = (res.json().data as { job_id: string }).job_id;
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.filename, `${slug}.md`);
    assert.equal(job.report?.publications[0]?.status, 'ok');
    assert.equal(job.report?.publications[0]?.slug, slug);
    assert.deepEqual(
      (job.report?.publications[0] as { files?: string[] }).files,
      [`${slug}.md`],
      'в режиме «файл» в отчёте только сам документ',
    );

    const body = await downloadJob(ctx, jobId);
    assert.ok(
      !(body[0] === 0x50 && body[1] === 0x4b),
      'markdown-режим «файл» не должен отдавать zip-байты',
    );
    const md = body.toString('utf8');
    assert.match(md, /^# Файл/);
    assert.match(md, /## Раздел A/);
    assert.match(md, /Читаемый текст\./);
    assert.ok(!md.includes('assets/'), 'вложения в режим «файл» не копируются');

    // Архивный режим на той же публикации — прежний zip с .md и assets/.
    const archiveJobId = await startExport(ctx, pub.id, 'md');
    const archiveJob = await getJob(ctx, archiveJobId);
    assert.equal(archiveJob.filename, `${slug}.zip`);
    const names = (await listZipEntries(await downloadJob(ctx, archiveJobId))).map((e) => e.fileName);
    assert.ok(names.includes(`${slug}.md`), names.join(', '));
    assert.ok(
      names.some((n) => n.startsWith('assets/') && n.endsWith('.png')),
      names.join(', '),
    );

    // Одиночный файл возможен только для markdown.
    const bad = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/export`,
      headers: authHeaders(ctx),
      payload: { format: 'html', archive: false },
    });
    assert.equal(bad.statusCode, 422);
  });

  it('повторный экспорт без изменений в базе — байтово идентичный zip', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);
    seedComment(ctx.ndb, a, '## Подзаголовок\n\nТекст предисловия', ctx.adminId);
    const pub = createPublication(
      ctx.ndb,
      { title: 'Детерминизм', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    const first = await downloadJob(ctx, await startExport(ctx, pub.id, 'md'));
    const second = await downloadJob(ctx, await startExport(ctx, pub.id, 'md'));
    assert.ok(first.equals(second), 'два экспорта дали разные байты zip');
  });

  it('html: внутренний якорь кликабелен, оглавление и обложка-URL', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);
    const b = seedThought(ctx.ndb, 'Раздел B', docType.id, ctx.adminId);
    seedLink(ctx.ndb, a, b, null, 0, ctx.adminId);
    seedComment(ctx.ndb, a, `См. [[#${b}]].`, ctx.adminId);
    const pub = createPublication(
      ctx.ndb,
      {
        title: 'HTML Док',
        cover_url: 'https://example.test/cover.png',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const zip = await downloadJob(ctx, await startExport(ctx, pub.id, 'html'));
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    assert.ok(names.includes('html-dok.html'), names.join(', '));
    const html = (await readZipEntry(zip, 'html-dok.html')).toString('utf8');
    assert.match(html, /<nav class="pub-toc">/);
    assert.ok(html.includes(`href="#${publicationAnchor(b)}"`), html);
    assert.ok(html.includes(`<section id="${publicationAnchor(b)}">`), html);
    assert.ok(html.includes('src="https://example.test/cover.png"'), html);
  });

  it('print: печатный HTML сохраняет титул, оглавление, якоря, водяной знак и инлайн-картинки', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);
    const b = seedThought(ctx.ndb, 'Раздел B', docType.id, ctx.adminId);
    seedLink(ctx.ndb, a, b, null, 0, ctx.adminId);
    seedComment(ctx.ndb, a, `См. [[#${b}]].`, ctx.adminId);

    // Реальная картинка-вложение: должна вклеиться как data-URI.
    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
    seedComment(ctx.ndb, b, `![pic](${etnimgUrl(imgPath)})`, ctx.adminId);

    const pub = createPublication(
      ctx.ndb,
      { title: 'Печатный Док', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] as string, /text\/html/);
    assert.equal(res.headers['x-publication-slug'], 'pechatnyy-dok');
    const html = res.body;

    // Титул и оглавление.
    assert.match(html, /^<!doctype html>/);
    assert.ok(html.includes('<title>Печатный Док</title>'), html);
    assert.ok(html.includes('<h1>Печатный Док</h1>'), html);
    assert.ok(html.includes('<nav class="pub-toc"><h2>Оглавление</h2>'), html);
    // Внутренние якоря: ссылка оглавления/текста и цель-раздел.
    assert.ok(html.includes(`href="#${publicationAnchor(b)}"`), html);
    assert.ok(html.includes(`<section id="${publicationAnchor(b)}">`), html);
    assert.ok(html.includes(`id="${publicationAnchor(b)}"`), html);
    // Водяной знак присутствует и помечен как печатный (position: fixed).
    assert.ok(html.includes('pub-watermark'), html);
    assert.ok(html.includes('Документ сгенерирован в ETN'), html);
    assert.ok(html.includes('position:fixed'), html);
    // Картинка вклеена как data-URI, а исходный etnimg-URL исчез.
    assert.ok(html.includes('src="data:image/png;base64,'), html);
    assert.ok(!html.includes('etnimg://'), html);
  });

  it('картинка по id вложения (etnimg://attachment/<id>): экспорт в assets и печать в data-URI, недоступное — предупреждение (5943e3e8)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    // Серверная картинка-вложение (владелец — сам раздел); file_path внутри
    // каталога attachments сети — id резолвится по attachments_v.
    const att = createAttachmentFile(
      ctx.ndb,
      'thought',
      a,
      {
        title: 'pic',
        mime_type: 'image/png',
        data_base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7, 7]).toString('base64'),
      },
      ctx.adminId,
    );
    assert.equal(att.kind, 'file');
    assert.ok(att.file_path !== null);

    // Ссылки в тексте: доступная по id + недоступная (несуществующий id).
    const missingId = randomUUID();
    seedComment(
      ctx.ndb,
      a,
      `![pic](etnimg://attachment/${att.id})\n\n![gone](etnimg://attachment/${missingId})\n\n![path](${etnimgUrl(att.file_path)})`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      { title: 'Doc By Id', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    // Zip-экспорт: доступная по id скопирована в assets и переписана; прежняя
    // форма по пути — тоже; недоступная оставлена как есть, документ цел.
    const jobId = await startExport(ctx, pub.id, 'html');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.ok(
      job.report?.publications[0]?.warnings.some(
        (w) =>
          w.code === 'attachment_unavailable' &&
          w.details?.reason === 'attachment_not_found' &&
          !/[\u0400-\u04FF]/.test(w.message),
      ),
      `ожидалось предупреждение о недоступном id: ${JSON.stringify(job.report)}`,
    );

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const html = (await readZipEntry(zip, 'doc-by-id.html')).toString('utf8');
    assert.ok(html.includes(`src="${asset}"`), html);
    assert.ok(!html.includes(`etnimg://attachment/${att.id}`), html);
    assert.ok(html.includes(`src="etnimg://attachment/${missingId}"`), html);

    // Печать: тот же резолв по id — картинка вклеена как data-URI, недоступная
    // не роняет печать (200), исходная схема доступной исчезает.
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    const printHtml = res.body;
    assert.ok(printHtml.includes('src="data:image/png;base64,'), printHtml);
    assert.ok(!printHtml.includes(`etnimg://attachment/${att.id}`), printHtml);
    assert.ok(printHtml.includes(`etnimg://attachment/${missingId}`), printHtml);
  });

  it('картинка через junction наружу не попадает в архив и печать (378341fd)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const externalDir = path.join(ctx.dataDir, 'scratch');
    fs.mkdirSync(externalDir, { recursive: true });
    const secretBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
    fs.writeFileSync(path.join(externalDir, 'secret.png'), secretBytes);
    const escape = path.join(attachmentsDir, 'escape');
    fs.symlinkSync(externalDir, escape, process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = path.join(escape, 'secret.png');
    // Вложение-путь с путём через junction: текстовый префикс (до 378341fd)
    // пропускал его, и внешний файл читался при сборе ассетов.
    const secretAtt = createAttachment(
      ctx.ndb,
      'thought',
      a,
      { kind: 'file', file_path: viaLink, mime_type: 'image/png' },
      ctx.adminId,
    );
    assert.equal(secretAtt.kind, 'file');

    // Контроль: легитимная картинка внутри каталога по-прежнему уходит в assets.
    const legitBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1]);
    const legit = createAttachmentFile(
      ctx.ndb,
      'thought',
      a,
      { title: 'legit', mime_type: 'image/png', data_base64: legitBytes.toString('base64') },
      ctx.adminId,
    );

    seedComment(
      ctx.ndb,
      a,
      `![secret](etnimg://attachment/${secretAtt.id})\n\n![legit](etnimg://attachment/${legit.id})`,
      ctx.adminId,
    );
    const pub = createPublication(
      ctx.ndb,
      { title: 'Junction Doc', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'html');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.ok(
      job.report?.publications[0]?.warnings.some(
        (w) => w.code === 'attachment_unavailable' && w.details?.reason === 'outside_attachments',
      ),
      `ожидалось предупреждение outside_attachments: ${JSON.stringify(job.report)}`,
    );

    const zip = await downloadJob(ctx, jobId);
    const entries = await listZipEntries(zip);
    const assets = entries.filter((e) => e.fileName.startsWith('assets/'));
    assert.equal(assets.length, 1, 'в архив попал только легитимный ассет');
    assert.deepEqual(
      await readZipEntry(zip, assets[0]!.fileName),
      legitBytes,
      'внешние байты через ссылку в архив не попали',
    );

    // Печать: внешний ресурс не вклеен, легитимный — data-URI.
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    const printHtml = res.body;
    assert.ok(printHtml.includes('src="data:image/png;base64,'), printHtml);
    assert.ok(!printHtml.includes(secretBytes.toString('base64')), 'внешние байты не вклеены');
    assert.ok(printHtml.includes(`etnimg://attachment/${secretAtt.id}`), printHtml);
  });

  it('сам каталог вложений — ссылка наружу: ассеты не собираются, warn outside_attachments (75d37f9b)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-pub-out-'));
    cleanups.push(async () => {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    });
    const secretBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
    fs.writeFileSync(path.join(outsideDir, 'secret.png'), secretBytes);
    // Сам каталог вложений — junction наружу (за пределы dataDir).
    fs.rmSync(attachmentsDir, { recursive: true, force: true });
    fs.symlinkSync(outsideDir, attachmentsDir, process.platform === 'win32' ? 'junction' : 'dir');

    // Существующий внешний файл через каталог-ссылку — storedAttachmentPath.
    const secretAtt = createAttachment(
      ctx.ndb,
      'thought',
      a,
      { kind: 'file', file_path: path.join(attachmentsDir, 'secret.png'), mime_type: 'image/png' },
      ctx.adminId,
    );
    // Отсутствующий файл в том же каталоге-цели — unavailableReason.
    const missingAtt = createAttachment(
      ctx.ndb,
      'thought',
      a,
      { kind: 'file', file_path: path.join(attachmentsDir, 'missing.png'), mime_type: 'image/png' },
      ctx.adminId,
    );
    seedComment(
      ctx.ndb,
      a,
      `![secret](etnimg://attachment/${secretAtt.id})\n\n![missing](etnimg://attachment/${missingAtt.id})`,
      ctx.adminId,
    );
    const pub = createPublication(
      ctx.ndb,
      { title: 'Junction Dir Doc', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'html');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    for (const url of [`etnimg://attachment/${secretAtt.id}`, `etnimg://attachment/${missingAtt.id}`]) {
      const warning = warnings.find(
        (w) => w.code === 'attachment_unavailable' && w.details?.url === url,
      );
      assert.ok(warning, `ожидалось предупреждение для ${url}: ${JSON.stringify(warnings)}`);
      assert.equal(
        warning.details?.reason,
        'outside_attachments',
        `причина отказа для ${url} — outside_attachments, не file_missing: ${JSON.stringify(warning)}`,
      );
    }

    const zip = await downloadJob(ctx, jobId);
    const entries = await listZipEntries(zip);
    assert.equal(
      entries.filter((e) => e.fileName.startsWith('assets/')).length,
      0,
      `внешние ассеты через каталог-ссылку в архив не попали: ${JSON.stringify(entries)}`,
    );

    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    const printHtml = res.body;
    assert.ok(!printHtml.includes('src="data:image/png;base64,'), 'внешние байты не вклеены в печать');
    assert.ok(printHtml.includes(`etnimg://attachment/${secretAtt.id}`), printHtml);
    assert.ok(printHtml.includes(`etnimg://attachment/${missingAtt.id}`), printHtml);
  });

  it('отсутствующий каталог вложений целиком: предупреждение outside_attachments (378341fd)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 5, 5, 5]);
    const filePath = path.join(attachmentsDir, 'gone.png');
    fs.writeFileSync(filePath, pngBytes);
    const att = createAttachment(
      ctx.ndb,
      'thought',
      a,
      { kind: 'file', file_path: filePath, mime_type: 'image/png' },
      ctx.adminId,
    );
    seedComment(ctx.ndb, a, `![gone](etnimg://attachment/${att.id})`, ctx.adminId);
    const pub = createPublication(
      ctx.ndb,
      { title: 'Нет каталога', title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' } },
      ctx.adminId,
    );

    // Каталог вложений пропал целиком: принадлежность пути каталогу доказать
    // нельзя, поэтому путь трактуется как внешний — прежний безопасный отказ
    // `outside_attachments`, а не `file_missing`.
    fs.rmSync(attachmentsDir, { recursive: true, force: true });

    const jobId = await startExport(ctx, pub.id, 'html');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.ok(
      job.report?.publications[0]?.warnings.some(
        (w) => w.code === 'attachment_unavailable' && w.details?.reason === 'outside_attachments',
      ),
      `ожидалось предупреждение outside_attachments: ${JSON.stringify(job.report)}`,
    );

    const zip = await downloadJob(ctx, jobId);
    const entries = await listZipEntries(zip);
    assert.deepEqual(
      entries.filter((e) => e.fileName.startsWith('assets/')),
      [],
      'ассетов в архиве нет',
    );

    // Печать не падает и сохраняет исходную схему: картинка не вклеена.
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.includes(`etnimg://attachment/${att.id}`), res.body);
  });

  it('код-спаны и фенсы не сканируются на etnimg://: литеральный пример не даёт предупреждения (780e5614)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 2, 1]));
    const realUrl = etnimgUrl(imgPath);

    // Литеральный пример синтаксиса в код-спане и фенсе — не ссылка: путь-
    // плейсхолдер `<id>` не разбирается (url_unparsed), а внутри кода markdown
    // не исполняется. Настоящая ссылка — рядом, вне кода.
    const codeSpan = '`![](etnimg://attachment/<id>)`';
    const fence = '```md\n![](etnimg://attachment/<id>)\n```';
    const tildes = '~~~md\n![](etnimg://attachment/<id>)\n~~~';
    seedComment(
      ctx.ndb,
      a,
      `## Предисловие\n\nПример вставки: ${codeSpan}.\n\n${fence}\n\n${tildes}\n\n![pic](${realUrl})`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Код И Ссылка',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    assert.ok(
      !warnings.some((w) => w.code === 'attachment_unavailable'),
      `код-разметка не должна давать предупреждений о вложении: ${JSON.stringify(warnings)}`,
    );

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const md = (await readZipEntry(zip, 'kod-i-ssylka.md')).toString('utf8');
    // Настоящая ссылка собрана как раньше, код-разметка — байт-в-байт.
    assert.ok(md.includes(`](${asset})`), md);
    assert.ok(md.includes(codeSpan), md);
    assert.ok(md.includes(fence), md);
    assert.ok(md.includes(tildes), md);

    // Печать — вторая обёртка того же сканера. Маршрут печати отбрасывает
    // warnings (`routes/publications.ts` отдаёт только html/slug), поэтому
    // здесь проверяется результат: настоящая ссылка вклеена data-URI, а
    // литеральный пример в коде остался текстом. Собственно маскирование
    // печатного домена держит тест «фенс на строке пункта списка…» ниже.
    const print = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${pub.id}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(print.statusCode, 200);
    assert.ok(print.body.includes('src="data:image/png;base64,'), print.body);
    assert.ok(print.body.includes('etnimg://attachment/&lt;id&gt;'), print.body);
  });

  it('экранированные бэктики не прячут настоящую ссылку ассетов (780e5614, Б1)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 12, 7, 3]));
    const realUrl = etnimgUrl(imgPath);

    // Экранированные бэктики — литеральный текст: markdown-it рисует картинку
    // между ними, поэтому её URL обязан попасть в assets (а не быть замаски-
    // рованным вместе с «кодом», которого нет).
    const escapedTick = String.fromCharCode(92) + String.fromCharCode(96);
    seedComment(
      ctx.ndb,
      a,
      `## Предисловие\n\nПример ${escapedTick} и ![pic](${realUrl}) и ${escapedTick} конец.`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Экранированные Бэктики',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    assert.ok(
      !warnings.some((w) => w.code === 'attachment_unavailable'),
      JSON.stringify(warnings),
    );

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const mdName = names.find((n) => n.endsWith('.md'));
    assert.ok(mdName, names.join(', '));
    const md = (await readZipEntry(zip, mdName)).toString('utf8');
    assert.ok(md.includes(`](${asset})`), md);

    // Прямой вызов печатного домена: маскирование обязано работать и здесь.
    // Маршрут печати warnings отбрасывает, поэтому проверяется домен.
    const print = renderPublicationPrintHtml(ctx.ndb, pub.id, ctx.adminId, () => 'Администратор');
    assert.ok(
      !print.warnings.some((w) => w.code === 'attachment_unavailable'),
      JSON.stringify(print.warnings),
    );
    assert.ok(print.html.includes('src="data:image/png;base64,'), print.html.slice(0, 400));
  });

  it('фенс на строке пункта списка не съедает ссылку после блока (780e5614, Б2)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 21, 5, 9]));
    const realUrl = etnimgUrl(imgPath);

    // Ограждение открывается на строке пункта списка и закрывается своей
    // строкой; всё, что идёт ПОСЛЕ блока, — обычный markdown с настоящей
    // ссылкой. Раньше диапазон уходил до конца источника и ссылка терялась.
    const literal = '![](etnimg://attachment/<id>)';
    seedComment(
      ctx.ndb,
      a,
      `## Предисловие\n\n- \`\`\`md\n  ${literal}\n  \`\`\`\n\nПосле: ![pic](${realUrl})`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Фенс В Списке',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    assert.ok(
      !warnings.some((w) => w.code === 'attachment_unavailable'),
      JSON.stringify(warnings),
    );

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const mdName = names.find((n) => n.endsWith('.md'));
    assert.ok(mdName, names.join(', '));
    const md = (await readZipEntry(zip, mdName)).toString('utf8');
    assert.ok(md.includes(`](${asset})`), md);
    assert.ok(md.includes(literal), md);

    const print = renderPublicationPrintHtml(ctx.ndb, pub.id, ctx.adminId, () => 'Администратор');
    assert.ok(
      !print.warnings.some((w) => w.code === 'attachment_unavailable'),
      JSON.stringify(print.warnings),
    );
    assert.ok(print.html.includes('src="data:image/png;base64,'), print.html.slice(0, 400));
    assert.ok(print.html.includes('etnimg://attachment/&lt;id&gt;'), print.html);
  });

  it('отступный блок кода (4 пробела) не сканируется на etnimg:// — литерал не даёт предупреждения (780e5614)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 44, 8, 6]));
    const realUrl = etnimgUrl(imgPath);

    // Отступ в 4 пробела после пустой строки — блок кода (`code_block`), а не
    // фенс: пример синтаксиса внутри — литерал, настоящая ссылка идёт ПОСЛЕ
    // блока. Снятие ветки `code_block` в `codeRanges` краснит этот тест:
    // сборщик видит `etnimg://attachment/` и даёт `attachment_unavailable`.
    const literal = '![](etnimg://attachment/<id>)';
    seedComment(
      ctx.ndb,
      a,
      `## Предисловие\n\nПример вставки:\n\n    ${literal}\n\nПосле: ![pic](${realUrl})`,
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Отступный Блок',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    assert.deepEqual(warnings, [], JSON.stringify(warnings));

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const mdName = names.find((n) => n.endsWith('.md'));
    assert.ok(mdName, names.join(', '));
    const md = (await readZipEntry(zip, mdName)).toString('utf8');
    // Настоящая ссылка переписана на ассет, литерал в блоке — байт-в-байт.
    assert.ok(md.includes(`](${asset})`), md);
    assert.ok(md.includes(literal), md);

    const print = renderPublicationPrintHtml(ctx.ndb, pub.id, ctx.adminId, () => 'Администратор');
    assert.deepEqual(print.warnings, [], JSON.stringify(print.warnings));
    assert.ok(print.html.includes('src="data:image/png;base64,'), print.html.slice(0, 400));
    assert.ok(print.html.includes('etnimg://attachment/&lt;id&gt;'), print.html);
  });

  it('литеральный код с тем же URL не переписывается при сборе ассетов (780e5614)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const imgPath = path.join(attachmentsDir, 'pic.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 33, 1, 2]));
    const realUrl = etnimgUrl(imgPath);

    // Пример в код-спане совпадает с настоящей ссылкой: переписывается только
    // настоящая, литерал остаётся байт-в-байт (замечание проверки 780e5614).
    seedComment(
      ctx.ndb,
      a,
      '## Предисловие\n\nСпан: `![](' + realUrl + ')` и картинка: ![pic](' + realUrl + ')',
      ctx.adminId,
    );

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Тот Же URL В Коде',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const asset = names.find((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.ok(asset, names.join(', '));
    const mdName = names.find((n) => n.endsWith('.md'));
    assert.ok(mdName, names.join(', '));
    const md = (await readZipEntry(zip, mdName)).toString('utf8');
    assert.ok(md.includes('`![](' + realUrl + ')`'), md);
    assert.ok(md.includes(`![pic](${asset})`), md);

    const print = renderPublicationPrintHtml(ctx.ndb, pub.id, ctx.adminId, () => 'Администратор');
    assert.ok(print.html.includes(`<code>![](${realUrl})</code>`), print.html.slice(0, 800));
    assert.ok(print.html.includes('src="data:image/png;base64,'), print.html.slice(0, 800));
  });

  it('маскирование кода сохраняет длину: URL не склеивается через границу (780e5614)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    const a = seedThought(ctx.ndb, 'Раздел A', docType.id, ctx.adminId);

    // `etnimg:` и `//attachment/x` разделены код-спаном: при маскировании
    // ПРОБЕЛАМИ (длина сохраняется) ни одна сторона не даёт URL; удаление
    // символов склеило бы их в ложный `etnimg://attachment/x` с warning.
    seedComment(ctx.ndb, a, '## Предисловие\n\netnimg:`код`//attachment/x', ctx.adminId);

    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Граница Маски',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    const jobId = await startExport(ctx, pub.id, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    const warnings = job.report?.publications[0]?.warnings ?? [];
    assert.ok(
      !warnings.some((w) => w.code === 'attachment_unavailable'),
      `маска не должна склеивать URL через границу: ${JSON.stringify(warnings)}`,
    );
    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    assert.ok(!names.some((n) => n.startsWith('assets/')), names.join(', '));
  });

  it('zip: картинка из источника трансклюзии собирается в assets и переписывается (6ab79f3d)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const publicationId = seedTransclusionImagePublication(ctx);
    const jobId = await startExport(ctx, publicationId, 'md');
    const job = await getJob(ctx, jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.report?.publications[0]?.status, 'ok');

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    const assets = names.filter((n) => n.startsWith('assets/') && n.endsWith('.png'));
    assert.equal(
      assets.length,
      1,
      `ожидался один ассет (дедупликация по хешу): ${names.join(', ')}`,
    );

    const md = (await readZipEntry(zip, 'vstavka.md')).toString('utf8');
    assert.ok(!md.includes('![['), `осталась ссылка трансклюзии: ${md}`);
    assert.ok(!md.includes('etnimg://'), `осталась исходная схема адреса: ${md}`);
    assert.ok(md.includes('Вставка.'), `нет развёрнутого текста вставки: ${md}`);
    assert.equal(
      md.split(`](${assets[0]!})`).length - 1,
      2,
      `своя картинка и картинка вставки должны ссылаться на ассет: ${md}`,
    );
  });

  it('print: картинка из источника трансклюзии вклеивается как data-URI (6ab79f3d)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const publicationId = seedTransclusionImagePublication(ctx);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/networks/${ctx.networkId}/publications/${publicationId}/print`,
      headers: authHeaders(ctx),
    });
    assert.equal(res.statusCode, 200);
    const html = res.body;
    assert.ok(!html.includes('etnimg://'), `осталась исходная схема адреса: ${html}`);
    assert.equal(
      html.split('src="data:image/png;base64,').length - 1,
      2,
      `своя картинка и картинка вставки должны быть вклеены: ${html}`,
    );
  });

  it('разделы глубже H6: обезглавливание в абзац, а не кламп (md и html)', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const docType = createThoughtType(ctx.ndb, { name: 'Doc' }, ctx.adminId);
    // Цепочка из 8 разделов: уровни 1..8 → заголовки H2..H9.
    const ids: string[] = [];
    for (let i = 1; i <= 8; i += 1) {
      ids.push(seedThought(ctx.ndb, `A${i}`, docType.id, ctx.adminId));
    }
    for (let i = 0; i < ids.length - 1; i += 1) {
      seedLink(ctx.ndb, ids[i]!, ids[i + 1]!, null, 0, ctx.adminId);
    }
    const pub = createPublication(
      ctx.ndb,
      {
        title: 'Глубокий Док',
        title_recipe: { type_ids: [docType.id], sort: 'alpha', order: 'asc' },
      },
      ctx.adminId,
    );

    // Markdown: до H6 — решётки, глубже — абзац с жирным текстом.
    const mdZip = await downloadJob(ctx, await startExport(ctx, pub.id, 'md'));
    const md = (await readZipEntry(mdZip, 'glubokiy-dok.md')).toString('utf8');
    assert.ok(md.includes('###### A5'), md);
    assert.ok(md.includes('**A6**'), md);
    assert.ok(md.includes('**A7**'), md);
    assert.ok(!md.includes('####### '), md);

    // HTML: до H6 — <hN>, глубже — <p><strong> (без клампа к H6).
    const htmlZip = await downloadJob(ctx, await startExport(ctx, pub.id, 'html'));
    const html = (await readZipEntry(htmlZip, 'glubokiy-dok.html')).toString('utf8');
    assert.ok(html.includes('<h6>A5</h6>'), html);
    assert.ok(html.includes('<p><strong>A6</strong></p>'), html);
    assert.ok(html.includes('<p><strong>A7</strong></p>'), html);
    assert.ok(!html.includes('<h7>'), html);
  });

  it('пакетный экспорт: подкаталоги публикаций и суффикс при коллизии slug', async () => {
    const ctx = await buildRestContext();
    cleanups.push(() => closeRestContext(ctx));

    const p1 = createPublication(ctx.ndb, { title: 'Док' }, ctx.adminId);
    const p2 = createPublication(ctx.ndb, { title: 'Док' }, ctx.adminId);

    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/networks/${ctx.networkId}/publications/export-batch`,
      headers: authHeaders(ctx),
      payload: { ids: [p1.id, p2.id], format: 'md' },
    });
    assert.equal(res.statusCode, 202);
    const jobId = (res.json().data as { job_id: string }).job_id;
    const job = await getJob(ctx, jobId);
    assert.equal(job.report?.publications.length, 2);
    assert.ok(job.report?.publications.every((p) => p.status === 'ok'));

    const zip = await downloadJob(ctx, jobId);
    const names = (await listZipEntries(zip)).map((e) => e.fileName);
    // Оба одноимённых slug'а получают суффикс -<shortid> (ADR 06874c5d).
    assert.ok(
      names.includes(`dok-${shortId(p1.id)}/dok-${shortId(p1.id)}.md`),
      names.join(', '),
    );
    assert.ok(
      names.includes(`dok-${shortId(p2.id)}/dok-${shortId(p2.id)}.md`),
      names.join(', '),
    );
    assert.ok(!names.includes('dok/dok.md'), names.join(', '));

    // Тот же пакет в HTML — ветка формата на общем сборщике.
    const htmlRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/networks/${ctx.networkId}/publications/export-batch`,
      headers: authHeaders(ctx),
      payload: { ids: [p1.id], format: 'html' },
    });
    assert.equal(htmlRes.statusCode, 202);
    const htmlZip = await downloadJob(ctx, (htmlRes.json().data as { job_id: string }).job_id);
    const htmlNames = (await listZipEntries(htmlZip)).map((e) => e.fileName);
    assert.ok(
      htmlNames.includes('dok/dok.html'),
      htmlNames.join(', '),
    );
  });
});
