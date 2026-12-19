/**
 * Direct smoke test for `exportToEtnx` (phase P, task P2). Skips HTTP so we
 * can isolate whether the file written by `archiver` is a valid zip on disk.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import yauzl from 'yauzl';
import type { Options as YauzlOptions, ZipFile } from 'yauzl';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
} from './rest-helpers.js';
import { exportToEtnx } from '../src/domain/export-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { createAttachment, createAttachmentFile } from '../src/domain/attachment-service.js';
import { logger } from '../src/logger.js';

/** `promisify` picks the callback-only overload of `fromBuffer`, losing `options` — type it explicitly. */
const yauzlFromBuffer = promisify(yauzl.fromBuffer) as (
  buffer: Buffer,
  options: YauzlOptions,
) => Promise<ZipFile>;

/** Read one entry's bytes from a zip buffer. */
async function readZipEntry(buffer: Buffer, name: string): Promise<Buffer> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  return new Promise<Buffer>((resolve, reject) => {
    zip.on('entry', (entry) => {
      if (entry.fileName !== name) {
        zip.readEntry();
        return;
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err !== null) {
          reject(err);
          return;
        }
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          zip.close();
          resolve(Buffer.concat(chunks));
        });
        stream.on('error', reject);
      });
    });
    zip.on('end', () => reject(new Error(`entry not found: ${name}`)));
    zip.on('error', reject);
    zip.readEntry();
  });
}

/** List file entry names from a zip buffer (directories skipped). */
async function listZipEntryNames(buffer: Buffer): Promise<string[]> {
  const zip = await yauzlFromBuffer(buffer, { lazyEntries: true });
  const names: string[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry) => {
      if (!/\/$/.test(entry.fileName)) names.push(entry.fileName);
      zip.readEntry();
    });
    zip.on('end', resolve);
    zip.on('error', reject);
    zip.readEntry();
  });
  zip.close();
  return names;
}

describe(
  'exportToEtnx direct (P2 debug)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('writes a valid zip on disk that yauzl can open', async () => {
      const ctx = await buildRestContext();
      try {
        // Create one thought via the API.
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Тест' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;

        const outPath = path.join(tmpdir(), `etnx-debug-${randomUUID()}.zip`);
        const source = {
          network_id: ctx.networkId,
          network_name: ctx.networkId,
          user_id: 'test-user',
        };
        const result = await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: true, include_chronology: true, include_types: true },
          source,
          outPath,
        );

        assert.ok(existsSync(outPath), `output file should exist at ${outPath}`);
        const size = statSync(outPath).size;
        assert.ok(size > 0, 'output file should be non-empty');
        console.log(`[debug] file size: ${size} bytes (export returned ${result.size})`);

        // Open with yauzl — this is the real test of zip validity.
        const zip = await yauzlFromBuffer(readFileSync(outPath), { lazyEntries: true });
        const entries: string[] = [];
        await new Promise<void>((resolve, reject) => {
          zip.on('entry', (entry) => {
            entries.push(entry.fileName);
            zip.readEntry();
          });
          zip.on('end', resolve);
          zip.on('error', reject);
          zip.readEntry();
        });
        zip.close();
        console.log(`[debug] zip entries: ${entries.join(', ')}`);
        assert.ok(entries.includes('manifest.json'), 'manifest.json must be present');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('include_attachments: false убирает из манифеста URL-вложения (0.8.3)', async () => {
      const ctx = await buildRestContext();
      const outWith = path.join(tmpdir(), `etnx-att-on-${randomUUID()}.zip`);
      const outWithout = path.join(tmpdir(), `etnx-att-off-${randomUUID()}.zip`);
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'TEST 0.8.3 — мысль с URL-вложением' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;
        createAttachment(
          ctx.ndb,
          'thought',
          thoughtId,
          { kind: 'url', url: 'https://example.com/export' },
          ctx.adminId,
        );

        const source = {
          network_id: ctx.networkId,
          network_name: ctx.networkId,
          user_id: 'test-user',
        };
        await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: true, include_chronology: false, include_types: true },
          source,
          outWith,
        );
        await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: false, include_chronology: false, include_types: true },
          source,
          outWithout,
        );

        const withManifest = await readManifestFromBuffer(readFileSync(outWith), logger);
        const withoutManifest = await readManifestFromBuffer(readFileSync(outWithout), logger);
        assert.equal(withManifest.attachments.length, 1, 'include_attachments: true — вложение в манифесте');
        assert.equal(
          withoutManifest.attachments.length,
          0,
          'include_attachments: false — манифест без вложений',
        );
      } finally {
        rmSync(outWith, { force: true });
        rmSync(outWithout, { force: true });
        await closeRestContext(ctx);
      }
    });
    it('без опций: вложения и подчинённые выключены, явное включение вложений работает (bc6e3ee1)', async () => {
      const ctx = await buildRestContext();
      const outDefault = path.join(tmpdir(), `etnx-default-${randomUUID()}.zip`);
      const outWith = path.join(tmpdir(), `etnx-with-att-${randomUUID()}.zip`);
      try {
        const root = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'TEST bc6e3ee1 — корень' },
        });
        assert.equal(root.statusCode, 201);
        const rootId = (root.json().data as { id: string }).id;
        const child = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'TEST bc6e3ee1 — потомок' },
        });
        assert.equal(child.statusCode, 201);
        const childId = (child.json().data as { id: string }).id;
        const link = await ctx.app.inject({
          method: 'PUT',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${rootId}/properties/${encodeURIComponent('Потомки')}`,
          headers: authHeaders(ctx),
          payload: { value: [childId] },
        });
        assert.equal(link.statusCode, 200);
        createAttachmentFile(
          ctx.ndb,
          'thought',
          rootId,
          {
            title: 'default-off',
            mime_type: 'text/plain',
            data_base64: Buffer.from('attachment payload').toString('base64'),
          },
          ctx.adminId,
        );

        const source = {
          network_id: ctx.networkId,
          network_name: ctx.networkId,
          user_id: 'test-user',
        };
        // Требование 55010a4c: по умолчанию типы и хроника включены,
        // вложения и подчинённые — выключены.
        const def = await exportToEtnx(ctx.ndb, [rootId], undefined, source, outDefault);
        const withAtt = await exportToEtnx(
          ctx.ndb,
          [rootId],
          { include_attachments: true },
          source,
          outWith,
        );
        const defManifest = await readManifestFromBuffer(readFileSync(outDefault), logger);
        const withAttManifest = await readManifestFromBuffer(readFileSync(outWith), logger);

        assert.equal(def.counts.attachments, 0, 'без опций — вложений в счётчике нет');
        assert.equal(defManifest.attachments.length, 0, 'без опций — вложений в манифесте нет');
        assert.equal(defManifest.thoughts.length, 1, 'без опций — подчинённые не выгружаются');
        assert.ok(
          !(await listZipEntryNames(readFileSync(outDefault))).some((name) =>
            name.startsWith('attachments/'),
          ),
          'без опций — файлов вложений в архиве нет',
        );
        assert.equal(
          withAttManifest.attachments.length,
          1,
          'явное include_attachments: true включает вложения',
        );
        assert.equal(withAtt.counts.attachments, 1);
        assert.equal(
          withAttManifest.thoughts.length,
          1,
          'подчинённые по-прежнему выключены без include_subtree',
        );
        assert.ok(
          (await listZipEntryNames(readFileSync(outWith))).some((name) =>
            name.startsWith('attachments/'),
          ),
          'явное включение кладёт файл вложения в архив',
        );
      } finally {
        rmSync(outDefault, { force: true });
        rmSync(outWith, { force: true });
        await closeRestContext(ctx);
      }
    });
    it('отсутствующий файл внутри каталога: пропуск с прежним предупреждением (378341fd)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-missing-${randomUUID()}.zip`);
      const originalWarn = logger.warn;
      const warned: unknown[][] = [];
      logger.warn = ((...args: unknown[]) => {
        warned.push(args);
      }) as typeof logger.warn;
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Пропавший файл' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;
        const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
        mkdirSync(attachmentsDir, { recursive: true });
        createAttachment(
          ctx.ndb,
          'thought',
          thoughtId,
          {
            kind: 'file',
            file_path: path.join(attachmentsDir, 'gone.txt'),
            mime_type: 'text/plain',
          },
          ctx.adminId,
        );

        await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: true, include_chronology: false, include_types: true },
          { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test-user' },
          outPath,
        );

        // Отсутствующий файл ВНУТРИ каталога — не «внешний путь»: прежний warn
        // остаётся (наблюдаемость), файл в архив не попадает.
        assert.ok(
          warned.some((args) => args.includes('attachment missing on export — skipping')),
          `ожидалось прежнее предупреждение о пропущенном файле: ${JSON.stringify(warned)}`,
        );
      } finally {
        logger.warn = originalWarn;
        rmSync(outPath, { force: true });
        await closeRestContext(ctx);
      }
    });

    it('отсутствующий каталог вложений целиком: пропуск с предупреждением (378341fd)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-no-dir-${randomUUID()}.zip`);
      const originalWarn = logger.warn;
      const warned: unknown[][] = [];
      logger.warn = ((...args: unknown[]) => {
        warned.push(args);
      }) as typeof logger.warn;
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Нет каталога' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;
        const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
        mkdirSync(attachmentsDir, { recursive: true });
        const filePath = path.join(attachmentsDir, 'gone.txt');
        writeFileSync(filePath, 'payload');
        createAttachment(
          ctx.ndb,
          'thought',
          thoughtId,
          { kind: 'file', file_path: filePath, mime_type: 'text/plain' },
          ctx.adminId,
        );

        // Каталог вложений пропал целиком: принадлежность пути каталогу
        // доказать нельзя, поэтому путь считается внешним — файл в архив не
        // попадает, отказ виден в журнале (безопасный отказ, не прежний warn
        // «attachment missing on export»).
        rmSync(attachmentsDir, { recursive: true, force: true });

        await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: true, include_chronology: false, include_types: true },
          { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test-user' },
          outPath,
        );

        const archive = readFileSync(outPath);
        const zip = await yauzlFromBuffer(archive, { lazyEntries: true });
        const names: string[] = [];
        await new Promise<void>((resolve, reject) => {
          zip.on('entry', (entry) => {
            names.push(entry.fileName);
            zip.readEntry();
          });
          zip.on('end', resolve);
          zip.on('error', reject);
          zip.readEntry();
        });
        zip.close();
        assert.ok(
          !names.some((name) => name.startsWith('attachments/')),
          `файл без доказуемого серверного места в архив не попал: ${names.join(', ')}`,
        );
        const skippedWarning = (args: unknown[]): boolean =>
          args.includes(
            'attachment path outside the attachments directory on export — skipping',
          );
        assert.ok(
          warned.some(skippedWarning),
          `ожидалось предупреждение о пропущенном внешнем/ссылочном пути: ${JSON.stringify(warned)}`,
        );
      } finally {
        logger.warn = originalWarn;
        rmSync(outPath, { force: true });
        await closeRestContext(ctx);
      }
    });

    it('сам каталог вложений — ссылка наружу: файл не попадает в архив .etnx (75d37f9b)', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-att-dir-link-${randomUUID()}.zip`);
      const outsideDir = path.join(tmpdir(), `etnx-att-dir-out-${randomUUID()}`);
      mkdirSync(outsideDir, { recursive: true });
      const originalWarn = logger.warn;
      const warned: unknown[][] = [];
      logger.warn = ((...args: unknown[]) => {
        warned.push(args);
      }) as typeof logger.warn;
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Каталог вложений — ссылка наружу' },
        });
        assert.equal(created.statusCode, 201);
        const thoughtId = (created.json().data as { id: string }).id;

        const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
        writeFileSync(path.join(outsideDir, 'secret.txt'), 'external through dir junction');
        // Сам каталог вложений — junction наружу (за пределы dataDir): путь
        // `attachments/secret.txt` лексически «внутри», но реальный файл вне.
        rmSync(attachmentsDir, { recursive: true, force: true });
        symlinkSync(outsideDir, attachmentsDir, process.platform === 'win32' ? 'junction' : 'dir');
        createAttachment(
          ctx.ndb,
          'thought',
          thoughtId,
          {
            kind: 'file',
            file_path: path.join(attachmentsDir, 'secret.txt'),
            mime_type: 'text/plain',
          },
          ctx.adminId,
        );

        await exportToEtnx(
          ctx.ndb,
          [thoughtId],
          { include_attachments: true, include_chronology: false, include_types: true },
          { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test-user' },
          outPath,
        );

        const names = await listZipEntryNames(readFileSync(outPath));
        assert.ok(
          !names.some((name) => name.startsWith('attachments/')),
          `файл через каталог-ссылку наружу в архив не попал: ${names.join(', ')}`,
        );
        assert.ok(
          warned.some((args) =>
            args.includes('attachment path outside the attachments directory on export — skipping'),
          ),
          `ожидалось предупреждение об отказе границы: ${JSON.stringify(warned)}`,
        );
      } finally {
        logger.warn = originalWarn;
        rmSync(outPath, { force: true });
        rmSync(outsideDir, { recursive: true, force: true });
        await closeRestContext(ctx);
      }
    });

    it(
      'файл через симлинк наружу не попадает в архив .etnx (378341fd)',
      {
        // Манифест хранит basename вложения, поэтому путь через каталог-junction
        // до joinWithinDir не доходит; симлинк НА ФАЙЛ на Windows требует
        // привилегии SeCreateSymbolicLinkPrivilege (EPERM), а junction на файл
        // не разрешается — продуктовый путь проверяется на Unix.
        skip:
          process.platform === 'win32'
            ? 'file symlinks require a Windows privilege; a junction cannot point at a file'
            : false,
      },
      async () => {
        const ctx = await buildRestContext();
        const outPath = path.join(tmpdir(), `etnx-link-${randomUUID()}.zip`);
        try {
          const created = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts`,
            headers: authHeaders(ctx),
            payload: { title: 'Симлинк наружу' },
          });
          assert.equal(created.statusCode, 201);
          const thoughtId = (created.json().data as { id: string }).id;

          const attachmentsDir = path.join(ctx.dataDir, 'networks', ctx.networkId, 'attachments');
          mkdirSync(attachmentsDir, { recursive: true });
          const externalDir = path.join(ctx.dataDir, 'scratch');
          mkdirSync(externalDir, { recursive: true });
          const secretBytes = Buffer.from('EXTERNAL SECRET THROUGH SYMLINK');
          writeFileSync(path.join(externalDir, 'secret.txt'), secretBytes);
          const linkPath = path.join(attachmentsDir, 'leak.txt');
          symlinkSync(path.join(externalDir, 'secret.txt'), linkPath, 'file');
          createAttachment(
            ctx.ndb,
            'thought',
            thoughtId,
            { kind: 'file', file_path: linkPath, mime_type: 'text/plain' },
            ctx.adminId,
          );

          // Контроль: файл внутри каталога в архив попадает, как прежде.
          createAttachmentFile(
            ctx.ndb,
            'thought',
            thoughtId,
            {
              title: 'inside',
              mime_type: 'text/plain',
              data_base64: Buffer.from('internal payload').toString('base64'),
            },
            ctx.adminId,
          );

          await exportToEtnx(
            ctx.ndb,
            [thoughtId],
            { include_attachments: true, include_chronology: false, include_types: true },
            { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test-user' },
            outPath,
          );
          const archive = readFileSync(outPath);
          const zip = await yauzlFromBuffer(archive, { lazyEntries: true });
          const names: string[] = [];
          await new Promise<void>((resolve, reject) => {
            zip.on('entry', (entry) => {
              names.push(entry.fileName);
              zip.readEntry();
            });
            zip.on('end', resolve);
            zip.on('error', reject);
            zip.readEntry();
          });
          zip.close();

          assert.ok(
            !names.includes('attachments/leak.txt'),
            'внешний файл через симлинк в архив не попал',
          );
          const insideEntry = names.find((n) => n.startsWith('attachments/'));
          assert.ok(insideEntry, `легитимный файл внутри каталога в архиве: ${names.join(', ')}`);
          assert.equal(
            (await readZipEntry(archive, insideEntry!)).toString(),
            'internal payload',
            'легитимный файл скопирован побайтно',
          );
          assert.equal(
            readFileSync(path.join(externalDir, 'secret.txt')).toString(),
            secretBytes.toString(),
            'внешний файл не изменён',
          );
        } finally {
          rmSync(outPath, { force: true });
          await closeRestContext(ctx);
        }
      },
    );
  },
);
