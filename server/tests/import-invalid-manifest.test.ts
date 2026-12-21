/**
 * Неверная схема `.etnx`-манифеста — доменная ошибка, а не 500 (ошибка 64f01b78).
 *
 * Дефект: `parseManifest` проверял только верхний уровень (обязательные поля и
 * что секции — массивы), элементы `thoughts[]`/`links[]`/`comments[]`/
 * `property_values[]` не валидировались. `thoughts: [null]` проходил парсер,
 * `preview` отвечал 200 (считает только длины), а `commit` падал TypeError
 * (`Cannot read properties of null (reading 'id')`) → 500 `INTERNAL` с сырым
 * текстом в `details.cause`; MCP-импорт отдавал «Unexpected error».
 *
 * Тест закрепляет:
 *   * не-объектный элемент любой применяемой секции — `422 VALIDATION_ERROR`
 *     на `preview` и `commit`, `details.reason = "invalid_manifest"`,
 *     `details.field` с адресом элемента, без `cause` и TypeError;
 *   * поля элементов, которые импорт применяет, — нужных типов (таблица);
 *   * необязательные поля, которые импорт молча пропускает, не отвергаются:
 *     файловое вложение без `file_path` (или с числом) принимается, вложение
 *     пропускается с warning (граница «архивы, импортировавшиеся раньше,
 *     продолжают импортироваться»; доработка круга 1);
 *   * невалидный JSON манифеста — 422 без `cause`;
 *   * MCP `import.dry_run`/`import.subgraph` — та же доменная ошибка;
 *   * MCP `etnx_file` — `NOT_FOUND` без `cause`, `path` как машинное поле;
 *   * прочие сбои (нарушение FK) остаются `INTERNAL` без `cause`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { EtnError, ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import { parseManifest } from '../src/domain/etnx-format.js';
import { applyManifest } from '../src/domain/import-service.js';
import { readImportSource } from '../src/domain/import-service-mcp.js';
import type { Logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

interface RouteResult {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
}

const jsonHeaders = (ctx: RestTestContext): Record<string, string> => ({
  ...authHeaders(ctx),
  'content-type': 'application/json',
});

/** Собрать zip в память: временных файлов на диске не остаётся. */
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

/** Полный валидный манифест формата 1.2 с одной мыслью. */
function baseManifest(): Json {
  const now = new Date().toISOString();
  const thoughtId = randomUUID();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'test', network_name: 'test', user_id: 'test' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: thoughtId,
        title: `TEST 64f01b78 ${randomUUID().slice(0, 8)}`,
        type_id: null,
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        marked_for_deletion: false,
        marked_for_deletion_at: null,
        marked_for_deletion_by: null,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: now,
        updated_at: now,
        created_by: 'test',
        updated_by: 'test',
      },
    ],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [],
    publications: [],
    publication_order: [],
    publication_exclusions: [],
    shelves: [],
    shelf_items: [],
  };
}

/** id единственной мысли базового манифеста. */
function firstThoughtId(manifest: Json): string {
  return (manifest.thoughts as Json[])[0]!.id as string;
}

/** Строка связи с обязательными для применения полями. */
function linkRow(thoughtId: string): Json {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    source_id: thoughtId,
    target_id: thoughtId,
    type_id: null,
    active: true,
    version: 1,
    created_at: now,
    updated_at: now,
  };
}

/** Строка постоянного комментария с обязательными для применения полями. */
function commentRow(thoughtId: string): Json {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    owner_type: 'thought',
    owner_id: thoughtId,
    targets: [],
    kind: 'permanent',
    title: null,
    body_md: 'тело',
    body_html: '<p>тело</p>',
    valid_from: now,
    valid_to: null,
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: 'test',
    updated_by: 'test',
  };
}

/** Строка значения свойства с обязательными для применения полями. */
function propertyValueRow(thoughtId: string, propertyId: string): Json {
  return {
    owner_type: 'thought',
    owner_id: thoughtId,
    property_id: propertyId,
    value: 'text',
    updated_at: new Date().toISOString(),
  };
}

/**
 * Файловое вложение без бинаря в архиве. `filePath`: `absent` — поле не
 * задано, `number` — число, `null` — явный null, `object` — объект.
 */
function fileAttachmentRow(thoughtId: string, filePath: 'absent' | 'number' | 'null' | 'object'): Json {
  const row: Json = {
    id: randomUUID(),
    owner_type: 'thought',
    owner_id: thoughtId,
    kind: 'file',
    url: null,
    file_size: null,
    mime_type: null,
    title: null,
    description: null,
    icon: null,
    position: 0,
    created_at: new Date().toISOString(),
    created_by: 'test',
  };
  if (filePath === 'number') row.file_path = 42;
  if (filePath === 'null') row.file_path = null;
  if (filePath === 'object') row.file_path = { nested: true };
  return row;
}

async function preview(ctx: RestTestContext, buffer: Buffer): Promise<RouteResult> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: jsonHeaders(ctx),
    payload: Buffer.from(JSON.stringify({ archive_b64: buffer.toString('base64') })),
  });
}

async function commit(ctx: RestTestContext, buffer: Buffer): Promise<RouteResult> {
  return await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: jsonHeaders(ctx),
    payload: Buffer.from(
      JSON.stringify({ archive_b64: buffer.toString('base64'), parent_thought_id: ctx.homeId }),
    ),
  });
}

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
    request_id?: string;
  };
}

/** Проверка отказа «неверная схема манифеста» на ответе маршрута. */
function assertInvalidManifest(res: RouteResult, field: string): void {
  assert.equal(res.statusCode, 422, res.body.slice(0, 400));
  assert.ok(
    !res.body.includes('Cannot read properties'),
    'TypeError не должен попадать в тело ответа',
  );
  assert.ok(!res.body.includes('Unexpected error'), 'сырой текст внутренней ошибки не уходит');
  const error = (JSON.parse(res.body) as ErrorBody).error;
  assert.equal(error?.code, 'VALIDATION_ERROR');
  assert.equal(error?.details?.reason, 'invalid_manifest');
  assert.equal(error?.details?.field, field);
  assert.equal(error?.details?.cause, undefined, 'cause не уходит на провод');
  assert.ok(
    typeof error?.message === 'string' && error.message.includes(field),
    `текст ошибки называет поле ${field}: ${String(error?.message)}`,
  );
}

describe(
  'неверная схема .etnx-манифеста (64f01b78)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('не-объектный элемент любой применяемой секции: preview и commit — 422 с полем', async () => {
      const ctx = await buildRestContext();
      try {
        // `comment_targets` не применяется импортом (читается только длина) —
        // его элементы строкой этой таблицы не являются.
        const sections = [
          'thought_types',
          'link_types',
          'properties',
          'type_properties',
          'thoughts',
          'thought_synonyms',
          'links',
          'comments',
          'property_values',
          'attachments',
          'publications',
          'publication_order',
          'publication_exclusions',
          'shelves',
          'shelf_items',
        ];
        for (const section of sections) {
          const manifest = baseManifest();
          manifest[section] = [null];
          const archive = await archiveOf(manifest);
          const expectedField = `${section}[0]`;
          assertInvalidManifest(await preview(ctx, archive), expectedField);
          assertInvalidManifest(await commit(ctx, archive), expectedField);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('поля применяемых элементов должны быть нужных типов: таблица', async () => {
      const ctx = await buildRestContext();
      try {
        const cases: Array<{ name: string; manifest: Json; field: string }> = [];

        const noTitle = baseManifest();
        (noTitle.thoughts as Json[])[0]!.title = null;
        cases.push({ name: 'thoughts.title = null', manifest: noTitle, field: 'thoughts[0].title' });

        const iconObject = baseManifest();
        (iconObject.thoughts as Json[])[0]!.icon = { nested: true };
        cases.push({
          name: 'thoughts.icon = object',
          manifest: iconObject,
          field: 'thoughts[0].icon',
        });

        const noSource = baseManifest();
        const sourceLink = linkRow(firstThoughtId(noSource));
        sourceLink.source_id = null;
        noSource.links = [sourceLink];
        cases.push({
          name: 'links.source_id = null',
          manifest: noSource,
          field: 'links[0].source_id',
        });

        const badValidFrom = baseManifest();
        const comment = commentRow(firstThoughtId(badValidFrom));
        comment.valid_from = 123;
        badValidFrom.comments = [comment];
        cases.push({
          name: 'comments.valid_from = number',
          manifest: badValidFrom,
          field: 'comments[0].valid_from',
        });

        const objectValue = baseManifest();
        objectValue.property_values = [
          propertyValueRow(firstThoughtId(objectValue), randomUUID()),
        ];
        (objectValue.property_values as Json[])[0]!.value = { nested: true };
        cases.push({
          name: 'property_values.value = object',
          manifest: objectValue,
          field: 'property_values[0].value',
        });

        const badSynonym = baseManifest();
        badSynonym.thought_synonyms = [
          { thought_id: firstThoughtId(badSynonym), synonym: null, synonym_norm: 'x' },
        ];
        cases.push({
          name: 'thought_synonyms.synonym = null',
          manifest: badSynonym,
          field: 'thought_synonyms[0].synonym',
        });

        const badAttachment = baseManifest();
        // Объект в `bound`-поле отвергается (в SQLite он не скаляр); отсутствие
        // и число в необязательном `file_path` — принимаются (ниже, отдельный
        // тест).
        badAttachment.attachments = [
          fileAttachmentRow(firstThoughtId(badAttachment), 'object'),
        ];
        cases.push({
          name: 'attachments.file_path = object',
          manifest: badAttachment,
          field: 'attachments[0].file_path',
        });

        const badShelf = baseManifest();
        badShelf.shelves = [
          {
            id: randomUUID(),
            title: null,
            position: 0,
            version: 1,
            created_at: new Date().toISOString(),
            created_by: 'test',
            updated_at: new Date().toISOString(),
            updated_by: 'test',
          },
        ];
        cases.push({
          name: 'shelves.title = null',
          manifest: badShelf,
          field: 'shelves[0].title',
        });

        for (const testCase of cases) {
          const archive = await archiveOf(testCase.manifest);
          assertInvalidManifest(await preview(ctx, archive), testCase.field);
          assertInvalidManifest(await commit(ctx, archive), testCase.field);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('attachments.owner_type вне AttachmentOwnerType: 422 invalid_manifest с полем (889f43a8)', async () => {
      const ctx = await buildRestContext();
      try {
        // Формат 1.2 переносит три вида владельца (thought, link, publication);
        // неизвестный вид — неадресуемая строка, а не «молча пропустить»:
        // 422 на preview и commit с точным полем.
        for (const bad of ['comment', '', 'Link']) {
          const manifest = baseManifest();
          const row = fileAttachmentRow(firstThoughtId(manifest), 'absent');
          row.owner_type = bad;
          manifest.attachments = [row];
          const archive = await archiveOf(manifest);
          assertInvalidManifest(await preview(ctx, archive), 'attachments[0].owner_type');
          assertInvalidManifest(await commit(ctx, archive), 'attachments[0].owner_type');
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('файловое вложение без file_path или с числом: принимается, вложение пропускается с warning', async () => {
      const ctx = await buildRestContext();
      try {
        for (const form of ['absent', 'number'] as const) {
          const manifest = baseManifest();
          manifest.attachments = [fileAttachmentRow(firstThoughtId(manifest), form)];
          const archive = await archiveOf(manifest);
          const previewRes = await preview(ctx, archive);
          assert.equal(previewRes.statusCode, 200, `${form}: ${previewRes.body.slice(0, 300)}`);
          const commitRes = await commit(ctx, archive);
          assert.equal(commitRes.statusCode, 200, `${form}: ${commitRes.body.slice(0, 300)}`);
          const summary = (JSON.parse(commitRes.body) as { data?: Json }).data ?? {};
          assert.equal(summary.thoughts_created, 1, `${form}: мысль импортирована`);
          assert.equal(summary.attachments_imported, 0, `${form}: битого вложения в сети нет`);
        }
        // Warning — из журнала импорта: прямой прогон `applyManifest` с
        // перехватом `warn` (маршрут пишет в silent-журнал приложения).
        const warnings: Json[] = [];
        const capture = {
          warn: (obj: unknown) => {
            warnings.push(obj as Json);
          },
          info: () => {},
          error: () => {},
          debug: () => {},
          trace: () => {},
          fatal: () => {},
          child: () => capture,
        } as unknown as Logger;
        const manifest = baseManifest();
        manifest.attachments = [fileAttachmentRow(firstThoughtId(manifest), 'number')];
        const parsed = parseManifest(JSON.parse(JSON.stringify(manifest)));
        const result = applyManifest(
          ctx.ndb,
          parsed,
          new Map<string, Buffer>(),
          { actorUserId: ctx.adminId, parentThoughtId: ctx.homeId },
          capture,
        );
        assert.equal(result.attachments_imported, 0);
        assert.equal(warnings.length, 1, JSON.stringify(warnings));
        assert.equal(warnings[0]!.att, (manifest.attachments as Json[])[0]!.id);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('невалидный JSON манифеста: 422 без cause', async () => {
      const ctx = await buildRestContext();
      try {
        const archive = await buildZipBuffer([
          { name: 'manifest.json', data: '{not json' },
        ]);
        for (const res of [await preview(ctx, archive), await commit(ctx, archive)]) {
          assert.equal(res.statusCode, 422, res.body.slice(0, 300));
          assert.ok(!res.body.includes('Expected property name'), 'текст JSON.parse не уходит');
          const error = (JSON.parse(res.body) as ErrorBody).error;
          assert.equal(error?.code, 'VALIDATION_ERROR');
          assert.ok(
            typeof error?.message === 'string' && error.message.includes('not valid JSON'),
            String(error?.message),
          );
          assert.equal(error?.details?.reason, 'invalid_manifest');
          assert.equal(error?.details?.field, 'manifest.json');
          assert.equal(error?.details?.cause, undefined);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP dry_run и import.subgraph: доменная ошибка вместо «Unexpected error»', async () => {
      const ctx = await buildRestContext({
        config: {
          mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
        },
      });
      try {
        const broken = await archiveOf({ ...baseManifest(), thoughts: [null] });
        const init = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'invalid-manifest-test', version: '0.0.1' },
            },
          },
        });
        assert.equal(init.statusCode, 200, init.body.slice(0, 300));
        const sessionId = init.headers['mcp-session-id'];
        assert.equal(typeof sessionId, 'string');

        const call = async (
          id: number,
          action: string,
          params: Record<string, unknown>,
          confirm?: boolean,
        ): Promise<{ isError?: boolean; text: string }> => {
          const res = await ctx.app.inject({
            method: 'POST',
            url: '/mcp',
            headers: {
              ...authHeaders(ctx),
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-session-id': sessionId as string,
            },
            payload: {
              jsonrpc: '2.0',
              id,
              method: 'tools/call',
              params: {
                name: 'etn.ops',
                arguments: {
                  action,
                  params,
                  ...(confirm === undefined ? {} : { confirm }),
                },
              },
            },
          });
          assert.equal(res.statusCode, 200, res.body.slice(0, 300));
          const result = res.json().result as {
            content?: Array<{ text?: string }>;
            isError?: boolean;
          };
          return { isError: result.isError, text: result.content?.[0]?.text ?? '' };
        };

        const source = {
          kind: 'etnx_base64',
          content_base64: broken.toString('base64'),
        };
        const thoughtsBefore = (
          ctx.ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get() as { n: number }
        ).n;

        const dryRun = await call(2, 'import.dry_run', {
          network_id: ctx.networkId,
          source,
        });
        assert.equal(dryRun.isError, true);
        assert.match(dryRun.text, /ETN error \[VALIDATION_ERROR\]/, dryRun.text.slice(0, 300));
        assert.match(dryRun.text, /invalid_manifest/, dryRun.text.slice(0, 300));
        assert.ok(!dryRun.text.includes('Unexpected error'));
        assert.ok(!dryRun.text.includes('Cannot read properties'));
        assert.ok(!dryRun.text.includes('"cause"'));

        const subgraph = await call(
          3,
          'import.subgraph',
          { network_id: ctx.networkId, source },
          true,
        );
        assert.equal(subgraph.isError, true);
        assert.match(subgraph.text, /ETN error \[VALIDATION_ERROR\]/, subgraph.text.slice(0, 300));
        assert.match(subgraph.text, /invalid_manifest/, subgraph.text.slice(0, 300));
        assert.ok(!subgraph.text.includes('Unexpected error'));

        const thoughtsAfter = (
          ctx.ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get() as { n: number }
        ).n;
        assert.equal(thoughtsAfter, thoughtsBefore, 'отказ не меняет сеть');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP etnx_file: NOT_FOUND без cause, path — машинное поле', async () => {
      const importRoot = mkdtempSync(path.join(tmpdir(), 'etn-etnx-missing-'));
      const importDir = path.join(importRoot, 'imports');
      mkdirSync(importDir, { recursive: true });
      const missingPath = path.join(importDir, `etnx-missing-${randomUUID()}.etnx`);
      assert.throws(
        () =>
          readImportSource(
            { kind: 'etnx_file', path: missingPath },
            { importDir, dataDir: importRoot },
          ),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'NOT_FOUND');
          assert.equal((err.details as { path?: string } | undefined)?.path, missingPath);
          assert.equal(
            (err.details as { cause?: unknown } | undefined)?.cause,
            undefined,
            'ENOENT не уходит в details.cause',
          );
          return true;
        },
      );

      const ctx = await buildRestContext({
        config: {
          mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
        },
      });
      const httpImportDir = path.join(ctx.dataDir, 'imports');
      mkdirSync(httpImportDir, { recursive: true });
      const httpMissingPath = path.join(httpImportDir, `etnx-missing-${randomUUID()}.etnx`);
      try {
        const init = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'invalid-manifest-file-test', version: '0.0.1' },
            },
          },
        });
        const sessionId = init.headers['mcp-session-id'];
        assert.equal(typeof sessionId, 'string');
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId as string,
          },
          payload: {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'etn.ops',
              arguments: {
                action: 'import.dry_run',
                params: {
                  network_id: ctx.networkId,
                  source: { kind: 'etnx_file', path: httpMissingPath },
                },
              },
            },
          },
        });
        assert.equal(res.statusCode, 200);
        const result = res.json().result as {
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        assert.equal(result.isError, true);
        const text = result.content?.[0]?.text ?? '';
        assert.match(text, /ETN error \[NOT_FOUND\]/, text.slice(0, 300));
        assert.ok(text.includes('"path"'), 'path остаётся машинным полем');
        assert.ok(!text.includes('ENOENT'), 'текст файловой ошибки не уходит');
        assert.ok(!text.includes('"cause"'), 'cause не уходит');
      } finally {
        await closeRestContext(ctx);
        rmSync(importRoot, { recursive: true, force: true });
      }
    });

    it('конфликт имени полки — доменная VALIDATION_ERROR с адресом сущности (не INTERNAL)', async () => {
      const ctx = await buildRestContext();
      try {
        // Схема валидна, но две полки с одинаковым названием нарушают
        // частичный UNIQUE-индекс `shelves` — доменный конфликт с адресом
        // сущности (b84c7351), а не сырой SQLITE_CONSTRAINT и не 500.
        const now = new Date().toISOString();
        const shelfIds: string[] = [randomUUID(), randomUUID()];
        const manifest = baseManifest();
        manifest.shelves = shelfIds.map((id, position) => ({
          id,
          title: 'Дубликат',
          position,
          version: 1,
          created_at: now,
          created_by: 'test',
          updated_at: now,
          updated_by: 'test',
        }));
        const archive = await archiveOf(manifest);
        assert.equal((await preview(ctx, archive)).statusCode, 200);
        const res = await commit(ctx, archive);
        assert.equal(res.statusCode, 422, res.body.slice(0, 300));
        const error = (JSON.parse(res.body) as ErrorBody).error;
        assert.equal(error?.code, 'VALIDATION_ERROR');
        const details = (error?.details ?? {}) as {
          entity_type?: unknown;
          entity_id?: unknown;
          field?: unknown;
          code?: unknown;
        };
        assert.equal(details.entity_type, 'shelf');
        assert.equal(typeof details.entity_id, 'string');
        assert.ok(
          shelfIds.includes(details.entity_id as string),
          'entity_id — id конфликтующей полки манифеста',
        );
        assert.equal(details.field, 'title');
        assert.equal(details.code, 'shelf_title_taken');
        assert.ok(
          typeof error?.message === 'string' && !error.message.includes('SQLITE'),
          'сырой SQLITE_CONSTRAINT не уходит на провод',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
