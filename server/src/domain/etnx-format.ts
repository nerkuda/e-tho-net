/**
 * .etnx manifest format (phase P, tasks P1–P3).
 *
 * The manifest is the JSON document at the root of a `.etnx` zip archive —
 * `02-data-model.md` §9 is the source of truth for its shape, fields, and
 * import-time invariants. This module owns:
 *
 *   * The `EtnxManifest` TypeScript shape (mirrors the JSON one-to-one).
 *   * `buildManifest` — server-side builder that reads from `NetworkDb` and
 *     assembles the full graph slice requested by the caller.
 *   * `parseManifest` — defensive JSON parser used by the importer (P3). It
 *     validates the top-level structure and the shape of every applied row
 *     (section elements must be objects; fields the importer uses must have
 *     the right types — ошибка 64f01b78). It does not validate semantics
 *     (e.g. foreign-key integrity between `thoughts[].id` and
 *     `links[].source_id`) — that lives in the commit pipeline
 *     (`upsertThoughtBundle`).
 *
 * Versioning policy: the writer stamps `version = ETNX_VERSION`; the reader
 * reads it back and logs it. There is no automated compatibility gate at
 * v.1.0 — bumps will be wired up by the first task that actually changes the
 * shape (`02-data-model.md` §9.4).
 */

import {
  ATTACHMENT_OWNER_TYPES,
  EtnError,
  ETNX_VERSION,
  type Comment,
  type EtnxManifestSource,
  type EtnxManifest,
  type EtnxManifestType,
  type EtnxPublicationExclusion,
  type EtnxPublicationOrder,
  type EtnxShelf,
  type EtnxShelfItem,
  type ExportEtnxOptions,
  type Link,
  type NetworkProperty,
  type PropertyValue,
  type PropertyValueValue,
  type Thought,
  type ThoughtSynonym,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import type { Logger } from '../logger.js';

import { getThought, getThoughtOrThrow } from './thought-service.js';
import { rowToLink, type LinkRow } from './link-service.js';
import { listComments } from './comment-service.js';
import { listAttachments } from './attachment-service.js';
import { getThoughtType } from './thought-type-service.js';
import { getLinkType } from './link-type-service.js';
import { listNetworkProperties, listTypeProperties } from './property-service.js';
import {
  listAllPublications,
  listAllShelves,
  listPublicationExclusions,
  listPublicationOrder,
} from './publication-service.js';
import { traverse } from './graph-traversal.js';
import { getHomeThoughtId } from './network-structure-service.js';

/**
 * Maximum number of nodes an export may pull in. Bounded so that a runaway
 * `include_subtree: true` does not freeze the synchronous export loop — the
 * hard limit mirrors `MCP_DEFAULTS.MAX_NODES_PER_SUBGRAPH` and surfaces as
 * `LIMIT_EXCEEDED` when exceeded.
 */
const ETNX_EXPORT_MAX_NODES = 1000;

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

/**
 * Build the manifest payload for a `.etnx` export.
 *
 * Algorithm:
 *   1. Validate options (depth bounds, mutually-exclusive toggles).
 *   2. BFS-expand `rootIds` along outgoing links when `include_subtree`;
 *      collect the closed set of thought ids.
 *   3. Pull `thoughts`, `thought_synonyms`, `links` among those ids.
 *   4. Pull `comments` (permanent + chronological when requested) once per
 *      record — the full m2m owner set travels in `comments[].targets`;
 *      владельцы-связи среза обходятся наравне с мыслями; the legacy flat
 *      `comment_targets` section stays empty (07f44e0b).
 *   5. Pull `property_values` владельцев обоих видов — мыслей и связей
 *      (9be614c4).
 *   6. Pull `attachments` for thoughts — только при `include_attachments`;
 *      при `false` в манифест не попадает ни одной записи (ни URL, ни файл).
 *   7. Pull `thought_types`/`link_types` that are actually referenced —
 *      plus the root types, so the imported graph always has a base.
 *   8. Pull `type_properties` for those types (so imported thoughts carry
 *      the property schema).
 *
 * @throws EtnError `VALIDATION_ERROR` for bad option combinations.
 * @throws EtnError `LIMIT_EXCEEDED` when the node cap is hit.
 * @throws EtnError `NOT_FOUND` when a root id does not exist.
 */
export function buildManifest(
  ndb: NetworkDb,
  rootIds: string[],
  opts: ExportEtnxOptions | undefined,
  source: EtnxManifestSource,
  logger?: Logger,
): EtnxManifest {
  const options = normaliseOptions(opts);

  // 1+2. Closed thought set
  const allIds = collectThoughtIds(ndb, rootIds, options);

  // 1a. HOME сети (требование 7de2f3e0, задача 1013b281): id едет только если
  // мысль вошла в срез — манифест не имеет права назначать входом мысль,
  // которой в архиве нет. Импорт снимет признаки с прежней HOME приёмника.
  const homeId = getHomeThoughtId(ndb);
  const homeThoughtId = homeId !== null && allIds.includes(homeId) ? homeId : null;

  // 3. Thoughts + synonyms
  const thoughts: Thought[] = [];
  const synonymRows: ThoughtSynonym[] = [];
  for (const id of allIds) {
    const t = getThoughtOrThrow(ndb, id);
    thoughts.push(stripInternalFields(t));
    synonymRows.push(...listSynonyms(ndb, id));
  }

  // 4. Links among the set
  const links = collectLinks(ndb, allIds);

  // 5. Comments (permanent always; chronological when requested). Владельцы
  //    записи — и мысли, и связи среза: у связи свой постоянник, а хроно
  //    может быть видна только через связь (ошибка 9be614c4).
  const linkIds = links.map((l) => l.id);
  const comments = collectComments(ndb, allIds, linkIds, options.include_chronology);

  // 6. Property values — владельцы обоих типов: у связи свои значения свойств
  //    (id ребра при импорте сохраняется, remap им не нужен).
  const propertyValues = collectPropertyValues(ndb, allIds, linkIds);

  // 6b. Публикации и полки среза (0.11.1, задача 950e0a59, требование
  //     de697045): экспортируются ВСЕ публикации/полки сети, без фильтра по
  //     содержимому подграфа. Идемпотентность — по `id`.
  const publications = listAllPublications(ndb);
  const { publicationOrder, publicationExclusions } = collectPublicationDetails(
    ndb,
    publications.map((p) => p.id),
  );
  const { shelves, shelfItems } = collectShelves(ndb);

  // 7. Attachments (thought + link + publication attachments). The whole
  //    slice is gated by `include_attachments` — both URL metadata and file
  //    binaries.
  const attachments = options.include_attachments
    ? collectAttachments(
        ndb,
        allIds,
        publications.map((p) => p.id),
        links.map((l) => l.id),
      )
    : [];

  // 8. Type graph: referenced types + root types
  const referencedThoughtTypeIds = collectThoughtTypeIds(ndb, thoughts);
  const referencedLinkTypeIds = collectLinkTypeIds(ndb, links);
  const thoughtTypes = collectThoughtTypes(ndb, referencedThoughtTypeIds);
  const linkTypes = collectLinkTypes(ndb, referencedLinkTypeIds);

  // 9. Property registry (0.6.5): every property referenced by an included
  // binding. Union with the registry itself, then resolve a minimal row set —
  // a network without any included binding still exports nothing here (an
  // empty array is the documented shape).
  const typeProperties = collectTypeProperties(ndb, thoughtTypes, linkTypes);
  const properties = collectProperties(ndb, typeProperties);

  const manifest: EtnxManifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: new Date().toISOString(),
    source,
    // HOME исходной сети (0.17.2): `null`, если она не вошла в срез.
    home_thought_id: homeThoughtId,
    thought_types: thoughtTypes,
    link_types: linkTypes,
    properties,
    type_properties: typeProperties,
    thoughts,
    thought_synonyms: synonymRows,
    links,
    comments,
    // Плоская секция `comment_targets` (владелец без `comment_id`) не несёт
    // данных: полный набор привязок — в `comments[].targets` (ошибка 07f44e0b).
    // Поле остаётся пустым массивом ради формы формата: старые импортёры
    // требуют его наличия, а архивы прежних версий с непустой секцией
    // читаются как раньше (импорт её не применяет).
    comment_targets: [],
    property_values: propertyValues,
    attachments,
    publications,
    publication_order: publicationOrder,
    publication_exclusions: publicationExclusions,
    shelves,
    shelf_items: shelfItems,
  };

  if (logger !== undefined) {
    logger.info(
      {
        version: manifest.version,
        thoughts: thoughts.length,
        links: links.length,
        comments: comments.length,
        attachments: attachments.length,
        properties: properties.length,
        publications: publications.length,
        shelves: shelves.length,
      },
      'etnx manifest built',
    );
  }

  return manifest;
}

// ---------------------------------------------------------------------------
// Parser (used by P3 importer)
// ---------------------------------------------------------------------------

/**
 * Parse a JSON string into a manifest. Validates structure (object shape,
 * required top-level fields, types of `format`/`version`) and, since
 * 0.17.2 (ошибка 64f01b78), the shape of every row the importer applies:
 * an element must be an object, and the fields the commit pipeline reads
 * must have the right types. Cross-references (e.g. that every
 * `link.source_id` exists in `thoughts[].id`) are still the importer's job.
 *
 * Old-shape manifests (pre-1.1, with the property nature inlined into
 * `type_properties` instead of a separate `properties` registry) are rejected
 * with `oldVersionRejection` so the user re-exports from a 0.6.5+ server. We
 * deliberately do not attempt to materialise a registry on the fly: the
 * migration would have to invent names for every binding's `key`, and the
 * resulting archive would not round-trip with a clean import.
 *
 * @throws EtnError `VALIDATION_ERROR` when the document is not a valid
 *   `.etnx` manifest of the expected shape.
 */
export function parseManifest(json: unknown): EtnxManifest {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new EtnError('VALIDATION_ERROR', "The manifest root must be an object.");
  }
  const obj = json as Record<string, unknown>;
  if (obj.format !== 'etnx') {
    throw new EtnError('VALIDATION_ERROR', `Unknown format: ${String(obj.format)}.`, {
      expected: 'etnx',
    });
  }
  if (typeof obj.version !== 'string' || obj.version === '') {
    throw new EtnError('VALIDATION_ERROR', "The version field is required and must be a string.");
  }
  // 1.0 (pre-registry): reject — see `oldVersionRejection` above.
  if (obj.version === '1.0') {
    throw new EtnError(
      'VALIDATION_ERROR',
      "Format 1.0 manifests are not supported — the property registry appeared in 1.1. Re-export from network 0.6.5+.",
      { field: 'version', manifest_version: obj.version, supported_version: ETNX_VERSION },
    );
  }
  for (const key of [
    'exported_at',
    'source',
    'thought_types',
    'link_types',
    'properties',
    'type_properties',
    'thoughts',
    'thought_synonyms',
    'links',
    'comments',
    'comment_targets',
    'property_values',
    'attachments',
  ]) {
    if (!(key in obj)) {
      throw new EtnError('VALIDATION_ERROR', `Missing required manifest field: ${key}.`, {
        field: key,
      });
    }
  }
  if (typeof obj.exported_at !== 'string') {
    throw new EtnError('VALIDATION_ERROR', "exported_at must be an ISO-8601 string.", {
      field: 'exported_at',
    });
  }
  if (typeof obj.source !== 'object' || obj.source === null) {
    throw new EtnError('VALIDATION_ERROR', "source must be an object.", { field: 'source' });
  }
  for (const key of [
    'thought_types',
    'link_types',
    'properties',
    'type_properties',
    'thoughts',
    'thought_synonyms',
    'links',
    'comments',
    'comment_targets',
    'property_values',
    'attachments',
  ]) {
    if (!Array.isArray(obj[key])) {
      throw new EtnError('VALIDATION_ERROR', `${key} must be an array.`, { field: key });
    }
  }
  // Секции «Публикации» (формат 1.2, задача 950e0a59) ОПЦИОНАЛЬНЫ: манифест
  // 1.1 без них читается как пустой набор (обратная совместимость, требование
  // de697045). Если ключ присутствует, он обязан быть массивом.
  for (const key of [
    'publications',
    'publication_order',
    'publication_exclusions',
    'shelves',
    'shelf_items',
  ]) {
    if (obj[key] === undefined) {
      obj[key] = [];
      continue;
    }
    if (!Array.isArray(obj[key])) {
      throw new EtnError('VALIDATION_ERROR', `${key} must be an array.`, { field: key });
    }
  }
  // HOME сети (задача 1013b281, 0.17.2) — поле ОПЦИОНАЛЬНО: манифест до
  // 0.17.2 его не несёт и не должен трогать HOME целевой сети — отсутствие
  // нормализуется в `null`. Присутствующее поле обязано быть строкой или null.
  if (obj.home_thought_id === undefined) {
    obj.home_thought_id = null;
  } else if (obj.home_thought_id !== null && typeof obj.home_thought_id !== 'string') {
    throw new EtnError('VALIDATION_ERROR', 'home_thought_id must be a string or null.', {
      field: 'home_thought_id',
    });
  }
  validateManifestEntries(obj);
  return obj as unknown as EtnxManifest;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Тип значения поля, без которого применяемая строка манифеста не доедет до БД. */
type ManifestFieldKind = 'string' | 'number';

/**
 * Минимальная схема применяемой строки манифеста (ошибка 64f01b78).
 *
 * `required` — поля, без которых строка не применяется: отсутствие даёт сбой
 * `applyManifest` (TypeError строкового метода, отказ NOT NULL, `NOT_FOUND`
 * парного свойства типа связи). Проверяются всегда, в том числе при отсутствии.
 *
 * `typed` — поля, которые импорт читает, но отсутствие переживает: строка
 * молча пропускается или значение подставляется (прогоны на родителе
 * `cadf1be5` — доработка круга 1). Их тип проверяется, только когда поле
 * задано: отсутствие старой формы не ужесточаем, а неверный тип остаётся
 * схемой (DoD «неверные типы — 422»).
 *
 * `bound` — поля, которые уходят в SQLite параметрами. Объект или массив здесь
 * не значение: `better-sqlite3` бросал на них TypeError (500). Необязательные
 * nullable-поля при этом не требуются — архив без них импортируется как раньше.
 *
 * `comment_targets` в таблице нет намеренно: импорт читает только длину секции
 * и её элементы не применяет, поэтому отклонять их форму — ужесточение.
 */
interface ManifestSectionShape {
  required?: Readonly<Record<string, ManifestFieldKind>>;
  typed?: Readonly<Record<string, ManifestFieldKind>>;
  bound: readonly string[];
  /** Поля, на которых вызывается строковый метод (иначе TypeError до SQL). */
  text?: readonly string[];
  /** Поля-значения: объект запрещён, массив допустим (JSON-значение). */
  scalarOrArray?: readonly string[];
  /**
   * Поля-перечисления: если заданы, значение обязано быть одной из строк
   * списка. Отсутствие допустимо — как у `typed` (не ужесточаем архивы,
   * которые не несут поле).
   */
  oneOf?: Readonly<Record<string, readonly string[]>>;
}

const MANIFEST_SECTION_SHAPES: Readonly<Record<string, ManifestSectionShape>> = {
  thought_types: {
    // Строка без любого из этих полей молча пропускается (`INSERT OR IGNORE`
    // отбивает NOT NULL), манифест применяется — как до ошибки 64f01b78.
    typed: {
      id: 'string',
      name: 'string',
      version: 'number',
      created_at: 'string',
      updated_at: 'string',
      created_by: 'string',
    },
    bound: [
      'id',
      'name',
      'parent_id',
      'icon',
      'fg_color',
      'bg_color',
      'font_bold',
      'font_italic',
      'font_underline',
      'font_strike',
      'description',
      'version',
      'created_at',
      'updated_at',
      'created_by',
    ],
  },
  link_types: {
    // Строка без любого из этих полей не применяется: тип не вставляется, а
    // парное свойство связи ищется `ensureLinkPropertyForLinkType` — отказ
    // NOT_FOUND (на родителе 404).
    required: {
      id: 'string',
      name_forward: 'string',
      name_reverse: 'string',
      version: 'number',
      created_at: 'string',
      updated_at: 'string',
      created_by: 'string',
    },
    bound: [
      'id',
      'name_forward',
      'name_reverse',
      'parent_id',
      'color',
      'style',
      'width',
      'description',
      'version',
      'created_at',
      'updated_at',
      'created_by',
    ],
  },
  properties: {
    // Строка без поля пропускается реестром (`INSERT OR IGNORE`); значения и
    // привязки с неизвестным свойством импорт молча не применяет.
    typed: { id: 'string', name: 'string', value_type: 'string' },
    // `config` не проверяется: импорт сериализует его через `JSON.stringify`.
    bound: ['id', 'name', 'value_type', 'description'],
  },
  type_properties: {
    // Непривязанная строка (нет владельца/свойства) — `continue` в импорте.
    typed: {
      id: 'string',
      owner_type: 'string',
      owner_id: 'string',
      property_id: 'string',
      position: 'number',
    },
    bound: ['id', 'owner_type', 'owner_id', 'property_id', 'required', 'position'],
  },
  thoughts: {
    // `title` — `normalizeTitle` на undefined (TypeError), `icon_kind` —
    // NOT NULL-колонка без DEFAULT в INSERT. `id` не обязателен: импорт
    // подставляет новый id (строка создаётся как новая мысль).
    required: { title: 'string', icon_kind: 'string' },
    typed: { id: 'string' },
    bound: [
      'id',
      'title',
      'type_id',
      'icon',
      'icon_kind',
      'active',
      'fg_color',
      'bg_color',
      'font_bold',
      'font_italic',
      'font_underline',
      'font_strike',
      'marked_for_deletion',
      'marked_for_deletion_at',
      'marked_for_deletion_by',
    ],
  },
  thought_synonyms: {
    // Нерезолвнутая мысль или NOT NULL-отказ `INSERT OR IGNORE` — строка
    // пропускается, импорт продолжается.
    typed: { thought_id: 'string', synonym: 'string', synonym_norm: 'string' },
    bound: ['thought_id', 'synonym', 'synonym_norm'],
  },
  links: {
    // Нерезолвнутые концы или NOT NULL-отказ `INSERT OR IGNORE` — связь
    // пропускается, остальной манифест применяется.
    typed: {
      id: 'string',
      source_id: 'string',
      target_id: 'string',
      version: 'number',
      created_at: 'string',
      updated_at: 'string',
    },
    bound: [
      'id',
      'source_id',
      'target_id',
      'type_id',
      'active',
      'version',
      'created_at',
      'updated_at',
    ],
  },
  comments: {
    // Тот же `INSERT OR IGNORE`: строка с отсутствующим NOT NULL-полем молча
    // пропускается, импорт продолжается.
    typed: {
      id: 'string',
      owner_id: 'string',
      body_md: 'string',
      body_html: 'string',
      version: 'number',
      created_at: 'string',
      created_by: 'string',
      updated_at: 'string',
    },
    bound: [
      'id',
      'owner_id',
      'title',
      'body_md',
      'body_html',
      'valid_from',
      'valid_to',
      'use_time',
      'version',
      'created_at',
      'created_by',
      'updated_at',
    ],
    // `normaliseInstant` вызывает `value.trim()` — не-строка здесь TypeError.
    text: ['valid_from', 'valid_to'],
  },
  property_values: {
    // `updated_at` уходит в NOT NULL-колонку. Остальные поля строку только
    // адресуют: неизвестное свойство/владелец — `continue` в импорте.
    required: { updated_at: 'string' },
    typed: { owner_type: 'string', owner_id: 'string', property_id: 'string' },
    bound: ['owner_type', 'owner_id', 'property_id', 'updated_at'],
    scalarOrArray: ['value'],
  },
  attachments: {
    // Отсутствие любого из этих полей допустимо: импорт дополняет пропуск
    // дефолтом (`normaliseAttachmentDefaults` в import-service) — `id` новый,
    // `position` 0, `created_at` момент импорта, `created_by` актор, — а не
    // падает на NOT NULL. Нерезолвнутый владелец — `continue`, отсутствующий
    // бинарь — warning + `continue` (до `file_path.replace` дело не доходит).
    // Поэтому `file_path` не проверяется вовсе: `undefined`, число и `null`
    // импорт переживает так же, как родитель до ошибки 64f01b78.
    // `owner_type` — перечисление: неизвестный вид владельца неадресуем,
    // поэтому это не «молча пропустить», а 422 с полем (ошибка 889f43a8).
    typed: {
      id: 'string',
      owner_type: 'string',
      owner_id: 'string',
      kind: 'string',
      position: 'number',
      created_at: 'string',
      created_by: 'string',
    },
    oneOf: { owner_type: ATTACHMENT_OWNER_TYPES },
    bound: [
      'id',
      'owner_type',
      'owner_id',
      'kind',
      'url',
      'file_path',
      'file_size',
      'mime_type',
      'title',
      'description',
      'icon',
      'position',
      'created_at',
      'created_by',
    ],
  },
  publications: {
    required: {
      id: 'string',
      title: 'string',
      version: 'number',
      created_at: 'string',
      created_by: 'string',
      updated_at: 'string',
      updated_by: 'string',
    },
    // `title_recipe`/`text_sources`/`extra_properties` сериализуются JSON-ом.
    bound: [
      'id',
      'title',
      'subtitle',
      'summary_md',
      'authorship',
      'cover_attachment_id',
      'cover_url',
      'assembly_date',
      'numbering_from',
      'numbering_to',
      'active',
      'marked_for_deletion',
      'marked_for_deletion_at',
      'marked_for_deletion_by',
      'version',
      'created_at',
      'created_by',
      'updated_at',
      'updated_by',
    ],
  },
  publication_order: {
    // `publication_id` не в сете импортированных публикаций — строка
    // пропускается; `node_key`/`position` уходят в NOT NULL-колонки.
    required: { node_key: 'string', position: 'number' },
    typed: { publication_id: 'string' },
    bound: ['publication_id', 'node_key', 'position'],
  },
  publication_exclusions: {
    // `publication_id` — фильтр по сету импортированных; остальные два поля
    // участвуют в детерминированном id и NOT NULL-колонке.
    required: { thought_id: 'string', created_at: 'string' },
    typed: { publication_id: 'string' },
    bound: ['publication_id', 'thought_id', 'created_at', 'created_by'],
  },
  shelves: {
    required: {
      id: 'string',
      title: 'string',
      position: 'number',
      version: 'number',
      created_at: 'string',
      created_by: 'string',
      updated_at: 'string',
      updated_by: 'string',
    },
    bound: [
      'id',
      'title',
      'position',
      'version',
      'marked_for_deletion',
      'marked_for_deletion_at',
      'marked_for_deletion_by',
      'created_at',
      'created_by',
      'updated_at',
      'updated_by',
    ],
  },
  shelf_items: {
    // Полка/публикация не в сете импортированных — строка пропускается;
    // `position` уходит в NOT NULL-колонку.
    required: { position: 'number' },
    typed: { shelf_id: 'string', publication_id: 'string' },
    bound: ['shelf_id', 'publication_id', 'position'],
  },
};

/** Отказ «неверная схема манифеста» — клиентская ошибка с адресом поля. */
function invalidManifest(field: string, problem: string): EtnError {
  return new EtnError('VALIDATION_ERROR', `The manifest field ${field} ${problem}`, {
    reason: 'invalid_manifest',
    field,
  });
}

/**
 * Проверить форму элементов применяемых секций манифеста (ошибка 64f01b78):
 * элемент — объект, поля, без которых строка не применяется, — нужного типа и
 * присутствуют; поля, чьё отсутствие импорт переживает, — нужного типа, когда
 * заданы; поля, уходящие в SQLite, — скалярные. Семантика (ссылки,
 * уникальность, календарные даты) остаётся импорту и здесь не проверяется.
 */
function validateManifestEntries(obj: Record<string, unknown>): void {
  for (const [section, shape] of Object.entries(MANIFEST_SECTION_SHAPES)) {
    const rows = obj[section];
    if (!Array.isArray(rows)) continue; // верхний уровень уже проверен
    for (let index = 0; index < rows.length; index += 1) {
      const row: unknown = rows[index];
      const address = `${section}[${index}]`;
      if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        throw invalidManifest(address, 'must be an object.');
      }
      const record = row as Record<string, unknown>;
      for (const [field, kind] of Object.entries(shape.required ?? {})) {
        if (typeof record[field] !== kind) {
          throw invalidManifest(`${address}.${field}`, `is required and must be a ${kind}.`);
        }
      }
      for (const [field, kind] of Object.entries(shape.typed ?? {})) {
        const value = record[field];
        if (value !== undefined && typeof value !== kind) {
          throw invalidManifest(`${address}.${field}`, `must be a ${kind} when present.`);
        }
      }
      for (const field of shape.bound) {
        const value = record[field];
        if (value !== undefined && value !== null && typeof value === 'object') {
          throw invalidManifest(`${address}.${field}`, 'must be a scalar value.');
        }
      }
      for (const field of shape.text ?? []) {
        const value = record[field];
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw invalidManifest(`${address}.${field}`, 'must be a string or null.');
        }
      }
      for (const field of shape.scalarOrArray ?? []) {
        const value = record[field];
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          throw invalidManifest(`${address}.${field}`, 'must be a scalar, an array, or null.');
        }
      }
      for (const [field, allowed] of Object.entries(shape.oneOf ?? {})) {
        const value = record[field];
        if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value))) {
          throw invalidManifest(
            `${address}.${field}`,
            `must be one of: ${allowed.join(', ')}.`,
          );
        }
      }
    }
  }
}

function normaliseOptions(opts: ExportEtnxOptions | undefined): Required<ExportEtnxOptions> {
  return {
    include_types: opts?.include_types ?? true,
    // Требование 55010a4c: по умолчанию вложения выключены (ошибка bc6e3ee1).
    include_attachments: opts?.include_attachments ?? false,
    include_chronology: opts?.include_chronology ?? true,
    include_subtree: opts?.include_subtree ?? false,
    subtree_depth: opts?.subtree_depth ?? 1,
  };
}

function collectThoughtIds(
  ndb: NetworkDb,
  rootIds: string[],
  options: Required<ExportEtnxOptions>,
): string[] {
  for (const id of rootIds) {
    if (getThought(ndb, id) === null) {
      throw new EtnError('NOT_FOUND', `Thought ${id} not found.`);
    }
  }
  if (!options.include_subtree) {
    return [...rootIds];
  }
  const result = traverse(ndb, rootIds, 'children', {
    maxDepth: options.subtree_depth,
    maxNodes: ETNX_EXPORT_MAX_NODES,
  });
  if (result.truncated) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `The subgraph exceeded the limit of ${ETNX_EXPORT_MAX_NODES} nodes. Reduce subtree_depth or split the export.`,
      { limit: ETNX_EXPORT_MAX_NODES },
    );
  }
  return result.ids;
}

/** Strip fields that are internal-only / per-network — the importer rebuilds them. */
function stripInternalFields(t: Thought): Thought {
  // Per §9.3: `is_root`/`is_protected` get reset, `created_by`/`updated_by`
  // get rewritten by the importer. We still send them so the manifest is
  // round-trippable for `02-data-model.md` §9.3 «На экспорте» (kept as-is).
  // `synonyms` is a JOIN of `thought_synonyms` and lives in its own array —
  // remove it from the per-thought record to avoid duplication.
  //
  // 0.17.2 (задача 1013b281): признаки HOME в строке мысли не едут — вход
  // сети передаётся отдельным полем `manifest.home_thought_id` (см.
  // `buildManifest`), поэтому строка несёт только данные самой мысли.
  const { synonyms: _synonyms, ...rest } = t;
  void _synonyms;
  return { ...rest, synonyms: [], is_root: false, is_protected: false };
}

function listSynonyms(ndb: NetworkDb, thoughtId: string): ThoughtSynonym[] {
  return (
    ndb
      .prepare(
        'SELECT thought_id, synonym, synonym_norm FROM thought_synonyms_v WHERE thought_id = ? ORDER BY synonym_norm',
      )
      .all(thoughtId) as ThoughtSynonym[]
  );
}

function collectLinks(ndb: NetworkDb, ids: string[]): Link[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  // `links_v` — лензовая проекция: кроме полей `Link` она несёт служебные
  // `rowid`/`pk`/`layer_id`/`base_version` и INTEGER-булевы. В манифест едет
  // ровно DTO `Link` (ошибка 5b0dba7d: сырая строка ломала форму манифеста и
  // теряла метку корзины при импорте).
  const rows = ndb
    .prepare(
      `SELECT * FROM links_v WHERE source_id IN (${placeholders}) AND target_id IN (${placeholders}) ORDER BY created_at`,
    )
    .all(...ids, ...ids) as LinkRow[];
  return rows.map(rowToLink);
}

/**
 * Собрать комментарии среза — каждая запись РОВНО один раз (ошибка 07f44e0b).
 *
 * `listComments` возвращает запись и по первичной привязке, и по каждой цели
 * из `comment_targets_v`, поэтому обход владельцев давал запись по разу на
 * каждого владельца: манифест пух, счётчики импорта искажались, а импорт,
 * читавший только `owner_id`, терял остальные привязки. Полный набор целей
 * уже лежит в DTO (`comment.targets`), поэтому дедупликации по `id` довольно.
 *
 * Обходятся владельцы обоих видов: постоянник связи и хроно, чья единственная
 * привязка в срезе — связь, иначе в манифест не попадали (ошибка 9be614c4,
 * остаток класса 5b0dba7d).
 */
function collectComments(
  ndb: NetworkDb,
  thoughtIds: string[],
  linkIds: string[],
  includeChronology: boolean,
): Comment[] {
  const byId = new Map<string, Comment>();
  const collect = (ownerType: 'thought' | 'link', id: string): void => {
    for (const c of listComments(ndb, ownerType, id)) {
      if (c.kind === 'chronological' && !includeChronology) continue;
      if (!byId.has(c.id)) byId.set(c.id, c);
    }
  };
  for (const id of thoughtIds) collect('thought', id);
  for (const id of linkIds) collect('link', id);
  return [...byId.values()];
}

/**
 * Физические `value_*` строки `property_values` — форма манифеста до
 * исправления ошибки 5b0dba7d (экспорт отдавал строку представления как есть).
 *
 * `value_type` и `config.multiple` из реестра нужны только экспорту: хранимый
 * JSON-массив (`url` multiple, множественный `text` с 0.17.3, легаси
 * `thought_ref`) должен вернуться в манифест массивом; легаси-скаляр
 * множественного `text` — одним элементом набора.
 */
export interface StoredPropertyValueFields {
  value_text?: string | null;
  value_date?: string | null;
  value_number?: number | null;
  value_bool?: number | boolean | null;
  /** Легаси `thought_ref` (миграция 040): одиночный id или JSON-массив id. */
  value_thought_ref?: string | null;
  value_type?: string | null;
  /** `config.multiple` свойства-реестра (0.17.3, ошибка 328189e2). */
  property_multiple?: boolean | number | null;
}

/** Виды значения, у которых `value_text` хранит JSON-массив ссылок. */
const STORED_ARRAY_VALUE_TYPES: ReadonlySet<string> = new Set([
  'url',
  'thought_ref',
  'cross_network_ref',
  'publication',
]);

/**
 * Значение свойства из физических колонок `property_values`.
 *
 * Обратное преобразование к форме `PropertyValue.value`: берётся единственная
 * непустая `value_*`; JSON-массив строк (`url`/`cross_network_ref`/легаси
 * `thought_ref`, а с 0.17.3 — и множественный `text`, ошибка 328189e2)
 * восстанавливается массивом, битый JSON остаётся строкой — как у чтения
 * значения. Легаси-скаляр множественного `text` читается одним элементом
 * набора (как `readValue`), скалярное `text` — verbatim. Используется
 * экспортом и импортом архивов прежней формы (ошибка 5b0dba7d).
 */
export function valueFromStoredColumns(row: StoredPropertyValueFields): PropertyValueValue {
  const ref = row.value_thought_ref;
  if (typeof ref === 'string' && ref !== '') return storedArrayOrString(ref);
  if (typeof row.value_number === 'number') return row.value_number;
  if (typeof row.value_bool === 'boolean') return row.value_bool;
  if (typeof row.value_bool === 'number') return row.value_bool === 1;
  if (typeof row.value_date === 'string' && row.value_date !== '') return row.value_date;
  if (typeof row.value_text === 'string') {
    const multiple = row.property_multiple === true || row.property_multiple === 1;
    if (row.value_type === 'text') {
      if (!multiple) return row.value_text;
      const asArray = storedArrayOrString(row.value_text);
      return Array.isArray(asArray) ? asArray : [row.value_text];
    }
    return row.value_type !== undefined &&
      row.value_type !== null &&
      STORED_ARRAY_VALUE_TYPES.has(row.value_type)
      ? storedArrayOrString(row.value_text)
      : row.value_text;
  }
  return null;
}

/** Хранимая строка → массив строк, если это JSON-массив; иначе строка. */
function storedArrayOrString(raw: string): PropertyValueValue {
  if (!raw.startsWith('[')) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed as string[];
    }
  } catch {
    // Не JSON — значение остаётся строкой (чтение значения ведёт себя так же).
  }
  return raw;
}

function collectPropertyValues(
  ndb: NetworkDb,
  thoughtIds: string[],
  linkIds: string[],
): PropertyValue[] {
  if (thoughtIds.length === 0 && linkIds.length === 0) return [];
  // Владельцы обоих видов (ошибка 9be614c4): у связи свои значения свойств,
  // id ребра при импорте сохраняется — адрес значения не переписывается.
  const conditions: string[] = [];
  const params: string[] = [];
  if (thoughtIds.length > 0) {
    conditions.push(
      `(pv.owner_type = 'thought' AND pv.owner_id IN (${thoughtIds.map(() => '?').join(',')}))`,
    );
    params.push(...thoughtIds);
  }
  if (linkIds.length > 0) {
    conditions.push(
      `(pv.owner_type = 'link' AND pv.owner_id IN (${linkIds.map(() => '?').join(',')}))`,
    );
    params.push(...linkIds);
  }
  // В манифест едет только `value`: сырые `value_*` и служебные колонки
  // представления (`pk`, `layer_id`, `base_version`, `created_by`,
  // `updated_by`) — не форма манифеста (ошибка 5b0dba7d). `value_type` и
  // `config.multiple` реестра — для восстановления JSON-массивов (в т.ч.
  // множественного `text`, 0.17.3, ошибка 328189e2).
  const rows = ndb
    .prepare(
      `SELECT pv.id, pv.owner_type, pv.owner_id, pv.property_id,
              pv.value_text, pv.value_date, pv.value_number, pv.value_bool,
              pv.value_thought_ref, pv.updated_at, pv.created_at_ms,
              p.value_type AS value_type,
              CASE WHEN p.config IS NOT NULL AND json_valid(p.config)
                        AND json_extract(p.config, '$.multiple') = 1
                   THEN 1 ELSE 0 END AS property_multiple
         FROM property_values_v pv
         LEFT JOIN properties_v p ON p.id = pv.property_id
        WHERE ${conditions.join(' OR ')}
        ORDER BY pv.owner_type, pv.owner_id, pv.property_id`,
    )
    .all(...params) as Array<
    StoredPropertyValueFields & {
      id: string | null;
      owner_type: 'thought' | 'link';
      owner_id: string;
      property_id: string;
      updated_at: string;
      created_at_ms: number | null;
    }
  >;
  return rows.map((row) => {
    // Строка манифеста — подмножество `PropertyValue`, которое читает импорт:
    // `outside_type`/`property_name` — декорации чтения API, в файл не едут.
    const value = {
      id: row.id,
      owner_type: row.owner_type,
      owner_id: row.owner_id,
      property_id: row.property_id,
      value: valueFromStoredColumns(row),
      updated_at: row.updated_at,
      ...(typeof row.created_at_ms === 'number' && row.created_at_ms > 0
        ? { created_at_ms: row.created_at_ms }
        : {}),
    } as unknown as PropertyValue;
    return value;
  });
}

/**
 * `file_path` вложения в манифесте — путь ОТНОСИТЕЛЬНО `attachments/` внутри
 * архива (см. {@link import('@etn/shared').EtnxAttachment}). Сервер хранит
 * файлы плоско в каталоге `attachments/` сети абсолютным путём; в манифест
 * едет basename. Без этого `.etnx` терял файловые вложения: zip-слой искал файл
 * по абсолютному пути и молча пропускал его (0.11.1, задача 950e0a59).
 */
function archiveRelativePath(raw: string | null): string | null {
  if (raw === null) return null;
  const parts = raw.split(/[\\/]/).filter((p) => p !== '');
  const base = parts.length > 0 ? (parts[parts.length - 1] ?? '') : '';
  return base === '' ? raw : base;
}

/**
 * Вложения манифеста: строки мыслей (`owner_type='thought'`), связи
 * (`owner_type='link'`, ADR 9f90b010 — тип владельца сохраняется) и
 * строки-вложения-обложки публикаций (`owner_type='publication'`, ADR
 * 73cfcf64, требование de697045). Одно физическое вложение у нескольких
 * владельцев даёт строку на каждого — как у мыслей (мульти-владение).
 */
function collectAttachments(
  ndb: NetworkDb,
  thoughtIds: string[],
  publicationIds: string[],
  linkIds: string[],
): EtnxManifest['attachments'] {
  const rows: EtnxManifest['attachments'] = [];
  for (const id of thoughtIds) {
    for (const a of listAttachments(ndb, 'thought', id)) {
      rows.push({
        id: a.id,
        owner_type: 'thought',
        owner_id: a.owner_id,
        kind: a.kind,
        url: a.url,
        file_path: a.kind === 'file' ? archiveRelativePath(a.file_path) : a.file_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        title: a.title,
        description: a.description,
        icon: a.icon,
        position: a.position,
        created_at: a.created_at,
        created_by: a.created_by,
      });
    }
  }
  for (const id of publicationIds) {
    for (const a of listAttachments(ndb, 'publication', id)) {
      rows.push({
        id: a.id,
        owner_type: 'publication',
        owner_id: a.owner_id,
        kind: a.kind,
        url: a.url,
        file_path: a.kind === 'file' ? archiveRelativePath(a.file_path) : a.file_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        title: a.title,
        description: a.description,
        icon: a.icon,
        position: a.position,
        created_at: a.created_at,
        created_by: a.created_by,
      });
    }
  }
  // Вложения связей среза (ошибка 889f43a8): id ребра при импорте сохраняется,
  // поэтому `owner_id` строки — адрес связи и в сети-приёмнике.
  for (const id of linkIds) {
    for (const a of listAttachments(ndb, 'link', id)) {
      rows.push({
        id: a.id,
        owner_type: 'link',
        owner_id: a.owner_id,
        kind: a.kind,
        url: a.url,
        file_path: a.kind === 'file' ? archiveRelativePath(a.file_path) : a.file_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        title: a.title,
        description: a.description,
        icon: a.icon,
        position: a.position,
        created_at: a.created_at,
        created_by: a.created_by,
      });
    }
  }
  return rows;
}

/** Поузловый порядок и исключения всех экспортируемых публикаций. */
function collectPublicationDetails(
  ndb: NetworkDb,
  publicationIds: string[],
): {
  publicationOrder: EtnxPublicationOrder[];
  publicationExclusions: EtnxPublicationExclusion[];
} {
  const publicationOrder: EtnxPublicationOrder[] = [];
  const publicationExclusions: EtnxPublicationExclusion[] = [];
  for (const id of publicationIds) {
    for (const item of listPublicationOrder(ndb, id)) {
      publicationOrder.push({
        publication_id: id,
        node_key: item.node_key,
        position: item.position,
      });
    }
    publicationExclusions.push(...listPublicationExclusions(ndb, id));
  }
  return { publicationOrder, publicationExclusions };
}

/** Полки библиотеки и их состав (строки `shelves` + `shelf_items`). */
function collectShelves(ndb: NetworkDb): {
  shelves: EtnxShelf[];
  shelfItems: EtnxShelfItem[];
} {
  const shelves: EtnxShelf[] = [];
  const shelfItems: EtnxShelfItem[] = [];
  // `listAllShelves`, а не `listShelves`: помеченная в корзину полка обязана
  // уехать вместе с пометкой (0.11.1, c59ce742) — иначе после импорта она
  // приезжала бы живой.
  for (const shelf of listAllShelves(ndb)) {
    shelves.push({
      id: shelf.id,
      title: shelf.title,
      position: shelf.position,
      version: shelf.version,
      marked_for_deletion: shelf.marked_for_deletion,
      marked_for_deletion_at: shelf.marked_for_deletion_at,
      marked_for_deletion_by: shelf.marked_for_deletion_by,
      created_at: shelf.created_at,
      created_by: shelf.created_by,
      updated_at: shelf.updated_at,
      updated_by: shelf.updated_by,
    });
    for (const item of shelf.items) {
      shelfItems.push({
        shelf_id: item.shelf_id,
        publication_id: item.publication_id,
        position: item.position,
      });
    }
  }
  return { shelves, shelfItems };
}

function collectThoughtTypeIds(ndb: NetworkDb, thoughts: Thought[]): Set<string> {
  const ids = new Set<string>();
  for (const t of thoughts) {
    if (t.type_id !== null) ids.add(t.type_id);
  }
  // Always include the root thought type so the imported graph is anchored.
  const root = ndb.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as
    | { id: string }
    | undefined;
  if (root !== undefined) ids.add(root.id);
  return ids;
}

function collectLinkTypeIds(ndb: NetworkDb, links: Link[]): Set<string> {
  const ids = new Set<string>();
  for (const l of links) {
    if (l.type_id !== null) ids.add(l.type_id);
  }
  const root = ndb.prepare('SELECT id FROM link_types_v WHERE is_root = 1 LIMIT 1').get() as
    | { id: string }
    | undefined;
  if (root !== undefined) ids.add(root.id);
  return ids;
}

function collectThoughtTypes(ndb: NetworkDb, typeIds: Set<string>): EtnxManifestType['thoughts'] {
  const out: EtnxManifestType['thoughts'] = [];
  for (const id of typeIds) {
    const t = getThoughtType(ndb, id);
    if (t !== null) out.push(t);
  }
  return out;
}

function collectLinkTypes(ndb: NetworkDb, typeIds: Set<string>): EtnxManifestType['links'] {
  const out: EtnxManifestType['links'] = [];
  for (const id of typeIds) {
    const t = getLinkType(ndb, id);
    if (t !== null) out.push(t);
  }
  return out;
}

function collectTypeProperties(
  ndb: NetworkDb,
  thoughtTypes: EtnxManifestType['thoughts'],
  linkTypes: EtnxManifestType['links'],
): EtnxManifest['type_properties'] {
  const out: EtnxManifest['type_properties'] = [];
  for (const t of thoughtTypes) {
    out.push(...listTypeProperties(ndb, 'thought_type', t.id));
  }
  for (const t of linkTypes) {
    out.push(...listTypeProperties(ndb, 'link_type', t.id));
  }
  return out;
}

/**
 * Every registry property referenced by an included binding. The registry is
 * network-wide, so the union of `property_id`s across `typeProperties` already
 * gives the closed set — no separate traversal of the live graph is needed.
 * Properties no binding references are excluded: importing them as orphans
 * would not change the imported graph but would clutter the registry.
 */
function collectProperties(
  ndb: NetworkDb,
  typeProperties: EtnxManifest['type_properties'],
): NetworkProperty[] {
  if (typeProperties.length === 0) return [];
  const ids = new Set(typeProperties.map((tp) => tp.property_id));
  return listNetworkProperties(ndb).filter((p) => ids.has(p.id));
}
