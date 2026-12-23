/**
 * Generic REST envelope wrappers, audit log and export-job types.
 *
 * Wire shapes defined by docs/03-server-api.md §2, §14, §15.
 */

import type { AuditCategory, ExportFormat, JobStatus } from '../enums.js';
import type { EtnErrorBody } from '../errors.js';
import type { LayerEcho } from './layer.js';
import type { PublicationExportReport } from './publication.js';
import type { MutationWarning } from './transclusion-warning.js';

/** Optional metadata returned on a single-item success response. */
export interface SuccessMeta {
  /** Entity version after the change. */
  version?: number;
  /** ISO-8601 UTC. */
  updated_at?: string;
  /** Echoes the `Client-Request-Id` header of the request. */
  request_id?: string;
  /**
   * Attachment uploads only (0.12.1, ADR `e3a35864`, операция 47215aab):
   * `true` when the uploaded file matched an existing attachment by
   * `content_hash` and was reused — no new row, no file copy.
   */
  reused?: boolean;
  /**
   * Echo of the session's current layer (task S7, 13-layers.md §7.1): every
   * mutating REST response of a network carries it, so a write landing in a
   * foreign layer is discoverable immediately. Injected centrally by the
   * server's onSend hook — route handlers do not fill it manually.
   */
  layer?: LayerEcho;
  /**
   * Non-fatal warnings about the applied write (требование `822a9149`): the
   * change succeeded, but the written markdown lost live transclusions that
   * existed before (`TRANSCLUSION_LOST`). Absent when there is nothing to warn
   * about.
   */
  warnings?: MutationWarning[];
}

/** Single-item success envelope: `{ data, meta }` (03-server-api.md §2). */
export interface ApiSuccess<T> {
  data: T;
  meta?: SuccessMeta;
}

/**
 * Pagination metadata returned on list responses.
 *
 * `total` — полное число совпадений; `null`, когда вызывающий не запросил
 * подсчёт явным флагом (требование 5adebf61: COUNT только по запросу). В этом
 * случае наличие хвоста сообщает `has_more`, а продолжение страницы —
 * `next_cursor` (keyset, требование 3f2fdc41).
 */
export interface ListMeta {
  total: number | null;
  offset: number;
  limit: number;
  /** true — за текущей страницей есть ещё строки (без полного COUNT). */
  has_more?: boolean;
  /** Keyset-курсор следующей страницы; `null`/отсутствует — страниц больше нет. */
  next_cursor?: string | null;
}

/** List success envelope: `{ data: [...], meta: { total, offset, limit } }`. */
export interface ApiList<T> {
  data: T[];
  meta: ListMeta;
}

/** Error envelope: `{ error: EtnErrorBody }` (03-server-api.md §2). */
export interface ApiError {
  error: EtnErrorBody;
}

/** Any top-level API response envelope (success / list / error). */
export type ApiResponse<T> = ApiSuccess<T> | ApiList<T> | ApiError;

/**
 * Статус БД в `GET /api/v1/health` (операция `ae4ae06f`, задача 0178253c):
 * `ok` — лёгкое чтение через reader pool прошло, `error` — не прошло
 * (ответ эндпоинта при этом 503, требование `0a79d9de`).
 */
export type HealthDbStatus = 'ok' | 'error';

/**
 * Response of `GET /api/v1/health` (03-server-api.md §16, операция `ae4ae06f`).
 *
 * `db` — результат лёгкого чтения БД через reader pool с кешем 1–2 с: по нему
 * установщик (задача `bb063ac3`) отличает живой сервер от сервера, у которого
 * поднялся HTTP, но база не читается. Сбой чтения — 503 с `status`/`db` =
 * `error` и тем же набором полей.
 */
export interface HealthResponse {
  status: 'ok' | 'error';
  version: string;
  uptime: number;
  db: HealthDbStatus;
}

/**
 * Response of `GET /api/v1/version` — the normative version/compatibility
 * contract (entity «Ответ GET /version», requirement e3ef572c).
 *
 * `version`, `api`, `min_client` and `client_compatibility` are mandatory.
 * `recommended_client_version`, `client_download_url` and `client_sha256` are
 * optional: a server that predates this contract does not send them at all, so
 * consumers must tolerate their absence, and the current server sends `null`
 * when a value is not configured.
 */
export interface VersionResponse {
  /** Server version (semver, from the server `package.json`). */
  version: string;
  /** API path version segment — `v1` for `/api/v1`. */
  api: string;
  /** Lower bound of `client_compatibility` (the minimum accepted client). */
  min_client: string;
  /** Semver range of client versions considered compatible (`>=X.Y.0 <X.(Y+1).0`). */
  client_compatibility: string;
  /** Client version the server recommends installing, or `null`. */
  recommended_client_version?: string | null;
  /**
   * Release page the client opens in a browser — never a direct file link.
   */
  client_download_url?: string | null;
  /**
   * SHA-256 (64 hex) of the Linux client archive checked by `install.sh`;
   * `null` when the release has no Linux archive hash.
   */
  client_sha256?: string | null;
}

/** audit_log row (02-data-model.md §2.6, 03-server-api.md §15). */
export interface AuditLogEntry {
  /** Autoincrement integer id. */
  id: number;
  /** ISO-8601 UTC. */
  ts: string;
  /** `null` for system-initiated actions. */
  actor_user_id: string | null;
  /** `null` for server-wide operations. */
  network_id: string | null;
  category: AuditCategory;
  /** e.g. `create`, `update`, `delete`, `grant`, `revoke`, `login`, `init`. */
  action: string;
  /** e.g. `user`, `network`, `thought`. */
  target_type: string | null;
  target_id: string | null;
  /** JSON details (already parsed). */
  details: unknown;
}

/** Query parameters of `GET /admin/audit` (03-server-api.md §15). */
export interface AuditQuery {
  actor?: string;
  network?: string;
  category?: AuditCategory;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

/**
 * Options applied only to `format: 'etnx'` exports (phase P, docs/02-data-model.md §9).
 * Markdown/HTML/PDF exports ignore these fields.
 */
export interface ExportEtnxOptions {
  /** Include `thought_types` and `link_types` in `manifest.json`. Default: true. */
  include_types?: boolean;
  /** Include binary attachments inside `attachments/` (and their rows in
   *  `manifest.attachments`). Default: false (требование 55010a4c). */
  include_attachments?: boolean;
  /** Include chronological comments and their `comment_targets`. Default: true. */
  include_chronology?: boolean;
  /** Include the descendants of every root thought in `thought_ids` (BFS by
   *  outgoing parent→child links). Default: false. */
  include_subtree?: boolean;
  /** Maximum descendant depth when `include_subtree` is true. 1..20. Default: 1. */
  subtree_depth?: number;
}

/** Body of `POST /export` (03-server-api.md §14). */
export interface ExportRequest {
  thought_ids: string[];
  format: ExportFormat;
  /** Required when `format === 'etnx'`; ignored otherwise. */
  etnx?: ExportEtnxOptions;
}

/** Status snapshot of an export job (03-server-api.md §14). */
export interface ExportJob {
  job_id: string;
  status: JobStatus;
  /** Present once the job reaches `done`; short-lived URL with TTL. */
  download_url?: string;
  /**
   * Рекомендуемое имя файла результата (для экспорта публикаций — `<slug>.zip`).
   * Отсутствует у классического экспорта подграфа, где имя выводится из формата.
   */
  filename?: string;
  /**
   * Отчёт джобы: перечень публикаций с результатами и предупреждениями
   * (операции 1f161c74 / 074d7a97). `null`/отсутствует у прочих экспортов.
   */
  report?: PublicationExportReport | null;
}

/**
 * Options for the `.etnx` import dialog (phase P, task P6). All toggles default
 * to `true`; users can disable a slice of the archive (e.g. drop attachments)
 * before committing.
 */
export interface ImportEtnxOptions {
  /** Import `thought_types` / `link_types` (default true). */
  include_types?: boolean;
  /** Import `attachments` (default true). */
  include_attachments?: boolean;
  /** Import `chronological` comments (default true). */
  include_chronology?: boolean;
}

/**
 * Body of `POST /networks/{nid}/import/commit` (03-server-api.md §14а, phase P,
 * task P4). The `.etnx` archive is sent as a base64-encoded string because the
 * REST envelope is JSON.
 */
export interface ImportRequest {
  /** Base64-encoded contents of the `.etnx` zip file. */
  archive_b64: string;
  /**
   * UUID of the thought the imported subgraph is attached to as children.
   * The import creates a parent→child link for every root thought in the
   * archive (those without an incoming link inside the archive).
   */
  parent_thought_id: string;
  /** Slices of the manifest to import. Unspecified → all slices (defaults). */
  etnx?: ImportEtnxOptions;
}

/**
 * Вид сущности-адресата машинного предупреждения импорта `.etnx` (требование
 * `6679e3d3-833c-454f-b93c-8dda13c41c98`).
 */
export type ImportWarningEntityType =
  | 'thought'
  | 'link'
  | 'thought_type'
  | 'link_type'
  | 'property'
  | 'type_property'
  | 'publication'
  | 'shelf'
  | 'attachment'
  | 'comment';

/**
 * Машинное предупреждение импорта `.etnx` (требование `6679e3d3`): без
 * пользовательского текста — стабильный `code`, адрес сущности и машинные
 * `details`; текст формирует клиент по словарю локалей.
 */
export interface ImportWarning {
  /** Стабильный машинный код предупреждения. */
  code: string;
  /** Вид сущности-адресата; необязателен для общих предупреждений. */
  entity_type?: ImportWarningEntityType;
  /** id сущности-адресата. */
  entity_id?: string;
  /** Машинные подробности (без свободного текста). */
  details?: Record<string, unknown>;
}

/**
 * Конфликт импорта `.etnx` (требование `6679e3d3`, Q16 техпроекта
 * `6d4161de-1751-4a9a-992d-4042c55c07e1`): единая политика слияния не
 * отвергает импорт — конфликт остаётся диагностикой `preview`/`dry_run`.
 */
export interface ImportConflict {
  kind: 'duplicate_id' | 'duplicate_title';
  /** id мысли из манифеста. */
  id: string;
  /** Заголовок мысли из манифеста. */
  title: string;
  /** id существующей мысли сети-приёмника, с которой произошло совпадение. */
  existing_id: string;
  /** Машинная причина конфликта без пользовательского текста. */
  reason: string;
}

/** План импорта одного вида сущностей. */
export interface ImportPlanThoughts {
  create: number;
  update: number;
  reuse: number;
  skip: number;
  restore: number;
}

/** План импорта рёбер. */
export interface ImportPlanLinks {
  create: number;
  update: number;
  reuse: number;
  skip: number;
  restore: number;
}

/** План импорта комментариев. */
export interface ImportPlanComments {
  create: number;
  update: number;
  skip: number;
  restore: number;
}

/** План импорта вложений. */
export interface ImportPlanAttachments {
  create: number;
  skip: number;
}

/** План импорта типа мысли. */
export interface ImportPlanCounts {
  create: number;
  reuse: number;
}

/** План импорта свойства реестра. */
export interface ImportPlanProperties {
  create: number;
  reuse: number;
}

/** План импорта привязки свойства к типу. */
export interface ImportPlanTypeProperties {
  create: number;
  reuse: number;
}

/** План импорта публикации. */
export interface ImportPlanPublications {
  create: number;
  update: number;
  reuse: number;
}

/** План импорта полки. */
export interface ImportPlanShelves {
  create: number;
  update: number;
  reuse: number;
}

/**
 * План импорта `.etnx` (требование `6679e3d3`, Q16): общая форма для
 * `preview`/`dry_run` и применения; считается той же функцией, что и импорт,
 * поэтому совпадает с фактом по действиям, конфликтам и предупреждениям.
 */
export interface ImportPlan {
  /** Единая политика слияния (Q16) не отвергает импорт — всегда `false`. */
  rejected: boolean;
  thoughts: ImportPlanThoughts;
  links: ImportPlanLinks;
  comments: ImportPlanComments;
  attachments: ImportPlanAttachments;
  thought_types: ImportPlanCounts;
  link_types: ImportPlanCounts;
  properties: ImportPlanProperties;
  type_properties: ImportPlanTypeProperties;
  publications: ImportPlanPublications;
  shelves: ImportPlanShelves;
}

/**
 * Per-entity counters returned by the import endpoint (phase P, P3).
 * Surfaces the effect of the dedup policy without forcing the caller to
 * diff the resulting graph.
 */
export interface ImportSummary {
  thought_types_created: number;
  thought_types_reused: number;
  link_types_created: number;
  link_types_reused: number;
  /** Registry properties (`properties` table, 0.6.5) newly created. */
  properties_created: number;
  /** Type bindings (`type_properties`) newly created. */
  property_definitions_created: number;
  thoughts_created: number;
  thoughts_updated: number;
  thoughts_reused: number;
  /**
   * Совместимый счётчик: `collision_policy: 'skip'` снят (Q16), мысли не
   * пропускаются — значение всегда `0`.
   */
  thoughts_skipped?: number;
  /**
   * Рёбра манифеста, совпавшие по тройке `(source, target, type)` с живой
   * связью сети-приёмника под другим id (UNIQUE тройки): импорт сливает
   * данные ребра в существующее ребро (ошибка 9be614c4, единая политика Q16).
   */
  link_duplicates?: number;
  links_created: number;
  permanent_comments_updated: number;
  chronological_comments_added: number;
  /**
   * Хронологические записи манифеста, не перенесённые, потому что импорт не
   * создаёт строк хронологии с владельцем-связью (спецификация f009d46e:
   * «Хроника остаётся у мыслей»): среди резолвнувшихся целей записи нет ни
   * одной мысли, либо первичный владелец в манифесте — связь. Запись не
   * переносится, пропуск виден по счётчику и предупреждению журнала (ошибка
   * 07f44e0b, доработка 12г). Отключение среза пользователем
   * (`include_chronology: false`) сюда не входит — это отдельное
   * информационное сообщение журнала.
   */
  chronological_comments_skipped?: number;
  /**
   * Цели-связи хронологических записей манифеста, не записанные в
   * `comment_targets` (ошибка 80cb9639-c5f1-4493-b678-4845af2cab24,
   * ADR 45f3d9a4: хроника остаётся у мыслей). Смешанная запись
   * (мысль + связь) переносится чистой частью — целями-мыслями и первичным
   * владельцем-мыслью; привязки к связям отбрасываются. Счётчик считает
   * отброшенные привязки-связи; записи без резолвнувшейся цели-мысли целиком
   * попадают в `chronological_comments_skipped`. Пропуск также виден в
   * журнале (`logger.warn`).
   */
  chronological_link_targets_skipped?: number;
  property_values_set: number;
  attachments_imported: number;
  /**
   * Вложения, пропущенные при импорте: уже существующие в целевой сети
   * (0.11.1, ошибка 626f4ff9), без бинарника в архиве
   * (`attachment_without_binary_skipped`), при ребре манифеста
   * (`link_attachment_skipped`, Q18) и с нерезолвнутым владельцем
   * (`attachment_owner_unresolved_skipped`, d1203c90). Равно
   * `plan.attachments.skip`. Физический файл при этом повторно не
   * распаковывается.
   */
  attachments_skipped?: number;
  /** Публикации, созданные импортом (0.11.1, задача 950e0a59). */
  publications_created?: number;
  /** Публикации, обновлённые импортом по совпадению `id`. */
  publications_updated?: number;
  /** Полки, созданные импортом. */
  shelves_created?: number;
  /** Полки, обновлённые импортом по совпадению `id`. */
  shelves_updated?: number;
  /**
   * Элементы `publication_order`, чей узел-ребро не подтверждён картой
   * подтверждённых рёбер (ребро не создано или не восстановлено) и потому
   * пропущен — элемент не лёг на живое ребро с тем же id (ошибка 9be614c4,
   * единая политика Q16).
   */
  publication_order_skipped?: number;
  /**
   * Машинные предупреждения импорта (требование `6679e3d3-833c-454f-b93c-8dda13c41c98`):
   * всегда массив, пустой — предупреждений нет. Предупреждение адресует
   * сущность машинно (`code`, `entity_type`, `entity_id`, `details`) без
   * пользовательского текста. Например, `home_thought_skipped` в сеансе слоя:
   * признак HOME архива не применяется — инвариант «основа не меняется»
   * (техпроект `6d4161de-1751-4a9a-992d-4042c55c07e1`, ошибка 7dcc1396).
   */
  warnings: ImportWarning[];
  /** Manifest version echoed back for the caller to log. */
  manifest_version: string;
}

/**
 * Body of `POST /networks/{nid}/import/preview` (03-server-api.md §14а, P4).
 * Reports what *would* be imported without committing anything.
 */
export interface ImportPreview {
  /** Detected format version of the manifest. */
  manifest_version: string;
  /** Source network the archive was exported from. */
  source_network_name: string | null;
  /** Totals as reported by the manifest. */
  counts: {
    thought_types: number;
    link_types: number;
    /** Registry properties (0.6.5). */
    properties: number;
    type_properties: number;
    thoughts: number;
    thought_synonyms: number;
    links: number;
    comments: number;
    attachments: number;
  };
  /** План импорта: что произойдёт при применении архива (требование 6679e3d3). */
  plan: ImportPlan;
  /** Диагностика конфликтов (единая политика слияния Q16). */
  conflicts: ImportConflict[];
  /** Машинные предупреждения планируемого импорта (всегда массив). */
  warnings: ImportWarning[];
}
