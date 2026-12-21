/**
 * Импорт `.etnx` — задача C `ba668183`: слияние остальных сущностей
 * (техпроект `6d4161de` ред. 9, норма `09443c54` v6, требование `6679e3d3` v5).
 *
 * Покрываются правила:
 *   * Q7 — типы мыслей/связей, реестр свойств и привязки: по ID обновление
 *     полями архива; по имени reuse без перезаписи + `type_name_mismatch` /
 *     `property_name_mismatch`; привязки по естественному ключу
 *     (`binding_name_mismatch`), отсутствующая привязка добавляется; при
 *     расхождении `value_type` по ID значение не меняется; надгробия слоя
 *     оживают с `id_tombstone_restored`; `type_property_overrides_skipped`;
 *   * Q8/Q9/Q18 — связи: совпадение по ID/тройке сливает данные
 *     владельца-связи, защищённые поля приёмника не перезаписываются
 *     (`property_value_conflict`); надгробие ребра восстанавливается с
 *     `created_at` без изменений и `updated_at` — момент импорта; повтор
 *     идемпотентен; вложения связей пропускаются (`link_attachment_skipped`);
 *   * Q15 — публикации и полки: по ID, затем по нормализованному названию;
 *     совпавшая обновляется всеми полями архива, кроме ID; remap фактических
 *     id в порядок/исключения/состав/вложения; надгробия слоя оживают;
 *   * Q11 — хронология со смешанными целями: цель-связь отбрасывается с
 *     пометкой в тексте (имя типа + ID), запись без цели-мысли пропускается
 *     целиком с предупреждением;
 *   * `ImportResult` несёт `updatedLinkIds` и id вложений; REST и MCP
 *     публикуют `link.updated` / `attachment.created` и пишут журнал
 *     активности.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import archiver from 'archiver';

import {
  BASE_LAYER_ID,
  ETNX_VERSION,
  type Comment,
  type CommentTarget,
  type EtnxManifest,
  type EtnxManifestProperty,
  type EtnxShelf,
  type ImportWarning,
  type LinkType,
  type PropertyDefinition,
  type Publication,
  type Thought,
  type ThoughtType,
} from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';

import { createInMemoryNetworkDb, openNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { materializeTombstone } from '../src/db/layer-write.js';
import {
  publicationExclusionId,
  publicationOrderId,
  shelfItemId,
} from '../src/db/publication-id.js';
import { parseManifest } from '../src/domain/etnx-format.js';
import { applyManifest, type ImportResult } from '../src/domain/import-service.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import { createLink, getLink } from '../src/domain/link-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import {
  createNetworkProperty,
  createTypeProperty,
  getPropertyValues,
} from '../src/domain/property-service.js';
import { createPublication, createShelf } from '../src/domain/publication-service.js';
import { createThought, getThought } from '../src/domain/thought-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLogger } from '../src/logger.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
} from './rest-helpers.js';

const USER = 'user-import-merge-entities';
const log = createLogger('silent');
const NOW = '2026-02-03T04:05:06.000Z';
const LAYER_A = '55555555-5555-4555-8555-555555555552';

function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: NOW,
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

function makeThoughtType(
  id: string,
  name: string,
  parentId: string | null,
  overrides: Partial<ThoughtType> = {},
): ThoughtType {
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
    created_by: USER,
    ...overrides,
  };
}

function makeLinkType(
  id: string,
  forward: string,
  reverse: string,
  parentId: string | null,
  overrides: Partial<LinkType> = {},
): LinkType {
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
    created_by: USER,
    ...overrides,
  };
}

function makeProperty(
  id: string,
  name: string,
  overrides: Partial<EtnxManifestProperty> = {},
): EtnxManifestProperty {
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
    ...overrides,
  };
}

function makeBinding(
  id: string,
  ownerType: 'thought_type' | 'link_type',
  ownerId: string,
  propertyId: string,
  overrides: Partial<PropertyDefinition> = {},
): PropertyDefinition {
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    property_id: propertyId,
    key: 'binding',
    value_type: 'text',
    config: null,
    required: false,
    position: 0,
    side: null,
    description: null,
    ...overrides,
  };
}

function makeLink(
  id: string,
  sourceId: string,
  targetId: string,
  overrides: Partial<EtnxManifest['links'][number]> = {},
): EtnxManifest['links'][number] {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    type_id: null,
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
    ...overrides,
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
    title: null,
    body_md: bodyMd,
    body_html: renderMarkdown(bodyMd),
    valid_from: NOW,
    valid_to: kind === 'permanent' ? null : NOW,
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

function makePropertyValue(
  ownerType: 'thought' | 'link',
  ownerId: string,
  propertyId: string,
  value: string | string[] | null,
): EtnxManifest['property_values'][number] {
  return {
    owner_type: ownerType,
    owner_id: ownerId,
    property_id: propertyId,
    value,
    updated_at: NOW,
    created_at_ms: Date.parse(NOW),
    updated_at_ms: Date.parse(NOW),
  } as unknown as EtnxManifest['property_values'][number];
}

function makeAttachment(
  ownerType: 'thought' | 'link' | 'publication',
  ownerId: string,
  id: string,
  fields: Partial<EtnxManifest['attachments'][number]> = {},
): EtnxManifest['attachments'][number] {
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    kind: 'url',
    url: `https://example.com/${id}`,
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

function makePublication(
  id: string,
  title: string,
  overrides: Partial<Publication> = {},
): Publication {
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
    ...overrides,
  };
}

function makeShelf(id: string, title: string, overrides: Partial<EtnxShelf> = {}): EtnxShelf {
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
    ...overrides,
  };
}

function insertLayerA(ndb: NetworkDb): void {
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, NOW, NOW);
}

function apply(
  ndb: NetworkDb,
  manifest: EtnxManifest,
  parentThoughtId: string,
  actorUserId: string = USER,
): ImportResult {
  return applyManifest(
    ndb,
    manifest,
    new Map(),
    { actorUserId, parentThoughtId },
    log,
  );
}

function warningsOf(
  warnings: readonly ImportWarning[],
  code: string,
  entityId?: string,
): ImportWarning[] {
  return warnings.filter(
    (w) => w.code === code && (entityId === undefined || w.entity_id === entityId),
  );
}

function findWarning(
  warnings: readonly ImportWarning[],
  code: string,
  entityId?: string,
): ImportWarning | undefined {
  return warningsOf(warnings, code, entityId)[0];
}

function buildZipBuffer(manifest: EtnxManifest): Promise<Buffer> {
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
  void archive.finalize();
  return done;
}

describe(
  'импорт .etnx — слияние остальных сущностей (C ba668183)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('Q7: типы мыслей и связей — по ID обновление полями архива, по имени reuse без перезаписи + type_name_mismatch', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q7 типы якорь' }, USER);
        const rootTT = (
          ndb.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as {
            id: string;
          }
        ).id;
        const rootLT = (
          ndb.prepare('SELECT id FROM link_types_v WHERE is_root = 1 LIMIT 1').get() as {
            id: string;
          }
        ).id;

        // Тип мысли по ID: поля архива обновляют строку (имя тоже).
        const localType = createThoughtType(
          ndb,
          { name: 'Q7 Тип локальный', icon: '🟦' },
          USER,
        );
        const archiveType = makeThoughtType(localType.id, 'Q7 Тип архивный', rootTT, {
          icon: '🟥',
          description: 'из архива',
          version: 4,
        });
        // Тип мысли по имени: другой id, имя совпадает нормализованно.
        const byNameType = createThoughtType(ndb, { name: 'Q7 Тип по имени' }, USER);
        const archiveByNameId = randomUUID();
        const archiveByName = makeThoughtType(
          archiveByNameId,
          '  q7 тип ПО ИМЕНИ ',
          rootTT,
          { icon: '♣', description: 'описание архива' },
        );
        // Тип связи по ID.
        const localLT = createLinkType(
          ndb,
          { name_forward: 'Q7 идёт', name_reverse: 'Q7 обратно' },
          USER,
        );
        const archiveLT = makeLinkType(
          localLT.id,
          'Q7 идёт архив',
          'Q7 обратно архив',
          rootLT,
          { color: '#123456', style: 'dashed', width: 2, description: 'архив ЛТ', version: 3 },
        );
        // Тип связи по имени.
        const localLTByName = createLinkType(
          ndb,
          { name_forward: 'Q7 связь', name_reverse: 'Q7 связь обратно', style: 'dotted' },
          USER,
        );
        const archiveLTByName = makeLinkType(
          randomUUID(),
          '  q7 СВЯЗЬ ',
          'q7 связь ОБРАТНО',
          rootLT,
          { color: '#abcdef', description: 'описание ЛТ по имени' },
        );

        const thoughtId = randomUUID();
        const manifest = minimalManifest({
          thought_types: [archiveType, archiveByName],
          link_types: [archiveLT, archiveLTByName],
          thoughts: [
            makeThought(thoughtId, 'Q7 мысль типа по имени', { type_id: archiveByNameId }),
          ],
        });
        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.thought_types_created, 0);
        assert.equal(result.thought_types_reused, 2, 'оба типа мысли переиспользованы');
        assert.equal(result.link_types_created, 0);
        assert.equal(result.link_types_reused, 2, 'оба типа связи переиспользованы');

        // По ID: поля архива применены, предупреждений нет.
        const updatedType = ndb
          .prepare('SELECT name, icon, description, version FROM thought_types_v WHERE id = ?')
          .get(localType.id) as {
          name: string;
          icon: string | null;
          description: string | null;
          version: number;
        };
        assert.equal(updatedType.name, 'Q7 Тип архивный');
        assert.equal(updatedType.icon, '🟥');
        assert.equal(updatedType.description, 'из архива');
        assert.equal(updatedType.version, 4);
        assert.deepEqual(warningsOf(result.warnings, 'type_name_mismatch', localType.id), []);

        // По имени: локальный тип не перезаписан, расхождения — предупреждения.
        const localByName = ndb
          .prepare('SELECT name, icon, description FROM thought_types_v WHERE id = ?')
          .get(byNameType.id) as { name: string; icon: string | null; description: string | null };
        assert.equal(localByName.name, 'Q7 Тип по имени', 'Q7: локальное имя сохранено');
        assert.equal(localByName.icon, null, 'Q7: локальные атрибуты не перезаписаны');
        assert.equal(localByName.description, null);
        const typeWarnings = warningsOf(result.warnings, 'type_name_mismatch', byNameType.id);
        assert.ok(
          typeWarnings.some(
            (w) =>
              w.entity_type === 'thought_type' &&
              w.details?.field === 'icon' &&
              w.details.existing_value === null &&
              w.details.imported_value === '♣',
          ),
          'type_name_mismatch по icon с адресом фактического типа',
        );
        assert.ok(
          typeWarnings.some(
            (w) =>
              w.details?.field === 'description' &&
              w.details.existing_value === null &&
              w.details.imported_value === 'описание архива',
          ),
          'type_name_mismatch по description',
        );

        // Тип связи по ID обновлён.
        const updatedLT = ndb
          .prepare(
            'SELECT name_forward, name_reverse, color, style, width, description, version FROM link_types_v WHERE id = ?',
          )
          .get(localLT.id) as {
          name_forward: string;
          name_reverse: string;
          color: string | null;
          style: string;
          width: number;
          description: string | null;
          version: number;
        };
        assert.equal(updatedLT.name_forward, 'Q7 идёт архив');
        assert.equal(updatedLT.name_reverse, 'Q7 обратно архив');
        assert.equal(updatedLT.color, '#123456');
        assert.equal(updatedLT.style, 'dashed');
        assert.equal(updatedLT.width, 2);
        assert.equal(updatedLT.version, 3);

        // Тип связи по имени не перезаписан, расхождения адресованы.
        const localLTByNameRow = ndb
          .prepare('SELECT name_forward, color, style, description FROM link_types_v WHERE id = ?')
          .get(localLTByName.id) as {
          name_forward: string;
          color: string | null;
          style: string;
          description: string | null;
        };
        assert.equal(localLTByNameRow.name_forward, 'Q7 связь');
        assert.equal(localLTByNameRow.color, null);
        assert.equal(localLTByNameRow.style, 'dotted');
        assert.equal(localLTByNameRow.description, null);
        const ltWarnings = warningsOf(result.warnings, 'type_name_mismatch', localLTByName.id);
        assert.ok(
          ltWarnings.some(
            (w) =>
              w.entity_type === 'link_type' &&
              w.details?.field === 'color' &&
              w.details.existing_value === null &&
              w.details.imported_value === '#abcdef',
          ),
          'type_name_mismatch типа связи по color',
        );
        assert.ok(
          ltWarnings.some(
            (w) => w.details?.field === 'style' && w.details.existing_value === 'dotted',
          ),
          'type_name_mismatch типа связи по style',
        );

        // Мысль архива получила локальный тип, совпавший по имени.
        const importedThought = getThought(ndb, result.thoughtIdRemap.get(thoughtId) ?? '');
        assert.ok(importedThought !== null);
        assert.equal(importedThought.type_id, byNameType.id, 'remap type_id по имени');
      } finally {
        ndb.close();
      }
    });

    it('Q7: свойства по ID и по имени — value_type по ID не обновляется, по имени локальные атрибуты сохраняются', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q7 свойства якорь' }, USER);

        // Свойство по ID: значение типа не меняется, расхождение — warning.
        const localById = createNetworkProperty(
          ndb,
          { name: 'Q7 Свойство по id', value_type: 'text', description: 'локальное' },
          USER,
        );
        const archiveById = makeProperty(localById.id, 'Q7 Свойство по id v2', {
          value_type: 'number',
          config: { default_value: 7 },
          description: 'архивное',
        });

        // Свойство по имени: локальные name/value_type/config/description
        // сохраняются, каждое расхождение — property_name_mismatch.
        const localByName = createNetworkProperty(
          ndb,
          {
            name: 'Q7 Свойство по имени',
            value_type: 'text',
            config: { default_value: 'лок' },
            description: 'лок описание',
          },
          USER,
        );
        const archiveByName = makeProperty(randomUUID(), '  q7 свойство ПО ИМЕНИ ', {
          value_type: 'number',
          config: { default_value: 9 },
          description: 'арх описание',
        });

        const result = apply(
          ndb,
          minimalManifest({ properties: [archiveById, archiveByName] }),
          anchor.id,
        );
        assert.equal(result.properties_created, 0, 'оба свойства переиспользованы');

        // По ID: name/config/description из архива, value_type — локальный.
        const updated = ndb
          .prepare('SELECT name, value_type, config, description FROM properties_v WHERE id = ?')
          .get(localById.id) as {
          name: string;
          value_type: string;
          config: string | null;
          description: string | null;
        };
        assert.equal(updated.name, 'Q7 Свойство по id v2');
        assert.equal(updated.value_type, 'text', 'value_type сменой не обновляется');
        assert.equal(updated.config, JSON.stringify({ default_value: 7 }));
        assert.equal(updated.description, 'архивное');
        const vtWarning = findWarning(result.warnings, 'property_name_mismatch', localById.id);
        assert.ok(vtWarning !== undefined);
        assert.equal(vtWarning.entity_type, 'property');
        assert.deepEqual(vtWarning.details, {
          field: 'value_type',
          existing_value: 'text',
          imported_value: 'number',
        });

        // По имени: локальные атрибуты нетронуты.
        const byNameRow = ndb
          .prepare('SELECT name, value_type, config, description FROM properties_v WHERE id = ?')
          .get(localByName.id) as {
          name: string;
          value_type: string;
          config: string | null;
          description: string | null;
        };
        assert.equal(byNameRow.name, 'Q7 Свойство по имени');
        assert.equal(byNameRow.value_type, 'text');
        assert.equal(byNameRow.config, JSON.stringify({ default_value: 'лок' }));
        assert.equal(byNameRow.description, 'лок описание');
        const byNameWarnings = warningsOf(result.warnings, 'property_name_mismatch', localByName.id);
        const fields = byNameWarnings.map((w) => w.details?.field as string).sort();
        assert.deepEqual(fields, ['config', 'description', 'name', 'value_type']);
        const configWarning = byNameWarnings.find((w) => w.details?.field === 'config');
        assert.deepEqual(configWarning?.details, {
          field: 'config',
          existing_value: { default_value: 'лок' },
          imported_value: { default_value: 9 },
        });
        const nameWarning = byNameWarnings.find((w) => w.details?.field === 'name');
        assert.deepEqual(nameWarning?.details, {
          field: 'name',
          existing_value: 'Q7 Свойство по имени',
          imported_value: '  q7 свойство ПО ИМЕНИ ',
        });
      } finally {
        ndb.close();
      }
    });

    it('Q7: привязки — по ID обновление, естественный ключ с binding_name_mismatch, отсутствующая добавляется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q7 привязки якорь' }, USER);
        const rootTT = (
          ndb.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as {
            id: string;
          }
        ).id;
        const type = createThoughtType(ndb, { name: 'Q7 Тип для привязки' }, USER);

        const propB = createNetworkProperty(
          ndb,
          { name: 'Q7 Привязанное свойство', value_type: 'text' },
          USER,
        );
        const propC = createNetworkProperty(
          ndb,
          { name: 'Q7 Новое свойство', value_type: 'text' },
          USER,
        );
        const localBinding = createTypeProperty(
          ndb,
          'thought_type',
          type.id,
          { key: 'Q7 Привязанное свойство', value_type: 'text', required: false, position: 0 },
          USER,
        );

        const manifestPropB = randomUUID();
        const manifestPropC = randomUUID();
        const newBindingId = randomUUID();
        const manifest = minimalManifest({
          thought_types: [makeThoughtType(type.id, type.name, rootTT)],
          properties: [
            makeProperty(manifestPropB, 'Q7 Привязанное свойство'),
            makeProperty(manifestPropC, 'Q7 Новое свойство'),
          ],
          type_properties: [
            // По ID: обновляет существующую привязку полями архива.
            makeBinding(localBinding.id, 'thought_type', type.id, manifestPropB, {
              required: true,
              position: 4,
            }),
            // Естественный ключ: id другой, ключ тот же — предупреждения.
            makeBinding(randomUUID(), 'thought_type', type.id, manifestPropB, {
              required: false,
              position: 1,
            }),
            // Отсутствующая привязка добавляется.
            makeBinding(newBindingId, 'thought_type', type.id, manifestPropC, {
              required: true,
              position: 2,
            }),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);
        assert.equal(result.property_definitions_created, 1, 'добавлена только отсутствующая привязка');

        // По ID: required/position из архива применены.
        const byIdRow = ndb
          .prepare(
            'SELECT id, property_id, required, position, deleted FROM type_properties WHERE id = ? AND layer_id = ?',
          )
          .get(localBinding.id, BASE_LAYER_ID) as {
          id: string;
          property_id: string;
          required: number;
          position: number;
          deleted: number;
        };
        assert.equal(byIdRow.property_id, propB.id);
        assert.equal(byIdRow.required, 1);
        assert.equal(byIdRow.position, 4);

        // Естественный ключ: строка не изменена, расхождения — предупреждения.
        const bindingWarnings = warningsOf(result.warnings, 'binding_name_mismatch');
        assert.ok(
          bindingWarnings.some(
            (w) =>
              w.entity_type === 'type_property' &&
              w.entity_id === localBinding.id &&
              w.details?.field === 'required' &&
              w.details.existing_value === true &&
              w.details.imported_value === false,
          ),
          'binding_name_mismatch по required',
        );
        assert.ok(
          bindingWarnings.some(
            (w) =>
              w.entity_id === localBinding.id &&
              w.details?.field === 'position' &&
              w.details.existing_value === 4 &&
              w.details.imported_value === 1,
          ),
          'binding_name_mismatch по position',
        );
        const count = ndb
          .prepare(
            'SELECT COUNT(*) AS n FROM type_properties_v WHERE owner_type = ? AND owner_id = ? AND property_id = ?',
          )
          .get('thought_type', type.id, propB.id) as { n: number };
        assert.equal(count.n, 1, 'дубль привязки не создан');

        // Новая привязка получила id архива и локальный id свойства.
        const newRow = ndb
          .prepare(
            'SELECT id, property_id, required, position, deleted FROM type_properties WHERE id = ? AND layer_id = ?',
          )
          .get(newBindingId, BASE_LAYER_ID) as
          | {
              id: string;
              property_id: string;
              required: number;
              position: number;
              deleted: number;
            }
          | undefined;
        assert.ok(newRow !== undefined, 'новая привязка создана');
        assert.equal(newRow.property_id, propC.id, 'id свойства перепривязан к локальному');
        assert.equal(newRow.required, 1);
        assert.equal(newRow.position, 2);
        assert.equal(newRow.deleted, 0);
      } finally {
        ndb.close();
      }
    });

    it('Q7: надгробия слоя типов/свойств/привязок оживают данными архива с id_tombstone_restored', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = createThought(ndb, { title: 'Q7 слой якорь' }, USER);
        const rootTT = (
          ndb.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as {
            id: string;
          }
        ).id;
        const rootLT = (
          ndb.prepare('SELECT id FROM link_types_v WHERE is_root = 1 LIMIT 1').get() as {
            id: string;
          }
        ).id;
        const tType = createThoughtType(ndb, { name: 'Q7 Слой тип' }, USER);
        const lType = createLinkType(
          ndb,
          { name_forward: 'Q7 Слой вперёд', name_reverse: 'Q7 Слой назад' },
          USER,
        );
        const prop = createNetworkProperty(
          ndb,
          { name: 'Q7 Слой свойство', value_type: 'text', description: 'лок' },
          USER,
        );
        const binding = createTypeProperty(
          ndb,
          'thought_type',
          tType.id,
          { key: 'Q7 Слой свойство', value_type: 'text', required: false, position: 0 },
          USER,
        );

        ndb.useLayer(LAYER_A);
        assert.equal(materializeTombstone(ndb, 'thought_types', tType.id), true);
        assert.equal(materializeTombstone(ndb, 'link_types', lType.id), true);
        assert.equal(materializeTombstone(ndb, 'properties', prop.id), true);
        assert.equal(materializeTombstone(ndb, 'type_properties', binding.id), true);

        const manifest = minimalManifest({
          thought_types: [
            makeThoughtType(tType.id, 'Q7 Слой тип архив', rootTT, {
              icon: '🔥',
              description: 'арх',
            }),
          ],
          link_types: [
            makeLinkType(lType.id, 'Q7 Слой вперёд архив', 'Q7 Слой назад архив', rootLT, {
              color: '#010203',
              style: 'dashed',
              width: 3,
            }),
          ],
          properties: [
            makeProperty(prop.id, 'Q7 Слой свойство архив', {
              value_type: 'number',
              config: { default_value: 42 },
              description: 'арх свойство',
            }),
          ],
          type_properties: [
            makeBinding(binding.id, 'thought_type', tType.id, prop.id, {
              required: true,
              position: 3,
            }),
          ],
        });
        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.thought_types_created, 0);
        assert.equal(result.thought_types_reused, 1);
        assert.equal(result.link_types_created, 0);
        assert.equal(result.link_types_reused, 1);
        assert.equal(result.properties_created, 0);
        assert.equal(result.property_definitions_created, 0);
        for (const [entityType, entityId] of [
          ['thought_type', tType.id],
          ['link_type', lType.id],
          ['property', prop.id],
          ['type_property', binding.id],
        ] as const) {
          assert.ok(
            findWarning(result.warnings, 'id_tombstone_restored', entityId) !== undefined &&
              findWarning(result.warnings, 'id_tombstone_restored', entityId)?.entity_type ===
                entityType,
            `id_tombstone_restored для ${entityType}`,
          );
        }

        const tRow = ndb
          .prepare('SELECT name, icon, deleted FROM thought_types WHERE id = ? AND layer_id = ?')
          .get(tType.id, LAYER_A) as { name: string; icon: string | null; deleted: number };
        assert.equal(tRow.deleted, 0);
        assert.equal(tRow.name, 'Q7 Слой тип архив');
        assert.equal(tRow.icon, '🔥');
        const lRow = ndb
          .prepare(
            'SELECT name_forward, color, style, width, deleted FROM link_types WHERE id = ? AND layer_id = ?',
          )
          .get(lType.id, LAYER_A) as {
          name_forward: string;
          color: string | null;
          style: string;
          width: number;
          deleted: number;
        };
        assert.equal(lRow.deleted, 0);
        assert.equal(lRow.name_forward, 'Q7 Слой вперёд архив');
        assert.equal(lRow.color, '#010203');
        assert.equal(lRow.style, 'dashed');
        assert.equal(lRow.width, 3);
        const pRow = ndb
          .prepare(
            'SELECT name, value_type, config, description, deleted FROM properties WHERE id = ? AND layer_id = ?',
          )
          .get(prop.id, LAYER_A) as {
          name: string;
          value_type: string;
          config: string | null;
          description: string | null;
          deleted: number;
        };
        assert.equal(pRow.deleted, 0);
        assert.equal(pRow.name, 'Q7 Слой свойство архив');
        assert.equal(pRow.value_type, 'number', 'value_type при восстановлении из архива');
        assert.equal(pRow.config, JSON.stringify({ default_value: 42 }));
        const bRow = ndb
          .prepare('SELECT required, position, deleted FROM type_properties WHERE id = ? AND layer_id = ?')
          .get(binding.id, LAYER_A) as { required: number; position: number; deleted: number };
        assert.equal(bRow.deleted, 0);
        assert.equal(bRow.required, 1);
        assert.equal(bRow.position, 3);

        // Основа не тронута восстановлением в слое.
        const baseType = ndb
          .prepare('SELECT name, deleted FROM thought_types WHERE id = ? AND layer_id = ?')
          .get(tType.id, BASE_LAYER_ID) as { name: string; deleted: number };
        assert.equal(baseType.name, 'Q7 Слой тип');
        assert.equal(baseType.deleted, 0);

        // Повтор идемпотентен: надгробий уже нет, предупреждений нет.
        const repeat = apply(ndb, manifest, anchor.id);
        assert.equal(repeat.thought_types_created, 0);
        assert.equal(repeat.properties_created, 0);
        assert.equal(repeat.property_definitions_created, 0);
        assert.deepEqual(warningsOf(repeat.warnings, 'id_tombstone_restored'), []);
      } finally {
        ndb.close();
      }
    });

    it('type_property_overrides: секция манифеста пропускается с type_property_overrides_skipped', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'overrides якорь' }, USER);
        const raw = {
          ...minimalManifest(),
          type_property_overrides: [{ type_id: randomUUID(), property_id: randomUUID() }],
        };
        const manifest = parseManifest(raw);
        const result = apply(ndb, manifest, anchor.id);
        assert.deepEqual(result.warnings, [{ code: 'type_property_overrides_skipped' }]);
        assert.equal(result.thoughts_created, 0);
      } finally {
        ndb.close();
      }
    });

    it('Q8/Q9: связь с той же тройкой под другим id — данные владельца-связи слиты, защищённые поля приёмника сохранены, повтор идемпотентен', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q9 связи якорь' }, USER);
        const a = createThought(ndb, { title: 'Q9 Мысль A' }, USER);
        const b = createThought(ndb, { title: 'Q9 Мысль B' }, USER);
        const localLink = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const property = createNetworkProperty(
          ndb,
          { name: 'Q9 Свойство связи', value_type: 'text' },
          USER,
        );

        const manifestLinkId = randomUUID();
        const manifestPropId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(a.id, a.title), makeThought(b.id, b.title)],
          properties: [makeProperty(manifestPropId, 'Q9 Свойство связи')],
          links: [
            makeLink(manifestLinkId, a.id, b.id, {
              active: false,
              color: '#00ff00',
              style: 'dashed',
              width: 3,
              version: 2,
            }),
          ],
          comments: [
            makeComment('link', manifestLinkId, randomUUID(), 'permanent', 'постоянник архива'),
          ],
          property_values: [
            makePropertyValue('link', manifestLinkId, manifestPropId, 'значение архива'),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);
        assert.equal(result.links_created, 0, 'второе ребро не создано');
        assert.equal(result.link_duplicates, 1, 'дубль тройки посчитан');
        assert.equal(result.link_collisions, 0);
        assert.equal(result.link_tombstones, 0);
        assert.deepEqual(result.createdLinkIds, []);
        assert.deepEqual(result.updatedLinkIds, [localLink.id], 'совпавшее ребро — обновлённое');

        // Данные владельца-связи легли на существующее ребро.
        const comments = ndb
          .prepare(
            "SELECT body_md FROM comments_v WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'",
          )
          .all(localLink.id) as Array<{ body_md: string }>;
        assert.equal(comments.length, 1);
        assert.equal(comments[0]!.body_md, 'постоянник архива');
        const values = getPropertyValues(ndb, 'link', localLink.id);
        assert.equal(values.length, 1);
        assert.equal(values[0]!.property_id, property.id, 'свойство перепривязано к локальному');
        assert.equal(values[0]!.value, 'значение архива');

        // Q9: защищённые поля приёмника не перезаписаны, расхождения — предупреждения.
        const link = getLink(ndb, localLink.id);
        assert.ok(link !== null);
        assert.equal(link.active, true, 'active приёмника сохранён');
        assert.equal(link.color, null, 'color приёмника сохранён');
        assert.equal(link.style, null, 'style приёмника сохранён');
        assert.equal(link.width, null, 'width приёмника сохранён');
        const conflicts = warningsOf(result.warnings, 'property_value_conflict', localLink.id);
        const conflictFields = conflicts.map((w) => w.details?.property as string).sort();
        assert.deepEqual(conflictFields, ['active', 'color', 'style', 'width']);
        for (const warning of conflicts) assert.equal(warning.entity_type, 'link');
        const activeWarning = conflicts.find((w) => w.details?.property === 'active');
        assert.deepEqual(activeWarning?.details, {
          property: 'active',
          existing_value: true,
          imported_value: false,
        });

        // Повтор идемпотентен: данные не задваиваются, updatedLinkIds пуст.
        const repeat = apply(ndb, manifest, anchor.id);
        assert.equal(repeat.link_duplicates, 1);
        assert.deepEqual(repeat.updatedLinkIds, [], 'повтор без изменений не публикует link.updated');
        const commentsRepeat = ndb
          .prepare(
            "SELECT COUNT(*) AS n FROM comments_v WHERE owner_type = 'link' AND owner_id = ?",
          )
          .get(localLink.id) as { n: number };
        assert.equal(commentsRepeat.n, 1);
        assert.equal(getPropertyValues(ndb, 'link', localLink.id).length, 1);
      } finally {
        ndb.close();
      }
    });

    it('Q9: тот же id и тройка — защищённые поля приёмника сохранены и property_value_conflict', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q9 тот же id якорь' }, USER);
        const a = createThought(ndb, { title: 'Q9 тот же id A' }, USER);
        const b = createThought(ndb, { title: 'Q9 тот же id B' }, USER);
        const localLink = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const permId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(a.id, a.title), makeThought(b.id, b.title)],
          links: [
            makeLink(localLink.id, a.id, b.id, {
              active: false,
              marked_for_deletion: true,
              marked_for_deletion_at: NOW,
              marked_for_deletion_by: USER,
              color: '#ff0000',
              style: 'dashed',
              width: 5,
            }),
          ],
          comments: [
            makeComment('link', localLink.id, permId, 'permanent', 'постоянник при совпадении id'),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);
        assert.equal(result.links_created, 0, 'ребро не создано заново');
        assert.equal(result.link_duplicates, 0, 'совпадение по ID и тройке — не дубль');
        assert.equal(result.link_collisions, 0);
        assert.deepEqual(result.createdLinkIds, []);
        assert.deepEqual(result.updatedLinkIds, [localLink.id], 'совпавшее ребро — обновлённое');

        const link = getLink(ndb, localLink.id);
        assert.ok(link !== null);
        assert.equal(link.active, true, 'active приёмника сохранён');
        assert.equal(link.marked_for_deletion, false, 'корзина приёмника сохранена');
        assert.equal(link.color, null, 'color приёмника сохранён');
        assert.equal(link.style, null, 'style приёмника сохранён');
        assert.equal(link.width, null, 'width приёмника сохранён');
        const conflicts = warningsOf(result.warnings, 'property_value_conflict', localLink.id);
        assert.deepEqual(
          conflicts.map((w) => w.details?.property as string).sort(),
          ['active', 'color', 'marked_for_deletion', 'style', 'width'],
        );
        for (const warning of conflicts) assert.equal(warning.entity_type, 'link');
        const activeWarning = conflicts.find((w) => w.details?.property === 'active');
        assert.deepEqual(activeWarning?.details, {
          property: 'active',
          existing_value: true,
          imported_value: false,
        });

        const perm = ndb
          .prepare("SELECT owner_id, body_md FROM comments_v WHERE id = ? AND kind = 'permanent'")
          .get(permId) as { owner_id: string; body_md: string } | undefined;
        assert.ok(perm !== undefined);
        assert.equal(perm.owner_id, localLink.id);
        assert.equal(perm.body_md, 'постоянник при совпадении id');

        const repeat = apply(ndb, manifest, anchor.id);
        assert.deepEqual(repeat.updatedLinkIds, [], 'повтор без изменений не обновляет');
        assert.equal(
          warningsOf(repeat.warnings, 'property_value_conflict', localLink.id).length,
          5,
        );
        const commentsCount = ndb
          .prepare('SELECT COUNT(*) AS n FROM comments_v WHERE owner_id = ?')
          .get(localLink.id) as { n: number };
        assert.equal(commentsCount.n, 1);
      } finally {
        ndb.close();
      }
    });

    it('Q6/Q8: надгробие ребра восстанавливается с created_at без изменений и updated_at — момент импорта', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q6 надгробие якорь' }, USER);
        const a = createThought(ndb, { title: 'Q6 Мысль A' }, USER);
        const b = createThought(ndb, { title: 'Q6 Мысль B' }, USER);
        const property = createNetworkProperty(
          ndb,
          { name: 'Q6 Свойство связи', value_type: 'text' },
          USER,
        );
        const tombId = randomUUID();
        const oldCreatedAt = '2024-01-01T00:00:00.000Z';
        ndb
          .prepare(
            `INSERT INTO links (
               id, layer_id, deleted, base_version, source_id, target_id, type_id, active, version,
               created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms
             ) VALUES (?, ?, 1, 0, ?, ?, NULL, 1, 1, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            tombId,
            BASE_LAYER_ID,
            a.id,
            b.id,
            oldCreatedAt,
            oldCreatedAt,
            USER,
            USER,
            Date.parse(oldCreatedAt),
            Date.parse(oldCreatedAt),
          );

        const manifestPropId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(a.id, a.title), makeThought(b.id, b.title)],
          properties: [makeProperty(manifestPropId, 'Q6 Свойство связи')],
          links: [
            makeLink(tombId, a.id, b.id, {
              color: '#fedcba',
              version: 7,
              created_at: '2022-02-02T02:02:02.000Z',
              updated_at: '2022-02-02T02:02:02.000Z',
            }),
          ],
          comments: [makeComment('link', tombId, randomUUID(), 'permanent', 'постоянник ребра')],
          property_values: [
            makePropertyValue('link', tombId, manifestPropId, 'значение ребра'),
          ],
        });

        const startedAt = Date.now();
        const result = apply(ndb, manifest, anchor.id);
        const finishedAt = Date.now();

        assert.equal(result.link_tombstones, 0, 'надгробие не считается пропуском');
        assert.equal(result.link_collisions, 0);
        assert.equal(result.links_created, 0, 'ребро восстановлено, а не создано');
        assert.deepEqual(result.updatedLinkIds, [tombId]);
        const restoredWarning = findWarning(result.warnings, 'id_tombstone_restored', tombId);
        assert.ok(restoredWarning !== undefined);
        assert.equal(restoredWarning.entity_type, 'link');

        const row = ndb
          .prepare(
            'SELECT deleted, color, version, created_at, updated_at, updated_at_ms, updated_by, source_id, target_id FROM links WHERE id = ? AND layer_id = ?',
          )
          .get(tombId, BASE_LAYER_ID) as {
          deleted: number;
          color: string | null;
          version: number;
          created_at: string;
          updated_at: string;
          updated_at_ms: number;
          updated_by: string;
          source_id: string;
          target_id: string;
        };
        assert.equal(row.deleted, 0, 'ребро ожило');
        assert.equal(row.color, '#fedcba', 'оформление из архива');
        assert.equal(row.created_at, oldCreatedAt, 'created_at не меняется при восстановлении');
        assert.notEqual(row.updated_at, '2022-02-02T02:02:02.000Z');
        assert.ok(row.updated_at_ms >= startedAt - 1000 && row.updated_at_ms <= finishedAt + 1000);
        assert.equal(row.updated_by, USER);
        assert.equal(row.version, 2, 'версия восстановленной строки увеличена');
        assert.equal(row.source_id, a.id);
        assert.equal(row.target_id, b.id);

        const comments = ndb
          .prepare("SELECT COUNT(*) AS n FROM comments_v WHERE owner_type = 'link' AND owner_id = ?")
          .get(tombId) as { n: number };
        assert.equal(comments.n, 1, 'постоянник привязан к восстановленному ребру');
        const values = getPropertyValues(ndb, 'link', tombId);
        assert.equal(values.length, 1, 'значение привязано');
        assert.equal(values[0]!.property_id, property.id, 'свойство перепривязано к локальному');

        const repeat = apply(ndb, manifest, anchor.id);
        assert.equal(repeat.links_created, 0);
        assert.deepEqual(repeat.updatedLinkIds, [], 'повтор без изменений');
        assert.deepEqual(warningsOf(repeat.warnings, 'id_tombstone_restored'), []);
      } finally {
        ndb.close();
      }
    });

    it('Q15: публикация и полка с тем же названием обновляются по названию, id и связи remap на фактические', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q15 якорь' }, USER);
        const target = createThought(ndb, { title: 'Q15 мысль публикации' }, USER);
        const localPub = createPublication(
          ndb,
          {
            title: 'Публикация Q15',
            subtitle: 'локальный подзаголовок',
            title_recipe: null,
            text_sources: [],
            extra_properties: [],
          },
          USER,
        );
        const localShelf = createShelf(ndb, { title: 'Полка Q15' }, USER);
        const localPubCreatedAt = (
          ndb
            .prepare('SELECT created_at FROM publications WHERE id = ? AND layer_id = ?')
            .get(localPub.id, BASE_LAYER_ID) as { created_at: string }
        ).created_at;
        const localShelfCreatedAt = (
          ndb
            .prepare('SELECT created_at FROM shelves WHERE id = ? AND layer_id = ?')
            .get(localShelf.id, BASE_LAYER_ID) as { created_at: string }
        ).created_at;

        const manifestPubId = randomUUID();
        const manifestShelfId = randomUUID();
        const manifest = minimalManifest({
          publications: [
            makePublication(manifestPubId, '  публикация q15  ', {
              subtitle: 'архивный подзаголовок',
              summary_md: 'резюме архива',
              authorship: 'Автор архива',
              cover_url: 'https://example.com/cover-q15',
              numbering_from: 1,
              numbering_to: 9,
              version: 4,
              created_at: '2021-01-01T00:00:00.000Z',
              updated_at: '2023-03-03T03:03:03.000Z',
            }),
          ],
          publication_order: [
            { publication_id: manifestPubId, node_key: target.id, position: 2 },
          ],
          publication_exclusions: [
            {
              publication_id: manifestPubId,
              thought_id: target.id,
              created_at: NOW,
              created_by: 'seed',
            },
          ],
          shelves: [
            makeShelf(manifestShelfId, '  полка q15  ', {
              position: 5,
              version: 3,
              created_at: '2021-01-01T00:00:00.000Z',
              updated_at: '2023-03-03T03:03:03.000Z',
            }),
          ],
          shelf_items: [
            { shelf_id: manifestShelfId, publication_id: manifestPubId, position: 1 },
          ],
          attachments: [
            makeAttachment('publication', manifestPubId, randomUUID(), {
              url: 'https://example.com/cover-att-q15',
              title: 'обложка',
            }),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);
        assert.equal(result.publications_created, 0, 'дубль публикации не создан');
        assert.equal(result.publications_updated, 1, 'совпавшая по названию публикация обновлена');
        assert.equal(result.shelves_created, 0, 'дубль полки не создан');
        assert.equal(result.shelves_updated, 1, 'совпавшая по названию полка обновлена');

        // Публикация: id и created_at сохранены, поля из архива.
        const pubs = ndb
          .prepare(
            'SELECT id, title, subtitle, summary_md, authorship, cover_url, numbering_from, numbering_to, version, created_at, updated_by FROM publications_v',
          )
          .all() as Array<{
          id: string;
          title: string;
          subtitle: string | null;
          summary_md: string | null;
          authorship: string | null;
          cover_url: string | null;
          numbering_from: number | null;
          numbering_to: number | null;
          version: number;
          created_at: string;
          updated_by: string;
        }>;
        assert.equal(pubs.length, 1, 'ровно одна публикация в сети');
        assert.equal(pubs[0]!.id, localPub.id, 'ID совпавшей публикации сохранён');
        assert.equal(pubs[0]!.title, '  публикация q15  ', 'Q15: все поля архива, кроме ID');
        assert.equal(pubs[0]!.subtitle, 'архивный подзаголовок');
        assert.equal(pubs[0]!.summary_md, 'резюме архива');
        assert.equal(pubs[0]!.authorship, 'Автор архива');
        assert.equal(pubs[0]!.cover_url, 'https://example.com/cover-q15');
        assert.equal(pubs[0]!.numbering_from, 1);
        assert.equal(pubs[0]!.numbering_to, 9);
        assert.equal(pubs[0]!.version, 4);
        assert.equal(pubs[0]!.created_at, localPubCreatedAt, 'created_at не меняется');
        assert.equal(pubs[0]!.updated_by, USER);

        // Полка: id и created_at сохранены, поля из архива.
        const shelves = ndb
          .prepare('SELECT id, title, position, version, created_at, updated_by FROM shelves_v')
          .all() as Array<{
          id: string;
          title: string;
          position: number;
          version: number;
          created_at: string;
          updated_by: string;
        }>;
        assert.equal(shelves.length, 1, 'ровно одна полка в сети');
        assert.equal(shelves[0]!.id, localShelf.id);
        assert.equal(shelves[0]!.title, '  полка q15  ');
        assert.equal(shelves[0]!.position, 5);
        assert.equal(shelves[0]!.version, 3);
        assert.equal(shelves[0]!.created_at, localShelfCreatedAt);
        assert.equal(shelves[0]!.updated_by, USER);

        // Порядок/исключение/состав адресуют фактические id приёмника.
        const orderRow = ndb
          .prepare(
            'SELECT publication_id, node_key, position FROM publication_order_v WHERE id = ?',
          )
          .get(publicationOrderId(localPub.id, target.id)) as
          | { publication_id: string; node_key: string; position: number }
          | undefined;
        assert.ok(orderRow !== undefined, 'порядок по фактической публикации');
        assert.equal(orderRow.publication_id, localPub.id);
        assert.equal(orderRow.node_key, target.id);
        assert.equal(orderRow.position, 2);
        const orderByManifest = ndb
          .prepare('SELECT COUNT(*) AS n FROM publication_order WHERE publication_id = ?')
          .get(manifestPubId) as { n: number };
        assert.equal(orderByManifest.n, 0, 'строк с манифестным id публикации нет');
        const exclusionRow = ndb
          .prepare(
            'SELECT publication_id, thought_id FROM publication_exclusions_v WHERE id = ?',
          )
          .get(publicationExclusionId(localPub.id, target.id)) as
          | { publication_id: string; thought_id: string }
          | undefined;
        assert.ok(exclusionRow !== undefined, 'исключение по фактической публикации');
        assert.equal(exclusionRow.publication_id, localPub.id);
        assert.equal(exclusionRow.thought_id, target.id);
        const itemRow = ndb
          .prepare(
            'SELECT shelf_id, publication_id, position FROM shelf_items_v WHERE shelf_id = ? AND publication_id = ?',
          )
          .get(localShelf.id, localPub.id) as
          | { shelf_id: string; publication_id: string; position: number }
          | undefined;
        assert.ok(itemRow !== undefined, 'состав полки по фактическим id');
        assert.equal(itemRow.position, 1);
        const anyManifestIds = ndb
          .prepare(
            'SELECT (SELECT COUNT(*) FROM shelf_items WHERE id = ?) + (SELECT COUNT(*) FROM shelf_items WHERE id = ?) AS n',
          )
          .get(
            shelfItemId(manifestShelfId, manifestPubId),
            shelfItemId(localShelf.id, target.id),
          ) as { n: number };
        assert.equal(anyManifestIds.n, 0, 'строк со старыми id полки/публикации нет');

        // Вложение-обложка принадлежит фактической публикации.
        const ownership = ndb
          .prepare(
            "SELECT owner_type, owner_id FROM attachment_owners WHERE deleted = 0 AND owner_type = 'publication'",
          )
          .all() as Array<{ owner_type: string; owner_id: string }>;
        assert.deepEqual(ownership, [{ owner_type: 'publication', owner_id: localPub.id }]);

        // Повтор идемпотентен: дублей нет, счётчики обновления те же.
        const repeat = apply(ndb, manifest, anchor.id);
        assert.equal(repeat.publications_created, 0);
        assert.equal(repeat.publications_updated, 1);
        assert.equal(repeat.shelves_created, 0);
        assert.equal(repeat.shelves_updated, 1);
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM publications_v').get() as { n: number }).n,
          1,
        );
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM shelves_v').get() as { n: number }).n,
          1,
        );
      } finally {
        ndb.close();
      }
    });

    it('Q15: надгробия публикации и полки слоя оживают данными архива с id_tombstone_restored', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = createThought(ndb, { title: 'Q15 слой якорь' }, USER);
        const pub = createPublication(
          ndb,
          { title: 'Публикация Q15 слой', title_recipe: null, text_sources: [], extra_properties: [] },
          USER,
        );
        const shelf = createShelf(ndb, { title: 'Полка Q15 слой' }, USER);
        const pubBase = ndb
          .prepare('SELECT created_at FROM publications WHERE id = ? AND layer_id = ?')
          .get(pub.id, BASE_LAYER_ID) as { created_at: string };
        const shelfBase = ndb
          .prepare('SELECT created_at FROM shelves WHERE id = ? AND layer_id = ?')
          .get(shelf.id, BASE_LAYER_ID) as { created_at: string };

        ndb.useLayer(LAYER_A);
        assert.equal(materializeTombstone(ndb, 'publications', pub.id), true);
        assert.equal(materializeTombstone(ndb, 'shelves', shelf.id), true);
        const pubTombVersion = (
          ndb
            .prepare('SELECT version FROM publications WHERE id = ? AND layer_id = ?')
            .get(pub.id, LAYER_A) as { version: number }
        ).version;
        const shelfTombVersion = (
          ndb
            .prepare('SELECT version FROM shelves WHERE id = ? AND layer_id = ?')
            .get(shelf.id, LAYER_A) as { version: number }
        ).version;

        const manifest = minimalManifest({
          publications: [
            makePublication(pub.id, 'Публикация Q15 слой архив', {
              subtitle: 'арх',
              version: 6,
              updated_at: '2020-01-01T00:00:00.000Z',
            }),
          ],
          shelves: [
            makeShelf(shelf.id, 'Полка Q15 слой архив', {
              position: 4,
              version: 6,
              updated_at: '2020-01-01T00:00:00.000Z',
            }),
          ],
        });
        const startedAt = Date.now();
        const result = apply(ndb, manifest, anchor.id);
        const finishedAt = Date.now();
        assert.equal(result.publications_created, 0);
        assert.equal(result.publications_updated, 1);
        assert.equal(result.shelves_created, 0);
        assert.equal(result.shelves_updated, 1);
        const pubWarning = findWarning(result.warnings, 'id_tombstone_restored', pub.id);
        assert.ok(pubWarning !== undefined);
        assert.equal(pubWarning.entity_type, 'publication');
        const shelfWarning = findWarning(result.warnings, 'id_tombstone_restored', shelf.id);
        assert.ok(shelfWarning !== undefined);
        assert.equal(shelfWarning.entity_type, 'shelf');

        const pubLayer = ndb
          .prepare(
            'SELECT deleted, title, version, created_at, updated_at, updated_by FROM publications WHERE id = ? AND layer_id = ?',
          )
          .get(pub.id, LAYER_A) as {
          deleted: number;
          title: string;
          version: number;
          created_at: string;
          updated_at: string;
          updated_by: string;
        };
        assert.equal(pubLayer.deleted, 0);
        assert.equal(pubLayer.title, 'Публикация Q15 слой архив');
        assert.equal(pubLayer.version, pubTombVersion + 1, 'версия восстановления увеличена');
        assert.equal(pubLayer.created_at, pubBase.created_at, 'created_at не меняется');
        assert.notEqual(pubLayer.updated_at, '2020-01-01T00:00:00.000Z');
        assert.ok(
          Date.parse(pubLayer.updated_at) >= startedAt - 1000 &&
            Date.parse(pubLayer.updated_at) <= finishedAt + 1000,
        );
        assert.equal(pubLayer.updated_by, USER);

        const shelfLayer = ndb
          .prepare(
            'SELECT deleted, title, position, version, created_at, updated_at, updated_by FROM shelves WHERE id = ? AND layer_id = ?',
          )
          .get(shelf.id, LAYER_A) as {
          deleted: number;
          title: string;
          position: number;
          version: number;
          created_at: string;
          updated_at: string;
          updated_by: string;
        };
        assert.equal(shelfLayer.deleted, 0);
        assert.equal(shelfLayer.title, 'Полка Q15 слой архив');
        assert.equal(shelfLayer.position, 4);
        assert.equal(shelfLayer.version, shelfTombVersion + 1);
        assert.equal(shelfLayer.created_at, shelfBase.created_at);
        assert.notEqual(shelfLayer.updated_at, '2020-01-01T00:00:00.000Z');
        assert.equal(shelfLayer.updated_by, USER);

        // Основа не тронута.
        const basePub = ndb
          .prepare('SELECT title, deleted FROM publications WHERE id = ? AND layer_id = ?')
          .get(pub.id, BASE_LAYER_ID) as { title: string; deleted: number };
        assert.equal(basePub.title, 'Публикация Q15 слой');
        assert.equal(basePub.deleted, 0);

        const repeat = apply(ndb, manifest, anchor.id);
        assert.equal(repeat.publications_updated, 1);
        assert.equal(repeat.shelves_updated, 1);
        assert.deepEqual(warningsOf(repeat.warnings, 'id_tombstone_restored'), []);
        assert.equal(
          (
            ndb
              .prepare('SELECT COUNT(*) AS n FROM publications WHERE layer_id = ?')
              .get(LAYER_A) as { n: number }
          ).n,
          1,
        );
        assert.equal(
          (
            ndb.prepare('SELECT COUNT(*) AS n FROM shelves WHERE layer_id = ?').get(LAYER_A) as {
              n: number;
            }
          ).n,
          1,
        );
      } finally {
        ndb.close();
      }
    });

    it('Q11: хронология со смешанными целями — пометка с именем типа и ID; запись без цели-мысли пропущена с предупреждением', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q11 якорь' }, USER);
        const linkType = createLinkType(
          ndb,
          { name_forward: 'Q11 включает', name_reverse: 'Q11 входит' },
          USER,
        );
        const t1 = randomUUID();
        const t2 = randomUUID();
        const linkId = randomUUID();
        const mixedId = randomUUID();
        const noThoughtId = randomUUID();
        const mixed = makeComment('thought', t1, mixedId, 'chronological', 'тело смешанной', {
          title: 'смеш',
          valid_from: '2025-01-01T00:00:00.000Z',
          valid_to: '2025-01-02T00:00:00.000Z',
          targets: [
            { owner_type: 'thought', owner_id: t1 },
            { owner_type: 'link', owner_id: linkId },
          ],
        });
        const noThought = makeComment(
          'thought',
          randomUUID(),
          noThoughtId,
          'chronological',
          'тело без мысли',
          {
            title: 'без мысли',
            valid_from: '2025-01-03T00:00:00.000Z',
            valid_to: '2025-01-04T00:00:00.000Z',
            targets: [{ owner_type: 'link', owner_id: linkId }],
          },
        );

        const manifest = minimalManifest({
          thoughts: [makeThought(t1, 'Q11 Мысль 1'), makeThought(t2, 'Q11 Мысль 2')],
          links: [makeLink(linkId, t1, t2, { type_id: linkType.id })],
          comments: [mixed, noThought],
        });
        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.chronological_comments_added, 1, 'перенесена только смешанная');
        assert.equal(result.chronological_comments_skipped, 1, 'запись без мысли пропущена целиком');
        assert.equal(result.chronological_link_targets_skipped, 1);
        const mappedT1 = result.thoughtIdRemap.get(t1);
        assert.ok(mappedT1 !== undefined);

        const mixedRow = ndb
          .prepare(
            "SELECT owner_type, owner_id, body_md, body_html FROM comments_v WHERE id = ? AND kind = 'chronological'",
          )
          .get(mixedId) as
          | { owner_type: string; owner_id: string; body_md: string; body_html: string }
          | undefined;
        assert.ok(mixedRow !== undefined);
        assert.equal(mixedRow.owner_type, 'thought');
        assert.equal(mixedRow.owner_id, mappedT1);
        const expectedPrefix = `Пропущено при импорте: цель-связь «Q11 включает» (\`${linkId}\`).`;
        assert.equal(mixedRow.body_md, `${expectedPrefix}\n\nтело смешанной`);
        assert.ok(mixedRow.body_html.includes('Q11 включает'), 'body_html пересобран с пометкой');
        assert.deepEqual(
          warningsOf(result.warnings, 'chronology_link_target_skipped', mixedId),
          [],
          'для смешанной записи отдельного warning нет',
        );
        const mixedTargets = ndb
          .prepare('SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?')
          .all(mixedId) as Array<{ owner_type: string; owner_id: string }>;
        assert.deepEqual(mixedTargets, [{ owner_type: 'thought', owner_id: mappedT1 }]);

        const noThoughtRow = ndb
          .prepare('SELECT COUNT(*) AS n FROM comments_v WHERE id = ?')
          .get(noThoughtId) as { n: number };
        assert.equal(noThoughtRow.n, 0, 'запись без цели-мысли не создана');
        const skippedWarning = findWarning(
          result.warnings,
          'chronology_link_target_skipped',
          noThoughtId,
        );
        assert.ok(skippedWarning !== undefined);
        assert.equal(skippedWarning.entity_type, 'comment');
        assert.deepEqual(skippedWarning.details, {
          link_id: linkId,
          reason: 'no_thought_target',
        });
      } finally {
        ndb.close();
      }
    });

    it('Q11/Q8: при коллизии ID ребра details.link_id в chronology_link_target_skipped — фактический UUID', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Q11 коллизия якорь' }, USER);
        const a = createThought(ndb, { title: 'Q11 коллизия A' }, USER);
        const b = createThought(ndb, { title: 'Q11 коллизия B' }, USER);
        const c = createThought(ndb, { title: 'Q11 коллизия C' }, USER);
        const linkType = createLinkType(
          ndb,
          { name_forward: 'Q11 Коллизия включает', name_reverse: 'Q11 Коллизия входит' },
          USER,
        );
        // Занятое локальное ребро c → a; манифест занимает его id под a → b.
        const occupied = createLink(
          ndb,
          { source_id: c.id, target_id: a.id, type_id: linkType.id },
          USER,
        );
        const primaryId = randomUUID();
        const noThoughtId = randomUUID();
        const mixedId = randomUUID();
        const attId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [
            makeThought(a.id, a.title),
            makeThought(b.id, b.title),
            makeThought(c.id, c.title),
          ],
          links: [makeLink(occupied.id, a.id, b.id, { type_id: linkType.id })],
          comments: [
            makeComment('link', occupied.id, primaryId, 'chronological', 'тело владельца-связи', {
              valid_from: '2025-01-01T00:00:00.000Z',
              valid_to: '2025-01-02T00:00:00.000Z',
            }),
            makeComment('thought', randomUUID(), noThoughtId, 'chronological', 'тело без мысли', {
              valid_from: '2025-01-03T00:00:00.000Z',
              valid_to: '2025-01-04T00:00:00.000Z',
              targets: [{ owner_type: 'link', owner_id: occupied.id }],
            }),
            makeComment('thought', a.id, mixedId, 'chronological', 'тело смешанной', {
              valid_from: '2025-01-05T00:00:00.000Z',
              valid_to: '2025-01-06T00:00:00.000Z',
              targets: [
                { owner_type: 'thought', owner_id: a.id },
                { owner_type: 'link', owner_id: occupied.id },
              ],
            }),
          ],
          attachments: [makeAttachment('link', occupied.id, attId)],
        });

        const result = apply(ndb, manifest, anchor.id);
        assert.equal(result.link_collisions, 1);
        assert.equal(result.links_created, 1);
        assert.equal(result.createdLinkIds.length, 1);
        const newLinkId = result.createdLinkIds[0]!;
        assert.notEqual(newLinkId, occupied.id, 'создано новое ребро с новым UUID');
        const collisionWarning = findWarning(result.warnings, 'link_id_collision', newLinkId);
        assert.ok(collisionWarning !== undefined);
        assert.deepEqual(collisionWarning?.details, { manifest_id: occupied.id });

        const primaryWarning = findWarning(
          result.warnings,
          'chronology_link_target_skipped',
          primaryId,
        );
        assert.ok(primaryWarning !== undefined);
        assert.equal(primaryWarning.entity_type, 'comment');
        assert.deepEqual(
          primaryWarning.details,
          { link_id: newLinkId },
          'первичный владелец-связь: фактический UUID нового ребра',
        );

        const noThoughtWarning = findWarning(
          result.warnings,
          'chronology_link_target_skipped',
          noThoughtId,
        );
        assert.ok(noThoughtWarning !== undefined);
        assert.equal(noThoughtWarning.entity_type, 'comment');
        assert.deepEqual(noThoughtWarning.details, {
          link_id: newLinkId,
          reason: 'no_thought_target',
        });

        const mixedRow = ndb
          .prepare(
            "SELECT body_md, body_html FROM comments_v WHERE id = ? AND kind = 'chronological'",
          )
          .get(mixedId) as { body_md: string; body_html: string } | undefined;
        assert.ok(mixedRow !== undefined);
        assert.ok(
          mixedRow.body_md.startsWith(
            `Пропущено при импорте: цель-связь «Q11 Коллизия включает» (\`${newLinkId}\`).`,
          ),
          `пометка Q11 с фактическим UUID: ${JSON.stringify(mixedRow.body_md)}`,
        );
        assert.ok(!mixedRow.body_md.includes(occupied.id), 'занятый id не упоминается');
        assert.deepEqual(
          warningsOf(result.warnings, 'chronology_link_target_skipped', mixedId),
          [],
        );
        assert.equal(result.chronological_link_targets_skipped, 1);
        assert.equal(result.chronological_comments_added, 1);
        assert.equal(result.chronological_comments_skipped, 2);

        const attachmentWarning = findWarning(result.warnings, 'link_attachment_skipped', attId);
        assert.ok(attachmentWarning !== undefined);
        assert.deepEqual(attachmentWarning.details, { link_id: newLinkId });
        assert.equal(result.attachments_imported, 0);
        assert.equal(result.attachments_skipped, 1);
      } finally {
        ndb.close();
      }
    });

    it('REST: слияние связи/вложения публикует link.updated и attachment.created, журнал активности и сводку без служебных id', async () => {
      const ctx = await buildRestContext();
      try {
        const stamp = `C REST ${randomUUID().slice(0, 6)}`;
        const tA = createThought(ctx.ndb, { title: `${stamp} A` }, ctx.adminId);
        const tB = createThought(ctx.ndb, { title: `${stamp} B` }, ctx.adminId);
        const localLink = createLink(
          ctx.ndb,
          { source_id: tA.id, target_id: tB.id },
          ctx.adminId,
        );
        const oldAtt = createAttachment(
          ctx.ndb,
          'thought',
          tA.id,
          { kind: 'url', url: `https://example.com/old-${stamp}`, title: 'старое' },
          ctx.adminId,
        );
        const newAttId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(tA.id, tA.title), makeThought(tB.id, tB.title)],
          links: [makeLink(localLink.id, tA.id, tB.id)],
          comments: [
            makeComment('link', localLink.id, randomUUID(), 'permanent', `постоянник связи ${stamp}`),
          ],
          attachments: [
            makeAttachment('thought', tA.id, oldAtt.id, {
              url: `https://example.com/updated-${stamp}`,
              title: 'обновлённое',
              position: 0,
            }),
            makeAttachment('thought', tA.id, newAttId, {
              url: `https://example.com/new-${stamp}`,
              title: 'новое',
              position: 1,
            }),
          ],
        });
        const buf = await buildZipBuffer(manifest);
        const seqBefore = ctx.sys.getMaxEventSeq(ctx.networkId) ?? 0;
        const actBefore = (
          ctx.ndb.prepare('SELECT COUNT(*) AS n FROM activity_log').get() as { n: number }
        ).n;
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: Buffer.from(
            JSON.stringify({
              archive_b64: buf.toString('base64'),
              parent_thought_id: ctx.homeId,
            }),
          ),
        });
        assert.equal(res.statusCode, 200, res.body);
        const responseBody = res.json() as { data?: Record<string, unknown> };
        const data = responseBody.data ?? {};
        assert.equal('updatedLinkIds' in data, false, 'служебный список id не в ответе');
        assert.equal('createdAttachmentIds' in data, false);
        assert.equal('updatedAttachmentIds' in data, false);

        const events = ctx.sys.readEventsAfter(ctx.networkId, seqBefore, 500);
        const linkUpdates = events.filter(
          (e) => e.type === 'link.updated' && (e.data as { id?: string }).id === localLink.id,
        );
        assert.equal(linkUpdates.length, 1, 'событие link.updated для слитой связи');
        const linkPayload = linkUpdates[0]!.data as Record<string, unknown>;
        assert.deepEqual(Object.keys(linkPayload).sort(), [
          'changes',
          'id',
          'updated_at',
          'updated_at_ms',
          'updated_by',
          'version',
        ]);
        const attachmentEvents = events
          .filter((e) => e.type === 'attachment.created')
          .map((e) => ((e.data as { attachment?: { id?: string } }).attachment?.id ?? ''))
          .sort();
        assert.deepEqual(
          attachmentEvents,
          [newAttId, oldAtt.id].sort(),
          'attachment.created для нового и обновлённого вложения',
        );

        const acts = ctx.ndb
          .prepare(
            'SELECT action, entity_type, entity_id FROM activity_log ORDER BY rowid ASC LIMIT -1 OFFSET ?',
          )
          .all(actBefore) as Array<{ action: string; entity_type: string; entity_id: string }>;
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'updated' &&
              a.entity_type === 'link' &&
              a.entity_id === localLink.id,
          ),
          'activity: link updated',
        );
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'created' &&
              a.entity_type === 'attachment' &&
              a.entity_id === newAttId,
          ),
          'activity: attachment created',
        );
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'updated' &&
              a.entity_type === 'attachment' &&
              a.entity_id === oldAtt.id,
          ),
          'activity: attachment updated',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('MCP import.subgraph: updated_link_ids и id вложений, link.updated/attachment.created, журнал активности', async () => {
      const world = await buildMcpContext();
      const handle = await connectMcpClient(world, world.adminKey);
      const ndb = openNetworkDb(world.dataDir, world.networkId);
      try {
        const stamp = `C MCP ${randomUUID().slice(0, 6)}`;
        const tA = createThought(ndb, { title: `${stamp} A` }, world.adminId);
        const tB = createThought(ndb, { title: `${stamp} B` }, world.adminId);
        const localLink = createLink(
          ndb,
          { source_id: tA.id, target_id: tB.id },
          world.adminId,
        );
        const oldAtt = createAttachment(
          ndb,
          'thought',
          tA.id,
          { kind: 'url', url: `https://example.com/old-${stamp}`, title: 'старое' },
          world.adminId,
        );
        const newAttId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [makeThought(tA.id, tA.title), makeThought(tB.id, tB.title)],
          links: [makeLink(localLink.id, tA.id, tB.id)],
          comments: [
            makeComment('link', localLink.id, randomUUID(), 'permanent', `постоянник связи ${stamp}`),
          ],
          attachments: [
            makeAttachment('thought', tA.id, oldAtt.id, {
              url: `https://example.com/updated-${stamp}`,
              title: 'обновлённое',
              position: 0,
            }),
            makeAttachment('thought', tA.id, newAttId, {
              url: `https://example.com/new-${stamp}`,
              title: 'новое',
              position: 1,
            }),
          ],
        });
        const buf = await buildZipBuffer(manifest);
        const seqBefore = world.sys.getMaxEventSeq(world.networkId) ?? 0;
        const actBefore = (
          ndb.prepare('SELECT COUNT(*) AS n FROM activity_log').get() as { n: number }
        ).n;

        const res = await callOp(
          handle.client,
          'import.subgraph',
          {
            network_id: world.networkId,
            source: { kind: 'etnx_base64', content_base64: buf.toString('base64') },
          },
          true,
        );
        assert.equal(res.isError, undefined, toolText(res));
        const parsed = toolJson<{
          imported: {
            links_created: number;
            updated_link_ids?: string[];
            created_attachment_ids?: string[];
            updated_attachment_ids?: string[];
          };
        }>(res);
        assert.equal(parsed.imported.links_created, 0, 'ребро не создано заново');
        assert.deepEqual(parsed.imported.updated_link_ids, [localLink.id]);
        assert.deepEqual(parsed.imported.created_attachment_ids, [newAttId]);
        assert.deepEqual(parsed.imported.updated_attachment_ids, [oldAtt.id]);

        const events = world.sys.readEventsAfter(world.networkId, seqBefore, 500);
        const linkUpdates = events.filter(
          (e) => e.type === 'link.updated' && (e.data as { id?: string }).id === localLink.id,
        );
        assert.equal(linkUpdates.length, 1, 'MCP публикует link.updated');
        const attachmentEvents = events
          .filter((e) => e.type === 'attachment.created')
          .map((e) => ((e.data as { attachment?: { id?: string } }).attachment?.id ?? ''))
          .sort();
        assert.deepEqual(
          attachmentEvents,
          [newAttId, oldAtt.id].sort(),
          'MCP публикует attachment.created для нового и обновлённого вложения',
        );

        const acts = ndb
          .prepare(
            'SELECT action, entity_type, entity_id FROM activity_log ORDER BY rowid ASC LIMIT -1 OFFSET ?',
          )
          .all(actBefore) as Array<{ action: string; entity_type: string; entity_id: string }>;
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'updated' &&
              a.entity_type === 'link' &&
              a.entity_id === localLink.id,
          ),
          'MCP activity: link updated',
        );
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'created' &&
              a.entity_type === 'attachment' &&
              a.entity_id === newAttId,
          ),
          'MCP activity: attachment created',
        );
        assert.ok(
          acts.some(
            (a) =>
              a.action === 'updated' &&
              a.entity_type === 'attachment' &&
              a.entity_id === oldAtt.id,
          ),
          'MCP activity: attachment updated',
        );
      } finally {
        await handle.close();
        await closeMcpContext(world);
      }
    });
  },
);
