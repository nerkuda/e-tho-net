/**
 * Контракты плана импорта `.etnx` (задача 63b9f890, техпроект 6d4161de ред. 9):
 *
 *   * REST `POST /import/preview` отдаёт `plan`, `conflicts`, `warnings` на
 *     верхнем уровне `data` (форма `plan` — требование 6679e3d3) и echo слоя
 *     `meta.layer`; `plan` совпадает с фактом `POST /import/commit`;
 *   * повторный импорт показывает `update`/`reuse`/`skip`/`restore` ветки;
 *   * коллизия заголовка — запись `conflicts` формы
 *     `{ kind: "duplicate_id" | "duplicate_title", id, title, existing_id, reason }`;
 *   * предупреждения плана и факта совпадают по `code`/`entity_type`/`entity_id`/
 *     `details` (REST `preview` vs `commit`, MCP `import.dry_run` vs
 *     `import.subgraph`) и адресуют манифестные id ребра; `plan.attachments.skip`
 *     равен `ImportSummary.attachments_skipped` (включая пропуск без бинарника);
 *   * вложение с нерезолвнутым владельцем (`thought`/`publication`) — предупреждение
 *     `attachment_owner_unresolved_skipped` с `entity_id` вложения и
 *     `details: { owner_type, owner_id }`, без дублей при повторе (ошибка d1203c90).
 *
 * Красная фаза на HEAD `acef26b3`: `plan`, `conflicts`, `warnings` в `preview`
 * отсутствуют (только `manifest_version`/`source_network_name`/`counts`) и
 * `collision_policy` ещё в контракте MCP.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import { ETNX_VERSION } from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';
import archiver from 'archiver';

import { openNetworkDb } from '../src/db/network-db.js';
import { createLink } from '../src/domain/link-service.js';
import { createThought } from '../src/domain/thought-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  toolJson,
  toolText,
} from './mcp-helpers.js';

type Json = Record<string, unknown>;

const USER = 'user-import-plan-contracts';
const NOW = '2026-03-04T05:06:07.000Z';

function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: NOW,
    source: { network_id: 'src', network_name: 'plan src', user_id: USER },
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

function makeBinding(
  id: string,
  ownerId: string,
  propertyId: string,
): PropertyDefinition {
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
    valid_to: kind === 'permanent' ? null : '2026-03-05T00:00:00.000Z',
    use_time: false,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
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
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  await archive.finalize();
  return await done;
}

async function previewRest(
  ctx: RestTestContext,
  archive: Buffer,
): Promise<{ status: number; body: string; json: { data?: Json; meta?: Json } }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/preview`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(JSON.stringify({ archive_b64: archive.toString('base64') })),
  });
  let json: { data?: Json; meta?: Json } = {};
  try {
    json = JSON.parse(res.body) as { data?: Json; meta?: Json };
  } catch {
    json = {};
  }
  return { status: res.statusCode, body: res.body, json };
}

async function commitRest(
  ctx: RestTestContext,
  archive: Buffer,
  parentThoughtId: string = ctx.homeId,
): Promise<{ status: number; body: string; json: { data?: Json; meta?: Json } }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(
      JSON.stringify({
        archive_b64: archive.toString('base64'),
        parent_thought_id: parentThoughtId,
      }),
    ),
  });
  let json: { data?: Json; meta?: Json } = {};
  try {
    json = JSON.parse(res.body) as { data?: Json; meta?: Json };
  } catch {
    json = {};
  }
  return { status: res.statusCode, body: res.body, json };
}

/** Богатый архив: типы, свойство, привязка, две мысли, связь, комментарии, вложение, публикация, полка. */
function richManifest(): EtnxManifest {
  const typeId = randomUUID();
  const linkTypeId = randomUUID();
  const propertyId = randomUUID();
  const thoughtA = randomUUID();
  const thoughtB = randomUUID();
  return minimalManifest({
    thought_types: [makeThoughtType(typeId, `План тип ${randomUUID().slice(0, 4)}`)],
    link_types: [
      makeLinkType(
        linkTypeId,
        `План включает ${randomUUID().slice(0, 4)}`,
        `План входит ${randomUUID().slice(0, 4)}`,
      ),
    ],
    properties: [makeProperty(propertyId, `План свойство ${randomUUID().slice(0, 4)}`)],
    type_properties: [makeBinding(randomUUID(), typeId, propertyId)],
    thoughts: [
      makeThought(thoughtA, `План A ${randomUUID().slice(0, 6)}`, { type_id: typeId }),
      makeThought(thoughtB, `План B ${randomUUID().slice(0, 6)}`, { type_id: typeId }),
    ],
    links: [makeLink(randomUUID(), thoughtA, thoughtB, linkTypeId)],
    comments: [
      makeComment('thought', thoughtA, randomUUID(), 'permanent', 'постоянник A'),
      makeComment('thought', thoughtB, randomUUID(), 'chronological', 'запись B'),
    ],
    property_values: [
      {
        owner_type: 'thought',
        owner_id: thoughtA,
        property_id: propertyId,
        value: 'значение A',
        updated_at: NOW,
        created_at_ms: Date.parse(NOW),
        updated_at_ms: Date.parse(NOW),
      } as unknown as EtnxManifest['property_values'][number],
    ],
    attachments: [
      {
        id: randomUUID(),
        owner_type: 'thought',
        owner_id: thoughtA,
        kind: 'url',
        url: 'https://example.com/plan-attachment',
        file_path: null,
        file_size: null,
        mime_type: null,
        title: 'вложение A',
        description: null,
        icon: null,
        position: 0,
        created_at: NOW,
        created_by: USER,
      },
    ],
    publications: [makePublication(randomUUID(), `План публикация ${randomUUID().slice(0, 4)}`)],
    shelves: [makeShelf(randomUUID(), `План полка ${randomUUID().slice(0, 4)}`)],
  });
}

const EMPTY_PLAN = {
  rejected: false,
  thoughts: { create: 0, update: 0, reuse: 0, skip: 0, restore: 0 },
  links: { create: 0, update: 0, reuse: 0, skip: 0, restore: 0 },
  comments: { create: 0, update: 0, skip: 0, restore: 0 },
  attachments: { create: 0, skip: 0 },
  thought_types: { create: 0, reuse: 0 },
  link_types: { create: 0, reuse: 0 },
  properties: { create: 0, reuse: 0 },
  type_properties: { create: 0, reuse: 0 },
  publications: { create: 0, update: 0, reuse: 0 },
  shelves: { create: 0, update: 0, reuse: 0 },
};

describe('import plan contracts (REST preview/commit)', { skip: !nativeAvailable() }, () => {
  it('preview: plan/conflicts/warnings + meta.layer; план совпадает с фактом commit; повтор даёт update/reuse/skip', async () => {
    const ctx = await buildRestContext();
    try {
      const archive = await zipManifest(richManifest());

      // --- первичное превью ------------------------------------------------
      const previewRes = await previewRest(ctx, archive);
      assert.equal(previewRes.status, 200, previewRes.body);
      const preview = previewRes.json.data ?? {};
      assert.deepEqual(Object.keys(preview).sort(), [
        'conflicts',
        'counts',
        'manifest_version',
        'plan',
        'source_network_name',
        'warnings',
      ]);
      assert.equal(preview.manifest_version, ETNX_VERSION);
      assert.equal(preview.source_network_name, 'plan src');
      assert.deepEqual(preview.plan, {
        ...EMPTY_PLAN,
        thoughts: { create: 2, update: 0, reuse: 0, skip: 0, restore: 0 },
        // ребро манифеста A→B + корневая привязка A к HOME/родителю
        links: { create: 2, update: 0, reuse: 0, skip: 0, restore: 0 },
        comments: { create: 2, update: 0, skip: 0, restore: 0 },
        attachments: { create: 1, skip: 0 },
        thought_types: { create: 1, reuse: 0 },
        link_types: { create: 1, reuse: 0 },
        properties: { create: 1, reuse: 0 },
        type_properties: { create: 1, reuse: 0 },
        publications: { create: 1, update: 0, reuse: 0 },
        shelves: { create: 1, update: 0, reuse: 0 },
      });
      assert.deepEqual(preview.conflicts, []);
      assert.deepEqual(preview.warnings, []);
      assert.ok(
        typeof (previewRes.json.meta?.layer as Json | undefined)?.id === 'string',
        'REST preview несёт echo слоя meta.layer',
      );

      // --- commit ----------------------------------------------------------
      const commitRes = await commitRest(ctx, archive);
      assert.equal(commitRes.status, 200, commitRes.body);
      const summary = commitRes.json.data ?? {};
      const plan = preview.plan as typeof EMPTY_PLAN;
      assert.equal(summary.thoughts_created, plan.thoughts.create);
      assert.equal(
        summary.thoughts_updated,
        plan.thoughts.update + plan.thoughts.restore,
        'updated = update + restore',
      );
      assert.equal(summary.links_created, plan.links.create);
      assert.equal(summary.thought_types_created, plan.thought_types.create);
      assert.equal(summary.link_types_created, plan.link_types.create);
      assert.equal(summary.properties_created, plan.properties.create);
      assert.equal(summary.property_definitions_created, plan.type_properties.create);
      assert.equal(summary.attachments_imported, plan.attachments.create);
      assert.equal(summary.publications_created, plan.publications.create);
      assert.equal(summary.shelves_created, plan.shelves.create);
      assert.equal(summary.chronological_comments_added, 1, 'хроно-запись создана');
      assert.equal(summary.permanent_comments_updated, 0, 'постоянник создан, не обновлён');
      assert.deepEqual(summary.warnings, preview.warnings, 'warnings commit = warnings preview');
      assert.deepEqual(summary.warnings, []);
      assert.ok(
        typeof (commitRes.json.meta?.layer as Json | undefined)?.id === 'string',
        'REST commit несёт echo слоя meta.layer',
      );
      const rows = (table: string): number =>
        (ctx.ndb.prepare(`SELECT COUNT(*) AS n FROM ${table}_v`).get() as { n: number }).n;
      assert.equal(rows('comments'), 2, 'оба комментария созданы');
      assert.equal(rows('attachments'), 1, 'вложение создано');

      // --- повторное превью и commit: update/reuse/skip ------------------
      const preview2Res = await previewRest(ctx, archive);
      assert.equal(preview2Res.status, 200, preview2Res.body);
      const preview2 = preview2Res.json.data ?? {};
      assert.deepEqual(preview2.plan, {
        ...EMPTY_PLAN,
        thoughts: { create: 0, update: 2, reuse: 0, skip: 0, restore: 0 },
        links: { create: 0, update: 0, reuse: 1, skip: 0, restore: 0 },
        comments: { create: 0, update: 0, skip: 2, restore: 0 },
        attachments: { create: 0, skip: 1 },
        thought_types: { create: 0, reuse: 1 },
        link_types: { create: 0, reuse: 1 },
        properties: { create: 0, reuse: 1 },
        type_properties: { create: 0, reuse: 1 },
        publications: { create: 0, update: 1, reuse: 0 },
        shelves: { create: 0, update: 1, reuse: 0 },
      });
      const conflicts2 = (preview2.conflicts as Json[]) ?? [];
      assert.equal(conflicts2.length, 2, 'повтор: обе мысли коллидируют по id');
      for (const conflict of conflicts2) {
        assert.deepEqual(Object.keys(conflict).sort(), [
          'existing_id',
          'id',
          'kind',
          'reason',
          'title',
        ]);
        assert.equal(conflict.kind, 'duplicate_id');
        assert.equal(conflict.existing_id, conflict.id);
        assert.equal(conflict.reason, 'a thought with this id already exists in the target network');
      }
      assert.deepEqual(preview2.warnings, []);

      const commit2Res = await commitRest(ctx, archive);
      assert.equal(commit2Res.status, 200, commit2Res.body);
      const summary2 = commit2Res.json.data ?? {};
      assert.equal(summary2.thoughts_created, 0);
      assert.equal(summary2.thoughts_updated, 2);
      assert.equal(summary2.links_created, 0);
      assert.equal(summary2.permanent_comments_updated, 0);
      assert.equal(summary2.chronological_comments_added, 0);
      assert.equal(summary2.publications_updated, 1);
      assert.equal(summary2.shelves_updated, 1);
      assert.equal(summary2.attachments_skipped, 1);
      assert.deepEqual(summary2.warnings, preview2.warnings);
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('preview: конфликт заголовка (duplicate_title) — форма записи и план обновления', async () => {
    const ctx = await buildRestContext();
    try {
      const titleA = `План конфликт A ${randomUUID().slice(0, 6)}`;
      const existing = createThought(ctx.ndb, { title: titleA }, ctx.adminId);
      const thoughtA = randomUUID();
      const thoughtB = randomUUID();
      const manifest = minimalManifest({
        thoughts: [
          makeThought(thoughtA, titleA),
          makeThought(thoughtB, `План конфликт B ${randomUUID().slice(0, 6)}`),
        ],
        links: [makeLink(randomUUID(), thoughtA, thoughtB)],
      });
      const archive = await zipManifest(manifest);
      const res = await previewRest(ctx, archive);
      assert.equal(res.status, 200, res.body);
      const data = res.json.data ?? {};
      const conflicts = data.conflicts as Json[];
      assert.equal(conflicts.length, 1);
      assert.deepEqual(Object.keys(conflicts[0]!).sort(), [
        'existing_id',
        'id',
        'kind',
        'reason',
        'title',
      ]);
      assert.equal(conflicts[0]!.kind, 'duplicate_title');
      assert.equal(conflicts[0]!.id, thoughtA);
      assert.equal(conflicts[0]!.title, titleA);
      assert.equal(conflicts[0]!.existing_id, existing.id);
      assert.equal(conflicts[0]!.reason, `title matches thought ${existing.id}`);
      assert.deepEqual((data.plan as typeof EMPTY_PLAN).thoughts, {
        create: 1,
        update: 1,
        reuse: 0,
        skip: 0,
        restore: 0,
      });
      assert.deepEqual((data.plan as typeof EMPTY_PLAN).links, {
        create: 1,
        update: 0,
        reuse: 0,
        skip: 0,
        restore: 0,
      });

      const commit = await commitRest(ctx, archive);
      assert.equal(commit.status, 200, commit.body);
      const summary = commit.json.data ?? {};
      assert.equal(summary.thoughts_updated, 1);
      assert.equal(summary.thoughts_created, 1);
      assert.deepEqual(summary.warnings, data.warnings);
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('коллизия id ребра: warnings preview и commit адресуют манифестные id и совпадают; счётчики вложений сходятся (63b9f890)', async () => {
    const ctx = await buildRestContext();
    try {
      // Занятое локальное ребро c → a: id манифестного ребра занят другой тройкой.
      const localC = createThought(
        ctx.ndb,
        { title: `Занято C ${randomUUID().slice(0, 6)}` },
        ctx.adminId,
      );
      const localA = createThought(
        ctx.ndb,
        { title: `Занято A ${randomUUID().slice(0, 6)}` },
        ctx.adminId,
      );
      const occupied = createLink(
        ctx.ndb,
        { source_id: localC.id, target_id: localA.id },
        ctx.adminId,
      );

      const thoughtA = randomUUID();
      const thoughtB = randomUUID();
      const linkAttId = randomUUID();
      const missingAttId = randomUUID();
      const urlAttId = randomUUID();
      const primaryChronoId = randomUUID();
      const noThoughtChronoId = randomUUID();
      const manifest = minimalManifest({
        thoughts: [
          makeThought(thoughtA, `Коллизия A ${randomUUID().slice(0, 6)}`),
          makeThought(thoughtB, `Коллизия B ${randomUUID().slice(0, 6)}`),
        ],
        links: [makeLink(occupied.id, thoughtA, thoughtB)],
        comments: [
          makeComment('link', occupied.id, primaryChronoId, 'chronological', 'хроно при связи'),
          {
            ...makeComment(
              'thought',
              randomUUID(),
              noThoughtChronoId,
              'chronological',
              'хроно без мысли',
            ),
            targets: [{ owner_type: 'link', owner_id: occupied.id }],
          },
        ],
        attachments: [
          makeAttachment('link', occupied.id, linkAttId, 'url', {
            url: 'https://example.com/link-att',
          }),
          makeAttachment('thought', thoughtA, missingAttId, 'file', {
            file_path: 'missing.bin',
            file_size: 3,
          }),
          makeAttachment('thought', thoughtA, urlAttId, 'url', {
            url: 'https://example.com/thought-att',
          }),
        ],
      });
      const archive = await zipManifest(manifest);
      const expectedWarnings = [
        {
          code: 'link_id_collision',
          entity_type: 'link',
          entity_id: occupied.id,
          details: { manifest_id: occupied.id },
        },
        {
          code: 'chronology_link_target_skipped',
          entity_type: 'comment',
          entity_id: primaryChronoId,
          details: { link_id: occupied.id },
        },
        {
          code: 'chronology_link_target_skipped',
          entity_type: 'comment',
          entity_id: noThoughtChronoId,
          details: { link_id: occupied.id, reason: 'no_thought_target' },
        },
        {
          code: 'link_attachment_skipped',
          entity_type: 'attachment',
          entity_id: linkAttId,
          details: { link_id: occupied.id },
        },
        {
          code: 'attachment_without_binary_skipped',
          entity_type: 'attachment',
          entity_id: missingAttId,
        },
      ];

      const previewRes = await previewRest(ctx, archive);
      assert.equal(previewRes.status, 200, previewRes.body);
      const previewData = previewRes.json.data ?? {};
      const plan = previewData.plan as typeof EMPTY_PLAN;
      assert.deepEqual(
        previewData.warnings,
        expectedWarnings,
        'preview: предупреждения адресуют ребро манифеста, а не случайный UUID dry-run',
      );
      assert.deepEqual(plan.attachments, { create: 1, skip: 2 });
      assert.equal(
        plan.links.create,
        2,
        'коллизия id ребра — новое ребро с новым UUID + привязка корня A к родителю',
      );

      const commitRes = await commitRest(ctx, archive);
      assert.equal(commitRes.status, 200, commitRes.body);
      const summary = commitRes.json.data ?? {};
      assert.deepEqual(
        summary.warnings,
        expectedWarnings,
        'commit: те же предупреждения и те же манифестные адреса',
      );
      assert.deepEqual(summary.warnings, previewData.warnings, 'warnings commit = warnings preview');
      assert.equal(summary.links_created, plan.links.create);
      assert.equal(summary.attachments_imported, plan.attachments.create);
      assert.equal(
        summary.attachments_skipped,
        plan.attachments.skip,
        'attachments_skipped = plan.attachments.skip',
      );
      assert.equal(summary.attachments_skipped, 2, 'вложение связи + вложение без бинарника');

      // Повтор: ребро совпадает по тройке (дубль), коллизия id остаётся, а
      // пропуск уже существующего вложения входит в тот же единый счётчик.
      const preview2Res = await previewRest(ctx, archive);
      assert.equal(preview2Res.status, 200, preview2Res.body);
      const preview2Data = preview2Res.json.data ?? {};
      const plan2 = preview2Data.plan as typeof EMPTY_PLAN;
      assert.deepEqual(
        preview2Data.warnings,
        expectedWarnings,
        'повтор: прежние манифестные адреса предупреждений',
      );
      assert.deepEqual(plan2.attachments, { create: 0, skip: 3 });

      const commit2Res = await commitRest(ctx, archive);
      assert.equal(commit2Res.status, 200, commit2Res.body);
      const summary2 = commit2Res.json.data ?? {};
      assert.deepEqual(summary2.warnings, expectedWarnings);
      assert.deepEqual(summary2.warnings, preview2Data.warnings);
      assert.equal(summary2.attachments_imported, plan2.attachments.create);
      assert.equal(summary2.attachments_skipped, plan2.attachments.skip);
      assert.equal(summary2.attachments_skipped, 3);
      assert.equal(summary2.link_duplicates, 1, 'повтор — дубль тройки, новое ребро не создано');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('MCP: коллизия id ребра — warnings dry_run и import.subgraph совпадают, счётчики вложений сходятся (63b9f890)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const localC = createThought(
        ndb,
        { title: `MCP C ${randomUUID().slice(0, 6)}` },
        ctx.adminId,
      );
      const localA = createThought(
        ndb,
        { title: `MCP A ${randomUUID().slice(0, 6)}` },
        ctx.adminId,
      );
      const occupied = createLink(
        ndb,
        { source_id: localC.id, target_id: localA.id },
        ctx.adminId,
      );

      const thoughtA = randomUUID();
      const thoughtB = randomUUID();
      const linkAttId = randomUUID();
      const missingAttId = randomUUID();
      const manifest = minimalManifest({
        thoughts: [
          makeThought(thoughtA, `MCP коллизия A ${randomUUID().slice(0, 6)}`),
          makeThought(thoughtB, `MCP коллизия B ${randomUUID().slice(0, 6)}`),
        ],
        links: [makeLink(occupied.id, thoughtA, thoughtB)],
        attachments: [
          makeAttachment('link', occupied.id, linkAttId, 'url', {
            url: 'https://example.com/mcp-link-att',
          }),
          makeAttachment('thought', thoughtA, missingAttId, 'file', {
            file_path: 'missing.bin',
            file_size: 3,
          }),
        ],
      });
      const zip = await zipManifest(manifest);
      const source = { kind: 'etnx_base64', content_base64: zip.toString('base64') };
      const expectedWarnings = [
        {
          code: 'link_id_collision',
          entity_type: 'link',
          entity_id: occupied.id,
          details: { manifest_id: occupied.id },
        },
        {
          code: 'link_attachment_skipped',
          entity_type: 'attachment',
          entity_id: linkAttId,
          details: { link_id: occupied.id },
        },
        {
          code: 'attachment_without_binary_skipped',
          entity_type: 'attachment',
          entity_id: missingAttId,
        },
      ];

      const dry = await callOp(handle.client, 'import.dry_run', {
        network_id: ctx.networkId,
        source,
      });
      assert.equal(dry.isError, undefined, toolText(dry));
      const dryData = toolJson<{
        ok: boolean;
        warnings: unknown[];
        plan: typeof EMPTY_PLAN;
      }>(dry);
      assert.equal(dryData.ok, true);
      assert.deepEqual(
        dryData.warnings,
        expectedWarnings,
        'dry_run: манифестные адреса предупреждений',
      );
      assert.deepEqual(dryData.plan.attachments, { create: 0, skip: 2 });

      const applied = await callOp(
        handle.client,
        'import.subgraph',
        { network_id: ctx.networkId, source },
        true,
      );
      assert.equal(applied.isError, undefined, toolText(applied));
      const appliedData = toolJson<{
        imported: {
          warnings: unknown[];
          attachments_imported: number;
          attachments_skipped: number;
        };
      }>(applied);
      assert.deepEqual(
        appliedData.imported.warnings,
        expectedWarnings,
        'import.subgraph: те же предупреждения и адреса',
      );
      assert.deepEqual(
        appliedData.imported.warnings,
        dryData.warnings,
        'warnings import.subgraph = warnings dry_run',
      );
      assert.equal(appliedData.imported.attachments_imported, dryData.plan.attachments.create);
      assert.equal(
        appliedData.imported.attachments_skipped,
        dryData.plan.attachments.skip,
        'attachments_skipped = plan.attachments.skip',
      );
      assert.equal(appliedData.imported.attachments_skipped, 2);
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('вложение нерезолвнутого владельца: warning attachment_owner_unresolved_skipped в preview/commit, счётчики и повтор (d1203c90)', async () => {
    const ctx = await buildRestContext();
    try {
      const thoughtOwnerId = randomUUID();
      const publicationOwnerId = randomUUID();
      const thoughtAttId = randomUUID();
      const publicationAttId = randomUUID();
      const manifest = minimalManifest({
        attachments: [
          // Владелец-мысль отсутствует в манифесте — thoughtIdRemap его не знает.
          makeAttachment('thought', thoughtOwnerId, thoughtAttId, 'url', {
            url: 'https://example.com/orphan-thought-att',
          }),
          // Владелец-публикация отсутствует в манифесте — publicationIdRemap его не знает.
          makeAttachment('publication', publicationOwnerId, publicationAttId, 'url', {
            url: 'https://example.com/orphan-publication-att',
          }),
        ],
      });
      const archive = await zipManifest(manifest);
      const expectedWarnings = [
        {
          code: 'attachment_owner_unresolved_skipped',
          entity_type: 'attachment',
          entity_id: thoughtAttId,
          details: { owner_type: 'thought', owner_id: thoughtOwnerId },
        },
        {
          code: 'attachment_owner_unresolved_skipped',
          entity_type: 'attachment',
          entity_id: publicationAttId,
          details: { owner_type: 'publication', owner_id: publicationOwnerId },
        },
      ];

      const previewRes = await previewRest(ctx, archive);
      assert.equal(previewRes.status, 200, previewRes.body);
      const previewData = previewRes.json.data ?? {};
      const plan = previewData.plan as typeof EMPTY_PLAN;
      assert.deepEqual(plan.attachments, { create: 0, skip: 2 });
      assert.deepEqual(
        previewData.warnings,
        expectedWarnings,
        'preview: предупреждение на каждое вложение нерезолвнутого владельца (thought и publication)',
      );

      const commitRes = await commitRest(ctx, archive);
      assert.equal(commitRes.status, 200, commitRes.body);
      const summary = commitRes.json.data ?? {};
      assert.equal(summary.attachments_imported, 0);
      assert.equal(
        summary.attachments_skipped,
        plan.attachments.skip,
        'нерезолвнутый владелец входит в summary.attachments_skipped (мутация M6)',
      );
      assert.equal(summary.attachments_skipped, 2);
      assert.deepEqual(
        summary.warnings,
        expectedWarnings,
        'commit: те же предупреждения и машинные адреса, что в preview',
      );
      assert.deepEqual(summary.warnings, previewData.warnings);

      const repeatRes = await commitRest(ctx, archive);
      assert.equal(repeatRes.status, 200, repeatRes.body);
      const repeat = repeatRes.json.data ?? {};
      assert.deepEqual(
        repeat.warnings,
        expectedWarnings,
        'повтор без дублей: ровно два предупреждения, без накопления',
      );
      assert.equal(repeat.attachments_skipped, 2);
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('MCP: вложение нерезолвнутого владельца — warning в dry_run и import.subgraph, паритет и повтор (d1203c90)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const thoughtOwnerId = randomUUID();
      const publicationOwnerId = randomUUID();
      const thoughtAttId = randomUUID();
      const publicationAttId = randomUUID();
      const manifest = minimalManifest({
        attachments: [
          makeAttachment('thought', thoughtOwnerId, thoughtAttId, 'url', {
            url: 'https://example.com/mcp-orphan-thought-att',
          }),
          makeAttachment('publication', publicationOwnerId, publicationAttId, 'url', {
            url: 'https://example.com/mcp-orphan-publication-att',
          }),
        ],
      });
      const zip = await zipManifest(manifest);
      const source = { kind: 'etnx_base64', content_base64: zip.toString('base64') };
      const expectedWarnings = [
        {
          code: 'attachment_owner_unresolved_skipped',
          entity_type: 'attachment',
          entity_id: thoughtAttId,
          details: { owner_type: 'thought', owner_id: thoughtOwnerId },
        },
        {
          code: 'attachment_owner_unresolved_skipped',
          entity_type: 'attachment',
          entity_id: publicationAttId,
          details: { owner_type: 'publication', owner_id: publicationOwnerId },
        },
      ];

      const dry = await callOp(handle.client, 'import.dry_run', {
        network_id: ctx.networkId,
        source,
      });
      assert.equal(dry.isError, undefined, toolText(dry));
      const dryData = toolJson<{
        ok: boolean;
        warnings: unknown[];
        plan: typeof EMPTY_PLAN;
      }>(dry);
      assert.equal(dryData.ok, true);
      assert.deepEqual(
        dryData.warnings,
        expectedWarnings,
        'dry_run: предупреждения нерезолвнутого владельца для обоих типов',
      );
      assert.deepEqual(dryData.plan.attachments, { create: 0, skip: 2 });

      for (const round of [1, 2]) {
        const applied = await callOp(
          handle.client,
          'import.subgraph',
          { network_id: ctx.networkId, source },
          true,
        );
        assert.equal(applied.isError, undefined, toolText(applied));
        const appliedData = toolJson<{
          imported: {
            warnings: unknown[];
            attachments_imported: number;
            attachments_skipped: number;
          };
        }>(applied);
        assert.deepEqual(
          appliedData.imported.warnings,
          expectedWarnings,
          `import.subgraph (раунд ${round}): те же предупреждения без дублей`,
        );
        assert.equal(appliedData.imported.warnings.length, 2);
        assert.equal(appliedData.imported.attachments_imported, dryData.plan.attachments.create);
        assert.equal(
          appliedData.imported.attachments_skipped,
          dryData.plan.attachments.skip,
          `attachments_skipped = plan.attachments.skip (раунд ${round})`,
        );
        assert.equal(appliedData.imported.attachments_skipped, 2);
      }
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });
});
