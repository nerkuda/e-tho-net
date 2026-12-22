/**
 * Приёмочные тесты импорта `.etnx` версии 0.17.3 (задача ac1e7930, подзадача F
 * техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Покрытие девяти сценариев версии через провод (REST `app.inject` и MCP
 * Streamable HTTP `/mcp`: initialize → tools/list / etn.guide → tools/call
 * `etn.ops`), включая импорт в небазовый слой через провод (REST-сессия
 * слоя по `Client-Id`; MCP-сессия через `etn.layers.select`):
 *
 *   * `26b2a09b` — агент импортирует .etnx через MCP: dry_run и subgraph;
 *     агентская поверхность через провод (tools/list, etn.guide, формы
 *     ответов, отсутствие `collision_policy`);
 *   * `2c063453` — REST preview/commit и паритет с MCP (одинаковый архив,
 *     одинаковые план/конфликты/предупреждения/сводка), идемпотентность
 *     `Client-Request-Id`, эхо слоя `meta.layer`, события и журнал;
 *   * `c49bb874` — повторный импорт идемпотентен (план и факт, аудит-поля,
 *     дочерний слой не тронут, повтор в слой после импорта в основу);
 *   * `200fed63` — конфликты/надгробия/неактивные/корзина: каскад ID →
 *     заголовок → синонимы → родители, неоднозначность, дубль заголовка в
 *     архиве, неактивная мысль и корзина;
 *   * `382a56fd` — отказ и откат: битый zip, невалидный манифест, сбой в
 *     середине транзакции (триггер после записи файла вложения), уборка
 *     файлов, отсутствие событий/журнала, повтор с исправленным входом;
 *   * `0655af76` — права и границы: без аутентификации 401, не участник 403,
 *     MCP-ключ без доступа, несуществующий родитель `NOT_FOUND`, неактивный и
 *     в корзине родитель проходит (Q19 б), zip-slip, границы формата
 *     (переопределения, вложение без бинарника, вложение при ребре);
 *   * `6224c728` — большой .etnx: ~2 МиБ и ~12 МиБ через REST, лимит тела
 *     `POST /mcp` 10 МиБ на `etnx_base64`, тот же архив через `etnx_file` и
 *     одинаковый лимит `dry_run`/`subgraph`, замер времени и памяти, повтор
 *     идемпотентен;
 *   * `a9b314b2` / `adbb198b` — слой и основа: импорт в слой через REST и
 *     MCP пишет только в слой, основа и HOME не меняются
 *     (`home_thought_skipped`), откат при сбое в слое прежний, импорт в
 *     основе восстанавливает HOME (признаки HOME физически пишутся во все
 *     слои — `restoreHomeThought`; прочие строки слоя не меняются); GUI-поток
 *     импорта — в `client/tests/import-acceptance.test.ts`.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import type {
  Comment,
  CommentTarget,
  EtnxManifest,
  EtnxManifestProperty,
  EtnxShelf,
  LinkType,
  PropertyDefinition,
  Publication,
  Thought,
  ThoughtType,
} from '@etn/shared';
import { BASE_LAYER_ID, ETNX_MAX_BYTES, ETNX_VERSION } from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';
import archiver from 'archiver';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { createLayer } from '../src/domain/layer-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createThought, getThought, normalizeTitle, updateThought } from '../src/domain/thought-service.js';
import {
  authHeaders,
  buildRestContext,
  clientHeaders,
  closeRestContext,
  createPlainUser,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

const USER = 'user-import-acceptance';
const NOW = '2026-04-05T06:07:08.000Z';
const MCP_ENABLED = {
  mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
} as const;

// ---------------------------------------------------------------------------
// Манифест: минимальные строки DTO для приёмочных архивов
// ---------------------------------------------------------------------------

function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: NOW,
    source: { network_id: 'acceptance-src', network_name: 'acceptance-src', user_id: USER },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [],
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
    ...extra,
  };
}

function makeThought(id: string, title: string, overrides: Partial<Thought> = {}): Thought {
  return {
    id,
    title,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    icon_color: null,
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
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
    ...overrides,
  };
}

function makeSynonym(thoughtId: string, synonym: string): EtnxManifest['thought_synonyms'][number] {
  return { thought_id: thoughtId, synonym, synonym_norm: normalizeTitle(synonym) };
}

function makeThoughtType(id: string, name: string): ThoughtType {
  return {
    id,
    name,
    parent_id: null,
    is_root: false,
    icon: null,
    icon_kind: 'emoji',
    icon_color: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    description: null,
    comment_template_md: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
  };
}

function makeLinkType(id: string, forward: string, reverse: string): LinkType {
  return {
    id,
    name_forward: forward,
    name_reverse: reverse,
    parent_id: null,
    is_root: false,
    color: null,
    style: null,
    width: null,
    description: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
  };
}

function makeProperty(id: string, name: string): EtnxManifestProperty {
  return {
    id,
    name,
    value_type: 'text',
    config: null,
    description: null,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  };
}

function makeBinding(id: string, ownerId: string, propertyId: string): PropertyDefinition {
  return {
    id,
    owner_type: 'thought_type',
    owner_id: ownerId,
    property_id: propertyId,
    key: 'binding',
    value_type: 'text',
    config: null,
    required: false,
    position: 0,
    side: null,
    description: null,
  };
}

function makeLink(
  id: string,
  sourceId: string,
  targetId: string,
  typeId: string | null = null,
): EtnxManifest['links'][number] {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    type_id: typeId,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  };
}

function makeComment(
  ownerType: 'thought' | 'link',
  ownerId: string,
  id: string,
  kind: 'permanent' | 'chronological',
  bodyMd: string,
  overrides: Partial<Comment> = {},
): Comment {
  const targets: CommentTarget[] = [{ owner_type: ownerType, owner_id: ownerId }];
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    targets,
    kind,
    title: kind === 'chronological' ? 'Период' : null,
    body_md: bodyMd,
    body_html: renderMarkdown(bodyMd),
    valid_from: NOW,
    valid_to: kind === 'permanent' ? null : '2026-04-06T00:00:00.000Z',
    use_time: false,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
    ...overrides,
  };
}

function makeAttachment(
  ownerType: 'thought' | 'link' | 'publication',
  ownerId: string,
  id: string,
  kind: 'url' | 'file',
  fields: Partial<EtnxManifest['attachments'][number]> = {},
): EtnxManifest['attachments'][number] {
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    kind,
    url: null,
    file_path: null,
    file_size: null,
    mime_type: null,
    title: null,
    description: null,
    icon: null,
    position: 0,
    created_at: NOW,
    created_by: USER,
    ...fields,
  };
}

function makePublication(id: string, title: string): Publication {
  return {
    id,
    title,
    subtitle: null,
    summary_md: null,
    authorship: null,
    cover_attachment_id: null,
    cover_url: null,
    cover_kind: 'none',
    assembly_date: null,
    title_recipe: null,
    section_hierarchy: null,
    text_sources: [],
    extra_properties: [],
    numbering_from: null,
    numbering_to: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: NOW,
    created_by: USER,
    updated_at: NOW,
    updated_by: USER,
  };
}

function makeShelf(id: string, title: string): EtnxShelf {
  return {
    id,
    title,
    position: 0,
    version: 1,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    created_at: NOW,
    created_by: USER,
    updated_at: NOW,
    updated_by: USER,
  };
}

interface RichArchive {
  manifest: EtnxManifest;
  ids: {
    typeId: string;
    linkTypeId: string;
    propertyId: string;
    bindingId: string;
    thoughtA: string;
    thoughtB: string;
    linkId: string;
    permanentId: string;
    chronoId: string;
    attachmentId: string;
    publicationId: string;
    shelfId: string;
  };
}

/** Богатый архив с фиксированными id: типы, свойство, привязка, две мысли, связь, комментарии, значение, вложение, публикация, полка. */
function buildRichArchive(): RichArchive {
  const ids = {
    typeId: randomUUID(),
    linkTypeId: randomUUID(),
    propertyId: randomUUID(),
    bindingId: randomUUID(),
    thoughtA: randomUUID(),
    thoughtB: randomUUID(),
    linkId: randomUUID(),
    permanentId: randomUUID(),
    chronoId: randomUUID(),
    attachmentId: randomUUID(),
    publicationId: randomUUID(),
    shelfId: randomUUID(),
  };
  const manifest = minimalManifest({
    thought_types: [makeThoughtType(ids.typeId, `Приёмка тип ${ids.typeId.slice(0, 4)}`)],
    link_types: [
      makeLinkType(ids.linkTypeId, `Приёмка вкл ${ids.linkTypeId.slice(0, 4)}`, `Приёмка вх ${ids.linkTypeId.slice(0, 4)}`),
    ],
    properties: [makeProperty(ids.propertyId, `Приёмка свойство ${ids.propertyId.slice(0, 4)}`)],
    type_properties: [makeBinding(ids.bindingId, ids.typeId, ids.propertyId)],
    thoughts: [
      makeThought(ids.thoughtA, `Приёмка A ${ids.thoughtA.slice(0, 6)}`, { type_id: ids.typeId }),
      makeThought(ids.thoughtB, `Приёмка B ${ids.thoughtB.slice(0, 6)}`, { type_id: ids.typeId }),
    ],
    links: [makeLink(ids.linkId, ids.thoughtA, ids.thoughtB, ids.linkTypeId)],
    comments: [
      makeComment('thought', ids.thoughtA, ids.permanentId, 'permanent', 'постоянник A'),
      makeComment('thought', ids.thoughtA, ids.chronoId, 'chronological', 'запись A'),
    ],
    property_values: [
      {
        owner_type: 'thought',
        owner_id: ids.thoughtA,
        property_id: ids.propertyId,
        value: 'значение A',
        updated_at: NOW,
        created_at_ms: Date.parse(NOW),
        updated_at_ms: Date.parse(NOW),
      } as unknown as EtnxManifest['property_values'][number],
    ],
    attachments: [
      makeAttachment('thought', ids.thoughtA, ids.attachmentId, 'url', {
        url: 'https://example.com/acceptance-att',
        title: 'вложение A',
      }),
    ],
    publications: [makePublication(ids.publicationId, `Приёмка публикация ${ids.publicationId.slice(0, 4)}`)],
    shelves: [makeShelf(ids.shelfId, `Приёмка полка ${ids.shelfId.slice(0, 4)}`)],
  });
  return { manifest, ids };
}

/** Собрать zip-архив: manifest.json + дополнительные записи (обычно attachments/...). */
async function zipManifest(
  manifest: EtnxManifest | string | Record<string, unknown>,
  extra: Array<{ name: string; data: Buffer | string }> = [],
): Promise<Buffer> {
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
  archive.append(typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2), {
    name: 'manifest.json',
  });
  for (const entry of extra) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  return await done;
}

/** Важный минимум: предупреждение без пользовательского текста `message`. */
function assertWarningsShape(warnings: unknown[]): void {
  for (const warning of warnings) {
    assert.ok(typeof warning === 'object' && warning !== null, 'warning — объект');
    const obj = warning as Json;
    assert.equal(typeof obj['code'], 'string', 'warning.code — строка');
    assert.equal('message' in obj, false, 'в warning нет пользовательского message');
    for (const key of Object.keys(obj)) {
      assert.ok(
        ['code', 'entity_type', 'entity_id', 'details'].includes(key),
        `лишний ключ предупреждения: ${key}`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Снимки состояния (основа/слой) и журнал событий
// ---------------------------------------------------------------------------

/**
 * Снимок основы: SHA-256 всех логических таблиц сети (строки layer_id = основа).
 *
 * `task_projection_state` — глобальный не-ветвимый маркер проекции задач: его
 * `max_revision` = максимум версий комментариев ВСЕХ слоёв и сдвигается
 * `flushTaskProjection` при любой записи комментария через обёртку записи
 * (в т.ч. в слое сессии). К содержимому основы он не относится — исключён.
 */
function baseSnapshot(ndb: NetworkDb): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
    if (name === 'task_projection_state') continue;
    const cols = (ndb.pragma(`table_info("${name}")`) as Array<{ name: string }>).map((c) => c.name);
    let rows: unknown[];
    if (cols.includes('layer_id')) {
      rows = ndb.prepare(`SELECT * FROM "${name}" WHERE layer_id = ?`).all(BASE_LAYER_ID);
    } else if (name === 'layers') {
      rows = ndb.prepare('SELECT * FROM layers WHERE id = ?').all(BASE_LAYER_ID);
    } else {
      rows = ndb.prepare(`SELECT * FROM "${name}"`).all();
    }
    const serialized = rows.map((row) => JSON.stringify(row)).sort();
    hash.update(`${name}\u0000${serialized.join('\u0001')}\u0002`);
  }
  return hash.digest('hex');
}

/** Снимок строк одного слоя (без FTS-таблиц и без метаданных layers). */
function layerSnapshot(ndb: NetworkDb, layerId: string): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
    if (name === 'layers') continue;
    const cols = (ndb.pragma(`table_info("${name}")`) as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('layer_id')) continue;
    const rows = ndb.prepare(`SELECT * FROM "${name}" WHERE layer_id = ?`).all(layerId);
    const serialized = rows.map((row) => JSON.stringify(row)).sort();
    hash.update(`${name}\u0000${serialized.join('\u0001')}\u0002`);
  }
  return hash.digest('hex');
}

function countRows(ndb: NetworkDb, table: string): number {
  return (ndb.prepare(`SELECT COUNT(*) AS n FROM "${table}_v"`).get() as { n: number }).n;
}

function countPhysical(ndb: NetworkDb, table: string): number {
  return (ndb.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
}

function eventSeq(ctx: RestTestContext): number {
  return ctx.sys.getMaxEventSeq(ctx.networkId) ?? 0;
}

function eventsSince(ctx: RestTestContext, seq: number): Array<{ type: string }> {
  return ctx.sys.readEventsAfter(ctx.networkId, seq, 500) as Array<{ type: string }>;
}

function activityCount(ndb: NetworkDb): number {
  return (ndb.prepare('SELECT COUNT(*) AS n FROM activity_log').get() as { n: number }).n;
}

// ---------------------------------------------------------------------------
// REST-помощники
// ---------------------------------------------------------------------------

interface RestResult {
  status: number;
  body: string;
  json: { data?: Json; meta?: Json; error?: Json };
}

async function previewRest(
  ctx: RestTestContext,
  archive: Buffer,
  headers: Record<string, string> = {},
): Promise<RestResult> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json', ...headers },
    payload: { archive_b64: archive.toString('base64') },
  });
  return { status: res.statusCode, body: res.body, json: parseEnvelope(res.body) };
}

async function commitRest(
  ctx: RestTestContext,
  archive: Buffer,
  parentThoughtId: string = ctx.homeId,
  headers: Record<string, string> = {},
): Promise<RestResult> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json', ...headers },
    payload: {
      archive_b64: archive.toString('base64'),
      parent_thought_id: parentThoughtId,
    },
  });
  return { status: res.statusCode, body: res.body, json: parseEnvelope(res.body) };
}

function parseEnvelope(body: string): RestResult['json'] {
  try {
    return JSON.parse(body) as RestResult['json'];
  } catch {
    return {};
  }
}

/**
 * Выбрать слой REST-сессии (13-layers.md §7.1): сессия ключуется по
 * `(user_id, Client-Id)`; последующие REST-запросы с теми же заголовками
 * `clientHeaders(clientId)` идут в выбранном слое.
 */
async function selectLayerRest(
  ctx: RestTestContext,
  layerId: string,
  clientId: string,
): Promise<void> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json', ...clientHeaders(clientId) },
    payload: {},
  });
  assert.equal(res.statusCode, 200, `select layer ${layerId}: ${res.body.slice(0, 300)}`);
  assert.equal((res.json().data as Json)['id'], layerId, 'эхо выбранного слоя');
}

// ---------------------------------------------------------------------------
// MCP-помощники: Streamable HTTP `/mcp` через провод
// ---------------------------------------------------------------------------

interface McpWire {
  sessionId: string;
  nextId: number;
}

interface McpToolReply {
  isError: boolean;
  text: string;
}

async function mcpInit(ctx: RestTestContext, key: string = ctx.adminKey): Promise<McpWire> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Bearer ${key}`,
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
        clientInfo: { name: 'etn-import-acceptance', version: '0.0.1' },
      },
    },
  });
  assert.equal(res.statusCode, 200, `MCP initialize: ${res.body.slice(0, 300)}`);
  const sessionId = res.headers['mcp-session-id'];
  assert.equal(typeof sessionId, 'string', 'MCP session id в заголовке');
  return { sessionId: sessionId as string, nextId: 2 };
}

async function mcpRpc(
  ctx: RestTestContext,
  wire: McpWire,
  key: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ statusCode: number; body: string; json: Json }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': wire.sessionId,
    },
    payload: { jsonrpc: '2.0', id: wire.nextId++, method, params },
  });
  let json: Json = {};
  try {
    json = res.json() as Json;
  } catch {
    json = {};
  }
  return { statusCode: res.statusCode, body: res.body, json };
}

async function mcpCallTool(
  ctx: RestTestContext,
  wire: McpWire,
  key: string,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolReply> {
  const res = await mcpRpc(ctx, wire, key, 'tools/call', { name, arguments: args });
  assert.equal(res.statusCode, 200, `MCP tools/call ${name}: ${res.body.slice(0, 300)}`);
  const result = res.json['result'] as
    | { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
    | undefined;
  assert.ok(result !== undefined, `MCP tools/call ${name}: есть result`);
  const block = result.content?.[0];
  return { isError: result.isError === true, text: block?.text ?? '' };
}

async function opsAction(
  ctx: RestTestContext,
  wire: McpWire,
  key: string,
  action: string,
  params: Record<string, unknown>,
  confirm = false,
): Promise<McpToolReply> {
  return mcpCallTool(ctx, wire, key, 'etn.ops', {
    action,
    params,
    ...(confirm ? { confirm: true } : {}),
  });
}

function parseToolJson<T = Json>(reply: McpToolReply): T {
  assert.equal(reply.isError, false, `ожидался успех инструмента: ${reply.text.slice(0, 400)}`);
  return JSON.parse(reply.text) as T;
}

// ---------------------------------------------------------------------------
// Тесты
// ---------------------------------------------------------------------------

describe(
  'приёмка импорта .etnx 0.17.3 (F, ac1e7930)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('26b2a09b: агентская поверхность MCP через провод — tools/list, etn.guide, dry_run → subgraph → dry_run', async () => {
      const ctx = await buildRestContext({ config: MCP_ENABLED });
      try {
        const wire = await mcpInit(ctx);

        // Агентская поверхность: импорт — редкие операции etn.ops, не
        // постоянные инструменты; реестр etn.guide их называет.
        const toolsRes = await mcpRpc(ctx, wire, ctx.adminKey, 'tools/list', {});
        assert.equal(toolsRes.statusCode, 200, toolsRes.body.slice(0, 300));
        const tools = (toolsRes.json['result'] as { tools?: Array<{ name: string }> }).tools ?? [];
        const toolNames = tools.map((t) => t.name);
        assert.ok(toolNames.includes('etn.ops'), 'etn.ops в tools/list');
        assert.ok(toolNames.includes('etn.guide'), 'etn.guide в tools/list');
        assert.equal(toolNames.includes('etn.import.dry_run'), false, 'нет постоянного etn.import.dry_run');
        assert.equal(toolNames.includes('etn.import.subgraph'), false, 'нет постоянного etn.import.subgraph');

        const registry = await mcpCallTool(ctx, wire, ctx.adminKey, 'etn.guide', {});
        assert.equal(registry.isError, false, registry.text.slice(0, 200));
        assert.match(registry.text, /\*\*import\.dry_run\*\* \(read-only\)/, 'реестр: import.dry_run read-only');
        assert.match(registry.text, /\*\*import\.subgraph\*\* \(confirm\)/, 'реестр: import.subgraph с confirm');
        for (const [topic, marker] of [
          ['import.dry_run', 'plan'],
          ['import.subgraph', 'imported'],
        ] as const) {
          const guide = await mcpCallTool(ctx, wire, ctx.adminKey, 'etn.guide', { topic });
          assert.equal(guide.isError, false, guide.text.slice(0, 200));
          assert.ok(guide.text.includes(marker), `${topic}: гайд описывает ${marker}`);
          assert.equal(guide.text.includes('collision_policy'), false, `${topic}: collision_policy снят`);
        }

        const rootId = randomUUID();
        const childId = randomUUID();
        const linkId = randomUUID();
        const linkAttId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [
            makeThought(rootId, `Агент корень ${rootId.slice(0, 6)}`),
            makeThought(childId, `Агент дитя ${childId.slice(0, 6)}`),
          ],
          links: [makeLink(linkId, rootId, childId)],
          comments: [
            makeComment('thought', rootId, randomUUID(), 'permanent', 'постоянник агента'),
            makeComment('thought', rootId, randomUUID(), 'chronological', 'запись агента'),
          ],
          attachments: [
            makeAttachment('thought', rootId, randomUUID(), 'url', {
              url: 'https://example.com/agent-att',
              title: 'вложение агента',
            }),
            makeAttachment('link', linkId, linkAttId, 'url', {
              url: 'https://example.com/agent-link-att',
              title: 'вложение связи',
            }),
          ],
        });
        const archive = await zipManifest(manifest);
        const source = { kind: 'etnx_base64', content_base64: archive.toString('base64') };

        const baseBefore = baseSnapshot(ctx.ndb);
        const seqBefore = eventSeq(ctx);
        const actBefore = activityCount(ctx.ndb);

        // dry_run: форма ответа, предупреждение о вложении связи, никаких записей.
        const dry = parseToolJson(await opsAction(ctx, wire, ctx.adminKey, 'import.dry_run', {
          network_id: ctx.networkId,
          source,
        }));
        assert.deepEqual(Object.keys(dry).sort(), [
          'conflicts',
          'manifest_version',
          'ok',
          'plan',
          'source_network_name',
          'warnings',
        ]);
        assert.equal(dry['ok'], true);
        assert.equal(dry['manifest_version'], ETNX_VERSION);
        assert.equal(dry['source_network_name'], 'acceptance-src');
        const dryWarnings = dry['warnings'] as unknown[];
        assertWarningsShape(dryWarnings);
        assert.deepEqual(dryWarnings, [
          {
            code: 'link_attachment_skipped',
            entity_type: 'attachment',
            entity_id: linkAttId,
            details: { link_id: linkId },
          },
        ]);
        assert.deepEqual(dry['conflicts'], []);
        const dryPlan = dry['plan'] as Json;
        assert.equal((dryPlan['thoughts'] as Json)['create'], 2, 'план: две новые мысли');
        assert.equal((dryPlan['attachments'] as Json)['create'], 1, 'план: одно вложение мысли');
        assert.equal((dryPlan['attachments'] as Json)['skip'], 1, 'план: вложение связи пропущено');
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'dry_run ничего не пишет');
        assert.equal(eventSeq(ctx), seqBefore, 'dry_run без событий');
        assert.equal(activityCount(ctx.ndb), actBefore, 'dry_run без журнала');

        // confirm обязателен для destructive import.subgraph.
        const noConfirm = await opsAction(ctx, wire, ctx.adminKey, 'import.subgraph', {
          network_id: ctx.networkId,
          source,
        });
        assert.equal(noConfirm.isError, true, 'import.subgraph без confirm отвергнут');
        assert.match(noConfirm.text, /confirm/i, 'ошибка называет confirm');
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'отказ без confirm ничего не пишет');

        // Импорт: верхний уровень без ok, imported — полный ImportSummary.
        const applied = parseToolJson(
          await opsAction(
            ctx,
            wire,
            ctx.adminKey,
            'import.subgraph',
            { network_id: ctx.networkId, source },
            true,
          ),
        );
        assert.deepEqual(Object.keys(applied).sort(), [
          'conflicts',
          'imported',
          'layer',
          'manifest_version',
          'request_id',
        ]);
        assert.equal('ok' in applied, false, 'у import.subgraph верхнего уровня ok нет');
        assert.equal(typeof applied['request_id'], 'string');
        assert.equal((applied['layer'] as Json)['id'], BASE_LAYER_ID, 'слой ответа — база');
        assert.equal(applied['manifest_version'], ETNX_VERSION);
        assert.deepEqual(applied['conflicts'], []);
        const imported = applied['imported'] as Json;
        assert.equal(imported['manifest_version'], ETNX_VERSION);
        assert.equal(imported['thoughts_created'], 2);
        assert.equal(imported['links_created'], 2, 'связь манифеста + корневая привязка');
        assert.equal(imported['chronological_comments_added'], 1);
        assert.equal(imported['attachments_imported'], 1);
        assert.equal(imported['attachments_skipped'], 1);
        assertWarningsShape(imported['warnings'] as unknown[]);
        assert.deepEqual(imported['warnings'], dryWarnings, 'warnings subgraph = warnings dry_run');
        for (const key of ['updated_thought_ids', 'updated_link_ids', 'created_attachment_ids', 'updated_attachment_ids']) {
          assert.ok(Array.isArray(imported[key]), `imported.${key} — массив`);
        }

        // Данные видны в сессии агента: мысли, связь A→B, корень прикреплён к HOME.
        const rootRow = getThought(ctx.ndb, rootId);
        assert.ok(rootRow !== null, 'корневая мысль создана с UUID архива');
        assert.equal(rootRow.id, rootId);
        const rootLink = ctx.ndb
          .prepare('SELECT source_id, target_id FROM links_v WHERE source_id = ? AND target_id = ? AND active = 1 AND marked_for_deletion = 0')
          .get(ctx.homeId, rootId) as { source_id: string; target_id: string } | undefined;
        assert.ok(rootLink !== undefined, 'корень прикреплён к HOME по умолчанию');
        const childHomeLink = ctx.ndb
          .prepare('SELECT 1 FROM links_v WHERE source_id = ? AND target_id = ?')
          .get(ctx.homeId, childId);
        assert.equal(childHomeLink, undefined, 'потомок не прикреплён к HOME');
        assert.equal(countRows(ctx.ndb, 'comments'), 2);
        assert.equal(countRows(ctx.ndb, 'attachments'), 1);

        // Повторный dry_run: новых сущностей нет, конфликты duplicate_id.
        const dry2 = parseToolJson(await opsAction(ctx, wire, ctx.adminKey, 'import.dry_run', {
          network_id: ctx.networkId,
          source,
        }));
        const plan2 = dry2['plan'] as Json;
        assert.equal((plan2['thoughts'] as Json)['create'], 0, 'повтор: новых мыслей нет');
        assert.equal((plan2['links'] as Json)['create'], 0, 'повтор: новых связей нет');
        assert.equal((plan2['comments'] as Json)['create'], 0, 'повтор: новых комментариев нет');
        assert.equal((plan2['attachments'] as Json)['create'], 0, 'повтор: новых вложений нет');
        const conflicts2 = dry2['conflicts'] as Array<{ kind: string }>;
        assert.ok(conflicts2.length > 0, 'повтор: конфликты duplicate_id видны');
        assert.ok(conflicts2.every((c) => c.kind === 'duplicate_id'), 'только duplicate_id');
        assert.deepEqual(dry2['warnings'], dryWarnings, 'повтор: без ложных потерь');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('2c063453: REST preview/commit — план = факт, meta.layer, Client-Request-Id, события и журнал', async () => {
      const ctx = await buildRestContext();
      try {
        const { manifest } = buildRichArchive();
        const archive = await zipManifest(manifest);
        const snapshot0 = baseSnapshot(ctx.ndb);
        const seq0 = eventSeq(ctx);
        const act0 = activityCount(ctx.ndb);

        const preview = await previewRest(ctx, archive);
        assert.equal(preview.status, 200, preview.body);
        assert.deepEqual(Object.keys(preview.json.data ?? {}).sort(), [
          'conflicts',
          'counts',
          'manifest_version',
          'plan',
          'source_network_name',
          'warnings',
        ]);
        const plan = preview.json.data?.['plan'] as Json;
        assert.equal(plan['rejected'], false);
        assert.equal((plan['thoughts'] as Json)['create'], 2);
        assert.equal((plan['publications'] as Json)['create'], 1);
        assert.equal((plan['shelves'] as Json)['create'], 1);
        assert.deepEqual(preview.json.data?.['conflicts'], []);
        assert.deepEqual(preview.json.data?.['warnings'], []);
        assert.equal((preview.json.meta?.['layer'] as Json | undefined)?.['id'], BASE_LAYER_ID, 'meta.layer превью');
        assert.equal(baseSnapshot(ctx.ndb), snapshot0, 'preview ничего не пишет');
        assert.equal(eventSeq(ctx), seq0, 'preview без событий');
        assert.equal(activityCount(ctx.ndb), act0, 'preview без журнала');

        const requestId = randomUUID();
        const commit = await commitRest(ctx, archive, ctx.homeId, {
          'client-request-id': requestId,
        });
        assert.equal(commit.status, 200, commit.body);
        const summary = commit.json.data ?? {};
        const expectedKeys = [
          'attachments_imported',
          'chronological_comments_added',
          'link_types_created',
          'links_created',
          'manifest_version',
          'permanent_comments_updated',
          'properties_created',
          'property_definitions_created',
          'property_values_set',
          'publications_created',
          'shelves_created',
          'thought_types_created',
          'thoughts_created',
          'warnings',
        ];
        for (const key of expectedKeys) {
          assert.ok(key in summary, `ImportSummary.${key} в ответе REST`);
        }
        assert.equal(summary['thoughts_created'], 2);
        assert.equal(summary['links_created'], (plan['links'] as Json)['create'], 'links_created = plan.links.create');
        assert.equal(
          summary['chronological_comments_added'],
          1,
          'хроно-запись создана',
        );
        assert.equal(summary['attachments_imported'], 1);
        assert.equal(summary['publications_created'], (plan['publications'] as Json)['create']);
        assert.equal(summary['shelves_created'], (plan['shelves'] as Json)['create']);
        assert.deepEqual(summary['warnings'], preview.json.data?.['warnings'], 'warnings commit = preview');
        assert.equal((commit.json.meta?.['layer'] as Json | undefined)?.['id'], BASE_LAYER_ID, 'meta.layer commit');

        const events = eventsSince(ctx, seq0);
        const eventTypes = events.map((e) => e.type);
        assert.ok(eventTypes.filter((t) => t === 'thought.created').length === 2, 'thought.created × 2');
        assert.ok(eventTypes.includes('link.created'), 'link.created');
        assert.ok(eventTypes.includes('attachment.created'), 'attachment.created');
        assert.ok(activityCount(ctx.ndb) > act0, 'журнал активности пополнен');

        // Повтор с тем же Client-Request-Id — кэшированный ответ без записи.
        const seq1 = eventSeq(ctx);
        const act1 = activityCount(ctx.ndb);
        const snapshot1 = baseSnapshot(ctx.ndb);
        const replay = await commitRest(ctx, archive, ctx.homeId, {
          'client-request-id': requestId,
        });
        assert.equal(replay.status, 200, replay.body);
        assert.deepEqual(replay.json, commit.json, 'повтор Client-Request-Id отдаёт тот же ответ');
        assert.equal(baseSnapshot(ctx.ndb), snapshot1, 'кэшированный повтор не меняет БД');
        assert.equal(eventSeq(ctx), seq1, 'кэшированный повтор не публикует события');
        assert.equal(activityCount(ctx.ndb), act1, 'кэшированный повтор не пишет журнал');

        // Повтор без того же id — обычная идемпотентность политики слияния.
        const countsBefore = {
          thoughts: countRows(ctx.ndb, 'thoughts'),
          links: countRows(ctx.ndb, 'links'),
          comments: countRows(ctx.ndb, 'comments'),
          attachments: countRows(ctx.ndb, 'attachments'),
          publications: countRows(ctx.ndb, 'publications'),
          shelves: countRows(ctx.ndb, 'shelves'),
        };
        const again = await commitRest(ctx, archive, ctx.homeId, {
          'client-request-id': randomUUID(),
        });
        assert.equal(again.status, 200, again.body);
        const summary2 = again.json.data ?? {};
        assert.equal(summary2['thoughts_created'], 0);
        assert.equal(summary2['links_created'], 0);
        assert.equal(summary2['chronological_comments_added'], 0);
        assert.equal(summary2['permanent_comments_updated'], 0);
        assert.equal(summary2['attachments_imported'], 0);
        assert.equal(summary2['publications_created'], 0);
        assert.equal(summary2['shelves_created'], 0);
        assert.deepEqual(
          {
            thoughts: countRows(ctx.ndb, 'thoughts'),
            links: countRows(ctx.ndb, 'links'),
            comments: countRows(ctx.ndb, 'comments'),
            attachments: countRows(ctx.ndb, 'attachments'),
            publications: countRows(ctx.ndb, 'publications'),
            shelves: countRows(ctx.ndb, 'shelves'),
          },
          countsBefore,
          'повтор не создаёт сущностей',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('2c063453: паритет REST и MCP на одном архиве — план, конфликты, предупреждения и сводка', async () => {
      const restCtx = await buildRestContext();
      const mcpCtx = await buildRestContext({ config: MCP_ENABLED });
      try {
        const { manifest } = buildRichArchive();
        const archive = await zipManifest(manifest);
        const source = { kind: 'etnx_base64', content_base64: archive.toString('base64') };

        // REST preview vs MCP dry_run: одинаковые план, конфликты, предупреждения.
        const preview = await previewRest(restCtx, archive);
        assert.equal(preview.status, 200, preview.body);
        const wire = await mcpInit(mcpCtx);
        const dry = parseToolJson(
          await opsAction(mcpCtx, wire, mcpCtx.adminKey, 'import.dry_run', {
            network_id: mcpCtx.networkId,
            source,
          }),
        );
        assert.equal(dry['manifest_version'], preview.json.data?.['manifest_version']);
        assert.equal(dry['source_network_name'], preview.json.data?.['source_network_name']);
        assert.deepEqual(dry['plan'], preview.json.data?.['plan'], 'план REST preview = MCP dry_run');
        assert.deepEqual(dry['conflicts'], preview.json.data?.['conflicts'], 'конфликты совпадают');
        assert.deepEqual(dry['warnings'], preview.json.data?.['warnings'], 'предупреждения совпадают');

        // REST commit vs MCP import.subgraph: сводки и предупреждения совпадают.
        const commit = await commitRest(restCtx, archive);
        assert.equal(commit.status, 200, commit.body);
        const applied = parseToolJson(
          await opsAction(
            mcpCtx,
            wire,
            mcpCtx.adminKey,
            'import.subgraph',
            { network_id: mcpCtx.networkId, source },
            true,
          ),
        );
        assert.equal((commit.json.meta?.['layer'] as Json | undefined)?.['id'], BASE_LAYER_ID);
        assert.equal((applied['layer'] as Json)['id'], BASE_LAYER_ID, 'слой MCP = основа');

        const imported = { ...(applied['imported'] as Json) };
        for (const ext of ['updated_thought_ids', 'updated_link_ids', 'created_attachment_ids', 'updated_attachment_ids']) {
          assert.ok(Array.isArray(imported[ext]), `imported.${ext} — расширение ImportResult`);
          delete imported[ext];
        }
        assert.deepEqual(imported, commit.json.data, 'imported (без расширений) = REST ImportSummary поимённо');
        assert.deepEqual(applied['conflicts'], [], 'MCP conflicts пуст на успехе');
        assert.deepEqual(commit.json.data?.['warnings'], [], 'REST warnings пуст на чистом архиве');

        // Сверка сущностей: в обоих мирах одинаковое число мыслей/связей/вложений.
        const counts = (ctx: RestTestContext): Record<string, number> => ({
          thoughts: countRows(ctx.ndb, 'thoughts'),
          links: countRows(ctx.ndb, 'links'),
          comments: countRows(ctx.ndb, 'comments'),
          attachments: countRows(ctx.ndb, 'attachments'),
          publications: countRows(ctx.ndb, 'publications'),
          shelves: countRows(ctx.ndb, 'shelves'),
        });
        assert.deepEqual(counts(restCtx), counts(mcpCtx), 'одинаковый набор сущностей в REST и MCP');
      } finally {
        await closeRestContext(restCtx);
        await closeRestContext(mcpCtx);
      }
    });

    it('c49bb874: повторный импорт идемпотентен; аудит-поля; основа не меняет дочерний слой; повтор в слой', async () => {
      const ctx = await buildRestContext();
      try {
        const { manifest, ids } = buildRichArchive();
        const archive = await zipManifest(manifest);
        const first = await commitRest(ctx, archive);
        assert.equal(first.status, 200, first.body);
        assert.equal((first.json.data as Json)['thoughts_created'], 2);

        const thoughtBefore = ctx.ndb
          .prepare('SELECT id, title, created_at, updated_at, created_by, updated_by FROM thoughts_v WHERE id = ?')
          .get(ids.thoughtA) as
          | { id: string; title: string; created_at: string; updated_at: string; created_by: string; updated_by: string }
          | undefined;
        assert.ok(thoughtBefore !== undefined, 'мысль A создана с UUID архива');
        const permanentBefore = ctx.ndb
          .prepare("SELECT id, body_md, updated_at FROM comments_v WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'permanent'")
          .get(ids.thoughtA) as { id: string; body_md: string; updated_at: string };
        const countSnapshot = (): Record<string, number> => ({
          thoughts: countRows(ctx.ndb, 'thoughts'),
          links: countRows(ctx.ndb, 'links'),
          comments: countRows(ctx.ndb, 'comments'),
          attachments: countRows(ctx.ndb, 'attachments'),
          publications: countRows(ctx.ndb, 'publications'),
          shelves: countRows(ctx.ndb, 'shelves'),
          synonyms: countRows(ctx.ndb, 'thought_synonyms'),
        });
        const countsAfterFirst = countSnapshot();

        // Дочерний слой: тень-правка мысли A через REST в сессии слоя; импорт
        // в основу её не трогает.
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: `Слой приёмки ${randomUUID().slice(0, 6)}`,
          createdBy: ctx.adminId,
        });
        const layerClient = `client-import-acceptance-c49bb874-${randomUUID().slice(0, 6)}`;
        await selectLayerRest(ctx, layer.id, layerClient);
        const layerHeaders = clientHeaders(layerClient);
        const layerEdit = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${ids.thoughtA}`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json', ...layerHeaders },
          payload: { title: 'Правка мысли A в дочернем слое' },
        });
        assert.equal(layerEdit.statusCode, 200, layerEdit.body.slice(0, 300));
        assert.equal(
          (layerEdit.json().meta?.['layer'] as Json | undefined)?.['id'],
          layer.id,
          'правка мысли в слое сессии: meta.layer = слой',
        );
        const layerSnap = layerSnapshot(ctx.ndb, layer.id);

        // План повтора: новых сущностей нет.
        const preview2 = await previewRest(ctx, archive);
        assert.equal(preview2.status, 200, preview2.body);
        const plan2 = preview2.json.data?.['plan'] as Json;
        for (const section of ['thoughts', 'links', 'comments', 'attachments', 'publications', 'shelves', 'thought_types', 'link_types', 'properties', 'type_properties']) {
          const entry = plan2[section] as Json;
          assert.equal(entry['create'], 0, `план повтора: ${section}.create = 0`);
        }
        assert.equal(((plan2['thoughts'] as Json)['create']), 0);
        assert.ok(((preview2.json.data?.['conflicts'] as unknown[]) ?? []).length > 0, 'конфликты повтора видны');

        // Повтор: идемпотентность по счётчикам и сущностям.
        const repeat = await commitRest(ctx, archive, ctx.homeId, {
          'client-request-id': randomUUID(),
        });
        assert.equal(repeat.status, 200, repeat.body);
        const summary2 = repeat.json.data ?? {};
        assert.equal(summary2['thoughts_created'], 0);
        assert.equal(summary2['links_created'], 0);
        assert.equal(summary2['chronological_comments_added'], 0);
        assert.equal(summary2['permanent_comments_updated'], 0);
        assert.equal(summary2['attachments_imported'], 0);
        assert.deepEqual(summary2['warnings'], [], 'повтор без ложных предупреждений о потерях');
        assert.deepEqual(countSnapshot(), countsAfterFirst, 'число сущностей не изменилось');

        const thoughtAfter = ctx.ndb
          .prepare('SELECT id, title, created_at, updated_at, created_by, updated_by FROM thoughts_v WHERE id = ?')
          .get(ids.thoughtA) as { id: string; title: string; created_at: string; updated_at: string; created_by: string; updated_by: string };
        assert.equal(thoughtAfter.created_at, thoughtBefore.created_at, 'created_at не меняется');
        assert.equal(thoughtAfter.created_by, thoughtBefore.created_by, 'created_by не меняется');
        assert.equal(thoughtAfter.title, thoughtBefore.title, 'заголовок без изменений');
        assert.ok(Date.parse(thoughtAfter.updated_at) >= Date.parse(thoughtBefore.updated_at), 'updated_at не откатывается');

        const permanentAfter = ctx.ndb
          .prepare('SELECT id, body_md, updated_at FROM comments_v WHERE id = ?')
          .get(ids.permanentId) as { id: string; body_md: string; updated_at: string };
        assert.equal(permanentAfter.body_md, permanentBefore.body_md, 'постоянник не задвоен');
        assert.equal(permanentAfter.updated_at, permanentBefore.updated_at, 'пропуск комментария не меняет updated_at');

        // Основа не тронула строки дочернего слоя; тень слоя осталась.
        assert.equal(layerSnapshot(ctx.ndb, layer.id), layerSnap, 'импорт в основу не меняет строки дочернего слоя');
        const layerThought = ctx.ndb
          .prepare('SELECT title FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(ids.thoughtA, layer.id) as { title: string } | undefined;
        assert.ok(layerThought !== undefined);
        assert.equal(layerThought.title, 'Правка мысли A в дочернем слое', 'тень слоя цела');

        // Повтор в слой после импорта в основу (через провод, REST в сессии
        // слоя): обновление в слое, основа не меняется.
        const baseBeforeLayerApply = baseSnapshot(ctx.ndb);
        const previewLayer = await previewRest(ctx, archive, layerHeaders);
        assert.equal(previewLayer.status, 200, previewLayer.body.slice(0, 300));
        assert.equal(
          (previewLayer.json.meta?.['layer'] as Json | undefined)?.['id'],
          layer.id,
          'превью в слое сессии: meta.layer = слой',
        );
        const planLayer = previewLayer.json.data?.['plan'] as Json;
        for (const section of ['thoughts', 'links', 'comments', 'attachments', 'publications', 'shelves', 'thought_types', 'link_types', 'properties', 'type_properties']) {
          assert.equal((planLayer[section] as Json)['create'], 0, `план в слое: ${section}.create = 0`);
        }
        assert.equal(baseSnapshot(ctx.ndb), baseBeforeLayerApply, 'превью в слое не меняет основу');
        const inLayer = await commitRest(ctx, archive, ctx.homeId, {
          ...layerHeaders,
          'client-request-id': randomUUID(),
        });
        assert.equal(inLayer.status, 200, inLayer.body.slice(0, 300));
        assert.equal(
          (inLayer.json.meta?.['layer'] as Json | undefined)?.['id'],
          layer.id,
          'commit в слое сессии: meta.layer = слой',
        );
        const layerSummary = inLayer.json.data as Json;
        assert.equal(layerSummary['thoughts_created'], 0, 'повтор в слой не создаёт новых мыслей');
        assert.equal(layerSummary['thoughts_updated'], 2, 'мысли обновляются в слое');
        assert.equal(baseSnapshot(ctx.ndb), baseBeforeLayerApply, 'импорт в слой не меняет основу');
        const layerThoughtAfter = ctx.ndb
          .prepare('SELECT title FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(ids.thoughtA, layer.id) as { title: string };
        assert.equal(layerThoughtAfter.title, thoughtBefore.title, 'слой получил заголовок архива');
        const baseThoughtAfter = getThought(ctx.ndb, ids.thoughtA);
        assert.equal(baseThoughtAfter?.title, thoughtBefore.title, 'основа не изменилась при импорте в слой');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('200fed63: конфликты — каскад ID → заголовок → синонимы → родители, неоднозначность, дубль заголовка, неактивные и корзина', async () => {
      const ctx = await buildRestContext();
      try {
        const byId = createThought(ctx.ndb, { title: 'Старое имя ID' }, ctx.adminId);
        const byTitle = createThought(ctx.ndb, { title: 'Целевой заголовок' }, ctx.adminId);
        const casSyn1 = createThought(
          ctx.ndb,
          { title: 'Каскад синонимов', synonyms: ['alpha', 'beta'] },
          ctx.adminId,
        );
        const casSyn2 = createThought(
          ctx.ndb,
          { title: 'Каскад синонимов', synonyms: ['gamma'] },
          ctx.adminId,
        );
        const p1 = createThought(ctx.ndb, { title: 'Родитель каскада 1' }, ctx.adminId);
        const p2 = createThought(ctx.ndb, { title: 'Родитель каскада 2' }, ctx.adminId);
        const casPar1 = createThought(ctx.ndb, { title: 'Каскад родителей' }, ctx.adminId);
        const casPar2 = createThought(ctx.ndb, { title: 'Каскад родителей' }, ctx.adminId);
        createLink(ctx.ndb, { source_id: p1.id, target_id: casPar1.id, type_id: null }, ctx.adminId);
        createLink(ctx.ndb, { source_id: p2.id, target_id: casPar2.id, type_id: null }, ctx.adminId);
        createThought(ctx.ndb, { title: 'Неоднозначный заголовок' }, ctx.adminId);
        createThought(ctx.ndb, { title: 'Неоднозначный заголовок' }, ctx.adminId);
        const dupReceiver = createThought(ctx.ndb, { title: 'Дубль заголовка архива' }, ctx.adminId);
        const inactive = createThought(
          ctx.ndb,
          { title: 'Неактивная цель', active: false },
          ctx.adminId,
        );
        const trashed = createThought(ctx.ndb, { title: 'Цель в корзине' }, ctx.adminId);
        updateThought(ctx.ndb, trashed.id, { marked_for_deletion: true }, undefined, ctx.adminId);

        const archiveByTitleId = randomUUID();
        const casSynArchiveId = randomUUID();
        const archParentId = randomUUID();
        const archChildId = randomUUID();
        const ambArchiveId = randomUUID();
        const dupFirstId = randomUUID();
        const dupSecondId = randomUUID();
        const inactiveArchiveId = randomUUID();
        const trashArchiveId = randomUUID();
        const newInactiveId = randomUUID();
        const archiveCreated = '2018-03-04T05:06:07.000Z';

        const manifest = minimalManifest({
          thoughts: [
            makeThought(byId.id, 'Новое имя ID'),
            makeThought(archiveByTitleId, '  целевой ЗАГОЛОВОК  ', { icon: '✨' }),
            makeThought(casSynArchiveId, 'Каскад синонимов'),
            makeThought(archParentId, 'Родитель каскада 1'),
            makeThought(archChildId, 'Каскад родителей'),
            makeThought(ambArchiveId, '  неоднозначный ЗАГОЛОВОК  ', {
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
            }),
            makeThought(dupFirstId, '  дубль заголовка АРХИВА  '),
            makeThought(dupSecondId, 'Дубль заголовка архива', {
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
            }),
            makeThought(inactiveArchiveId, 'Неактивная цель', { active: true }),
            makeThought(trashArchiveId, 'Цель в корзине', { marked_for_deletion: false }),
            makeThought(newInactiveId, 'Новая неактивная в корзине', {
              active: false,
              marked_for_deletion: true,
              marked_for_deletion_at: '2018-03-05T00:00:00.000Z',
              marked_for_deletion_by: 'archive-user',
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
            }),
          ],
          thought_synonyms: [
            makeSynonym(archiveByTitleId, 'новый синоним'),
            makeSynonym(casSynArchiveId, 'alpha'),
            makeSynonym(casSynArchiveId, 'beta'),
            makeSynonym(casSynArchiveId, 'delta'),
            makeSynonym(archChildId, 'parent-match'),
          ],
          links: [makeLink(randomUUID(), archParentId, archChildId)],
        });
        const archive = await zipManifest(manifest);

        // Превью: конфликты и предупреждения видны до записи, ничего не пишется.
        const snapshotBefore = baseSnapshot(ctx.ndb);
        const preview = await previewRest(ctx, archive);
        assert.equal(preview.status, 200, preview.body);
        const previewData = preview.json.data ?? {};
        const conflicts = previewData['conflicts'] as Array<{
          kind: string;
          id: string;
          existing_id: string;
        }>;
        assert.ok(
          conflicts.some((c) => c.kind === 'duplicate_id' && c.id === byId.id && c.existing_id === byId.id),
          'конфликт duplicate_id для мысли с тем же UUID',
        );
        assert.ok(
          conflicts.some(
            (c) => c.kind === 'duplicate_title' && c.id === archiveByTitleId && c.existing_id === byTitle.id,
          ),
          'конфликт duplicate_title для совпадения заголовка',
        );
        const previewWarnings = previewData['warnings'] as unknown[];
        assertWarningsShape(previewWarnings);
        assert.equal(baseSnapshot(ctx.ndb), snapshotBefore, 'preview конфликтов ничего не пишет');
        const warningsText = JSON.stringify(previewWarnings);
        for (const code of [
          'title_match_ambiguous',
          'duplicate_title_in_archive',
          'property_value_conflict',
        ]) {
          assert.ok(warningsText.includes(code), `preview: предупреждение ${code}`);
        }

        const commit = await commitRest(ctx, archive);
        assert.equal(commit.status, 200, commit.body);
        const summary = commit.json.data ?? {};
        assert.deepEqual(summary['warnings'], previewWarnings, 'warnings commit = preview');
        assertWarningsShape(summary['warnings'] as unknown[]);

        const found = (warnings: unknown[], code: string, entityId?: string): Json | undefined =>
          (warnings as Json[]).find(
            (w) => w['code'] === code && (entityId === undefined || w['entity_id'] === entityId),
          );

        // 1. Совпадение по ID — существующая мысль обновлена, UUID сохранён.
        const byIdAfter = getThought(ctx.ndb, byId.id);
        assert.ok(byIdAfter !== null);
        assert.equal(byIdAfter.title, 'Новое имя ID');

        // 2. Совпадение по заголовку: один кандидат — обновление, заголовок и
        //    тип приёмника сохранены, прочие поля (иконка) из архива (Q5).
        const byTitleAfter = getThought(ctx.ndb, byTitle.id);
        assert.ok(byTitleAfter !== null);
        assert.equal(byTitleAfter.title, 'Целевой заголовок', 'Q5: название приёмника сохранено');
        assert.equal(byTitleAfter.icon, '✨', 'Q5: иконка из архива');
        assert.equal(getThought(ctx.ndb, archiveByTitleId), null, 'новый UUID не создан');

        // 3. Каскад синонимов (множества нормализованных строк, Q2/Q4).
        assert.equal(getThought(ctx.ndb, casSynArchiveId), null, 'каскад синонимов: дубль не создан');
        const synRows = (thoughtId: string): string[] =>
          (
            ctx.ndb
              .prepare('SELECT synonym FROM thought_synonyms_v WHERE thought_id = ? ORDER BY synonym')
              .all(thoughtId) as Array<{ synonym: string }>
          ).map((r) => r.synonym);
        assert.deepEqual(synRows(casSyn1.id), ['alpha', 'beta', 'delta'], 'синонимы объединены');
        assert.deepEqual(synRows(casSyn2.id), ['gamma'], 'несовместимый кандидат не тронут');

        // 4. Каскад структурных родителей (Q4).
        assert.equal(getThought(ctx.ndb, archChildId), null, 'каскад родителей: дубль не создан');
        assert.ok(synRows(casPar1.id).includes('parent-match'), 'совпавший по родителям обновлён');
        assert.equal(synRows(casPar2.id).includes('parent-match'), false, 'другой родитель не совпал');

        // 5. Неоднозначность — новая мысль с UUID архива и предупреждение.
        const ambWarning = found(previewWarnings, 'title_match_ambiguous', ambArchiveId);
        assert.ok(ambWarning !== undefined, 'title_match_ambiguous с адресом мысли');
        assert.equal(ambWarning?.['entity_type'], 'thought');
        const ambRow = getThought(ctx.ndb, ambArchiveId);
        assert.ok(ambRow !== null);
        assert.equal(ambRow.created_at, archiveCreated, 'Q6: created_at новой из архива');

        // 6. Дубль заголовка в архиве: первая сопоставлена, вторая — новая с UUID.
        assert.ok(found(previewWarnings, 'duplicate_title_in_archive', dupSecondId) !== undefined);
        assert.equal(getThought(ctx.ndb, dupFirstId), null, 'первая мысль сопоставлена приёмнику');
        assert.ok(getThought(ctx.ndb, dupSecondId) !== null, 'вторая создана с UUID архива');
        const dupCount = (
          ctx.ndb
            .prepare('SELECT COUNT(*) AS n FROM thoughts_v WHERE title_norm = ?')
            .get(normalizeTitle('Дубль заголовка архива')) as { n: number }
        ).n;
        assert.equal(dupCount, 2, 'ровно две мысли с заголовком (приёмник + вторая из архива)');
        assert.ok(getThought(ctx.ndb, dupReceiver.id) !== null);

        // 7. Неактивные и корзина участвуют; флаги приёмника сохранены (Q14).
        const inactiveAfter = getThought(ctx.ndb, inactive.id);
        assert.ok(inactiveAfter !== null);
        assert.equal(inactiveAfter.active, false, 'флаг активности приёмника сохранён');
        assert.equal(getThought(ctx.ndb, inactiveArchiveId), null, 'новая мысль не создана поверх неактивной');
        const activeWarning = found(previewWarnings, 'property_value_conflict', inactive.id);
        assert.ok(activeWarning !== undefined);
        assert.equal((activeWarning?.['details'] as Json)['property'], 'active');

        const trashedAfter = getThought(ctx.ndb, trashed.id);
        assert.ok(trashedAfter !== null);
        assert.equal(trashedAfter.marked_for_deletion, true, 'корзина приёмника сохранена');
        const trashWarning = found(previewWarnings, 'property_value_conflict', trashed.id);
        assert.ok(trashWarning !== undefined);
        assert.equal((trashWarning?.['details'] as Json)['property'], 'marked_for_deletion');

        const newInactive = getThought(ctx.ndb, newInactiveId);
        assert.ok(newInactive !== null);
        assert.equal(newInactive.active, false, 'у новой флаги из архива');
        assert.equal(newInactive.marked_for_deletion, true);
        assert.equal(newInactive.created_at, archiveCreated);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('382a56fd: отказ и откат — битый zip, невалидный манифест, сбой в середине транзакции; файлы, события, журнал; восстановление', async () => {
      const ctx = await buildRestContext({ config: MCP_ENABLED });
      try {
        const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
        mkdirSync(attachDir, { recursive: true });
        writeFileSync(path.join(attachDir, 'foreign-keep.txt'), 'foreign');

        const thoughtId = randomUUID();
        const attId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(thoughtId, 'Откат и восстановление приёмки')],
          attachments: [
            makeAttachment('thought', thoughtId, attId, 'file', {
              file_path: 'cover.txt',
              file_size: 5,
              mime_type: 'text/plain',
              title: 'обложка',
            }),
          ],
        });
        const archive = await zipManifest(manifest, [
          { name: 'attachments/cover.txt', data: Buffer.from('hello') },
        ]);
        const wire = await mcpInit(ctx);

        const assertUntouched = (label: string, snap: string, seq: number, act: number): void => {
          assert.equal(baseSnapshot(ctx.ndb), snap, `${label}: сеть не изменилась`);
          assert.equal(eventSeq(ctx), seq, `${label}: событий нет`);
          assert.equal(activityCount(ctx.ndb), act, `${label}: журнал не пополнен`);
          assert.deepEqual(readdirSync(attachDir).sort(), ['foreign-keep.txt'], `${label}: файлов не добавлено`);
        };

        // 1. Битый zip — 422 VALIDATION_ERROR details.reason=invalid_zip, без
        //    сырых текстов yauzl; то же в MCP; ничего не записано.
        const snap0 = baseSnapshot(ctx.ndb);
        const seq0 = eventSeq(ctx);
        const act0 = activityCount(ctx.ndb);
        const broken = Buffer.from('not a zip archive at all');
        const brokenB64 = broken.toString('base64');
        for (const res of [
          await previewRest(ctx, broken),
          await commitRest(ctx, broken),
        ]) {
          assert.equal(res.status, 422, res.body.slice(0, 300));
          assert.equal(res.json.error?.['code'], 'VALIDATION_ERROR');
          assert.equal((res.json.error?.['details'] as Json | undefined)?.['reason'], 'invalid_zip');
          assert.equal(res.body.includes('End of central directory'), false, 'сырой yauzl не на проводе');
          assert.equal(res.body.includes('SQLITE'), false, 'SQLite не на проводе');
        }
        for (const confirm of [false, true]) {
          const reply = await opsAction(
            ctx,
            wire,
            ctx.adminKey,
            confirm ? 'import.subgraph' : 'import.dry_run',
            { network_id: ctx.networkId, source: { kind: 'etnx_base64', content_base64: brokenB64 } },
            confirm,
          );
          assert.equal(reply.isError, true, 'MCP: битый zip — доменная ошибка');
          assert.ok(reply.text.includes('VALIDATION_ERROR'), reply.text.slice(0, 200));
          assert.ok(reply.text.includes('invalid_zip'), reply.text.slice(0, 300));
          assert.equal(reply.text.includes('End of central directory'), false);
        }
        assertUntouched('битый zip', snap0, seq0, act0);

        // 2. Невалидный JSON манифеста — 422 details.reason=invalid_manifest,
        //    details.field="manifest.json"; то же в MCP.
        const invalidManifest = await zipManifest('{not-json');
        const invPreview = await previewRest(ctx, invalidManifest);
        assert.equal(invPreview.status, 422, invPreview.body.slice(0, 300));
        assert.equal(invPreview.json.error?.['code'], 'VALIDATION_ERROR');
        assert.equal((invPreview.json.error?.['details'] as Json | undefined)?.['reason'], 'invalid_manifest');
        assert.equal((invPreview.json.error?.['details'] as Json | undefined)?.['field'], 'manifest.json');
        const invCommit = await commitRest(ctx, invalidManifest);
        assert.equal(invCommit.status, 422, invCommit.body.slice(0, 300));
        assert.equal((invCommit.json.error?.['details'] as Json | undefined)?.['reason'], 'invalid_manifest');
        const invMcp = await opsAction(ctx, wire, ctx.adminKey, 'import.dry_run', {
          network_id: ctx.networkId,
          source: { kind: 'etnx_base64', content_base64: invalidManifest.toString('base64') },
        });
        assert.equal(invMcp.isError, true);
        assert.ok(invMcp.text.includes('invalid_manifest'), invMcp.text.slice(0, 300));
        assertUntouched('невалидный манифест', snap0, seq0, act0);

        // 3. Сбой в середине транзакции после записи файла вложения: триггер
        //    на позднем шаге (привязка корня к родителю). REST — INTERNAL с
        //    общим текстом, без внутреннего текста; откат всех таблиц и файлов;
        //    то же в MCP; затем исправленный вход проходит.
        ctx.ndb.exec(
          `CREATE TRIGGER inject_late_import_failure
             BEFORE INSERT ON links
             WHEN NEW.source_id = '${ctx.homeId}'
             BEGIN SELECT RAISE(ABORT, 'injected-late-import-failure'); END`,
        );
        try {
          const failedCommit = await commitRest(ctx, archive);
          assert.equal(failedCommit.status, 500, failedCommit.body.slice(0, 400));
          assert.equal(failedCommit.json.error?.['code'], 'INTERNAL');
          assert.equal(failedCommit.json.error?.['message'], 'Failed to apply the .etnx archive.');
          assert.equal(failedCommit.body.includes('injected-late-import-failure'), false, 'внутренний текст только в журнале');
          assert.equal(failedCommit.body.includes('SQLITE'), false);
          assertUntouched('сбой в середине (REST)', snap0, seq0, act0);

          const failedMcp = await opsAction(
            ctx,
            wire,
            ctx.adminKey,
            'import.subgraph',
            { network_id: ctx.networkId, source: { kind: 'etnx_base64', content_base64: archive.toString('base64') } },
            true,
          );
          assert.equal(failedMcp.isError, true);
          assert.ok(failedMcp.text.includes('INTERNAL'), failedMcp.text.slice(0, 200));
          assert.equal(failedMcp.text.includes('injected-late-import-failure'), false);
          assertUntouched('сбой в середине (MCP)', snap0, seq0, act0);
        } finally {
          ctx.ndb.exec('DROP TRIGGER inject_late_import_failure');
        }

        // Исправленный вход (причина устранена) — импорт проходит.
        const fixed = await commitRest(ctx, archive);
        assert.equal(fixed.status, 200, fixed.body);
        assert.equal((fixed.json.data as Json)['thoughts_created'], 1);
        assert.equal((fixed.json.data as Json)['attachments_imported'], 1);
        assert.ok(getThought(ctx.ndb, thoughtId) !== null, 'мысль создана после устранения причины');
        const attRow = ctx.ndb
          .prepare('SELECT file_path FROM attachments_v WHERE id = ?')
          .get(attId) as { file_path: string } | undefined;
        assert.ok(attRow !== undefined, 'строка вложения создана');
        assert.ok(existsSync(attRow.file_path), 'файл вложения на месте');
        assert.ok(readdirSync(attachDir).includes('foreign-keep.txt'), 'чужой файл не тронут');
        assert.ok(eventSeq(ctx) > seq0, 'после успеха события появились');
        assert.ok(activityCount(ctx.ndb) > act0, 'после успеха журнал пополнен');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('0655af76: права и границы — 401/403, MCP-ключ без доступа, NOT_FOUND родителя, неактивный/корзина родитель, zip-slip, границы формата', async () => {
      const ctx = await buildRestContext({ config: MCP_ENABLED });
      try {
        const { manifest: simpleManifest } = buildRichArchive();
        const simpleArchive = await zipManifest(simpleManifest);
        const wire = await mcpInit(ctx);
        const plain = createPlainUser(ctx);
        const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');

        // 1. Без аутентификации — отказ; не участник сети — 403 FORBIDDEN.
        for (const [method, url] of [
          ['POST', `/api/v1/networks/${ctx.networkId}/import/preview`],
          ['POST', `/api/v1/networks/${ctx.networkId}/import/commit`],
        ] as const) {
          const noAuth = await ctx.app.inject({
            method,
            url,
            headers: { 'content-type': 'application/json' },
            payload: { archive_b64: simpleArchive.toString('base64'), parent_thought_id: ctx.homeId },
          });
          assert.equal(noAuth.statusCode, 401, `${method} ${url}: без аутентификации 401`);
          const foreign = await ctx.app.inject({
            method,
            url,
            headers: { authorization: `Bearer ${plain.key}`, 'content-type': 'application/json' },
            payload: { archive_b64: simpleArchive.toString('base64'), parent_thought_id: ctx.homeId },
          });
          assert.equal(foreign.statusCode, 403, `${method} ${url}: не участник 403`);
          assert.equal((foreign.json() as { error?: { code?: string } }).error?.code, 'FORBIDDEN');
        }

        // MCP-ключ без доступа к сети — FORBIDDEN/NOT_FOUND на обоих действиях.
        const plainWire = await mcpInit(ctx, plain.key);
        for (const confirm of [false, true]) {
          const reply = await opsAction(
            ctx,
            plainWire,
            plain.key,
            confirm ? 'import.subgraph' : 'import.dry_run',
            {
              network_id: ctx.networkId,
              source: { kind: 'etnx_base64', content_base64: simpleArchive.toString('base64') },
            },
            confirm,
          );
          assert.equal(reply.isError, true, 'MCP без доступа — ошибка');
          assert.match(reply.text, /FORBIDDEN|NOT_FOUND/, reply.text.slice(0, 300));
        }

        const snap0 = baseSnapshot(ctx.ndb);
        const seq0 = eventSeq(ctx);
        const act0 = activityCount(ctx.ndb);
        const assertUntouched = (label: string): void => {
          assert.equal(baseSnapshot(ctx.ndb), snap0, `${label}: сеть не изменилась`);
          assert.equal(eventSeq(ctx), seq0, `${label}: событий нет`);
          assert.equal(activityCount(ctx.ndb), act0, `${label}: журнал не пополнен`);
        };
        assertUntouched('права');

        // 2. parent_thought_id не найден — NOT_FOUND до транзакции для REST и MCP.
        const missingParent = randomUUID();
        const missingRest = await commitRest(ctx, simpleArchive, missingParent);
        assert.equal(missingRest.json.error?.['code'], 'NOT_FOUND', missingRest.body.slice(0, 300));
        assertUntouched('REST: отсутствующий родитель');
        const missingMcp = await opsAction(
          ctx,
          wire,
          ctx.adminKey,
          'import.subgraph',
          {
            network_id: ctx.networkId,
            source: { kind: 'etnx_base64', content_base64: simpleArchive.toString('base64') },
            parent_thought_id: missingParent,
          },
          true,
        );
        assert.equal(missingMcp.isError, true);
        assert.match(missingMcp.text, /NOT_FOUND/, missingMcp.text.slice(0, 300));
        assertUntouched('MCP: отсутствующий родитель');

        // 3. Родитель существующий, но неактивный или в корзине, — импорт
        //    проходит (Q19 б): без специальной проверки.
        const inactiveParent = createThought(
          ctx.ndb,
          { title: 'Неактивный родитель приёмки', active: false },
          ctx.adminId,
        );
        const trashedParent = createThought(ctx.ndb, { title: 'Родитель приёмки в корзине' }, ctx.adminId);
        updateThought(ctx.ndb, trashedParent.id, { marked_for_deletion: true }, undefined, ctx.adminId);

        for (const parent of [inactiveParent, trashedParent]) {
          const thoughtId = randomUUID();
          const manifest = minimalManifest({
            thoughts: [makeThought(thoughtId, `Корень под ${parent.title}`)],
          });
          const archive = await zipManifest(manifest);
          const commit = await commitRest(ctx, archive, parent.id);
          assert.equal(commit.status, 200, `родитель ${parent.id}: ${commit.body.slice(0, 300)}`);
          assert.equal((commit.json.data as Json)['thoughts_created'], 1);
          const rootLink = ctx.ndb
            .prepare('SELECT 1 FROM links WHERE source_id = ? AND target_id = ? AND active = 1 AND marked_for_deletion = 0')
            .get(parent.id, thoughtId);
          assert.ok(rootLink !== undefined, 'корень прикреплён к неактивному/в корзине родителю');
        }
        const inactiveMcpThought = randomUUID();
        const inactiveMcpArchive = await zipManifest(
          minimalManifest({
            thoughts: [makeThought(inactiveMcpThought, 'Корень MCP под неактивным родителем')],
          }),
        );
        const inactiveMcp = await opsAction(
          ctx,
          wire,
          ctx.adminKey,
          'import.subgraph',
          {
            network_id: ctx.networkId,
            source: { kind: 'etnx_base64', content_base64: inactiveMcpArchive.toString('base64') },
            parent_thought_id: inactiveParent.id,
          },
          true,
        );
        assert.equal(inactiveMcp.isError, false, inactiveMcp.text.slice(0, 300));
        assert.ok(
          ctx.ndb
            .prepare('SELECT 1 FROM links WHERE source_id = ? AND target_id = ? AND active = 1 AND marked_for_deletion = 0')
            .get(inactiveParent.id, inactiveMcpThought) !== undefined,
          'MCP: корень прикреплён к неактивному родителю',
        );

        // 4. Zip-slip: путь с `..` отвергается, файл за пределы каталога не пишется.
        const evilThought = randomUUID();
        const evilManifest = minimalManifest({
          thoughts: [makeThought(evilThought, 'Zip-slip приёмки')],
          attachments: [
            makeAttachment('thought', evilThought, randomUUID(), 'file', {
              file_path: '../evil.bin',
              file_size: 1,
            }),
          ],
        });
        const evilArchive = await zipManifest(evilManifest, [
          { name: 'attachments/../evil.bin', data: Buffer.from('x') },
        ]);
        const evilDirSnapshot = existsSync(attachDir) ? readdirSync(attachDir).sort() : [];
        const seqEvil = eventSeq(ctx);
        const evilRes = await previewRest(ctx, evilArchive);
        assert.equal(evilRes.status, 422, evilRes.body.slice(0, 300));
        assert.equal(evilRes.body.includes('End of central directory'), false);
        assert.equal(
          existsSync(path.resolve(attachDir, '../evil.bin')),
          false,
          'zip-slip: файл за пределами каталога вложений не появился',
        );
        assert.deepEqual(
          existsSync(attachDir) ? readdirSync(attachDir).sort() : [],
          evilDirSnapshot,
          'zip-slip: каталог вложений не изменился',
        );
        assert.equal(eventSeq(ctx), seqEvil, 'zip-slip: событий нет');

        // 5. Границы формата: переопределения, вложение без бинарника,
        //    вложение при ребре, хронология у связи и смешанная запись.
        const t1 = randomUUID();
        const t2 = randomUUID();
        const linkTypeId = randomUUID();
        const linkId = randomUUID();
        const attUrlId = randomUUID();
        const attMissingId = randomUUID();
        const attLinkId = randomUUID();
        const permId = randomUUID();
        const mixedId = randomUUID();
        const linkChronoId = randomUUID();
        const boundaryRaw = {
          ...minimalManifest({
            link_types: [
              makeLinkType(linkTypeId, 'Связь приёмки включает', 'Связь приёмки входит'),
            ],
            thoughts: [makeThought(t1, 'Границы T1'), makeThought(t2, 'Границы T2')],
            links: [makeLink(linkId, t1, t2, linkTypeId)],
            comments: [
              makeComment('thought', t1, permId, 'permanent', 'постоянник границ'),
              makeComment('thought', t1, mixedId, 'chronological', 'смешанная запись', {
                targets: [
                  { owner_type: 'thought', owner_id: t1 },
                  { owner_type: 'link', owner_id: linkId },
                ],
              }),
              makeComment('link', linkId, linkChronoId, 'chronological', 'запись у связи'),
            ],
            attachments: [
              makeAttachment('thought', t1, attUrlId, 'url', {
                url: 'https://example.com/boundary-att',
                title: 'ссылочное вложение',
              }),
              makeAttachment('thought', t1, attMissingId, 'file', {
                file_path: 'missing.bin',
                file_size: 3,
              }),
              makeAttachment('link', linkId, attLinkId, 'url', {
                url: 'https://example.com/boundary-link-att',
                title: 'вложение связи',
              }),
            ],
          }),
          type_property_overrides: [{ type_id: randomUUID(), property_id: randomUUID() }],
        };
        const boundaryArchive = await zipManifest(boundaryRaw);

        const boundaryPreview = await previewRest(ctx, boundaryArchive);
        assert.equal(boundaryPreview.status, 200, boundaryPreview.body.slice(0, 300));
        const boundaryPlan = boundaryPreview.json.data?.['plan'] as Json;
        assert.deepEqual(boundaryPlan['attachments'], { create: 1, skip: 2 }, 'план вложений границ');
        const previewWarningsBoundary = boundaryPreview.json.data?.['warnings'] as Json[];
        assertWarningsShape(previewWarningsBoundary);
        const warnCodes = previewWarningsBoundary.map((w) => w['code']);
        for (const code of [
          'type_property_overrides_skipped',
          'attachment_without_binary_skipped',
          'link_attachment_skipped',
          'chronology_link_target_skipped',
        ]) {
          assert.ok(warnCodes.includes(code), `предупреждение ${code} в preview`);
        }
        assert.ok(
          previewWarningsBoundary.some(
            (w) => w['code'] === 'link_attachment_skipped' && w['entity_id'] === attLinkId,
          ),
          'link_attachment_skipped адресует вложение связи',
        );
        assert.ok(
          previewWarningsBoundary.some(
            (w) =>
              w['code'] === 'chronology_link_target_skipped' &&
              w['entity_type'] === 'comment' &&
              w['entity_id'] === linkChronoId &&
              (w['details'] as Json)['link_id'] === linkId,
          ),
          'chronology_link_target_skipped адресует запись и связь',
        );
        assert.equal(
          previewWarningsBoundary.some((w) => w['entity_id'] === mixedId),
          false,
          'смешанная запись не даёт элемент warnings[] (Q11: пометка в тексте)',
        );

        const boundaryCommit = await commitRest(ctx, boundaryArchive);
        assert.equal(boundaryCommit.status, 200, boundaryCommit.body.slice(0, 300));
        const boundarySummary = boundaryCommit.json.data as Json;
        assert.deepEqual(boundarySummary['warnings'], previewWarningsBoundary, 'границы: warnings = план');
        assert.equal(boundarySummary['chronological_comments_added'], 1, 'смешанная запись перенесена');
        assert.equal(boundarySummary['chronological_comments_skipped'], 1, 'запись у связи пропущена');
        assert.equal(boundarySummary['chronological_link_targets_skipped'], 1, 'цель-связь отброшена');
        assert.equal(boundarySummary['attachments_imported'], 1);
        assert.equal(boundarySummary['attachments_skipped'], 2);

        const mixedRow = ctx.ndb
          .prepare("SELECT body_md FROM comments_v WHERE id = ? AND kind = 'chronological'")
          .get(mixedId) as { body_md: string } | undefined;
        assert.ok(mixedRow !== undefined, 'смешанная запись импортирована');
        assert.ok(
          mixedRow.body_md.startsWith(`Пропущено при импорте: цель-связь «`),
          `Q11: пометка в начале текста: ${JSON.stringify(mixedRow.body_md)}`,
        );
        assert.ok(mixedRow.body_md.includes(`\`${linkId}\``), 'Q11: ID пропущенной связи в пометке');
        assert.ok(mixedRow.body_md.includes('«Связь приёмки'), 'Q11: имя пропущенной связи в пометке');
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM comments_v WHERE id = ?').get(linkChronoId),
          undefined,
          'запись с первичным владельцем-связью не создана',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 FROM comments_v WHERE id = ?').get(permId) !== undefined,
          'постоянник мысли создан',
        );
        assert.ok(
          ctx.ndb.prepare('SELECT 1 FROM attachments_v WHERE id = ?').get(attUrlId) !== undefined,
          'URL-вложение мысли создано',
        );
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM attachments_v WHERE id = ?').get(attLinkId),
          undefined,
          'вложение связи не создано',
        );
        assert.equal(
          ctx.ndb.prepare('SELECT 1 FROM attachments_v WHERE id = ?').get(attMissingId),
          undefined,
          'вложение без бинарника не создано',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('6224c728: большой .etnx — ~2 МиБ и ~12 МиБ через REST и MCP etnx_file, лимит тела /mcp 10 МиБ, лимит 50 МиБ, повтор', async () => {
      /** Архив с одним файловым вложением заданного размера (несжимаемые байты). */
      const buildBlobArchive = async (
        bytes: number,
        title: string,
      ): Promise<{ archive: Buffer; thoughtId: string; attId: string }> => {
        const thoughtId = randomUUID();
        const attId = randomUUID();
        const rel = 'blob.bin';
        const manifest = minimalManifest({
          thoughts: [makeThought(thoughtId, title)],
          attachments: [
            makeAttachment('thought', thoughtId, attId, 'file', {
              file_path: rel,
              file_size: bytes,
              mime_type: 'application/octet-stream',
              title: 'blob',
            }),
          ],
        });
        const archive = await zipManifest(manifest, [
          { name: `attachments/${rel}`, data: randomBytes(bytes) },
        ]);
        return { archive, thoughtId, attId };
      };

      const restCtx = await buildRestContext();
      const mcpCtx = await buildRestContext({ config: MCP_ENABLED });
      try {
        // ~2 МиБ: REST preview и commit проходят.
        const small = await buildBlobArchive(2 * 1024 * 1024, 'Большой архив 2 МиБ');
        assert.ok(small.archive.length > 2 * 1024 * 1024, `архив ~2 МиБ (факт ${small.archive.length})`);
        const smallPreview = await previewRest(restCtx, small.archive);
        assert.equal(smallPreview.status, 200, smallPreview.body.slice(0, 300));
        const smallCommit = await commitRest(restCtx, small.archive);
        assert.equal(smallCommit.status, 200, smallCommit.body.slice(0, 300));
        assert.equal((smallCommit.json.data as Json)['thoughts_created'], 1);
        assert.equal((smallCommit.json.data as Json)['attachments_imported'], 1);

        // ~12 МиБ: REST preview и commit проходят; замер времени и памяти.
        const large = await buildBlobArchive(12 * 1024 * 1024, 'Большой архив 12 МиБ');
        assert.ok(large.archive.length > 10 * 1024 * 1024, `архив ~12 МиБ (факт ${large.archive.length})`);
        const memBefore = process.memoryUsage().heapUsed;
        const t0 = Date.now();
        const largePreview = await previewRest(restCtx, large.archive);
        assert.equal(largePreview.status, 200, largePreview.body.slice(0, 300));
        const largeCommit = await commitRest(restCtx, large.archive);
        const elapsedREST = Date.now() - t0;
        assert.equal(largeCommit.status, 200, largeCommit.body.slice(0, 300));
        assert.equal((largeCommit.json.data as Json)['thoughts_created'], 1);
        assert.equal((largeCommit.json.data as Json)['attachments_imported'], 1);
        assert.ok(elapsedREST < 120_000, `REST ~12 МиБ уложился в разумное время (${elapsedREST} мс)`);
        const memDeltaMiB = Math.round(((process.memoryUsage().heapUsed - memBefore) / (1024 * 1024)) * 10) / 10;
        console.log(
          `# 6224c728 perf: REST ~2 МиБ + ~12 МиБ (preview+commit) ${elapsedREST} мс, heap delta ${memDeltaMiB} МиБ, zip ${large.archive.length} Б`,
        );

        // Повтор того же крупного архива через REST идемпотентен.
        const countsBefore = {
          thoughts: countRows(restCtx.ndb, 'thoughts'),
          attachments: countRows(restCtx.ndb, 'attachments'),
        };
        const largeRepeat = await commitRest(restCtx, large.archive, restCtx.homeId, {
          'client-request-id': randomUUID(),
        });
        assert.equal(largeRepeat.status, 200, largeRepeat.body.slice(0, 300));
        assert.equal((largeRepeat.json.data as Json)['thoughts_created'], 0, 'повтор: новых мыслей нет');
        assert.equal((largeRepeat.json.data as Json)['attachments_imported'], 0, 'повтор: вложений не добавлено');
        assert.equal((largeRepeat.json.data as Json)['attachments_skipped'], 1, 'повтор: вложение пропущено');
        assert.deepEqual(
          {
            thoughts: countRows(restCtx.ndb, 'thoughts'),
            attachments: countRows(restCtx.ndb, 'attachments'),
          },
          countsBefore,
          'повтор крупного архива не создаёт сущностей',
        );

        // MCP через провод: etnx_base64 больше 10 МиБ тела POST /mcp —
        // транспортная ошибка (413 VALIDATION_ERROR) на обоих действиях.
        const wire = await mcpInit(mcpCtx);
        const bigB64 = {
          network_id: mcpCtx.networkId,
          source: { kind: 'etnx_base64', content_base64: large.archive.toString('base64') },
        };
        for (const [action, confirm] of [
          ['import.dry_run', false],
          ['import.subgraph', true],
        ] as const) {
          const payload = JSON.stringify({
            jsonrpc: '2.0',
            id: 99,
            method: 'tools/call',
            params: {
              name: 'etn.ops',
              arguments: { action, params: bigB64, ...(confirm ? { confirm: true } : {}) },
            },
          });
          assert.ok(Buffer.byteLength(payload) > 10 * 1024 * 1024, `тело > 10 МиБ для ${action}`);
          const res = await mcpCtx.app.inject({
            method: 'POST',
            url: '/mcp',
            headers: {
              authorization: `Bearer ${mcpCtx.adminKey}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-session-id': wire.sessionId,
            },
            payload: Buffer.from(payload),
          });
          assert.equal(res.statusCode, 413, `${action}: 413 на тело > 10 МиБ (${res.body.slice(0, 200)})`);
          const err = (res.json() as { error?: { code?: string; message?: string; request_id?: string } }).error;
          assert.equal(err?.code, 'VALIDATION_ERROR');
          assert.match(err?.message ?? '', /10 MiB limit/);
          assert.equal(typeof err?.request_id, 'string');
        }

        // Тот же ~12 МиБ архив через etnx_file (внутри <dataDir>/imports):
        // dry_run и import.subgraph принимают его (одинаковый лимит).
        const importsDir = path.join(mcpCtx.dataDir, 'imports');
        mkdirSync(importsDir, { recursive: true });
        const filePath = path.join(importsDir, 'large-acceptance.etnx');
        writeFileSync(filePath, large.archive);
        const fileSource = { kind: 'etnx_file', path: filePath };
        const mcpDry = parseToolJson(
          await opsAction(mcpCtx, wire, mcpCtx.adminKey, 'import.dry_run', {
            network_id: mcpCtx.networkId,
            source: fileSource,
          }),
        );
        assert.equal(((mcpDry['plan'] as Json)['thoughts'] as Json)['create'], 1, 'etnx_file dry_run: план');
        const mcpT0 = Date.now();
        const mcpApplied = parseToolJson(
          await opsAction(
            mcpCtx,
            wire,
            mcpCtx.adminKey,
            'import.subgraph',
            { network_id: mcpCtx.networkId, source: fileSource },
            true,
          ),
        );
        const elapsedMCP = Date.now() - mcpT0;
        const mcpImported = mcpApplied['imported'] as Json;
        assert.equal(mcpImported['thoughts_created'], 1, 'etnx_file: мысль создана');
        assert.equal(mcpImported['attachments_imported'], 1, 'etnx_file: вложение импортировано');
        assert.ok(elapsedMCP < 120_000, `MCP ~12 МиБ через etnx_file уложился в разумное время (${elapsedMCP} мс)`);
        console.log(
          `# 6224c728 perf: MCP import.subgraph ~12 МиБ via etnx_file ${elapsedMCP} мс`,
        );
        const mcpDry2 = parseToolJson(
          await opsAction(mcpCtx, wire, mcpCtx.adminKey, 'import.dry_run', {
            network_id: mcpCtx.networkId,
            source: fileSource,
          }),
        );
        assert.equal(
          ((mcpDry2['plan'] as Json)['thoughts'] as Json)['create'],
          0,
          'повтор dry_run: новых мыслей нет',
        );

        // Архив больше 50 МиБ через etnx_file — VALIDATION_ERROR с limit на
        // обоих действиях (одинаковый лимит dry_run/subgraph).
        const overPath = path.join(importsDir, 'over-limit.etnx');
        writeFileSync(overPath, Buffer.alloc(ETNX_MAX_BYTES + 1, 0x41));
        for (const [action, confirm] of [
          ['import.dry_run', false],
          ['import.subgraph', true],
        ] as const) {
          const over = await opsAction(
            mcpCtx,
            wire,
            mcpCtx.adminKey,
            action,
            { network_id: mcpCtx.networkId, source: { kind: 'etnx_file', path: overPath } },
            confirm,
          );
          assert.equal(over.isError, true, `${action}: архив > 50 МиБ отвергнут`);
          assert.ok(over.text.includes('VALIDATION_ERROR'), over.text.slice(0, 200));
          assert.ok(over.text.includes(String(ETNX_MAX_BYTES)), `${action}: details.limit на проводе`);
        }
        assert.equal(
          countPhysical(mcpCtx.ndb, 'attachments'),
          1,
          'отказ по лимиту 50 МиБ не записал вложений',
        );
      } finally {
        await closeRestContext(restCtx);
        await closeRestContext(mcpCtx);
      }
    });

    it('a9b314b2: слой и основа — импорт в слой через REST пишет только в слой (home_thought_skipped), откат в слое, импорт в основе восстанавливает HOME (признаки HOME — физически во все слои)', async () => {
      const ctx = await buildRestContext();
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: `Слой HOME приёмки ${randomUUID().slice(0, 6)}`,
          createdBy: ctx.adminId,
        });
        // Сессия слоя — свой `Client-Id`; выбор делаем до снимков основы:
        // строка `session_layers` входит в снимок основы (не ветвится).
        const layerClient = `client-import-acceptance-a9b314b2-${randomUUID().slice(0, 6)}`;
        await selectLayerRest(ctx, layer.id, layerClient);
        const layerHeaders = clientHeaders(layerClient);
        const homeCandidate = randomUUID();
        const commentId = randomUUID();
        const manifest = minimalManifest({
          home_thought_id: homeCandidate,
          thoughts: [makeThought(homeCandidate, 'Новая HOME приёмки', { icon: '🏠' })],
          comments: [makeComment('thought', homeCandidate, commentId, 'permanent', 'постоянник HOME')],
        });
        const archive = await zipManifest(manifest);

        const baseBefore = baseSnapshot(ctx.ndb);
        const layerSnapBefore = layerSnapshot(ctx.ndb, layer.id);
        const homeFlags = (): { is_root: boolean; is_protected: boolean } => {
          const row = getThought(ctx.ndb, ctx.homeId);
          assert.ok(row !== null);
          return { is_root: row.is_root, is_protected: row.is_protected };
        };
        const homeBefore = homeFlags();
        assert.equal(homeBefore.is_root, true);

        // Превью в сессии слоя через провод: план и предупреждения — в слое,
        // ничего не записано.
        const previewLayer = await previewRest(ctx, archive, layerHeaders);
        assert.equal(previewLayer.status, 200, previewLayer.body.slice(0, 300));
        assert.equal(
          (previewLayer.json.meta?.['layer'] as Json | undefined)?.['id'],
          layer.id,
          'превью в сессии слоя: meta.layer = слой',
        );
        const previewData = previewLayer.json.data as Json;
        assert.equal(
          ((previewData['plan'] as Json)['thoughts'] as Json)['create'],
          1,
          'план в слое: мысль создаётся',
        );
        assert.deepEqual(previewData['warnings'], [
          { code: 'home_thought_skipped', entity_type: 'thought', entity_id: homeCandidate },
        ]);
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'превью в слое не меняет основу');
        assert.equal(layerSnapshot(ctx.ndb, layer.id), layerSnapBefore, 'превью в слое не пишет строк слоя');

        // Импорт в слой через REST commit: всё в слой, основа и HOME приёмника
        // не меняются, home_thought_skipped в warnings.
        const inLayer = await commitRest(ctx, archive, ctx.homeId, {
          ...layerHeaders,
          'client-request-id': randomUUID(),
        });
        assert.equal(inLayer.status, 200, inLayer.body.slice(0, 300));
        assert.equal(
          (inLayer.json.meta?.['layer'] as Json | undefined)?.['id'],
          layer.id,
          'commit в сессии слоя: meta.layer = слой',
        );
        const layerSummary = inLayer.json.data as Json;
        assert.equal(layerSummary['thoughts_created'], 1);
        assert.deepEqual(layerSummary['warnings'], [
          { code: 'home_thought_skipped', entity_type: 'thought', entity_id: homeCandidate },
        ]);
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'импорт в слой не меняет основу');
        assert.deepEqual(homeFlags(), homeBefore, 'импорт в слой не меняет признаки HOME основы');
        assert.equal(layerSnapshot(ctx.ndb, layer.id) !== layerSnapBefore, true, 'строки слоя созданы');
        const layerThought = ctx.ndb
          .prepare('SELECT layer_id, title FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(homeCandidate, layer.id) as { layer_id: string; title: string } | undefined;
        assert.ok(layerThought !== undefined, 'мысль лежит в слое');
        assert.equal(layerThought.layer_id, layer.id);
        const layerComment = ctx.ndb
          .prepare('SELECT layer_id FROM comments WHERE id = ? AND layer_id = ?')
          .get(commentId, layer.id) as { layer_id: string } | undefined;
        assert.ok(layerComment !== undefined, 'постоянник лежит в слое');

        // Повтор в слое через провод: дублей нет, основа не меняется. Строка
        // мысли слоя получает штатный аудит-сдвиг updated_at (ID-совпадение
        // обновляет), поэтому считаем физические строки слоя, а не хеш.
        const layerRowCount = (table: string): number =>
          (
            ctx.ndb
              .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE layer_id = ?`)
              .get(layer.id) as { n: number }
          ).n;
        const layerCountsAfterFirst = [
          layerRowCount('thoughts'),
          layerRowCount('comments'),
          layerRowCount('links'),
        ];
        const againInLayer = await commitRest(ctx, archive, ctx.homeId, {
          ...layerHeaders,
          'client-request-id': randomUUID(),
        });
        assert.equal(againInLayer.status, 200, againInLayer.body.slice(0, 300));
        assert.equal(
          ((againInLayer.json.data as Json)['thoughts_created']),
          0,
          'повтор в слое не создаёт дублей',
        );
        assert.deepEqual(
          [layerRowCount('thoughts'), layerRowCount('comments'), layerRowCount('links')],
          layerCountsAfterFirst,
          'повтор в слое не плодит строки',
        );
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'повтор в слое не меняет основу');

        // Сбой в середине транзакции в сессии слоя: откат прежний — ни строк
        // слоя, ни изменений основы, ни событий/журнала.
        const failedId = randomUUID();
        const failedCommentId = randomUUID();
        const failedArchive = await zipManifest(
          minimalManifest({
            thoughts: [makeThought(failedId, 'Сбой слоя приёмки')],
            comments: [
              makeComment('thought', failedId, failedCommentId, 'permanent', 'постоянник сбоя'),
            ],
          }),
        );
        ctx.ndb.exec(
          `CREATE TRIGGER inject_layer_import_failure
             BEFORE INSERT ON links
             WHEN NEW.source_id = '${ctx.homeId}'
             BEGIN SELECT RAISE(ABORT, 'injected-layer-import-failure'); END`,
        );
        try {
          const layerSnapBeforeFail = layerSnapshot(ctx.ndb, layer.id);
          const seqBeforeFail = eventSeq(ctx);
          const actBeforeFail = activityCount(ctx.ndb);
          const failedCommit = await commitRest(ctx, failedArchive, ctx.homeId, {
            ...layerHeaders,
            'client-request-id': randomUUID(),
          });
          assert.equal(failedCommit.status, 500, failedCommit.body.slice(0, 400));
          assert.equal(failedCommit.json.error?.['code'], 'INTERNAL');
          assert.equal(failedCommit.json.error?.['message'], 'Failed to apply the .etnx archive.');
          assert.equal(
            failedCommit.body.includes('injected-layer-import-failure'),
            false,
            'внутренний текст только в журнале',
          );
          assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'откат в слое: основа не тронута');
          assert.equal(
            layerSnapshot(ctx.ndb, layer.id),
            layerSnapBeforeFail,
            'откат в слое: строки слоя не тронуты',
          );
          assert.equal(eventSeq(ctx), seqBeforeFail, 'откат в слое: событий нет');
          assert.equal(activityCount(ctx.ndb), actBeforeFail, 'откат в слое: журнал не тронут');
          const failedRow = ctx.ndb
            .prepare('SELECT id FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(failedId, layer.id);
          assert.equal(failedRow, undefined, 'откат в слое: мысли-сироты нет');
        } finally {
          ctx.ndb.exec('DROP TRIGGER inject_layer_import_failure');
        }

        // Импорт того же архива в основе (REST): запись в основу, HOME
        // восстанавливается (home_thought_skipped нет). Признаки HOME пишутся
        // физически во все слои (`restoreHomeThought`), поэтому в слое
        // допустимо единственное изменение — признаки HOME у тени мысли
        // архива; прочие строки слоя и их число не меняются.
        const layerRowOf = (table: string, where: string, ...args: unknown[]): unknown =>
          ctx.ndb
            .prepare(`SELECT * FROM "${table}" WHERE ${where} AND layer_id = ?`)
            .get(...args, layer.id);
        const layerHomeBefore = layerRowOf('thoughts', 'id = ?', homeCandidate) as {
          is_root: number;
          is_protected: number;
          title: string;
        };
        const layerCommentBeforeBaseRestore = layerRowOf('comments', 'id = ?', commentId);
        const layerCountsBeforeBaseRestore = [
          layerRowCount('thoughts'),
          layerRowCount('comments'),
          layerRowCount('links'),
        ];
        const inBase = await commitRest(ctx, archive);
        assert.equal(inBase.status, 200, inBase.body.slice(0, 300));
        assert.equal(
          (inBase.json.meta?.['layer'] as Json | undefined)?.['id'],
          BASE_LAYER_ID,
          'commit без сессии слоя: meta.layer = основа',
        );
        const baseWarnings = (inBase.json.data as Json)['warnings'] as Json[];
        assert.equal(
          baseWarnings.some((w) => w['code'] === 'home_thought_skipped'),
          false,
          'в сессии основы home_thought_skipped нет',
        );
        const newHome = getThought(ctx.ndb, homeCandidate);
        assert.ok(newHome !== null, 'мысль HOME создана в основе');
        assert.equal(newHome.is_root, true, 'признак HOME восстановлен на мысли архива');
        assert.equal(newHome.is_protected, true, 'is_protected восстановлен');
        const oldHome = getThought(ctx.ndb, ctx.homeId);
        assert.ok(oldHome !== null);
        assert.equal(oldHome.is_root, false, 'прежний HOME лишён признака is_root');
        assert.equal(
          layerHomeBefore.is_root,
          0,
          'до импорта в основу тень мысли архива в слое не была HOME',
        );
        const layerThoughtAfterBase = layerRowOf('thoughts', 'id = ?', homeCandidate) as
          | { layer_id: string; title: string; is_root: number; is_protected: number }
          | undefined;
        assert.ok(layerThoughtAfterBase !== undefined, 'строка слоя осталась');
        assert.equal(layerThoughtAfterBase.layer_id, layer.id, 'тень слоя не переехала в основу');
        assert.equal(layerThoughtAfterBase.title, layerHomeBefore.title, 'заголовок тени слоя не изменился');
        assert.equal(
          layerThoughtAfterBase.is_root,
          1,
          'признаки HOME пишутся физически во все слои (restoreHomeThought)',
        );
        assert.equal(layerThoughtAfterBase.is_protected, 1, 'is_protected тени слоя тоже физический');
        assert.deepEqual(
          layerRowOf('comments', 'id = ?', commentId),
          layerCommentBeforeBaseRestore,
          'постоянник слоя не изменился',
        );
        assert.deepEqual(
          [layerRowCount('thoughts'), layerRowCount('comments'), layerRowCount('links')],
          layerCountsBeforeBaseRestore,
          'число строк слоя не изменилось',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('a9b314b2 / f74a9e57: MCP-сессия небазового слоя — etn.layers.select, dry_run и import.subgraph пишут в слой, основа не меняется', async () => {
      const ctx = await buildRestContext({ config: MCP_ENABLED });
      try {
        const layer = createLayer(ctx.ndb, {
          parentId: BASE_LAYER_ID,
          title: `Слой MCP приёмки ${randomUUID().slice(0, 6)}`,
          createdBy: ctx.adminId,
        });
        const wire = await mcpInit(ctx);
        const thoughtId = randomUUID();
        const commentId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(thoughtId, 'Мысль MCP в слое')],
          comments: [
            makeComment('thought', thoughtId, commentId, 'permanent', 'постоянник MCP в слое'),
          ],
        });
        const archive = await zipManifest(manifest);
        const source = { kind: 'etnx_base64', content_base64: archive.toString('base64') };

        // Выбор слоя ключа MCP (сессия `mcp:<keyId>`) — постоянным инструментом.
        const selected = parseToolJson(
          await mcpCallTool(ctx, wire, ctx.adminKey, 'etn.layers.select', {
            network_id: ctx.networkId,
            layer_id: layer.id,
          }),
        );
        assert.equal(selected['id'], layer.id, 'etn.layers.select: выбран слой');

        const baseBefore = baseSnapshot(ctx.ndb);
        const layerSnapBefore = layerSnapshot(ctx.ndb, layer.id);

        // dry_run в сессии слоя: план строится в слое, ничего не записано.
        const dry = parseToolJson(
          await opsAction(ctx, wire, ctx.adminKey, 'import.dry_run', {
            network_id: ctx.networkId,
            source,
          }),
        );
        assert.equal(
          ((dry['plan'] as Json)['thoughts'] as Json)['create'],
          1,
          'dry_run в слое: мысль создаётся',
        );
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'dry_run в слое не меняет основу');
        assert.equal(
          layerSnapshot(ctx.ndb, layer.id),
          layerSnapBefore,
          'dry_run в слое не пишет строк слоя',
        );

        // import.subgraph в сессии слоя: запись только в слой, эхо слоя.
        const applied = parseToolJson(
          await opsAction(
            ctx,
            wire,
            ctx.adminKey,
            'import.subgraph',
            { network_id: ctx.networkId, source },
            true,
          ),
        );
        assert.equal((applied['layer'] as Json)['id'], layer.id, 'эхо слоя MCP = выбранный слой');
        const imported = applied['imported'] as Json;
        assert.equal(imported['thoughts_created'], 1, 'мысль создана в слое');
        assert.equal(imported['links_created'], 1, 'корневая привязка создана в слое');
        assert.deepEqual(imported['warnings'], [], 'предупреждений нет');
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'импорт в слой через MCP не меняет основу');
        const layerRow = ctx.ndb
          .prepare('SELECT layer_id, title FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(thoughtId, layer.id) as { layer_id: string; title: string } | undefined;
        assert.ok(layerRow !== undefined, 'мысль MCP лежит в слое');
        assert.equal(layerRow.layer_id, layer.id);
        const layerCommentRow = ctx.ndb
          .prepare('SELECT layer_id FROM comments WHERE id = ? AND layer_id = ?')
          .get(commentId, layer.id) as { layer_id: string } | undefined;
        assert.ok(layerCommentRow !== undefined, 'постоянник MCP лежит в слое');
        const layerRootLink = ctx.ndb
          .prepare(
            'SELECT layer_id FROM links WHERE source_id = ? AND target_id = ? AND layer_id = ?',
          )
          .get(ctx.homeId, thoughtId, layer.id) as { layer_id: string } | undefined;
        assert.ok(layerRootLink !== undefined, 'корневая привязка MCP лежит в слое');
        const baseThoughtRow = ctx.ndb
          .prepare('SELECT 1 AS present FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(thoughtId, BASE_LAYER_ID);
        assert.equal(baseThoughtRow, undefined, 'в основе мысли нет');

        // Повторный dry_run в той же сессии слоя: новых сущностей нет.
        const dry2 = parseToolJson(
          await opsAction(ctx, wire, ctx.adminKey, 'import.dry_run', {
            network_id: ctx.networkId,
            source,
          }),
        );
        assert.equal(
          ((dry2['plan'] as Json)['thoughts'] as Json)['create'],
          0,
          'повтор dry_run в слое: новых мыслей нет',
        );
        assert.equal(baseSnapshot(ctx.ndb), baseBefore, 'повтор dry_run в слое не меняет основу');
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
