/**
 * Слой-осознанная запись импорта `.etnx` — все сущности манифеста (задача
 * b84c7351, техпроект 6d4161de, подзадача A).
 *
 * Проверяется:
 *   * в сессии слоя полный новый манифест создаёт строки ВСЕХ секций только с
 *     `layer_id` слоя; снимок основы (SHA-256 всех таблиц основы) не меняется;
 *   * повтор того же манифеста в слой не плодит строк;
 *   * надгробия собственных строк слоя (типы, свойства, привязки, ребро,
 *     хронология и её цели, значения свойств, вложения и владения, публикации,
 *     порядок/исключения, полки/состав) восстанавливаются данными архива в
 *     слое, без дубля и сырых ошибок уникальности; основа не меняется;
 *   * обновление в сессии основы не меняет строки дочернего слоя;
 *   * обновлённые мысли (включая восстановленную из надгробия) возвращаются в
 *     `ImportResult.updatedThoughtIds`;
 *   * конфликт уникальности (имя полки в том же слое) — доменная ошибка
 *     `VALIDATION_ERROR` с адресом сущности, а не сырой SQLITE_CONSTRAINT.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  ETNX_VERSION,
  EtnError,
  type EtnxManifest,
  type LinkType,
  type NetworkProperty,
  type PropertyDefinition,
  type Publication,
  type Thought,
  type ThoughtType,
} from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';
import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { propertyValueId } from '../src/db/property-value-id.js';
import {
  publicationExclusionId,
  publicationOrderId,
  shelfItemId,
} from '../src/db/publication-id.js';
import { materializeShadow, materializeTombstone } from '../src/db/layer-write.js';
import { applyManifest } from '../src/domain/import-service.js';
import { createShelf } from '../src/domain/publication-service.js';
import { normalizeTitle } from '../src/domain/thought-service.js';
import { createLogger } from '../src/logger.js';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const LAYER_A = '44444444-4444-4444-8444-444444444444';
const USER = 'user-import-layer-all';
const log = createLogger('silent');
const NOW = '2026-01-02T03:04:05.000Z';

function insertLayerA(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, now, now);
}

/** Снимок основы: SHA-256 всех логических таблиц сети (строки layer_id = основа). */
function baseSnapshot(ndb: NetworkDb): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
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

function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  const now = new Date().toISOString();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'src', network_name: 'src', user_id: USER },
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

function physicalRow(
  ndb: NetworkDb,
  table: string,
  id: string,
  layerId: string,
): Record<string, unknown> | undefined {
  return ndb
    .prepare(`SELECT * FROM "${table}" WHERE id = ? AND layer_id = ?`)
    .get(id, layerId) as Record<string, unknown> | undefined;
}

function layerTableCount(ndb: NetworkDb, table: string, layerId: string): number {
  return (
    ndb.prepare(`SELECT COUNT(*) AS c FROM "${table}" WHERE layer_id = ?`).get(layerId) as {
      c: number;
    }
  ).c;
}

function thoughtType(id: string, name: string, parentId: string | null): ThoughtType {
  return {
    id,
    name,
    parent_id: parentId,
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
    created_by: 'seed',
  };
}

function linkType(id: string, forward: string, reverse: string, parentId: string): LinkType {
  return {
    id,
    name_forward: forward,
    name_reverse: reverse,
    parent_id: parentId,
    is_root: false,
    color: null,
    style: null,
    width: null,
    description: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: 'seed',
  };
}

function commentRow(
  ownerType: 'thought' | 'link',
  ownerId: string,
  id: string,
  kind: 'permanent' | 'chronological',
  body: string,
  targets: Array<{ owner_type: 'thought' | 'link'; owner_id: string }>,
): EtnxManifest['comments'][number] {
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    targets,
    kind,
    title: kind === 'chronological' ? `Событие ${body}` : null,
    body_md: body,
    body_html: renderMarkdown(body),
    valid_from: NOW,
    valid_to: kind === 'chronological' ? '2026-01-02T04:00:00.000Z' : null,
    use_time: false,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: 'seed',
    updated_by: 'seed',
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  };
}

interface FullIds {
  typeId: string;
  linkTypeId: string;
  propertyId: string;
  pdThoughtId: string;
  pdLinkId: string;
  t1ManifestId: string;
  t2ManifestId: string;
  synonym: string;
  linkId: string;
  permanentId: string;
  chronoId: string;
  attachmentId: string;
  linkAttachmentId: string;
  publicationId: string;
  shelfId: string;
}

/** Манифест со всеми секциями; `t1Id`/`t2Id` — id мыслей в манифесте; `ids` — переиспользовать id v1. */
function fullManifest(
  ndb: NetworkDb,
  stamp: string,
  opts: { t1Id?: string; t2Id?: string; ids?: FullIds; variant?: 'v1' | 'v2' } = {},
): { manifest: EtnxManifest; ids: FullIds } {
  const variant = opts.variant ?? 'v1';
  const rootThoughtType = (
    ndb.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as { id: string }
  ).id;
  const rootLinkType = (
    ndb.prepare('SELECT id FROM link_types_v WHERE is_root = 1 LIMIT 1').get() as { id: string }
  ).id;
  const ids: FullIds =
    opts.ids === undefined
      ? {
          typeId: randomUUID(),
          linkTypeId: randomUUID(),
          propertyId: randomUUID(),
          pdThoughtId: randomUUID(),
          pdLinkId: randomUUID(),
          t1ManifestId: opts.t1Id ?? randomUUID(),
          t2ManifestId: opts.t2Id ?? randomUUID(),
          synonym: `синоним ${stamp}`,
          linkId: randomUUID(),
          permanentId: randomUUID(),
          chronoId: randomUUID(),
          attachmentId: randomUUID(),
          linkAttachmentId: randomUUID(),
          publicationId: randomUUID(),
          shelfId: randomUUID(),
        }
      : {
          ...opts.ids,
          t1ManifestId: opts.t1Id ?? opts.ids.t1ManifestId,
          t2ManifestId: opts.t2Id ?? opts.ids.t2ManifestId,
        };
  const t1Id = ids.t1ManifestId;
  const t2Id = ids.t2ManifestId;
  const prop: NetworkProperty = {
    id: ids.propertyId,
    name: `Свойство ${stamp}`,
    value_type: 'text',
    config: null,
    description: 'свойство импорта',
    created_at: NOW,
    updated_at: NOW,
    created_by: 'seed',
    updated_by: 'seed',
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  };
  const binding = (
    id: string,
    ownerType: 'thought_type' | 'link_type',
    ownerId: string,
  ): PropertyDefinition => ({
    id,
    property_id: ids.propertyId,
    owner_type: ownerType,
    owner_id: ownerId,
    key: prop.name,
    value_type: 'text',
    config: null,
    description: null,
    required: false,
    position: 0,
  });
  const t1: Thought = {
    id: t1Id,
    title: `Импорт T1 ${stamp}${variant === 'v2' ? ' — архив' : ''}`,
    type_id: ids.typeId,
    icon: variant === 'v2' ? '♻️' : '✨',
    icon_kind: 'emoji',
    icon_color: null,
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    synonyms: [],
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: 'seed',
    updated_by: 'seed',
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  } as Thought;
  const t2: Thought = {
    id: t2Id,
    title: `Импорт T2 ${stamp}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_color: null,
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    synonyms: [],
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    created_by: 'seed',
    updated_by: 'seed',
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  } as Thought;
  const publication: Publication = {
    id: ids.publicationId,
    title: `Публикация ${stamp}${variant === 'v2' ? ' — архив' : ''}`,
    subtitle: null,
    summary_md: variant === 'v2' ? 'резюме архива' : 'резюме',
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
    updated_at: NOW,
    created_by: 'seed',
    updated_by: 'seed',
  } as Publication;
  const manifest = minimalManifest({
    thought_types: [thoughtType(ids.typeId, `Тип ${stamp}`, rootThoughtType)],
    link_types: [
      linkType(ids.linkTypeId, `Вперёд ${stamp}`, `Назад ${stamp}`, rootLinkType),
    ],
    properties: [prop],
    type_properties: [
      binding(ids.pdThoughtId, 'thought_type', ids.typeId),
      binding(ids.pdLinkId, 'link_type', ids.linkTypeId),
    ],
    thoughts: [t1, t2],
    thought_synonyms: [
      { thought_id: t1Id, synonym: ids.synonym, synonym_norm: normalizeTitle(ids.synonym) },
    ],
    links: [
      {
        id: ids.linkId,
        source_id: t1Id,
        target_id: t2Id,
        type_id: ids.linkTypeId,
        color: null,
        style: null,
        width: null,
        position: 0,
        active: true,
        marked_for_deletion: false,
        marked_for_deletion_at: null,
        marked_for_deletion_by: null,
        version: 1,
        created_at: NOW,
        updated_at: NOW,
        created_by: 'seed',
        updated_by: 'seed',
        created_at_ms: Date.parse(NOW),
        updated_at_ms: Date.parse(NOW),
      } as EtnxManifest['links'][number],
    ],
    comments: [
      commentRow('thought', t1Id, ids.permanentId, 'permanent', `постоянник ${stamp}`, [
        { owner_type: 'thought', owner_id: t1Id },
      ]),
      commentRow('thought', t1Id, ids.chronoId, 'chronological', `хроно ${stamp}`, [
        { owner_type: 'thought', owner_id: t1Id },
        { owner_type: 'thought', owner_id: t2Id },
      ]),
    ],
    property_values: [
      {
        owner_type: 'thought',
        owner_id: t1Id,
        property_id: ids.propertyId,
        value: `значение ${stamp}`,
        updated_at: NOW,
        created_at_ms: Date.parse(NOW),
        updated_at_ms: Date.parse(NOW),
      } as EtnxManifest['property_values'][number],
      {
        owner_type: 'link',
        owner_id: ids.linkId,
        property_id: ids.propertyId,
        value: `значение связи ${stamp}`,
        updated_at: NOW,
        created_at_ms: Date.parse(NOW),
        updated_at_ms: Date.parse(NOW),
      } as EtnxManifest['property_values'][number],
    ],
    attachments: [
      {
        id: ids.attachmentId,
        owner_type: 'thought',
        owner_id: t1Id,
        kind: 'url',
        url: `https://example.com/${stamp}`,
        file_path: null,
        file_size: null,
        mime_type: null,
        title: `ссылка ${stamp}`,
        description: null,
        icon: null,
        position: 0,
        created_at: NOW,
        created_by: 'seed',
      },
      {
        id: ids.linkAttachmentId,
        owner_type: 'link',
        owner_id: ids.linkId,
        kind: 'url',
        url: `https://example.com/link-${stamp}`,
        file_path: null,
        file_size: null,
        mime_type: null,
        title: `ссылка связи ${stamp}`,
        description: null,
        icon: null,
        position: 0,
        created_at: NOW,
        created_by: 'seed',
      },
    ],
    publications: [publication],
    publication_order: [
      { publication_id: ids.publicationId, node_key: t2Id, position: 0 },
      { publication_id: ids.publicationId, node_key: ids.linkId, position: 1 },
    ],
    publication_exclusions: [
      {
        publication_id: ids.publicationId,
        thought_id: t2Id,
        created_at: NOW,
        created_by: 'seed',
      },
    ],
    shelves: [
      {
        id: ids.shelfId,
        title: `Полка ${stamp}`,
        position: 1,
        version: 1,
        marked_for_deletion: false,
        marked_for_deletion_at: null,
        marked_for_deletion_by: null,
        created_at: NOW,
        created_by: 'seed',
        updated_at: NOW,
        updated_by: 'seed',
      },
    ],
    shelf_items: [
      { shelf_id: ids.shelfId, publication_id: ids.publicationId, position: 0 },
    ],
  });
  return { manifest, ids };
}

describe(
  'импорт .etnx в слой — все писатели (b84c7351)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('сессия слоя: полный новый манифест пишет все секции только в слой; снимок основы не меняется; повтор идемпотентен', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        // Якорь-родитель в основе (виден в слое).
        const anchor = (
          ndb
            .prepare(
              `INSERT INTO thoughts (id, title, title_norm, active, version, created_at, created_by,
                                     updated_at, updated_by, created_at_ms, updated_at_ms)
               VALUES (?, 'Якорь основы', ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              normalizeTitle('Якорь основы'),
              NOW,
              USER,
              NOW,
              USER,
              Date.parse(NOW),
              Date.parse(NOW),
            )
        ).changes;
        assert.equal(anchor, 1);
        const anchorId = (
          ndb.prepare("SELECT id FROM thoughts_v WHERE title = 'Якорь основы' LIMIT 1").get() as {
            id: string;
          }
        ).id;
        const before = baseSnapshot(ndb);

        const stamp = randomUUID().slice(0, 8);
        const { manifest, ids } = fullManifest(ndb, stamp);

        ndb.useLayer(LAYER_A);
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );

        assert.equal(result.thought_types_created, 1);
        assert.equal(result.link_types_created, 1);
        assert.equal(result.properties_created, 1, 'свойство реестра создано');
        assert.equal(result.property_definitions_created, 2, 'обе привязки созданы');
        assert.equal(result.thoughts_created, 2);
        assert.equal(result.links_created, 2, 'ребро манифеста + привязка корня в слое');
        assert.equal(result.chronological_comments_added, 1);
        assert.equal(result.property_values_set, 2);
        assert.equal(result.attachments_imported, 2, 'оба URL-вложения импортированы');
        assert.equal(result.publications_created, 1);
        assert.equal(result.shelves_created, 1);

        const createdT1 = result.thoughtIdRemap.get(ids.t1ManifestId);
        const createdT2 = result.thoughtIdRemap.get(ids.t2ManifestId);
        assert.ok(createdT1 !== undefined && createdT2 !== undefined);
        assert.equal(result.createdThoughtIds.length, 2);
        assert.equal(result.createdLinkIds.length, 2);

        // Все строки — в слое A, в основе их нет.
        for (const [table, id] of [
          ['thought_types', ids.typeId],
          ['link_types', ids.linkTypeId],
          ['properties', ids.propertyId],
          ['type_properties', ids.pdThoughtId],
          ['type_properties', ids.pdLinkId],
          ['thoughts', createdT1],
          ['thoughts', createdT2],
          ['links', ids.linkId],
          ['comments', ids.permanentId],
          ['comments', ids.chronoId],
          ['attachments', ids.attachmentId],
          ['attachments', ids.linkAttachmentId],
          ['publications', ids.publicationId],
          ['shelves', ids.shelfId],
        ] as const) {
          const layerRow = physicalRow(ndb, table, id, LAYER_A);
          assert.ok(layerRow !== undefined, `${table} ${id} лежит в слое A`);
          assert.equal(layerRow.deleted, 0, `${table} ${id} живая в слое`);
          assert.equal(physicalRow(ndb, table, id, BASE_LAYER_ID), undefined, `${table} ${id} не в основе`);
        }

        const synRows = ndb
          .prepare('SELECT layer_id, deleted FROM thought_synonyms WHERE thought_id = ? AND synonym_norm = ?')
          .all(createdT1, normalizeTitle(ids.synonym)) as Array<{ layer_id: string; deleted: number }>;
        assert.deepEqual(synRows, [{ layer_id: LAYER_A, deleted: 0 }]);

        // Привязка корня — ребро в слое.
        const rootLinkId = result.createdLinkIds.find((id) => id !== ids.linkId);
        assert.ok(rootLinkId !== undefined, 'id привязки корня в createdLinkIds');
        const rootLink = physicalRow(ndb, 'links', rootLinkId, LAYER_A);
        assert.ok(rootLink !== undefined);
        assert.equal(rootLink.source_id, anchorId);
        assert.equal(rootLink.target_id, createdT1);
        assert.equal(rootLink.type_id, null);
        assert.equal(physicalRow(ndb, 'links', rootLinkId, BASE_LAYER_ID), undefined);

        // Хронология: две привязки-мысли — обе в слое.
        const targets = ndb
          .prepare(
            'SELECT owner_type, owner_id, deleted FROM comment_targets WHERE comment_id = ? AND layer_id = ? ORDER BY owner_id',
          )
          .all(ids.chronoId, LAYER_A) as Array<{ owner_type: string; owner_id: string; deleted: number }>;
        assert.deepEqual(
          targets.map((t) => `${t.owner_type}:${t.owner_id}`).sort(),
          [`thought:${createdT1}`, `thought:${createdT2}`].sort(),
        );
        assert.ok(targets.every((t) => t.deleted === 0));

        // Значения свойств — в слое, с ожидаемыми значениями.
        const pvThoughtId = propertyValueId('thought', createdT1, ids.propertyId);
        const pvLinkId = propertyValueId('link', ids.linkId, ids.propertyId);
        const pvThought = physicalRow(ndb, 'property_values', pvThoughtId, LAYER_A);
        assert.ok(pvThought !== undefined);
        assert.equal(pvThought.value_text, `значение ${stamp}`);
        const pvLink = physicalRow(ndb, 'property_values', pvLinkId, LAYER_A);
        assert.ok(pvLink !== undefined);
        assert.equal(pvLink.value_text, `значение связи ${stamp}`);
        assert.equal(physicalRow(ndb, 'property_values', pvThoughtId, BASE_LAYER_ID), undefined);

        // Владения вложений — в слое.
        const owners = ndb
          .prepare(
            `SELECT attachment_id, owner_type, owner_id, layer_id, deleted
               FROM attachment_owners WHERE attachment_id IN (?, ?) ORDER BY attachment_id`,
          )
          .all(ids.attachmentId, ids.linkAttachmentId) as Array<{
          attachment_id: string;
          owner_type: string;
          owner_id: string;
          layer_id: string;
          deleted: number;
        }>;
        assert.equal(owners.length, 2);
        for (const o of owners) {
          assert.equal(o.layer_id, LAYER_A);
          assert.equal(o.deleted, 0);
        }
        assert.ok(owners.some((o) => o.owner_type === 'thought' && o.owner_id === createdT1));
        assert.ok(owners.some((o) => o.owner_type === 'link' && o.owner_id === ids.linkId));

        // Публикация/порядок/исключение/полка/состав — в слое.
        const pub = physicalRow(ndb, 'publications', ids.publicationId, LAYER_A);
        assert.ok(pub !== undefined);
        assert.equal(pub.title, `Публикация ${stamp}`);
        assert.equal(pub.deleted, 0);
        const orderThought = publicationOrderId(ids.publicationId, createdT2);
        const orderLink = publicationOrderId(ids.publicationId, ids.linkId);
        for (const orderId of [orderThought, orderLink]) {
          const row = physicalRow(ndb, 'publication_order', orderId, LAYER_A);
          assert.ok(row !== undefined, `publication_order ${orderId} в слое`);
          assert.equal(row.deleted, 0);
        }
        const exclusionId = publicationExclusionId(ids.publicationId, createdT2);
        const exclusion = physicalRow(ndb, 'publication_exclusions', exclusionId, LAYER_A);
        assert.ok(exclusion !== undefined);
        assert.equal(exclusion.deleted, 0);
        const shelf = physicalRow(ndb, 'shelves', ids.shelfId, LAYER_A);
        assert.ok(shelf !== undefined);
        assert.equal(shelf.title, `Полка ${stamp}`);
        const itemId = shelfItemId(ids.shelfId, ids.publicationId);
        const shelfItem = physicalRow(ndb, 'shelf_items', itemId, LAYER_A);
        assert.ok(shelfItem !== undefined);
        assert.equal(shelfItem.deleted, 0);

        assert.equal(baseSnapshot(ndb), before, 'снимок основы до и после совпадает');

        // Повтор того же манифеста в слой: строк не прибавляется, основа та же.
        const countsBefore = ['thought_types', 'link_types', 'properties', 'type_properties', 'thoughts', 'links', 'comments', 'comment_targets', 'property_values', 'attachments', 'attachment_owners', 'publications', 'publication_order', 'publication_exclusions', 'shelves', 'shelf_items'].map(
          (t) => layerTableCount(ndb, t, LAYER_A),
        );
        const again = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );
        assert.equal(again.thoughts_created, 0);
        assert.equal(again.links_created, 0, 'повтор не создаёт связей');
        assert.equal(again.attachments_imported, 0);
        assert.equal(again.attachments_skipped, 2);
        assert.equal(again.publications_created, 0);
        assert.equal(again.publications_updated, 1);
        assert.equal(again.shelves_created, 0);
        assert.equal(again.shelves_updated, 1);
        const countsAfter = ['thought_types', 'link_types', 'properties', 'type_properties', 'thoughts', 'links', 'comments', 'comment_targets', 'property_values', 'attachments', 'attachment_owners', 'publications', 'publication_order', 'publication_exclusions', 'shelves', 'shelf_items'].map(
          (t) => layerTableCount(ndb, t, LAYER_A),
        );
        assert.deepEqual(countsAfter, countsBefore, 'повтор не добавил строк в слой');
        assert.equal(baseSnapshot(ndb), before, 'повтор в слой основа не меняет');
      } finally {
        ndb.close();
      }
    });

    it('сессия слоя: надгробия всех сущностей слоя восстанавливаются данными архива без дубля', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = (
          ndb
            .prepare(
              `INSERT INTO thoughts (id, title, title_norm, active, version, created_at, created_by,
                                     updated_at, updated_by, created_at_ms, updated_at_ms)
               VALUES (?, 'Якорь основы', ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              normalizeTitle('Якорь основы'),
              NOW,
              USER,
              NOW,
              USER,
              Date.parse(NOW),
              Date.parse(NOW),
            )
        ).changes;
        assert.equal(anchor, 1);
        const anchorId = (
          ndb.prepare("SELECT id FROM thoughts_v WHERE title = 'Якорь основы' LIMIT 1").get() as {
            id: string;
          }
        ).id;
        const stamp = randomUUID().slice(0, 8);
        const { manifest: v1, ids } = fullManifest(ndb, stamp, { variant: 'v1' });
        const first = applyManifest(
          ndb,
          v1,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );
        const createdT1 = first.thoughtIdRemap.get(ids.t1ManifestId);
        const createdT2 = first.thoughtIdRemap.get(ids.t2ManifestId);
        assert.ok(createdT1 !== undefined && createdT2 !== undefined);
        const before = baseSnapshot(ndb);

        // Собираем id фактических строк основы для всех сущностей манифеста.
        const synonymId = (
          ndb
            .prepare('SELECT id FROM thought_synonyms WHERE thought_id = ? AND layer_id = ? LIMIT 1')
            .get(createdT1, BASE_LAYER_ID) as { id: string }
        ).id;
        const chronoTargetIds = (
          ndb
            .prepare('SELECT id FROM comment_targets WHERE comment_id = ? AND layer_id = ? ORDER BY id')
            .all(ids.chronoId, BASE_LAYER_ID) as Array<{ id: string }>
        ).map((r) => r.id);
        const permanentTargetIds = (
          ndb
            .prepare('SELECT id FROM comment_targets WHERE comment_id = ? AND layer_id = ?')
            .all(ids.permanentId, BASE_LAYER_ID) as Array<{ id: string }>
        ).map((r) => r.id);
        assert.equal(chronoTargetIds.length, 2);
        assert.equal(permanentTargetIds.length, 1);
        const pvIds = (
          ndb
            .prepare(
              'SELECT id FROM property_values WHERE property_id = ? AND layer_id = ? ORDER BY id',
            )
            .all(ids.propertyId, BASE_LAYER_ID) as Array<{ id: string }>
        ).map((r) => r.id);
        assert.equal(pvIds.length, 2);
        const ownerIds = (
          ndb
            .prepare(
              'SELECT id FROM attachment_owners WHERE attachment_id IN (?, ?) AND layer_id = ?',
            )
            .all(ids.attachmentId, ids.linkAttachmentId, BASE_LAYER_ID) as Array<{ id: string }>
        ).map((r) => r.id);
        assert.equal(ownerIds.length, 2);
        const orderIds = [
          publicationOrderId(ids.publicationId, createdT2),
          publicationOrderId(ids.publicationId, ids.linkId),
        ];
        const exclusionId = publicationExclusionId(ids.publicationId, createdT2);
        const shelfItemIdValue = shelfItemId(ids.shelfId, ids.publicationId);

        // Надгробия в слое A для всех сущностей манифеста.
        // Связи — до мыслей: links_v скрывает ребро, у которого конец скрыт надгробием.
        ndb.useLayer(LAYER_A);
        for (const [table, idsToTombstone] of [
          ['thought_types', [ids.typeId]],
          ['link_types', [ids.linkTypeId]],
          ['properties', [ids.propertyId]],
          ['type_properties', [ids.pdThoughtId, ids.pdLinkId]],
          ['links', [ids.linkId]],
          ['thought_synonyms', [synonymId]],
          ['thoughts', [createdT1, createdT2]],
          ['comments', [ids.permanentId, ids.chronoId]],
          ['comment_targets', [...chronoTargetIds, ...permanentTargetIds]],
          ['property_values', pvIds],
          ['attachments', [ids.attachmentId, ids.linkAttachmentId]],
          ['attachment_owners', ownerIds],
          ['publications', [ids.publicationId]],
          ['publication_order', orderIds],
          ['publication_exclusions', [exclusionId]],
          ['shelves', [ids.shelfId]],
          ['shelf_items', [shelfItemIdValue]],
        ] as Array<[string, string[]]>) {
          for (const id of idsToTombstone) {
            assert.equal(
              materializeTombstone(ndb, table as never, id),
              true,
              `надгробие ${table} ${id} создано в слое`,
            );
            const row = physicalRow(ndb, table, id, LAYER_A);
            assert.ok(row !== undefined && row.deleted === 1, `${table} ${id} tombstone в слое`);
          }
        }
        assert.equal(baseSnapshot(ndb), before, 'надгробия слоя основу не меняют');

        // Архив v2 адресует те же id (мыслей — фактические id основы).
        const { manifest: v2 } = fullManifest(ndb, stamp, {
          ids,
          t1Id: createdT1,
          t2Id: createdT2,
          variant: 'v2',
        });
        const restored = applyManifest(
          ndb,
          v2,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );
        assert.equal(restored.thoughts_created, 0, 'дубль мысли не создан');
        assert.equal(restored.thoughts_updated, 2, 'обе мысли восстановлены как обновление');
        assert.deepEqual(
          [...restored.updatedThoughtIds].sort(),
          [createdT1, createdT2].sort(),
          'восстановленные мысли — в updatedThoughtIds',
        );
        assert.ok(restored.updatedThoughtIds.includes(createdT1));

        // Все строки слоя живы, данные — из архива; дублей нет.
        const expectedRows: Array<[string, string]> = [
          ['thought_types', ids.typeId],
          ['link_types', ids.linkTypeId],
          ['properties', ids.propertyId],
          ['type_properties', ids.pdThoughtId],
          ['type_properties', ids.pdLinkId],
          ['thoughts', createdT1],
          ['thoughts', createdT2],
          ['thought_synonyms', synonymId],
          ['links', ids.linkId],
          ['comments', ids.permanentId],
          ['comments', ids.chronoId],
          ['comment_targets', chronoTargetIds[0]!],
          ['comment_targets', chronoTargetIds[1]!],
          ['comment_targets', permanentTargetIds[0]!],
          ['property_values', pvIds[0]!],
          ['property_values', pvIds[1]!],
          ['attachments', ids.attachmentId],
          ['attachments', ids.linkAttachmentId],
          ['attachment_owners', ownerIds[0]!],
          ['attachment_owners', ownerIds[1]!],
          ['publications', ids.publicationId],
          ['publication_order', orderIds[0]!],
          ['publication_order', orderIds[1]!],
          ['publication_exclusions', exclusionId],
          ['shelves', ids.shelfId],
          ['shelf_items', shelfItemIdValue],
        ];
        for (const [table, id] of expectedRows) {
          const row = physicalRow(ndb, table, id, LAYER_A);
          assert.ok(row !== undefined, `${table} ${id} в слое`);
          assert.equal(row.deleted, 0, `${table} ${id} оживлён данными архива`);
        }
        assert.equal(
          (physicalRow(ndb, 'thoughts', createdT1, LAYER_A) ?? {}).title,
          `Импорт T1 ${stamp} — архив`,
        );
        assert.equal(
          (physicalRow(ndb, 'thoughts', createdT1, LAYER_A) ?? {}).icon,
          '♻️',
        );
        assert.equal(
          (physicalRow(ndb, 'publications', ids.publicationId, LAYER_A) ?? {}).title,
          `Публикация ${stamp} — архив`,
        );
        // Дублей той же сущности в слое нет.
        for (const [table, whereCol, value] of [
          ['thoughts', 'title', `Импорт T1 ${stamp} — архив`],
          ['publications', 'id', ids.publicationId],
          ['shelves', 'title', `Полка ${stamp}`],
        ] as const) {
          const n = (
            ndb
              .prepare(`SELECT COUNT(*) AS c FROM "${table}" WHERE ${whereCol} = ? AND layer_id = ?`)
              .get(value, LAYER_A) as { c: number }
          ).c;
          assert.equal(n, 1, `${table}: ровно одна строка в слое`);
        }
        assert.equal(baseSnapshot(ndb), before, 'восстановление в слое основа не меняет');
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(
          (ndb.prepare('SELECT title FROM thoughts_v WHERE id = ?').get(createdT1) as { title: string })
            .title,
          `Импорт T1 ${stamp}`,
          'основа сохранила свою редакцию',
        );
      } finally {
        ndb.close();
      }
    });

    it('сессия основы: обновление всех сущностей не меняет строки дочернего слоя', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = (
          ndb
            .prepare(
              `INSERT INTO thoughts (id, title, title_norm, active, version, created_at, created_by,
                                     updated_at, updated_by, created_at_ms, updated_at_ms)
               VALUES (?, 'Якорь основы', ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              normalizeTitle('Якорь основы'),
              NOW,
              USER,
              NOW,
              USER,
              Date.parse(NOW),
              Date.parse(NOW),
            )
        ).changes;
        assert.equal(anchor, 1);
        const anchorId = (
          ndb.prepare("SELECT id FROM thoughts_v WHERE title = 'Якорь основы' LIMIT 1").get() as {
            id: string;
          }
        ).id;
        const stamp = randomUUID().slice(0, 8);
        const { manifest: v1, ids } = fullManifest(ndb, stamp, { variant: 'v1' });
        const first = applyManifest(
          ndb,
          v1,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );
        const createdT1 = first.thoughtIdRemap.get(ids.t1ManifestId);
        const createdT2 = first.thoughtIdRemap.get(ids.t2ManifestId);
        assert.ok(createdT1 !== undefined && createdT2 !== undefined);
        const pvThoughtIdValue = propertyValueId('thought', createdT1, ids.propertyId);
        const pvLinkIdValue = propertyValueId('link', ids.linkId, ids.propertyId);
        const orderId = publicationOrderId(ids.publicationId, createdT2);
        const shelfItemIdValue = shelfItemId(ids.shelfId, ids.publicationId);

        // Слой A: свои редакции строк (тени/значения) для всех обновляемых таблиц.
        ndb.useLayer(LAYER_A);
        for (const [table, id] of [
          ['publications', ids.publicationId],
          ['shelves', ids.shelfId],
          ['property_values', pvThoughtIdValue],
          ['property_values', pvLinkIdValue],
          ['publication_order', orderId],
          ['shelf_items', shelfItemIdValue],
          ['attachments', ids.attachmentId],
          ['links', ids.linkId],
          ['thought_types', ids.typeId],
          ['link_types', ids.linkTypeId],
          ['properties', ids.propertyId],
          ['type_properties', ids.pdThoughtId],
        ] as const) {
          materializeShadow(ndb, table as never, id);
        }
        ndb
          .prepare("UPDATE publications SET title = 'Слой-публикация' WHERE id = ? AND layer_id = ?")
          .run(ids.publicationId, LAYER_A);
        ndb
          .prepare("UPDATE shelves SET title = 'Слой-полка', title_key = ? WHERE id = ? AND layer_id = ?")
          .run(normalizeTitle('Слой-полка'), ids.shelfId, LAYER_A);
        ndb
          .prepare("UPDATE property_values SET value_text = 'слой-значение' WHERE id = ? AND layer_id = ?")
          .run(pvThoughtIdValue, LAYER_A);
        ndb
          .prepare('UPDATE property_values SET value_text = ? WHERE id = ? AND layer_id = ?')
          .run('слой-значение-связи', pvLinkIdValue, LAYER_A);
        ndb
          .prepare('UPDATE publication_order SET position = 99 WHERE id = ? AND layer_id = ?')
          .run(orderId, LAYER_A);
        ndb
          .prepare('UPDATE shelf_items SET position = 99 WHERE id = ? AND layer_id = ?')
          .run(shelfItemIdValue, LAYER_A);
        ndb
          .prepare("UPDATE attachments SET title = 'Слой-вложение' WHERE id = ? AND layer_id = ?")
          .run(ids.attachmentId, LAYER_A);
        ndb
          .prepare("UPDATE links SET color = '#ffffff' WHERE id = ? AND layer_id = ?")
          .run(ids.linkId, LAYER_A);
        ndb
          .prepare("UPDATE thought_types SET description = 'слой-тип' WHERE id = ? AND layer_id = ?")
          .run(ids.typeId, LAYER_A);
        ndb
          .prepare("UPDATE link_types SET description = 'слой-тип-связи' WHERE id = ? AND layer_id = ?")
          .run(ids.linkTypeId, LAYER_A);
        ndb
          .prepare("UPDATE properties SET description = 'слой-свойство' WHERE id = ? AND layer_id = ?")
          .run(ids.propertyId, LAYER_A);
        ndb
          .prepare('UPDATE type_properties SET position = 77 WHERE id = ? AND layer_id = ?')
          .run(ids.pdThoughtId, LAYER_A);
        const layerBefore = layerSnapshot(ndb, LAYER_A);

        // Основа: импорт v2 обновляет те же сущности.
        ndb.useLayer(BASE_LAYER_ID);
        const { manifest: v2 } = fullManifest(ndb, stamp, {
          ids,
          t1Id: createdT1,
          t2Id: createdT2,
          variant: 'v2',
        });
        const result = applyManifest(
          ndb,
          v2,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchorId },
          log,
        );
        assert.equal(result.thoughts_updated, 2);
        assert.equal(
          (physicalRow(ndb, 'publications', ids.publicationId, BASE_LAYER_ID) ?? {}).title,
          `Публикация ${stamp} — архив`,
        );
        assert.equal(
          (physicalRow(ndb, 'property_values', pvThoughtIdValue, BASE_LAYER_ID) ?? {}).value_text,
          `значение ${stamp}`,
        );

        // Строки дочернего слоя не тронуты.
        assert.equal(layerSnapshot(ndb, LAYER_A), layerBefore, 'снимок строк слоя A не изменился');
        ndb.useLayer(LAYER_A);
        assert.equal(
          (physicalRow(ndb, 'publications', ids.publicationId, LAYER_A) ?? {}).title,
          'Слой-публикация',
        );
        assert.equal(
          (physicalRow(ndb, 'shelves', ids.shelfId, LAYER_A) ?? {}).title,
          'Слой-полка',
        );
        assert.equal(
          (physicalRow(ndb, 'property_values', pvThoughtIdValue, LAYER_A) ?? {}).value_text,
          'слой-значение',
        );
        assert.equal(
          (physicalRow(ndb, 'attachments', ids.attachmentId, LAYER_A) ?? {}).title,
          'Слой-вложение',
        );
      } finally {
        ndb.close();
      }
    });

    it('сессия слоя: конфликт имени полки — доменная VALIDATION_ERROR с адресом сущности, без сырого SQLITE_CONSTRAINT', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = (
          ndb
            .prepare(
              `INSERT INTO thoughts (id, title, title_norm, active, version, created_at, created_by,
                                     updated_at, updated_by, created_at_ms, updated_at_ms)
               VALUES (?, 'Якорь основы', ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              normalizeTitle('Якорь основы'),
              NOW,
              USER,
              NOW,
              USER,
              Date.parse(NOW),
              Date.parse(NOW),
            )
        ).changes;
        assert.equal(anchor, 1);
        const anchorId = (
          ndb.prepare("SELECT id FROM thoughts_v WHERE title = 'Якорь основы' LIMIT 1").get() as {
            id: string;
          }
        ).id;

        const title = `Занятая полка ${randomUUID().slice(0, 6)}`;
        ndb.useLayer(LAYER_A);
        createShelf(ndb, { title }, USER);
        const before = baseSnapshot(ndb);
        const layerBefore = layerSnapshot(ndb, LAYER_A);

        const newShelfId = randomUUID();
        const manifest = minimalManifest({
          shelves: [
            {
              id: newShelfId,
              title,
              position: 2,
              version: 1,
              marked_for_deletion: false,
              marked_for_deletion_at: null,
              marked_for_deletion_by: null,
              created_at: NOW,
              created_by: 'seed',
              updated_at: NOW,
              updated_by: 'seed',
            },
          ],
        });
        assert.throws(
          () =>
            applyManifest(
              ndb,
              manifest,
              new Map(),
              { actorUserId: USER, parentThoughtId: anchorId },
              log,
            ),
          (err: unknown) => {
            assert.ok(err instanceof EtnError, 'доменная ошибка, не SqliteError');
            assert.equal(err.code, 'VALIDATION_ERROR');
            const details = (err.details ?? {}) as Record<string, unknown>;
            assert.equal(details.entity_type, 'shelf');
            assert.equal(details.entity_id, newShelfId);
            return true;
          },
        );
        assert.equal(layerSnapshot(ndb, LAYER_A), layerBefore, 'откат: строки слоя не изменились');
        assert.equal(baseSnapshot(ndb), before, 'откат: основа не изменилась');
      } finally {
        ndb.close();
      }
    });
  },
);
