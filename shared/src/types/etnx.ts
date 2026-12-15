/**
 * `.etnx` manifest DTOs (phase P, tasks P1–P3, docs/02-data-model.md §9).
 *
 * The manifest is the JSON document at the root of a `.etnx` zip archive. The
 * shape mirrors what the importer expects to read: flat arrays of every
 * entity that participates in the exported subgraph, plus the per-row
 * foreign-key targets (`type_id`, `source_id`, `owner_id`, …). UUIDs are
 * preserved as-is; the importer resolves conflicts through its policy
 * (`02-data-model.md` §9.3 «На импорте»).
 *
 * Server-side construction lives in
 * `server/src/domain/etnx-format.ts` (`buildManifest` / `parseManifest`).
 */

import type { Comment, CommentTarget } from './comment.js';
import type { AttachmentOwnerType } from '../enums.js';
import type { Link } from './link.js';
import type { LinkType } from './link-type.js';
import type { Publication } from './publication.js';
import type {
  NetworkProperty,
  PropertyDefinition,
  PropertyValue,
} from './thought-type.js';
import type { Thought } from './thought.js';
import type { ThoughtType } from './thought-type.js';

/** Provenance block written into every exported manifest. */
export interface EtnxManifestSource {
  /** UUID of the source network (`networks.id`). */
  network_id: string;
  /** `display_name` of the source network at export time (informational). */
  network_name: string;
  /** UUID of the user who triggered the export. */
  user_id: string;
}

/** Row of `thought_synonyms` (02-data-model.md §3.2). */
export interface ThoughtSynonym {
  thought_id: string;
  synonym: string;
  /** Normalised form (NFC + trim + lowercase) used by `findDuplicates`. */
  synonym_norm: string;
}

/**
 * Minimal attachment record written into `manifest.attachments` — the on-disk
 * shape is identical to {@link import('../../shared/types/attachment').Attachment}
 * but `kind = 'file'` rows carry a relative path under `attachments/` inside
 * the zip instead of an absolute OS path.
 */
export interface EtnxAttachment {
  id: string;
  owner_type: AttachmentOwnerType;
  owner_id: string;
  kind: 'url' | 'file';
  url: string | null;
  /** Relative to `attachments/` inside the zip for `kind = 'file'`. */
  file_path: string | null;
  file_size: number | null;
  mime_type: string | null;
  title: string | null;
  description: string | null;
  /** data: URL preview icon (L1); kept inline. */
  icon: string | null;
  position: number;
  created_at: string;
  created_by: string;
}

/** Type-graph slice of the manifest — discriminated by the inner collection. */
export interface EtnxManifestType {
  /** Thought types referenced by the exported thoughts (plus the root type). */
  thoughts: ThoughtType[];
  /** Link types referenced by the exported links (plus the root type). */
  links: LinkType[];
}

/**
 * Property row of a `.etnx` manifest. Archives exported before 0.8.1 may
 * carry `value_type: 'thought_ref'` — the kind is absent from the live
 * registry (миграция 040), but the importer must still accept and convert
 * such rows (см. `convertLegacyThoughtRefProperty` в import-service).
 */
export type EtnxManifestProperty = Omit<NetworkProperty, 'value_type'> & {
  value_type: NetworkProperty['value_type'] | 'thought_ref';
};

/**
 * Поузловая строка локального порядка публикации (0.11.1, задача 950e0a59).
 * Зеркало `publication_order` без служебных колонок слоёв; `id` не хранится —
 * он детерминирован от `(publication_id, node_key)` и пересчитывается при
 * импорте (`db/publication-id.ts`).
 */
export interface EtnxPublicationOrder {
  publication_id: string;
  /** id ребра вхождения либо id мысли корневого раздела. */
  node_key: string;
  position: number;
}

/** Исключённая из публикации мысль (зеркало `publication_exclusions`). */
export interface EtnxPublicationExclusion {
  publication_id: string;
  thought_id: string;
  created_at: string;
  created_by: string;
}

/**
 * Полка библиотеки публикаций (зеркало `shelves` без состава).
 *
 * Пометка корзины (`marked_for_deletion`) переносится форматом 1.2 — по тому же
 * образцу, что у публикаций (`EtnxPublication`): без неё помеченная полка после
 * импорта приезжала бы живой. Поля опциональны при чтении: манифест 1.2,
 * записанный до этой правки, их не несёт — импорт трактует отсутствие как
 * «не помечена».
 */
export interface EtnxShelf {
  id: string;
  title: string;
  position: number;
  version: number;
  /** Корзина: пометка обратима, purge — только в основе (0.11.1, c59ce742). */
  marked_for_deletion?: boolean;
  marked_for_deletion_at?: string | null;
  marked_for_deletion_by?: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

/** Элемент состава полки (зеркало `shelf_items`; `id` детерминирован). */
export interface EtnxShelfItem {
  shelf_id: string;
  publication_id: string;
  position: number;
}

/**
 * Full manifest object. The server writes this verbatim as `manifest.json`
 * inside the `.etnx` archive; the importer reads it back through
 * `parseManifest`.
 */
export interface EtnxManifest {
  /** Always `'etnx'`; the importer rejects anything else. */
  format: 'etnx';
  /** Format version (matches `ETNX_VERSION`); written for future migrations. */
  version: string;
  /** ISO-8601 UTC of the export. */
  exported_at: string;
  /** Provenance of the export. */
  source: EtnxManifestSource;
  /**
   * HOME-мысль исходной сети (`thoughts.is_root = 1`) — id, если она вошла в
   * выгруженный срез, иначе `null` (требование 7de2f3e0, задача 1013b281,
   * 0.17.2). Импорт восстанавливает признаки `is_root`/`is_protected` на этой
   * мысли (снимая их с прежней HOME целевой сети), поэтому вход переживает
   * экспорт/импорт. Поле ОПЦИОНАЛЬНО при чтении: манифест, записанный до
   * 0.17.2, его не несёт — признаки HOME тогда не трогаются.
   *
   * Сами строки `thoughts[]` признаки HOME не несут (`is_root`/`is_protected`
   * сбрасываются на экспорте): единственный источник — это поле.
   */
  home_thought_id?: string | null;
  thought_types: ThoughtType[];
  link_types: LinkType[];
  /** Property registry (`properties` table, 0.6.5): the network-wide nature
   *  of each property referenced by the included bindings. Unique by `name`
   *  case-insensitively — the importer merges duplicates on import. */
  properties: EtnxManifestProperty[];
  /** Property bindings (per-type role: required, position). The
   *  `property_id` of every entry references one of the rows above. */
  type_properties: PropertyDefinition[];
  /** Exported thoughts; `is_root` and `is_protected` are stripped on export. */
  thoughts: Thought[];
  /** Synonyms belonging to the exported thoughts. */
  thought_synonyms: ThoughtSynonym[];
  /** Active links among the exported thoughts (both endpoints inside the set). */
  links: Link[];
  /** Permanent comments always; chronological comments only when
   *  `include_chronology` was true on the export. Владельцы — мысли и связи
   *  среза: постоянник связи и хроно, видимая только через связь, едут в этой
   *  секции (ошибка 9be614c4). */
  comments: Comment[];
  /** Flattened m2m attachments for the exported comments (L20).
   *
   * Устарело (0.17.2, ошибка 07f44e0b): секция несла владельцев без
   * `comment_id` и не была интерпретируемой. Новый экспорт пишет её ПУСТОЙ;
   * полный набор привязок — в `comments[].targets`. Поле сохранено как
   * обязательное ради совместимости формы (старые импортёры требуют его,
   * архивы прежних версий с непустой секцией читаются — импорт её не
   * применяет). */
  comment_targets: CommentTarget[];
  /** EAV values for the exported thoughts and links (id ребра при импорте
   *  сохраняется — значение владельца-связи адресуется им же, ошибка 9be614c4). */
  property_values: PropertyValue[];
  /** Thought attachments — `kind = 'file'` rows reference paths inside the
   *  zip's `attachments/` directory. */
  attachments: EtnxAttachment[];
  /**
   * Публикации сети (0.11.1, задача 950e0a59) — экспортируются ВСЕ публикации
   * среза, независимо от содержимого подграфа. `id` сохраняется; импорт —
   * идемпотентный upsert по `id`. `cover_kind` — вычисляемое поле DTO, при
   * импорте не читается.
   *
   * Секции публикаций появились в формате 1.2 и ОПЦИОНАЛЬНЫ при чтении:
   * манифест 1.1 без них импортируется как пустой набор (обратная
   * совместимость).
   */
  publications: Publication[];
  /** Поузловый локальный порядок публикаций. */
  publication_order: EtnxPublicationOrder[];
  /** Исключённые из публикаций мысли. */
  publication_exclusions: EtnxPublicationExclusion[];
  /** Полки библиотеки публикаций. */
  shelves: EtnxShelf[];
  /** Состав полок. */
  shelf_items: EtnxShelfItem[];
}
