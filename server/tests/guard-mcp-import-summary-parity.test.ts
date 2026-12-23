/**
 * Сторож полного паритета `ImportSummary` в MCP `import.subgraph`
 * (требование `6679e3d3-833c-454f-b93c-8dda13c41c98`, техпроект
 * `6d4161de-1751-4a9a-992d-4042c55c07e1` ред. 9, стандарт
 * `f36a5207-3f09-4534-a959-f4d5698d9a8f`).
 *
 * Правило: `imported` ответа MCP `etn.import.subgraph` поимённо повторяет
 * полный `ImportSummary` (`shared/src/types/api.ts`) — включая
 * `manifest_version` и `warnings`; добавление поля в `ImportSummary` без
 * проброса в `imported` краснит этот сторож. Документированное расширение
 * `imported` (идентификаторы сущностей для событий/клиента, задача C,
 * коммит `62b3d426`/`969f0955`) — явный список ниже; прочие лишние ключи
 * тоже краснят.
 *
 * Самопроверка: чистый детектор `compareImportSummaryKeys` проверяется
 * фикстурами «пропущено поле / лишний ключ / чисто» и счётчиком проверок;
 * разбор интерфейса — фикстурой «поле добавлено — нарушение». Якорный блок
 * `self-source-anchors` держит тексты и скелет файла; пересчёт —
 * `npm run guard:anchors -- server/tests/guard-mcp-import-summary-parity.test.ts`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/** Документированное расширение `imported` сверх `ImportSummary` (задача C). */
const MCP_IMPORT_EXTRA_KEYS = [
  'updated_thought_ids',
  'updated_link_ids',
  'created_attachment_ids',
  'updated_attachment_ids',
] as const;

/**
 * Разобрать имена полей верхнего уровня `export interface <name> { ... }`
 * из текста TypeScript: комментарии и строки пропускаются, вложенность
 * скобок учитывается. Возвращает имена в порядке объявления.
 */
export function extractInterfaceKeys(source: string, name: string): string[] {
  const marker = `export interface ${name}`;
  const start = source.indexOf(marker);
  if (start === -1) return [];
  const open = source.indexOf('{', start + marker.length);
  if (open === -1) return [];
  let depth = 0;
  let end = -1;
  let i = open;
  let inBlockComment = false;
  let inLineComment = false;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    i += 1;
  }
  if (end === -1) return [];
  const body = source.slice(open + 1, end);
  const keys: string[] = [];
  // Убираем комментарии из тела, чтобы фиктивные поля в комментариях не считались.
  const withoutComments = body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  for (const line of withoutComments.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:/.exec(line);
    if (m !== null) keys.push(m[1]!);
  }
  return keys;
}

/** Сравнить множество полей `ImportSummary` с ключами `imported` MCP-ответа. */
export function compareImportSummaryKeys(
  summaryKeys: readonly string[],
  importedKeys: readonly string[],
  allowedExtras: readonly string[] = MCP_IMPORT_EXTRA_KEYS,
): string[] {
  const allowed = new Set([...summaryKeys, ...allowedExtras]);
  const violations: string[] = [];
  for (const key of summaryKeys) {
    if (!importedKeys.includes(key)) {
      violations.push(`imported: отсутствует поле ImportSummary \`${key}\``);
    }
  }
  for (const key of importedKeys) {
    if (!allowed.has(key)) violations.push(`imported: недокументированное поле \`${key}\``);
  }
  return violations;
}

/** Минимальный валидный манифест формата 1.2 с одной мыслью (без секций). */
function minimalManifest(): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'src', network_name: 'gauge src', user_id: 'gauge' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [
      {
        id: randomUUID(),
        title: `Паритет ImportSummary ${randomUUID().slice(0, 6)}`,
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
        created_by: 'gauge',
        updated_by: 'gauge',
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

async function zipManifest(manifest: unknown): Promise<Buffer> {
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
  archive.append(JSON.stringify(manifest), { name: 'manifest.json' });
  await archive.finalize();
  return await done;
}

/** Фикстуры чистого детектора. */
const KEY_FIXTURES: ReadonlyArray<{
  name: string;
  summary: string[];
  imported: string[];
  extras?: string[];
  expected: string[];
}> = [
  {
    name: 'чисто: все поля summary + документированные id',
    summary: ['a', 'b'],
    imported: ['a', 'b', 'updated_thought_ids'],
    expected: [],
  },
  {
    name: 'красное: поле summary не проброшено в imported',
    summary: ['a', 'b', 'warnings'],
    imported: ['a', 'b'],
    expected: ['imported: отсутствует поле ImportSummary `warnings`'],
  },
  {
    name: 'красное: лишний ключ imported вне документированного расширения',
    summary: ['a'],
    imported: ['a', 'mystery'],
    expected: ['imported: недокументированное поле `mystery`'],
  },
];

describe('guard-mcp-import-summary-parity (требование 6679e3d3, стандарт f36a5207)', () => {
  it('самопроверка: детектор паритета ловит пропуск и лишний ключ, чистые случаи пропускает', () => {
    let checks = 0;
    for (const fixture of KEY_FIXTURES) {
      assert.deepEqual(
        compareImportSummaryKeys(fixture.summary, fixture.imported, fixture.extras),
        fixture.expected,
        fixture.name,
      );
      checks += 1;
    }
    assert.equal(checks, KEY_FIXTURES.length, 'счётчик проверок фикстур');
  });

  it('самопроверка: разбор ImportSummary краснеет при добавлении поля в интерфейс', () => {
    const base = 'export interface ImportSummary {\n  a: number;\n  /** c */\n  b?: string;\n}\n';
    assert.deepEqual(extractInterfaceKeys(base, 'ImportSummary'), ['a', 'b']);
    const added = base.replace('}\n', '  c: number;\n}\n');
    assert.deepEqual(extractInterfaceKeys(added, 'ImportSummary'), ['a', 'b', 'c']);
    const violations = compareImportSummaryKeys(
      extractInterfaceKeys(added, 'ImportSummary'),
      ['a', 'b'],
    );
    assert.deepEqual(violations, ['imported: отсутствует поле ImportSummary `c`']);
  });

  it(
    'ImportSummary и imported MCP import.subgraph: полный паритет ключей',
    { skip: !nativeAvailable() },
    async () => {
      const source = fs.readFileSync(
        new URL('../../shared/src/types/api.ts', import.meta.url),
        'utf8',
      );
      const summaryKeys = extractInterfaceKeys(source, 'ImportSummary');
      assert.ok(summaryKeys.includes('warnings'), 'сторож читает актуальный ImportSummary');
      assert.ok(summaryKeys.includes('manifest_version'), 'сторож читает актуальный ImportSummary');

      const ctx = await buildMcpContext();
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const zip = await zipManifest(minimalManifest());
        const res = await callOp(
          handle.client,
          'import.subgraph',
          {
            network_id: ctx.networkId,
            source: { kind: 'etnx_base64', content_base64: zip.toString('base64') },
          },
          true,
        );
        assert.equal(res.isError, undefined, toolText(res));
        const imported = toolJson<{ imported: Record<string, unknown> }>(res).imported;
        assert.ok(imported !== undefined && typeof imported === 'object', 'imported — объект');
        assert.deepEqual(
          compareImportSummaryKeys(summaryKeys, Object.keys(imported)),
          [],
          'ключи imported обязаны совпасть с ImportSummary (плюс документированные id)',
        );
      } finally {
        await handle.close();
        await closeMcpContext(ctx);
      }
    },
  );
});

/* self-source-anchors:start */
const SELF_SOURCE_SKELETON_HASH = '5f294ab2fbeb5a9a';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'самопроверка: детектор паритета ловит пропуск и лишний ключ, чистые случаи пропускает', hash: 'cbf1a1f2342e3a7c' },
  { name: 'самопроверка: разбор ImportSummary краснеет при добавлении поля в интерфейс', hash: '44f47cf1cb4aae5a' },
  { name: 'ImportSummary и imported MCP import.subgraph: полный паритет ключей', hash: '885ce9c154129685' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-mcp-import-summary-parity.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
