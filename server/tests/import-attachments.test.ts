/**
 * Импорт `.etnx` с вложениями (ошибка af6ebdea, версия 0.8.3).
 *
 * `insertAttachment` писал несуществующую колонку `attachments.updated_at` —
 * импорт любого архива с записью `attachments[]` падал `SqliteError`, который
 * агент видел как сырое «Unexpected error». Тест собирает .etnx-архив с
 * URL-вложением и прогоняет реальный `importFromEtnx`, проверяя, что запись
 * доехала до целевой сети, а сбой импорта оформлен ETN-ошибкой с кодом.
 *
 * Ошибка 2371b07d (0.17.2): сбой применения манифеста ПОСЛЕ `writeFileSync`
 * откатывал строки SQLite, но оставлял распакованный файл вложения сиротой.
 * Кейс «сбой после записи файла» ловит уборку файлов неудавшейся попытки и
 * неприкосновенность чужого файла; тот же архив затем импортируется успешно.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { EtnError, ETNX_VERSION, type EtnxManifest } from '@etn/shared';
import archiver from 'archiver';

import { logger } from '../src/logger.js';
import { applyManifest, importFromEtnx } from '../src/domain/import-service.js';
import { listAttachments } from '../src/domain/attachment-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Минимальный манифест 1.1 с одной мыслью и одним URL-вложением к ней. */
function buildManifest(networkId: string): { manifest: unknown; thoughtId: string; attId: string } {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  const attId = randomUUID();
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: networkId, network_name: networkId, user_id: 'seed' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title: 'TEST 0.8.3 — вложение через импорт',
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
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [
      {
        id: attId,
        owner_type: 'thought',
        owner_id: thoughtId,
        kind: 'url',
        url: 'https://example.com/etn',
        file_path: null,
        file_size: null,
        mime_type: null,
        title: 'пример',
        description: null,
        icon: null,
        position: 0,
        created_at: now,
        created_by: 'seed',
      },
    ],
  };
  return { manifest, thoughtId, attId };
}

/** Записать .etnx-архив (manifest.json) во временный файл. */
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

/** Минимальный манифест 1.2 с одной мыслью и одним ФАЙЛОВЫМ вложением к ней. */
function buildFileManifest(networkId: string): {
  manifest: unknown;
  thoughtId: string;
  attId: string;
} {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  const attId = randomUUID();
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: networkId, network_name: networkId, user_id: 'seed' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title: 'TEST 626f4ff9 — файловое вложение через импорт',
        type_id: null,
        icon: null,
        icon_kind: 'emoji',
        active: true,
        marked_for_deletion: false,
        marked_for_deletion_at: null,
        marked_for_deletion_by: null,
        created_at: now,
        created_by: 'seed',
      },
    ],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [
      {
        id: attId,
        owner_type: 'thought',
        owner_id: thoughtId,
        kind: 'file',
        url: null,
        file_path: 'cover.txt',
        file_size: 5,
        mime_type: 'text/plain',
        title: 'файл',
        description: null,
        icon: null,
        position: 0,
        created_at: now,
        created_by: 'seed',
      },
    ],
  };
  return { manifest, thoughtId, attId };
}

/** Записать .etnx-архив с manifest.json и бинарём файлового вложения. */
async function writeArchiveWithBinary(
  manifest: unknown,
  relName: string,
  binary: Buffer,
  outPath: string,
): Promise<void> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  archive.append(binary, { name: `attachments/${relName}` });
  await archive.finalize();
  await done;
}

describe(
  'import .etnx with attachments (af6ebdea)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('imports an archive carrying a URL attachment without a schema error', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-${randomUUID()}.zip`);
      try {
        const { manifest, thoughtId, attId } = buildManifest(ctx.networkId);
        await writeArchive(manifest, outPath);

        const result = await importFromEtnx(
          ctx.ndb,
          readFileSync(outPath),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );

        assert.equal(result.attachments_imported, 1, 'вложение должно импортироваться');
        const importedOwner = result.thoughtIdRemap.get(thoughtId);
        assert.ok(importedOwner !== undefined, 'мысль-владелец должна быть в remap');

        const row = ctx.ndb
          .prepare(
            'SELECT owner_id, kind, url, updated_by, created_at_ms FROM attachments WHERE id = ?',
          )
          .get(attId) as
          | {
              owner_id: string;
              kind: string;
              url: string;
              updated_by: string;
              created_at_ms: number;
            }
          | undefined;
        assert.ok(row !== undefined, 'импортированное вложение должно существовать');
        assert.equal(row.owner_id, importedOwner, 'вложение привязано к импортированной мысли');
        assert.equal(row.kind, 'url');
        assert.equal(row.url, 'https://example.com/etn');
        assert.equal(row.updated_by, ctx.adminId, 'updated_by пишется из actor');
        assert.ok(row.created_at_ms > 0, 'created_at_ms заполнен, а не остался дефолтным нулём');

        // Путь домена/клиента: вложение видно у своего владельца (ошибка 6da6de72:
        // импорт писал только legacy-колонки, а `listAttachments` читает владения).
        const visible = listAttachments(ctx.ndb, 'thought', importedOwner);
        assert.equal(visible.length, 1, 'доменное чтение видит импортированное вложение');
        assert.equal(visible[0]?.id, attId);
        assert.equal(visible[0]?.kind, 'url');
      } finally {
        rmSync(outPath, { force: true });
        await closeRestContext(ctx);
      }
    });

    it('повторный импорт не плодит файлы-сироты и честно считает пропуски (626f4ff9)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-file-${randomUUID()}.zip`);
      const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
      try {
        const { manifest, thoughtId, attId } = buildFileManifest(ctx.networkId);
        await writeArchiveWithBinary(
          manifest,
          'cover.txt',
          Buffer.from('hello'),
          outPath,
        );

        const first = await importFromEtnx(
          ctx.ndb,
          readFileSync(outPath),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(first.attachments_imported, 1, 'первый импорт пишет вложение');
        assert.equal(first.attachments_skipped, 0, 'первый импорт ничего не пропускает');
        assert.ok(
          ctx.ndb.prepare('SELECT 1 FROM attachments WHERE id = ?').get(attId) !== undefined,
          'строка вложения создана',
        );
        const filesAfterFirst = readdirSync(attachDir);
        assert.equal(filesAfterFirst.length, 1, 'первый импорт распаковал ровно один файл');
        const importedOwner = first.thoughtIdRemap.get(thoughtId);
        assert.ok(importedOwner !== undefined, 'мысль-владелец должна быть в remap');
        const visible = listAttachments(ctx.ndb, 'thought', importedOwner);
        assert.equal(visible.length, 1, 'доменное чтение видит файловое вложение');
        assert.equal(visible[0]?.id, attId);
        assert.equal(visible[0]?.kind, 'file');

        // Повторный импорт того же архива: строка уже есть, файл не распаковывается.
        const second = await importFromEtnx(
          ctx.ndb,
          readFileSync(outPath),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(second.attachments_imported, 0, 'повторно вложение не импортируется');
        assert.equal(second.attachments_skipped, 1, 'счётчик честно говорит «пропущено»');
        const filesAfterSecond = readdirSync(attachDir);
        assert.equal(
          filesAfterSecond.length,
          filesAfterFirst.length,
          'файлов-сирот не прибавилось',
        );
      } finally {
        rmSync(outPath, { force: true });
        await closeRestContext(ctx);
      }
    });

    it('сбой после записи файла не оставляет сироту и не трогает чужие файлы (2371b07d)', async () => {
      const ctx = await buildRestContext();
      const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
      try {
        const { manifest, attId } = buildFileManifest(ctx.networkId);
        // «Чужой» файл каталога: уборка неудавшегося импорта не имеет права
        // его трогать — удаляются только файлы этой попытки.
        mkdirSync(attachDir, { recursive: true });
        writeFileSync(path.join(attachDir, 'foreign-keep.txt'), 'foreign');

        // Поздний шаг применения манифеста (фаза 10 — привязка корня к
        // родителю) валится триггером: к этому моменту файл вложения уже
        // записан на диск, а транзакция SQLite откатится целиком. Проверка
        // сообщения держит инъекцию невакуумной: без её срабатывания импорт
        // прошёл бы успешно.
        ctx.ndb.exec(
          `CREATE TRIGGER inject_late_import_failure
             BEFORE INSERT ON links
             BEGIN SELECT RAISE(ABORT, 'injected-late-import-failure'); END`,
        );
        assert.throws(
          () =>
            applyManifest(
              ctx.ndb,
              manifest as unknown as EtnxManifest,
              new Map([['cover.txt', Buffer.from('hello')]]),
              { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
              logger,
            ),
          /injected-late-import-failure/,
          'сбой обязан случиться после записи файла, а не раньше неё',
        );
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM attachments WHERE id = ?').get(attId),
          undefined,
          'строка вложения откатилась вместе с транзакцией',
        );
        assert.deepEqual(
          readdirSync(attachDir).sort(),
          ['foreign-keep.txt'],
          'файл-сирота неудавшегося импорта убран, чужой файл не тронут',
        );

        // Тот же архив без инъекции: успешный импорт файл оставляет на диске.
        ctx.ndb.exec('DROP TRIGGER inject_late_import_failure');
        const result = applyManifest(
          ctx.ndb,
          manifest as unknown as EtnxManifest,
          new Map([['cover.txt', Buffer.from('hello')]]),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(result.attachments_imported, 1, 'успешный импорт пишет вложение');
        const row = ctx.ndb
          .prepare('SELECT file_path FROM attachments WHERE id = ?')
          .get(attId) as { file_path: string } | undefined;
        assert.ok(row !== undefined, 'строка вложения создана');
        assert.ok(existsSync(row.file_path), 'файл вложения на месте');
        // Имя файла импорта — полный UUID и санитизированный путь (9c074013):
        // уборка отката удаляет файл по этому пути, поэтому 8-символьного
        // префикса недостаточно — тест краснит на `randomUUID().slice(0, 8)`.
        assert.match(
          path.basename(row.file_path),
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-cover\.txt$/i,
          'имя файла импорта — полный UUID и санитизированный путь',
        );
        assert.deepEqual(
          readdirSync(attachDir).sort(),
          ['foreign-keep.txt', path.basename(row.file_path)].sort(),
          'на диске чужой файл и ровно один файл импорта',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('каталог вложений — ссылка наружу: импорт файлового вложения отклонён FORBIDDEN (75d37f9b)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-link-${randomUUID()}.zip`);
      const outsideDir = path.join(tmpdir(), `etn-import-att-out-${randomUUID()}`);
      mkdirSync(outsideDir, { recursive: true });
      const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
      try {
        const { manifest, attId } = buildFileManifest(ctx.networkId);
        await writeArchiveWithBinary(manifest, 'cover.txt', Buffer.from('hello'), outPath);
        rmSync(attachDir, { recursive: true, force: true });
        symlinkSync(outsideDir, attachDir, process.platform === 'win32' ? 'junction' : 'dir');

        await assert.rejects(
          () =>
            importFromEtnx(
              ctx.ndb,
              readFileSync(outPath),
              { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
              logger,
            ),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'FORBIDDEN');
            const details = err.details as { field?: string; reason?: string } | undefined;
            assert.equal(details?.field, 'file_path');
            assert.equal(details?.reason, 'not_server_stored');
            return true;
          },
        );
        assert.deepEqual(readdirSync(outsideDir), [], 'наружу файл вложения не записан');
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM attachments WHERE id = ?').get(attId),
          undefined,
          'строка вложения не создана (транзакция откатилась)',
        );
      } finally {
        rmSync(outPath, { force: true });
        rmSync(outsideDir, { recursive: true, force: true });
        await closeRestContext(ctx);
      }
    });

    it('импорт без вложений и include_attachments: false не падает на каталоге-ссылке (75d37f9b)', async () => {
      const ctx = await buildRestContext();
      const emptyOut = path.join(tmpdir(), `etnx-att-empty-${randomUUID()}.zip`);
      const fileOut = path.join(tmpdir(), `etnx-att-skip-${randomUUID()}.zip`);
      const outsideDir = path.join(tmpdir(), `etn-import-att-skip-${randomUUID()}`);
      mkdirSync(outsideDir, { recursive: true });
      const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
      try {
        // Архив без вложений: границы каталога вложений он не касается.
        const { manifest } = buildManifest(ctx.networkId);
        const emptyManifest = { ...(manifest as Record<string, unknown>), attachments: [] };
        await writeArchive(emptyManifest, emptyOut);

        // Архив с файловым вложением, но слайс вложений выключен опцией.
        const { manifest: fileManifest } = buildFileManifest(ctx.networkId);
        await writeArchiveWithBinary(fileManifest, 'cover.txt', Buffer.from('hello'), fileOut);

        rmSync(attachDir, { recursive: true, force: true });
        symlinkSync(outsideDir, attachDir, process.platform === 'win32' ? 'junction' : 'dir');

        const emptyResult = await importFromEtnx(
          ctx.ndb,
          readFileSync(emptyOut),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          logger,
        );
        assert.equal(emptyResult.attachments_imported, 0, 'архив без вложений импортирован');
        assert.ok(
          emptyResult.thoughts_created + emptyResult.thoughts_reused >= 1,
          'мысль архива без вложений импортирована',
        );

        const skippedResult = await importFromEtnx(
          ctx.ndb,
          readFileSync(fileOut),
          {
            actorUserId: ctx.adminId,
            parentThoughtId: ctx.homeId,
            slices: { include_attachments: false },
          },
          logger,
        );
        assert.equal(skippedResult.attachments_imported, 0, 'слайс вложений выключен');
        assert.deepEqual(readdirSync(outsideDir), [], 'наружу файл вложения не записан');
      } finally {
        rmSync(emptyOut, { force: true });
        rmSync(fileOut, { force: true });
        rmSync(outsideDir, { recursive: true, force: true });
        await closeRestContext(ctx);
      }
    });

    it('wraps an import failure into an ETN error with a code', async () => {
      const ctx = await buildRestContext();
      try {
        await assert.rejects(
          () =>
            importFromEtnx(
              ctx.ndb,
              Buffer.from('not a zip archive'),
              { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
              logger,
            ),
          (err: unknown) => {
            assert.ok(err instanceof EtnError, 'ожидается ETN-ошибка, не сырой SqliteError');
            // С 0.17.2 (be6ffad6) битый архив — доменная VALIDATION_ERROR (422),
            // а не INTERNAL с сырым текстом yauzl на проводе.
            assert.equal(err.code, 'VALIDATION_ERROR');
            assert.equal(
              err.message,
              'The archive is not a valid .etnx (zip) file or it is corrupted.',
            );
            return true;
          },
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);

/** Собрать zip в память: архив не касается диска. */
async function buildZipBuffer(entries: Array<{ name: string; data: Buffer | string }>): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  return await done;
}

/** Архив с одним `manifest.json`. */
async function archiveOf(manifest: unknown): Promise<Buffer> {
  return await buildZipBuffer([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
  ]);
}

async function preview(
  ctx: RestTestContext,
  buffer: Buffer,
): Promise<{ statusCode: number; body: string }> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(JSON.stringify({ archive_b64: buffer.toString('base64') })),
  });
}

async function commit(
  ctx: RestTestContext,
  buffer: Buffer,
): Promise<{ statusCode: number; body: string }> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(
      JSON.stringify({ archive_b64: buffer.toString('base64'), parent_thought_id: ctx.homeId }),
    ),
  });
}

/** Поля вложения, которые импорт обязан дополнить дефолтами (6da6de72). */
type OptionalAttachmentField = 'id' | 'position' | 'created_at' | 'created_by';

/** Манифест 1.2: одна мысль + одно URL-вложение с выбранными пропусками полей. */
function buildManifestOmittingAttachmentFields(
  networkId: string,
  omit: ReadonlyArray<OptionalAttachmentField>,
): { manifest: unknown; thoughtId: string; title: string; attId: string; createdAt: string } {
  const manifestCreatedAt = '2024-01-02T03:04:05.000Z';
  const thoughtId = randomUUID();
  const attId = randomUUID();
  const title = `TEST 6da6de72 — дефолты вложения ${randomUUID().slice(0, 8)}`;
  const attachment: Record<string, unknown> = {
    id: attId,
    owner_type: 'thought',
    owner_id: thoughtId,
    kind: 'url',
    url: 'https://example.com/defaults',
    file_path: null,
    file_size: null,
    mime_type: null,
    title: 'вложение без необязательных полей',
    description: null,
    icon: null,
    position: 7,
    created_at: manifestCreatedAt,
    created_by: 'seed',
  };
  for (const field of omit) delete attachment[field];
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: manifestCreatedAt,
    source: { network_id: networkId, network_name: networkId, user_id: 'seed' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title,
        type_id: null,
        icon: null,
        icon_kind: 'emoji',
        active: true,
        created_at: manifestCreatedAt,
        created_by: 'seed',
      },
    ],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [attachment],
  };
  return { manifest, thoughtId, title, attId, createdAt: manifestCreatedAt };
}

describe(
  'дефолты необязательных полей вложения при импорте (6da6de72)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('отсутствующие id/position/created_at/created_by не превращают commit в 500', async () => {
      const ctx = await buildRestContext();
      try {
        const cases: Array<{
          name: string;
          omit: ReadonlyArray<OptionalAttachmentField>;
        }> = [
          { name: 'все четыре поля отсутствуют', omit: ['id', 'position', 'created_at', 'created_by'] },
          { name: 'отсутствует id', omit: ['id'] },
          { name: 'отсутствует position', omit: ['position'] },
          { name: 'отсутствует created_at', omit: ['created_at'] },
          { name: 'отсутствует created_by', omit: ['created_by'] },
        ];

        for (const testCase of cases) {
          const { manifest, title, attId, createdAt } = buildManifestOmittingAttachmentFields(
            ctx.networkId,
            testCase.omit,
          );
          const buffer = await archiveOf(manifest);

          const previewRes = await preview(ctx, buffer);
          assert.equal(
            previewRes.statusCode,
            200,
            `[${testCase.name}] preview: ${previewRes.body.slice(0, 300)}`,
          );
          const beforeMs = Date.now();
          const commitRes = await commit(ctx, buffer);
          const afterMs = Date.now();
          assert.equal(
            commitRes.statusCode,
            200,
            `[${testCase.name}] commit: ${commitRes.body.slice(0, 300)}`,
          );

          // Импорт создаёт мысль с новым id (title-match/id-conflict — только
          // у существующих), поэтому владельца ищем по уникальному заголовку.
          const thoughtRow = ctx.ndb
            .prepare('SELECT id FROM thoughts WHERE title = ?')
            .get(title) as { id: string } | undefined;
          assert.ok(thoughtRow !== undefined, `[${testCase.name}] мысль-владелец импортирована`);
          const importedOwnerId = thoughtRow.id;

          const owners = ctx.ndb
            .prepare(
              `SELECT attachment_id, position, created_at, created_by
                 FROM attachment_owners
                WHERE owner_type = 'thought' AND owner_id = ? AND deleted = 0`,
            )
            .all(importedOwnerId) as Array<{
            attachment_id: string;
            position: number;
            created_at: string;
            created_by: string;
          }>;
          assert.equal(owners.length, 1, `[${testCase.name}] владение вложением ровно одно`);
          const owner = owners[0]!;
          const omittedId = testCase.omit.includes('id');
          const expectedId = omittedId ? owner.attachment_id : attId;
          if (omittedId) {
            assert.match(
              owner.attachment_id,
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
              `[${testCase.name}] вложению присвоен новый UUID`,
            );
          }

          const row = ctx.ndb
            .prepare(
              `SELECT id, position, created_at, created_at_ms, created_by
                 FROM attachments WHERE id = ?`,
            )
            .get(expectedId) as
            | {
                id: string;
                position: number;
                created_at: string;
                created_at_ms: number;
                created_by: string;
              }
            | undefined;
          assert.ok(row !== undefined, `[${testCase.name}] строка вложения создана`);
          assert.equal(row.id, expectedId, `[${testCase.name}] id вложения`);
          assert.equal(owner.attachment_id, expectedId, `[${testCase.name}] владение ссылается на строку`);

          const expectedPosition = testCase.omit.includes('position') ? 0 : 7;
          assert.equal(row.position, expectedPosition, `[${testCase.name}] position`);
          assert.equal(owner.position, expectedPosition, `[${testCase.name}] position владения`);

          if (testCase.omit.includes('created_at')) {
            assert.ok(
              row.created_at_ms >= beforeMs && row.created_at_ms <= afterMs,
              `[${testCase.name}] created_at_ms — момент импорта (${row.created_at_ms} вне [${beforeMs}, ${afterMs}])`,
            );
            const createdIso = Date.parse(row.created_at);
            assert.ok(
              createdIso >= beforeMs && createdIso <= afterMs,
              `[${testCase.name}] created_at — момент импорта (${row.created_at})`,
            );
          } else {
            assert.equal(row.created_at, createdAt, `[${testCase.name}] created_at из манифеста`);
            assert.equal(
              row.created_at_ms,
              Date.parse(createdAt),
              `[${testCase.name}] created_at_ms из манифеста`,
            );
          }

          // Авторство импорт переписывает на актора целевой сети (требование
          // 55010a4c, ошибка f6210ab6): 'seed' из манифеста остаётся историей,
          // в строке вложения и владения — пользователь, выполнивший импорт.
          assert.equal(row.created_by, ctx.adminId, `[${testCase.name}] created_by — актор`);
          assert.equal(owner.created_by, ctx.adminId, `[${testCase.name}] created_by владения — актор`);

          const visible = listAttachments(ctx.ndb, 'thought', importedOwnerId);
          assert.equal(visible.length, 1, `[${testCase.name}] доменное чтение видит вложение`);
          assert.equal(visible[0]?.id, expectedId, `[${testCase.name}] доменное чтение — то вложение`);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
